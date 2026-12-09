import {
  tagCompletionLimit,
  DEFAULT_TAG_COMPLETION_LIMIT,
} from '../../../shared/settings/tag-completion'
import { copyFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import type { Settings } from '../../../shared/settings/types'
import { inferAiPreset } from '../../../shared/settings/ai-presets'
import { normalizeAiProfiles } from '../../../shared/settings/ai-profiles'
import { quarantine, writeFileAtomic } from '../../infrastructure/atomic-file'
import { dataFile } from '../../infrastructure/paths'

export const DEFAULT_MODEL = 'deepseek-flash'
/** 已下线的旧模型名，读取设置时自动迁移到 V4.1-Flash */
const LEGACY_MODELS = new Set(['deepseek-chat', 'deepseek-reasoner'])

const DEFAULTS: Settings = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: DEFAULT_MODEL,
  reasoningEffort: 'low',
  minPostCount: 10,
  tagCompletionLimit: DEFAULT_TAG_COMPLETION_LIMIT,
  naiVersion: 'v4.5',
  translateMinCount: 50,
  naiToken: '',
  agentFreeOnly: true,
  naiAutoSave: false,
  mcpAllowAi: false,
  mcpAllowGenerate: false,
  visionModel: '',
  visionBaseUrl: '',
  visionApiKey: '',
}

let cache: Settings | null = null
let cacheMtime = 0

const mtimeOf = (file: string) => (existsSync(file) ? statSync(file).mtimeMs : 0)

function parseFile(file: string): Partial<Settings> | undefined {
  try {
    const storedValue = JSON.parse(readFileSync(file, 'utf8'))
    return storedValue && typeof storedValue === 'object' && !Array.isArray(storedValue)
      ? storedValue
      : undefined
  } catch {
    return undefined
  }
}

/**
 * 读取设置。文件被其他进程改过（例如界面里改了设置，而 MCP 进程还在运行）时自动重新读取。
 * 文件损坏时不静默清空：坏文件改名留存，并尝试从上一次保存的备份恢复（API Key、Token 不丢）。
 */
export function getSettings(): Settings {
  const file = dataFile('settings.json')
  const mtime = mtimeOf(file)
  if (cache && mtime === cacheMtime) {
    return cache
  }
  let saved: Partial<Settings> = {}
  let restored = false
  const parsed = mtime ? parseFile(file) : undefined
  if (parsed) {
    saved = parsed
  } else {
    if (mtime) {
      quarantine(file)
    }
    // A previous repair may have quarantined the main file but failed to write it back.
    const backup = parseFile(`${file}.bak`)
    if (backup) {
      saved = backup
      restored = true
    }
  }
  if (
    !saved.aiPreset &&
    inferAiPreset(saved.baseUrl ?? DEFAULTS.baseUrl) === 'deepseek' &&
    saved.model &&
    LEGACY_MODELS.has(saved.model)
  ) {
    saved.model = DEFAULT_MODEL
  }
  cache = normalizeAiProfiles({
    ...DEFAULTS,
    ...saved,
    // Old manual spending preferences must never grant Agent spending permission.
    agentFreeOnly: saved.agentFreeOnly === false ? false : true,
    tagCompletionLimit: tagCompletionLimit(saved.tagCompletionLimit),
  })
  cache.aiPreset = cache.aiPreset ?? inferAiPreset(cache.baseUrl)
  if (restored) {
    try {
      writeFileAtomic(file, JSON.stringify(cache, null, 2))
    } catch {
      /* 本次保留内存配置；重启后即使主文件缺失，仍可从备份恢复。 */
    }
  }
  cacheMtime = mtimeOf(file)
  return cache
}

const TOP_LEVEL_AI_FIELDS = [
  'aiPreset',
  'apiKey',
  'baseUrl',
  'model',
  'reasoningEffort',
  'visionModel',
  'visionBaseUrl',
  'visionApiKey',
] as const

export function saveSettings(patch: Partial<Settings>): Settings {
  const current = getSettings()
  const merged: Settings = { ...current, ...patch }
  const hasTopLevelAiPatch =
    patch.aiProfiles === undefined &&
    patch.activeAiProfileId === undefined &&
    TOP_LEVEL_AI_FIELDS.some((key) => key in patch)
  if (hasTopLevelAiPatch && Array.isArray(merged.aiProfiles) && merged.aiProfiles.length) {
    const activeId = merged.activeAiProfileId ?? merged.aiProfiles[0]!.id
    merged.aiProfiles = merged.aiProfiles.map((profile) =>
      profile.id === activeId
        ? {
            ...profile,
            ...(patch.aiPreset !== undefined ? { aiPreset: patch.aiPreset } : {}),
            ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
            ...(patch.baseUrl !== undefined ? { baseUrl: patch.baseUrl } : {}),
            ...(patch.model !== undefined ? { model: patch.model } : {}),
            ...(patch.reasoningEffort !== undefined
              ? { reasoningEffort: patch.reasoningEffort }
              : {}),
            ...(patch.visionModel !== undefined ? { visionModel: patch.visionModel } : {}),
            ...(patch.visionBaseUrl !== undefined ? { visionBaseUrl: patch.visionBaseUrl } : {}),
            ...(patch.visionApiKey !== undefined ? { visionApiKey: patch.visionApiKey } : {}),
          }
        : profile,
    )
  }
  const nextSettings = normalizeAiProfiles({
    ...merged,
    tagCompletionLimit: tagCompletionLimit(merged.tagCompletionLimit),
  })
  const file = dataFile('settings.json')
  // 保留上一份完好的设置作为备份，主文件意外损坏时可从这里恢复
  if (existsSync(file) && parseFile(file)) {
    try {
      copyFileSync(file, `${file}.bak`)
    } catch {
      /* 备份失败不阻止保存 */
    }
  }
  writeFileAtomic(file, JSON.stringify(nextSettings, null, 2))
  cache = nextSettings
  cacheMtime = mtimeOf(file)
  return cache
}

export function selectAiProfile(id: string): Settings {
  const current = getSettings()
  const profiles = current.aiProfiles ?? []
  const target = profiles.find((profile) => profile.id === id)
  if (!target) {
    throw new Error('所选 AI 模型预设不存在')
  }
  return saveSettings({ activeAiProfileId: target.id })
}
