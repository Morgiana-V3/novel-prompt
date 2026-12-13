<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRefs, useId, watch } from 'vue'
import {
  MAX_CANVAS_AI_REFERENCES,
  CANVAS_AI_HISTORY_WINDOW,
  validateCanvasAttachments,
  canvasAiRecentReferences,
  type CanvasAiMode,
  type CanvasAiEdit,
  type CanvasAiAttachment,
  type CanvasAiNodeReference,
} from '@shared/canvas-ai'
import type { CanvasCommandRequest, CanvasCommandResult } from '@shared/contracts/canvas-command'
import { markRaw } from 'vue'
import {
  assertCanvasAiEditCurrent,
  assertCanvasProposalTargets,
  checkCanvasPromptChanges,
  scopeCanvasAiEditGuard,
} from './canvas-ai-edit-guard'
import type { SkillConfigItem } from '@shared/skills/types'
import { modelVision, visionProvider } from '@shared/settings/vision'
import { settingsState, sessionModelLabel } from '../settings/state'
import AiModelPicker from '../settings/AiModelPicker.vue'
import Icon from '../../shared/ui/Icon.vue'
import { DRAG_ASSET_MIME, activeCanvasDrag, clearCanvasDrag } from './canvas-drag'
import { snapshotVibeSource } from './canvas-reference-bindings'
import { canvasMaskPreviews } from './canvas-mask-preview'
import { previewCanvasProposal } from './canvas-proposal-preview'
import CanvasProposalPreview from './CanvasProposalPreview.vue'
import { cleanErr } from '../../shared/lib/format'
import MarkdownText from '../../shared/ui/MarkdownText.vue'
import type { CanvasMention } from '../../shared/lib/markdown'
import type { IconName } from '../../shared/ui/icons'
import {
  buildCanvasAiSnapshot,
  canvasAiNodeReference,
  captureCanvasAiEditGuard,
  type CanvasAiAppliedTarget,
  type CanvasAiEditGuard,
} from './canvas-ai-edits'
import {
  askForCanvasConversation,
  canvasRequestMessages,
  compactCanvasThread,
  createConversation,
  removeCanvasConversation,
  conversationBusy,
  hasCanvasChatDraft,
  uncompactedConversationMessages,
  type CanvasAiChatState,
  type CanvasChatMessage,
  type CanvasChatReference,
  type CanvasConversation,
  type CanvasDraftPart,
} from './canvas-ai-chat'
import {
  captureEditorRange,
  createInlineChipElement,
  detectInlineTrigger,
  insertChipIntoEditor,
  insertPlainTextIntoEditor,
  placeCaretAfter,
  placeCaretAtEnd,
  readPartsFromEditor,
  referenceKey,
  renderPartsToEditor,
  serializeDraftParts,
  type InlineChipMeta,
  type InlineTriggerMatch,
} from './canvas-ai-composer'
import { canvasFileAccept, useCanvasChatFiles } from './use-canvas-chat-files'
import {
  buildCanvasMentionMenu,
  type CanvasMentionGroup,
  type CanvasMentionRow,
} from './canvas-mention-menu'
import { activeOperationOutput, allOperationOutputs } from './session'
import type { OperationDialogTab } from './CanvasOperationDialog.vue'
import { operationLabel, operationTitle, TOOL_ICONS } from './operations'
import type { CanvasAsset, CanvasImage, CanvasOperation, CanvasSession } from './session'
import type { CanvasPreview } from './use-canvas-previews'

type CanvasRefItem =
  | {
      id: number
      kind: 'image'
      title: string
      typeLabel: string
      details?: string
      icon: IconName
      image: CanvasImage
    }
  | {
      id: number
      kind: 'operation'
      title: string
      typeLabel: string
      details?: string
      icon: IconName
      operation: CanvasOperation
    }

type Picker = InlineTriggerMatch | { kind: 'skill-search'; query: string }

const MAX_SELECTED_SKILLS = 6
const skillScopes = {
  all: '全部 通用',
  optimize: '智能优化 描述转提示词',
  preview: '画面推测',
  inpaint: '局部重绘',
}
const actionLabels = {
  created: '已新建',
  updated: '已更新',
  connected: '已连线',
  disconnected: '已断线',
  removed: '已移除',
}

const props = defineProps<{
  width: number
  maxWidth: number
  session: CanvasSession
  chat: CanvasAiChatState
  title: string
  placeAttachment: (file: Extract<CanvasAiAttachment, { kind: 'image' }>) => Promise<CanvasImage>
  imagePreview: (asset: CanvasAsset) => CanvasPreview | undefined
}>()

const emit = defineEmits<{
  resize: [width: number, persist: boolean]
  close: []
  focusClassic: []
  applyEdit: [
    edit: CanvasAiEdit,
    guard: CanvasAiEditGuard,
    done: (targets: CanvasAiAppliedTarget[], error?: string) => void,
    placedDimensions?: ReadonlyMap<string, { width: number; height: number }>,
  ]
  focusReference: [reference: CanvasAiNodeReference]
  focusNode: [id: number]
  openNode: [id: number, tab: OperationDialogTab]
}>()

const { conversations, activeId } = toRefs(props.chat)
const conversation = computed(
  () => conversations.value.find((entry) => entry.id === activeId.value) ?? conversations.value[0],
)
const { fileInput, dragging, pickFiles, pasteFiles, dragEnter, dragOver, dragLeave, dropFiles } =
  useCanvasChatFiles(conversation, insertFileChip)
const galleryDragOver = ref(false)
const showDropHint = computed(() => dragging.value || galleryDragOver.value)

function isGalleryDrag(event: DragEvent) {
  return (
    activeCanvasDrag.value?.kind === 'gallery' ||
    event.dataTransfer?.types.includes(DRAG_ASSET_MIME)
  )
}

function onDrawerDragOver(event: DragEvent) {
  if (isGalleryDrag(event) && event.dataTransfer) {
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    galleryDragOver.value = true
    return
  }
  dragOver(event)
}

function resetGalleryDragHint() {
  galleryDragOver.value = false
}

function onDrawerDragLeave(event: DragEvent) {
  if (!(event.relatedTarget instanceof Node) || !panelRef.value?.contains(event.relatedTarget)) {
    galleryDragOver.value = false
  }
  dragLeave()
}

async function onDrawerDrop(event: DragEvent) {
  galleryDragOver.value = false
  if (!isGalleryDrag(event)) {
    return dropFiles(event)
  }
  event.preventDefault()
  const drag = activeCanvasDrag.value
  clearCanvasDrag()
  const thread = conversation.value
  if (!canAttach.value) {
    thread.error = thread.importingAttachments
      ? '请等待当前附件读取完成'
      : '引用已满，请先移除一个附件或节点'
    return
  }
  thread.importingAttachments = true
  thread.error = ''
  try {
    const asset =
      drag?.kind === 'gallery'
        ? drag.asset
        : JSON.parse(event.dataTransfer?.getData(DRAG_ASSET_MIME) || 'null')
    if (
      asset?.kind !== 'gallery' ||
      typeof asset.name !== 'string' ||
      !/^[\w.-]{1,230}\.png$/iu.test(asset.name) ||
      asset.name.includes('..')
    ) {
      throw new Error('无法读取图库素材')
    }
    const imageName = await window.canvasApi.naiImportReference(asset.name)
    if (thread.attachments.some((file) => file.kind === 'image' && file.imageName === imageName)) {
      throw new Error('相同附件已经添加')
    }
    const label = typeof asset.label === 'string' ? asset.label.trim() : ''
    const attachment: CanvasAiAttachment = {
      kind: 'image',
      imageName,
      label: (label || asset.name).slice(0, 120),
    }
    validateCanvasAttachments([...thread.attachments, attachment], thread.explicitRefs.length)
    if (conversation.value === thread && composerRef.value) {
      insertFileChip(attachment)
    } else {
      thread.draftParts = [
        ...fallbackDraftParts(thread),
        { kind: 'file', attachment },
        { kind: 'text', text: ' ' },
      ]
      thread.draft = serializeDraftParts(thread.draftParts)
      thread.attachments.push(attachment)
    }
  } catch (error) {
    thread.error = cleanErr(error)
  } finally {
    thread.importingAttachments = false
  }
}

const previewImage = ref<{ url: string; label: string } | null>(null)
const hoverPreview = ref<{
  url: string
  label: string
  x: number
  y: number
  attachment?: CanvasAiAttachment
  chipEl?: HTMLElement
} | null>(null)
let hoverPreviewTimer: ReturnType<typeof setTimeout> | undefined

function clearHoverPreviewTimer() {
  if (hoverPreviewTimer !== undefined) {
    clearTimeout(hoverPreviewTimer)
    hoverPreviewTimer = undefined
  }
}

function showHoverPreview(
  anchor: HTMLElement,
  url: string,
  label: string,
  attachment?: CanvasAiAttachment,
  chipEl?: HTMLElement,
) {
  clearHoverPreviewTimer()
  const rect = anchor.getBoundingClientRect()
  const maxWidth = 228
  const x = Math.max(
    maxWidth / 2 + 10,
    Math.min(innerWidth - maxWidth / 2 - 10, rect.left + rect.width / 2),
  )
  const y = Math.max(12, rect.top - 8)
  hoverPreview.value = { url, label, x, y, attachment, chipEl }
}

function scheduleHideHoverPreview() {
  clearHoverPreviewTimer()
  hoverPreviewTimer = setTimeout(() => {
    hoverPreview.value = null
  }, 140)
}

function hideHoverPreviewNow() {
  clearHoverPreviewTimer()
  hoverPreview.value = null
}

function openHoverPreviewImage() {
  const current = hoverPreview.value
  if (!current) {
    return
  }
  hideHoverPreviewNow()
  openPreviewImage(current.url, current.label)
}

function pinHoverPreviewAttachment() {
  const current = hoverPreview.value
  if (!current?.attachment) {
    return
  }
  hideHoverPreviewNow()
  useAttachment(current.attachment, current.chipEl).catch(() => {})
}
const historyOpen = ref(false)
const picker = ref<Picker | null>(null)
const skills = ref<SkillConfigItem[]>([])
const skillLoadError = ref(false)
let offSkills: (() => void) | undefined
const skillPicker = computed(
  () => picker.value?.kind === 'skill-slash' || picker.value?.kind === 'skill-search',
)
const inlinePicker = computed(
  () => picker.value?.kind === 'mention' || picker.value?.kind === 'skill-slash',
)
const selectedSkills = computed(() =>
  conversation.value.selectedSkillIds.flatMap(
    (id) => skills.value.find((skill) => skill.id === id) ?? [],
  ),
)
const matchingSkills = computed(() => {
  const query = picker.value?.query.trim().toLowerCase() ?? ''
  return skills.value.filter((skill) =>
    [skill.name, skill.description, skill.scope, skillScopes[skill.scope], skill.model].some(
      (field) => field.toLowerCase().includes(query),
    ),
  )
})

async function loadSkills() {
  try {
    skills.value = await window.canvasApi.skillsList()
    skillLoadError.value = false
  } catch {
    skillLoadError.value = true
  }
}
const highlight = ref(0)
const pickerLevel = ref<1 | 2>(1)
const openGroupKey = ref('')
const subHighlight = ref(0)
const mentionPopoverStyle = ref<Record<string, string>>({})
const mentionPopoverSide = ref<'top' | 'bottom'>('bottom')
const submenuStyle = ref<Record<string, string>>({})
let submenuSwitchTimer = 0
const panelRef = ref<HTMLElement>()
const messagesRef = ref<HTMLElement>()
const composerRef = ref<HTMLElement>()
const searchInputRef = ref<HTMLInputElement>()
const mentionPopoverRef = ref<HTMLElement>()
const submenuRef = ref<HTMLElement>()
const listboxId = useId()
const historyId = useId()
let savedRange: Range | null = null
let lastDomSignature = ''

function draftSignature(thread: CanvasConversation): string {
  return JSON.stringify([
    thread.id,
    thread.draftParts,
    thread.draft,
    thread.explicitRefs.map(referenceKey),
    thread.selectedSkillIds,
    thread.attachments.map((file) =>
      file.kind === 'image' ? ['img', file.imageName] : ['doc', file.label, file.text.length],
    ),
  ])
}

const currentDraftSignature = computed(() => draftSignature(conversation.value))

const isEditorEmpty = computed(
  () =>
    !conversation.value.draft &&
    !conversation.value.explicitRefs.length &&
    !conversation.value.selectedSkillIds.length &&
    !conversation.value.attachments.length,
)

const configuredModel = computed(() => {
  if (sessionModelLabel()) {
    return sessionModelLabel()
  }
  const settings = settingsState.settings
  if (!settings) {
    return ''
  }
  return settings.apiKey?.trim() && settings.model?.trim() ? settings.model.trim() : ''
})

const canvasItems = computed<CanvasRefItem[]>(() => {
  const images: CanvasRefItem[] = props.session.images.map((image) => {
    const dims =
      image.asset.width && image.asset.height
        ? `${image.asset.width}×${image.asset.height}`
        : undefined
    return {
      id: image.id,
      kind: 'image',
      title: image.asset.label ?? `图片 ${image.id}`,
      typeLabel: '图片',
      details: dims,
      icon: 'image',
      image,
    }
  })
  const operations: CanvasRefItem[] = props.session.operations.map((operation) => {
    const label = operationLabel(operation.kind)
    const promptPreview = operation.request.base.trim().slice(0, 48)
    return {
      id: operation.id,
      kind: 'operation',
      title: operationTitle(operation),
      typeLabel: label,
      details: promptPreview || undefined,
      icon: TOOL_ICONS[operation.kind],
      operation,
    }
  })
  return [...images, ...operations]
})

const starterPrompts = computed(() => {
  if (canvasItems.value.length) {
    return [
      { icon: 'frame', text: '检查图中人物的手与道具是否接触，先给建议' },
      { icon: 'brush', text: '只重绘局部，保留人物和周围环境' },
      { icon: 'edit', text: '保留画师串和构图，另做一张厚涂对照' },
    ] as const
  }
  return [
    { icon: 'generate', text: '水彩插画，花店老板把一束花递给顾客' },
    { icon: 'layers', text: '同一位旅人，分别在车站、渡口和山顶，分三张图' },
    { icon: 'frame', text: '水墨远景，峡谷深处的船夫撑篙过江' },
  ] as const
})

function insertStarter(text: string) {
  const editor = composerRef.value
  if (!editor) {
    return
  }
  focusInput()
  placeCaretAtEnd(editor)
  insertPlainTextIntoEditor(editor, (hasCanvasChatDraft(conversation.value) ? '\n' : '') + text)
  syncDraftFromDom()
  saveSelection()
}

