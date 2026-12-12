<script setup lang="ts">
import { topShortcutOverlay } from '../../../shared/lib/overlay-guard'
import { vSegIndicator } from '../../../shared/lib/seg-indicator'
import { useMaskRaster } from '../use-mask-raster'
import { useSourceImage } from '../use-source-image'
import { estimateGeneration, estimateLabel } from '@shared/generation/pricing'
import { subscriptionState } from '../../generation/subscription'
import { useEditorPersistence } from '../use-editor-persistence'
import { SnippetButton } from '../../prompts/public/components'
import { useInpaintAnalysis } from '../use-analysis'
import RegionComment from './RegionComment.vue'
import RegionContextMenu from './RegionContextMenu.vue'
import { createRegionCommands, setRectangleSelection } from '../commands'

import { executeInpaintQueue } from '../generation'
import { useMaskInteraction } from '../use-mask-interaction'

import { reportError } from '../../../shared/lib/notifications'
import type { Point, Region, RegionBackup } from '../model'
import { backupRegion, useMaskHistory } from '../history'

import { promptState } from '../../prompts/public/draft'
import { settingsState, sessionModelLabel } from '../../settings/state'
import AiModelPicker from '../../settings/AiModelPicker.vue'
import { computed, markRaw, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { NaiGenParams, NaiGenResult, NaiVersion } from '@shared/generation/types'
import type { NaiImage } from '@shared/images/types'
import type { InpaintDraft } from '@shared/prompts/types'
import { cleanErr } from '../../../shared/lib/format'
import { toDrafts } from '../../prompts/public/draft'
import Icon from '../../../shared/ui/Icon.vue'
import RunButton from '../../../shared/ui/RunButton.vue'
import ImageViewport from '../../../shared/ui/ImageViewport.vue'
import ThemeSelect from '../../../shared/ui/ThemeSelect.vue'
import { splitMaskComponent } from '../mask-components'
import { PromptReview } from '../../prompts/public/review'
import { reviewChanges } from '../../prompts/public/review'
import { vAutosize } from '../../../shared/lib/autosize'
import { changeLabel } from '@shared/prompts/inpaint-plan'
import type { PageEditorState } from '@shared/workspace/model'
import type {
  CreationInpaintReceipt,
  FrontendRequest,
  FrontendContext,
} from '@shared/contracts/desktop'

const props = defineProps<{
  image: NaiImage
  params: NaiGenParams
  initialEditor?: PageEditorState
  initialModel?: NaiVersion
  initialRegionId?: string | null
  selectionOnly?: boolean
  saveEditor?: (snapshot: PageEditorState) => Promise<void>
}>()
const emit = defineEmits<{ close: []; generated: [result: NaiGenResult]; busy: [value: boolean] }>()
const source = ref(props.image)
const sourceUrl = ref('')
const result = ref<NaiImage | null>(null)
const viewing = ref<'source' | 'result'>('source')
const loading = ref(true)
const frontendBusy = ref(false)
const stopFrontend = () => window.api.cancelFrontend()
let sourceReady: Promise<void> | undefined
const running = ref(false)
const error = ref('')
const status = ref('')
const history = useMaskHistory(status)
const { latest: lastEdit, canRedo } = history
const promptNote = ref('')
const width = ref(0)
const height = ref(0)
const version = computed<NaiVersion>(
  () => props.initialModel ?? settingsState.settings?.naiVersion ?? 'v4.5',
)
const draft = reactive({
  base: promptState.prompt,
  negative: promptState.negative,
  characters: toDrafts(promptState.characters),
})
const settings = reactive({ ...props.params, count: 1, seed: null as number | null, strength: 1 })
const runParams = computed<NaiGenParams>(() => ({
  ...settings,
  width: width.value,
  height: height.value,
  count: 1,
  seed: null,
  preciseReferences: version.value === 'v5' ? undefined : settings.preciseReferences,
  vibeReferences: version.value === 'v5' ? undefined : settings.vibeReferences,
}))
// 重绘沿用原图的步数与 Guidance、种子每次随机，界面只在可能扣费时提示费用。
const estimate = computed(() =>
  estimateGeneration(
    {
      params: runParams.value,
      version: version.value,
      inpaint: { strength: settings.strength },
    },
    subscriptionState.error ? undefined : subscriptionState.subscription,
  ),
)
const paid = computed(() => !estimate.value || estimate.value.maximum > 0)
const costLabel = computed(() => estimateLabel(estimate.value))
const tool = ref<'brush' | 'erase' | 'rect'>('brush')
const brush = ref(48)
const opacity = ref(45)
const zoom = ref(100)
const opened = ref(true)
const mask = ref<HTMLCanvasElement>()
const previewMask = ref<HTMLCanvasElement>()
const dialog = ref<HTMLElement>()
const viewport = ref<InstanceType<typeof ImageViewport>>()
const editable = computed(
  () =>
    opened.value &&
    !loading.value &&
    !running.value &&
    !analyzing.value &&
    viewing.value === 'source' &&
    !!sourceUrl.value,
)
const canRun = computed(
  () =>
    opened.value &&
    !loading.value &&
    !running.value &&
    !analyzing.value &&
    coverage.value > 0 &&
    !!sourceUrl.value,
)
// UUIDs remain the data identity. Compact labels are unique for this editor's
// lifetime, including deleted regions; the number is only an internal sort key.
const usedLabels = new Set<string>()
function newLabel(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  let length = 2
  let label: string
  while (usedLabels.size >= alphabet.length ** length) {
    length++
  }
  do {
    label = Array.from(
      crypto.getRandomValues(new Uint8Array(length)),
      (numericValue) => alphabet[numericValue % alphabet.length],
    ).join('')
  } while (usedLabels.has(label))
  usedLabels.add(label)
  return label
}
let regionNumber = 0
const makeRegion = (): Region => ({
  id: crypto.randomUUID(),
  label: newLabel(),
  number: 0,
  annotated: false,
  anchor: null,
  baseMask: null,
  instruction: '',
  target: null,
  strokes: [],
  hasPixels: false,
  plan: null,
  checked: [],
  accepted: null,
})
const regionLabel = (region: Region) => (region.annotated ? `区域 ${region.label}` : '未批注选区')
const regions = ref<Region[]>([makeRegion()])
const selectedId = ref(regions.value[0].id)
watch(selectedId, history.reset, { flush: 'sync' })
const selected = computed(
  () => regions.value.find((region) => region.id === selectedId.value) ?? regions.value[0],
)
const strokes = computed({
  get: () => selected.value.strokes,
  set: (value) => {
    selected.value.strokes = value
  },
})
const {
  coverage,
  historyCount,
  layer,
  maskFromPixels,
  renderMask,
  measureMask,
  exportMask,
  invalidateLayer,
  clearLayers,
} = useMaskRaster({
  mask,
  previewMask,
  width,
  height,
  regions,
  selected,
  selectedId,
  strokes,
  active: () => active.value,
})
const editDraft = computed(() => selected.value.accepted ?? draft)
const panel = ref<'regions' | 'suggestions' | 'prompt'>('prompt')
const {
  analyzing,
  analysisInfo,
  analyzable,
  resetAnalysis,
  analyzeRegions,
  adopt,
  adoptAll,
  cancelAnalysis,
} = useInpaintAnalysis({
  annotations: () => annotations.value,
  regions,
  draft,
  error,
  status,
  canAnalyze: () => editable.value,
  canAdopt: () => !running.value,
  isAlive: () => alive,
  isOpened: () => opened.value,
  beforeAnalyze: () => {
    history.reset()
    commentAt.value = null
    contextAt.value = null
  },
  beforeAdopt: () => {
    history.reset()
  },
  showSuggestions: () => {
    panel.value = 'suggestions'
  },
  request: (snapshot, annotated) => ({
    imageName: source.value.name,
    width: width.value,
    height: height.value,
    version: version.value,
    draft: snapshot,
    regions: annotated.map((region) => ({
      id: region.id,
      label: region.label,
      instruction: region.instruction,
      target: region.target,
      mask: exportMask(region),
    })),
  }),
})
const commentAt = ref<{ x: number; y: number } | null>(null)
const contextAt = ref<{ x: number; y: number } | null>(null)
let contextPoint: Point | null = null
// Reviewing an annotation must not turn it back into the working paint layer.
// Only the explicit mask-edit action allows new strokes in an annotated region.
const editingMaskId = ref<string | null>(null)
const commentId = ref<string | null>(null)
const commentRegion = computed(() => regions.value.find((region) => region.id === commentId.value))
const characterOptions = computed(() => [
  { value: null as number | null, label: '由 AI 判断 / 背景' },
  ...draft.characters.map((_, i) => ({ value: i, label: `角色 ${i + 1}` })),
])
const annotations = computed(() =>
  regions.value
    .filter((region) => region.annotated)
    .sort((region, region2) => region.number - region2.number),
)
const stopQueue = ref(false)
/** 本次执行的区域数：多于一个时生成按钮才提供“停止后续区域” */
const runningQueueSize = ref(0)
const batchReady = computed(() =>
  annotations.value.filter((region) => region.accepted && region.hasPixels),
)
let resultDraft: InpaintDraft | null = null
const cloneDraft = (draft2: InpaintDraft): InpaintDraft => JSON.parse(JSON.stringify(draft2))
function invalidateRegion(region: Region) {
  history.reset()
  region.plan = null
  region.checked = []
  region.accepted = null
  invalidateLayer(region.id)
}
function invalidateAll() {
  regions.value.forEach(invalidateRegion)
  resetAnalysis()
}
watch(() => JSON.stringify(draft) + version.value, invalidateAll)
function chooseRegion(region: Region) {
  if (running.value || analyzing.value || active.value) {
    return
  }
  selectedId.value = region.id
  contextAt.value = null
  commentAt.value = null
  editingMaskId.value = null
  commentId.value = null
  viewing.value = 'source'
  nextTick(() => {
    renderMask()
    measureMask()
  }).catch(reportError)
}
function startFreshRegion(): boolean {
  // Unannotated painting is a working mask, not a numbered annotation. Reuse it
  // so users can paint several places first and attach their comments later.
  let region =
    regions.value.find((region2) => !region2.annotated && !region2.number) ??
    regions.value.find((region2) => !region2.annotated)
  if (!region) {
    region = makeRegion()
    regions.value.push(region)
  }
  selectedId.value = region.id
  editingMaskId.value = null
  renderMask()
  measureMask()
  return true
}
function editMask(region: Region) {
  if (!editable.value || active.value) {
    return
  }
  chooseRegion(region)
  editingMaskId.value = region.id
}
function restoreRegion(region: Region, saved: RegionBackup) {
  Object.assign(region, saved, { strokes: [...saved.strokes], checked: [...saved.checked] })
  invalidateLayer(region.id)
  chooseRegion(region)
}
function removeRegion() {
  if (!editable.value || active.value) {
    return
  }
  const removed = selected.value
  const index = regions.value.indexOf(removed)
  const replacement = regions.value.length === 1 ? makeRegion() : null
  history.apply({
    label: `已删除${removed.annotated ? `区域 ${removed.label}` : '选区'}`,
    redo() {
      invalidateLayer(removed.id)
      regions.value.splice(index, 1)
      if (replacement) {
        regions.value.push(replacement)
      }
      chooseRegion(regions.value[0])
    },
    undo() {
      if (replacement) {
        invalidateLayer(replacement.id)
        regions.value.splice(0, 1)
      }
      regions.value.splice(index, 0, removed)
      chooseRegion(removed)
    },
  })
}
function regionMarker(region: Region) {
  const position = region.anchor
  return position
    ? { left: `${(position.x / width.value) * 100}%`, top: `${(position.y / height.value) * 100}%` }
    : null
}
function floatingPosition(event2?: MouseEvent, cardHeight = 300) {
  const rect = dialog.value!.getBoundingClientRect()
  const scale = rect.width / dialog.value!.offsetWidth
  return {
    x: Math.max(
      12,
      Math.min(dialog.value!.clientWidth - 300, event2 ? (event2.clientX - rect.left) / scale : 50),
    ),
    y: Math.max(
      12,
      Math.min(
        dialog.value!.clientHeight - cardHeight - 12,
        event2 ? (event2.clientY - rect.top) / scale : 140,
      ),
    ),
  }
}
function openContext(event2: MouseEvent, region?: Region) {
  if (!editable.value || active.value) {
    return
  }
  let hit = region
  if (!hit) {
    const bounds = mask.value!.getBoundingClientRect()
    if (
      event2.clientX < bounds.left ||
      event2.clientX >= bounds.right ||
      event2.clientY < bounds.top ||
      event2.clientY >= bounds.bottom
    ) {
      return
    }
    const position = point(event2)
    hit = [
      selected.value,
      ...regions.value.filter((region2) => region2.id !== selectedId.value).reverse(),
    ].find(
      (region2) =>
        layer(region2)
          .getContext('2d')!
          .getImageData(Math.floor(position.x), Math.floor(position.y), 1, 1).data[3] > 0,
    )
  }
  if (!hit) {
    contextAt.value = null
    return
  }
  chooseRegion(hit)
  contextPoint = region?.anchor ?? point(event2)
  contextAt.value = floatingPosition(event2, 150)
  nextTick(() =>
    dialog.value?.querySelector<HTMLButtonElement>('.ip-context-menu button')?.focus(),
  ).catch(reportError)
}
function openComment() {
  if (!editable.value || !selected.value.hasPixels) {
    return
  }
  history.reset()
  let region = selected.value
  if (!region.annotated) {
    if (annotations.value.length >= 8) {
      error.value = '最多保留 8 条批注，请先删除不用的批注。'
      contextAt.value = null
      return
    }
    if (!contextPoint) {
      return
    }
    const data = layer(region).getContext('2d')!.getImageData(0, 0, width.value, height.value)
    const split = splitMaskComponent(
      data.data,
      width.value,
      height.value,
      contextPoint.x,
      contextPoint.y,
    )
    if (!split) {
      return
    }
    if (split.hasRemainder) {
      const extracted = makeRegion()
      extracted.baseMask = maskFromPixels(split.component)
      extracted.hasPixels = true
      extracted.number = region.number
      region.baseMask = maskFromPixels(split.remainder)
      region.strokes = []
      region.number = 0
      invalidateRegion(region)
      regions.value.push(extracted)
      selectedId.value = extracted.id
      region = selected.value
    }
    if (!region.number) {
      region.number = ++regionNumber
    }
    region.anchor = { ...contextPoint }
    region.annotated = true
    renderMask()
    measureMask()
  }
  commentId.value = region.id
  editingMaskId.value = null
  const at = contextAt.value
  contextAt.value = null
  commentAt.value = at
    ? { x: at.x, y: Math.min(at.y, dialog.value!.clientHeight - 320) }
    : floatingPosition()
  nextTick(() =>
    dialog.value?.querySelector<HTMLTextAreaElement>('.ip-comment textarea')?.focus(),
  ).catch(reportError)
}
function finishComment() {
  commentAt.value = null
  commentId.value = null
  editingMaskId.value = null
  dialog.value?.focus({ preventScroll: true })
}
function dismissFloating(pointerEvent: PointerEvent) {
  const target = pointerEvent.target as HTMLElement
  // 点在遮罩本身（编辑面板外）：按关闭处理，有未保存内容时 close() 会先请求确认
  if (target === pointerEvent.currentTarget) {
    close().catch(reportError)
    return
  }
  if (target.closest('.ip-comment, .ip-context-menu')) {
    return
  }
  contextAt.value = null
  if (commentAt.value) {
    finishComment()
  }
}
function deleteAnnotation(region: Region) {
  if (running.value || analyzing.value) {
    return
  }
  if (region.id !== selectedId.value) {
    chooseRegion(region)
  }
  const saved = backupRegion(region)
  history.apply({
    label: `已删除区域 ${region.label} 的批注`,
    undo: () => restoreRegion(region, saved),
    redo() {
      region.annotated = false
      region.instruction = ''
      region.target = null
      invalidateRegion(region)
      commentAt.value = null
      contextAt.value = null
      commentId.value = null
      editingMaskId.value = null
    },
  })
}

const confirmingClose = ref(false)
watch(
  confirmingClose,
  (confirming) => {
    if (confirming) {
      dialog.value?.querySelector<HTMLButtonElement>('.ip-close-confirm button')?.focus()
    }
  },
  { flush: 'post' },
)
const { active, point, down, move, up, undo, redo, cancelDraw, clearMask, userClearMask, canUndo } =
  useMaskInteraction({
    mask,
    width,
    height,
    editable,
    selected,
    selectedId,
    editingMaskId,
    tool,
    brush,
    history,
    confirmingClose,
    startFreshRegion,
    invalidateRegion,
    renderMask,
    measureMask,

    restoreRegion,
  })

const previousFocus = document.activeElement as HTMLElement | null
let unsubscribe: (() => void) | undefined
let alive = true
const { persistEditor, cancelPendingSave } = useEditorPersistence({
  settings,
  draft,
  width,
  height,
  regions,
  loading,
  sourceUrl,
  active,
  frontendBusy,
  error,
  usedLabels,
  selectedId,
  promptNote,
  panel,
  exportMask,
  makeRegion,
  renderMask,
  measureMask,
  props,
  nextRegionNumber: () => ++regionNumber,
})
/** 图片预览中的完整重绘模式不会自动保存，关闭即丢失；有内容时需要再确认一次 */
const hasUnsavedWork = computed(
  () =>
    !props.saveEditor &&
    regions.value.some(
      (region) => region.hasPixels || region.instruction.trim() || region.accepted,
    ),
)
const { loadSource, sourceHadPreciseReferences } = useSourceImage({
  source,
  sourceUrl,
  loading,
  error,
  width,
  height,
  draft,
  settings,
  promptNote,
  initialEditor: () => props.initialEditor,
  isAlive: () => alive,
  resetEditor: async (readPrompt, isCurrent) => {
    const saved = readPrompt ? props.initialEditor : undefined
    result.value = null
    viewing.value = 'source'
    zoom.value = 100
    if (saved) {
      Object.assign(draft, cloneDraft(saved.draft))
      Object.assign(settings, saved.params, { strength: saved.strength })
    } else if (!readPrompt && resultDraft) {
      draft.base = resultDraft.base
      draft.negative = resultDraft.negative
      draft.characters = toDrafts(resultDraft.characters)
    }
    resultDraft = null
    clearLayers()
    regionNumber = 0
    regions.value = [makeRegion()]
    selectedId.value = regions.value[0].id
    history.reset()
    confirmingClose.value = false
    resetAnalysis()
    contextAt.value = null
    commentAt.value = null
    editingMaskId.value = null
    commentId.value = null
    await nextTick()
    if (!isCurrent()) {
      return
    }
    viewport.value?.reset()
    clearMask()
    if (!saved) {
      return
    }
    const restored: Region[] = []
    for (const item of saved.regions) {
      const image = new Image()
      image.src = `data:image/png;base64,${item.mask}`
      await image.decode()
      if (!isCurrent()) {
        return
      }
      const canvas = document.createElement('canvas')
      canvas.width = width.value
      canvas.height = height.value
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
      for (let index = 0; index < pixels.data.length; index += 4) {
        const alpha = pixels.data[index]
        pixels.data.set([255, 107, 154, alpha], index)
      }
      context.putImageData(pixels, 0, 0)
      usedLabels.add(item.label)
      restored.push({
        ...item,
        number: item.annotated ? ++regionNumber : 0,
        baseMask: markRaw(canvas),
        strokes: [],
        hasPixels: true,
        plan: null,
        checked: [],
      })
    }
    if (restored.length) {
      regions.value = restored
      selectedId.value =
        restored.find((region) => region.id === props.initialRegionId)?.id ?? restored[0].id
    }
    promptNote.value = ''
    renderMask()
    measureMask()
    panel.value = 'regions'
  },
})

const skipPreciseReferences = computed(
  () =>
    !props.selectionOnly &&
    version.value === 'v5' &&
    (sourceHadPreciseReferences.value || !!settings.preciseReferences?.length),
)

async function generate(batch = false, actionId?: string) {
  if (
    batch
      ? running.value || analyzing.value || loading.value || !batchReady.value.length
      : !canRun.value
  ) {
    return
  }
  if (!settingsState.settings?.naiToken?.trim()) {
    error.value = '请先在设置中填写 NovelAI Token'
    return
  }
  error.value = ''
  history.reset()
  status.value = '检查重绘参数…'
  running.value = true
  contextAt.value = null
  commentAt.value = null
  emit('busy', true)
  stopQueue.value = false
  let latest: NaiGenResult | undefined
  try {
    const queue = (batch ? batchReady.value : [selected.value]).map((region) => ({
      label: regionLabel(region),
      mask: exportMask(region),
      draft: cloneDraft(region.accepted ?? draft),
    }))
    runningQueueSize.value = queue.length
    await executeInpaintQueue({
      sourceImage: source.value.name,
      queue,
      params: runParams.value,
      version: version.value,
      strength: settings.strength,
      actionId,
      shouldStop: () => stopQueue.value,
      report: (message) => {
        status.value = message
      },
      failed: (message) => {
        error.value = message
      },
      generated: (response, generatedDraft) => {
        latest = response
        emit('generated', response)
        if (response.images.length) {
          result.value = response.images[response.images.length - 1]
          resultDraft = generatedDraft
          viewing.value = 'result'
        }
      },
    })
  } catch (error2) {
    error.value = cleanErr(error2)
    status.value = ''
  } finally {
    running.value = false
    runningQueueSize.value = 0
    emit('busy', false)
  }
  return latest
}
async function close() {
  if (running.value) {
    return
  }
  if (hasUnsavedWork.value && !confirmingClose.value) {
    confirmingClose.value = true
    return
  }
  cancelPendingSave()
  try {
    await persistEditor()
  } catch (error2) {
    error.value = `尚未保存，请重试：${cleanErr(error2)}`
    return
  }
  if (analyzing.value) {
    void window.api.cancelInpaintPlan().catch(reportError)
  }
  opened.value = false
}
function key(event2: KeyboardEvent) {
  if (!opened.value || frontendBusy.value || event2.defaultPrevented || event2.isComposing) {
    return
  }
  const overlay = topShortcutOverlay()
  const confirm = dialog.value?.querySelector<HTMLElement>('.ip-close-confirm')
  if (!dialog.value || (overlay !== dialog.value && overlay !== confirm)) {
    return
  }
  // 连按 Esc 关浮层时不能顺手把整个编辑器关掉：确认条出现后 Esc 只取消确认，需点「仍然关闭」
  if (event2.key === 'Escape') {
    event2.preventDefault()
    event2.stopImmediatePropagation()
    if (event2.repeat) {
      return
    }
    if (confirmingClose.value) {
      confirmingClose.value = false
      dialog.value.focus()
    } else if (contextAt.value) {
      contextAt.value = null
      dialog.value?.focus()
    } else if (commentAt.value) {
      finishComment()
    } else {
      close().catch(reportError)
    }
    return
  }
  if (event2.key === 'Tab' && dialog.value) {
    const scope = confirm ?? dialog.value
    const controls = [
      ...scope.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), summary',
      ),
    ].filter((el) => el.getClientRects().length && !el.closest('fieldset:disabled'))
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (!first) {
      event2.preventDefault()
      return
    }
    if (
      event2.shiftKey &&
      (document.activeElement === first ||
        document.activeElement === dialog.value ||
        !scope.contains(document.activeElement))
    ) {
      event2.preventDefault()
      last.focus()
    } else if (
      !event2.shiftKey &&
      (document.activeElement === last || !scope.contains(document.activeElement))
    ) {
      event2.preventDefault()
      first.focus()
    }
  }
  const target = event2.target
  if (
    confirmingClose.value ||
    contextAt.value ||
    commentAt.value ||
    !(event2.ctrlKey || event2.metaKey) ||
    event2.altKey ||
    (target instanceof HTMLElement &&
      (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]')))
  ) {
    return
  }
  const keyName = event2.key.toLowerCase()
  const isUndo = keyName === 'z' && !event2.shiftKey
  const isRedo = (keyName === 'z' && event2.shiftKey) || (keyName === 'y' && !event2.shiftKey)
  if (isUndo || isRedo) {
    event2.preventDefault()
    event2.stopImmediatePropagation()
    if (isRedo) {
      redo()
    } else {
      undo()
    }
  }
}
function selectSource(image: NaiImage, readPrompt = true) {
  history.reset()
  cancelPendingSave()
  sourceReady = loadSource(image, readPrompt)
}
watch(
  () => props.image.name,
  () => selectSource(props.image),
)
onMounted(() => {
  unsubscribe = window.api.onNaiStep('inpaint', (text) => {
    if (running.value) {
      status.value = text
    }
  })
  window.addEventListener('keydown', key)
  dialog.value?.focus({ preventScroll: true })
  selectSource(props.image)
})
const frontendRegion = createRegionCommands({
  frontendBusy,
  loading,
  error,
  sourceUrl,
  regions,
  draft,
  width,
  height,
  tool,
  panel,
  brush,
  opened,
  makeRegion,
  chooseRegion,
  renderMask,
  measureMask,
  removeRegion,
  invalidateRegion,
  persistEditor,
  sourceReady: () => sourceReady,
  selectionOnly: () => props.selectionOnly,
  canSave: () => !!props.saveEditor,
  nextRegionNumber: () => ++regionNumber,
  cancelPendingSave,
})
async function frontendInpaint(
  request: FrontendRequest,
  context: FrontendContext,
): Promise<CreationInpaintReceipt> {
  frontendBusy.value = true
  try {
    await sourceReady
    if (loading.value || error.value || !sourceUrl.value || props.selectionOnly) {
      throw new Error(error.value || '局部重绘编辑器尚未就绪')
    }
    await context.step('已打开原图和局部重绘编辑器')
    setRectangleSelection(
      selected.value,
      request.rectangles ?? [],
      brush.value,
      width.value,
      height.value,
    )
    tool.value = 'rect'
    if (request.prompt !== undefined) {
      draft.base = request.prompt
    }
    panel.value = 'prompt'
    invalidateRegion(selected.value)
    await nextTick()
    renderMask()
    measureMask()
    await context.step('已在原图上框选重绘区域')
    if (skipPreciseReferences.value) {
      await context.step('本次 V5 局部重绘会跳过精确参考')
    }
    const sourceImageName = source.value.name
    const response = await generate(false, context.actionId)
    const image = response?.images.at(-1)
    if (!response || !image) {
      throw new Error(error.value || response?.stopped || '未生成局部重绘结果')
    }
    return {
      sourceImageName,
      image,
      billing: {
        status: response.anlasDelta === undefined ? 'unknown' : 'known',
        anlasDelta: response.anlasDelta ?? null,
        usageDelta: response.usageDelta ?? null,
      },
      stopped: response.stopped ?? null,
    }
  } finally {
    frontendBusy.value = false
    opened.value = false
  }
}
defineExpose({ frontendRegion, frontendInpaint })
onBeforeUnmount(() => {
  cancelPendingSave()
  alive = false
  cancelDraw()
  clearLayers()
  if (analyzing.value) {
    void window.api.cancelInpaintPlan().catch(reportError)
  }
  unsubscribe?.()
  window.removeEventListener('keydown', key)
  if (previousFocus?.isConnected) {
    previousFocus.focus()
  }
})
function updateRegionComment(patch: Pick<Region, 'instruction'> | Pick<Region, 'target'>) {
  if (!commentRegion.value) {
    return
  }
  Object.assign(commentRegion.value, patch)
  invalidateRegion(commentRegion.value)
}
</script>

