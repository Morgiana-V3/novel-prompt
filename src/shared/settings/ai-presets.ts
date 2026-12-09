export type AiPreset =
  'deepseek' | 'openai' | 'gemini' | 'grok' | 'qwen' | 'glm' | 'kimi' | 'custom'

// Official OpenAI-compatible Chat Completions base URLs.
// Image input support per model lives in ./vision.ts; reasoning adaptation lives in ./ai-capabilities.ts.
export const AI_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'openai',
    label: 'GPT（OpenAI）',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5.4',
    models: ['gpt-5.4', 'gpt-5.2', 'gpt-5-mini', 'gpt-4.1', 'gpt-4o', 'o4-mini', 'o3'],
  },
  {
    id: 'gemini',
    label: 'Gemini（Google）',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    models: [
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-3-flash-preview',
      'gemini-3.1-pro-preview',
    ],
  },
  {
    id: 'grok',
    label: 'Grok（xAI）',
    baseUrl: 'https://api.x.ai/v1',
    model: 'grok-4',
    models: ['grok-4', 'grok-4-fast-reasoning', 'grok-3', 'grok-3-mini'],
  },
  {
    id: 'qwen',
    label: '通义千问（百炼·北京）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.7-plus',
    models: ['qwen3.7-plus', 'qwen3.8-flash', 'qwen3.8-max'],
  },
  {
    id: 'glm',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.3',
    models: ['glm-5.3', 'glm-5.2', 'glm-5v-turbo'],
  },
  {
    id: 'kimi',
    label: 'Kimi（月之暗面）',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k3.1-pro',
    models: ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3'],
  },
  { id: 'custom', label: '自定义', baseUrl: '', model: '', models: [] },
] as const

export function inferAiPreset(baseUrl: string): AiPreset {
  const normalized = baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .toLowerCase()
  if (normalized === 'https://api.deepseek.com' || normalized === 'https://api.deepseek.com/v1') {
    return 'deepseek'
  }
  if (normalized === 'https://api.x.ai' || normalized === 'https://api.x.ai/v1') {
    return 'grok'
  }
  if (normalized.startsWith('https://generativelanguage.googleapis.com/')) {
    return 'gemini'
  }
  return AI_PRESETS.find((preset) => preset.baseUrl.toLowerCase() === normalized)?.id ?? 'custom'
}