const itemsById = computed(() => new Map(canvasItems.value.map((item) => [item.id, item])))
const canvasMentions = computed<CanvasMention[]>(() =>
  canvasItems.value.map((item) => ({
    id: item.id,
    title: item.title,
    label: item.kind === 'image' ? item.image.asset.label : item.operation.label,
  })),
)

function referenceFor(
  item: CanvasRefItem,
  reference = canvasAiNodeReference(props.session, item.id),
): CanvasChatReference {
  const outputs =
    item.kind === 'operation' && reference.outputId
      ? allOperationOutputs(props.session, item.operation)
      : []
  const index = outputs.findIndex((output) => output.id === reference.outputId)
  let title = item.title
  if (index >= 0) {
    title += ` · 结果 ${index + 1}`
  } else if (reference.sourceId !== undefined) {
    const sourceTitle =
      itemsById.value.get(reference.sourceId)?.title ?? `图片 ${reference.sourceId}`
    title += ` · 底图 ${sourceTitle}`
  }
  return { ...reference, title }
}

function referenceAvailable(reference: CanvasAiNodeReference): boolean {
  if (reference.sourceId !== undefined) {
    return itemsById.value.get(reference.sourceId)?.kind === 'image'
  }
  const item = itemsById.value.get(reference.id)
  if (!item) {
    return false
  }
  if (!reference.outputId) {
    return true
  }
  return (
    item.kind === 'operation' &&
    allOperationOutputs(props.session, item.operation).some(
      (output) => output.id === reference.outputId,
    )
  )
}

function referenceSendable(reference: CanvasAiNodeReference) {
  return itemsById.value.has(reference.id) && referenceAvailable(reference)
}

const explicitRefs = computed(() => conversation.value.explicitRefs)
const canAttach = computed(
  () =>
    !conversation.value.importingAttachments &&
    explicitRefs.value.length + conversation.value.attachments.length < MAX_CANVAS_AI_REFERENCES,
)
const pinnedKeys = computed(() => new Set(explicitRefs.value.map(referenceKey)))
const implicitRefs = computed(() => {
  const selectedId = props.session.selectedId
  if (selectedId === null || !canAttach.value) {
    return []
  }
  const item = itemsById.value.get(selectedId)
  if (!item) {
    return []
  }
  const reference = referenceFor(item)
  return pinnedKeys.value.has(referenceKey(reference)) ? [] : [reference]
})

const nextHistory = computed(() =>
  uncompactedConversationMessages(conversation.value).slice(1 - CANVAS_AI_HISTORY_WINDOW),
)

const uncompactedCount = computed(() => uncompactedConversationMessages(conversation.value).length)

const canManualCompact = computed(
  () => !conversationBusy(conversation.value) && uncompactedCount.value >= 6,
)

const contextUsageHint = computed(() => {
  const usage = conversation.value.lastUsage
  if (!usage) {
    return '压缩较早对话，保留关键记忆并释放上下文'
  }
  const formatTokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
  const approx = usage.estimated ? '约 ' : ''
  if (!usage.contextWindow) {
    return `压缩较早对话（最近输入${approx}${formatTokens(usage.promptTokens)} tokens）`
  }
  return `压缩较早对话（最近输入${approx}${formatTokens(usage.promptTokens)} / ${formatTokens(usage.contextWindow)} tokens）`
})

const showPendingStatus = computed(() => {
  const thread = conversation.value
  if (thread.compacting) {
    return true
  }
  if (!thread.pending) {
    return false
  }
  const hasStreamingContent = thread.messages.some(
    (message) => message.streaming && message.content.length > 0,
  )
  if (!hasStreamingContent) {
    return true
  }
  return /校验|编排|查看|参考|压缩|深度思考/.test(thread.step)
})

function handleManualCompact() {
  compactCanvasThread(conversation.value, props.title).catch(() => {})
}

function isVisualReference(reference: CanvasAiNodeReference) {
  return (
    reference.sourceId !== undefined ||
    reference.outputId !== undefined ||
    itemsById.value.get(reference.id)?.kind === 'image'
  )
}

const textOnlyImages = computed(() => {
  const settings = settingsState.settings
  if (
    sessionModelLabel() ||
    !settings ||
    modelVision(settings.model) !== 'no' ||
    visionProvider(settings)
  ) {
    return false
  }
  return (
    conversation.value.attachments.some((file) => file.kind === 'image') ||
    explicitRefs.value.some(isVisualReference) ||
    nextHistory.value.some(
      (message) =>
        message.role === 'user' &&
        (message.attachments?.some((file) => file.kind === 'image') ||
          message.references?.some(isVisualReference)),
    )
  )
})

const contextSummary = computed(() =>
  textOnlyImages.value ? '当前模型仅支持文字，本轮不发送图片' : '',
)

const pickerOptions = computed(() => {
  const query = picker.value?.query.trim().toLocaleLowerCase() ?? ''
  const attachedNodes = new Set(explicitRefs.value.map((reference) => reference.id))
  return canvasItems.value.filter((item) => {
    if (attachedNodes.has(item.id)) {
      const reference = canvasAiNodeReference(props.session, item.id)
      if (pinnedKeys.value.has(referenceKey(reference))) {
        return false
      }
    }
    if (!query) {
      return true
    }
    return [item.title, item.typeLabel, item.details, `#${item.id}`].some((text) =>
      text?.toLocaleLowerCase().includes(query),
    )
  })
})

const mentionMenu = computed(() =>
  buildCanvasMentionMenu(pickerOptions.value, props.session, picker.value?.query ?? ''),
)

const openMentionGroup = computed<CanvasMentionGroup<CanvasRefItem> | undefined>(() =>
  mentionMenu.value.cascade
    ? mentionMenu.value.groups.find((group) => group.key === openGroupKey.value)
    : undefined,
)

const optionCount = computed(() => {
  if (skillPicker.value) {
    return matchingSkills.value.length
  }
  return canAttach.value ? mentionMenu.value.rows.length : 0
})

const highlightedOptionId = computed(() => {
  if (!picker.value) {
    return undefined
  }
  if (!skillPicker.value && pickerLevel.value === 2 && openMentionGroup.value?.items.length) {
    const subIdx = Math.min(subHighlight.value, openMentionGroup.value.items.length - 1)
    return `${listboxId}-sub-${subIdx}`
  }
  return optionCount.value ? `${listboxId}-${highlightedIndex()}` : undefined
})

function highlightedIndex() {
  return Math.min(highlight.value, Math.max(0, optionCount.value - 1))
}

function clearSubmenuTimer() {
  window.clearTimeout(submenuSwitchTimer)
  submenuSwitchTimer = 0
}

function resetCascadeState() {
  clearSubmenuTimer()
  pickerLevel.value = 1
  openGroupKey.value = ''
  subHighlight.value = 0
}

function placeMentionPopover() {
  const current = picker.value
  const panel = mentionPopoverRef.value
  const editor = composerRef.value
  if (!current || current.kind !== 'mention' || !panel || !editor || !current.node.isConnected) {
    return
  }
  const range = document.createRange()
  const start = Math.max(0, Math.min(current.start, current.node.length))
  const end = Math.min(start + 1, current.node.length)
  range.setStart(current.node, start)
  range.setEnd(current.node, end)
  const caret = range.getClientRects()[0]
  const bounds = editor.getBoundingClientRect()
  if (
    !caret ||
    caret.bottom < Math.max(0, bounds.top) ||
    caret.top > Math.min(window.innerHeight, bounds.bottom)
  ) {
    picker.value = null
    return
  }
  const below = Math.max(0, window.innerHeight - caret.bottom - 12)
  const above = Math.max(0, caret.top - 12)
  const list = panel.querySelector<HTMLElement>('.ai-mention-list')
  const desired = Math.min((list?.scrollHeight ?? panel.scrollHeight) + 46, 280)
  const openAbove = above >= desired || above > below
  const maxList = Math.max(72, Math.min(openAbove ? above : below, 280) - 46)
  panel.style.setProperty('--picker-max', `${Math.round(maxList)}px`)
  mentionPopoverSide.value = openAbove ? 'bottom' : 'top'
  const width = panel.offsetWidth || (mentionMenu.value.cascade ? 236 : 264)
  const height = panel.offsetHeight || desired
  const left = Math.max(8, Math.min(caret.left - 16, window.innerWidth - width - 8))
  const arrow = Math.max(14, Math.min(width - 14, caret.left + Math.max(0, caret.width / 2) - left))
  const top = openAbove
    ? Math.max(8, caret.top - height - 8)
    : Math.min(window.innerHeight - height - 8, caret.bottom + 8)
  mentionPopoverStyle.value = {
    left: `${Math.round(left)}px`,
    top: `${Math.round(top)}px`,
    '--picker-arrow': `${Math.round(arrow)}px`,
    '--picker-max': `${Math.round(maxList)}px`,
  }
  nextTick(placeMentionSubmenu).catch(() => {})
}

function placeMentionSubmenu() {
  const panel = mentionPopoverRef.value
  const menu = submenuRef.value
  if (!panel || !menu || !openGroupKey.value) {
    return
  }
  const row = panel.querySelector<HTMLElement>(
    `[data-mention-group="${CSS.escape(openGroupKey.value)}"]`,
  )
  if (!row) {
    return
  }
  const panelRect = panel.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  const width = menu.offsetWidth || 244
  const height = menu.offsetHeight || 180
  const fitsLeft = panelRect.left - width - 6 >= 8
  const top =
    Math.max(8, Math.min(rowRect.top - 5, window.innerHeight - height - 8)) - panelRect.top
  submenuStyle.value = {
    top: `${Math.round(top)}px`,
    left: fitsLeft ? `${-width - 6}px` : 'calc(100% + 6px)',
  }
  menu.dataset.side = fitsLeft ? 'left' : 'right'
}

function openMentionGroupAt(key: string, focus = false) {
  clearSubmenuTimer()
  if (openGroupKey.value !== key) {
    subHighlight.value = 0
  }
  openGroupKey.value = key
  if (focus) {
    pickerLevel.value = 2
  }
  nextTick(placeMentionSubmenu).catch(() => {})
}

function hoverMentionRow(index: number, row: CanvasMentionRow<CanvasRefItem>) {
  highlight.value = index
  pickerLevel.value = 1
  clearSubmenuTimer()
  if (row.kind === 'group') {
    if (openGroupKey.value && openGroupKey.value !== row.group.key) {
      submenuSwitchTimer = window.setTimeout(() => openMentionGroupAt(row.group.key), 110)
    } else {
      openMentionGroupAt(row.group.key)
    }
  } else if (openGroupKey.value) {
    submenuSwitchTimer = window.setTimeout(() => {
      openGroupKey.value = ''
    }, 160)
  }
}

function enterMentionSubmenu() {
  clearSubmenuTimer()
  pickerLevel.value = 2
}

function hoverMentionSub(index: number) {
  clearSubmenuTimer()
  pickerLevel.value = 2
  subHighlight.value = index
}

function onSearchInput() {
  highlight.value = 0
  resetCascadeState()
}

watch(
  () => [picker.value?.kind, picker.value?.query, mentionMenu.value.cascade],
  () => {
    resetCascadeState()
  },
)

watch(
  () => [
    picker.value,
    mentionMenu.value.rows.length,
    mentionMenu.value.cascade,
    canAttach.value,
    pickerOptions.value.length,
  ],
  () => {
    if (picker.value?.kind === 'mention') {
      placeMentionPopover()
    }
  },
  { flush: 'post' },
)

function messageLabel(message: CanvasChatMessage) {
  if (message.origin === 'external') {
    return '外部 Agent'
  }
  return message.role === 'assistant' ? '画布 AI 回复' : '你的提问'
}

function conversationTitle(entry: CanvasConversation, showDraft = false): string {
  const firstUser = entry.messages.find((message) => message.role === 'user')?.content
  const title = firstUser || (showDraft ? entry.draft : '')
  return title.replace(/\s+/gu, ' ').trim() || '新对话'
}

function previewUrlFor(item: CanvasRefItem): string | undefined {
  if (item.kind === 'image') {
    const preview = props.imagePreview(item.image.asset)
    return preview?.state === 'ready' ? preview.url : undefined
  }
  const output = activeOperationOutput(
    item.operation,
    allOperationOutputs(props.session, item.operation),
  )
  if (!output) {
    return undefined
  }
  const preview = props.imagePreview(output.asset)
  return preview?.state === 'ready' ? preview.url : undefined
}

function referencePreviewUrl(reference: CanvasAiNodeReference): string | undefined {
  const item = itemsById.value.get(reference.id)
  if (item?.kind === 'image') {
    return previewUrlFor(item)
  }
  if (item?.kind === 'operation' && reference.outputId) {
    const output = allOperationOutputs(props.session, item.operation).find(
      (entry) => entry.id === reference.outputId,
    )
    const preview = output && props.imagePreview(output.asset)
    return preview?.state === 'ready' ? preview.url : undefined
  }
  if (reference.sourceId !== undefined) {
    const source = itemsById.value.get(reference.sourceId)
    if (source?.kind === 'image') {
      return previewUrlFor(source)
    }
  }
  return undefined
}

function extraSentReferences(message: CanvasChatMessage): CanvasChatReference[] {
  if (!message.references?.length) {
    return []
  }
  if (!message.parts?.length) {
    return message.references
  }
  const inlineKeys = new Set(
    message.parts
      .filter((part): part is Extract<CanvasDraftPart, { kind: 'ref' }> => part.kind === 'ref')
      .map((part) => referenceKey(part.reference)),
  )
  return message.references.filter((reference) => !inlineKeys.has(referenceKey(reference)))
}

function openPreviewImage(url: string, label: string) {
  previewImage.value = { url, label }
}

const nearBottom = ref(true)
const messageFlow = ref<HTMLElement>()
let scrollObserver: ResizeObserver | undefined

// 提案和正文可能分两次到达。先记录更新前是否在读最新消息，避免大块提案撑高后误判为手动上滚。
watch(
  () => conversation.value.messages.at(-1)?.proposal,
  async (proposal) => {
    if (!proposal || !nearBottom.value) {
      return
    }
    await nextTick()
    if (conversation.value.messages.at(-1)?.proposal === proposal) {
      scrollToLatest()
    }
  },
)

function trackScroll() {
  const list = messagesRef.value
  if (list) {
    nearBottom.value = list.scrollHeight - list.scrollTop - list.clientHeight <= 56
  }
}