<template>
  <Teleport to="body">
    <Transition
      name="modal"
      appear
      @after-leave="emit('close')"
    >
      <div
        v-if="opened"
        class="ip-mask"
        @pointerdown.capture="dismissFloating"
      >
        <div
          v-if="frontendBusy"
          style="position: absolute; top: 8px; right: 24px; z-index: 2"
        >
          <button
            class="btn small"
            @click="stopFrontend"
          >
            停止 Agent 前台操作
          </button>
        </div>
        <div
          ref="dialog"
          class="ip-dialog modal-panel"
          :inert="frontendBusy"
          tabindex="-1"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ip-title"
          @keydown="key"
        >
          <div class="ip-head">
            <span class="group-badge pink"
              ><Icon
                name="tool-inpaint"
                :size="16"
            /></span>
            <h3 id="ip-title">{{ selectionOnly ? '页面选区与提示词' : '局部重绘' }}</h3>
            <span
              v-if="width"
              class="pill"
              >{{ width }}×{{ height }}</span
            >
            <button
              class="icon-btn sm ml-auto"
              title="关闭（Esc）"
              :disabled="running"
              @click="close"
            >
              <Icon
                name="x"
                :size="16"
              />
            </button>
          </div>
          <div class="ip-body">
            <div class="ip-work">
              <div class="ip-tools">
                <div
                  v-seg-indicator
                  class="seg"
                >
                  <button
                    :class="{ on: tool === 'brush' }"
                    :disabled="!editable"
                    @click="tool = 'brush'"
                  >
                    <Icon
                      name="brush"
                      :size="14"
                    />画笔
                  </button>
                  <button
                    :class="{ on: tool === 'erase' }"
                    :disabled="!editable"
                    @click="tool = 'erase'"
                  >
                    橡皮
                  </button>
                  <button
                    :class="{ on: tool === 'rect' }"
                    :disabled="!editable"
                    @click="tool = 'rect'"
                  >
                    <Icon
                      name="select"
                      :size="14"
                    />框选
                  </button>
                </div>
                <button
                  class="icon-btn sm"
                  title="撤销（Ctrl+Z）"
                  :disabled="!editable || !canUndo"
                  @click="undo"
                >
                  <Icon
                    name="undo"
                    :size="15"
                  />
                </button>
                <button
                  class="icon-btn sm"
                  title="重做（Ctrl+Shift+Z / Ctrl+Y）"
                  aria-label="重做"
                  :disabled="!editable || !canRedo"
                  @click="redo"
                >
                  <Icon
                    name="redo"
                    :size="15"
                  />
                </button>
                <button
                  class="btn ghost small"
                  title="清空当前区域的遮罩，可撤销"
                  :disabled="!editable || !historyCount"
                  @click="userClearMask"
                >
                  清空
                </button>
                <div
                  v-if="result"
                  v-seg-indicator
                  class="seg ml-auto"
                >
                  <button
                    :class="{ on: viewing === 'source' }"
                    @click="viewing = 'source'"
                  >
                    原图 / 遮罩
                  </button>
                  <button
                    :class="{ on: viewing === 'result' }"
                    @click="viewing = 'result'"
                  >
                    重绘结果
                  </button>
                </div>
              </div>
              <div class="ip-sliders">
                <label
                  >笔刷 {{ brush }} px<input
                    v-model.number="brush"
                    class="range"
                    type="range"
                    min="4"
                    max="200"
                    step="2"
                    :disabled="!editable || tool === 'rect'"
                    aria-label="笔刷大小"
                /></label>
                <label
                  >遮罩 {{ opacity }}%<input
                    v-model.number="opacity"
                    class="range"
                    type="range"
                    min="10"
                    max="80"
                    step="5"
                    aria-label="遮罩不透明度"
                /></label>
                <label
                  >缩放 {{ zoom }}%<input
                    v-model.number="zoom"
                    class="range"
                    type="range"
                    min="25"
                    max="1600"
                    step="1"
                    aria-label="画布缩放"
                /></label>
              </div>
              <div class="ip-navigation muted small">
                <button
                  class="btn ghost small ml-auto"
                  @click="viewport?.reset()"
                >
                  适应画布
                </button>
              </div>
              <ImageViewport
                ref="viewport"
                v-model:zoom="zoom"
                class="ip-viewport"
                :width="width"
                :height="height"
                :editable="editable"
                :tool="tool"
                :brush-size="brush"
                label="局部重绘画布"
                @cancel-draw="cancelDraw"
                @contextmenu.prevent="openContext"
              >
                <template v-if="sourceUrl">
                  <img
                    :src="viewing === 'result' && result ? result.url : sourceUrl"
                    alt="局部重绘画布"
                    draggable="false"
                  />
                  <canvas
                    v-show="viewing === 'source'"
                    ref="previewMask"
                    class="ip-mask-preview"
                    :width="width"
                    :height="height"
                    :style="{ opacity: opacity / 100 }"
                    aria-hidden="true"
                  />
                  <canvas
                    v-show="viewing === 'source'"
                    ref="mask"
                    class="ip-active-mask"
                    :width="width"
                    :height="height"
                    :class="{ locked: !editable }"
                    aria-label="涂抹需要重绘的区域"
                    @pointerdown="down"
                    @pointermove="move"
                    @pointerup="up"
                    @pointercancel="up"
                    @lostpointercapture="cancelDraw"
                  />
                  <template v-if="viewing === 'source'">
                    <button
                      v-for="region in annotations.filter((r) => r.hasPixels)"
                      :key="region.id"
                      class="ip-marker"
                      :style="regionMarker(region)"
                      :disabled="running || analyzing"
                      :title="`区域 ${region.label}：${region.instruction || '尚未填写批注'}`"
                      :aria-label="`区域 ${region.label}`"
                      @click.stop="chooseRegion(region)"
                      @contextmenu.stop.prevent="openContext($event, region)"
                    >
                      {{ region.label }}
                    </button>
                  </template>
                </template>
              </ImageViewport>
              <div class="ip-canvas-foot">
                <span><i></i>{{ regionLabel(selected) }} · 已选 {{ coverage.toFixed(1) }}%</span>
                <button
                  v-if="lastEdit?.label"
                  class="btn small"
                  :disabled="!editable"
                  :title="lastEdit.label"
                  @click="undo"
                >
                  <Icon
                    name="undo"
                    :size="13"
                  />撤销{{ lastEdit.label.replace(/^已/, '') }}
                </button>
                <button
                  v-if="editingMaskId"
                  class="btn ghost small"
                  @click="editingMaskId = null"
                >
                  完成遮罩编辑
                </button>
                <button
                  v-if="result"
                  class="btn small primary"
                  :disabled="running || loading"
                  @click="selectSource(result, false)"
                >
                  <Icon
                    name="check"
                    :size="13"
                  />以结果继续修改
                </button>
              </div>
            </div>
            <div
              class="ip-settings scroll"
              @input="history.discardRedo"
            >
              <div
                v-seg-indicator
                class="seg ip-tabs"
              >
                <button
                  :class="{ on: panel === 'regions' }"
                  @click="panel = 'regions'"
                >
                  修改批注</button
                ><button
                  v-if="!selectionOnly"
                  :class="{ on: panel === 'suggestions' }"
                  @click="panel = 'suggestions'"
                >
                  AI 建议</button
                ><button
                  :class="{ on: panel === 'prompt' }"
                  @click="panel = 'prompt'"
                >
                  提示词
                </button>
              </div>
              <div
                v-show="panel === 'regions'"
                class="ip-ai-section"
              >
                <p
                  v-if="!annotations.length"
                  class="muted small"
                >
                  暂无区域批注
                </p>
                <details
                  v-for="region in annotations"
                  :key="region.id"
                  class="ip-annotation-item"
                >
                  <summary>
                    <b>区域 {{ region.label }}</b
                    ><span>{{ region.instruction.trim() || '未填写修改要求' }}</span
                    ><small>{{
                      region.target === null ? '自动 / 背景' : `角色 ${region.target + 1}`
                    }}</small>
                  </summary>
                  <div class="ip-annotation-fields">
                    <textarea
                      v-model="region.instruction"
                      v-autosize
                      class="input ip-annotation"
                      :disabled="running || analyzing"
                      placeholder="支持自然语言、tag、权重，可稍后填写…"
                      aria-label="区域修改批注"
                      @input="invalidateRegion(region)"
                    ></textarea>
                    <label class="field-label"
                      >对应角色<ThemeSelect
                        v-model="region.target"
                        class="sm"
                        :options="characterOptions"
                        :disabled="running || analyzing"
                        aria-label="批注对应角色"
                        @update:model-value="invalidateRegion(region)"
                    /></label>
                    <details
                      v-if="
                        region.target !== null &&
                        (region.accepted ?? draft).characters[region.target]
                      "
                      class="ip-character-note"
                    >
                      <summary class="disclosure">角色 {{ region.target + 1 }} 提示词</summary>
                      <textarea
                        v-model="(region.accepted ?? draft).characters[region.target].prompt"
                        v-autosize
                        class="input ip-annotation"
                        :disabled="running || analyzing"
                        aria-label="批注角色提示词"
                      ></textarea>
                    </details>
                    <div class="row">
                      <button
                        class="btn ghost small"
                        :disabled="running || analyzing"
                        @click="editMask(region)"
                      >
                        编辑此区域遮罩</button
                      ><button
                        class="btn ghost small"
                        :disabled="running || analyzing"
                        @click="deleteAnnotation(region)"
                      >
                        删除批注
                      </button>
                    </div>
                  </div>
                </details>
                <div
                  v-if="!selectionOnly"
                  class="row ip-analyze-bar"
                >
                  <AiModelPicker
                    compact
                    :disabled="running || analyzing"
                  />
                  <button
                    class="btn primary"
                    :title="`使用 ${sessionModelLabel() || settingsState.settings?.model || '设置中的模型'} 分析原图和有内容的批注（${analyzable.length}/${annotations.length}）`"
                    :disabled="!editable || !analyzable.length"
                    @click="analyzeRegions"
                  >
                    分析批注
                  </button>
                </div>
                <button
                  v-if="analyzing"
                  class="btn ghost small"
                  @click="cancelAnalysis"
                >
                  取消分析
                </button>
                <span
                  v-if="analyzing"
                  class="muted small"
                  role="status"
                  >AI 正在分析选区与提示词…</span
                >
              </div>
              <div
                v-show="panel === 'suggestions'"
                class="ip-ai-section"
              >
                <div
                  v-if="!analysisInfo"
                  class="ip-note"
                >
                  暂无分析建议
                </div>
                <template v-else>
                  <details class="ip-analysis-details">
                    <summary class="disclosure">
                      本轮 Skill · {{ analysisInfo.skills.length }}
                    </summary>
                    {{ analysisInfo.skills.join('、') || '未启用 Skill' }}
                  </details>
                  <button
                    class="btn primary small"
                    :disabled="running || analyzing"
                    @click="adoptAll"
                  >
                    采纳各区域已勾选的修改
                  </button>
                  <article
                    v-for="region in annotations.filter((r) => r.plan)"
                    :key="region.id"
                    class="ip-plan"
                  >
                    <button
                      class="btn ghost small"
                      @click="chooseRegion(region)"
                    >
                      区域 {{ region.label }}{{ region.accepted ? ' · 已采纳' : '' }}
                    </button>
                    <p>{{ region.plan!.summary }}</p>
                    <p
                      v-if="region.plan!.warning"
                      class="ip-plan-warning"
                    >
                      {{ region.plan!.warning }}
                    </p>
                    <PromptReview :groups="reviewChanges(region.plan!.changes)">
                      <template #control="{ field }">
                        <label class="ip-review-check">
                          <input
                            v-if="field.sourceIndex != null"
                            v-model="region.checked[field.sourceIndex]"
                            type="checkbox"
                            :aria-label="changeLabel(region.plan!.changes[field.sourceIndex])"
                            :disabled="running || analyzing"
                            @change="region.accepted = null"
                          />
                          {{ field.label }}
                          <span
                            v-if="
                              field.sourceIndex != null &&
                              region.plan!.changes[field.sourceIndex].requiresArtistReview
                            "
                            >（涉及画师）</span
                          >
                        </label>
                      </template>
                    </PromptReview>
                    <div class="row">
                      <button
                        class="btn primary small"
                        :disabled="running || analyzing || !region.checked.some(Boolean)"
                        @click="adopt(region)"
                      >
                        采纳此区域</button
                      ><button
                        v-if="region.accepted"
                        class="btn ghost small"
                        :disabled="running || analyzing"
                        @click="region.accepted = null"
                      >
                        撤销采纳
                      </button>
                    </div>
                  </article>
                </template>
              </div>
              <div v-show="panel === 'prompt'">
                <div
                  v-if="selected.accepted"
                  class="pill"
                >
                  区域 {{ selected.label }} · 已采纳
                </div>
                <div
                  v-if="promptNote"
                  class="ip-note"
                  role="status"
                >
                  <Icon name="warn" />{{ promptNote }}
                </div>
                <fieldset :disabled="loading || running || analyzing">
                  <label
                    class="field-label"
                    for="ip-prompt"
                    >重绘提示词</label
                  >
                  <SnippetButton :disabled="loading || running || analyzing" />
                  <textarea
                    id="ip-prompt"
                    v-model="editDraft.base"
                    v-autosize
                    class="input ip-textarea"
                    spellcheck="false"
                    placeholder="描述完成后的画面"
                  ></textarea>
                  <label
                    class="field-label"
                    for="ip-negative"
                    >负面提示词</label
                  >
                  <SnippetButton :disabled="loading || running || analyzing" />
                  <textarea
                    id="ip-negative"
                    v-model="editDraft.negative"
                    v-autosize
                    class="input ip-textarea ip-negative"
                    spellcheck="false"
                    placeholder="不希望出现的内容"
                  ></textarea>
                  <details
                    v-if="editDraft.characters.length"
                    class="ip-details"
                  >
                    <summary class="disclosure">
                      角色提示词 · {{ editDraft.characters.length }} 个
                    </summary>
                    <div
                      v-for="(character, index) in editDraft.characters"
                      :key="index"
                      class="ip-character"
                    >
                      <label
                        class="field-label"
                        :for="'ip-char-' + index"
                        >角色 {{ index + 1 }}
                        <span class="muted">{{ character.position || '自动位置' }}</span></label
                      >
                      <SnippetButton :disabled="loading || running || analyzing" />
                      <textarea
                        :id="'ip-char-' + index"
                        v-model="character.prompt"
                        v-autosize
                        class="input ip-textarea"
                        :aria-label="`角色 ${index + 1} 提示词`"
                        spellcheck="false"
                      ></textarea>
                      <SnippetButton :disabled="loading || running || analyzing" />
                      <textarea
                        v-model="character.negative"
                        v-autosize
                        class="input ip-textarea ip-negative"
                        :aria-label="`角色 ${index + 1} 负面`"
                        placeholder="角色负面"
                        spellcheck="false"
                      ></textarea>
                    </div>
                  </details>
                  <div class="ip-strength">
                    <label for="ip-strength"
                      >重绘强度 <b>{{ settings.strength.toFixed(2) }}</b></label
                    >
                    <input
                      id="ip-strength"
                      v-model.number="settings.strength"
                      class="range"
                      type="range"
                      min="0.01"
                      max="1"
                      step="0.01"
                    />
                    <div class="ip-scale-label">
                      <span>保留原有细节</span><span>更大幅度重画</span>
                    </div>
                  </div>
                </fieldset>
                <span
                  v-if="paid"
                  class="pill"
                  title="提交前检查免费资格，扣费前需要确认"
                  >{{ costLabel }} / 区域</span
                >
              </div>
              <div
                v-if="error"
                class="error-box"
                role="alert"
              >
                <Icon
                  name="warn"
                  :size="15"
                />{{ error }}
              </div>
              <div
                v-if="status"
                class="ip-status"
                role="status"
              >
                {{ status }}
              </div>
            </div>
          </div>
          <div
            v-if="confirmingClose"
            class="ip-close-confirm"
            role="alertdialog"
            aria-label="确认关闭"
          >
            <Icon
              name="warn"
              :size="15"
            />
            <span>关闭后，本次涂抹的选区、批注和 AI 建议都不会保留（已生成的图片在图库中）。</span>
            <button
              class="btn ghost small ml-auto"
              @click="confirmingClose = false"
            >
              继续编辑
            </button>
            <button
              class="btn small danger"
              @click="close"
            >
              仍然关闭
            </button>
          </div>
          <div class="ip-foot">
            <div class="ip-foot-notes muted small">
              <span v-if="!loading && !running && sourceUrl && !coverage">
                先用画笔或框选标出要重绘的区域
              </span>
              <span v-if="skipPreciseReferences">本次 V5 局部重绘会跳过精确参考。</span>
            </div>
            <button
              v-if="!selectionOnly && batchReady.length"
              title="按批注顺序生成，每一区域以上一区域结果为底图；重新执行从原图开始"
              class="btn primary"
              :disabled="running || analyzing || loading"
              @click="generate(true)"
            >
              生成已采纳的 {{ batchReady.length }} 个区域
            </button>
            <RunButton
              v-if="!selectionOnly"
              class="ml-auto"
              :label="result ? '再试当前区域' : '重绘当前区域'"
              running-label="重绘中"
              :running="running"
              :disabled="!canRun"
              :can-stop="runningQueueSize > 1"
              :stopping="stopQueue"
              stop-title="本张完成后停止后续区域"
              @run="generate(false)"
              @stop="stopQueue = true"
            />
            <button
              v-else
              class="btn accent ml-auto"
              :disabled="loading"
              @click="close"
            >
              <Icon
                name="check"
                :size="16"
              />保存并返回讨论
            </button>
          </div>
          <Transition name="fade">
            <RegionContextMenu
              v-if="contextAt"
              :position="contextAt"
              :annotated="selected.annotated"
              @comment="openComment"
              @mask="editMask(selected)"
              @delete-annotation="deleteAnnotation(selected)"
              @remove="removeRegion"
            />
          </Transition>
          <Transition name="fade">
            <RegionComment
              v-if="commentAt && commentRegion"
              :position="commentAt"
              :region="commentRegion"
              :character-options="characterOptions"
              @update="updateRegionComment"
              @finish="finishComment"
            />
          </Transition>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.ip-mask {
  position: fixed;
  inset: 0;
  z-index: 85;
  padding: calc(var(--titlebar-safe-height) + 24px) 24px 24px;
  display: grid;
  place-items: center;
  background: var(--scrim);
  backdrop-filter: blur(3px);
}

