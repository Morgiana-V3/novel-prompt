import { authorizePaidOperation, operationSignal } from '../../infrastructure/operation-policy'
import { net } from 'electron'
import { reportUsage } from '../../infrastructure/usage-context'
import { readTokenUsage } from '../../../shared/statistics/model'
import { buildChatModelParams } from '../../../shared/settings/ai-capabilities'
import type { AiModelOption, AiModelsResult, ReasoningEffort } from '../../../shared/settings/types'

export interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  /** 思考模式的思维链；带 tools 的多轮调用必须原样回传 */
  reasoning_content?: string | null
  tool_calls?: ToolCall[]
  tool_call_id?: string
}

export interface ToolDef {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface ChatOptions {
  provider?: { apiKey: string; baseUrl: string; model: string }
  tools?: ToolDef[]
  json?: boolean
  temperature?: number
  /** 覆盖设置中的思考模式：false = 强制关闭 */
  thinking?: boolean
  signal?: AbortSignal
  /** After authorization and preflight cancellation, immediately before network dispatch. */
  onDispatch?: () => void
  /** A valid provider message was returned; this does not assert content correctness. */
  onResponse?: () => void
}

export function normalizeApiBaseUrl(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/models$/i, '')
}

const NON_CHAT_MODEL =
  /(?:^|[-_/])(embedding|embed|tts|whisper|dall-e|moderation|omni-moderation|realtime|transcribe|audio|imagen|veo|sora|babbage|davinci|rerank|text-similarity|aqa)(?:$|[-_/\d.])/i

