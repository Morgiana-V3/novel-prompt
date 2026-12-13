import type { NaiVersion } from '@shared/generation/types'
import { saveSettings, settingsState } from '../settings/state'
import type { AiPreviewResult } from '@shared/prompts/types'
import type { NaiImage } from '@shared/images/types'
import {
  computed,
  watch,
  reactive,
  ref,
  shallowReactive,
  shallowRef,
  type Ref,
  type WritableComputedRef,
} from 'vue'
import { shellState } from '../../shared/state/shell'
import { toast, reportError } from '../../shared/lib/notifications'
import {
  DEFAULT_PARAMS,
  promptState,
  restorePromptSession,
  type CharDraft,
  type FieldRef,
  type Snapshot,
  type WorkParams,
} from '../prompts/public/draft'
import {
  applyGenerationParams,
  referenceDraft,
  setCreationReferences,
  setCreationVibes,
  setCreationImg2Img,
  DEFAULT_GEN,
  generationParams,
  imageState,
  setPreviewImage,
  type GenOnly,
} from '../generation/public'

/**
 * 生图创作的多标签页：每个标签是一份完全独立的创作（提示词、参数、历史、各分页的结果）。
 * 当前标签的内容就放在原来的全局状态里（promptState / generationParams / 各分页的 tabRef），
 * 其余标签只存快照；切换时整份换出、换入，所以各页面照常读写全局状态即可。
 */

/** 会写进本地存储的部分 */
interface TabContent {
  fragmentLocks: typeof promptState.fragmentLocks
  modelVersion?: NaiVersion
  prompt: string
  negative: string
  characters: CharDraft[]
  params: WorkParams
  history: Snapshot[]
  preciseReferences?: typeof referenceDraft.images
  vibeReferences?: typeof referenceDraft.vibes
  img2img?: typeof referenceDraft.img2img
  gen: GenOnly
}

/** 只保留在本次运行中的部分（推测结果、预览图、各分页的结果） */
interface TabSession {
  lastPreview: { key: string; result: AiPreviewResult } | null
  focus: FieldRef
  currentImage: NaiImage | null
  view: ViewState
}

interface TabEntry {
  modelVersion?: NaiVersion
  id: string
  /** 用户自己起的名字；为空时按主提示词自动显示 */
  title: string
  /** 非当前标签的快照；当前标签为 null（内容在全局状态里） */
  content: TabContent | null
  session: TabSession | null
}

type ViewState = Map<string, Ref<unknown>>

const TABS_KEY = 'np-creation-tabs-v1'
export const MAX_TABS = 10

interface PersistedTabs {
  activeId: string
  tabs: {
    id: string
    title: string
    modelVersion?: NaiVersion
    content: TabContent | null
    aiInstruction?: string
  }[]
}

/* ---------- 各分页的标签内状态 ---------- */

const registry = new Map<string, { init: () => unknown; shallow: boolean }>()
const activeView = shallowRef<ViewState>(new Map())

function makeRef(key: string, view: ViewState): Ref<unknown> {
  const entry = registry.get(key)!
  const value = entry.shallow ? shallowRef(entry.init()) : ref(entry.init())
  view.set(key, value)
  return value
}

/**
 * 跟随当前标签的 ref：用法和 ref 一样，但每个标签各存一份。
 * key 在全应用内唯一（建议「页面.字段」）；shallow 用于含函数或大对象、不需要深层响应的值。
 */
export function tabRef<T>(
  key: string,
  init: () => T,
  options: { shallow?: boolean } = {},
): WritableComputedRef<T> {
  if (!registry.has(key)) {
    registry.set(key, { init, shallow: !!options.shallow })
  }
  const slot = () => (activeView.value.get(key) ?? makeRef(key, activeView.value)) as Ref<T>
  slot()
  return computed({
    get: () => slot().value,
    set: (value: T) => {
      slot().value = value
    },
  })
}

// 只将未完成的文字随原标签保存。一次性授权、从头生成开关、已返回的建议都留在本次会话。
const REQUEST = 'ai.request'
const SUBMITTED = 'ai.sentInstruction'
export const creationAiRequest = tabRef(REQUEST, () => '')
export const submittedAiRequest = tabRef(SUBMITTED, () => '')

function pendingInstruction(view?: ViewState) {
  const text = view?.get(REQUEST)?.value
  return typeof text === 'string' && text.trim() && text !== view?.get(SUBMITTED)?.value
    ? text
    : undefined
}