.ip-dialog {
  position: relative;
  width: min(1220px, 100%);
  height: min(860px, 100%);
  display: flex;
  flex-direction: column;
  background: var(--bg);
  border: 1px solid var(--line2);
  border-radius: 18px;
  box-shadow: var(--shadow-modal);
  overflow: hidden;
}

.ip-marker {
  border-radius: 50%;
  width: 22px;
  height: 22px;
  background: var(--pink-soft);
  color: var(--pink-deep);
  font-size: 9px;
  font-weight: 600;
  border: 1px solid var(--pink-line);
  position: absolute;
  transform: translate(-50%, -50%);
  box-shadow: 0 1px 5px #0003;
  cursor: pointer;
}

.ip-mask-preview {
  pointer-events: none;
}

.ip-close-confirm {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 18px;
  border-top: 1px solid var(--line2);
  background: var(--bad-soft);
  color: #b4232a;
  font-size: 12.5px;
}

/* Keep a separate interaction/measurement surface; only the union is visible. */
.ip-active-mask {
  opacity: 0;
}

.ip-tabs {
  margin-bottom: 12px;
}

.ip-ai-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ip-ai-section .field-label {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ip-annotation-item {
  border: 1px solid var(--line2);
  border-radius: 12px;
  padding: 10px;
}

.ip-annotation-item > summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  font-size: 12px;
}

