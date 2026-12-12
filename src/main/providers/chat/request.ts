import {
  buildChatModelParams,
  chatProtocol,
  supportsStreamUsageOption,
} from '../../../shared/settings/ai-capabilities'
import type { ReasoningEffort } from '../../../shared/settings/types'
import type { ChatInputMessage, ChatOptions } from './client'
import { responsesBody } from './responses'

export function normalizeApiBaseUrl(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(?:chat\/completions|responses)$/i, '')
    .replace(/\/models$/i, '')
}

/** 先确定实际模型的协议，再用同一分支构造路径和正文。此处不读取密钥或发送请求。 */
export function prepareChatRequest(
  messages: ChatInputMessage[],
  config: { baseUrl: string; model: string; reasoningEffort: ReasoningEffort },
  options: ChatOptions,
) {
  const { baseUrl, model, reasoningEffort } = config
  const protocol = chatProtocol(model)
  const url = normalizeApiBaseUrl(baseUrl) + '/' + protocol
  const streaming = Boolean((options.onTextDelta || options.onReasoningDelta) && !options.json)
  if (protocol === 'responses') {
    return {
      url,
      protocol,
      streaming,
      body: responsesBody(messages, model, options, reasoningEffort, streaming),
    }
  }

  const body: Record<string, unknown> = {
    model: model.trim().replace(/^models\//i, ''),
    messages,
    ...buildChatModelParams({
      baseUrl,
      model,
      reasoningEffort,
      temperature: options.temperature,
      thinking: options.thinking,
      hasTools: Boolean(options.tools?.length),
    }),
  }
  if (streaming) {
    body.stream = true
    if (supportsStreamUsageOption(baseUrl, model)) {
      body.stream_options = { include_usage: true }
    }
  }
  if (options.tools?.length) {
    body.tools = options.tools
  }
  if (options.json) {
    body.response_format = { type: 'json_object' }
  }
  return { url, protocol, streaming, body }
}
