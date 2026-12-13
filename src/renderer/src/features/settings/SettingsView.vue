<script setup lang="ts">
import { vSegIndicator } from '../../shared/lib/seg-indicator'
import {
  tagCompletionLimit,
  DEFAULT_TAG_COMPLETION_LIMIT,
  MAX_TAG_COMPLETION_LIMIT,
} from '@shared/settings/tag-completion'
import StorageSettings from './StorageSettings.vue'
import OperationGuide from './OperationGuide.vue'
import { operationTopics } from './operation-guides'
import type { DesktopState } from '@shared/contracts/desktop'
import StatisticsSettings from './StatisticsSettings.vue'
import { AI_PRESETS, type AiPreset } from '@shared/settings/ai-presets'
import { aiProfileLabel, resolveAiProfiles } from '@shared/settings/ai-profiles'
import { chatProtocol, modelReasoningCapability } from '@shared/settings/ai-capabilities'
import AiModelPicker from './AiModelPicker.vue'
import UpdateSettings from './UpdateSettings.vue'
import NotifySettings from './NotifySettings.vue'
import PreviewSettings from './PreviewSettings.vue'

import AgentSettings from './AgentSettings.vue'

import { reportError } from '../../shared/lib/notifications'
import { cleanErr } from '../../shared/lib/format'
import { settingsState } from './state'
import { skillsState } from '../skills/state'
import { tagState } from '../tags/state'
import { shellState } from '../../shared/state/shell'
import { reactive, ref, watch, computed, nextTick, onBeforeUnmount } from 'vue'
import { saveSettings } from './state'
import { refreshSubscription, subscriptionState } from '../generation/subscription'
import { refreshDb } from '../tags/state'
import { toast } from '../../shared/lib/notifications'
import Icon from '../../shared/ui/Icon.vue'
import ThemeSelect from '../../shared/ui/ThemeSelect.vue'
import SkillManager from '../skills/components/SkillManager.vue'

import type { AiModelProfile, ReasoningEffort, Settings } from '@shared/settings/types'

const categories = [
  { id: 'tags', label: 'Tag 词库', icon: 'tag' },
  { id: 'services', label: 'AI 服务', icon: 'sparkle' },
  { id: 'statistics', label: '使用统计', icon: 'chart' },
  { id: 'other', label: '通用', icon: 'folder' },
  { id: 'guide', label: '操作说明', icon: 'book' },
] as const
const services = [
  { id: 'nai', label: 'NovelAI' },
  { id: 'ai', label: '模型接口' },
  { id: 'skills', label: 'Skill' },
  { id: 'agent', label: 'Agent' },
] as const
type SettingsCategory = (typeof categories)[number]['id']
type AiService = (typeof services)[number]['id']
type SettingsSection = SettingsCategory | AiService
const category = ref<SettingsCategory>('tags')
const service = ref<AiService>('nai')
const guideTopic = ref(operationTopics[0])
function selectGuide(index: number) {
  guideTopic.value = operationTopics[index]
  selectCategory('guide')
}
const content = ref<HTMLElement>()
const anchors: Record<string, SettingsSection> = {
  nai: 'nai',
  deepseek: 'ai',
  ai: 'ai',
  'skill-manager': 'skills',
  skills: 'skills',
  tags: 'tags',
  'tag-download': 'tags',
  agent: 'agent',
  storage: 'other',
  other: 'other',
  updates: 'other',
  statistics: 'statistics',
  guide: 'guide',
}
function selectCategory(id: SettingsCategory) {
  category.value = id
  if (content.value) {
    content.value.scrollTop = 0
  }
}
function selectService(id: AiService) {
  service.value = id
  selectCategory('services')
}
function selectSection(id: SettingsSection) {
  if (id === 'nai' || id === 'ai' || id === 'agent' || id === 'skills') {
    selectService(id)
  } else {
    selectCategory(id)
  }
}
function navigateCategory(event: KeyboardEvent, index: number, nested: boolean | 'guide' = false) {
  let options: readonly { id: string; label: string }[] = categories
  if (nested === 'guide') {
    options = operationTopics
  } else if (nested) {
    options = services
  }
  let next = index
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    next = (index + 1) % options.length
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    next = (index + options.length - 1) % options.length
  } else if (event.key === 'Home') {
    next = 0
  } else if (event.key === 'End') {
    next = options.length - 1
  } else {
    return
  }
  event.preventDefault()
  if (nested === 'guide') {
    selectGuide(next)
  } else {
    selectSection(options[next].id as SettingsSection)
  }
  const navigation = (event.currentTarget as HTMLElement).parentElement
  navigation?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
}