function scrollToLatest(smooth = false) {
  const list = messagesRef.value
  if (list) {
    const animate = smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    list.scrollTo({ top: list.scrollHeight, behavior: animate ? 'smooth' : 'instant' })
  }
}

async function revealMessage(id: string) {
  await nextTick()
  const list = messagesRef.value
  const target = Array.from(
    messageFlow.value?.querySelectorAll<HTMLElement>('article[data-message-id]') ?? [],
  ).find((element) => element.dataset.messageId === id)
  if (!list || !target) {
    throw new Error('当前会话中找不到这条消息，请重新读取画布')
  }
  // 不切对话、不改草稿。仅滚动消息区，保持底部跟随的状态和手动滚动一致。
  target.scrollIntoView({
    block: target.offsetHeight > list.clientHeight ? 'start' : 'center',
    behavior: 'instant',
  })
  trackScroll()
}

const resizeStart = ref<{ x: number; width: number; pointerId: number } | null>(null)
function startResize(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary || !(event.currentTarget instanceof HTMLElement)) {
    return
  }
  event.currentTarget.setPointerCapture(event.pointerId)
  resizeStart.value = { x: event.clientX, width: props.width, pointerId: event.pointerId }
}

function moveResize(event: PointerEvent) {
  const start = resizeStart.value
  if (start?.pointerId === event.pointerId) {
    emit('resize', start.width + start.x - event.clientX, false)
  }
}

function finishResize() {
  if (resizeStart.value) {
    resizeStart.value = null
    emit('resize', props.width, true)
  }
}

function focusInput() {
  const editor = composerRef.value
  if (editor) {
    editor.focus({ preventScroll: true })
  } else {
    panelRef.value?.focus({ preventScroll: true })
  }
}

function resolveChipMeta(part: Exclude<CanvasDraftPart, { kind: 'text' }>): InlineChipMeta {
  if (part.kind === 'skill') {
    const skill = skills.value.find((entry) => entry.id === part.skillId)
    return {
      label: skill?.name ?? part.name,
      icon: 'skill',
    }
  }
  if (part.kind === 'file') {
    return {
      label: part.attachment.label,
      icon: part.attachment.kind === 'image' ? 'image' : 'file',
      previewUrl:
        part.attachment.kind === 'image' ? `np-img://img/${part.attachment.imageName}` : undefined,
      canPinToCanvas: part.attachment.kind === 'image',
    }
  }
  const item = itemsById.value.get(part.reference.id)
  return {
    label: part.reference.title,
    icon: item?.icon ?? 'image',
    missing: !referenceSendable(part.reference),
  }
}

function fallbackDraftParts(thread: CanvasConversation): CanvasDraftPart[] {
  if (Array.isArray(thread.draftParts) && thread.draftParts.length) {
    return thread.draftParts
  }
  const parts: CanvasDraftPart[] = []
  for (const attachment of thread.attachments) {
    parts.push({ kind: 'file', attachment })
    parts.push({ kind: 'text', text: ' ' })
  }
  for (const id of thread.selectedSkillIds) {
    const skill = skills.value.find((entry) => entry.id === id)
    parts.push({ kind: 'skill', skillId: id, name: skill?.name ?? id })
    parts.push({ kind: 'text', text: ' ' })
  }
  for (const reference of thread.explicitRefs) {
    parts.push({ kind: 'ref', reference })
    parts.push({ kind: 'text', text: ' ' })
  }
  if (thread.draft) {
    parts.push({ kind: 'text', text: thread.draft })
  }
  return parts
}

function renderComposerFromConversation(moveCaretEnd = false) {
  const editor = composerRef.value
  if (!editor) {
    return
  }
  const thread = conversation.value
  const parts = fallbackDraftParts(thread)
  renderPartsToEditor(editor, parts, resolveChipMeta)
  lastDomSignature = currentDraftSignature.value
  savedRange = null
  if (moveCaretEnd) {
    placeCaretAtEnd(editor)
  }
}

function syncDraftFromDom() {
  const editor = composerRef.value
  if (!editor) {
    return
  }
  const parts = readPartsFromEditor(editor)
  const thread = conversation.value
  const refs: CanvasChatReference[] = []
  const seenRefs = new Set<string>()
  const skillIds: string[] = []
  const seenSkills = new Set<string>()
  const attachments: CanvasAiAttachment[] = []
  const seenFiles = new Set<string>()
  for (const part of parts) {
    if (part.kind === 'ref') {
      const key = referenceKey(part.reference)
      if (!seenRefs.has(key)) {
        seenRefs.add(key)
        refs.push(part.reference)
      }
    } else if (part.kind === 'skill') {
      if (!seenSkills.has(part.skillId)) {
        seenSkills.add(part.skillId)
        skillIds.push(part.skillId)
      }
    } else if (part.kind === 'file') {
      const key =
        part.attachment.kind === 'image'
          ? `img:${part.attachment.imageName}`
          : `doc:${part.attachment.label}:${part.attachment.text.length}`
      if (!seenFiles.has(key)) {
        seenFiles.add(key)
        attachments.push(part.attachment)
      }
    }
  }
  thread.draftParts = parts
  thread.draft = serializeDraftParts(parts)
  thread.explicitRefs = refs
  thread.selectedSkillIds = skillIds
  thread.attachments = attachments
  lastDomSignature = currentDraftSignature.value
}

function insertFileChip(attachment: CanvasAiAttachment) {
  const part: Exclude<CanvasDraftPart, { kind: 'text' }> = { kind: 'file', attachment }
  const editor = composerRef.value
  if (editor) {
    const chip = createInlineChipElement(part, resolveChipMeta(part))
    editor.focus({ preventScroll: true })
    insertChipIntoEditor(editor, chip, savedRange)
    savedRange = captureEditorRange(editor)
    syncDraftFromDom()
    return
  }
  const thread = conversation.value
  thread.draftParts = [...(thread.draftParts ?? []), part, { kind: 'text', text: ' ' }]
  thread.draft = serializeDraftParts(thread.draftParts)
  lastDomSignature = currentDraftSignature.value
}

function selectConversation(id: string) {
  activeId.value = id
  historyOpen.value = false
  picker.value = null
  nextTick(() => {
    renderComposerFromConversation(true)
    focusInput()
  }).catch(() => {})
}

function startConversation() {
  const entry = createConversation()
  conversations.value.unshift(entry)
  selectConversation(entry.id)
}

function conversationMeta(entry: CanvasConversation) {
  if (entry.pending) {
    return '回复中'
  }
  if (hasCanvasChatDraft(entry)) {
    return '草稿'
  }
  return `${entry.messages.filter((message) => message.role === 'user').length} 轮`
}

function deleteConversation(entry: CanvasConversation) {
  removeCanvasConversation(props.chat, entry.id)
}

function partsForQuestion(message: CanvasChatMessage): CanvasDraftPart[] {
  const parts: CanvasDraftPart[] = message.parts?.length
    ? [...message.parts]
    : [{ kind: 'text', text: message.content }]
  for (const reference of extraSentReferences(message)) {
    parts.push({ kind: 'text', text: ' ' }, { kind: 'ref', reference })
  }
  if (!message.parts?.length) {
    for (const attachment of message.attachments ?? []) {
      parts.push({ kind: 'text', text: ' ' }, { kind: 'file', attachment })
    }
    for (const name of message.skills ?? []) {
      const skill = skills.value.find((entry) => entry.name === name)
      if (skill) {
        parts.push({ kind: 'text', text: ' ' }, { kind: 'skill', name, skillId: skill.id })
      }
    }
  }
  return parts
}

function restoreQuestion(message: CanvasChatMessage) {
  const thread = conversation.value
  if (hasCanvasChatDraft(thread) || thread.importingAttachments) {
    thread.error = '请先保留或清空当前草稿，再放回这条提问。'
    focusInput()
    return
  }
  thread.error = ''
  thread.draftParts = partsForQuestion(message)
  renderComposerFromConversation(true)
  syncDraftFromDom()
  focusInput()
}

function toggleHistory() {
  picker.value = null
  historyOpen.value = !historyOpen.value
}

function saveSelection() {
  const editor = composerRef.value
  if (!editor) {
    return
  }
  const range = captureEditorRange(editor)
  if (range) {
    savedRange = range
  }
}

function updateInlinePicker() {
  const editor = composerRef.value
  if (!editor) {
    picker.value = null
    return
  }
  saveSelection()
  const match = detectInlineTrigger(editor)
  if (match) {
    picker.value = match
    historyOpen.value = false
    highlight.value = 0
  } else if (inlinePicker.value) {
    picker.value = null
  }
}

function onDraftInput(event: Event) {
  syncDraftFromDom()
  if (!(event instanceof InputEvent && event.isComposing)) {
    updateInlinePicker()
  }
}

function removeInlineChip(chip: Element) {
  const separator = chip.nextSibling
  if (separator instanceof Text && separator.data.startsWith(' ')) {
    separator.deleteData(0, 1)
  }
  chip.remove()
}

function onComposerClick(event: MouseEvent) {
  const target = event.target
  if (target instanceof Element) {
    const removeButton = target.closest<HTMLElement>('[data-chip-remove]')
    if (removeButton) {
      event.preventDefault()
      event.stopPropagation()
      hideHoverPreviewNow()
      const chip = removeButton.closest('.ai-inline-chip')
      if (chip) {
        removeInlineChip(chip)
      }
      syncDraftFromDom()
      updateInlinePicker()
      focusInput()
      return
    }
    const chip = target.closest<HTMLElement>('.ai-inline-chip')
    const previewUrl = chip && chipPreviewUrl(chip)
    if (chip && previewUrl) {
      event.preventDefault()
      event.stopPropagation()
      hideHoverPreviewNow()
      openPreviewImage(previewUrl, chip.dataset.chipLabel ?? '')
      return
    }
  }
  updateInlinePicker()
}

function chipPreviewUrl(chip: HTMLElement) {
  if (chip.dataset.chipKind === 'ref') {
    const reference = explicitRefs.value.find(
      (entry) => referenceKey(entry) === chip.dataset.refKey,
    )
    return reference && referencePreviewUrl(reference)
  }
  return chip.dataset.previewUrl
}

function onComposerMouseOver(event: MouseEvent) {
  const target = event.target
  if (!(target instanceof Element)) {
    return
  }
  const chip = target.closest<HTMLElement>('.ai-inline-chip')
  const url = chip && chipPreviewUrl(chip)
  if (!chip || !url) {
    return
  }
  let attachment: CanvasAiAttachment | undefined
  if (chip.dataset.chipKind === 'file' && chip.dataset.canPin === '1' && chip.dataset.fileJson) {
    try {
      attachment = JSON.parse(chip.dataset.fileJson) as CanvasAiAttachment
    } catch {
      attachment = undefined
    }
  }
  showHoverPreview(chip, url, chip.dataset.chipLabel ?? '', attachment, chip)
}

function onComposerMouseOut(event: MouseEvent) {
  const target = event.target
  if (!(target instanceof Element)) {
    return
  }
  const chip = target.closest<HTMLElement>('.ai-inline-chip')
  if (!chip) {
    return
  }
  const related = event.relatedTarget
  if (related instanceof Node && chip.contains(related)) {
    return
  }
  scheduleHideHoverPreview()
}

function onSentChipEnter(
  event: MouseEvent,
  url: string | undefined,
  label: string,
  attachment?: CanvasAiAttachment,
) {
  if (!url || !(event.currentTarget instanceof HTMLElement)) {
    return
  }
  showHoverPreview(event.currentTarget, url, label, attachment)
}

function onComposerPaste(event: ClipboardEvent) {
  const files = Array.from(event.clipboardData?.files ?? [])
  if (files.length) {
    return
  }
  const text = event.clipboardData?.getData('text/plain')
  if (!text || !composerRef.value) {
    return
  }
  event.preventDefault()
  insertPlainTextIntoEditor(composerRef.value, text)
  syncDraftFromDom()
  updateInlinePicker()
}

function onMentionCaret(event: KeyboardEvent) {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
    updateInlinePicker()
  }
}

function needsSpaceBeforeMention(editor: HTMLElement, range: Range | null): boolean {
  if (range && editor.contains(range.startContainer)) {
    if (range.startContainer instanceof Text) {
      const ch = range.startContainer.data.slice(
        Math.max(0, range.startOffset - 1),
        range.startOffset,
      )
      return /[A-Za-z0-9_.%+@-]/u.test(ch)
    }
    if (range.startOffset > 0) {
      const prev = range.startContainer.childNodes[range.startOffset - 1]
      if (prev instanceof Text) {
        return /[A-Za-z0-9_.%+@-]$/u.test(prev.data)
      }
    }
    return false
  }
  const last = editor.lastChild
  return last instanceof Text && /[A-Za-z0-9_.%+@-]$/u.test(last.data)
}

function startInlineMention() {
  if (picker.value?.kind === 'mention') {
    picker.value = null
    focusInput()
    return
  }
  const editor = composerRef.value
  if (!editor) {
    return
  }
  historyOpen.value = false
  editor.focus({ preventScroll: true })
  const activeRange = captureEditorRange(editor) ?? savedRange
  const prefix = needsSpaceBeforeMention(editor, activeRange) ? ' @' : '@'
  insertPlainTextIntoEditor(editor, prefix, activeRange)
  syncDraftFromDom()
  updateInlinePicker()
}

async function openSkillSearch() {
  saveSelection()
  if (picker.value?.kind === 'skill-search') {
    picker.value = null
    focusInput()
    return
  }
  historyOpen.value = false
  picker.value = { kind: 'skill-search', query: '' }
  highlight.value = 0
  await nextTick()
  searchInputRef.value?.focus()
}

function skillDisabled(id: string) {
  const selected = conversation.value.selectedSkillIds
  return selected.length >= MAX_SELECTED_SKILLS && !selected.includes(id)
}

function removeSkillChipsFromDom(id: string) {
  const editor = composerRef.value
  if (!editor) {
    return
  }
  for (const chip of Array.from(editor.querySelectorAll<HTMLElement>('.ai-inline-chip.is-skill'))) {
    if (chip.dataset.skillId === id) {
      chip.remove()
    }
  }
}