export async function fetchAvailableModels(provider: {
  baseUrl: string
  apiKey: string
}): Promise<AiModelsResult> {
  const base = normalizeApiBaseUrl(provider.baseUrl)
  const apiKey = provider.apiKey.trim()
  if (!base) {
    throw new AiServiceError('请先填写 Base URL')
  }
  if (!apiKey) {
    throw new AiServiceError('请先填写 API Key')
  }
  const url = `${base}/models`
  try {
    const protocol = new URL(url).protocol
    if (protocol !== 'https:' && protocol !== 'http:') {
      throw new Error('Unsupported protocol')
    }
  } catch {
    throw new AiServiceError(`AI 服务地址无效，请检查 Base URL：${url}`)
  }
  const timeout = AbortSignal.timeout(15_000)
  let res: Response
  let text: string
  try {
    res = await net.fetch(url, {
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: timeout,
    })
    text = await res.text()
  } catch (error) {
    if (timeout.aborted) {
      throw new AiServiceError('拉取模型列表超时，请检查网络或代理')
    }
    const raw = error instanceof Error ? error.message : String(error)
    throw new AiServiceError(`无法拉取模型列表：${raw.slice(0, 120)}`)
  }
  if (!res.ok) {
    throw httpError(res.status, serverDetail(text, apiKey))
  }
  let parsed: {
    data?: { id?: string; owned_by?: string }[]
    models?: { id?: string; name?: string }[]
  }
  try {
    parsed = JSON.parse(text) as typeof parsed
  } catch {
    throw new AiServiceError('服务端返回的模型列表不是有效 JSON')
  }
  let rawItems: { id: string; ownedBy?: string }[] = []
  if (Array.isArray(parsed.data)) {
    rawItems = parsed.data.map((item) => ({ id: item?.id ?? '', ownedBy: item?.owned_by }))
  } else if (Array.isArray(parsed.models)) {
    rawItems = parsed.models.map((item) => ({
      id: item?.id ?? item?.name ?? '',
      ownedBy: undefined,
    }))
  }
  const seen = new Set<string>()
  const models: AiModelOption[] = []
  for (const item of rawItems) {
    const cleanId = item.id.trim().replace(/^models\//i, '')
    if (!cleanId || seen.has(cleanId) || NON_CHAT_MODEL.test(cleanId)) {
      continue
    }
    seen.add(cleanId)
    models.push({ id: cleanId, ...(item.ownedBy ? { ownedBy: item.ownedBy } : {}) })
  }
  models.sort((left, right) => left.id.localeCompare(right.id))
  return { models, source: 'remote' }
}

export type ChatPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
export type ChatInputMessage = Omit<ChatMessage, 'content'> & {
  content: string | null | ChatPart[]
}

export const hasImages = (messages: ChatInputMessage[]) =>
  messages.some(
    (message) =>
      Array.isArray(message.content) && message.content.some((part) => part.type === 'image_url'),
  )

export async function requestChat(
  messages: ChatInputMessage[],
  settings: { apiKey: string; baseUrl: string; model: string; reasoningEffort: ReasoningEffort },
  opts: ChatOptions = {},
): Promise<ChatMessage> {
  const { reasoningEffort } = settings
  const { apiKey, baseUrl, model } = opts.provider ?? settings
  if (!apiKey) {
    throw new Error('请先在「设置」中填写 AI 服务的 API Key')
  }
  const url = `${normalizeApiBaseUrl(baseUrl)}/chat/completions`
  const thinkingOn = opts.thinking !== false && reasoningEffort !== 'off'

  const body: Record<string, unknown> = {
    model: model.trim().replace(/^models\//i, ''),
    messages,
    ...buildChatModelParams({
      baseUrl,
      model,
      reasoningEffort,
      temperature: opts.temperature,
      thinking: opts.thinking,
      hasTools: Boolean(opts.tools?.length),
    }),
  }
  if (opts.tools?.length) {
    body.tools = opts.tools
  }
  if (opts.json) {
    body.response_format = { type: 'json_object' }
  }

  // 单次请求的上限：网络卡住时不再无限显示「AI 思考中」。思考越深允许越久。
  const resolveLimitMs = () => {
    if (!thinkingOn) {
      return 120_000
    }
    if (reasoningEffort === 'low') {
      return 180_000
    }
    return 300_000
  }
  const limitMs = resolveLimitMs()
  const payload = JSON.stringify(body)
  let provider = '自定义接口'
  try {
    provider = new URL(url).origin
  } catch {
    /* Network layer provides the actionable URL error. */
  }
  const requestSignal = opts.signal ?? operationSignal()
  await authorizePaidOperation(
    {
      kind: 'ai.chat',
      provider,
      description: `调用 AI 模型 ${model}`,
      quantity: 1,
      unit: 'tokens',
      confirmManual: false,
    },
    requestSignal,
  )
  let recorded = false
  try {
    const reply = await requestOnce(
      url,
      apiKey,
      payload,
      limitMs,
      requestSignal,
      (usage) => {
        recorded = true
        reportUsage(provider, model, readTokenUsage(usage))
      },
      opts.onDispatch,
    )
    opts.onResponse?.()
    validateReply(reply, opts.tools)
    return reply
  } catch (error) {
    throw hasImages(messages) ? visionError(error, model) : error
  } finally {
    if (!recorded) {
      reportUsage(provider, model, readTokenUsage(undefined))
    }
  }
}

export class AiServiceError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly detail = '',
  ) {
    super(message)
    this.name = 'AiServiceError'
  }
}

export function paidChatError(reason: string): AiServiceError {
  return new AiServiceError(`${reason}。服务端可能已处理并计费，请核对用量，确认后再手动重试。`)
}

function validateReply(reply: ChatMessage, tools?: ToolDef[]): void {
  if (reply.content != null && typeof reply.content !== 'string') {
    throw paidChatError('AI 返回的消息内容格式无效')
  }
  const calls = reply.tool_calls ?? []
  if (!Array.isArray(calls)) {
    throw paidChatError('AI 返回的工具调用格式无效')
  }
  if (!reply.content?.trim() && !calls.length) {
    throw paidChatError('AI 返回了空内容')
  }
  const ids = new Set<string>()
  for (const call of calls) {
    if (
      typeof call?.id !== 'string' ||
      !call.id.trim() ||
      ids.has(call.id) ||
      call.type !== 'function' ||
      !tools?.some((tool) => tool.function.name === call.function?.name)
    ) {
      throw paidChatError('AI 返回了无效或未提供的工具调用')
    }
    ids.add(call.id)
    let args: unknown
    try {
      args = JSON.parse(call.function.arguments)
    } catch {
      throw paidChatError('AI 返回的工具参数不是有效 JSON')
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw paidChatError('AI 返回的工具参数不是 JSON 对象')
    }
  }
}

