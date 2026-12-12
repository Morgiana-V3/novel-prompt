import { randomUUID } from 'node:crypto'
import { validateArguments, type Schema } from '../../../shared/contracts/json-schema'
import type {
  ChatInputMessage,
  ChatMessage,
  ChatOptions,
  ToolCall,
  ToolDef,
} from '../../providers/chat/client'

export interface AgentModelReply {
  content?: string
  tool_calls?: { name: string; arguments: Record<string, unknown> }[]
  error?: string
}

/** 只提取业务输入，不能展开供应商、密钥、回调、私有推理字段或文件路径。图片按编号单独读取。 */
export function captureModelInput(messages: ChatInputMessage[], options: ChatOptions) {
  const images: { mimeType: string; data: string }[] = []
  const history = messages.map(({ role, content, tool_calls, tool_call_id }) => ({
    role,
    tool_calls,
    tool_call_id,
    content: Array.isArray(content)
      ? content.map((part) => {
          if (part.type === 'text') {
            return { type: 'text', text: part.text }
          }
          const url = part.image_url.url
          const header = /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(url)
          if (!header) {
            throw new Error('会话模型仅支持内嵌的 PNG、JPEG 和 WebP 图片')
          }
          const index = images.length
          const data = url.slice(header[0].length)
          images.push({ mimeType: header[1], data })
          return { type: 'image', index, mimeType: header[1] }
        })
      : content,
  }))
  const tools = options.tools ?? []
  const json = JSON.stringify({
    messages: history,
    tools,
    format: options.json ? 'json_object' : 'text',
    temperature: options.temperature,
  })
  const bytes = Buffer.byteLength(json) + images.reduce((n, image) => n + image.data.length, 0)
  return { json, images, tools, bytes, messageCount: history.length, expectsJson: !!options.json }
}

export function parseModelReply(
  input: AgentModelReply,
  tools: ToolDef[],
  expectsJson: boolean,
): ChatMessage {
  const calls = input.tool_calls ?? []
  if (!input.content?.trim() && !calls.length) {
    throw new Error('请返回非空正文或本轮可用的工具调用')
  }
  const toolCalls: ToolCall[] = calls.map((call) => {
    const tool = tools.find((item) => item.function.name === call.name)
    if (!tool) {
      throw new Error('工具不在本轮允许的工具清单中，请重新读取请求')
    }
    validateArguments(call.arguments, tool.function.parameters as Schema, 'tool_calls.arguments')
    return {
      id: randomUUID(),
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    }
  })
  if (!calls.length && expectsJson) {
    let parsed: unknown
    try {
      parsed = JSON.parse(input.content ?? '')
    } catch {
      throw new Error('该请求要求 JSON 对象，请勿用 Markdown 包裹正文')
    }
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
      throw new Error('该请求的正文必须是 JSON 对象')
    }
  }
  const message: ChatMessage = {
    role: 'assistant',
    content: input.content ?? null,
    ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
  }
  if (Buffer.byteLength(JSON.stringify(message)) > 1024 * 1024) {
    throw new Error('会话回复超过 1 MiB，请精简内容')
  }
  return message
}
