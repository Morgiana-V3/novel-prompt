import { modelAvailable } from '../../modules/prompts/agent-model'
import type { BrowserWindow, WebContents } from 'electron'
import type {
  CanvasCloseScope,
  CanvasCommandRequest,
  CanvasCommandReply,
  CanvasCommandResult,
} from '../../../shared/contracts/canvas-command'
import type { McpProgress } from '../mcp/types'
import { visibleCanvasWindow } from './canvas-window'
import { runFrontend } from './frontend-operations'
import { getSettings } from '../../modules/settings/service'

export function requireCanvasAgentPermission(kind: 'ask_ai' | 'compact_ai' | 'run_operation') {
  const settings = getSettings()
  if (kind !== 'run_operation' && (!settings.mcpAllowAi || !modelAvailable(!!settings.apiKey))) {
    throw new Error('请先开启允许 Agent 调用 AI 并配置接口')
  }
  if (kind === 'run_operation' && (!settings.mcpAllowGenerate || !settings.naiToken)) {
    throw new Error('请先开启允许 Agent 生图并配置 NovelAI')
  }
}

export function createCanvasCommands(
  getWindow: () => BrowserWindow | null,
  openWindow: () => Promise<void>,
  closePreservingSession: (scope: CanvasCloseScope) => Promise<boolean>,
) {
  let pending:
    | {
        owner: WebContents
        request: CanvasCommandRequest
        signal: AbortSignal
        report: McpProgress
        finish: (reply: CanvasCommandReply) => void
        consumed: boolean
        creating?: boolean
        workspaceId?: string
      }
    | undefined
  function check(owner: WebContents, ticket: string) {
    if (
      !pending ||
      pending.owner !== owner ||
      pending.request.requestId !== ticket ||
      pending.signal.aborted
    ) {
      throw new Error('画布前台操作已取消或过期，请重新读取状态')
    }
    if (visibleCanvasWindow(getWindow()).webContents !== owner) {
      throw new Error('画布窗口已更换，请重新读取上下文')
    }
    return pending
  }
  async function bindWorkspace<T extends { id: string }>(
    owner: WebContents,
    ticket: string,
    create: () => Promise<T>,
  ) {
    const entry = check(owner, ticket)
    if (entry.request.action.kind !== 'run_operation' || entry.creating || entry.consumed) {
      throw new Error('此画布操作已创建工作台或不支持创建')
    }
    requireCanvasAgentPermission('run_operation')
    entry.creating = true
    const workspace = await create()
    entry.workspaceId = workspace.id
    return workspace
  }
  function claim(
    owner: WebContents,
    ticket: string,
    kind: 'ask_ai' | 'compact_ai' | 'run_operation',
    workspaceId?: string,
  ) {
    const entry = check(owner, ticket)
    if (entry.consumed || entry.request.action.kind !== kind || entry.workspaceId !== workspaceId) {
      throw new Error('此授权不属于当前画布操作或工作台')
    }
    requireCanvasAgentPermission(kind)
    entry.consumed = true
    return {
      signal: entry.signal,
      report: entry.report,
      label: { run_operation: '画布执行', compact_ai: '画布对话摘要', ask_ai: '画布 AI' }[kind],
      agent: undefined,
    }
  }
  function run(
    input: Omit<CanvasCommandRequest, 'requestId'>,
    signal: AbortSignal,
    report: McpProgress,
  ): Promise<CanvasCommandResult> {
    const paid =
      input.action.kind === 'ask_ai' ||
      input.action.kind === 'compact_ai' ||
      input.action.kind === 'run_operation'
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(paid ? 20 * 60_000 : 30_000)])
    return runFrontend(
      'canvas-command',
      input.tabId,
      '无限画布',
      deadline,
      report,
      async (ticket, frontSignal) => {
        if (input.action.kind === 'open_window') {
          await openWindow()
        }
        frontSignal.throwIfAborted()
        const win = visibleCanvasWindow(getWindow())
        if (!win.isFocused()) {
          win.focus()
        }
        const owner = win.webContents
        const request = { ...input, requestId: ticket }
        const result = await new Promise<CanvasCommandResult>((resolve, reject) => {
          const closed = () => finish({ error: '画布已关闭，请读取操作记录和结果后再继续' })
          const cancel = () => {
            if (!owner.isDestroyed()) {
              owner.send('canvas:command-cancel', ticket)
            }
            finish({ error: '画布操作已中断，请核对当前画布和操作记录' })
          }
          function finish(reply: CanvasCommandReply) {
            pending = undefined
            owner.removeListener('destroyed', closed)
            frontSignal.removeEventListener('abort', cancel)
            if ('error' in reply) {
              reject(new Error(reply.error))
            } else {
              resolve(reply.result)
            }
          }
          pending = { owner, request, signal: frontSignal, report, finish, consumed: false }
          owner.once('destroyed', closed)
          frontSignal.addEventListener('abort', cancel, { once: true })
          try {
            owner.send('canvas:command', request)
          } catch {
            closed()
          }
        })
        if (input.action.kind === 'close_window') {
          frontSignal.throwIfAborted()
          if (!(await closePreservingSession({ tabId: result.tabId, revision: result.revision }))) {
            throw new Error('未关闭画布，请检查恢复记录、活动编辑和运行中任务')
          }
        }
        return result
      },
    )
  }
  function reply(owner: WebContents, ticket: string, reply: CanvasCommandReply) {
    if (pending?.owner === owner && pending.request.requestId === ticket) {
      pending.finish(reply)
    }
  }
  return { run, reply, check, bindWorkspace, claim }
}