const defaultMinPostCount = 10
const defaultTranslateMinCount = 50
const form = reactive({
  profileName: '',
  aiPreset: 'custom' as AiPreset,
  apiKey: '',
  baseUrl: '',
  model: '',
  reasoningEffort: 'low' as ReasoningEffort,
  minPostCount: defaultMinPostCount,
  tagCompletionLimit: DEFAULT_TAG_COMPLETION_LIMIT,
  translateMinCount: defaultTranslateMinCount,
  naiToken: '',
  agentFreeOnly: true,
  mcpAllowAi: false,
  mcpAllowGenerate: false,
  visionModel: '',
  visionBaseUrl: '',
  visionApiKey: '',
})
const resolvedProfiles = computed(() => resolveAiProfiles(settingsState.settings))
const aiProfiles = computed(() => resolvedProfiles.value.profiles)
const activeProfileId = computed(() => resolvedProfiles.value.activeId)
const editingProfileId = ref('')
const creatingProfile = ref(false)
const editingProfile = computed(() => {
  if (creatingProfile.value) {
    return null
  }
  return (
    aiProfiles.value.find((item) => item.id === editingProfileId.value) ??
    resolvedProfiles.value.active
  )
})
const presetDrafts = new Map<AiPreset, { apiKey: string; baseUrl: string; model: string }>()
function loadProfileIntoForm(profile: AiModelProfile | null) {
  presetDrafts.clear()
  if (!profile) {
    Object.assign(form, {
      profileName: '',
      aiPreset: 'custom' as AiPreset,
      apiKey: '',
      baseUrl: '',
      model: '',
      reasoningEffort: 'low' as ReasoningEffort,
      visionModel: '',
      visionBaseUrl: '',
      visionApiKey: '',
    })
    return
  }
  Object.assign(form, {
    profileName: profile.name,
    aiPreset: profile.aiPreset,
    apiKey: profile.apiKey,
    baseUrl: profile.baseUrl,
    model: profile.model,
    reasoningEffort: profile.reasoningEffort,
    visionModel: profile.visionModel,
    visionBaseUrl: profile.visionBaseUrl,
    visionApiKey: profile.visionApiKey,
  })
}
function selectProfileForEdit(profile: AiModelProfile) {
  creatingProfile.value = false
  editingProfileId.value = profile.id
  loadProfileIntoForm(profile)
}
function startNewProfile() {
  creatingProfile.value = true
  loadProfileIntoForm(null)
}
function createProfileId(): string {
  return `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}
function profileMatchesForm(profile: AiModelProfile | null): boolean {
  if (!profile) {
    return (
      !form.profileName.trim() &&
      !form.apiKey &&
      !form.baseUrl.trim() &&
      !form.model.trim() &&
      !form.visionModel.trim() &&
      !form.visionBaseUrl.trim() &&
      !form.visionApiKey.trim()
    )
  }
  return (
    form.profileName === profile.name &&
    form.aiPreset === profile.aiPreset &&
    form.apiKey === profile.apiKey &&
    form.baseUrl === profile.baseUrl &&
    form.model === profile.model &&
    form.reasoningEffort === profile.reasoningEffort &&
    form.visionModel === profile.visionModel &&
    form.visionBaseUrl === profile.visionBaseUrl &&
    form.visionApiKey === profile.visionApiKey
  )
}
async function deleteEditingProfile() {
  const target = editingProfile.value
  if (!target || creatingProfile.value || aiProfiles.value.length <= 1) {
    return
  }
  const remaining = aiProfiles.value.filter((item) => item.id !== target.id)
  const nextActiveId = activeProfileId.value === target.id ? remaining[0].id : activeProfileId.value
  await saveSettings({
    aiProfiles: remaining,
    activeAiProfileId: nextActiveId,
  })
  const nextProfile = remaining.find((item) => item.id === nextActiveId) ?? remaining[0]
  editingProfileId.value = nextProfile.id
  loadProfileIntoForm(nextProfile)
  toast(`已删除模型配置：${aiProfileLabel(target)}`)
}
const remoteModelsCache = new Map<string, string[]>()
const remoteModels = ref<string[]>([])
const loadingModels = ref(false)
const modelListError = ref('')
let modelFetchRunId = 0

function remoteModelsKey() {
  return `${form.baseUrl.trim().replace(/\/+$/, '')}|${form.apiKey.trim()}`
}

watch(
  () => [form.baseUrl, form.apiKey],
  () => {
    modelFetchRunId++
    loadingModels.value = false
    const cached = remoteModelsCache.get(remoteModelsKey())
    remoteModels.value = cached ?? []
    modelListError.value = ''
  },
)

async function fetchRemoteModels() {
  const baseUrl = form.baseUrl.trim()
  const apiKey = form.apiKey.trim()
  if (!baseUrl || !apiKey) {
    modelListError.value = '请先填写 Base URL 和 API Key 再获取模型列表'
    return
  }
  const runId = ++modelFetchRunId
  loadingModels.value = true
  modelListError.value = ''
  try {
    const result = await window.api.aiListModels({ baseUrl, apiKey })
    if (runId !== modelFetchRunId) {
      return
    }
    const ids = result.models.map((item) => item.id)
    remoteModelsCache.set(remoteModelsKey(), ids)
    remoteModels.value = ids
    if (!ids.length) {
      modelListError.value = '接口返回了空模型列表，可手动输入模型 ID'
      return
    }
    if (!form.model.trim()) {
      form.model = ids[0]
    }
  } catch (error) {
    if (runId === modelFetchRunId) {
      modelListError.value = cleanErr(error)
    }
  } finally {
    if (runId === modelFetchRunId) {
      loadingModels.value = false
    }
  }
}

const modelSuggestions = computed(() => {
  if (form.aiPreset === 'custom') {
    return AI_PRESETS.filter((item) => item.models.length)
  }
  const preset = AI_PRESETS.find((item) => item.id === form.aiPreset)
  return preset ? [preset] : []
})
const presetOptions = AI_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))
/** 优先显示从官方 /models 接口拉取的可用模型，未拉取时回退到内置常用模型 */
const modelOptions = computed(() => {
  if (remoteModels.value.length) {
    return [
      { value: '', label: `接口模型（${remoteModels.value.length}）`, disabled: true },
      ...remoteModels.value.map((model) => ({ value: model, label: model })),
    ]
  }
  return [
    { value: '', label: '常用模型', disabled: true },
    ...modelSuggestions.value.flatMap((preset) =>
      preset.models.map((model) => ({
        value: model,
        label: modelSuggestions.value.length > 1 ? `${preset.label} · ${model}` : model,
      })),
    ),
  ]
})
function chooseModel(model: string) {
  if (model) {
    form.model = model
  }
}
function choosePreset(next: AiPreset) {
  const preset = AI_PRESETS.find((item) => item.id === next)
  if (!preset || next === form.aiPreset) {
    return
  }
  const current = { apiKey: form.apiKey, baseUrl: form.baseUrl, model: form.model }
  presetDrafts.set(form.aiPreset, current)
  const draft =
    presetDrafts.get(next) ??
    (next === 'custom'
      ? current
      : {
          apiKey: '',
          baseUrl: preset.baseUrl,
          model: preset.model,
        })
  Object.assign(form, draft, { aiPreset: next })
}
const testingConnection = ref(false)
const connectionResult = ref<{ ok: boolean; message: string } | null>(null)
let connectionRevision = 0

function invalidateConnectionResult() {
  connectionRevision++
  connectionResult.value = null
}

watch(
  () => [
    editingProfileId.value,
    creatingProfile.value,
    form.apiKey,
    form.baseUrl,
    form.model,
    form.reasoningEffort,
  ],
  invalidateConnectionResult,
  { flush: 'sync' },
)
onBeforeUnmount(invalidateConnectionResult)

async function testConnection() {
  if (testingConnection.value) {
    return
  }
  const revision = connectionRevision
  const config = {
    apiKey: form.apiKey.trim(),
    baseUrl: form.baseUrl.trim(),
    model: form.model.trim(),
    reasoningEffort: form.reasoningEffort,
  }
  testingConnection.value = true
  connectionResult.value = null
  try {
    await window.api.aiTestConnection(config)
    if (revision === connectionRevision) {
      connectionResult.value = {
        ok: true,
        message: `${config.model} 文字请求成功，未测试工具调用`,
      }
    }
  } catch (error) {
    if (revision === connectionRevision) {
      connectionResult.value = { ok: false, message: cleanErr(error) }
    }
  } finally {
    testingConnection.value = false
  }
}
const reasoningCap = computed(() => modelReasoningCapability(form.baseUrl, form.model))
const nonAiKeys = [
  'minPostCount',
  'tagCompletionLimit',
  'translateMinCount',
  'naiToken',
  'agentFreeOnly',
  'mcpAllowAi',
  'mcpAllowGenerate',
] as const
const skillManager = ref<InstanceType<typeof SkillManager>>()
function prepareUpdate(): void {
  skillManager.value?.prepareUpdate()
  if (filled && settingsState.settings && anyDirty.value) {
    throw new Error('设置有尚未保存的修改，请先保存设置再重启更新')
  }
}
async function frontendSkillCompare(
  ...args: Parameters<InstanceType<typeof SkillManager>['frontendCompare']>
) {
  if (filled && settingsState.settings && anyDirty.value) {
    throw new Error('设置有尚未保存的修改，请先完成编辑')
  }
  selectService('skills')
  await nextTick()
  if (!skillManager.value) {
    throw new Error('Skill 管理尚未就绪')
  }
  await skillManager.value.frontendCompare(...args)
}
function navigationState(): DesktopState['settingsPage'] {
  return {
    section: category.value === 'services' ? service.value : category.value,
    guideTopic: category.value === 'guide' ? guideTopic.value.id : undefined,
  }
}
defineExpose({
  navigationState,
  prepareUpdate,
  skillComparisonState: () => skillManager.value?.comparisonState(),
  frontendSkillCompare,
})
const efforts: { v: ReasoningEffort; label: string }[] = [
  { v: 'off', label: '关闭' },
  { v: 'low', label: '低' },
  { v: 'medium', label: '中' },
  { v: 'high', label: '高' },
  { v: 'max', label: '最高' },
]
const visibleEfforts = computed(() =>
  efforts.filter((item) => reasoningCap.value.options.includes(item.v)),
)

// Only copy editable scalar fields. Nested settings become Vue proxies and cannot cross IPC.
// Refresh pristine fields while preserving drafts when another settings control saves.
let filled = false
watch(
  () => settingsState.settings,
  (settings, previous) => {
    if (!settings) {
      return
    }
    for (const key of nonAiKeys) {
      if (!filled || (previous && form[key] === previous[key])) {
        Object.assign(form, { [key]: settings[key] })
      }
    }
    const nextResolved = resolveAiProfiles(settings)
    if (!filled) {
      editingProfileId.value = nextResolved.activeId
      loadProfileIntoForm(nextResolved.active)
      filled = true
      return
    }
    if (creatingProfile.value) {
      return
    }
    const prevResolved = previous ? resolveAiProfiles(previous) : null
    const prevEditing =
      prevResolved?.profiles.find((item) => item.id === editingProfileId.value) ??
      prevResolved?.active ??
      null
    const wasPristine = profileMatchesForm(prevEditing)
    const activeChanged = !!prevResolved && prevResolved.activeId !== nextResolved.activeId
    const nextEditing =
      nextResolved.profiles.find((item) => item.id === editingProfileId.value) ?? null
    if (!nextEditing || (wasPristine && activeChanged)) {
      editingProfileId.value = nextResolved.activeId
      loadProfileIntoForm(nextResolved.active)
    } else if (wasPristine) {
      loadProfileIntoForm(nextEditing)
    }
  },
  { immediate: true },
)

const running = computed(
  () => !!tagState.progress && !['done', 'error'].includes(tagState.progress.stage),
)
const percent = computed(() => {
  const progress = tagState.progress
  return progress?.total ? Math.min(100, ((progress.current ?? 0) / progress.total) * 100) : 0
})

const cancel = () => window.api.cancelTask()

/* Deep links select the category before revealing their target. */
watch(
  () => [shellState.tab, settingsState.settingsAnchor] as const,
  async ([tab, anchor]) => {
    if (tab !== 'settings' || !anchor) {
      return
    }
    const topicIndex = operationTopics.findIndex((topic) => 'guide-panel-' + topic.id === anchor)
    if (topicIndex >= 0) {
      selectGuide(topicIndex)
      settingsState.settingsAnchor = ''
      return
    }
    selectSection(anchors[anchor] ?? 'tags')
    await nextTick()
    const target = document.getElementById(anchor)
    target?.scrollIntoView({ block: 'nearest' })
    if (anchor === 'tag-download') {
      target?.focus({ preventScroll: true })
    }
    settingsState.settingsAnchor = ''
  },
  { immediate: true },
)

const naiInfo = ref('')
const naiError = ref('')
const naiBusy = ref(false)
watch(
  () => form.naiToken,
  () => {
    naiInfo.value = ''
    naiError.value = ''
  },
)

async function setMcp(key: 'mcpAllowAi' | 'mcpAllowGenerate' | 'agentFreeOnly', enabled: boolean) {
  await saveSettings({ [key]: enabled })
  form[key] = settingsState.settings?.[key] ?? enabled
  if (form[key] !== enabled) {
    toast('已取消，保留原设置')
    return
  }
  if (key === 'agentFreeOnly') {
    toast(enabled ? 'Agent 付费操作需要逐次授权' : '已授权 Agent 付费操作')
  } else {
    toast(enabled ? '已开启，Agent 下一次调用时生效' : '已关闭')
  }
}

async function setEffort(effort: ReasoningEffort) {
  form.reasoningEffort = effort
  if (creatingProfile.value || !editingProfile.value) {
    return
  }
  const targetId = editingProfile.value.id
  const nextProfiles = aiProfiles.value.map((item) =>
    item.id === targetId ? { ...item, reasoningEffort: effort } : item,
  )
  await saveSettings({
    aiProfiles: nextProfiles,
    activeAiProfileId: activeProfileId.value,
  })
  toast(`思考模式：${efforts.find((effortOption) => effortOption.v === effort)?.label}，已保存`)
}

/* Preserve drafts across both navigation levels and mark their categories. */
const differs = (...keys: (typeof nonAiKeys)[number][]) =>
  !!settingsState.settings &&
  keys.some((field) => String(form[field]) !== String(settingsState.settings![field]))
const dirty = computed(() => ({
  data: differs('minPostCount', 'tagCompletionLimit'),
  deepseek: !!settingsState.settings && !profileMatchesForm(editingProfile.value),
  nai: differs('naiToken'),
  translate: differs('translateMinCount'),
}))
function categoryDirty(id: SettingsSection) {
  if (id === 'services') {
    return dirty.value.nai || dirty.value.deepseek
  }
  if (id === 'nai') {
    return dirty.value.nai
  }
  if (id === 'ai') {
    return dirty.value.deepseek
  }
  if (id === 'tags') {
    return dirty.value.data || dirty.value.translate
  }
  return false
}
function minimumCount(value: number, fallback: number) {
  if (String(value).trim() === '') {
    return fallback
  }
  const count = Number(value)
  if (!Number.isFinite(count)) {
    throw new Error('最小引用数必须是有效数字')
  }
  return Math.max(1, Math.floor(count))
}
async function saveCategory(id: 'ai' | 'tags' | 'nai' | 'all', silent = false, clearToken = false) {
  const submitted = { ...form }
  const patch: Partial<Settings> = {}
  let savedProfileId = ''
  if (id === 'tags' || (id === 'all' && categoryDirty('tags'))) {
    patch.minPostCount = minimumCount(submitted.minPostCount, defaultMinPostCount)
    patch.translateMinCount = minimumCount(submitted.translateMinCount, defaultTranslateMinCount)
    patch.tagCompletionLimit = tagCompletionLimit(
      String(submitted.tagCompletionLimit).trim() === ''
        ? undefined
        : Number(submitted.tagCompletionLimit),
    )
  }
  if (id === 'ai' || (id === 'all' && dirty.value.deepseek)) {
    const baseUrl = submitted.baseUrl.trim()
    const model = submitted.model.trim()
    if (!baseUrl || !model) {
      throw new Error('请先填写 Base URL 和模型名称')
    }
    const { profiles, activeId } = resolveAiProfiles(settingsState.settings)
    const isCreating = creatingProfile.value
    const nextProfile: AiModelProfile = {
      id: isCreating ? createProfileId() : (editingProfile.value?.id ?? activeId),
      name: submitted.profileName.trim(),
      aiPreset: submitted.aiPreset,
      apiKey: submitted.apiKey,
      baseUrl,
      model,
      reasoningEffort: submitted.reasoningEffort,
      visionModel: submitted.visionModel.trim(),
      visionBaseUrl: submitted.visionBaseUrl.trim(),
      visionApiKey: submitted.visionApiKey.trim(),
    }
    patch.aiProfiles = isCreating
      ? [...profiles, nextProfile]
      : profiles.map((item) => (item.id === nextProfile.id ? nextProfile : item))
    const currentActive = profiles.find((item) => item.id === activeId)
    const shouldActivate =
      isCreating && (!currentActive || !currentActive.apiKey.trim() || !currentActive.model.trim())
    patch.activeAiProfileId = shouldActivate ? nextProfile.id : activeId
    savedProfileId = nextProfile.id
  }
  if (id === 'nai' || (id === 'all' && dirty.value.nai)) {
    patch.naiToken = clearToken ? '' : submitted.naiToken.trim()
  }
  if (!Object.keys(patch).length) {
    return
  }
  await saveSettings(patch)
  for (const key of nonAiKeys) {
    if (key in patch && form[key] === submitted[key]) {
      Object.assign(form, { [key]: settingsState.settings![key] })
    }
  }
  if (savedProfileId) {
    creatingProfile.value = false
    editingProfileId.value = savedProfileId
    const saved = resolveAiProfiles(settingsState.settings).profiles.find(
      (item) => item.id === savedProfileId,
    )
    if (saved) {
      loadProfileIntoForm(saved)
    }
  }
  if (!silent) {
    toast(id === 'all' ? '设置已保存' : '本页设置已保存')
  }
}
const anyDirty = computed(() => Object.values(dirty.value).some(Boolean))
watch(
  () => shellState.tab,
  (tab, prev) => {
    if (prev === 'settings' && tab !== 'settings' && anyDirty.value) {
      toast('设置里还有未保存的修改，尚未生效', {
        label: '立即保存',
        run: () =>
          void saveCategory('all').catch((error) => {
            shellState.tab = 'settings'
            reportError(error)
          }),
      })
    }
  },
)

async function saveNai(testConnection = false, clearToken = false) {
  if (naiBusy.value) {
    return
  }
  const token = clearToken ? '' : form.naiToken.trim()
  naiBusy.value = true
  naiInfo.value = ''
  naiError.value = ''
  let saved = false
  try {
    await saveCategory('nai', true, clearToken)
    saved = true
    toast(token ? 'NovelAI Token 已保存' : '已清除本机保存的 NovelAI Token')
    if (testConnection && token) {
      naiInfo.value = '查询中…'
      await refreshSubscription()
      if (subscriptionState.error) {
        throw new Error(subscriptionState.error)
      }
      naiInfo.value = '连接成功'
    }
  } catch (error) {
    naiInfo.value = ''
    const message = cleanErr(error)
    const safeMessage = token ? message.split(token).join('[已隐藏]') : message
    naiError.value = `${saved ? 'Token 已保存，连接测试失败' : '保存失败'}：${safeMessage}`
    toast(saved ? 'Token 已保存，但连接测试失败' : 'Token 保存失败，请查看错误信息')
  } finally {
    naiBusy.value = false
  }
}

async function update() {
  await saveCategory('tags', true)
  tagState.progress = { stage: 'tags', message: '开始下载…' }
  try {
    await window.api.dbUpdate()
  } catch {
    /* 错误通过 progress 显示 */
  }
  await refreshDb()
}

async function updateImplications() {
  tagState.progress = { stage: 'implications', message: '开始下载包含关系…' }
  try {
    await window.api.dbImplications()
  } catch {
    /* 错误通过 progress 显示 */
  }
  await refreshDb()
}

async function translate() {
  if (!settingsState.settings?.apiKey && settingsState.modelSession.mode === 'off') {
    selectService('ai')
    return toast('请先配置并保存 AI 服务')
  }
  await saveCategory('tags', true)
  tagState.progress = { stage: 'ai-translate', message: '准备翻译…' }
  try {
    await window.api.aiTranslate()
  } catch {
    /* 同上 */
  }
  await refreshDb()
}
</script>

<template>
  <div class="view settings settings-categorized">
    <header class="settings-navigation">
      <div
        class="settings-tabs"
        role="tablist"
        aria-label="设置分类"
      >
        <button
          v-for="(item, index) in categories"
          :id="`settings-tab-${item.id}`"
          :key="item.id"
          role="tab"
          :aria-selected="category === item.id"
          :aria-controls="`settings-panel-${item.id}`"
          :tabindex="category === item.id ? 0 : -1"
          :title="categoryDirty(item.id) ? '有未保存的修改' : undefined"
          @click="selectCategory(item.id)"
          @keydown="navigateCategory($event, index)"
        >
          <Icon
            :name="item.icon"
            :size="15"
          />{{ item.label
          }}<span
            v-if="categoryDirty(item.id)"
            class="settings-dirty-dot"
            aria-label="有未保存的修改"
          ></span>
        </button>
      </div>
      <div
        class="settings-services-nav"
        :class="{ open: category === 'services' }"
        :inert="category !== 'services'"
        role="tablist"
        aria-label="AI 服务分类"
      >
        <div class="settings-services-list">
          <button
            v-for="(item, index) in services"
            :id="`settings-service-${item.id}`"
            :key="item.id"
            role="tab"
            :aria-selected="service === item.id"
            :aria-controls="`settings-panel-${item.id}`"
            :tabindex="service === item.id ? 0 : -1"
            @click="selectService(item.id)"
            @keydown="navigateCategory($event, index, true)"
          >
            {{ item.label
            }}<span
              v-if="categoryDirty(item.id)"
              class="settings-dirty-dot"
              aria-label="有未保存的修改"
            ></span>
          </button>
        </div>
      </div>
      <div
        class="settings-services-nav settings-guide-nav"
        :class="{ open: category === 'guide' }"
        :inert="category !== 'guide'"
        role="tablist"
        aria-label="操作说明分类"
      >
        <div class="settings-services-list">
          <button
            v-for="(topic, index) in operationTopics"
            :id="`settings-guide-${topic.id}`"
            :key="topic.id"
            role="tab"
            :aria-selected="guideTopic.id === topic.id"
            :aria-controls="`guide-panel-${topic.id}`"
            :tabindex="guideTopic.id === topic.id ? 0 : -1"
            @click="selectGuide(index)"
            @keydown="navigateCategory($event, index, 'guide')"
          >
            {{ topic.label }}
          </button>
        </div>
      </div>
    </header>
    <div
      ref="content"
      class="settings-content scroll"
    >
      <section
        v-show="category === 'tags'"
        id="settings-panel-tags"
        role="tabpanel"
        aria-labelledby="settings-tab-tags"
        tabindex="0"
        class="settings-panel"
      >
        <div
          class="card"
          style="--d: 0ms"
        >
          <div class="card-head">
            <span class="card-icon"><Icon name="tag" /></span>
            <div>
              <h2>Danbooru 数据</h2>
            </div>
          </div>

          <div
            v-if="tagState.db"
            class="tiles"
          >
            <div class="tile">
              <div class="tile-num">{{ tagState.db.tagCount.toLocaleString() }}</div>
              <div class="tile-label">Tag</div>
            </div>
            <div class="tile">
              <div class="tile-num">{{ tagState.db.aliasCount.toLocaleString() }}</div>
              <div class="tile-label">别名</div>
            </div>
            <div class="tile">
              <div class="tile-num">{{ (tagState.db.implicationCount ?? 0).toLocaleString() }}</div>
              <div class="tile-label">包含关系</div>
            </div>
            <div class="tile">
              <div class="tile-num">{{ tagState.db.zhCount.toLocaleString() }}</div>
              <div class="tile-label">已有中文</div>
            </div>
          </div>
          <div
            v-if="tagState.db"
            class="data-meta"
          >
            <span>当前收录阈值 ≥ {{ tagState.db.minCount ?? '—' }}</span>
            <span
              >{{ tagState.db.source === 'user' ? '自行更新' : '内置数据' }} ·
              {{
                tagState.db.fetchedAt
                  ? new Date(tagState.db.fetchedAt).toLocaleDateString()
                  : '日期未知'
              }}</span
            >
          </div>

          <div class="form-field">
            <label for="settings-tag-completion-limit">Tag 候选数量</label>
            <div class="inline-field">
              <input
                id="settings-tag-completion-limit"
                v-model.number="form.tagCompletionLimit"
                class="input number-input"
                type="number"
                min="1"
                :max="MAX_TAG_COMPLETION_LIMIT"
                step="1"
              />
            </div>
          </div>

          <div class="form-field">
            <label for="settings-min-post">最小引用数</label>
            <div class="inline-field">
              <input
                id="settings-min-post"
                v-model="form.minPostCount"
                class="input number-input"
                type="number"
                min="1"
              />
              <Transition name="fade">
                <button
                  v-if="categoryDirty('tags')"
                  class="btn small tags-save"
                  @click="saveCategory('tags').catch(reportError)"
                >
                  保存词库设置
                </button>
              </Transition>
            </div>
          </div>

          <div
            id="tag-download"
            class="row"
            role="group"
            aria-label="Danbooru 词库下载"
            tabindex="-1"
          >
            <button
              class="btn primary"
              :disabled="running"
              @click="update"
            >
              <Icon
                name="download"
                :size="16"
              />下载 / 更新 tag 数据
            </button>
            <button
              class="btn"
              :disabled="running || !tagState.db?.loaded"
              title="只下载包含关系，不重新下载 tag，约 1 分钟"
              @click="updateImplications"
            >
              <Icon
                name="download"
                :size="15"
              />{{ tagState.db?.implicationCount ? '更新包含关系' : '下载包含关系' }}
            </button>
            <button
              v-if="running"
              class="btn ghost"
              @click="cancel"
            >
              <Icon
                name="stop"
                :size="15"
              />取消
            </button>
          </div>

          <div
            v-if="tagState.progress"
            class="progress"
          >
            <div
              :class="[
                'progress-msg',
                {
                  bad: tagState.progress.stage === 'error',
                  ok: tagState.progress.stage === 'done',
                },
              ]"
            >
              <Icon
                v-if="tagState.progress.stage === 'done'"
                name="check"
                :size="15"
                :stroke="2.2"
              />
              <Icon
                v-else-if="tagState.progress.stage === 'error'"
                name="warn"
                :size="15"
              />
              <Icon
                v-else
                name="paw"
                :size="15"
                class="spin-slow"
              />
              {{ tagState.progress.message }}
            </div>
            <div
              v-if="running"
              :class="['bar', { indeterminate: !tagState.progress.total }]"
            >
              <div
                class="bar-in"
                :style="tagState.progress.total ? { width: percent + '%' } : {}"
              ></div>
            </div>
          </div>
        </div>
        <div
          class="card"
          style="--d: 140ms"
        >
          <div class="card-head">
            <span class="card-icon green"><Icon name="translate" /></span>
            <div>
              <h2>AI 补全中文翻译</h2>
            </div>
          </div>
          <div class="form-field">
            <label for="settings-translate-min">最小引用数</label>
            <div class="inline-field">
              <input
                id="settings-translate-min"
                v-model="form.translateMinCount"
                class="input number-input"
                type="number"
                min="1"
              />
            </div>
          </div>
          <div class="row">
            <AiModelPicker
              :disabled="running"
              :on-manage="() => selectService('ai')"
            />
            <button
              class="btn primary"
              :disabled="running"
              title="使用已保存的 AI 服务，会消耗服务额度"
              @click="translate"
            >
              <Icon
                name="sparkle"
                :size="16"
              />开始 AI 翻译
            </button>
          </div>
        </div>
      </section>
      <section
        v-show="category === 'services'"
        id="settings-panel-services"
        role="tabpanel"
        aria-labelledby="settings-tab-services"
        class="settings-services"
      >
        <section
          v-show="service === 'nai'"
          id="settings-panel-nai"
          role="tabpanel"
          aria-labelledby="settings-service-nai"
          tabindex="0"
          class="settings-panel"
        >
          <div
            id="nai"
            class="card"
            style="--d: 105ms"
          >
            <div class="card-head">
              <span class="card-icon"><Icon name="image" /></span>
              <div>
                <h2>NovelAI</h2>
              </div>
            </div>
            <div class="form-grid">
              <div class="form-field full">
                <label>Persistent API Token</label>
                <input
                  v-model="form.naiToken"
                  class="input"
                  type="password"
                  :disabled="naiBusy"
                  aria-label="NovelAI Persistent API Token"
                  data-mcp-private
                  placeholder="pst-..."
                  autocomplete="off"
                />
              </div>
            </div>
            <div class="row">
              <button
                class="btn primary"
                :disabled="naiBusy"
                @click="saveNai()"
              >
                <Icon
                  name="check"
                  :size="16"
                />保存
              </button>
              <button
                class="btn"
                :disabled="naiBusy || !form.naiToken.trim()"
                @click="saveNai(true)"
              >
                <Icon
                  name="key"
                  :size="15"
                />保存并测试连接
              </button>
              <button
                class="btn ghost"
                :disabled="naiBusy || (!form.naiToken && !settingsState.settings?.naiToken)"
                @click="saveNai(false, true)"
              >
                清除 Token
              </button>
              <span
                v-if="dirty.nai"
                class="pill alias"
                ><i></i>Token 未保存</span
              >
              <span
                v-if="naiInfo"
                class="muted small"
                >{{ naiInfo }}</span
              >
            </div>
            <p
              v-if="naiError"
              class="error-box"
              role="alert"
            >
              {{ naiError }}
            </p>
          </div>
        </section>
        <section
          v-show="service === 'ai'"
          id="settings-panel-ai"
          role="tabpanel"
          aria-labelledby="settings-service-ai"
          tabindex="0"
          class="settings-panel"
        >
          <div
            class="card"
            style="--d: 70ms"
          >
            <div class="card-head">
              <span class="card-icon blue"><Icon name="key" /></span>
              <div>
                <h2>模型接口</h2>
              </div>
            </div>
            <div
              class="ai-profile-strip"
              role="tablist"
              aria-label="已配置的 AI 模型预设"
            >
              <button
                v-for="profile in aiProfiles"
                :key="profile.id"
                type="button"
                role="tab"
                class="ai-profile-chip"
                :class="{
                  selected: !creatingProfile && editingProfile?.id === profile.id,
                }"
                :aria-selected="!creatingProfile && editingProfile?.id === profile.id"
                @click="selectProfileForEdit(profile)"
              >
                <span class="ai-profile-name">{{ aiProfileLabel(profile) }}</span>
              </button>
              <button
                type="button"
                class="ai-profile-add"
                :class="{ selected: creatingProfile }"
                @click="startNewProfile"
              >
                <Icon
                  name="plus"
                  :size="13"
                />新增配置
              </button>
            </div>
            <div class="form-grid ai-config-grid">
              <div class="form-field">
                <label for="ai-profile-name">配置名称</label>
                <input
                  id="ai-profile-name"
                  v-model="form.profileName"
                  class="input"
                  placeholder="默认使用模型名"
                />
              </div>
              <div class="form-field">
                <label for="ai-preset">接口预设</label>
                <ThemeSelect
                  id="ai-preset"
                  :model-value="form.aiPreset"
                  :options="presetOptions"
                  aria-label="接口预设"
                  @update:model-value="choosePreset"
                />
              </div>
              <div class="form-field">
                <label for="ai-api-key">API Key</label>
                <input
                  id="ai-api-key"
                  v-model="form.apiKey"
                  class="input"
                  type="password"
                  data-mcp-private
                  placeholder="sk-..."
                />
              </div>
              <div class="form-field">
                <label for="ai-base-url">Base URL</label>
                <input
                  id="ai-base-url"
                  v-model="form.baseUrl"
                  aria-label="AI Base URL"
                  class="input"
                  @input="form.aiPreset = 'custom'"
                />
              </div>
              <div class="form-field full">
                <label for="ai-model">模型</label>
                <div class="model-picker">
                  <input
                    id="ai-model"
                    v-model="form.model"
                    aria-label="AI 模型名称"
                    placeholder="选择或输入模型 ID"
                    class="input"
                  />
                  <ThemeSelect
                    class="model-suggestions"
                    model-value=""
                    :options="modelOptions"
                    :disabled="modelOptions.length < 2"
                    aria-label="选择模型"
                    @update:model-value="chooseModel"
                  />
                  <button
                    type="button"
                    class="btn model-fetch-btn"
                    :disabled="loadingModels || !form.baseUrl.trim() || !form.apiKey.trim()"
                    title="请求当前接口的 /models 获取官方可用模型列表"
                    @click="fetchRemoteModels"
                  >
                    <Icon
                      name="refresh"
                      :size="13"
                      :class="{ 'spin-slow': loadingModels }"
                    />{{ loadingModels ? '拉取中' : '获取模型' }}
                  </button>
                </div>
                <small
                  v-if="modelListError"
                  class="model-fetch-status"
                  role="alert"
                  >{{ modelListError }}</small
                >
                <small
                  v-if="form.model.trim()"
                  class="help"
                >
                  当前模型使用 /{{
                    chatProtocol(form.model)
                  }}。测试接口只验证文字请求，使用工具或识图前请确认服务支持。
                </small>
              </div>
              <div
                v-if="reasoningCap.supported"
                class="form-field full"
              >
                <label>{{ reasoningCap.label }}</label>
                <div
                  v-seg-indicator
                  class="seg"
                >
                  <button
                    v-for="option in visibleEfforts"
                    :key="option.v"
                    :class="{ on: form.reasoningEffort === option.v }"
                    @click="setEffort(option.v)"
                  >
                    {{ option.label }}
                  </button>
                </div>
                <small v-if="reasoningCap.note">{{ reasoningCap.note }}</small>
              </div>
              <details
                :key="editingProfile?.id"
                class="vision-options"
              >
                <summary>
                  备用识图模型<span v-if="form.visionModel"> · {{ form.visionModel }}</span>
                </summary>
                <div class="form-grid">
                  <div class="form-field">
                    <input
                      id="vision-model"
                      v-model="form.visionModel"
                      aria-label="识图模型名称"
                      class="input"
                      placeholder="输入识图模型 ID"
                    />
                  </div>
                  <div class="form-field">
                    <input
                      v-model="form.visionBaseUrl"
                      aria-label="识图模型 Base URL"
                      class="input"
                      placeholder="Base URL，留空则与上方相同"
                    />
                  </div>
                  <div class="form-field full">
                    <input
                      v-model="form.visionApiKey"
                      aria-label="识图模型 API Key"
                      class="input"
                      type="password"
                      data-mcp-private
                      placeholder="API Key，留空则与上方相同"
                    />
                  </div>
                </div>
              </details>
            </div>
            <div class="row ai-config-actions">
              <button
                class="btn primary"
                :disabled="!form.baseUrl.trim() || !form.model.trim()"
                @click="saveCategory('ai').catch(reportError)"
              >
                <Icon
                  name="check"
                  :size="16"
                />保存
              </button>
              <button
                class="btn"
                :disabled="
                  testingConnection ||
                  !form.apiKey.trim() ||
                  !form.baseUrl.trim() ||
                  !form.model.trim()
                "
                @click="testConnection"
              >
                <Icon
                  name="refresh"
                  :size="15"
                />{{ testingConnection ? '测试中…' : '测试接口' }}
              </button>
              <button
                v-if="!creatingProfile && aiProfiles.length > 1"
                class="btn ghost ai-profile-delete"
                @click="deleteEditingProfile().catch(reportError)"
              >
                <Icon
                  name="trash"
                  :size="14"
                />删除配置
              </button>
              <span
                v-if="dirty.deepseek"
                class="pill alias"
                ><i></i>有未保存的修改</span
              >
            </div>
            <p
              v-if="connectionResult"
              class="connection-result"
              :class="{ bad: !connectionResult.ok }"
              role="status"
            >
              {{ connectionResult.message }}
            </p>
          </div>
          <StatisticsSettings
            v-if="category === 'services' && service === 'ai'"
            compact
            :active="shellState.tab === 'settings'"
            @open="selectCategory('statistics')"
          />
        </section>
        <section
          v-show="service === 'agent'"
          id="settings-panel-agent"
          role="tabpanel"
          aria-labelledby="settings-service-agent"
          tabindex="0"
          class="settings-panel"
        >
          <AgentSettings
            :free-only="form.agentFreeOnly !== false"
            :allow-ai="form.mcpAllowAi"
            :allow-generate="form.mcpAllowGenerate"
            @permission="setMcp"
            @manage-skills="skillsState.skillPanel = true"
          />
        </section>
        <section
          v-show="service === 'skills'"
          id="settings-panel-skills"
          role="tabpanel"
          aria-labelledby="settings-service-skills"
          tabindex="0"
          class="settings-panel"
        >
          <SkillManager ref="skillManager" />
        </section>
      </section>
      <section
        v-if="category === 'statistics'"
        id="settings-panel-statistics"
        role="tabpanel"
        aria-labelledby="settings-tab-statistics"
        class="settings-panel"
        tabindex="0"
      >
        <StatisticsSettings :active="shellState.tab === 'settings'" />
      </section>
      <section
        v-if="category === 'guide'"
        id="settings-panel-guide"
        role="tabpanel"
        aria-labelledby="settings-tab-guide"
        tabindex="0"
        class="settings-panel"
      >
        <section
          v-for="topic in operationTopics"
          v-show="guideTopic.id === topic.id"
          :id="`guide-panel-${topic.id}`"
          :key="topic.id"
          role="tabpanel"
          :aria-labelledby="`settings-guide-${topic.id}`"
          tabindex="0"
        >
          <OperationGuide :topic="topic" />
        </section>
      </section>
      <section
        v-show="category === 'other'"
        id="settings-panel-other"
        role="tabpanel"
        aria-labelledby="settings-tab-other"
        tabindex="0"
        class="settings-panel"
      >
        <StorageSettings id="storage" />
        <PreviewSettings id="preview" />
        <UpdateSettings id="updates" />
        <NotifySettings id="notifications" />
      </section>
    </div>
  </div>
</template>

<style scoped>
/*
 * 两栏：左侧设置导航（AI 服务的子项在其下方展开），右侧内容。
 * 导航与内容各自滚动，内容限宽居左，宽屏下不会拉成长行。
 */
.settings-categorized {
  display: grid;
  grid-template-columns: 208px minmax(0, 1fr);
  padding: 0;
  gap: 0;
  overflow: hidden;
}

.settings-navigation {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 20px 12px;
  border-right: 1px solid var(--line);
}

/* 两组 tablist 保留各自的语义，导航里按视觉顺序把子项排在「AI 服务」下面 */
.settings-tabs {
  display: contents;
}

#settings-tab-tags {
  order: 0;
}

#settings-tab-services {
  order: 1;
}

#settings-tab-statistics {
  order: 3;
}

#settings-tab-other {
  order: 4;
}

#settings-tab-guide {
  order: 5;
}

.settings-services-nav.settings-guide-nav {
  order: 6;
}

.settings-tabs button {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 36px;
  padding: 0 12px;
  border-radius: 10px;
  color: var(--text2);
  font-size: 13px;
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-slow) var(--bounce);
}

.settings-tabs button .icon {
  color: var(--muted);
  transition: color var(--dur-fast) var(--ease-out);
}

.settings-tabs button:hover {
  color: var(--text);
  background: var(--hover);
}

.settings-tabs button:active {
  transform: scale(var(--press));
}

.settings-tabs button[aria-selected='true'] {
  background: var(--pink-soft);
  color: var(--pink-deep);
  font-weight: 600;
}

.settings-tabs button[aria-selected='true'] .icon {
  color: var(--pink);
}

.settings-tabs .settings-dirty-dot {
  margin-left: auto;
}

/* 子导航：高度从 0 展开，配合淡入，不跳 */
.settings-services-nav {
  order: 2;
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows var(--dur-slow) var(--ease-out),
    opacity var(--dur-base) var(--ease-out);
}

.settings-services-nav.open {
  grid-template-rows: 1fr;
  opacity: 1;
}

.settings-services-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-height: 0;
  overflow: hidden;
  margin-left: 19px;
  padding: 2px 0 6px 10px;
  border-left: 1px solid var(--line2);
  transition: padding var(--dur-slow) var(--ease-out);
}

.settings-services-nav:not(.open) .settings-services-list {
  padding-block: 0;
}

.settings-services-nav button {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  color: var(--muted);
  font-size: 12.5px;
  text-align: left;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.settings-services-nav button:hover {
  color: var(--text);
  background: var(--hover);
}

.settings-services-nav button[aria-selected='true'] {
  color: var(--text);
  font-weight: 600;
}

/* 当前子项：左侧竖线上的粉色指示 */
.settings-services-nav button[aria-selected='true']::before {
  content: '';
  position: absolute;
  left: -11px;
  top: 7px;
  bottom: 7px;
  width: 2px;
  border-radius: 2px;
  background: var(--pink);
}

.settings-services-nav .settings-dirty-dot {
  margin-left: auto;
}

.settings-dirty-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--pink-deep);
}

.settings-content {
  min-height: 0;
  overflow: auto;
  padding: 24px 36px 48px;
}

/* 面板用 v-show 切换，重新显示时播放一次轻淡入 */
.settings-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 780px;
  animation: view-in var(--dur-base) var(--ease-out);
}

.settings-panel :deep(.operation-guide),
.settings-panel > :deep(.card) {
  flex-shrink: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  background: transparent;
  animation: none;
}

.settings-panel > :deep(.card + .card) {
  margin-top: 12px;
  padding-top: 28px;
  border-top: 1px solid var(--line);
}

.settings-panel :deep(.card-head > .card-icon) {
  display: none;
}

.settings-panel :deep(.sm-group) {
  gap: 0;
}

.settings-panel :deep(.sm-group-title) {
  padding: 12px 0 6px;
}

.settings-panel :deep(.sm-item) {
  padding: 14px 0;
  border: 0;
  border-bottom: 1px solid var(--line);
  border-radius: 0;
}

.inline-field {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.form-field .inline-field .number-input {
  align-self: auto;
  width: 120px;
}

.inline-field .help {
  margin: 0;
}

.data-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 20px;
  margin-top: -5px;
  color: var(--muted);
  font-size: 12px;
}

@media (width <= 1100px) {
  .settings-categorized {
    grid-template-columns: 172px minmax(0, 1fr);
  }

  .settings-content {
    padding: 20px 24px 40px;
  }
}

.model-picker {
  display: flex;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.ai-profile-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 16px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}

.ai-profile-chip,
.ai-profile-add {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--side);
  color: var(--text2);
  font-size: 12.5px;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.ai-profile-chip:hover,
.ai-profile-add:hover {
  background: var(--hover);
  color: var(--text);
}

.ai-profile-chip.selected,
.ai-profile-add.selected {
  border-color: var(--pink-line);
  background: var(--pink-soft);
  color: var(--pink-deep);
  font-weight: 550;
}

.ai-profile-name {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-profile-add {
  background: transparent;
  border-color: var(--line2);
  border-style: dashed;
}

.ai-profile-delete {
  color: var(--bad);
}

.ai-config-grid {
  container-type: inline-size;
}

.ai-config-grid .input,
.ai-config-grid .model-fetch-btn,
.ai-config-actions .btn {
  height: 36px;
}

.ai-config-actions .btn {
  width: 92px;
  padding-inline: 8px;
  justify-content: center;
}

.model-picker input {
  flex: 1;
  min-width: 0;
}

.model-picker :deep(.model-suggestions) {
  width: clamp(120px, 28%, 240px);
  flex-shrink: 0;
}

.model-fetch-btn {
  flex-shrink: 0;
  white-space: nowrap;
}

.vision-options {
  grid-column: 1 / -1;
  min-width: 0;
}

.vision-options summary {
  color: var(--text2);
  cursor: pointer;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.vision-options .form-grid {
  margin-top: 10px;
}

.connection-result,
.model-fetch-status {
  font-size: 12px;
  overflow-wrap: anywhere;
}

.connection-result {
  color: var(--ok);
}

.connection-result.bad,
.model-fetch-status {
  color: var(--bad);
}

@container (width < 440px) {
  .ai-config-grid > .form-field,
  .vision-options .form-field {
    grid-column: 1 / -1;
  }

  .model-picker {
    flex-wrap: wrap;
  }

  .model-picker input {
    flex-basis: 100%;
  }

  .model-picker :deep(.model-suggestions) {
    flex: 1;
  }
}
</style>