.ip-annotation-item > summary::before {
  content: '›';
  color: var(--muted);
}

.ip-annotation-item[open] > summary::before {
  transform: rotate(90deg);
}

.ip-annotation-item > summary span {
  flex: 1;
  min-width: 40px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text2);
}

.ip-annotation-item > summary small {
  color: var(--muted);
}

.ip-annotation-fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 12px;
}

.ip-character-note summary {
  cursor: pointer;
  font-size: 12px;
  margin-bottom: 6px;
}

.ip-annotation-fields .input.sm,
.ip-ai-section > label .input.sm {
  width: 100%;
  max-width: none;
}

.ip-annotation-fields :deep(.theme-select),
.ip-ai-section > label :deep(.theme-select) {
  width: 100%;
  max-width: none;
}

:deep(.ip-annotation) {
  width: 100%;
  min-height: 120px;
  height: auto;
  padding: 10px;
  resize: none;
  line-height: 1.6;
}

.ip-plan {
  border: 1px solid var(--line2);
  border-radius: 12px;
  padding: 10px;
  font-size: 12px;
}

.ip-plan p {
  white-space: pre-wrap;
  line-height: 1.6;
}

.ip-plan-warning {
  color: var(--alias);
}

.ip-review-check {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.ip-head {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}

.ip-head h3 {
  margin: 0;
  font-size: 15px;
}

.ip-body {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 350px;
  min-height: 0;
}

.ip-work {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 14px;
  gap: 10px;
  border-right: 1px solid var(--line);
}

.ip-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ip-sliders {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 18px;
  font-size: 11px;
  color: var(--text2);
}

.ip-sliders .range {
  display: block;
  height: 20px;
}

.ip-navigation {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ip-viewport {
  flex: 1;
  min-height: 120px;
  border: 1px solid var(--line2);
  border-radius: 12px;
  background: repeating-conic-gradient(#f1f1f4 0% 25%, #fafafb 0% 50%) 50% / 20px 20px;
}

.ip-viewport canvas {
  touch-action: none;
}

.ip-viewport canvas.locked {
  pointer-events: none;
}

.ip-canvas-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  font-size: 11.5px;
  color: var(--text2);
}

.ip-canvas-foot i {
  display: inline-block;
  width: 8px;
  height: 8px;
  background: var(--pink);
  border-radius: 3px;
  margin-right: 4px;
}

.ip-settings {
  padding: 16px;
  min-width: 0;
  scrollbar-gutter: stable;
}

.ip-note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px;
  background: var(--pink-soft);
  border: 1px solid var(--pink-line);
  border-radius: 10px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text2);
  margin-bottom: 14px;
}

