import type { ChatInputMessage, ChatMessage, ChatOptions, ToolCall } from './client'
import type { ReasoningEffort } from '../../../shared/settings/types'
import { responsesReasoningEffort } from '../../../shared/settings/ai-capabilities'

export interface ResponseReasoningItem {
  type: 'reasoning'
  id: string
  encrypted_content?: string
  summary: unknown[]
}

interface FunctionItem {
  type: 'function_call'
  call_id: string
  name: string
  arguments: string
}

interface MessageItem {
  type: 'message'
  content: { type: string; text?: string; refusal?: string }[]
}

interface ResponseResult {
  status?: string
  output?: (FunctionItem | MessageItem | ResponseReasoningItem)[]
  usage?: {
    input_tokens?: number
    output_tokens?: number
    total_tokens?: number
    input_tokens_details?: unknown
    output_tokens_details?: unknown
  }
  error?: { message?: string }
}

type StreamCallbacks = Pick<ChatOptions, 'onTextDelta' | 'onToolCallStart' | 'onReasoningDelta'>

export function responsesBody(
  messages: ChatInputMessage[],
  model: string,
  options: ChatOptions,
  effort: ReasoningEffort,
  stream: boolean,
) {
  const input: Record<string, unknown>[] = []
  const seen = new Set<string>()
  for (const message of messages) {
    if (message.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: message.content ?? '',
      })
      continue
    }
    for (const item of message.responseReasoning ?? []) {
      if (!seen.has(item.id)) {
        input.push({ ...item })
        seen.add(item.id)
      }
    }
    if (message.content) {
      const content = Array.isArray(message.content)
        ? message.content.map((part) =>
            part.type === 'text'
              ? { type: 'input_text', text: part.text }
              : { type: 'input_image', image_url: part.image_url.url },
          )
        : message.content
      input.push({ role: message.role, content })
    }
    for (const call of message.tool_calls ?? []) {
      input.push({ type: 'function_call', call_id: call.id, ...call.function })
    }
  }
  const reasoningEffort = responsesReasoningEffort(
    model,
    options.thinking === false ? 'off' : effort,
  )
  return {
    model: model.trim().replace(/^models\//i, ''),
    input,
    store: false,
    include: ['reasoning.encrypted_content'],
    reasoning: { effort: reasoningEffort },
    tools: options.tools?.map((tool) => ({ type: 'function', ...tool.function, strict: false })),
    text: options.json ? { format: { type: 'json_object' } } : undefined,
    stream,
  }
}

export async function readResponsesReply(
  res: Response,
  onUsage: (usage: unknown) => void,
  callbacks: StreamCallbacks | undefined,
  error: (detail: string) => Error,
): Promise<ChatMessage> {
  function decode<T>(payload: string): T {
    try {
      return JSON.parse(payload) as T
    } catch {
      throw error('Responses 返回了无法解析的 JSON')
    }
  }
  const streaming = res.headers.get('content-type')?.includes('text/event-stream')
  let result: ResponseResult | undefined
  if (streaming && res.body) {
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    function consume(line: string) {
      if (!line.startsWith('data:')) {
        return
      }
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') {
        return
      }
      const event = decode<{
        type: string
        delta?: string
        item?: FunctionItem
        response?: ResponseResult
        message?: string
      }>(data)
      if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
        callbacks?.onTextDelta?.(event.delta ?? '')
      }
      if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') {
        callbacks?.onToolCallStart?.(event.item.name)
      }
      if (event.type === 'response.completed') {
        result = event.response
      }
      if (['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
        throw error(event.response?.error?.message ?? event.message ?? 'Responses 请求未完成')
      }
    }
    try {
      while (!result) {
        const chunk = await reader.read()
        buffer += decoder.decode(chunk.value, { stream: !chunk.done })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          consume(line)
        }
        if (chunk.done) {
          consume(buffer)
          break
        }
      }
    } finally {
      reader.releaseLock()
    }
  } else {
    result = decode<ResponseResult>(await res.text())
  }
  if (result?.status !== 'completed' || !Array.isArray(result.output)) {
    throw error(result?.error?.message ?? 'Responses 未返回完整结果')
  }
  const usage = result.usage
  onUsage(
    usage && {
      prompt_tokens: usage.input_tokens,
      completion_tokens: usage.output_tokens,
      total_tokens: usage.total_tokens,
      prompt_tokens_details: usage.input_tokens_details,
      completion_tokens_details: usage.output_tokens_details,
    },
  )
  const calls: ToolCall[] = []
  const reasoning: ResponseReasoningItem[] = []
  const text: string[] = []
  for (const item of result.output) {
    if (item.type === 'function_call') {
      calls.push({
        id: item.call_id,
        type: 'function',
        function: { name: item.name, arguments: item.arguments },
      })
    }
    if (item.type === 'message') {
      for (const part of item.content) {
        text.push(part.text ?? part.refusal ?? '')
      }
    }
    if (item.type === 'reasoning') {
      reasoning.push(item)
    }
  }
  const content = text.join('') || null
  if (!streaming && content) {
    callbacks?.onTextDelta?.(content)
  }
  return {
    role: 'assistant',
    content,
    tool_calls: calls.length ? calls : undefined,
    responseReasoning: calls.length ? reasoning : undefined,
  }
}
