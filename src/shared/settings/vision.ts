import type { AiPreset } from './ai-presets'

/**
 * 模型能否识图（接收 image_url）。图片精修的 AI 讨论、画布 AI 看图和局部重绘方案需要看图。
 * 按模型 ID 规则判断，并兼容带厂商前缀的写法（如 openai/gpt-5.4、google/gemini-2.5-pro）。
 */
export type VisionSupport = 'yes' | 'no' | 'unknown'

const YES: RegExp[] = [
  /^deepseek-flash/,
  /vision/,
  /^gpt-(4o|4\.1|4-turbo|5|6)/,
  /^chatgpt-4o/,
  /^o[134](-|$)/,
  /^gemini/,
  /^grok-(2-vision|4)/,
  /^qwen3\.\d+-(plus|flash|max)/,
  /^qwen.*-(vl|omni)/,
  /^qvq/,
  /^glm-\d+(\.\d+)?v/,
  /^kimi-k3/,
  /^claude/,
  /^pixtral/,
  /^llama-4/,
]

const NO: RegExp[] = [
  /^deepseek-(v4-pro|chat|reasoner|v3|r1|coder)/,
  /^glm-\d+(\.\d+)?(-(turbo|air|airx|flash|plus|long))?$/,
  /^qwen3-(?!vl|omni)/,
  /^gpt-3\.5/,
  /^o1-mini/,
  /^grok-3-mini/,
]

export function modelVision(model: string): VisionSupport {
  const id =
    model
      .trim()
      .toLowerCase()
      .replace(/^models\//, '')
      .split('/')
      .pop() ?? ''
  if (!id) {
    return 'unknown'
  }
  if (NO.some((rule) => rule.test(id))) {
    return 'no'
  }
  return YES.some((rule) => rule.test(id)) ? 'yes' : 'unknown'
}

/** 各预设推荐的识图模型，用于提示与识图模型的占位 */
export const VISION_SUGGESTIONS: Record<AiPreset, string> = {
  deepseek: 'deepseek-flash',
  openai: 'gpt-5.4',
  gemini: 'gemini-2.5-flash',
  grok: 'grok-4',
  qwen: 'qwen3.7-plus',
  glm: 'glm-5v-turbo',
  kimi: 'kimi-k3.1-pro',
  custom: '',
}

export interface VisionProvider {
  apiKey: string
  baseUrl: string
  model: string
}

/** 识图模型：只填模型 ID 时沿用主接口的地址和 Key；未配置或与主模型相同时返回 null */
export function visionProvider(settings: {
  apiKey: string
  baseUrl: string
  model: string
  visionModel?: string
  visionBaseUrl?: string
  visionApiKey?: string
}): VisionProvider | null {
  const model = settings.visionModel?.trim() ?? ''
  const baseUrl = settings.visionBaseUrl?.trim() || settings.baseUrl
  if (!model || (model === settings.model.trim() && baseUrl === settings.baseUrl)) {
    return null
  }
  return { apiKey: settings.visionApiKey?.trim() || settings.apiKey, baseUrl, model }
}