/** 模型不接收图片输入（纯文本模型收到 image_url） */
export class VisionUnsupportedError extends AiServiceError {
  constructor(
    readonly model: string,
    detail: string,
  ) {
    super(
      `模型 ${model} 不支持图片输入。图片精修的 AI 讨论和局部重绘方案需要识图：请在「设置 → AI 服务 → 模型接口」改用支持识图的模型，或配置识图模型${detail ? `（服务端说明：${detail}）` : ''}`,
      400,
      detail,
    )
    this.name = 'VisionUnsupportedError'
  }
}

/**
 * 带图请求被拒时，判断是否因为模型不支持图片：各家措辞不同
 * （DeepSeek：unknown variant `image_url`；其他常见 image / vision / multimodal / 多模态）。
 * 图片过大、格式不对等问题不算，避免误判后丢掉图片。
 */
function visionError(error: unknown, model: string): unknown {
  if (
    error instanceof AiServiceError &&
    !(error instanceof VisionUnsupportedError) &&
    error.status !== undefined &&
    [400, 415, 422].includes(error.status) &&
    /image|vision|multi-?modal|unknown variant|多模态|图片|图像|视觉/i.test(error.detail) &&
    !/too large|exceed|resolution|decode|corrupt|invalid image|image format|过大|超过|解码|损坏/i.test(
      error.detail,
    )
  ) {
    return new VisionUnsupportedError(model, error.detail)
  }
  return error
}

/** 从响应体里取出服务端说明，截断并去掉可能回显的 Key */
function serverDetail(text: string, apiKey: string): string {
  let detail = text
  try {
    const errorBody = JSON.parse(text) as {
      error?: { message?: string } | string
      message?: string
    }
    const message =
      (typeof errorBody.error === 'string' ? errorBody.error : errorBody.error?.message) ??
      errorBody.message
    if (typeof message === 'string') {
      detail = message
    }
  } catch {
    /* 不是 JSON（如网关返回的 HTML），用原文 */
  }
  detail = detail
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (apiKey) {
    detail = detail.split(apiKey).join('***')
  }
  return detail.length > 300 ? detail.slice(0, 300) + '…' : detail
}

function httpError(status: number, detail: string): AiServiceError {
  const tail = detail ? `：${detail}` : ''
  if (status === 401 || status === 403) {
    return new AiServiceError(
      `AI 服务拒绝了 API Key（HTTP ${status}），请在「设置」检查 Key 是否正确、是否过期${tail}`,
      status,
      detail,
    )
  }
  if (status === 402) {
    return new AiServiceError(`AI 服务账户余额不足（HTTP 402），请充值后重试${tail}`)
  }
  if (status === 404) {
    return new AiServiceError(
      `AI 服务找不到接口或模型（HTTP 404），请检查 Base URL 和模型名称${tail}`,
    )
  }
  if (status === 429) {
    return paidChatError(`AI 服务限流（HTTP 429）${tail}`)
  }
  if (status === 408 || status === 504) {
    return paidChatError(`AI 服务请求超时（HTTP ${status}）${tail}`)
  }
  if (status >= 500) {
    return paidChatError(`AI 服务暂时不可用（HTTP ${status}）${tail}`)
  }
  return new AiServiceError(`AI 服务请求失败（HTTP ${status}）${tail}`, status, detail)
}

