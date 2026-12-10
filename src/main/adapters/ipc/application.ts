import { app, clipboard, shell, type BrowserWindow } from 'electron'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { CanvasWindowAction } from '../../../shared/contracts/api'
import type { McpInfo } from '../../../shared/contracts/mcp'
import { isWebUrl } from '../../../shared/web-url'
import { readLog } from '../mcp/call-log'
import type { IpcContext } from './context'
import { handle } from './handle'
import { isImagePreviewActive, setImagePreviewActive } from './image-preview'

function applyWindowAction(win: BrowserWindow, action: CanvasWindowAction) {
  if (action === 'minimize') {
    win.minimize()
  } else if (action === 'toggle-maximized') {
    if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
  } else if (action === 'close') {
    win.close()
  }
}

export function registerApplicationIpc(context: IpcContext): void {
  const { runtimeInfo } = context
  const runtimeData = context.runtimeData
  const bridgeProfile = context.bridgeProfile

  handle('window:main-action', (event, action) => {
    const win = context.getWindow()
    if (
      !win ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame
    ) {
      throw new Error('仅允许主窗口控制自身状态')
    }
    if (!isImagePreviewActive(win)) {
      applyWindowAction(win, action)
    }
  })

  handle('window:open-canvas', async (event) => {
    if (event.sender !== context.getWindow()?.webContents) {
      throw new Error('请从经典工作台打开无限画布')
    }
    await context.openCanvasWindow()
  })

  handle('window:open-tags', async (event) => {
    const allowed = [context.getWindow()?.webContents, context.getCanvasWindow()?.webContents]
    if (!allowed.includes(event.sender)) {
      throw new Error('请从应用窗口打开词库检索')
    }
    await context.openTagsWindow()
  })

  handle('window:focus-classic', (event) => {
    const allowed = [context.getCanvasWindow()?.webContents, context.getTagsWindow()?.webContents]
    if (!allowed.includes(event.sender)) {
      throw new Error('请从独立窗口切换到经典工作台')
    }
    context.focusClassicWindow()
  })

  handle('canvas:close-ready', (event) => {
    const win = context.getCanvasWindow()
    if (
      win &&
      event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame
    ) {
      context.canvasCloseReady()
    }
  })
  handle('canvas:close-decision', (event, requestId, approved) => {
    const win = context.getCanvasWindow()
    if (
      win &&
      event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame &&
      typeof requestId === 'string' &&
      typeof approved === 'boolean'
    ) {
      context.finishCanvasClose(requestId, approved)
    }
  })

  handle('window:canvas-action', (event, action) => {
    const win = context.getCanvasWindow()
    if (!win || event.sender !== win.webContents) {
      throw new Error('仅允许无限画布窗口控制自身状态')
    }
    applyWindowAction(win, action)
  })

  handle('window:tags-action', (event, action) => {
    const win = context.getTagsWindow()
    if (!win || event.sender !== win.webContents) {
      throw new Error('仅允许独立词库窗口控制自身状态')
    }
    applyWindowAction(win, action)
  })

  handle('window:tags-pin', (event, pinned?: boolean) => {
    const win = context.getTagsWindow()
    if (!win || event.sender !== win.webContents) {
      throw new Error('仅允许独立词库窗口控制置顶状态')
    }
    if (pinned !== undefined && typeof pinned !== 'boolean') {
      throw new Error('无效的置顶参数')
    }
    return context.setTagsWindowPinned(pinned)
  })

  handle('window:image-preview', (event, active: boolean) => {
    const win = context.getWindow()

    if (win && event.sender === win.webContents && typeof active === 'boolean') {
      setImagePreviewActive(win, active)
    }
  })

  handle('clipboard:write', (_e, text: string) => {
    return clipboard.writeText(text)
  })

  handle('clipboard:read', () => {
    return clipboard.readText()
  })

  /* ---------- Agent 接入（MCP） ---------- */
  handle('mcp:info', (): McpInfo => {
    // Node 模式代理连接同一个应用主进程，必要时启动无窗口的宿主。
    // 路径取自当前运行的程序，所以配置跟随用户实际的安装位置。
    const root = app.getAppPath()
    const proxy = app.isPackaged
      ? join(process.resourcesPath, 'mcp-proxy.cjs')
      : join(root, 'src', 'runtime', 'mcp-proxy.cjs')
    // 便携版每次运行都解压到临时目录，路径会变
    const portable =
      !!process.env.PORTABLE_EXECUTABLE_FILE ||
      resolve(process.execPath).toLowerCase().startsWith(resolve(tmpdir()).toLowerCase())
    return {
      command: process.execPath,
      args: app.isPackaged ? [proxy] : [proxy, root],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        NOVELPROMPT_MCP_GROUPS: 'all',
        ...(bridgeProfile ? { NOVELPROMPT_USER_DATA: runtimeData } : {}),
      },
      runtime: runtimeInfo(),
      serverName: app.isPackaged ? 'novel-prompt' : 'novel-prompt-dev',
      packaged: app.isPackaged,
      portable,
      log: readLog(),
    }
  })

  /* ---------- 版本检查 ---------- */
  handle('web:open', async (_e, url: unknown) => {
    if (!isWebUrl(url)) {
      throw new Error('仅支持打开 HTTP / HTTPS 网页')
    }
    await shell.openExternal(url)
  })
}