function restoredSession(active: boolean, text?: string) {
  if (typeof text !== 'string' || !text.trim()) {
    return null
  }
  const session = active ? null : blankSession()
  const view = session?.view ?? activeView.value
  if (session) {
    view.set(REQUEST, ref(text))
  } else {
    creationAiRequest.value = text
  }
  view.set('ai.requestExpanded', ref(true))
  return session
}

/* ---------- 切换期间不能离开的任务 ---------- */

const locks = shallowReactive(new Set<() => string | false>())

/** 注册一个「正在进行、不能切换标签」的判断，返回原因或 false */
export function lockTabs(check: () => string | false): () => void {
  locks.add(check)
  return () => locks.delete(check)
}

function blocker(): string | false {
  if (imageState.generating) {
    return '正在生图'
  }
  for (const check of locks) {
    const reason = check()
    if (reason) {
      return reason
    }
  }
  return false
}

/* ---------- 快照 ---------- */

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function blankContent(): TabContent {
  return {
    fragmentLocks: [],
    modelVersion: settingsState.settings?.naiVersion ?? 'v5',
    prompt: '',
    negative: '',
    characters: [],
    params: { ...DEFAULT_PARAMS },
    history: [],
    gen: { ...DEFAULT_GEN, seed: null },
  }
}

function blankSession(): TabSession {
  return { lastPreview: null, focus: { kind: 'base' }, currentImage: null, view: new Map() }
}

function capture(): { content: TabContent; session: TabSession } {
  return {
    content: clone({
      fragmentLocks: promptState.fragmentLocks,
      modelVersion:
        shellState.tab === 'creation'
          ? (settingsState.settings?.naiVersion ?? 'v5')
          : tabModelVersion(creationTabs.activeId),
      prompt: promptState.prompt,
      negative: promptState.negative,
      characters: promptState.characters,
      params: promptState.params,
      history: promptState.history,
      gen: generationParams,
      preciseReferences: referenceDraft.images,
      vibeReferences: referenceDraft.vibes,
      img2img: referenceDraft.img2img,
    }),
    session: {
      lastPreview: promptState.lastPreview,
      focus: { ...promptState.focus },
      currentImage: imageState.currentImage,
      view: activeView.value,
    },
  }
}

function restore(content: TabContent, session: TabSession): void {
  restorePromptSession({
    fragmentLocks: content.fragmentLocks,
    prompt: content.prompt,
    negative: content.negative,
    characters: content.characters,
    params: content.params,
    history: content.history,
    lastPreview: session.lastPreview,
    focus: session.focus,
  })
  applyGenerationParams({ ...DEFAULT_GEN, ...content.gen })
  setCreationReferences(content.preciseReferences)
  setCreationVibes(content.vibeReferences)
  setCreationImg2Img(content.img2img ?? null)
  setPreviewImage(session.currentImage)
  for (const key of registry.keys()) {
    if (!session.view.has(key)) {
      makeRef(key, session.view)
    }
  }
  activeView.value = session.view
}

const hasContent = (content: TabContent) =>
  !!(
    content.fragmentLocks?.length ||
    content.preciseReferences?.length ||
    content.vibeReferences?.length ||
    content.img2img ||
    content.prompt.trim() ||
    content.negative.trim() ||
    content.characters.some((character) => character.prompt.trim() || character.negative.trim())
  )

/* ---------- 标签列表 ---------- */