async function toggleSkill(id: string) {
  if (skillDisabled(id)) {
    return
  }
  const editor = composerRef.value
  const current = picker.value
  const thread = conversation.value
  if (thread.selectedSkillIds.includes(id)) {
    if (current?.kind === 'skill-slash' && current.node.isConnected) {
      const range = document.createRange()
      range.setStart(current.node, current.start)
      range.setEnd(current.node, current.end)
      range.deleteContents()
    }
    removeSkillChipsFromDom(id)
    picker.value = null
    syncDraftFromDom()
    await nextTick()
    focusInput()
    return
  }
  const skill = skills.value.find((entry) => entry.id === id)
  const part: Exclude<CanvasDraftPart, { kind: 'text' }> = {
    kind: 'skill',
    skillId: id,
    name: skill?.name ?? id,
  }
  picker.value = null
  if (editor) {
    const chip = createInlineChipElement(part, resolveChipMeta(part))
    const target = current && 'node' in current ? current : savedRange
    editor.focus({ preventScroll: true })
    insertChipIntoEditor(editor, chip, target)
    savedRange = captureEditorRange(editor)
    syncDraftFromDom()
  } else {
    thread.selectedSkillIds.push(id)
    thread.draftParts = [...(thread.draftParts ?? []), part, { kind: 'text', text: ' ' }]
    thread.draft = serializeDraftParts(thread.draftParts)
  }
  await nextTick()
  focusInput()
}

function insertReferenceChips(
  editor: HTMLElement,
  references: CanvasChatReference[],
  target: InlineTriggerMatch | Range | null,
) {
  editor.focus({ preventScroll: true })
  for (const reference of references) {
    const part = { kind: 'ref', reference } as const
    const chip = createInlineChipElement(part, resolveChipMeta(part))
    insertChipIntoEditor(editor, chip, target)
    savedRange = captureEditorRange(editor)
    target = savedRange
  }
  syncDraftFromDom()
}

function insertReferenceChip(
  reference: CanvasChatReference,
  trigger: InlineTriggerMatch | Range | null,
) {
  if (pinnedKeys.value.has(referenceKey(reference))) {
    if (trigger && 'node' in trigger && trigger.node.isConnected) {
      const range = document.createRange()
      range.setStart(trigger.node, trigger.start)
      range.setEnd(trigger.node, trigger.end)
      range.deleteContents()
      syncDraftFromDom()
    }
    return true
  }
  if (!canAttach.value) {
    return false
  }
  const editor = composerRef.value
  if (!editor) {
    return false
  }
  insertReferenceChips(editor, [reference], trigger)
  return true
}

function attachNodeReference(references: CanvasAiNodeReference[]) {
  if (!references.length) {
    return 0
  }
  const thread = conversation.value
  if (thread.importingAttachments) {
    throw new Error('请等待当前附件读取完成')
  }
  const editor = composerRef.value
  if (!editor) {
    throw new Error('画布 AI 输入框尚未就绪')
  }
  if (lastDomSignature !== currentDraftSignature.value) {
    renderComposerFromConversation()
  }
  syncDraftFromDom()
  const existing = pinnedKeys.value
  const additions = references.flatMap((reference) => {
    const item = itemsById.value.get(reference.id)
    if (!item || !referenceAvailable(reference)) {
      throw new Error('引用的节点或结果已移除')
    }
    return existing.has(referenceKey(reference)) ? [] : [referenceFor(item, reference)]
  })
  if (existing.size + thread.attachments.length + additions.length > MAX_CANVAS_AI_REFERENCES) {
    throw new Error(`每条消息最多可添加 ${MAX_CANVAS_AI_REFERENCES} 个引用或附件`)
  }
  historyOpen.value = false
  picker.value = null
  const caret = captureEditorRange(editor) ?? savedRange?.cloneRange()
  caret?.collapse(false)
  if (additions.length) {
    insertReferenceChips(editor, additions, caret ?? null)
  } else {
    const firstKey = referenceKey(references[0])
    const chip = Array.from(editor.querySelectorAll<HTMLElement>('[data-ref-key]')).find(
      (entry) => entry.dataset.refKey === firstKey,
    )
    focusInput()
    if (chip) {
      placeCaretAfter(chip)
      saveSelection()
    }
  }
  return additions.length
}

async function useAttachment(file: CanvasAiAttachment, sourceChip?: HTMLElement) {
  const thread = conversation.value
  if (file.kind !== 'image' || thread.importingAttachments || thread.pending) {
    return
  }
  const sameFile = (entry: CanvasAiAttachment) =>
    entry.kind === 'image' && entry.imageName === file.imageName
  const inDraft = thread.attachments.some(sameFile)
  const existing = props.session.images.find(
    (image) => image.asset.kind === 'gallery' && image.asset.name === file.imageName,
  )
  if (!inDraft && !canAttach.value && !thread.explicitRefs.some((ref) => ref.id === existing?.id)) {
    thread.error = '引用已满，请先移除一个附件或节点'
    return
  }
  thread.importingAttachments = true
  thread.error = ''
  try {
    const image = await props.placeAttachment(file)
    const refPayload: CanvasChatReference = { id: image.id, title: image.asset.label ?? file.label }
    const editor = composerRef.value
    if (!editor || thread !== conversation.value) {
      throw new Error('图片已加入画布，请返回原对话后引用')
    }
    const fileJson = JSON.stringify(thread.attachments.find(sameFile))
    const fileChip =
      sourceChip && editor.contains(sourceChip)
        ? sourceChip
        : Array.from(editor.querySelectorAll<HTMLElement>('[data-file-json]')).find(
            (chip) => chip.dataset.fileJson === fileJson,
          )
    if (fileChip) {
      if (pinnedKeys.value.has(referenceKey(refPayload))) {
        removeInlineChip(fileChip)
      } else {
        const part = { kind: 'ref', reference: refPayload } as const
        fileChip.replaceWith(createInlineChipElement(part, resolveChipMeta(part)))
      }
      syncDraftFromDom()
      focusInput()
    } else {
      thread.importingAttachments = false
      attachNodeReference([refPayload])
    }
  } catch (error) {
    thread.error = cleanErr(error)
  } finally {
    thread.importingAttachments = false
  }
}

function reviseProposal(message: CanvasChatMessage) {
  const thread = conversation.value
  const index = thread.messages.indexOf(message)
  const previous =
    message.origin === 'external'
      ? message
      : thread.messages
          .slice(0, index)
          .reverse()
          .find((entry) => entry.role === 'user')
  const prefix = '根据当前画布重新拟定方案：'
  const request = previous ? prefix + previous.content : '请根据当前画布重新拟定上一个方案。'
  const parts = [...fallbackDraftParts(thread)]
  if (!hasCanvasChatDraft(thread) && previous) {
    parts.push({ kind: 'text', text: prefix })
    for (const part of partsForQuestion(previous)) {
      if (part.kind !== 'ref') {
        parts.push(part)
        continue
      }
      const item = itemsById.value.get(part.reference.id)
      if (item) {
        parts.push({ kind: 'ref', reference: referenceFor(item) })
      }
    }
  } else if (!thread.draft.includes(request)) {
    parts.push({ kind: 'text', text: (parts.length ? '\n\n' : '') + request })
  }
  thread.draftParts = parts
  renderComposerFromConversation(true)
  syncDraftFromDom()
  focusInput()
}

async function attachReference(item: CanvasRefItem) {
  const currentPicker = picker.value
  const target = currentPicker && 'node' in currentPicker ? currentPicker : savedRange
  if (!insertReferenceChip(referenceFor(item), target)) {
    return
  }
  picker.value = null
  await nextTick()
  focusInput()
}

function scrollHighlightedMention() {
  nextTick(() => {
    const id = highlightedOptionId.value
    if (id) {
      document.getElementById(id)?.scrollIntoView({ block: 'nearest' })
    }
  }).catch(() => {})
}

function handlePickerKey(event: KeyboardEvent): boolean {
  if (!picker.value || event.isComposing || event.keyCode === 229) {
    return false
  }
  if (!skillPicker.value && pickerLevel.value === 2 && openMentionGroup.value) {
    const items = openMentionGroup.value.items
    const total = items.length
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (total) {
        event.preventDefault()
        subHighlight.value =
          (subHighlight.value + (event.key === 'ArrowDown' ? 1 : total - 1)) % total
        scrollHighlightedMention()
      }
      return true
    }
    const backKey = submenuRef.value?.dataset.side === 'right' ? 'ArrowLeft' : 'ArrowRight'
    if (event.key === backKey || event.key === 'Escape') {
      event.preventDefault()
      pickerLevel.value = 1
      scrollHighlightedMention()
      return true
    }
    if (
      (event.key === 'Enter' || event.key === 'Tab') &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault()
      const chosen = items[Math.min(subHighlight.value, Math.max(0, total - 1))]
      if (chosen) {
        attachReference(chosen).catch(() => {})
      }
      return true
    }
    return false
  }
  const count = optionCount.value
  const index = highlightedIndex()
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (count) {
      event.preventDefault()
      highlight.value = (index + (event.key === 'ArrowDown' ? 1 : count - 1)) % count
      if (!skillPicker.value && mentionMenu.value.cascade) {
        const nextRow = mentionMenu.value.rows[highlight.value]
        if (nextRow?.kind === 'group') {
          openMentionGroupAt(nextRow.group.key)
        } else {
          openGroupKey.value = ''
        }
      }
      scrollHighlightedMention()
    }
    return true
  }
  if (!skillPicker.value && mentionMenu.value.cascade && count) {
    const currentRow = mentionMenu.value.rows[index]
    if (
      currentRow?.kind === 'group' &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault()
      openMentionGroupAt(currentRow.group.key, true)
      scrollHighlightedMention()
      return true
    }
  }
  if (
    (event.key === 'Enter' || event.key === 'Tab') &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey
  ) {
    event.preventDefault()
    if (count && skillPicker.value) {
      toggleSkill(matchingSkills.value[index].id).catch(() => {})
    } else if (count) {
      const currentRow = mentionMenu.value.rows[index]
      if (currentRow?.kind === 'group') {
        openMentionGroupAt(currentRow.group.key, true)
        scrollHighlightedMention()
      } else if (currentRow) {
        attachReference(currentRow.item).catch(() => {})
      }
    }
    return true
  }
  return false
}

function handleComposerKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || handlePickerKey(event)) {
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    if (event.shiftKey && composerRef.value) {
      insertPlainTextIntoEditor(composerRef.value, '\n')
      syncDraftFromDom()
    } else if (!event.shiftKey) {
      send().catch(() => {})
    }
  }
}

function dismiss() {
  if (previewImage.value) {
    previewImage.value = null
  } else if (picker.value) {
    if (pickerLevel.value === 2) {
      pickerLevel.value = 1
      return
    }
    if (openGroupKey.value) {
      openGroupKey.value = ''
      return
    }
    picker.value = null
    focusInput()
  } else if (historyOpen.value) {
    historyOpen.value = false
  } else {
    emit('close')
  }
}

function closePopoversOnOutsidePress(event: PointerEvent) {
  if (!(event.target instanceof Node)) {
    return
  }
  const target = event.target
  if (
    picker.value?.kind === 'mention' &&
    !mentionPopoverRef.value?.contains(target) &&
    !composerRef.value?.contains(target) &&
    !(target instanceof Element && target.closest('[data-mention-trigger]'))
  ) {
    picker.value = null
  }
  if (!panelRef.value?.contains(target) && !mentionPopoverRef.value?.contains(target)) {
    picker.value = null
    historyOpen.value = false
  }
}

function cancelActiveRequest() {
  const taskId = conversation.value.taskId
  if (taskId) {
    void window.canvasApi.tasksCancel(taskId).catch(() => {})
  }
}

async function decodeImageDimensions(imageName: string) {
  const picture = new Image()
  picture.src = `np-img://img/${imageName}`
  await picture.decode()
  return { width: picture.naturalWidth, height: picture.naturalHeight }
}

async function applyProposal(message: CanvasChatMessage, commandId?: string) {
  const proposal = message.proposal
  if (!proposal || proposal.applying) {
    return
  }
  const preview = previewCanvasProposal(props.session, proposal)
  if (preview.status !== 'pending') {
    proposal.error = preview.error || '当前画布已经与方案一致'
    return
  }
  proposal.applying = true
  proposal.error = ''
  const session = props.session
  try {
    await checkCanvasPromptChanges(session, proposal.edit)
    const placedDimensions = new Map<string, { width: number; height: number }>()
    const placedByTempId = new Map<string, string>()
    for (const placed of proposal.edit.placeImages ?? []) {
      placedByTempId.set(placed.tempId, placed.imageName)
      if (!placedDimensions.has(placed.imageName)) {
        placedDimensions.set(placed.imageName, await decodeImageDimensions(placed.imageName))
      }
    }
    const vibeImageNames = new Set<string>()
    const resolveVibeName = (imageId?: number, imageTempId?: string) => {
      if (imageTempId !== undefined) {
        const placedName = placedByTempId.get(imageTempId)
        if (!placedName) {
          throw new Error('Vibe 引用的临时图片不存在，请重新生成方案')
        }
        return placedName
      }
      if (imageId !== undefined) {
        const asset = session.images.find((image) => image.id === imageId)?.asset
        if (asset?.kind !== 'gallery') {
          throw new Error('Vibe 的画布来源已移除，请重新读取画布')
        }
        return asset.name
      }
      return undefined
    }
    for (const node of proposal.edit.createOperations ?? []) {
      for (const ref of node.vibeReferences ?? []) {
        const name = resolveVibeName(ref.imageId, ref.imageTempId)
        if (name) {
          vibeImageNames.add(name)
        }
      }
    }
    for (const wire of proposal.edit.connectWires ?? []) {
      if (wire.role !== 'vibe') {
        continue
      }
      const name = resolveVibeName(wire.imageId, wire.imageTempId)
      if (name) {
        vibeImageNames.add(name)
      }
    }
    for (const imageName of vibeImageNames) {
      await snapshotVibeSource(imageName)
    }
    if (commandId) {
      await window.canvasApi.checkCanvasCommand(commandId)
    }
    if (
      session !== props.session ||
      !panelRef.value?.isConnected ||
      !conversation.value.messages.includes(message)
    ) {
      throw new Error('画布或对话已切换，请返回原方案后采纳')
    }
    emit(
      'applyEdit',
      proposal.edit,
      proposal.guard,
      (targets, error) => {
        if (error) {
          proposal.error = error
        } else {
          message.appliedTargets = targets
          delete message.proposal
        }
      },
      placedDimensions.size ? placedDimensions : undefined,
    )
  } catch (error) {
    proposal.error = cleanErr(error)
  } finally {
    proposal.applying = false
  }
}