async function requestOnce(
  url: string,
  apiKey: string,
  payload: string,
  limitMs: number,
  signal: AbortSignal | undefined,
  onUsage: (usage: unknown) => void,
  onDispatch?: () => void,
): Promise<ChatMessage> {
  if (signal?.aborted) {
    throw new Error('已取消')
  }
  try {
    const protocol = new URL(url).protocol
    if (protocol !== 'https:' && protocol !== 'http:') {
      throw new Error('Unsupported protocol')
    }
  } catch {
    throw new AiServiceError(`AI 服务地址无效，请检查「设置」里的 Base URL：${url}`)
  }
  const timeout = AbortSignal.timeout(limitMs)
  onDispatch?.()
  let res: Response
  let text: string
  try {
    res = await net.fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: payload,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    text = await res.text()
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    if (timeout.aborted) {
      throw paidChatError(`AI 请求超时，${Math.round(limitMs / 1000)} 秒内未收到完整响应`)
    }
    const raw = error instanceof Error ? error.message : String(error)
    if (/Failed to parse URL|Invalid URL/i.test(raw)) {
      throw new AiServiceError(`AI 服务地址无效，请检查「设置」里的 Base URL：${url}`)
    }
    const resolveHint = () => {
      if (/NAME_NOT_RESOLVED/i.test(raw)) {
        return '域名无法解析，请检查 Base URL 或网络' as const
      }
      if (/PROXY|TUNNEL/i.test(raw)) {
        return '代理连接失败，请检查代理设置' as const
      }
      if (/CERT|SSL/i.test(raw)) {
        return '证书校验失败，可能被代理或安全软件拦截' as const
      }
      return '网络连接失败，请检查网络或代理' as const
    }
    const hint = resolveHint()
    throw paidChatError(`AI 请求发生网络异常：${hint}（${raw.slice(0, 120)}）`)
  }
  if (!res.ok) {
    throw httpError(res.status, serverDetail(text, apiKey))
  }
  if (!text.trim()) {
    throw paidChatError('AI 服务返回了空响应')
  }
  let data: {
    choices?: {
      message?: Omit<ChatMessage, 'content'> & {
        content?: string | null | { type?: string; text?: string }[]
        refusal?: string | null
      }
    }[]
    usage?: unknown
  }
  try {
    data = JSON.parse(text)
  } catch {
    throw paidChatError(
      `AI 服务返回的不是有效数据，请检查 Base URL 是否指向 OpenAI 兼容接口：${serverDetail(text, apiKey).slice(0, 120)}`,
    )
  }
  onUsage(data?.usage)
  const msg = data?.choices?.[0]?.message
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    throw paidChatError('AI 服务响应缺少有效消息')
  }
  let normalizedContent: string | null = null
  if (typeof msg.content === 'string') {
    normalizedContent = msg.content
  } else if (Array.isArray(msg.content)) {
    normalizedContent = msg.content
      .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
      .join('')
  } else if (typeof msg.refusal === 'string' && msg.refusal.trim()) {
    normalizedContent = msg.refusal.trim()
  }
  const out: ChatMessage = { role: 'assistant', content: normalizedContent }
  if (msg.reasoning_content) {
    out.reasoning_content = msg.reasoning_content
  }
  if (msg.tool_calls != null) {
    out.tool_calls = msg.tool_calls
  }
  return out
}

/** 从模型输出中提取 JSON 对象 */
export function extractJson<T>(text: string): T {
  // A valid JSON reply can itself contain Markdown fences inside string values.
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    /* Also accept prose/fenced wrappers below. */
  }
  if (parsed !== undefined) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw paidChatError('AI 回复的 JSON 不是约定的对象')
    }
    return parsed as T
  }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text)
  for (const src of [text, ...(fenced ? [fenced[1]] : [])]) {
    const start = src.indexOf('{')
    const end = src.lastIndexOf('}')
    if (start < 0 || end < start) {
      continue
    }
    try {
      return JSON.parse(src.slice(start, end + 1)) as T
    } catch {
      /* Try the fenced block before reporting an invalid result. */
    }
  }
  throw paidChatError('无法从 AI 回复中解析有效 JSON')
}
