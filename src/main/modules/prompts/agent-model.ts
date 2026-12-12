import { randomUUID } from 'node:crypto'
import type {
  ModelRoundActivity,
  ModelSessionState,
  ModelTask,
} from '../../../shared/prompts/model-session'
import type { ChatInputMessage, ChatMessage, ChatOptions } from '../../providers/chat/client'
import { assertModelRoute, changeModelRoute, usageTaskId } from '../../infrastructure/usage-context'
import { getSettings } from '../settings/service'
import {
  agentIsConnected,
  onAgentConnectionsChanged,
  requireAgent,
} from '../workspace/agent-sessions'
import { captureModelInput, parseModelReply, type AgentModelReply } from './agent-model-payload'

const SESSION_MS = 30 * 60_000
const REQUEST_MS = 12 * 60_000
const MAX_PENDING = 8
const MAX_INPUT_BYTES = 64 * 1024 * 1024

interface Owner {
  sessionId: string
  waiting?: boolean
  name: string
  expiresAt: number
  timer?: ReturnType<typeof setTimeout>
}
interface Round {
  requestId: string
  traceId: string
  taskId: string | null
  task: ModelTask
  round: number
  createdAt: number
  deadline: number
  messageCount: number
  images: number
  length: number
  format: 'text' | 'json_object'
  tools: string[]
}
interface Pending {
  round: Round
  input: ReturnType<typeof captureModelInput>
  finish: (outcome: ChatMessage | Error, cancelled?: boolean) => void
}

let owner: Owner | undefined
let paused = false
let revision = 0
let recent: ModelSessionState['recent']
const pending = new Map<string, Pending>()
const history: (Round & { at: number; phase: ModelRoundActivity['phase']; called: string[] })[] = []
const listeners = new Set<(state: ModelSessionState) => void>()
const turns = new WeakMap<ChatInputMessage[], { traceId: string; round: number; owner?: Owner }>()

export function modelSessionState(): ModelSessionState {
  let mode: ModelSessionState['mode'] = owner ? 'active' : 'off'
  if (paused) {
    mode = 'paused'
  }
  return {
    mode,
    revision,
    agent: owner?.name,
    expiresAt: owner?.expiresAt,
    pending: pending.size,
    recent,
    history: owner
      ? [
          ...[...pending.values()].map(({ round }) =>
            describeRound(round, 'pending', [], round.createdAt),
          ),
          ...history
            .slice(0, 8)
            .map((entry) => describeRound(entry, entry.phase, entry.called, entry.at)),
        ]
      : undefined,
  }
}

function describeRound(
  { task, taskId, round, images, requestId }: Round,
  phase: ModelRoundActivity['phase'],
  tools: string[],
  at: number,
): ModelRoundActivity {
  return { task, taskId, round, images, requestId, phase, tools, at }
}

function publish() {
  revision++
  for (const listener of listeners) {
    listener(modelSessionState())
  }
}

