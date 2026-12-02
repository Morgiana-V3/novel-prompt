import { storageRoot } from '../infrastructure/storage-root'
import { app, BrowserWindow, screen } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '../infrastructure/atomic-file'
import { appWindowIcon, configureWindowIdentity } from './identity'

export function restoreWindowBounds(
  bounds: Electron.Rectangle,
  area: Electron.Rectangle,
): Electron.Rectangle {
  const width = Math.min(Math.max(bounds.width, 1100), area.width)
  const height = Math.min(Math.max(bounds.height, 700), area.height)
  return {
    width,
    height,
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
  }
}

export function createWindowManager(onClosed: () => void) {
  let win: BrowserWindow | null = null
  let canvasWindow: BrowserWindow | null = null
  let canvasLoad: Promise<void> | null = null
  let canvasReady = false
  let pendingClose: string | undefined
  let closeApproved = false
  let quitAfterCanvas = false

  function canvasCloseReady() {
    canvasReady = true
    if (pendingClose) {
      canvasWindow?.webContents.send('canvas:close-request', pendingClose)
    }
  }

  function finishCanvasClose(requestId: string, approved: boolean) {
    if (pendingClose !== requestId || !canvasWindow || canvasWindow.isDestroyed()) {
      return
    }
    pendingClose = undefined
    if (!approved) {
      quitAfterCanvas = false
      return
    }
    closeApproved = true
    canvasWindow.close()
  }

  function deferQuitForCanvas(event: Electron.Event) {
    if (canvasWindow && !canvasWindow.isDestroyed()) {
      event.preventDefault()
      quitAfterCanvas = true
      canvasWindow.close()
    }
  }

  const WINDOW_TITLE = app.isPackaged ? 'NovelPrompt' : 'NovelPrompt · 开发版'
  const CANVAS_TITLE = 'NovelPrompt · 无限画布'

  function createWindow(): void {
    if (win && !win.isDestroyed()) {
      win.show()
      win.focus()
      return
    }
    // The runtime profile is selected after the manager is constructed.
    const statePath = join(storageRoot(), 'window-state.json')
    let restored: Partial<Electron.Rectangle> = {}
    let maximized = false
    try {
      const state = JSON.parse(readFileSync(statePath, 'utf8'))
      if (
        ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(state.bounds?.[key])) &&
        state.bounds.width > 0 &&
        state.bounds.height > 0
      ) {
        restored = restoreWindowBounds(
          state.bounds,
          screen.getDisplayMatching(state.bounds).workArea,
        )
        maximized = state.maximized === true
      }
    } catch {
      /* First launch or an unreadable preference uses the default size. */
    }
    win = new BrowserWindow({
      show: false,
      width: 1440,
      height: 900,
      ...restored,
      minWidth: 1100,
      minHeight: 700,
      backgroundColor: '#ffffff',
      title: WINDOW_TITLE,
      icon: appWindowIcon(),
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#00000000', symbolColor: '#6b6c75', height: 40 },
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false,
        spellcheck: false,
      },
    })
    configureWindowIdentity(win)
    win.show()
    if (maximized) {
      win.maximize()
    }
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    const remember = () => {
      clearTimeout(saveTimer)
      if (!win || win.isDestroyed() || win.isMinimized()) {
        return
      }
      try {
        writeFileAtomic(
          statePath,
          JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }),
        )
      } catch (error) {
        console.error('保存窗口位置失败', error)
      }
    }
    const scheduleSave = () => {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(remember, 300)
    }
    win.on('move', scheduleSave)
    win.on('resize', scheduleSave)
    win.on('maximize', scheduleSave)
    win.on('unmaximize', scheduleSave)
    win.on('close', remember)
    win.on('page-title-updated', (event) => {
      event.preventDefault()
      win?.setTitle(WINDOW_TITLE)
    })
    if (process.env.ELECTRON_RENDERER_URL) {
      win.loadURL(process.env.ELECTRON_RENDERER_URL).catch((error) => console.error(error))
    } else {
      win.loadFile(join(__dirname, '../renderer/index.html')).catch((error) => console.error(error))
    }
    win.on('closed', () => {
      clearTimeout(saveTimer)
      win = null
      onClosed()
    })
  }

  async function openCanvasWindow(): Promise<void> {
    const existing = canvasWindow
    if (existing && !existing.isDestroyed()) {
      await canvasLoad
      if (!existing.isDestroyed()) {
        if (existing.isMinimized()) {
          existing.restore()
        }
        existing.show()
        existing.focus()
      }
      return
    }

    const window = new BrowserWindow({
      show: false,
      width: 1440,
      height: 900,
      minWidth: 780,
      minHeight: 560,
      backgroundColor: '#ffffff',
      title: CANVAS_TITLE,
      icon: appWindowIcon(),
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      trafficLightPosition: process.platform === 'darwin' ? { x: 14, y: 15 } : undefined,
      webPreferences: {
        preload: join(__dirname, '../preload/canvas.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
      },
    })
    window.on('close', (event) => {
      if (closeApproved || window.webContents.isCrashed()) {
        closeApproved = false
        return
      }
      event.preventDefault()
      if (!pendingClose) {
        pendingClose = randomUUID()
        if (canvasReady) {
          window.webContents.send('canvas:close-request', pendingClose)
        }
      }
    })
    // A final renderer veto means the work changed after the user's decision.
    window.webContents.on('will-prevent-unload', () => {
      quitAfterCanvas = false
      pendingClose = undefined
      closeApproved = false
    })
    canvasWindow = window
    configureWindowIdentity(window)
    window.on('page-title-updated', (event) => event.preventDefault())
    window.once('closed', () => {
      if (canvasWindow === window) {
        canvasWindow = null
        canvasLoad = null
        canvasReady = false
        pendingClose = undefined
        closeApproved = false
        if (quitAfterCanvas) {
          quitAfterCanvas = false
          app.quit()
        }
      }
    })

    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    canvasLoad = rendererUrl
      ? window.loadURL(new URL('canvas.html', rendererUrl).href)
      : window.loadFile(join(__dirname, '../renderer/canvas.html'))
    try {
      await canvasLoad
      if (!window.isDestroyed()) {
        window.show()
      }
    } catch (error) {
      if (!window.isDestroyed() && !canvasReady) {
        // The initial load failed before a document could be opened.
        window.destroy()
      }
      throw error
    }
  }

  return {
    get current() {
      return win
    },
    get canvas() {
      return canvasWindow
    },
    createWindow,
    openCanvasWindow,
    canvasCloseReady,
    finishCanvasClose,
    deferQuitForCanvas,
  }
}
