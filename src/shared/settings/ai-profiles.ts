import { inferAiPreset } from './ai-presets'
import type { AiModelProfile, ReasoningEffort, Settings } from './types'

const VALID_EFFORTS = new Set<ReasoningEffort>(['off', 'low', 'medium', 'high', 'max'])

function cleanEffort(value: unknown, fallback: ReasoningEffort = 'low'): ReasoningEffort {
  return typeof value === 'string' && VALID_EFFORTS.has(value as ReasoningEffort)
    ? (value as ReasoningEffort)
    : fallback
}

export function aiProfileLabel(profile: Pick<AiModelProfile, 'name' | 'model'>): string {
  return profile.name.trim() || profile.model.trim() || '未命名模型'
}

export function aiProfileConfigured(profile: Pick<AiModelProfile, 'apiKey' | 'baseUrl' | 'model'>) {
  return Boolean(profile.apiKey.trim() && profile.baseUrl.trim() && profile.model.trim())
}

function cleanProfile(raw: Partial<AiModelProfile>, index: number): AiModelProfile {
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `profile-${index + 1}`
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  return {
    id,
    name: name || model || `模型配置 ${index + 1}`,
    aiPreset: raw.aiPreset ?? inferAiPreset(baseUrl),
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
    baseUrl,
    model,
    reasoningEffort: cleanEffort(raw.reasoningEffort),
    visionModel: typeof raw.visionModel === 'string' ? raw.visionModel.trim() : '',
    visionBaseUrl: typeof raw.visionBaseUrl === 'string' ? raw.visionBaseUrl.trim() : '',
    visionApiKey: typeof raw.visionApiKey === 'string' ? raw.visionApiKey : '',
  }
}

export function profileFromTopLevel(settings: Settings, id = 'default'): AiModelProfile {
  const baseUrl = settings.baseUrl ?? ''
  const model = settings.model ?? ''
  return {
    id,
    name: model.trim() || '默认模型',
    aiPreset: settings.aiPreset ?? inferAiPreset(baseUrl),
    apiKey: settings.apiKey ?? '',
    baseUrl,
    model,
    reasoningEffort: cleanEffort(settings.reasoningEffort),
    visionModel: settings.visionModel?.trim() ?? '',
    visionBaseUrl: settings.visionBaseUrl?.trim() ?? '',
    visionApiKey: settings.visionApiKey ?? '',
  }
}

/** 归一化多模型预设，并把当前选中预设同步镜像到顶层字段，保证既有调用与 MCP 无缝兼容。 */
export function normalizeAiProfiles(settings: Settings): Settings {
  const rawList = Array.isArray(settings.aiProfiles) ? settings.aiProfiles : []
  const seen = new Set<string>()
  const profiles: AiModelProfile[] = []
  for (const item of rawList) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const cleaned = cleanProfile(item, profiles.length)
    if (seen.has(cleaned.id)) {
      cleaned.id = `${cleaned.id}-${profiles.length + 1}`
    }
    seen.add(cleaned.id)
    profiles.push(cleaned)
  }
  if (!profiles.length) {
    profiles.push(profileFromTopLevel(settings))
  }
  const active =
    profiles.find((profile) => profile.id === settings.activeAiProfileId) ?? profiles[0]!
  return {
    ...settings,
    aiProfiles: profiles,
    activeAiProfileId: active.id,
    aiPreset: active.aiPreset ?? inferAiPreset(active.baseUrl),
    apiKey: active.apiKey,
    baseUrl: active.baseUrl,
    model: active.model,
    reasoningEffort: active.reasoningEffort,
    visionModel: active.visionModel ?? '',
    visionBaseUrl: active.visionBaseUrl ?? '',
    visionApiKey: active.visionApiKey ?? '',
  }
}

export function resolveAiProfiles(settings: Settings | null | undefined): {
  profiles: AiModelProfile[]
  active: AiModelProfile | null
  activeId: string
} {
  if (!settings) {
    return { profiles: [], active: null, activeId: '' }
  }
  const normalized = normalizeAiProfiles(settings)
  const profiles = normalized.aiProfiles ?? []
  const active =
    profiles.find((profile) => profile.id === normalized.activeAiProfileId) ?? profiles[0] ?? null
  return { profiles, active, activeId: active?.id ?? '' }
}