.ip-note .icon {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--pink-deep);
}

.ip-note span {
  display: block;
  color: var(--muted);
}

.ip-note.plain {
  background: var(--panel);
  border-color: var(--line);
  margin: 14px 0 0;
}

fieldset {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}

.ip-analysis-details {
  font-size: 11px;
  color: var(--muted);
  line-height: 1.7;
  margin: 10px 0;
}

.ip-analysis-details summary {
  cursor: pointer;
}

.ip-textarea {
  display: block;
  width: 100%;
  resize: none;
  min-height: 100px;
  line-height: 1.55;
  font-size: 12px;
  margin: 6px 0 14px;
}

.ip-negative {
  min-height: 64px;
}

.ip-details {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px;
  margin-bottom: 14px;
  font-size: 12px;
}

.ip-details summary {
  cursor: pointer;
}

.ip-details summary span {
  display: block;
  font-size: 11px;
  margin-top: 4px;
}

.ip-character {
  margin-top: 12px;
}

.ip-strength {
  padding: 12px;
  background: var(--panel);
  border-radius: 10px;
  margin-bottom: 14px;
  font-size: 12px;
}

.ip-strength label,
.ip-scale-label {
  display: flex;
  justify-content: space-between;
}

.ip-strength b {
  color: var(--pink-deep);
  font-family: var(--mono);
}

.ip-scale-label {
  font-size: 11px;
  color: var(--muted);
}

.ip-status {
  font-size: 12px;
  line-height: 1.6;
  padding-top: 12px;
  color: var(--text2);
}

.ip-foot {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
}

.ip-foot-notes {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
}

@media (width <= 1150px) {
  .ip-body {
    grid-template-columns: minmax(0, 1fr) 310px;
  }

  .ip-mask {
    padding: calc(var(--titlebar-safe-height) + 16px) 16px 16px;
  }
}
</style>
