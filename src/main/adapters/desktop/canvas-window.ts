import type { BrowserWindow } from 'electron'
import type { CanvasVisibility } from '../../../shared/contracts/canvas-context'

export function canvasVisibility(win: BrowserWindow | null): CanvasVisibility {
  if (!win || win.isDestroyed()) {
    return 'closed'
  }
  if (win.isMinimized()) {
    return 'minimized'
  }
  return win.isVisible() ? 'visible' : 'hidden'
}

/** 只读操作不抢焦点。显示步骤期间窗口也可能被收起，派发前按真实状态再核查。 */
export function visibleCanvasWindow(win: BrowserWindow | null) {
  const state = canvasVisibility(win)
  if (!win || state === 'closed') {
    throw new Error('画布窗口未打开，请先执行 ui_infinite_canvas(action=open_window)')
  }
  if (state !== 'visible') {
    const reason = state === 'minimized' ? '已最小化' : '已隐藏'
    throw new Error(
      '画布窗口' +
        reason +
        '。如需恢复，请执行 ui_infinite_canvas(action=open_window)，随后复查 visibility 和版本。',
    )
  }
  return win
}