interface AgentQuestion {
  message: string
  mode: CanvasAiMode
  references: CanvasChatReference[]
  frontendId: string
}
async function submitQuestion(agent?: AgentQuestion) {
  const thread = conversation.value
  const attachments = thread.attachments.map((file) => ({ ...file }))
  const content =
    (agent?.message ?? thread.draft).trim() ||
    (attachments.length ? '请阅读附件并概述其内容。' : '')
  if (!content || thread.pending || thread.importingAttachments) {
    return
  }
  if (!configuredModel.value) {
    if (agent) {
      throw new Error('请先在主窗口配置 AI 模型')
    }
    emit('focusClassic')
    return
  }
  const attached = agent?.references ?? [...explicitRefs.value]
  if (attached.some((reference) => !referenceSendable(reference))) {
    thread.error = '引用的元素或结果已移除，请移除该引用后再发送'
    return
  }
  picker.value = null
  historyOpen.value = false
  const references = attached.map(({ id, outputId, sourceId }) => ({ id, outputId, sourceId }))
  const sentParts: CanvasDraftPart[] | undefined =
    !agent && thread.draftParts?.length ? JSON.parse(JSON.stringify(thread.draftParts)) : undefined
  const userMessage: CanvasChatMessage = {
    id: crypto.randomUUID(),
    origin: agent ? 'external' : undefined,
    role: 'user',
    content,
    parts: sentParts,
    attachments,
    references: attached.map((reference) => ({ ...reference })),
    skills: selectedSkills.value.map((skill) => skill.name),
  }
  const activeValid = uncompactedConversationMessages(thread, userMessage)
  const messages = canvasRequestMessages(activeValid)
  const historyReferences = canvasAiRecentReferences(messages).map(({ reference }) => reference)
  const request = {
    mode: agent?.mode ?? 'edit',
    skillIds: [...thread.selectedSkillIds],
    referencedIds: references.map(({ id }) => id),
    maskPreviews: canvasMaskPreviews(props.session, references),
    references,
    messages,
    contextSummary: thread.contextSummary?.text,
    lastPromptTokens: thread.lastUsage?.promptTokens,
    canvas: buildCanvasAiSnapshot(props.session, props.title, [
      ...references,
      ...historyReferences,
    ]),
  }
  const reply = askForCanvasConversation(
    thread,
    request,
    userMessage,
    request.mode === 'edit' ? captureCanvasAiEditGuard(props.session) : undefined,
    agent?.frontendId,
    activeValid,
  )
  nearBottom.value = true
  await nextTick()
  if (thread === conversation.value) {
    scrollToLatest()
  }
  return reply
}

function send() {
  return submitQuestion()
}

function commandReferences(references?: CanvasAiNodeReference[]) {
  if (!references) {
    return [...implicitRefs.value]
  }
  return references.map((reference) => {
    const item = itemsById.value.get(reference.id)
    if (!item || !referenceSendable(reference)) {
      throw new Error('指定的节点或引用版本已移除')
    }
    if (reference.sourceId !== undefined) {
      const historical = conversation.value.messages.some((message) =>
        message.references?.some((entry) => referenceKey(entry) === referenceKey(reference)),
      )
      if (
        item.kind !== 'operation' ||
        (item.operation.sourceId !== reference.sourceId && !historical)
      ) {
        throw new Error('指定的底图与引用节点不匹配')
      }
    }
    if (reference.outputId === undefined && reference.sourceId === undefined) {
      return referenceFor(item)
    }
    return referenceFor(item, reference)
  })
}

async function runCanvasCommand(
  request: CanvasCommandRequest,
): Promise<Partial<CanvasCommandResult>> {
  const action = request.action
  if (action.kind === 'compact_ai') {
    const thread = conversation.value
    if (thread.id !== action.threadId || thread.messages.at(-1)?.id !== action.lastMessageId) {
      throw new Error('当前对话或消息已改变，请重新读取画布')
    }
    if (!canManualCompact.value || hasCanvasChatDraft(thread) || thread.importingAttachments) {
      throw new Error('请先处理草稿或等待当前请求结束，至少需要 6 条未压缩消息')
    }
    const previous = thread.contextSummary?.compactedCount ?? 0
    await compactCanvasThread(thread, props.title, request.requestId)
    const count = (thread.contextSummary?.compactedCount ?? 0) - previous
    if (thread.error || count <= 0) {
      throw new Error(thread.error || '较早的对话未压缩')
    }
    return {
      message: `已将 ${count} 条早期消息整理为摘要，原消息仍保留。`,
      messageId: action.lastMessageId,
    }
  }
  if (action.kind === 'apply_proposal') {
    const thread = conversations.value.find((entry) =>
      entry.messages.some((message) => message.id === action.proposalId),
    )
    const message = thread?.messages.find((entry) => entry.id === action.proposalId)
    if (!thread || !message?.proposal || message.proposal.applying) {
      throw new Error('该方案不存在、正在应用或已应用，请重新读取对话')
    }
    selectConversation(thread.id)
    await applyProposal(message, request.requestId)
    if (message.proposal?.error) {
      throw new Error(message.proposal.error)
    }
    if (message.proposal) {
      throw new Error('方案尚未完成应用，请检查当前画布')
    }
    const target = message.appliedTargets?.find((entry) => entry.action !== 'removed')
    return { messageId: message.id, proposalId: message.id, nodeId: target?.id }
  }
  if (action.kind !== 'propose_edit' && action.kind !== 'ask_ai') {
    throw new Error('无法在对话面板中执行此操作')
  }
  const thread = conversation.value
  if (thread.pending) {
    throw new Error('当前会话正在等待回复，请稍后再试')
  }
  const references = commandReferences(action.references)
  if (action.kind === 'propose_edit') {
    assertCanvasProposalTargets(props.session, action.edit)
    const referencedIds = references.flatMap((ref) =>
      ref.sourceId === undefined ? [ref.id] : [ref.id, ref.sourceId],
    )
    const guard = scopeCanvasAiEditGuard(
      captureCanvasAiEditGuard(props.session),
      action.edit,
      referencedIds,
    )
    const session = props.session
    await checkCanvasPromptChanges(session, action.edit)
    await window.canvasApi.checkCanvasCommand(request.requestId)
    if (session !== props.session || thread !== conversation.value || thread.pending) {
      throw new Error('画布或会话已变化，请重新读取后提交方案')
    }
    assertCanvasAiEditCurrent(session, guard)
    const message: CanvasChatMessage = {
      id: crypto.randomUUID(),
      origin: 'external',
      role: 'assistant',
      content: action.message,
      references,
      proposal: { edit: action.edit, guard: markRaw(guard), applying: false, error: '' },
    }
    thread.messages.push(message)
    await nextTick()
    if (thread === conversation.value) {
      scrollToLatest()
    }
    return { messageId: message.id, proposalId: message.id }
  }
  if (hasCanvasChatDraft(thread) || thread.importingAttachments) {
    throw new Error('当前会话有未发送的草稿，请先保留草稿或新建对话')
  }
  const reply = await submitQuestion({
    message: action.message,
    mode: action.mode,
    references,
    frontendId: request.requestId,
  })
  if (!reply) {
    throw new Error(thread.error || '画布 AI 未提交请求')
  }
  return {
    messageId: reply.id,
    proposalId: reply.proposal ? reply.id : undefined,
    message: reply.content,
  }
}

watch(activeId, async () => {
  nearBottom.value = true
  savedRange = null
  picker.value = null
  hideHoverPreviewNow()
  await nextTick()
  scrollToLatest()
})

watch(
  currentDraftSignature,
  (signature) => {
    if (signature !== lastDomSignature) {
      renderComposerFromConversation()
    }
  },
  { flush: 'post' },
)

onMounted(() => {
  window.addEventListener('dragend', resetGalleryDragHint)
  window.addEventListener('resize', placeMentionPopover)
  scrollObserver = new ResizeObserver(() => {
    if (nearBottom.value) {
      scrollToLatest()
    } else {
      trackScroll()
    }
  })
  if (messageFlow.value && messagesRef.value) {
    scrollObserver.observe(messageFlow.value)
    scrollObserver.observe(messagesRef.value)
  }
  offSkills = window.canvasApi.onSkillsChanged(loadSkills)
  document.addEventListener('pointerdown', closePopoversOnOutsidePress)
  renderComposerFromConversation()
  return loadSkills()
})

onBeforeUnmount(() => {
  clearSubmenuTimer()
  clearHoverPreviewTimer()
  window.removeEventListener('dragend', resetGalleryDragHint)
  window.removeEventListener('resize', placeMentionPopover)
  scrollObserver?.disconnect()
  offSkills?.()
  document.removeEventListener('pointerdown', closePopoversOnOutsidePress)
})

defineExpose({ focusInput, runCanvasCommand, attachNodeReference, revealMessage })
</script>