export function onModelSessionChanged(listener: (state: ModelSessionState) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function closeSession(pause: boolean) {
  clearTimeout(owner?.timer)
  owner = undefined
  paused = pause
  changeModelRoute(pause)
  for (const item of pending.values()) {
    item.finish(new Error('会话模型已断开，当前请求已取消，未转发到原模型接口'), true)
  }
  history.length = 0
  recent = undefined
  publish()
}

export function restoreModelProvider(expectedRevision: number) {
  if (revision !== expectedRevision) {
    throw new Error('AI 连接已变化，请确认当前状态后再操作')
  }
  closeSession(false)
  return modelSessionState()
}

function renew(connection: Owner) {
  clearTimeout(connection.timer)
  connection.expiresAt = Date.now() + SESSION_MS
  connection.timer = setTimeout(() => {
    if (owner === connection) {
      closeSession(true)
    }
  }, SESSION_MS)
  connection.timer.unref()
}

export function checkModelConnection() {
  if (
    owner &&
    (!agentIsConnected(owner.sessionId) ||
      !getSettings().mcpAllowAi ||
      Date.now() >= owner.expiresAt)
  ) {
    closeSession(true)
  }
}
onAgentConnectionsChanged(checkModelConnection)

export function startModelSession() {
  const agent = requireAgent()
  checkModelConnection()
  if (!getSettings().mcpAllowAi) {
    throw new Error('请先在应用设置中允许 Agent 调用 AI')
  }
  if (owner && owner.sessionId !== agent.sessionId) {
    throw new Error('其他连接正在提供 AI 服务，无法替换')
  }
  if (!owner) {
    changeModelRoute(true)
  }
  owner ??= {
    sessionId: agent.sessionId,
    name: agent.name.replace(/[\r\n\t]/g, ' ').slice(0, 80),
    expiresAt: 0,
  }
  paused = false
  renew(owner)
  publish()
  return modelSessionState()
}

function ownSession() {
  const agent = requireAgent()
  checkModelConnection()
  if (!owner || agent.sessionId !== owner.sessionId) {
    throw new Error('当前连接未接管 AI 请求，无法读取或提交正文')
  }
  renew(owner)
  return owner
}

export function endModelSession() {
  ownSession()
  closeSession(false)
  return modelSessionState()
}

export function modelAvailable(hasProvider: boolean) {
  checkModelConnection()
  return !!owner || (!paused && hasProvider)
}

export function listModelRounds() {
  ownSession()
  return {
    state: modelSessionState(),
    requests: [...pending.values()].map((item) => item.round),
    history,
  }
}

// 允许同一 MCP 连接一边等待下一轮，一边发起和取消业务动作。
export async function waitForModelRounds(waitMs: number, signal: AbortSignal) {
  const connection = ownSession()
  signal.throwIfAborted()
  if (pending.size || !waitMs) {
    return listModelRounds()
  }
  if (connection.waiting) {
    throw new Error('此会话已有一个等待中的查询')
  }
  connection.waiting = true
  try {
    await new Promise<void>((resolve) => {
      function finish() {
        clearTimeout(timer)
        unsubscribe()
        signal.removeEventListener('abort', finish)
        resolve()
      }
      const timer = setTimeout(finish, waitMs)
      timer.unref()
      const unsubscribe = onModelSessionChanged(() => {
        if (pending.size || owner !== connection) {
          finish()
        }
      })
      signal.addEventListener('abort', finish, { once: true })
    })
    signal.throwIfAborted()
    if (owner !== connection) {
      throw new Error('接管状态已改变，请重新查看连接状态')
    }
    return listModelRounds()
  } finally {
    connection.waiting = false
  }
}

function findPending(requestId: string) {
  ownSession()
  const item = pending.get(requestId)
  if (!item || item.round.deadline <= Date.now()) {
    throw new Error('该轮请求已结束、取消或不存在，请重新读取待响应列表')
  }
  return item
}

export function readModelRound(
  requestId: string,
  offset: number,
  limit: number,
  imageIndex?: number,
) {
  const { round, input } = findPending(requestId)
  if (imageIndex !== undefined) {
    const image = input.images[imageIndex]
    if (!image) {
      throw new Error('当前请求中没有此图片编号')
    }
    return { page: { request: round, imageIndex }, image }
  }
  if (offset > input.json.length) {
    throw new Error('读取位置超过上下文长度')
  }
  const data = input.json.slice(offset, offset + limit)
  const end = offset + data.length
  return {
    page: { request: round, data, offset, nextOffset: end < input.json.length ? end : null },
  }
}

export function answerModelRound(requestId: string, answer: AgentModelReply) {
  const item = findPending(requestId)
  if (answer.error !== undefined) {
    if (answer.content !== undefined || answer.tool_calls !== undefined || !answer.error.trim()) {
      throw new Error('拒绝回答时只传入非空 error')
    }
    item.finish(new Error('会话模型未完成本轮请求：' + answer.error.trim()))
  } else {
    const response = parseModelReply(answer, item.input.tools, item.input.expectsJson)
    item.finish(response)
  }
  return {
    requestId,
    traceId: item.round.traceId,
    round: item.round.round,
    delivered: !answer.error,
  }
}

/** 每次调用都是应用自身 chat 循环中的一轮。只暂存待响应的业务输入，不另建编辑、任务或生成流程。 */
export function agentModelTurn(
  messages: ChatInputMessage[],
  task: ModelTask,
  options: ChatOptions,
) {
  checkModelConnection()
  assertModelRoute()
  const turn = turns.get(messages) ?? { traceId: randomUUID(), round: 0, owner }
  turns.set(messages, turn)
  if (paused || owner !== turn.owner) {
    throw new Error('AI 接管已暂停或连接发生变化。本轮未切换模型，请查看前台 AI 连接状态。')
  }
  if (!owner) {
    return
  }
  options.signal?.throwIfAborted()
  const input = captureModelInput(messages, options)
  const used = [...pending.values()].reduce((n, item) => n + item.input.bytes, 0)
  if (pending.size >= MAX_PENDING || used + input.bytes > MAX_INPUT_BYTES) {
    throw new Error('当前会话待处理内容过多，请减少附件或等待前一任务完成')
  }
  const now = Date.now()
  const round: Round = {
    requestId: randomUUID(),
    traceId: turn.traceId,
    taskId: usageTaskId(),
    task,
    round: ++turn.round,
    createdAt: now,
    deadline: now + REQUEST_MS,
    messageCount: input.messageCount,
    images: input.images.length,
    length: input.json.length,
    format: input.expectsJson ? 'json_object' : 'text',
    tools: input.tools.map((tool) => tool.function.name),
  }
  options.onDispatch?.()
  options.signal?.throwIfAborted()
  return new Promise<ChatMessage>((resolve, reject) => {
    const abort = () => finish(new Error('会话请求已取消'), true)
    const timer = setTimeout(
      () => finish(new Error('会话模型等待回复超时，未转交其他接口')),
      REQUEST_MS,
    )
    timer.unref()
    function finish(outcome: ChatMessage | Error, cancelled = false) {
      if (!pending.delete(round.requestId)) {
        return
      }
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', abort)
      let phase: NonNullable<ModelSessionState['recent']>['phase'] = 'received'
      const called: string[] = []
      if (outcome instanceof Error) {
        phase = cancelled ? 'cancelled' : 'failed'
        reject(outcome)
      } else {
        called.push(...(outcome.tool_calls ?? []).map((call) => call.function.name))
        resolve(outcome)
      }
      const at = Date.now()
      history.unshift({ ...round, at, phase, called })
      if (history.length > 40) {
        history.pop()
      }
      recent = describeRound(round, phase, called, at)
      publish()
    }
    pending.set(round.requestId, { round, input, finish })
    options.signal?.addEventListener('abort', abort, { once: true })
    recent = describeRound(round, 'pending', [], now)
    publish()
  }).then((answer) => {
    for (const call of answer.tool_calls ?? []) {
      options.onToolCallStart?.(call.function.name)
    }
    if (answer.content && !options.json) {
      options.onTextDelta?.(answer.content)
    }
    options.onResponse?.()
    return answer
  })
}
