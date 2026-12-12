import type {
  CanvasContextQuery,
  CanvasWindowContext,
} from '../../../../shared/contracts/canvas-context'
import type { BrowserWindow, NativeImage } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { visibleCanvasWindow } from '../../desktop/canvas-window'
import type { McpTool } from '../types'

export function canvasCaptureTool(
  getWindow: () => BrowserWindow | null,
  read: (query: CanvasContextQuery, signal: AbortSignal) => Promise<CanvasWindowContext>,
): McpTool {
  let capturing = false
  function visibleCanvas() {
    const win = visibleCanvasWindow(getWindow())
    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    const expected = rendererUrl
      ? new URL('canvas.html', rendererUrl)
      : pathToFileURL(join(__dirname, '../renderer/canvas.html'))
    const current = new URL(win.webContents.getURL())
    current.hash = ''
    if (current.href !== expected.href || win.webContents.isLoadingMainFrame()) {
      throw new Error('画布页面尚未就绪，请重新读取画布')
    }
    return win
  }
  return {
    name: 'ui_capture_infinite_canvas',
    title: '查看画布窗口',
    description:
      '读取当前可见画布窗口的截图，包含画布节点、抽屉和对话。只读取应用自身的画布页面，不切换标签。visibility 须为 visible，窗口收起时不会自行拉起。',
    inputSchema: {
      type: 'object',
      properties: { max_edge: { type: 'integer', minimum: 512, maximum: 2560 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args, signal) => {
      const maxEdge = Number(args.max_edge ?? 1600)
      if (!Number.isInteger(maxEdge) || maxEdge < 512 || maxEdge > 2560) {
        throw new Error('截图最长边须为 512 至 2560 像素')
      }
      signal.throwIfAborted()
      if (capturing) {
        throw new Error('正在读取画布截图，请稍后再试')
      }
      const win = visibleCanvas()
      const frame = win.webContents.mainFrame
      const throttled = win.webContents.getBackgroundThrottling()
      capturing = true
      let timer: ReturnType<typeof setTimeout> | undefined
      const snapshot = async (awaitPaint = false) => {
        const { document } = await read({ offset: 0, limit: 1, awaitPaint }, signal)
        if (!document) {
          throw new Error('画布已关闭')
        }
        return {
          tabId: document.tabId,
          revision: document.revision,
          selectedId: document.selectedId,
          camera: document.camera,
          chat: document.chat,
        }
      }
      try {
        // 被其他窗口遮挡时，invalidate 可能重复交付旧合成帧。先恢复绘制并等 Vue 更新上屏。
        if (throttled) {
          win.webContents.setBackgroundThrottling(false)
        }
        const before = await snapshot(true)
        const screenshot = await Promise.race([
          new Promise<NativeImage>((resolve) => {
            let firstFrame = true
            win.webContents.beginFrameSubscription(false, (frameImage) => {
              if (firstFrame) {
                firstFrame = false
                win.webContents.invalidate()
              } else {
                resolve(frameImage)
              }
            })
            win.webContents.invalidate()
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('画布截图超时')), 5000)
          }),
        ])
        signal.throwIfAborted()
        if (
          visibleCanvas() !== win ||
          win.webContents.mainFrame !== frame ||
          screenshot.isEmpty()
        ) {
          throw new Error('画布页面已改变或尚未绘制，请重试')
        }
        const after = await snapshot()
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          throw new Error('截图期间画布状态改变，请重新读取')
        }
        const original = screenshot.getSize()
        const ratio = Math.min(1, maxEdge / Math.max(original.width, original.height))
        const image =
          ratio < 1
            ? screenshot.resize({ width: Math.max(1, Math.round(original.width * ratio)) })
            : screenshot
        const metadata = {
          tabId: before.tabId,
          revision: before.revision,
          selectedId: before.selectedId,
          capturedAt: new Date().toISOString(),
          original,
          displayed: image.getSize(),
        }
        return {
          structuredContent: metadata,
          content: [
            { type: 'text', text: JSON.stringify(metadata) },
            { type: 'image', mimeType: 'image/png', data: image.toPNG().toString('base64') },
          ],
        }
      } finally {
        if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
          win.webContents.endFrameSubscription()
          if (throttled) {
            win.webContents.setBackgroundThrottling(true)
          }
        }
        clearTimeout(timer)
        capturing = false
      }
    },
  }
}
