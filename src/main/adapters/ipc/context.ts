import type { CanvasCloseScope } from '../../../shared/contracts/canvas-command'
import type { BrowserWindow } from 'electron'
import type { TaskManager } from '../../modules/tasks/task-manager'

export interface IpcContext {
  getWindow: () => BrowserWindow | null
  getCanvasWindow: () => BrowserWindow | null
  getTagsWindow: () => BrowserWindow | null
  focusClassicWindow: () => void
  closeCanvasPreservingSession: (scope: CanvasCloseScope) => Promise<boolean>
  openCanvasWindow: () => Promise<void>
  openTagsWindow: () => Promise<void>
  setTagsWindowPinned: (pinned?: boolean) => boolean
  canvasCloseReady: () => void
  whenCanvasReady: (listener: () => void) => () => void
  finishCanvasClose: (requestId: string, approved: boolean) => void
  send: (channel: string, payload: unknown) => void
  notifyAppChanged: () => void
  runtimeInfo: () => { mode: 'installed' | 'development'; dataPath: string; appPath: string }
  runtimeData: string
  bridgeProfile: string
  tasks: TaskManager
}
