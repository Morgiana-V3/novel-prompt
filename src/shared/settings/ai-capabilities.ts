import type { ReasoningEffort } from './types'

export type AiVendor =
  'deepseek' | 'openai' | 'gemini' | 'grok' | 'kimi' | 'qwen' | 'glm' | 'custom'

export interface ReasoningCapability {
  supported: boolean
  label: string
  options: ReasoningEffort[]
  note?: string
}

export function normalizeModelId(model: string): string {
  return (
    model
      .trim()
      .toLowerCase()
      .replace(/^models\//, '')
      .split('/')
      .pop() ?? ''
  )
}

export function detectAiVendor(baseUrl: string, model: string): AiVendor {
  const url = baseUrl.trim().toLowerCase()
  const id = normalizeModelId(model)
  if (/deepseek/i.test(url) || /^deepseek/i.test(id)) {
    return 'deepseek'
  }
  if (/generativelanguage\.googleapis\.com/i.test(url) || /^gemini/i.test(id)) {
    return 'gemini'
  }
  if (/api\.x\.ai/i.test(url) || /^grok/i.test(id)) {
    return 'grok'
  }
  if (/api\.openai\.com/i.test(url) || /^(gpt-|chatgpt-|o[134](?:-|$))/i.test(id)) {
    return 'openai'
  }
  if (/moonshot/i.test(url) || /^kimi-/i.test(id)) {
    return 'kimi'
  }
  if (/dashscope/i.test(url) || /^(qwen|qvq)/i.test(id)) {
    return 'qwen'
  }
  if (/bigmodel\.cn/i.test(url) || /^glm-/i.test(id)) {
    return 'glm'
  }
  return 'custom'
}

// Astra 工具请求需要 Responses。按系列识别，不能只匹配某一代的完整模型名。
const ASTRA = /^gpt-6(?:\.\d+)?-astra(?:-|$)/
const SOL_RESPONSES = /^gpt-6\.[12]-sol(?:-|$)/
const TERRA_RESPONSES = /^gpt-6\.1-terra(?:-|$)/

export function usesResponsesApi(model: string): boolean {
  const id = normalizeModelId(model)
  return ASTRA.test(id) || SOL_RESPONSES.test(id) || TERRA_RESPONSES.test(id)
}

export function chatProtocol(model: string): 'responses' | 'chat/completions' {
  return usesResponsesApi(model) ? 'responses' : 'chat/completions'
}

export function responsesReasoningEffort(model: string, effort: ReasoningEffort) {
  if (effort === 'off') {
    return TERRA_RESPONSES.test(normalizeModelId(model)) ? 'none' : 'low'
  }
  return effort === 'max' ? 'xhigh' : effort
}

export function modelReasoningCapability(baseUrl: string, model: string): ReasoningCapability {
  const vendor = detectAiVendor(baseUrl, model)
  const id = normalizeModelId(model)

  if (vendor === 'deepseek') {
    return {
      supported: true,
      label: 'DeepSeek 思考模式',
      options: ['off', 'low', 'high', 'max'],
    }
  }

  if (vendor === 'openai') {
    if (usesResponsesApi(id)) {
      const canDisable = responsesReasoningEffort(id, 'off') === 'none'
      return {
        supported: true,
        label: 'OpenAI 思考强度',
        options: canDisable
          ? ['off', 'low', 'medium', 'high', 'max']
          : ['low', 'medium', 'high', 'max'],
        note: canDisable
          ? '此模型通过 Responses 接口调用工具。'
          : '此模型使用 Responses 接口，调用工具时保留思考强度。若原设置为关闭，按低档发送。',
      }
    }
    if (/^gpt-6-(sol|luna)(?:-|$)/i.test(id)) {
      return {
        supported: true,
        label: 'OpenAI 思考强度',
        options: ['off', 'low', 'medium', 'high'],
        note: '带工具调用时将按 OpenAI 规范自动调整思考模式。',
      }
    }
    if (/^gpt-[56](?:[.-]|$)/i.test(id)) {
      return {
        supported: true,
        label: 'OpenAI 思考强度',
        options: ['off', 'low', 'medium', 'high'],
      }
    }
    if (/^o[134](?:-|$)/i.test(id)) {
      return {
        supported: true,
        label: 'OpenAI 思考强度',
        options: ['low', 'medium', 'high'],
        note: 'o 系列推理模型始终启用思考，不支持完全关闭。',
      }
    }
    return { supported: false, label: '思考强度', options: [] }
  }

  if (vendor === 'gemini') {
    if (/^gemini-2\.5-pro/i.test(id)) {
      return {
        supported: true,
        label: 'Gemini 思考强度',
        options: ['low', 'medium', 'high'],
        note: 'Gemini 2.5 Pro 不支持关闭思考。',
      }
    }
    if (/^gemini-2\.5/i.test(id)) {
      return {
        supported: true,
        label: 'Gemini 思考强度',
        options: ['off', 'low', 'medium', 'high'],
      }
    }
    if (/^gemini-[34]/i.test(id)) {
      return {
        supported: true,
        label: 'Gemini 思考强度',
        options: ['low', 'medium', 'high'],
        note: 'Gemini 3 / 4 默认启用内置思考，不支持完全关闭。',
      }
    }
    return { supported: false, label: '思考强度', options: [] }
  }

  if (vendor === 'grok') {
    if (/^grok-3-mini/i.test(id)) {
      return {
        supported: true,
        label: 'Grok 思考强度',
        options: ['low', 'high'],
      }
    }
    if (/^grok-4.*reasoning/i.test(id)) {
      return {
        supported: true,
        label: 'Grok 思考强度',
        options: ['low', 'medium', 'high'],
      }
    }
    return { supported: false, label: '思考强度', options: [] }
  }

  return { supported: false, label: '思考强度', options: [] }
}

/** 根据厂商与具体模型适配 Chat Completions 的思考与采样参数，避免不兼容参数触发 400。 */
export function buildChatModelParams(params: {
  baseUrl: string
  model: string
  reasoningEffort: ReasoningEffort
  temperature?: number
  thinking?: boolean
  hasTools?: boolean
}): Record<string, unknown> {
  const { baseUrl, model, reasoningEffort, hasTools } = params
  const vendor = detectAiVendor(baseUrl, model)
  const id = normalizeModelId(model)
  const thinkingOn = params.thinking !== false && reasoningEffort !== 'off'
  const cappedEffort = reasoningEffort === 'max' ? 'high' : reasoningEffort
  const out: Record<string, unknown> = {}

  if (vendor === 'deepseek') {
    out.thinking = { type: thinkingOn ? 'enabled' : 'disabled' }
    if (thinkingOn) {
      out.reasoning_effort = reasoningEffort === 'medium' ? 'low' : reasoningEffort
    } else {
      out.temperature = params.temperature ?? 0.7
    }
    return out
  }

  if (vendor === 'openai') {
    if (/^gpt-6-(sol|luna)(?:-|$)/i.test(id)) {
      out.reasoning_effort = hasTools || !thinkingOn ? 'none' : cappedEffort
      return out
    }
    if (/^gpt-[56](?:[.-]|$)/i.test(id)) {
      // GPT-5/6 系列对 temperature 有限制，统一使用官方默认采样参数。
      if (thinkingOn) {
        out.reasoning_effort = cappedEffort
      } else if (/^gpt-5(?:-mini|-nano)?$/i.test(id)) {
        out.reasoning_effort = 'minimal'
      } else {
        out.reasoning_effort = 'none'
      }
      return out
    }
    if (/^o[134](?:-|$)/i.test(id)) {
      // o 系列推理模型拒绝自定义 temperature，且不接受 reasoning_effort: 'none'。
      out.reasoning_effort = thinkingOn ? cappedEffort : 'low'
      return out
    }
    out.temperature = params.temperature ?? 0.7
    return out
  }

  if (vendor === 'gemini') {
    if (/^gemini-2\.5-pro/i.test(id)) {
      out.reasoning_effort = thinkingOn ? cappedEffort : 'low'
      return out
    }
    if (/^gemini-2\.5/i.test(id)) {
      out.reasoning_effort = thinkingOn ? cappedEffort : 'none'
      if (!thinkingOn) {
        out.temperature = params.temperature ?? 0.7
      }
      return out
    }
    if (/^gemini-[34]/i.test(id)) {
      out.reasoning_effort = thinkingOn ? cappedEffort : 'low'
      return out
    }
    out.temperature = params.temperature ?? 0.7
    return out
  }

  if (vendor === 'grok') {
    if (/^grok-3-mini/i.test(id)) {
      if (thinkingOn) {
        out.reasoning_effort =
          reasoningEffort === 'high' || reasoningEffort === 'max' ? 'high' : 'low'
      }
      return out
    }
    if (/^grok-4.*reasoning/i.test(id)) {
      if (thinkingOn) {
        out.reasoning_effort = cappedEffort
      }
      return out
    }
    // 普通 grok-4 等模型不接受 reasoning_effort 参数，只传默认采样参数或 temperature。
    if (!/^grok-4(?:-|$)/i.test(id)) {
      out.temperature = params.temperature ?? 0.7
    }
    return out
  }

  if (vendor === 'kimi') {
    return out
  }

  out.temperature = params.temperature ?? 0.7
  return out
}

/** 估算各厂商/模型的上下文窗口上限（token），用于自动上下文压缩阈值计算。 */
export function estimateModelContextWindow(baseUrl: string, model: string): number {
  const vendor = detectAiVendor(baseUrl, model)
  const id = normalizeModelId(model)

  if (vendor === 'gemini') {
    return 1_000_000
  }
  if (vendor === 'openai') {
    if (/^(gpt-[56]|o[34])/i.test(id)) {
      return 200_000
    }
    return 128_000
  }
  if (vendor === 'grok') {
    return 131_072
  }
  if (vendor === 'deepseek') {
    return 128_000
  }
  if (vendor === 'kimi' || vendor === 'qwen' || vendor === 'glm') {
    return 128_000
  }
  return 64_000
}

/** 已知支持 OpenAI `stream_options: { include_usage: true }` 的主流厂商。 */
export function supportsStreamUsageOption(baseUrl: string, model: string): boolean {
  const vendor = detectAiVendor(baseUrl, model)
  return (
    vendor === 'openai' ||
    vendor === 'deepseek' ||
    vendor === 'gemini' ||
    vendor === 'grok' ||
    vendor === 'qwen' ||
    vendor === 'kimi'
  )
}