let seq = 0
const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}`

function loadTabs(): { activeId: string; list: TabEntry[] } {
  try {
    const saved = JSON.parse(localStorage.getItem(TABS_KEY) ?? 'null') as PersistedTabs | null
    if (saved?.tabs?.some((tab) => tab.id === saved.activeId)) {
      return {
        activeId: saved.activeId,
        list: saved.tabs.map((tab) => ({
          id: tab.id,
          modelVersion: tab.modelVersion ?? tab.content?.modelVersion,
          title: tab.title ?? '',
          // 当前标签的内容沿用原来的存储（np-workspace-v1 / np-gen-params）
          content:
            tab.id === saved.activeId
              ? null
              : { ...blankContent(), ...tab.content, modelVersion: tab.content?.modelVersion },
          session: restoredSession(tab.id === saved.activeId, tab.aiInstruction),
        })),
      }
    }
  } catch {
    // 损坏时退回单个标签
  }
  // 首次使用：现有的提示词成为第一个标签
  const id = newId()
  return { activeId: id, list: [{ id, title: '', content: null, session: null }] }
}

const initial = loadTabs()
// 开发期间试过的「创作 N」自动编号统一回到默认名
for (const entry of initial.list) {
  if (/^创作 \d+$/.test(entry.title)) {
    entry.title = ''
  }
}

export const creationTabs = reactive({
  activeId: initial.activeId,
  list: initial.list,
})

function instructionOf(tab: TabEntry) {
  return pendingInstruction(tab.id === creationTabs.activeId ? activeView.value : tab.session?.view)
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
watch([creationAiRequest, submittedAiRequest], () => {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveTabs, 350)
})
window.addEventListener('pagehide', () => {
  if (saveTimer !== undefined) {
    saveTabs()
  }
})

function saveTabs(): void {
  clearTimeout(saveTimer)
  saveTimer = undefined
  const data: PersistedTabs = {
    activeId: creationTabs.activeId,
    tabs: creationTabs.list.map((tab) => ({
      id: tab.id,
      title: tab.title,
      modelVersion: tab.modelVersion,
      aiInstruction: instructionOf(tab),
      content: tab.id === creationTabs.activeId ? null : tab.content,
    })),
  }
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify(data))
  } catch (error) {
    reportError(error)
  }
}

const activeEntry = () => creationTabs.list.find((tab) => tab.id === creationTabs.activeId)!

// Model saves are shared by the topbar and both tabbed editors. Rapid switches keep
// the latest selection visible while the host acknowledges earlier writes.
let modelWrite: Promise<void> | undefined
let desiredVersion: NaiVersion | undefined
export function syncTabModel(version: NaiVersion): Promise<void> {
  const settings = settingsState.settings
  if (!settings || (settings.naiVersion === version && !modelWrite)) {
    return Promise.resolve()
  }
  desiredVersion = version
  if (modelWrite) {
    settings.naiVersion = version
    return modelWrite
  }
  let confirmed = settings.naiVersion
  async function write() {
    try {
      while (desiredVersion) {
        const requested = desiredVersion
        if (settingsState.settings) {
          settingsState.settings.naiVersion = requested
        }
        try {
          await saveSettings({ naiVersion: requested })
          confirmed = requested
        } catch (error) {
          if (requested === desiredVersion) {
            if (settingsState.settings) {
              settingsState.settings.naiVersion = confirmed
            }
            throw error
          }
        }
        if (desiredVersion === requested) {
          break
        }
      }
    } finally {
      modelWrite = undefined
      desiredVersion = undefined
    }
  }
  modelWrite = write()
  return modelWrite
}

export function tabModelVersion(id: string): NaiVersion {
  const entry = creationTabs.list.find((tab) => tab.id === id)
  const vibes = id === creationTabs.activeId ? referenceDraft.vibes : entry?.content?.vibeReferences
  if (vibes?.length) {
    return 'v4.5'
  }
  return (
    entry?.content?.modelVersion ??
    entry?.modelVersion ??
    settingsState.settings?.naiVersion ??
    'v5'
  )
}

export async function setCreationModel(version: NaiVersion) {
  const selected = referenceDraft.vibes.length ? 'v4.5' : version
  const entry = activeEntry()
  const previous = entry.modelVersion
  entry.modelVersion = selected
  saveTabs()
  try {
    await syncTabModel(selected)
  } catch (error) {
    if (entry === activeEntry() && entry.modelVersion === selected) {
      entry.modelVersion = previous
      saveTabs()
    }
    throw error
  }
}

// Recipe imports also change the model through the existing settings entry point.
watch(
  () => settingsState.settings?.naiVersion,
  (version, previous) => {
    if (!version || desiredVersion) {
      return
    }
    if (!previous) {
      for (const entry of creationTabs.list) {
        entry.modelVersion ??= tabModelVersion(entry.id)
      }
    } else {
      activeEntry().modelVersion = version
    }
    saveTabs()
  },
  { flush: 'sync' },
)

function leaveActive(): boolean {
  const reason = blocker()
  if (reason) {
    toast(`${reason}，完成后再切换标签`)
    return false
  }
  const entry = activeEntry()
  const snap = capture()
  entry.content = snap.content
  entry.session = snap.session
  return true
}

function enter(entry: TabEntry): void {
  const version = tabModelVersion(entry.id)
  restore(entry.content ?? blankContent(), entry.session ?? blankSession())
  entry.content = null
  entry.session = null
  creationTabs.activeId = entry.id
  entry.modelVersion = version
  saveTabs()
  syncTabModel(version).catch(reportError)
}

export function switchTab(id: string): void {
  const target = creationTabs.list.find((tab) => tab.id === id)
  if (!target || id === creationTabs.activeId || !leaveActive()) {
    return
  }
  enter(target)
}

/** 新建一个空白标签（提示词、参数、历史全部从默认开始），加在最右边；成功时返回 true */
export function createTab(title = ''): boolean {
  if (creationTabs.list.length >= MAX_TABS) {
    toast(`最多同时打开 ${MAX_TABS} 个标签，请先关闭不用的标签`)
    return false
  }
  if (!leaveActive()) {
    return false
  }
  creationTabs.list.push({
    id: newId(),
    title: title.trim().slice(0, 40),
    modelVersion: settingsState.settings?.naiVersion ?? 'v5',
    content: null,
    session: null,
  })
  enter(creationTabs.list[creationTabs.list.length - 1])
  return true
}

/**
 * 图集、收藏、反推等外部入口载入配置前调用：不覆盖正在编辑的内容。
 * 当前标签还是空白就直接用它，否则新开一个标签承接；返回 false 表示这次不能载入。
 */
export function openTabForLoad(title = ''): boolean {
  const live: TabContent = { ...blankContent(), ...capture().content }
  if (hasContent(live) || pendingInstruction(activeView.value)) {
    return createTab(title)
  }
  const reason = blocker()
  if (reason) {
    toast(`${reason}，完成后再载入`)
    return false
  }
  if (title) {
    activeEntry().title = title.trim().slice(0, 40)
  }
  // An imported recipe can already match the global model while this blank tab remembers another.
  activeEntry().modelVersion = settingsState.settings?.naiVersion ?? 'v5'
  saveTabs()
  return true
}

export function closeTab(id: string): void {
  if (creationTabs.list.length <= 1) {
    return
  }
  const index = creationTabs.list.findIndex((tab) => tab.id === id)
  if (index < 0) {
    return
  }
  if (id === creationTabs.activeId) {
    if (!leaveActive()) {
      return
    }
    const next = creationTabs.list[index + 1] ?? creationTabs.list[index - 1]
    enter(next)
  }
  const [removed] = creationTabs.list.splice(index, 1)
  saveTabs()
  if (
    (removed.content && hasContent(removed.content)) ||
    pendingInstruction(removed.session?.view)
  ) {
    toast(`已关闭「${tabTitle(removed)}」`, {
      label: '撤销',
      run: () => {
        if (creationTabs.list.length >= MAX_TABS) {
          toast(`最多同时打开 ${MAX_TABS} 个标签`)
          return
        }
        creationTabs.list.splice(Math.min(index, creationTabs.list.length), 0, removed)
        switchTab(removed.id)
        saveTabs()
      },
    })
  }
}

export function renameTab(id: string, title: string): void {
  const entry = creationTabs.list.find((tab) => tab.id === id)
  if (entry) {
    // 清空名字即回到默认的「新标签」
    entry.title = title.trim().slice(0, 40)
    saveTabs()
  }
}

/** 标签名：用户改的名字或载入来源（如收藏名）；默认统一叫「新标签」，同名无妨（内部按 id 区分） */
export function tabTitle(entry: TabEntry): string {
  return entry.title || '新标签'
}

export const tabsLocked = computed(() => !!blocker())

/** 当前不能切换或新开标签的原因（任务进行中等），没有时为 false */
export const tabsBlocker = () => blocker()

/** Read a named creation without switching the user's active editor. */
export function creationSnapshots() {
  return creationTabs.list.map((tab, index) => {
    const content =
      tab.id === creationTabs.activeId
        ? {
            prompt: promptState.prompt,
            negative: promptState.negative,
            characters: promptState.characters,
            params: promptState.params,
            gen: generationParams,
          }
        : (tab.content ?? blankContent())
    return {
      id: tab.id,
      title: `${index + 1} · ${tabTitle(tab)}`,
      content: clone({
        prompt: content.prompt,
        negative: content.negative,
        characters: content.characters,
        params: content.params,
        gen: content.gen,
      }),
    }
  })
}

/** 给 Agent 的标签概览：只含 id、名称、是否当前、是否为空，不含提示词正文 */
export function tabSummaries(): { id: string; title: string; active: boolean; empty: boolean }[] {
  return creationTabs.list.map((tab) => ({
    id: tab.id,
    title: tabTitle(tab),
    active: tab.id === creationTabs.activeId,
    // 当前标签的内容在全局状态里，直接读取，避免每次快照都复制整份历史
    empty:
      !instructionOf(tab) &&
      !hasContent(
        tab.content ?? {
          ...blankContent(),
          fragmentLocks: promptState.fragmentLocks,
          preciseReferences: referenceDraft.images,
          vibeReferences: referenceDraft.vibes,
          img2img: referenceDraft.img2img,
          prompt: promptState.prompt,
          negative: promptState.negative,
          characters: promptState.characters,
        },
      ),
  }))
}
