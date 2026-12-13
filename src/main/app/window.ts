import { storageRoot } from '../infrastructure/storage-root'
import { app, BrowserWindow, screen } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '../infrastructure/atomic-file'
import { appWindowIcon, configureWindowIdentity } from './identity'
import { configureCommunityBrowser } from './community'

import type { CanvasCloseScope } from '../../shared/contracts/canvas-command'

export function restoreWindowBounds(
  bounds: Electron.Rectangle,
  area: Electron.Rectangle,
  minWidth = 1100,
  minHeight = 700,
): Electron.Rectangle {
  const width = Math.min(Math.max(bounds.width, minWidth), area.width)
  const height = Math.min(Math.max(bounds.height, minHeight), area.height)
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
  let tagsWindow: BrowserWindow | null = null
  let tagsLoad: Promise<void> | null = null
  let tagsPinned = true
  let canvasReady = false
  const canvasReadyListeners = new Set<() => void>()
  let pendingClose: string | undefined
  let closeApproved = false
  let resolveCanvasQuit: ((closed: boolean) => void) | undefined

  function canvasCloseReady() {
    canvasReady = true
    for (const listener of [...canvasReadyListeners]) {
      listener()
    }
  }

  // 画布注册 IPC 监听并恢复完项目后才通知就绪。冷启动时窗口对象会先出现。
  function whenCanvasReady(listener: () => void) {
    if (canvasReady) {
      listener()
    } else {
      canvasReadyListeners.add(listener)
    }
    return () => {
      canvasReadyListeners.delete(listener)
    }
  }

  function finishCanvasClose(requestId: string, approved: boolean) {
    if (pendingClose !== requestId || !canvasWindow || canvasWindow.isDestroyed()) {
      return
    }
    pendingClose = undefined
    if (!approved) {
      resolveCanvasQuit?.(false)
      return
    }
    closeApproved = true
    canvasWindow.close()
  }

  let preserveScope: CanvasCloseScope | undefined
  function closeCanvasForQuit(preserve?: CanvasCloseScope): Promise<boolean> {
    const window = canvasWindow
    if (!window || window.isDestroyed()) {
      return Promise.resolve(true)
    }
    if (resolveCanvasQuit || pendingClose || (preserve && !canvasReady)) {
      return Promise.resolve(false)
    }
    return new Promise<boolean>((resolve) => {
      preserveScope = preserve
      resolveCanvasQuit = resolve
      if (canvasReady) {
        window.show()
        window.focus()
      }
      window.close()
    }).finally(() => {
      preserveScope = undefined
      resolveCanvasQuit = undefined
    })
  }

  function deferQuitForCanvas(event: Electron.Event) {
    if (!canvasWindow || canvasWindow.isDestroyed()) {
      return
    }
    event.preventDefault()
    void closeCanvasForQuit()
      .then((closed) => {
        if (closed) {
          app.quit()
        }
      })
      .catch((error) => console.error(error))
  }

  const WINDOW_TITLE = app.isPackaged ? 'NovelPrompt' : 'NovelPrompt · 开发版'
  const CANVAS_TITLE = 'NovelPrompt · 画布'
  const TAGS_TITLE = 'NovelPrompt · 词库检索'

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
      trafficLightPosition: process.platform === 'darwin' ? { x: 14, y: 15 } : undefined,
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        webviewTag: true,
        sandbox: false,
        spellcheck: false,
      },
    })
    configureCommunityBrowser(win.webContents)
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
      if (closeApproved || !canvasReady || window.webContents.isCrashed()) {
        closeApproved = false
        return
      }
      event.preventDefault()
      if (!pendingClose) {
        pendingClose = randomUUID()
        window.webContents.send(
          'canvas:close-request',
          preserveScope ? { requestId: pendingClose, preserve: preserveScope } : pendingClose,
        )
      }
    })
    // A new document must register its own close listener. A lost renderer cannot reply.
    function resetCanvasDocument() {
      canvasReady = false
      closeApproved = false
      if (pendingClose) {
        pendingClose = undefined
        window.close()
      }
    }
    window.webContents.on('did-navigate', resetCanvasDocument)
    window.webContents.on('render-process-gone', resetCanvasDocument)
    // A final renderer veto means the work changed after the user's decision.
    window.webContents.on('will-prevent-unload', () => {
      resolveCanvasQuit?.(false)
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
        resolveCanvasQuit?.(true)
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

  function setTagsWindowPinned(pinned?: boolean): boolean {
    if (typeof pinned === 'boolean') {
      tagsPinned = pinned
      if (tagsWindow && !tagsWindow.isDestroyed()) {
        tagsWindow.setAlwaysOnTop(pinned)
        try {
          const statePath = join(storageRoot(), 'tags-window-state.json')
          writeFileAtomic(
            statePath,
            JSON.stringify({ bounds: tagsWindow.getNormalBounds(), alwaysOnTop: pinned }),
          )
        } catch (error) {
          console.error('保存词库窗口置顶状态失败', error)
        }
      }
    }
    return tagsWindow && !tagsWindow.isDestroyed() ? tagsWindow.isAlwaysOnTop() : tagsPinned
  }

  async function openTagsWindow(): Promise<void> {
    const existing = tagsWindow
    if (existing && !existing.isDestroyed()) {
      await tagsLoad
      if (!existing.isDestroyed()) {
        if (existing.isMinimized()) {
          existing.restore()
        }
        existing.show()
        existing.focus()
      }
      return
    }

    const statePath = join(storageRoot(), 'tags-window-state.json')
    let restored: Partial<Electron.Rectangle> = {}
    let restoredPinned = true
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
          340,
          420,
        )
      }
      if (typeof state.alwaysOnTop === 'boolean') {
        restoredPinned = state.alwaysOnTop
      }
    } catch {
      /* First launch or unreadable preference uses default floating size and always-on-top. */
    }
    tagsPinned = restoredPinned

    const window = new BrowserWindow({
      show: false,
      width: 420,
      height: 600,
      ...restored,
      minWidth: 340,
      minHeight: 420,
      backgroundColor: '#ffffff',
      title: TAGS_TITLE,
      icon: appWindowIcon(),
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      trafficLightPosition: process.platform === 'darwin' ? { x: 12, y: 14 } : undefined,
      alwaysOnTop: restoredPinned,
      webPreferences: {
        preload: join(__dirname, '../preload/tags.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        spellcheck: false,
      },
    })
    tagsWindow = window
    configureWindowIdentity(window)
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    const remember = () => {
      clearTimeout(saveTimer)
      if (window.isDestroyed() || window.isMinimized()) {
        return
      }
      try {
        writeFileAtomic(
          statePath,
          JSON.stringify({ bounds: window.getNormalBounds(), alwaysOnTop: window.isAlwaysOnTop() }),
        )
      } catch (error) {
        console.error('保存词库窗口位置失败', error)
      }
    }
    const scheduleSave = () => {
      clearTimeout(saveTimer)
      saveTimer = setTimeout(remember, 300)
    }
    window.on('move', scheduleSave)
    window.on('resize', scheduleSave)
    window.on('close', remember)
    window.on('page-title-updated', (event) => event.preventDefault())
    window.once('closed', () => {
      clearTimeout(saveTimer)
      if (tagsWindow === window) {
        tagsWindow = null
        tagsLoad = null
      }
    })

    const rendererUrl = process.env.ELECTRON_RENDERER_URL
    tagsLoad = rendererUrl
      ? window.loadURL(new URL('tags.html', rendererUrl).href)
      : window.loadFile(join(__dirname, '../renderer/tags.html'))
    try {
      await tagsLoad
      if (!window.isDestroyed()) {
        window.show()
        window.focus()
      }
    } catch (error) {
      if (!window.isDestroyed()) {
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
    get tags() {
      return tagsWindow
    },
    createWindow,
    openCanvasWindow,
    openTagsWindow,
    setTagsWindowPinned,
    canvasCloseReady,
    whenCanvasReady,
    finishCanvasClose,
    closeCanvasForQuit,
    deferQuitForCanvas,
  }
}