<template>
  <aside
    ref="panelRef"
    class="ai-drawer"
    aria-label="画布 AI 助手"
    tabindex="-1"
    :class="{ 'is-file-drag': showDropHint }"
    @dragenter.stop="dragEnter"
    @dragover.stop="onDrawerDragOver"
    @dragleave.stop="onDrawerDragLeave"
    @drop.stop="onDrawerDrop"
    @paste="pasteFiles"
    @pointerdown.stop
    @wheel.stop
    @keydown.stop
    @keydown.esc.stop.prevent="dismiss"
  >
    <div
      class="ai-resize-handle"
      :class="{ dragging: resizeStart }"
      role="separator"
      tabindex="0"
      aria-label="调整画布 AI 宽度"
      aria-orientation="vertical"
      :aria-valuemin="Math.min(340, maxWidth)"
      :aria-valuemax="maxWidth"
      :aria-valuenow="width"
      @pointerdown.prevent="startResize"
      @pointermove="moveResize"
      @lostpointercapture="finishResize"
      @keydown.left.prevent="emit('resize', width + 16, true)"
      @keydown.right.prevent="emit('resize', width - 16, true)"
    ></div>
    <header class="ai-header">
      <Icon
        class="ai-header-mark"
        name="sparkle"
        :size="16"
      />
      <div class="ai-history-anchor">
        <button
          type="button"
          class="ai-thread-trigger"
          title="切换对话"
          aria-label="切换对话"
          :aria-expanded="historyOpen"
          :aria-controls="historyOpen ? historyId : undefined"
          @click="toggleHistory"
        >
          <span class="truncate">{{ conversationTitle(conversation) }}</span>
          <Icon
            class="ai-thread-chevron"
            name="chevron"
            :size="13"
          />
        </button>
        <div
          v-if="historyOpen"
          :id="historyId"
          class="ai-popover ai-history"
          role="group"
          aria-label="对话记录"
        >
          <div
            v-for="entry in conversations"
            :key="entry.id"
            class="ai-history-entry"
          >
            <button
              type="button"
              class="ai-history-row"
              :aria-current="entry.id === activeId ? 'true' : undefined"
              :title="conversationTitle(entry, true)"
              @click="selectConversation(entry.id)"
            >
              <span class="truncate">{{ conversationTitle(entry, true) }}</span>
              <small>{{ conversationMeta(entry) }}</small>
              <Icon
                v-if="entry.id === activeId"
                name="check"
                :size="12"
              />
            </button>
            <button
              class="icon-btn sm ai-history-delete"
              type="button"
              :aria-label="'删除对话 ' + conversationTitle(entry, true)"
              title="删除对话"
              :disabled="conversationBusy(entry)"
              @click="deleteConversation(entry)"
            >
              <Icon
                name="trash"
                :size="13"
              />
            </button>
          </div>
        </div>
      </div>
      <button
        v-if="uncompactedCount >= 6 || conversation.compacting"
        type="button"
        class="icon-btn sm"
        :title="contextUsageHint"
        aria-label="压缩上下文"
        :disabled="!canManualCompact"
        @click="handleManualCompact"
      >
        <Icon
          name="layers"
          :size="15"
        />
      </button>
      <button
        type="button"
        class="icon-btn sm"
        title="新建对话"
        aria-label="新建对话"
        @click="startConversation"
      >
        <Icon
          name="plus"
          :size="15"
        />
      </button>
      <button
        type="button"
        class="icon-btn sm"
        title="关闭画布 AI (Esc)"
        aria-label="关闭画布 AI"
        @click="emit('close')"
      >
        <Icon
          name="x"
          :size="15"
        />
      </button>
    </header>

    <div class="ai-transcript">
      <div
        ref="messagesRef"
        class="ai-messages scroll"
        role="log"
        aria-label="对话消息"
        aria-live="polite"
        @scroll.passive="trackScroll"
      >
        <div
          ref="messageFlow"
          class="ai-message-flow"
        >
          <div
            v-if="!conversation.messages.length"
            class="ai-empty"
          >
            <Icon
              class="ai-empty-icon"
              name="sparkle"
              :size="22"
            />
            <p>
              {{ canvasItems.length ? '用 @ 指定要看的图片或卡片' : '选择一个例子，改好再发送' }}
            </p>
            <div class="ai-starters">
              <button
                v-for="prompt in starterPrompts"
                :key="prompt.text"
                type="button"
                @click="insertStarter(prompt.text)"
              >
                <Icon
                  :name="prompt.icon"
                  :size="16"
                />
                <span>{{ prompt.text }}</span>
                <Icon
                  name="arrow"
                  :size="13"
                />
              </button>
            </div>
            <button
              v-if="!configuredModel"
              type="button"
              class="btn small"
              @click="emit('focusClassic')"
            >
              前往主窗口配置模型
            </button>
            <span v-else>可拖入图片或文档。点「执行」才会生图。</span>
          </div>

          <template
            v-for="message in conversation.messages"
            :key="message.id"
          >
            <article
              :aria-label="messageLabel(message)"
              :data-message-id="message.id"
              :class="'chat-' + message.role"
            >
              <div
                v-if="message.origin === 'external'"
                class="ai-message-author"
              >
                <Icon
                  name="link"
                  :size="13"
                />
                <span>外部 Agent</span>
              </div>
              <div
                v-if="message.role === 'user' && message.parts?.length"
                class="ai-message-content is-rich"
              >
                <template
                  v-for="(part, partIndex) in message.parts"
                  :key="partIndex"
                >
                  <span v-if="part.kind === 'text'">{{ part.text }}</span>
                  <button
                    v-else-if="part.kind === 'ref'"
                    type="button"
                    class="ai-sent-inline-chip is-ref"
                    :disabled="!referenceAvailable(part.reference)"
                    @mouseenter="
                      onSentChipEnter(
                        $event,
                        referencePreviewUrl(part.reference),
                        part.reference.title,
                      )
                    "
                    @mouseleave="scheduleHideHoverPreview"
                    @click="emit('focusReference', part.reference)"
                  >
                    <Icon
                      :name="itemsById.get(part.reference.id)?.icon ?? 'image'"
                      :size="14"
                    />
                    <span class="truncate"
                      >{{ part.reference.title
                      }}{{ referenceAvailable(part.reference) ? '' : '（已移除）' }}</span
                    >
                  </button>
                  <button
                    v-else-if="part.kind === 'file'"
                    type="button"
                    class="ai-sent-inline-chip is-file"
                    :disabled="part.attachment.kind !== 'image'"
                    @mouseenter="
                      onSentChipEnter(
                        $event,
                        part.attachment.kind === 'image'
                          ? 'np-img://img/' + part.attachment.imageName
                          : undefined,
                        part.attachment.label,
                        part.attachment.kind === 'image' ? part.attachment : undefined,
                      )
                    "
                    @mouseleave="scheduleHideHoverPreview"
                    @click="
                      part.attachment.kind === 'image' &&
                      openPreviewImage(
                        'np-img://img/' + part.attachment.imageName,
                        part.attachment.label,
                      )
                    "
                  >
                    <Icon
                      :name="part.attachment.kind === 'image' ? 'image' : 'file'"
                      :size="14"
                    />
                    <span class="truncate">{{ part.attachment.label }}</span>
                  </button>
                  <span
                    v-else
                    class="ai-sent-inline-chip is-skill"
                  >
                    <Icon
                      name="skill"
                      :size="14"
                    />
                    <span class="truncate">{{ part.name }}</span>
                  </span>
                </template>
              </div>
              <div
                v-else-if="message.role === 'user'"
                class="ai-message-content"
              >
                {{ message.content }}
              </div>
              <div
                v-if="
                  extraSentReferences(message).length ||
                  (!message.parts?.length &&
                    (message.skills?.length || message.attachments?.length))
                "
                class="ai-sent-references"
              >
                <template v-if="!message.parts?.length">
                  <span
                    v-for="(file, fileIndex) in message.attachments"
                    :key="'file-' + fileIndex"
                    class="ai-file-label"
                    :title="file.label"
                  >
                    <img
                      v-if="file.kind === 'image'"
                      :src="'np-img://img/' + file.imageName"
                      alt=""
                      @click="openPreviewImage('np-img://img/' + file.imageName, file.label)"
                    />
                    <Icon
                      v-else
                      name="file"
                      :size="13"
                    />
                    <span class="truncate">{{ file.label }}</span>
                    <button
                      v-if="file.kind === 'image'"
                      type="button"
                      class="ai-file-use"
                      :disabled="conversation.importingAttachments || conversation.pending"
                      :aria-label="'将 ' + file.label + ' 用作画布引用'"
                      @click="useAttachment(file)"
                    >
                      用作画布引用
                    </button>
                  </span>
                </template>
                <button
                  v-for="reference in extraSentReferences(message)"
                  :key="referenceKey(reference)"
                  type="button"
                  :title="
                    referenceAvailable(reference)
                      ? '在画布中定位 ' + reference.title
                      : '引用的元素或结果已移除'
                  "
                  :disabled="!referenceAvailable(reference)"
                  class="ai-sent-reference"
                  @click="emit('focusReference', reference)"
                >
                  <img
                    v-if="referencePreviewUrl(reference)"
                    :src="referencePreviewUrl(reference)"
                    class="ai-sent-inline-thumb"
                    alt=""
                  />
                  <Icon
                    v-else
                    :name="itemsById.get(reference.id)?.icon ?? 'link'"
                    :size="11"
                  />
                  <span class="truncate"
                    >{{ reference.title
                    }}{{ referenceAvailable(reference) ? '' : '（已移除）' }}</span
                  >
                </button>
                <template v-if="!message.parts?.length">
                  <span
                    v-for="name in message.skills"
                    :key="name"
                    :title="name"
                    class="truncate"
                    >/{{ name }}</span
                  >
                </template>
              </div>
              <MarkdownText
                v-if="message.role === 'assistant'"
                class="ai-reply"
                :text="message.content"
                :mentions="canvasMentions"
                :streaming="message.streaming"
                @locate-node="emit('focusNode', $event)"
              />
              <p
                v-if="message.deliveryError"
                class="ai-error"
                role="status"
              >
                {{ message.deliveryError }}
                <button
                  type="button"
                  class="ai-retry"
                  @click="restoreQuestion(message)"
                >
                  放回输入框重试
                </button>
              </p>
              <button
                v-if="message.role === 'user' && !message.deliveryError"
                type="button"
                class="ai-restore icon-btn sm"
                aria-label="放回修改"
                title="放回修改"
                @click="restoreQuestion(message)"
              >
                <Icon
                  name="edit"
                  :size="13"
                />
              </button>
              <div
                v-if="message.proposal"
                class="ai-edit-proposal"
              >
                <CanvasProposalPreview
                  :session="props.session"
                  :proposal="message.proposal"
                  @apply="applyProposal(message)"
                  @revise="reviseProposal(message)"
                />
              </div>
              <details
                v-if="message.appliedTargets?.length"
                class="ai-applied-list"
              >
                <summary>
                  <Icon
                    name="check"
                    :size="14"
                  />
                  <strong>已应用到画布</strong>
                  <span>{{ message.appliedTargets.length }} 个节点</span>
                  <Icon
                    class="ai-applied-chevron"
                    name="chevron"
                    :size="12"
                  />
                </summary>
                <div
                  v-for="target in message.appliedTargets"
                  :key="target.id"
                  class="ai-applied-card"
                >
                  <button
                    type="button"
                    class="ai-applied-target"
                    :title="target.summary"
                    :disabled="target.action === 'removed'"
                    @click="emit('focusNode', target.id)"
                  >
                    <Icon
                      :name="target.icon"
                      :size="17"
                    />
                    <span class="ai-applied-detail">
                      <span class="ai-applied-heading"
                        ><strong class="truncate">{{ target.title }}</strong
                        ><small>{{ actionLabels[target.action] }}</small></span
                      >
                      <span class="truncate">{{ target.summary }}</span>
                    </span>
                  </button>
                  <button
                    v-if="target.nodeKind === 'operation' && target.action !== 'removed'"
                    class="btn small ai-open-target"
                    type="button"
                    :aria-label="'打开 ' + target.title"
                    @click.stop="emit('openNode', target.id, target.openTab ?? 'prompt')"
                  >
                    打开
                  </button>
                </div>
              </details>
            </article>
            <details
              v-if="conversation.contextSummary?.upToMessageId === message.id"
              class="ai-compact-divider"
            >
              <summary>
                <span
                  class="ai-compact-line"
                  aria-hidden="true"
                ></span>
                <span class="ai-compact-pill">
                  已压缩更早的 {{ conversation.contextSummary.compactedCount }} 条对话
                </span>
                <span
                  class="ai-compact-line"
                  aria-hidden="true"
                ></span>
              </summary>
              <div class="ai-compact-body">
                <MarkdownText
                  :text="conversation.contextSummary.text"
                  :mentions="canvasMentions"
                  @locate-node="emit('focusNode', $event)"
                />
              </div>
            </details>
          </template>

          <div
            v-if="showPendingStatus"
            class="ai-pending"
            role="status"
          >
            <i aria-hidden="true"></i>
            <span>{{ conversation.step || '正在思考…' }}</span>
          </div>
        </div>
      </div>
      <button
        v-if="!nearBottom"
        type="button"
        class="ai-jump"
        aria-label="回到底部"
        title="回到底部"
        @click="scrollToLatest(true)"
      >
        <Icon
          name="arrow-up"
          :size="15"
        />
      </button>
    </div>
    <form
      class="ai-composer"
      @submit.prevent="send"
    >
      <svg
        v-if="conversation.pending || conversation.compacting"
        class="ai-composer-border-track"
        aria-hidden="true"
      >
        <g class="ai-composer-beam">
          <rect
            pathLength="1000"
            stroke-dasharray="92 908"
            stroke="#c4c0d2"
          />
          <rect
            pathLength="1000"
            stroke-dasharray="58 942"
            stroke="#d6a7b9"
          />
          <rect
            pathLength="1000"
            stroke-dasharray="18 982"
            stroke="#e5ccd7"
          />
        </g>
      </svg>
      <div
        v-if="picker && skillPicker"
        class="ai-popover ai-references"
      >
        <label class="ai-reference-search">
          <Icon
            name="search"
            :size="14"
          />
          <input
            ref="searchInputRef"
            v-model="picker.query"
            type="search"
            placeholder="搜索技能"
            aria-label="搜索技能"
            :aria-controls="listboxId"
            :aria-activedescendant="highlightedOptionId"
            @input="onSearchInput"
            @keydown="handlePickerKey"
          />
        </label>

        <p
          v-if="!matchingSkills.length"
          class="ai-reference-empty"
        >
          {{ skillLoadError ? '暂时无法读取技能，可继续对话' : '没有匹配的技能' }}
        </p>
        <p
          v-else-if="selectedSkills.length >= MAX_SELECTED_SKILLS"
          class="ai-reference-empty"
        >
          每轮最多选择 {{ MAX_SELECTED_SKILLS }} 个技能
        </p>

        <div
          :id="listboxId"
          class="ai-reference-options scroll"
          role="listbox"
          aria-label="技能"
          aria-multiselectable="true"
        >
          <button
            v-for="(skill, index) in matchingSkills"
            :id="`${listboxId}-${index}`"
            :key="skill.id"
            type="button"
            class="ai-reference-row ai-skill-row"
            role="option"
            tabindex="-1"
            :class="{ 'is-highlighted': highlightedIndex() === index }"
            :aria-selected="conversation.selectedSkillIds.includes(skill.id)"
            :disabled="skillDisabled(skill.id)"
            @pointerenter="highlight = index"
            @click="toggleSkill(skill.id)"
          >
            <Icon
              name="skill"
              :size="16"
            />
            <span class="ai-reference-label">
              <span class="ai-skill-heading"
                ><strong class="truncate">{{ skill.name }}</strong
                ><small>{{ skill.builtin ? '内置' : '自定义' }}</small></span
              >
              <small
                class="truncate"
                :title="skill.description"
                >{{ skill.description || skillScopes[skill.scope] }}</small
              >
            </span>
            <Icon
              v-if="conversation.selectedSkillIds.includes(skill.id)"
              name="check"
              :size="14"
            />
          </button>
        </div>
        <button
          class="ai-manage-skills"
          type="button"
          @click="emit('focusClassic')"
        >
          <Icon
            name="skill"
            :size="14"
          />管理技能
        </button>
      </div>

      <Teleport to="body">
        <div
          v-if="picker?.kind === 'mention'"
          ref="mentionPopoverRef"
          class="ai-mention-popover"
          :class="{ 'is-cascade': mentionMenu.cascade }"
          :data-side="mentionPopoverSide"
          :style="mentionPopoverStyle"
          @mousedown.prevent
          @pointerdown.stop
          @wheel.stop
        >
          <strong class="ai-mention-title">{{
            mentionMenu.cascade ? '输入 @ 引用' : '引用'
          }}</strong>

          <p
            v-if="!canAttach"
            class="ai-reference-empty"
          >
            每条消息最多引用 {{ MAX_CANVAS_AI_REFERENCES }} 个画布元素或附件
          </p>
          <p
            v-else-if="!pickerOptions.length"
            class="ai-reference-empty"
          >
            {{ canvasItems.length ? '没有可添加的匹配元素' : '当前画布还没有图片或节点' }}
          </p>
          <div
            v-else
            :id="listboxId"
            class="ai-reference-options ai-mention-list scroll"
            role="listbox"
            aria-label="当前画布元素"
          >
            <template
              v-for="(row, index) in mentionMenu.rows"
              :key="row.kind === 'group' ? 'group-' + row.group.key : 'item-' + row.item.id"
            >
              <div
                v-if="
                  mentionMenu.cascade &&
                  row.kind === 'group' &&
                  (index === 0 || mentionMenu.rows[index - 1].kind === 'item')
                "
                class="ai-mention-section-caption"
                :class="{ 'has-divider': index > 0 }"
                role="presentation"
              >
                添加引用
              </div>
              <button
                v-if="row.kind === 'group'"
                :id="`${listboxId}-${index}`"
                type="button"
                class="ai-reference-row ai-reference-group"
                :data-mention-group="row.group.key"
                role="option"
                tabindex="-1"
                :class="{ 'is-open': openGroupKey === row.group.key }"
                :aria-selected="pickerLevel === 1 && highlightedIndex() === index"
                aria-haspopup="listbox"
                :aria-expanded="openGroupKey === row.group.key"
                @pointerenter="hoverMentionRow(index, row)"
                @click="openMentionGroupAt(row.group.key, true)"
              >
                <span class="ai-mention-icon ai-mention-group-icon">
                  <Icon
                    :name="row.group.icon"
                    :size="15"
                  />
                </span>
                <span class="ai-mention-name truncate">{{ row.group.label }}</span>
                <small class="ai-reference-count">{{ row.group.items.length }}</small>
                <Icon
                  class="ai-reference-chevron"
                  name="chevron"
                  :size="12"
                />
              </button>
              <button
                v-else
                :id="`${listboxId}-${index}`"
                type="button"
                class="ai-reference-row"
                role="option"
                tabindex="-1"
                :aria-selected="pickerLevel === 1 && highlightedIndex() === index"
                @pointerenter="hoverMentionRow(index, row)"
                @click="attachReference(row.item)"
              >
                <img
                  v-if="previewUrlFor(row.item)"
                  :src="previewUrlFor(row.item)"
                  alt=""
                />
                <span
                  v-else
                  class="ai-mention-icon"
                >
                  <Icon
                    :name="row.item.icon"
                    :size="14"
                  />
                </span>
                <span class="ai-reference-label">
                  <span class="truncate">{{ row.item.title }}</span>
                  <small class="truncate">
                    {{
                      row.quick
                        ? `当前选中 · ${row.item.typeLabel}`
                        : row.item.details || row.item.typeLabel
                    }}
                  </small>
                </span>
              </button>
            </template>
          </div>

          <Transition name="ai-submenu">
            <div
              v-if="openMentionGroup"
              ref="submenuRef"
              :key="openMentionGroup.key"
              class="ai-mention-submenu scroll"
              :style="submenuStyle"
              role="listbox"
              :aria-label="openMentionGroup.label"
              @pointerenter="enterMentionSubmenu"
            >
              <button
                v-for="(item, subIndex) in openMentionGroup.items"
                :id="`${listboxId}-sub-${subIndex}`"
                :key="item.id"
                type="button"
                class="ai-reference-row"
                role="option"
                tabindex="-1"
                :aria-selected="pickerLevel === 2 && subHighlight === subIndex"
                @pointerenter="hoverMentionSub(subIndex)"
                @click="attachReference(item)"
              >
                <img
                  v-if="previewUrlFor(item)"
                  :src="previewUrlFor(item)"
                  alt=""
                />
                <span
                  v-else
                  class="ai-mention-icon"
                >
                  <Icon
                    :name="item.icon"
                    :size="14"
                  />
                </span>
                <span class="ai-reference-label">
                  <span class="truncate">{{ item.title }}</span>
                  <small class="truncate">{{ item.details || item.typeLabel }}</small>
                </span>
              </button>
            </div>
          </Transition>
        </div>
      </Teleport>

      <p
        v-if="showDropHint || conversation.importingAttachments"
        class="ai-file-status"
        role="status"
      >
        {{ showDropHint ? '松开以添加到当前对话' : '正在读取附件…' }}
      </p>
      <p
        v-if="contextSummary"
        class="ai-context-summary"
        role="status"
      >
        {{ contextSummary }}
      </p>
      <p
        v-if="conversation.error"
        class="ai-error"
        role="alert"
      >
        {{ conversation.error }}
      </p>

      <div
        ref="composerRef"
        class="ai-inline-editor"
        :class="{ 'is-empty': isEditorEmpty }"
        contenteditable="true"
        role="textbox"
        aria-multiline="true"
        aria-label="输入消息"
        :data-placeholder="
          conversation.pending ? '等待回复中，可先写下一条消息' : '输入消息，@ 引用画布、/ 使用技能'
        "
        :aria-controls="inlinePicker ? listboxId : undefined"
        :aria-activedescendant="inlinePicker ? highlightedOptionId : undefined"
        @input="onDraftInput"
        @click="onComposerClick"
        @mouseover="onComposerMouseOver"
        @mouseout="onComposerMouseOut"
        @mouseup="saveSelection"
        @blur="saveSelection"
        @paste="onComposerPaste"
        @scroll="placeMentionPopover"
        @keyup="onMentionCaret"
        @compositionend="updateInlinePicker"
        @keydown="handleComposerKey"
      ></div>

      <div class="ai-composer-actions">
        <input
          ref="fileInput"
          type="file"
          :accept="canvasFileAccept"
          multiple
          hidden
          @change="pickFiles"
        />
        <button
          type="button"
          class="icon-btn sm ai-action-icon"
          title="添加图片或文档（PNG、JPEG、WebP、Markdown、TXT）"
          aria-label="添加图片或文档"
          :disabled="!canAttach || conversation.importingAttachments"
          @click="fileInput?.click()"
        >
          <Icon
            name="upload"
            :size="15"
          />
        </button>
        <button
          type="button"
          class="icon-btn sm ai-action-icon"
          data-mention-trigger
          title="引用画布元素 (@)"
          aria-label="引用画布元素"
          :aria-expanded="picker?.kind === 'mention'"
          :aria-controls="picker?.kind === 'mention' ? listboxId : undefined"
          @mousedown.prevent
          @click="startInlineMention"
        >
          <Icon
            name="at"
            :size="15"
          />
        </button>

        <button
          class="ai-composer-toggle"
          type="button"
          :class="{ 'has-skills': selectedSkills.length }"
          :aria-expanded="skillPicker"
          :aria-controls="skillPicker ? listboxId : undefined"
          @click="openSkillSearch"
        >
          <Icon
            name="skill"
            :size="14"
          />使用技能
        </button>

        <span class="ai-model-picker-slot">
          <AiModelPicker
            compact
            :disabled="conversation.pending"
            :on-manage="() => emit('focusClassic')"
          />
        </span>

        <button
          v-if="conversation.pending"
          type="button"
          class="ai-send ai-stop"
          title="停止生成"
          aria-label="停止生成"
          :disabled="!conversation.taskId"
          @click="cancelActiveRequest"
        >
          <Icon
            name="stop"
            :size="14"
          />
        </button>
        <button
          v-else
          type="submit"
          class="ai-send"
          title="发送 (Enter)"
          aria-label="发送"
          :disabled="
            conversation.importingAttachments ||
            (!conversation.draft.trim() && !conversation.attachments.length)
          "
        >
          <Icon
            name="arrow-up"
            :size="15"
          />
        </button>
      </div>
    </form>

    <Teleport to="body">
      <div
        v-if="hoverPreview"
        class="ai-hover-preview"
        :style="{ left: hoverPreview.x + 'px', top: hoverPreview.y + 'px' }"
        @mouseenter="clearHoverPreviewTimer"
        @mouseleave="scheduleHideHoverPreview"
      >
        <img
          :src="hoverPreview.url"
          :alt="hoverPreview.label"
          @click="openHoverPreviewImage"
        />
        <div
          v-if="hoverPreview.attachment"
          class="ai-hover-preview-bar"
        >
          <span class="truncate">{{ hoverPreview.label }}</span>
          <button
            type="button"
            class="ai-hover-preview-pin"
            :disabled="conversation.importingAttachments || conversation.pending"
            @click="pinHoverPreviewAttachment"
          >
            用作画布引用
          </button>
        </div>
      </div>
    </Teleport>

    <div
      v-if="previewImage"
      class="ai-lightbox"
      role="dialog"
      aria-modal="true"
      :aria-label="previewImage.label || '图片预览'"
      @click="previewImage = null"
    >
      <div
        class="ai-lightbox-card"
        @click.stop
      >
        <img
          :src="previewImage.url"
          :alt="previewImage.label"
        />
        <div class="ai-lightbox-bar">
          <span class="truncate">{{ previewImage.label }}</span>
          <button
            type="button"
            class="icon-btn sm"
            aria-label="关闭预览"
            @click="previewImage = null"
          >
            <Icon
              name="x"
              :size="14"
            />
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.ai-drawer {
  position: absolute;
  z-index: 14;
  top: var(--canvas-chrome-clearance);
  right: var(--canvas-edge);
  bottom: var(--canvas-edge);
  display: flex;
  flex-direction: column;
  width: var(--canvas-ai-width);
  transform-origin: right bottom;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--line2) 92%, transparent);
  border-radius: 14px;
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-pop);
}

