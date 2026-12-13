import { dialog, type IpcMainInvokeEvent } from 'electron'
import { basename, extname, resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import { createCanvasCommands } from '../desktop/canvas-commands'
import { withOperationContext } from '../../infrastructure/operation-policy'
import { createPage } from '../../modules/workspace/service'
import { outputExecution } from '../../modules/workspace/queries'
import { createWorkspaceActions } from '../../modules/workspace/task-actions'
import { reviewCanvasPrompts } from '../../modules/prompts/canvas-prompt-review'
import { createPromptsActions } from '../../modules/prompts/task-actions'
import { claimFrontend } from '../desktop/frontend-operations'
import { createCanvasContextBridge } from '../desktop/canvas-context'
import { handle } from './handle'
import type { IpcContext } from './context'
import {
  restoreCanvasRecovery,
  saveCanvasRecovery,
  type CanvasProjectBinding,
} from '../../modules/images/canvas-recovery'
import {
  readCanvasFile,
  saveCanvasFile,
  snapshotFavorite,
} from '../../modules/images/canvas-project'

export function registerCanvasProjectIpc(context: IpcContext) {
  const files = new Map<string, CanvasProjectBinding>()
  const saving = new Set<string>()
  let owner = -1
  function sender(event: IpcMainInvokeEvent, tab?: string) {
    const win = context.getCanvasWindow()
    if (
      !win ||
      event.sender !== win.webContents ||
      (tab !== undefined && !/^[a-f0-9-]{36}$/.test(tab))
    ) {
      throw new Error('请在无限画布中操作项目')
    }
    if (owner !== event.sender.id) {
      files.clear()
      owner = event.sender.id
    }
    return win
  }
  const canvasContext = createCanvasContextBridge(context.getCanvasWindow, context.whenCanvasReady)
  handle('canvas:context-reply', (event, requestId, reply) => {
    const win = sender(event)
    if (event.senderFrame === win.webContents.mainFrame) {
      canvasContext.reply(event.sender, requestId, reply)
    }
  })
  const commands = createCanvasCommands(
    context.getCanvasWindow,
    context.openCanvasWindow,
    context.closeCanvasPreservingSession,
  )
  function commandOwner(event: IpcMainInvokeEvent) {
    const owner = sender(event).webContents
    if (event.senderFrame !== owner.mainFrame) {
      throw new Error('仅支持画布主窗口前台操作')
    }
    return owner
  }
  handle('canvas:command-reply', (event, ticket, reply) =>
    commands.reply(commandOwner(event), ticket, reply),
  )
  handle('canvas:command-check', (event, ticket) => {
    commands.check(commandOwner(event), ticket)
  })
  handle('canvas:agent-create', (event, ticket, image, params, model, draft, source) => {
    const owner = commandOwner(event)
    return commands.bindWorkspace(owner, ticket, () =>
      createPage(image, params, model, draft, undefined, source),
    )
  })
  function paidContext(
    event: IpcMainInvokeEvent,
    ticket: string,
    kind: 'ask_ai' | 'compact_ai' | 'run_operation',
    workspace?: string,
  ) {
    const canvasCommand = commands.claim(commandOwner(event), ticket, kind, workspace)
    return { tasks: context.tasks, send: context.send, claimFrontend, canvasCommand }
  }
  handle('canvas:agent-generate', (event, ticket, id, revision, execution) => {
    const ctx = paidContext(event, ticket, 'run_operation', id)
    return withOperationContext(
      { origin: 'agent', signal: ctx.canvasCommand.signal, requesterId: event.sender.id },
      () => createWorkspaceActions(ctx)['pages:generate'](id, revision, execution),
    )
  })
  handle('canvas:agent-image-tool', (event, ticket, id, revision, tool) => {
    const ctx = paidContext(event, ticket, 'run_operation', id)
    return withOperationContext(
      { origin: 'agent', signal: ctx.canvasCommand.signal, requesterId: event.sender.id },
      () => createWorkspaceActions(ctx)['pages:image-tool'](id, revision, tool),
    )
  })
  handle('canvas:output-draft', (event, workspaceId, versionId, imageName) => {
    commandOwner(event)
    return outputExecution(workspaceId, versionId, imageName, true)?.draft ?? null
  })
  handle('canvas:review-prompts', (event, edit, originals) => {
    commandOwner(event)
    return reviewCanvasPrompts(edit, originals)
  })
  handle('canvas:agent-compact', (event, ticket, req) => {
    const ctx = paidContext(event, ticket, 'compact_ai')
    return withOperationContext(
      { origin: 'agent', signal: ctx.canvasCommand.signal, requesterId: event.sender.id },
      () => createPromptsActions(ctx)['ai:canvas-compact'](req),
    )
  })
  handle('canvas:agent-ask', (event, ticket, req) => {
    const ctx = paidContext(event, ticket, 'ask_ai')
    return withOperationContext(
      { origin: 'agent', signal: ctx.canvasCommand.signal, requesterId: event.sender.id },
      () => createPromptsActions(ctx)['ai:canvas-ask'](req),
    )
  })
  let sessionQueue: Promise<unknown> = Promise.resolve()
  function queueSession<T>(event: IpcMainInvokeEvent, work: () => Promise<T>) {
    const owner = commandOwner(event)
    const result = sessionQueue.then(() => {
      if (owner.isDestroyed() || context.getCanvasWindow()?.webContents !== owner) {
        throw new Error('画布窗口已更换，请重新读取会话')
      }
      return work()
    })
    sessionQueue = result.catch(() => {})
    return result
  }
  handle('canvas:session-save', (event, session) =>
    queueSession(event, () => saveCanvasRecovery(session, new Map(files))),
  )
  handle('canvas:session-restore', (event, unreadableChats) =>
    queueSession(event, async () => {
      const restoredBindings = new Map<string, CanvasProjectBinding>()
      const session = await restoreCanvasRecovery(restoredBindings, unreadableChats)
      if (context.getCanvasWindow()?.webContents === event.sender && !event.sender.isDestroyed()) {
        files.clear()
        for (const [id, binding] of restoredBindings) {
          files.set(id, binding)
        }
      }
      return session
    }),
  )
  const filters = [{ name: 'NovelPrompt 画布', extensions: ['npcanvas'] }]
  handle('canvas:favorite-image', (event, id) => {
    sender(event)
    return snapshotFavorite(id)
  })
  handle('canvas:project-close', (event, tab) => {
    sender(event, tab)
    files.delete(tab)
  })
  handle('canvas:project-open', async (event, tab) => {
    const win = sender(event, tab)
    const picked = await dialog.showOpenDialog(win, { filters, properties: ['openFile'] })
    if (picked.canceled || !picked.filePaths[0]) {
      return null
    }
    const path = picked.filePaths[0]
    const modified = (await stat(path)).mtimeMs
    const session = await readCanvasFile(path)
    files.set(tab, { path, modified })
    return { name: basename(path, extname(path)), session }
  })
  handle('canvas:project-save', async (event, tab, title, session, saveAs) => {
    const win = sender(event, tab)
    const previous = files.get(tab)
    let path = previous?.path
    if (!path || saveAs) {
      const picked = await dialog.showSaveDialog(win, {
        filters,
        title: '保存画布、节点和项目图片 · AI 对话保存在本机',
        defaultPath: path ?? basename(title) + '.npcanvas',
      })
      if (picked.canceled || !picked.filePath) {
        return null
      }
      path = picked.filePath
      if (extname(path).toLowerCase() !== '.npcanvas') {
        throw new Error('请选择 .npcanvas 扩展名')
      }
    }
    const key = resolve(path).toLowerCase()
    if (saving.has(key)) {
      throw new Error('此项目正在保存')
    }
    saving.add(key)
    try {
      if (previous && resolve(previous.path).toLowerCase() === key) {
        const current = await stat(path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') {
            throw error
          }
          return undefined
        })
        if (current?.mtimeMs !== previous.modified) {
          throw new Error('磁盘项目已变动或移走，请另存到新文件或重新打开')
        }
      }
      await saveCanvasFile(path, session)
      files.set(tab, { path, modified: (await stat(path)).mtimeMs })
      return basename(path, extname(path))
    } finally {
      saving.delete(key)
    }
  })
  return { read: canvasContext.read, run: commands.run }
}
