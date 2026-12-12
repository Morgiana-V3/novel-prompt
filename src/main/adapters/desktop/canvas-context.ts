import { randomUUID } from 'node:crypto'
import type { BrowserWindow, WebContents } from 'electron'
import type {
  CanvasContextQuery,
  CanvasContextReply,
  CanvasContextRequest,
  CanvasWindowContext,
} from '../../../shared/contracts/canvas-context'
import { canvasVisibility } from './canvas-window'

export function createCanvasContextBridge(getWindow: () => BrowserWindow | null) {
  const pending = new Map<
    string,
    { owner: WebContents; finish: (reply: CanvasContextReply) => void }
  >()

  function reply(owner: WebContents, requestId: string, result: CanvasContextReply) {
    const request = pending.get(requestId)
    if (request?.owner === owner) {
      request.finish(result)
    }
  }

  function read(query: CanvasContextQuery, signal: AbortSignal): Promise<CanvasWindowContext> {
    signal.throwIfAborted()
    const win = getWindow()
    if (!win || win.isDestroyed()) {
      return Promise.resolve({
        open: false,
        visibility: 'closed',
        activeTabId: null,
        tabs: [],
        document: null,
      })
    }
    if (pending.size >= 16) {
      throw new Error('画布读取请求较多，请稍后再读')
    }
    const owner = win.webContents
    const request: CanvasContextRequest = { ...query, requestId: randomUUID() }
    return new Promise((resolve, reject) => {
      const closed = () => finish({ error: '画布窗口已关闭，请重新读取' })
      const aborted = () => finish({ error: '画布读取已取消' })
      const timeout = setTimeout(() => finish({ error: '画布窗口未响应，请稍后重新读取' }), 5000)
      function finish(result: CanvasContextReply) {
        pending.delete(request.requestId)
        owner.removeListener('destroyed', closed)
        signal.removeEventListener('abort', aborted)
        clearTimeout(timeout)
        if ('error' in result) {
          reject(new Error(result.error))
        } else {
          const visibility = canvasVisibility(win)
          if (visibility === 'closed' || getWindow() !== win) {
            reject(new Error('画布已关闭或更换，请重新读取'))
          } else {
            resolve({ ...result.context, visibility })
          }
        }
      }
      pending.set(request.requestId, { owner, finish })
      owner.once('destroyed', closed)
      signal.addEventListener('abort', aborted, { once: true })
      try {
        owner.send('canvas:context-request', request)
      } catch {
        closed()
      }
    })
  }

  return { read, reply }
}