.ai-resize-handle {
  position: absolute;
  z-index: 5;
  inset: 0 auto 0 0;
  width: 6px;
  cursor: ew-resize;
  touch-action: none;
}

.ai-resize-handle::after {
  content: '';
  position: absolute;
  inset: 10px auto 10px 1px;
  width: 2px;
  border-radius: 2px;
  background: var(--pink-line);
  opacity: 0;
}

.ai-resize-handle:is(:hover, :focus-visible, .dragging)::after {
  opacity: 1;
}

.ai-header {
  position: relative;
  z-index: 2;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  padding: 5px 8px 5px 12px;
  border-bottom: 1px solid var(--line);
}

.ai-header-mark {
  flex: 0 0 auto;
  color: var(--pink-deep);
}

.ai-history-anchor {
  position: relative;
  flex: 1;
  min-width: 0;
}

.ai-thread-trigger,
.ai-history-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  padding: 5px 7px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.ai-thread-trigger {
  font-weight: 620;
}

.ai-thread-trigger:hover,
.ai-history-row:hover,
.ai-history-row[aria-current='true'] {
  background: var(--side);
}

.ai-thread-chevron {
  flex-shrink: 0;
  color: var(--muted);
  transform: rotate(90deg);
}

.ai-popover {
  position: absolute;
  z-index: 4;
  display: grid;
  overflow: hidden;
  border: 1px solid var(--line2);
  border-radius: 10px;
  background: var(--bg);
  box-shadow: var(--shadow-pop);
}

.ai-history {
  top: calc(100% + 5px);
  left: 0;
  width: 100%;
  max-height: min(230px, 45vh);
  padding: 4px;
  overflow-y: auto;
}

.ai-history-entry {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.ai-history-delete,
.ai-restore {
  opacity: 0;
}

.ai-history-entry:is(:hover, :focus-within) .ai-history-delete,
.chat-user:is(:hover, :focus-within) .ai-restore {
  opacity: 1;
}

.ai-history-row .truncate {
  margin-right: auto;
}

.ai-history-row small {
  flex: none;
  font-size: 10.5px;
  color: var(--muted);
}

.ai-history-row {
  flex: 1;
  justify-content: space-between;
}

.ai-transcript {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
}

.ai-jump {
  position: absolute;
  right: 14px;
  bottom: 8px;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--line2);
  border-radius: 50%;
  background: var(--bg);
  color: var(--text2);
  box-shadow: var(--shadow-sm);
  cursor: pointer;
}

.ai-jump svg {
  transform: rotate(180deg);
}

.ai-message-flow {
  display: flow-root;
  min-height: 100%;
}

.ai-messages {
  flex: 1;
  min-width: 0;
  overflow-anchor: none;
  overscroll-behavior: contain;
  min-height: 0;
  padding: 14px 12px;
  overflow-y: auto;
}

.ai-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 100%;
  padding: clamp(16px, 6vh, 64px) 4px 12px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
  text-align: center;
}

.ai-starters {
  display: grid;
  gap: 6px;
  width: min(100%, 360px);
  margin-block: 9px;
}

.ai-starters button {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--side);
  color: var(--text2);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.ai-starters button:is(:hover, :focus-visible) {
  border-color: var(--line2);
  background: var(--bg);
  color: var(--text);
}

.ai-empty-icon {
  color: var(--pink-deep);
}

.ai-empty p {
  margin: 0;
  color: var(--text);
  font-size: 14px;
  font-weight: 620;
}

.ai-messages article {
  min-width: 0;
  margin-bottom: 22px;
  font-size: 13px;
  line-height: 1.65;
}

.ai-messages article.chat-user {
  position: relative;
  width: fit-content;
  max-width: 89%;
  margin-left: auto;
  padding: 8px 11px;
  border: 1px solid color-mix(in srgb, var(--line) 85%, transparent);
  border-radius: 12px;
  background: var(--side);
}

.ai-restore {
  position: absolute;
  right: 2px;
  top: calc(100% - 2px);
  max-height: 22px;
}

.ai-retry {
  display: block;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
  font: inherit;
  cursor: pointer;
}

.ai-message-author {
  display: inline-flex;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--side);
  align-items: center;
  gap: 5px;
  margin-bottom: 5px;
  color: var(--text2);
  font-size: 11px;
  font-weight: 600;
}

.ai-message-author svg {
  flex: none;
  color: var(--pink-deep);
}

.ai-sent-references {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  margin-block: 6px 2px;
  min-width: 0;
  color: var(--text2);
  font-size: 11px;
  line-height: 1.4;
}

.ai-sent-reference,
.ai-sent-references span {
  max-width: 100%;
}

.ai-sent-reference {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  padding: 2px 5px;
  border: 1px solid var(--line2);
  border-radius: 5px;
  background: var(--bg);
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.ai-sent-reference svg {
  flex: none;
}

.ai-sent-reference:hover {
  color: var(--text);
  border-color: var(--pink-line);
}

.ai-sent-reference:disabled {
  color: var(--text2);
  border-style: dashed;
  cursor: default;
}

.ai-edit-proposal,
.ai-applied-list {
  min-width: 0;
  margin-top: 9px;
}

.ai-message-content {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  cursor: text;
}

.ai-message-content.is-rich {
  line-height: 1.75;
}

.ai-sent-inline-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  max-width: 100%;
  margin: 0 2px;
  padding: 0 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--pink-deep);
  font-size: inherit;
  font-weight: 500;
  line-height: inherit;
  vertical-align: baseline;
  user-select: none;
  transition: background-color var(--dur-fast) var(--ease-out);
}

.ai-sent-inline-chip > svg,
.ai-sent-inline-chip > img {
  flex-shrink: 0;
  align-self: center;
}

.ai-sent-inline-chip > .truncate {
  min-width: 0;
  overflow: clip;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-sent-inline-chip.is-ref,
.ai-sent-inline-chip.is-file:not(:disabled) {
  cursor: pointer;
}

.ai-sent-inline-chip.is-ref:hover:not(:disabled),
.ai-sent-inline-chip.is-file:hover:not(:disabled) {
  background: color-mix(in srgb, var(--pink) 11%, transparent);
}

.ai-sent-inline-chip.is-ref:disabled {
  opacity: 0.55;
  cursor: default;
}

.ai-sent-inline-chip.is-skill {
  color: var(--text2);
}

.ai-sent-inline-chip.is-skill:hover {
  background: color-mix(in srgb, var(--line2) 55%, transparent);
}

.ai-sent-inline-thumb {
  flex-shrink: 0;
  width: 15px;
  height: 15px;
  border-radius: 3px;
  object-fit: cover;
}

.ai-lightbox {
  position: absolute;
  z-index: 30;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 16px;
  background: color-mix(in srgb, var(--text) 42%, transparent);
  backdrop-filter: blur(4px);
}

.ai-lightbox-card {
  display: flex;
  flex-direction: column;
  max-width: 100%;
  max-height: 100%;
  overflow: hidden;
  border: 1px solid var(--line2);
  border-radius: 10px;
  background: var(--bg);
  box-shadow: var(--shadow-pop);
}

.ai-lightbox-card img {
  display: block;
  max-width: 100%;
  max-height: calc(100vh - 180px);
  object-fit: contain;
}

.ai-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 6px 10px;
  border-top: 1px solid var(--line);
  font-size: 12px;
  color: var(--text2);
}

.ai-reply {
  line-height: 1.7;
  color: var(--text);
  overflow-wrap: anywhere;
}

.ai-compact-divider {
  margin: 4px 0;
}

.ai-compact-divider summary {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  list-style: none;
  color: var(--muted);
  font-size: 11px;
  user-select: none;
}

.ai-compact-divider summary::-webkit-details-marker {
  display: none;
}

.ai-compact-line {
  flex: 1;
  height: 1px;
  background: var(--line);
}

.ai-compact-pill {
  flex: none;
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--side);
  color: var(--text2);
  transition: border-color var(--dur-fast) var(--ease-out);
}

.ai-compact-divider summary:hover .ai-compact-pill {
  border-color: var(--line2);
}

.ai-compact-body {
  margin-top: 8px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--side);
  color: var(--text2);
  font-size: 12px;
}

.ai-applied-list {
  padding: 7px 10px;
  border: 1px solid color-mix(in srgb, var(--ok) 22%, var(--line));
  border-radius: 9px;
  background: color-mix(in srgb, var(--ok) 5%, var(--bg));
}

