import { agentModelTools } from '../adapters/mcp/tools/model-session'
import { onAccountRead } from '../modules/generation/account-observation'
import { onModelSessionChanged } from '../modules/prompts/agent-model'
import { requestConfirmation } from '../adapters/desktop/confirmations'
import { operationRequesterId } from '../infrastructure/operation-policy'
import { installOperationAuthorization } from './operation-authorization'
import { migrateStorageOnStartup } from '../modules/settings/storage'
import { readStorageLocation, storageRoot } from '../infrastructure/storage-root'
import { app, BrowserWindow, Notification, protocol, dialog } from 'electron'
import { createTaskNotifier } from './task-notifications'
import { getSettings } from '../modules/settings/service'
import type { TaskSnapshot } from '../../shared/tasks/model'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveRuntimeProfile } from '../../runtime/runtime-profile.cjs'
import { taskIsActive } from '../../shared/tasks/model'
import { canvasVisibility } from '../adapters/desktop/canvas-window'
import { DesktopBridge } from '../adapters/desktop/bridge'
import { registerApplicationIpc } from '../adapters/ipc/application'
import { registerCanvasProjectIpc } from '../adapters/ipc/canvas-project'
import { cleanInpaintPreviews } from '../adapters/mcp/inpaint-previews'
import { cleanClipboardSnapshots, registerImagesIpc } from '../adapters/ipc/images'
import { registerReverseIpc } from '../adapters/ipc/reverse'
import { registerSettingsIpc } from '../adapters/ipc/settings'
import { registerSkillsIpc } from '../adapters/ipc/skills'
import { registerTagsIpc } from '../adapters/ipc/tags'
import { registerTaskIpc } from '../adapters/ipc/tasks'
import { registerUpdatesIpc } from '../adapters/ipc/updates'
import { registerWorkspaceIpc } from '../adapters/ipc/workspace'
import { startMcpBridge } from '../adapters/mcp/bridge'
import { canvasCaptureTool } from '../adapters/mcp/tools/canvas-capture'
import { canvasCommandTool } from '../adapters/mcp/tools/canvas-command'
import { canvasContextTool } from '../adapters/mcp/tools/infinite-canvas'
import { desktopTools } from '../adapters/mcp/tools/desktop'
import { frontendTools } from '../adapters/mcp/tools/frontend'
import { agentExecutor } from '../adapters/mcp/runtime'
import { readStdinLines } from '../adapters/mcp/stdio'
import { buildTools, MCP_INSTRUCTIONS } from '../adapters/mcp/tools'
import { IMAGE_SCHEME } from '../modules/images/access'
import { clearTemporaryImages } from '../modules/images/library'
import { tagStore } from '../modules/tags/store'
import { TaskManager } from '../modules/tasks/task-manager'
import { registerImageProtocol } from './image-protocol'
import { prepareScreenshotProfile, SHOT_DIR, takeScreenshots } from './screenshots'
import { createWindowManager } from './window'
import { appIconPath, appUserModelId, appWindowIcon, configureWindowIdentity } from './identity'
export function startApplication(): void {
  // Capture the loaded bundle once; later builds must not make an old host appear current.
  const startedAt = Date.now()
  const buildHash = createHash('sha256').update(readFileSync(__filename)).digest('hex')
  const windowManager = createWindowManager(() => desktop?.disconnected())
  const createWindow = windowManager.createWindow
  installOperationAuthorization((options, signal) => {
    const requesterId = operationRequesterId()
    const canvas = windowManager.canvas
    if (requesterId && canvas && !canvas.isDestroyed() && canvas.webContents.id === requesterId) {
      if (!canvas.isFocused()) {
        canvas.show()
        canvas.focus()
      }
      return requestConfirmation(canvas.webContents, options, signal)
    }
    createWindow()
    const owner = windowManager.current?.webContents
    return owner ? requestConfirmation(owner, options, signal) : Promise.resolve(false)
  })
  let desktop: DesktopBridge
  let canvasContext: ReturnType<typeof registerCanvasProjectIpc>
  let tasks: TaskManager
  let bridge: Awaited<ReturnType<typeof startMcpBridge>> | undefined
  let changeTimer: ReturnType<typeof setTimeout> | undefined
  let migratingStorage = false
  let isInstallingUpdate: (() => boolean) | undefined
  function notifyAppChanged() {
    if (changeTimer) {
      return
    }
    changeTimer = setTimeout(() => {
      changeTimer = undefined
      bridge?.changed()
    }, 100)
  }
  // Apply before the single-instance lock, browser sessions or persistent services.
  let runtimeData = ''
  try {
    runtimeData = resolveRuntimeProfile({
      packaged: app.isPackaged,
      appData: app.getPath('appData'),
      defaultUserData: app.getPath('userData'),
    })
  } catch (error) {
    console.error(String(error))
    app.exit(1)
  }
  app.setPath('userData', runtimeData)
  app.setPath('sessionData', runtimeData)
  let bridgeProfile = !app.isPackaged || process.env.NOVELPROMPT_USER_DATA ? runtimeData : ''
  const runtimeInfo = () => ({
    mode: app.isPackaged ? ('installed' as const) : ('development' as const),
    dataPath: storageRoot(),
    appPath: app.getAppPath(),
    startedAt,
    buildHash,
  })
  // Register before any window (including the storage migration window) is created.
  if (process.platform === 'win32') {
    app.setAppUserModelId(appUserModelId())
  }

  const notifyTasks = createTaskNotifier({
    window: () =>
      windowManager.current && !windowManager.current.isDestroyed() ? windowManager.current : null,
    // Windows 上 isSupported() 也会初始化通知并创建 Electron.lnk，覆盖开发版任务栏图标。
    enabled: () =>
      getSettings().notifyOnComplete !== false && (!app.isPackaged || Notification.isSupported()),
    notify: ({ title, body, onClick }) => {
      // 开发版实际运行的是 electron.exe：系统通知会让 Windows 把应用身份关联到它，
      // 任务栏随之变成 Electron 图标。开发版只闪烁任务栏，安装版与便携版正常发通知。
      if (!app.isPackaged) {
        return
      }
      // 通知正文旁显示软件图标；左上角的应用名与图标由 Windows 按已登记的应用身份显示
      const icon = appIconPath()
      const notification = new Notification({
        title,
        body,
        silent: false,
        ...(icon ? { icon } : {}),
      })
      notification.on('click', onClick)
      notification.show()
    },
  })
  const canvasEvents = new Set([
    'ai:session-changed',
    'nai:account-read',
    'ai:step',
    'ai:canvas-stream',
    'nai:step',
    'settings:changed',
    'snippets:changed',
    'skills:changed',
    'gallery:changed',
    'favorites:changed',
  ])
  let canvasWithActiveTasks: number | undefined
  const send = (channel: string, payload: unknown) => {
    if (windowManager.current && !windowManager.current.isDestroyed()) {
      windowManager.current.webContents.send(channel, payload)
    }
    const canvas = windowManager.canvas
    if (canvas && !canvas.isDestroyed() && canvasEvents.has(channel)) {
      canvas.webContents.send(channel, payload)
    }
    if (channel === 'tasks:changed') {
      notifyAppChanged()
      const snapshot = payload as TaskSnapshot
      notifyTasks(snapshot)
      if (canvas && !canvas.isDestroyed()) {
        const canvasTasks = snapshot.tasks.filter(
          (task) => task.kind === 'canvas-ai' && taskIsActive(task),
        )
        if (canvasTasks.length || canvasWithActiveTasks === canvas.id) {
          canvasWithActiveTasks = canvasTasks.length ? canvas.id : undefined
          canvas.webContents.send('tasks:changed', {
            revision: snapshot.revision,
            tasks: canvasTasks,
          })
        }
      }
    }
  }

  function registerIpc(): void {
    tasks = new TaskManager((snapshot) => send('tasks:changed', snapshot))
    registerTaskIpc(send, tasks)
    onAccountRead((reading) => send('nai:account-read', reading))
    onModelSessionChanged((state) => {
      send('ai:session-changed', state)
      notifyAppChanged()
    })
    const context = {
      getWindow: () => windowManager.current,
      getCanvasWindow: () => windowManager.canvas,
      getTagsWindow: () => windowManager.tags,
      focusClassicWindow: createWindow,
      closeCanvasPreservingSession: windowManager.closeCanvasForQuit,
      openCanvasWindow: async () => {
        if (isInstallingUpdate?.()) {
          throw new Error('正在准备安装更新，请等待安装或取消退出')
        }
        await windowManager.openCanvasWindow()
      },
      openTagsWindow: async () => {
        if (isInstallingUpdate?.()) {
          throw new Error('正在准备安装更新，请等待安装或取消退出')
        }
        await windowManager.openTagsWindow()
      },
      setTagsWindowPinned: windowManager.setTagsWindowPinned,
      canvasCloseReady: windowManager.canvasCloseReady,
      whenCanvasReady: windowManager.whenCanvasReady,
      finishCanvasClose: windowManager.finishCanvasClose,
      send,
      notifyAppChanged,
      runtimeInfo,
      runtimeData,
      bridgeProfile,
      tasks,
    }
    registerApplicationIpc(context)
    canvasContext = registerCanvasProjectIpc(context)
    registerTagsIpc(context)
    registerSettingsIpc(context)
    registerSkillsIpc(context)
    isInstallingUpdate = registerUpdatesIpc(context, windowManager.closeCanvasForQuit)
    registerImagesIpc(context)
    registerReverseIpc(context)
    registerWorkspaceIpc(context)
  }

  protocol.registerSchemesAsPrivileged([
    { scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ])

  /** Legacy --mcp is a relay too; it must never own a second copy of application state. */
  const MCP_MODE = process.argv.includes('--mcp')

  if (MCP_MODE) {
    // stdout 只能写协议消息，其他输出全部改到 stderr
    const toErr = (...values: unknown[]) =>
      process.stderr.write(values.map(String).join(' ') + '\n')
    console.debug = toErr
    console.info = toErr
    console.log = toErr
    app.disableHardwareAcceleration()
    app.setPath('sessionData', join(tmpdir(), `novelprompt-relay-${process.pid}`))
    app
      .whenReady()
      .then(() => {
        const proxy = app.isPackaged
          ? join(process.resourcesPath, 'mcp-proxy.cjs')
          : join(app.getAppPath(), 'src/runtime/mcp-proxy.cjs')
        const client = spawn(
          process.execPath,
          [proxy, ...(app.isPackaged ? [] : [app.getAppPath()])],
          {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'inherit'],
          },
        )
        readStdinLines(
          (line) => client.stdin.write(line + '\n'),
          () => client.stdin.end(),
        )
        client.stdout.on('data', (data) => process.stdout.write(data))
        client.on('error', (error) => {
          console.error(error)
          app.exit(1)
        })
        client.on('exit', (code) => app.exit(code ?? 0))
      })
      .catch((error) => {
        console.error(error)
        app.exit(1)
      })
  } else {
    if (SHOT_DIR) {
      prepareScreenshotProfile()
      runtimeData = app.getPath('userData')
      bridgeProfile = runtimeData
      app.setPath('sessionData', runtimeData)
    }
    const primary = app.requestSingleInstanceLock()
    if (!primary) {
      app.quit()
    } else {
      app.on('second-instance', (_event, argv) => {
        if (!argv.includes('--mcp-host') && !migratingStorage) {
          void app
            .whenReady()
            .then(createWindow)
            .catch((error) => console.error(error))
        }
      })
      app
        .whenReady()
        .then(async () => {
          if (readStorageLocation().pending) {
            migratingStorage = true
            const migrationWindow = new BrowserWindow({
              show: false,
              width: 520,
              height: 220,
              resizable: false,
              closable: false,
              autoHideMenuBar: true,
              icon: appWindowIcon(),
              webPreferences: { sandbox: true },
            })
            configureWindowIdentity(migrationWindow)
            migrationWindow.show()
            await migrationWindow.loadURL(
              'data:text/html;charset=utf-8,' +
                encodeURIComponent(
                  '<body style="font:14px/1.8 system-ui;padding:28px;background:#fff8fb;color:#3d3340"><h2>正在迁移数据</h2><p>正在复制并校验图片、模型和工作台数据，请稍候。<br>原目录中的文件会保留。完成后自动打开工作台。</p></body>',
                ),
            )
            try {
              await migrateStorageOnStartup((current, total) =>
                migrationWindow.setTitle(
                  `数据迁移 · ${total ? Math.round((current / total) * 100) : 0}%`,
                ),
              )
            } finally {
              migrationWindow.destroy()
              migratingStorage = false
            }
            const failure = readStorageLocation().error
            if (failure) {
              dialog.showErrorBox('数据迁移未完成', failure)
            }
          } else {
            storageRoot()
          }
          cleanClipboardSnapshots()
          cleanInpaintPreviews()
          clearTemporaryImages(false)
          tagStore.load()
          desktop = new DesktopBridge(() => windowManager.current, createWindow)
          desktop.onChange = notifyAppChanged
          registerIpc()
          registerImageProtocol()
          const appState = () => ({
            version: app.getVersion(),
            hostPid: process.pid,
            runtime: runtimeInfo(),
            visible: desktop.visible(),
            infiniteCanvasOpen: !!windowManager.canvas && !windowManager.canvas.isDestroyed(),
            infiniteCanvasVisibility: canvasVisibility(windowManager.canvas),
            desktop: desktop.state,
            tasks: tasks.snapshot(),
          })
          bridge = await startMcpBridge(
            app.isPackaged ? dirname(process.execPath) : app.getAppPath(),
            bridgeProfile,
            [
              ...buildTools(),
              ...agentModelTools(async (name) => {
                if (!app.isPackaged) {
                  return true
                }
                createWindow()
                const owner = windowManager.current?.webContents
                if (!owner) {
                  return false
                }
                return requestConfirmation(owner, {
                  title: '本次由外部助手提供 AI 服务',
                  message: '要将本次会话的创作 AI 请求交给「' + name + '」处理吗？',
                  detail:
                    '包括你在应用中提交的提示词、图片、对话和工具结果。接管期间暂停原模型接口。可从主窗口或画布结束接管，NovelAI 生成权限不变。',
                  confirmLabel: '允许本次接管',
                })
              }),
              ...desktopTools(desktop, tasks, appState),
              ...frontendTools(desktop),
              canvasContextTool(canvasContext.read),
              canvasCommandTool(canvasContext.run, canvasContext.read),
              canvasCaptureTool(() => windowManager.canvas, canvasContext.read),
            ],
            { name: 'novel-prompt', version: app.getVersion(), instructions: MCP_INSTRUCTIONS },
            { state: appState, execute: agentExecutor(tasks, desktop, send) },
          )
          const idleTimer = setInterval(() => {
            if (
              !windowManager.current &&
              !windowManager.canvas &&
              !windowManager.tags &&
              !bridge?.clients() &&
              !tasks.snapshot().tasks.some(taskIsActive)
            ) {
              app.quit()
            }
          }, 30000)
          idleTimer.unref()
          if (!process.argv.includes('--mcp-host')) {
            createWindow()
            if (!app.isPackaged && process.argv.includes('--canvas-window')) {
              void windowManager.openCanvasWindow().catch((error) => console.error(error))
            }
          }
          if (SHOT_DIR && windowManager.current) {
            const window2 = windowManager.current
            window2.webContents.once('did-finish-load', () =>
              takeScreenshots(window2).catch((candidate) => {
                console.error('[screenshots] 失败：', candidate)
                app.quit()
              }),
            )
          }
          app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) {
              createWindow()
            }
          })
        })
        .catch((candidate) => {
          console.error('应用服务启动失败', candidate)
          dialog.showErrorBox('无法打开数据目录', String(candidate))
          app.exit(1)
        })

      app.on('window-all-closed', () => {
        if (migratingStorage || isInstallingUpdate?.()) {
          return
        }
        // Connected agents and in-flight work retain their shared host when the window closes.
        if (
          process.platform !== 'darwin' &&
          !bridge?.clients() &&
          !tasks?.snapshot().tasks.some(taskIsActive)
        ) {
          app.quit()
        }
      })
      app.on('before-quit', windowManager.deferQuitForCanvas)
      app.on('will-quit', () => {
        bridge?.close()
        try {
          clearTemporaryImages()
        } catch (error) {
          console.error('临时图片清理失败，将在下次启动重试', error)
        }
      })
    }
  }
}