.ai-applied-list summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  width: 100%;
  cursor: pointer;
  list-style: none;
  color: var(--text2);
  font-size: 11px;
}

.ai-applied-list summary::-webkit-details-marker {
  display: none;
}

.ai-applied-list summary > svg:first-child {
  color: var(--ok);
}

.ai-applied-list summary strong {
  color: var(--ok);
  font-size: 12px;
}

.ai-applied-chevron {
  margin-left: auto;
  transition: transform var(--dur-fast) var(--ease-out);
}

.ai-applied-list[open] .ai-applied-chevron {
  transform: rotate(90deg);
}

@media (prefers-reduced-motion: reduce) {
  .ai-applied-chevron {
    transition: none;
  }
}

.ai-applied-card {
  margin-top: 5px;
  display: flex;
  align-items: center;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--side);
}

.ai-applied-card:focus-within,
.ai-applied-card:hover {
  border-color: var(--pink-line);
}

.ai-applied-target {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 8px 10px;
  border: 0;
  background: transparent;
  color: var(--text2);
  text-align: left;
}

.ai-applied-detail {
  display: grid;
  gap: 3px;
  min-width: 0;
  font-size: 11px;
}

.ai-applied-heading,
.ai-skill-heading {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text);
  font-size: 12px;
}

.ai-applied-heading small,
.ai-skill-heading small {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--pink-soft);
  color: var(--pink-deep);
  font-size: 10px;
}

.ai-open-target {
  flex: none;
  margin-right: 7px;
}

.ai-pending {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--side);
  color: var(--muted);
  font-size: 12px;
}

.ai-pending i {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--pink);
  animation: ai-pulse 1.6s ease-in-out infinite alternate;
}

.ai-pending span {
  background: linear-gradient(100deg, var(--text2) 30%, var(--muted) 50%, var(--text2) 70%);
  background-size: 220% 100%;
  background-clip: text;
  color: transparent;
  animation: ai-shimmer 2.4s linear infinite;
}

@keyframes ai-pulse {
  from {
    opacity: 0.4;
  }

  to {
    opacity: 1;
  }
}

@keyframes ai-shimmer {
  from {
    background-position: 180% 0;
  }

  to {
    background-position: -40% 0;
  }
}

@keyframes ai-border-beam {
  from {
    stroke-dashoffset: 0;
  }

  to {
    stroke-dashoffset: 1000;
  }
}

.ai-composer {
  position: relative;
  z-index: 1;
  display: grid;
  flex: 0 0 auto;
  margin: 0 8px 8px;
  padding: 7px 8px;
  border: 1px solid var(--line2);
  border-radius: 10px;
  background: var(--side);
  transition: border-color var(--dur-fast) var(--ease-out);
}

.ai-composer-border-track {
  position: absolute;
  inset: -1px;
  width: calc(100% + 2px);
  height: calc(100% + 2px);
  pointer-events: none;
  fill: none;
  stroke-width: 1.5px;
  stroke-linecap: round;
}

.ai-composer-beam {
  animation: ai-border-beam 3.4s linear infinite;
}

.ai-composer-beam rect {
  x: 0.75px;
  y: 0.75px;
  width: calc(100% - 1.5px);
  height: calc(100% - 1.5px);
  rx: 9.25px;
}

@media (prefers-reduced-motion: reduce) {
  .ai-pending i,
  .ai-pending span,
  .ai-composer-beam {
    animation: none;
  }

  .ai-composer-beam rect:first-child {
    stroke-dasharray: none;
  }
}

:global(.ai-hover-preview) {
  position: fixed;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--line2);
  border-radius: 10px;
  background: var(--bg);
  box-shadow: var(--shadow-pop);
  transform: translate(-50%, -100%);
}

:global(.ai-hover-preview::after) {
  content: '';
  position: absolute;
  left: 50%;
  bottom: -5px;
  width: 8px;
  height: 8px;
  border-right: 1px solid var(--line2);
  border-bottom: 1px solid var(--line2);
  background: var(--bg);
  transform: translateX(-50%) rotate(45deg);
}

:global(.ai-hover-preview img) {
  display: block;
  max-width: 224px;
  max-height: 152px;
  border-radius: 6px;
  object-fit: contain;
  cursor: zoom-in;
}

:global(.ai-hover-preview-bar) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  max-width: 224px;
  padding: 2px 4px;
  font-size: 11px;
  color: var(--text2);
}

:global(.ai-hover-preview-pin) {
  flex-shrink: 0;
  padding: 2px 6px;
  border: 0;
  border-radius: 5px;
  background: var(--pink-soft);
  color: var(--pink-deep);
  font-size: 11px;
  cursor: pointer;
}

:global(.ai-hover-preview-pin:hover:not(:disabled)) {
  background: color-mix(in srgb, var(--pink-soft) 72%, var(--pink-line));
}

:global(.ai-hover-preview-pin:disabled) {
  opacity: 0.45;
  cursor: not-allowed;
}

.ai-drawer.is-file-drag .ai-composer {
  outline: 2px dashed var(--pink);
  outline-offset: 2px;
}

.ai-context-summary {
  margin: 1px 4px 5px;
  color: var(--text2);
  font-size: 11px;
  line-height: 1.5;
}

.ai-file-status {
  margin: 3px 4px;
  color: var(--pink-deep);
  font-size: 12px;
}

.ai-file-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 150px;
}

.ai-file-label img {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  object-fit: cover;
}

.ai-inline-editor {
  position: relative;
  min-width: 0;
  min-height: 62px;
  max-height: 180px;
  overflow-y: auto;
  padding: 3px 4px;
  border: 0;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  cursor: text;
  user-select: text;
  outline: none;
}

.ai-inline-editor.is-empty::before {
  content: attr(data-placeholder);
  position: absolute;
  inset: 3px 4px auto;
  color: var(--muted);
  cursor: text;
  pointer-events: none;
}

.ai-inline-editor :deep(.ai-inline-chip) {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  max-width: 240px;
  margin: 0 2px;
  padding: 0 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--pink-deep);
  font-size: inherit;
  font-weight: 500;
  line-height: inherit;
  vertical-align: baseline;
  cursor: default;
  user-select: none;
  transition: background-color var(--dur-fast) var(--ease-out);
}

.ai-inline-editor :deep(.ai-inline-chip:hover) {
  background: color-mix(in srgb, var(--pink) 11%, transparent);
}

.ai-inline-editor :deep(.ai-inline-chip.is-skill) {
  color: var(--text2);
}

.ai-inline-editor :deep(.ai-inline-chip.is-skill:hover) {
  background: color-mix(in srgb, var(--line2) 55%, transparent);
}

.ai-inline-editor :deep(.ai-inline-chip.is-missing) {
  color: var(--bad);
}

.ai-inline-editor :deep(.ai-inline-chip-lead) {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
  align-self: center;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
}

.ai-inline-editor :deep(.ai-inline-chip-icon),
.ai-inline-editor :deep(.ai-inline-chip-remove) {
  position: absolute;
  inset: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: opacity var(--dur-fast) var(--ease-out);
}

.ai-inline-editor :deep(.ai-inline-chip-remove) {
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: color-mix(in srgb, currentcolor 18%, var(--bg));
  color: inherit;
  opacity: 0;
  pointer-events: none;
  cursor: pointer;
}

.ai-inline-editor :deep(.ai-inline-chip:hover .ai-inline-chip-icon) {
  opacity: 0;
}

.ai-inline-editor :deep(.ai-inline-chip:hover .ai-inline-chip-remove) {
  opacity: 1;
  pointer-events: auto;
}

.ai-inline-editor :deep(.ai-inline-chip-remove:hover) {
  background: color-mix(in srgb, currentcolor 28%, var(--bg));
}

.ai-inline-editor :deep(.ai-inline-chip-label) {
  min-width: 0;
  overflow: clip;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-composer-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding-top: 3px;
}

.ai-action-icon {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
}

.ai-composer-toggle {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  min-width: 0;
  height: 26px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text2);
  font-size: 11.5px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.ai-composer-toggle.has-skills {
  background: var(--pink-soft);
  color: var(--pink-deep);
  font-weight: 560;
}

.ai-model-picker-slot {
  display: inline-flex;
  flex: 0 1 auto;
  overflow: hidden;
  min-width: 0;
  margin-left: auto;
}

.ai-composer-toggle:hover:not(:disabled) {
  background: var(--line);
  color: var(--text);
}

.ai-send {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: var(--pink);
  color: #fff;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    opacity var(--dur-fast) var(--ease-out);
}

.ai-send:hover:not(:disabled) {
  background: var(--pink-deep);
}

.ai-send:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.ai-stop {
  background: var(--text);
}

.ai-references {
  inset: auto 0 calc(100% + 6px);
  display: flex;
  flex-direction: column;
  max-height: min(240px, 42vh);
  padding: 5px;
}

.ai-reference-caption,
.ai-reference-empty {
  margin: 0;
  padding: 5px 6px;
  color: var(--muted);
  font-size: 12px;
}

.ai-reference-search {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 29px;
  margin-bottom: 4px;
  padding: 0 7px;
  border-radius: 6px;
  background: var(--side);
  color: var(--muted);
}

.ai-reference-search input {
  flex: 1;
  min-width: 0;
  padding: 4px 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font-size: 12px;
  outline: 0;
}

.ai-reference-options {
  min-height: 0;
  overflow-y: auto;
}

.ai-reference-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 4px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.ai-reference-row[aria-selected='true'] {
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.ai-skill-row.is-highlighted {
  outline: 1px solid var(--pink-line);
  outline-offset: -1px;
  background: var(--side);
}

.ai-skill-row:disabled {
  opacity: 0.55;
}

.ai-skill-row {
  min-height: 44px;
}

.ai-manage-skills {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
  padding: 7px;
  border: 0;
  border-top: 1px solid var(--line);
  background: transparent;
  color: var(--text2);
  font-size: 12px;
}

.ai-manage-skills:hover {
  color: var(--pink-deep);
}

.ai-reference-row img {
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  object-fit: cover;
}

.ai-reference-label {
  display: grid;
  flex: 1;
  min-width: 0;
}

.ai-reference-label small,
.ai-reference-count {
  color: var(--muted);
  font-size: 10.5px;
}

.ai-mention-popover {
  position: fixed;
  z-index: 38;
  box-sizing: border-box;
  width: min(264px, calc(100vw - 16px));
  padding: 5px;
  overflow: visible;
  border: 1px solid var(--line2);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-pop);
  pointer-events: auto;
}

.ai-mention-popover.is-cascade {
  width: min(236px, calc(100vw - 16px));
}

.ai-mention-popover::before {
  content: '';
  position: absolute;
  left: var(--picker-arrow, 20px);
  width: 9px;
  height: 9px;
  margin-left: -4.5px;
  border: 1px solid var(--line2);
  background: var(--bg);
  transform: rotate(45deg);
  pointer-events: none;
}

.ai-mention-popover[data-side='top']::before {
  top: -5.5px;
  border-right-color: transparent;
  border-bottom-color: transparent;
}

.ai-mention-popover[data-side='bottom']::before {
  bottom: -5.5px;
  border-top-color: transparent;
  border-left-color: transparent;
}

.ai-mention-title {
  display: block;
  padding: 6px 8px 4px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.02em;
}

.ai-mention-section-caption {
  padding: 6px 8px 4px;
  color: var(--muted);
  font-size: 11px;
}

.ai-mention-section-caption.has-divider {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.ai-mention-list {
  position: relative;
  z-index: 1;
  display: grid;
  gap: 1px;
  max-height: var(--picker-max, 234px);
  overscroll-behavior: contain;
}

.ai-mention-popover .ai-reference-row {
  gap: 9px;
  min-height: 35px;
  padding: 5px 8px;
  border-radius: 8px;
  font-size: 12.5px;
  line-height: 1.35;
  transition: background-color var(--dur-fast) var(--ease-out);
}

.ai-mention-popover .ai-reference-row[aria-selected='true'] {
  background: var(--hover);
  color: var(--text);
}

.ai-mention-popover .ai-reference-row img {
  border-radius: 6px;
}

.ai-mention-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: var(--side);
  color: var(--muted);
}

.ai-mention-group-icon {
  background: transparent;
  color: var(--text);
}

.ai-mention-name {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
}

.ai-reference-count {
  flex: none;
  font-variant-numeric: tabular-nums;
}

.ai-reference-chevron {
  flex: none;
  color: var(--muted);
  transition:
    transform var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.ai-reference-group.is-open {
  background: color-mix(in srgb, var(--hover) 72%, transparent);
}

.ai-reference-group.is-open .ai-reference-chevron {
  color: var(--text);
  transform: translateX(1px);
}

.ai-mention-submenu {
  position: absolute;
  z-index: 2;
  display: grid;
  gap: 1px;
  width: min(244px, calc(100vw - 16px));
  max-height: min(300px, calc(100vh - 16px));
  padding: 5px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--line2);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-pop);
}

.ai-submenu-enter-active {
  transition:
    opacity var(--dur-fast) var(--ease-out),
    translate var(--dur-fast) var(--ease-out);
}

.ai-submenu-leave-active {
  transition: opacity 110ms ease-in;
}

.ai-submenu-enter-from {
  opacity: 0;
  translate: 6px 0;
}

.ai-mention-submenu[data-side='right'].ai-submenu-enter-from {
  translate: -6px 0;
}

.ai-submenu-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .ai-submenu-enter-active,
  .ai-submenu-leave-active {
    transition: none;
  }
}

.ai-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 58px;
  margin-bottom: 4px;
  overflow-y: auto;
}

.ai-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 140px;
  padding: 2px 6px;
  border: 0;
  border-radius: 5px;
  background: var(--pink-soft);
  color: var(--pink-deep);
  font-size: 11px;
  cursor: pointer;
}

.ai-chip-implicit {
  background: color-mix(in srgb, var(--line) 70%, transparent);
  color: var(--text2);
  cursor: default;
}

button.ai-chip:hover {
  background: color-mix(in srgb, var(--pink-soft) 80%, var(--pink-line));
}

.ai-error {
  max-height: 76px;
  margin: 0 0 6px;
  padding: 6px 8px;
  overflow: auto;
  border-radius: 7px;
  background: var(--bad-soft);
  color: var(--bad);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.truncate {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-file-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

.ai-file-use {
  flex: none;
  padding: 3px 5px;
  color: var(--text);
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 5px;
  font: inherit;
  cursor: pointer;
}

.ai-file-use:focus-visible,
.ai-file-use:hover {
  border-color: var(--pink-deep);
}
</style>
