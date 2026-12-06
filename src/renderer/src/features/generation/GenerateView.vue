<script setup lang="ts">
import { checkReferences, REFERENCE_FEE } from '@shared/generation/references'
import { estimateGeneration, estimateLabel, anlasOutcomeText } from '@shared/generation/pricing'
import Img2ImgReference from './components/Img2ImgReference.vue'
import PreciseReferences from './components/PreciseReferences.vue'
import {
  copyPreciseReferences,
  referenceDraft,
  setCreationImg2Img,
  setCreationReferences,
  setCreationVibes,
} from './state'
import VibeReferences from './components/VibeReferences.vue'
import GenerationResult from './GenerationResult.vue'
import CollectionPicker from '../gallery/CollectionPicker.vue'
import { generationCollection } from '../gallery/collections-state'
import { useGallery } from './use-gallery'

import { reportError } from '../../shared/lib/notifications'
import { promptState } from '../prompts/public/draft'
import { imageState, type WorkspaceToolKind } from './state'
import { refreshSubscription as refreshSub, subscriptionState } from './subscription'
import { activeTask } from '../../shared/state/tasks'
import { settingsState } from '../settings/state'
import { shellState } from '../../shared/state/shell'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type {
  NaiFreeCheck,
  NaiGenParams,
  NaiGenRequest,
  NaiGenResult,
  NaiImg2ImgRequest,
} from '@shared/generation/types'
import type { NaiImage } from '@shared/images/types'
import type { FrontendRequest, FrontendContext } from '@shared/contracts/desktop'
import { toast } from '../../shared/lib/notifications'
import { importImagePrompt } from '../prompts/public/import-export'
import { workKey } from '../prompts/public/editing'
import { cleanErr } from '../../shared/lib/format'
import { DEFAULT_PARAMS } from '../prompts/public/draft'
import { DEFAULT_GEN, generationParams } from './state'
import { resizeWithin } from '../../shared/lib/autosize'
import { readPngPrompt } from '../prompts/public/import-export'
import { type ImportedPrompt } from '@shared/prompts/import'
import { rememberFavorite, revealFavorite } from '../favorites/public'
import { saveSettings } from '../settings/state'
import Icon from '../../shared/ui/Icon.vue'
import RunButton from '../../shared/ui/RunButton.vue'
import Mascot from '../../shared/ui/Mascot.vue'
import GenerationParameters from './components/GenerationParameters.vue'
import { PositionEditor } from '../prompts/public/components'
import InpaintEditor from '../inpaint/components/InpaintEditor.vue'
import ImageViewer from '../../shared/ui/ImageViewer.vue'
import { topShortcutOverlay } from '../../shared/lib/overlay-guard'
import { usePageShortcuts, runKeyLabel } from '../../shared/lib/shortcuts'
import { usePagePresentation } from '../../shared/lib/page-presentation'
import { useSettingsPopover } from './use-settings-popover'
import { lockTabs, tabRef } from '../creation/public/session'
import { creationTabs, openTabForLoad } from '../creation/public/navigation'
import { previewPreferences } from '../settings/preview-preferences'
import ThemeSelect from '../../shared/ui/ThemeSelect.vue'
import { detachLeaving } from '../../shared/lib/list-motion'
import { vFadeImg } from '../../shared/lib/fade-image'
import { vSegIndicator } from '../../shared/lib/seg-indicator'
const { navigate, isActive } = usePagePresentation()
const {
  open: parametersOpen,
  dock: settingsDock,
  trigger: parametersTrigger,
} = useSettingsPopover()
const sentRecipes = tabRef<Record<string, string>>('generate.sentRecipes', () => ({}))

type ReferenceTab = 'img2img' | 'precise' | 'vibe'
const referencePanel = ref(false)
const referenceTab = ref<ReferenceTab>('img2img')
const referenceCount = computed(
  () =>
    (referenceDraft.img2img ? 1 : 0) + referenceDraft.images.length + referenceDraft.vibes.length,
)
const referenceParams = computed(() => ({
  ...(referenceDraft.images.length
    ? { preciseReferences: copyPreciseReferences(referenceDraft.images) }
    : {}),
  ...(referenceDraft.vibes.length
    ? { vibeReferences: referenceDraft.vibes.map((vibe) => ({ ...vibe })) }
    : {}),
}))
function defaultReferenceTab(): ReferenceTab {
  if (referenceDraft.img2img) {
    return 'img2img'
  }
  if (referenceDraft.vibes.length) {
    return 'vibe'
  }
  return 'precise'
}
function togglePanel(references: boolean) {
  const opening = !parametersOpen.value || referencePanel.value !== references
  parametersOpen.value = opening
  referencePanel.value = references
  if (opening && references) {
    referenceTab.value = defaultReferenceTab()
  }
}
function openReferenceTab(tab: ReferenceTab) {
  referenceTab.value = tab
  referencePanel.value = true
  parametersOpen.value = true
}
function matchImg2ImgSize(size: { width: number; height: number }) {
  params.width = size.width
  params.height = size.height
  toast(`已将画幅匹配为 ${size.width}×${size.height}`)
}
async function switchReferenceModel() {
  try {
    await saveSettings({ naiVersion: 'v4.5' })
  } catch (cause) {
    toast(cleanErr(cause))
  }
}
const gen = generationParams
const params = promptState.params

/** 种子留空即默认，不参与比较 */
const GEN_KEYS = ['steps', 'scale', 'cfgRescale', 'sampler', 'noiseSchedule', 'count'] as const
const isDefault = computed(
  () =>
    GEN_KEYS.every((field) => gen[field] === DEFAULT_GEN[field]) &&
    (gen.seed === null || (gen.seed as unknown) === '') &&
    (Object.keys(DEFAULT_PARAMS) as (keyof typeof DEFAULT_PARAMS)[]).every(
      (field) => params[field] === DEFAULT_PARAMS[field],
    ),
)
function resetDefaults() {
  Object.assign(gen, DEFAULT_GEN)
  Object.assign(params, DEFAULT_PARAMS)
  toast('已恢复默认参数')
}

/** 高级设置（默认收起）：不常改的参数，收起时在标题上显示当前值 */
const hasToken = computed(() => !!settingsState.settings?.naiToken?.trim())
const version = computed(() => settingsState.settings?.naiVersion ?? 'v4.5')

const sub = computed(() => subscriptionState.subscription)
const check = ref<NaiFreeCheck | null>(null)
const checkError = ref('')
const feeStatus = computed(() => {
  if (!hasToken.value) {
    return { text: '未配置', tone: '', hint: '请先配置 NovelAI Token' }
  }
  if (!check.value) {
    return {
      text: checkError.value ? '待确认' : '检查中',
      tone: '',
      hint: checkError.value || '正在检查当前配置的免费资格',
    }
  }
  const estimate = estimateGeneration(
    {
      params: { ...gen, ...referenceParams.value, width: params.width, height: params.height },
      version: version.value,
      ...(referenceDraft.img2img ? { img2img: { strength: referenceDraft.img2img.strength } } : {}),
    },
    subscriptionState.error ? undefined : sub.value,
  )
  return {
    text: estimateLabel(estimate),
    tone: check.value.ok ? 'ok' : 'bad',
    hint: `${feeHint(check.value)}\n按当前账户状态估算，逐张复核；V5 免费额度可能在批次内耗尽。`,
  }
})

/** 悬停说明：免费时列出满足的条件，可能扣费时逐条列出原因和「只用免费额度」的处理方式 */
function feeHint(freeCheck: NaiFreeCheck): string {
  const size = `${promptState.params.width}×${promptState.params.height}`
  if (freeCheck.ok) {
    const quota =
      version.value === 'v5' && sub.value?.usagePercent !== undefined
        ? `V5 免费额度剩余约 ${sub.value.usagePercent}%`
        : 'Opus 会员'
    return [
      '满足免费条件：',
      `· 画幅 ${size}，不超过 1024×1024`,
      `· 步数 ${gen.steps}，不超过 28`,
      `· ${quota}`,
      ...freeCheck.notes,
    ].join('\n')
  }
  const handling = '手动操作可继续，提交前会提示确认费用'
  return [
    '可能扣费的原因：',
    ...freeCheck.reasons.map((reason) => `· ${reason}`),
    handling,
    ...freeCheck.notes,
  ].join('\n')
}

const running = ref(false)
watch(
  running,
  (value) => {
    imageState.generating = value
  },
  { flush: 'sync' },
)
const cancelling = ref(false)
const steps = tabRef<string[]>('generate.steps', () => [])
const error = tabRef('generate.error', () => '')
const last = tabRef<NaiGenResult | null>('generate.last', () => null)
const {
  gallery,
  current,
  galleryFilter,
  galleryCollection,
  galleryCollections,
  eligibleGallery,
  showGenerated,
  visibleGallery,
  refreshGallery,
  pendingDelete,
  deleting,
  remove,
  changeImage,
  galleryIndex,
  saveAs,
  copyImage,
  reveal,
  openFolder,
  retain,
  lightbox,
} = useGallery(last, () => previewPreferences.recentLimit)

/*
 * ---------- 预览卡片高度：拖动下方的分隔条调整，记在本机；双击或 Enter 恢复默认 ----------
 * 未调整时随窗口高度变化（clamp 58vh），调整后固定为所选高度；切换图片时都不变。
 */
const PREVIEW_HEIGHT_KEY = 'np-preview-height'
const previewHeight = ref<number | null>(Number(localStorage.getItem(PREVIEW_HEIGHT_KEY)) || null)
let resizing = false
let resizeStartY = 0
let resizeStartHeight = 0
function clampPreviewHeight(value: number) {
  return Math.round(Math.min(window.innerHeight * 0.9, Math.max(240, value)))
}
function stageHeight(event: Event) {
  const card = (event.currentTarget as HTMLElement).parentElement
  return card?.querySelector<HTMLElement>('.viewer-stage')?.offsetHeight ?? 480
}
function savePreviewHeight() {
  if (previewHeight.value) {
    localStorage.setItem(PREVIEW_HEIGHT_KEY, String(previewHeight.value))
  }
}
function startPreviewResize(event: PointerEvent) {
  if (event.button !== 0) {
    return
  }
  event.preventDefault()
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  resizing = true
  resizeStartY = event.clientY
  resizeStartHeight = previewHeight.value ?? stageHeight(event)
  document.body.classList.add('split-resizing')
}
function movePreviewResize(event: PointerEvent) {
  if (resizing) {
    previewHeight.value = clampPreviewHeight(resizeStartHeight + event.clientY - resizeStartY)
  }
}
function endPreviewResize() {
  if (!resizing) {
    return
  }
  resizing = false
  document.body.classList.remove('split-resizing')
  savePreviewHeight()
}
function resetPreviewHeight() {
  previewHeight.value = null
  localStorage.removeItem(PREVIEW_HEIGHT_KEY)
}
function keyPreviewResize(event: KeyboardEvent) {
  const step = event.shiftKey ? 96 : 24
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    const base = previewHeight.value ?? stageHeight(event)
    previewHeight.value = clampPreviewHeight(base + (event.key === 'ArrowUp' ? -step : step))
    savePreviewHeight()
  } else if (event.key === 'Enter') {
    resetPreviewHeight()
  }
}
const previewStyle = computed(() =>
  previewHeight.value ? { '--preview-stage-height': `${previewHeight.value}px` } : undefined,
)
onBeforeUnmount(() => {
  if (resizing) {
    document.body.classList.remove('split-resizing')
  }
})

/*
 * 大图查看器打开时，背后的结果卡片不跟着每次切图解码原图（按住方向键快速切会很卡），
 * 关闭查看器时再同步到最后看的那张。
 */
const resultImage = ref<NaiImage | null>(current.value)
watch(
  [current, lightbox],
  ([image, open]) => {
    if (!open || !resultImage.value) {
      resultImage.value = image
    }
  },
  { flush: 'sync' },
)

/** 更早的图片在图集管理里看 */
function openGalleryManager() {
  shellState.tab = 'gallery'
}

const retentionSaving = ref(false)
const savingRecipe = ref(false)
const currentRecipe = computed<NaiGenRequest>(() => ({
  base: promptState.prompt,
  negative: promptState.negative,
  characters: promptState.characters
    .filter((character) => character.prompt.trim())
    .map((character) => ({ ...character })),
  version: version.value,
  params: {
    ...gen,
    ...params,
    ...referenceParams.value,
    seed: gen.seed === null || (gen.seed as unknown) === '' ? null : Number(gen.seed),
  },
}))
async function toggleRetention(event: Event) {
  retentionSaving.value = true
  try {
    await saveSettings({ naiAutoSave: (event.target as HTMLInputElement).checked })
  } catch (error2) {
    toast(cleanErr(error2))
    ;(event.target as HTMLInputElement).checked = !!settingsState.settings?.naiAutoSave
  } finally {
    retentionSaving.value = false
  }
}
function desktopConfig() {
  return { params: currentRecipe.value.params, img2img: referenceDraft.img2img }
}

/** 保存按钮与前台 MCP 复用当前创作配置。 */
async function saveCurrentConfig() {
  if (savingRecipe.value) {
    throw new Error('正在收藏当前配置')
  }
  savingRecipe.value = true
  try {
    const item = await window.api.recipesCreateConfig(
      JSON.parse(JSON.stringify(currentRecipe.value)),
      referenceDraft.img2img ? { ...referenceDraft.img2img } : undefined,
    )
    rememberFavorite(item)
    toast('已收藏当前配置', { label: '查看', run: () => revealFavorite(item.id) })
  } finally {
    savingRecipe.value = false
  }
}
async function saveRecipe() {
  try {
    await saveCurrentConfig()
  } catch (error) {
    toast(`收藏失败：${cleanErr(error)}`)
  }
}
const posEditing = ref(false)
const inpaintSource = ref<NaiImage | null>(null)
const inpaintEditor = ref<InstanceType<typeof InpaintEditor>>()
function openInpaint(image: NaiImage) {
  inpaintSource.value = image
}
async function frontendInpaint(request: FrontendRequest, context: FrontendContext) {
  if (!request.image) {
    throw new Error('缺少局部重绘原图')
  }
  prepareUpdate()
  openInpaint(request.image)
  try {
    await nextTick()
    if (!inpaintEditor.value) {
      throw new Error('局部重绘编辑器尚未就绪')
    }
    return await inpaintEditor.value.frontendInpaint(request, context)
  } finally {
    inpaintSource.value = null
  }
}
const inpaintBusy = ref(false)
function prepareUpdate(): void {
  if (running.value || inpaintSource.value || posEditing.value) {
    throw new Error('请先完成生图或关闭局部重绘、角色位置编辑器，再重启更新')
  }
}
defineExpose({ prepareUpdate, openReferenceTab, desktopConfig, saveCurrentConfig, frontendInpaint })

async function onInpaintGenerated(response: NaiGenResult) {
  last.value = response
  if (response.images.length) {
    showGenerated(response.images[response.images.length - 1])
  }
  try {
    await refreshGallery()
  } catch (error2) {
    toast(`结果已保存，图库刷新失败：${cleanErr(error2)}`)
  }
}

const leftPane = ref<HTMLElement>()
const resizeAll = () => resizeWithin(leftPane.value)

let checkTimer: ReturnType<typeof setTimeout> | undefined
let checkEpoch = 0
let checkedConfig = ''
/*
 * 尺寸、步数、模型变了才清空结果显示「检查中」；生成结束后余额会刷新一到两次，
 * 这时只在后台静默复核、结果到了再替换，避免左侧费用文案反复闪成「检查中」并带动整行宽度跳动。
 */
watch(
  () => [
    params.width,
    params.height,
    gen.steps,
    version.value,
    sub.value,
    referenceDraft.images.length,
    referenceDraft.vibes.length,
  ],
  () => {
    clearTimeout(checkTimer)
    const epoch = ++checkEpoch
    const config = `${params.width}x${params.height}:${gen.steps}:${version.value}:${referenceDraft.images.length}:${referenceDraft.vibes.length}`
    if (config !== checkedConfig) {
      checkedConfig = config
      check.value = null
      checkError.value = ''
    }
    checkTimer = setTimeout(async () => {
      try {
        const result = await window.api.naiFreeCheck(
          {
            ...referenceParams.value,
            width: params.width,
            height: params.height,
            steps: gen.steps,
          } as NaiGenParams,
          version.value,
          sub.value ? { ...sub.value } : undefined,
        )
        if (epoch === checkEpoch) {
          check.value = result
          checkError.value = ''
        }
      } catch (error) {
        if (epoch === checkEpoch) {
          checkError.value = cleanErr(error)
        }
      }
    }, 150)
  },
  { immediate: true },
)

onMounted(() => {
  window.api.onNaiStep('generate', (text) => {
    if (running.value) {
      steps.value.push(text)
    }
  })
  window.addEventListener('resize', resizeAll)
})
const unlockTabs = lockTabs(
  () =>
    (inpaintBusy.value && '正在局部重绘') ||
    (!!inpaintSource.value && '局部重绘编辑器未关闭') ||
    (posEditing.value && '角色位置编辑器未关闭'),
)
onBeforeUnmount(() => {
  unlockTabs()
  window.removeEventListener('resize', resizeAll)
  clearTimeout(checkTimer)
  checkEpoch++
})

watch(
  () => isActive('generate'),
  async (active) => {
    if (!active) {
      return
    }
    await nextTick()
    resizeAll()
  },
)
watch(
  () => promptState.characters.length,
  () => nextTick(resizeAll),
)
/* ---------- 生成 ---------- */

async function run() {
  if (running.value || inpaintBusy.value || imageState.generating) {
    return
  }
  if (!hasToken.value) {
    error.value = '请先在「设置」中填写 NovelAI API Token'
    return
  }
  if (activeTask('generate') || activeTask('inpaint') || activeTask('page-generate')) {
    error.value = '请等待当前生图任务完成'
    return
  }
  if (referenceDraft.vibes.length && (version.value !== 'v4.5' || referenceDraft.images.length)) {
    error.value = 'Vibe Transfer 需要 V4.5 Full，且不能与精确参考同时生成'
    return
  }
  try {
    checkReferences(referenceDraft.images, version.value)
  } catch (cause) {
    error.value = cleanErr(cause)
    return
  }
  navigate('generate')
  running.value = true
  parametersOpen.value = false
  cancelling.value = false
  error.value = ''
  steps.value = []
  const key = workKey()
  const recipeKey = JSON.stringify([currentRecipe.value, referenceDraft.img2img])
  try {
    const seed = gen.seed === null || (gen.seed as unknown) === '' ? null : Number(gen.seed)
    const requestPayload: NaiGenRequest | NaiImg2ImgRequest = {
      collectionId: generationCollection.value,
      base: promptState.prompt,
      negative: promptState.negative,
      characters: promptState.characters
        .filter((character) => character.prompt.trim())
        .map((character) => ({ ...character })),
      params: { ...gen, ...params, ...referenceParams.value, seed },
      version: version.value,
      ...(referenceDraft.img2img ? { img2img: { ...referenceDraft.img2img } } : {}),
    }
    const generationResult = await window.api.naiGenerate(requestPayload)
    last.value = generationResult
    for (const img of generationResult.images) {
      imageState.imageKeys[img.name] = key
      sentRecipes.value[img.name] = recipeKey
    }
    if (generationResult.images.length) {
      const latest = generationResult.images[generationResult.images.length - 1]
      showGenerated(latest)
      markFresh(latest.name)
    }
    if (generationResult.stopped && !generationResult.images.length) {
      error.value = generationResult.stopped
    }
    await refreshGallery()
  } catch (error2) {
    error.value = cleanErr(error2)
    refreshSub().catch(reportError)
  } finally {
    running.value = false
  }
}

/* 刚出的图播放一次去噪显影，稍后清掉标记，之后再切回这张图不重播 */
const DEVELOP_MS = 1400
const freshImage = ref('')
let freshTimer: ReturnType<typeof setTimeout> | undefined
function markFresh(name: string) {
  clearTimeout(freshTimer)
  freshImage.value = name
  freshTimer = setTimeout(() => {
    freshImage.value = ''
  }, DEVELOP_MS)
}
onBeforeUnmount(() => clearTimeout(freshTimer))

/** 当前图片之后又改过提示词或参数：结果头部用小标签提示，不再占用整行横幅 */
const currentIsStale = computed(() => {
  const image = current.value
  if (!image || !sentRecipes.value[image.name]) {
    return false
  }
  return (
    sentRecipes.value[image.name] !== JSON.stringify([currentRecipe.value, referenceDraft.img2img])
  )
})

async function cancel() {
  cancelling.value = true
  await window.api.naiCancel()
  toast('会在当前这张完成后停止')
}

usePageShortcuts(() => (isActive('generate') || isActive('compare')) && !topShortcutOverlay(), {
  run,
  cancel,
  canCancel: () => running.value && !cancelling.value,
})
/** 当前参数是否已固定为这张图的种子（种子输入框可能是字符串） */
const seedFixed = computed(
  () =>
    current.value?.seed !== undefined &&
    gen.seed !== null &&
    (gen.seed as unknown) !== '' &&
    Number(gen.seed) === current.value.seed,
)
/** 固定 / 取消固定：再次点击恢复随机种子 */
function toggleSeed(img: NaiImage) {
  if (img.seed === undefined) {
    return
  }
  if (seedFixed.value) {
    gen.seed = null
    toast('已取消固定种子，恢复随机')
    return
  }
  gen.seed = img.seed
  gen.count = 1
  toast(`种子已固定为 ${img.seed}`)
}

async function readMeta(img: NaiImage): Promise<ImportedPrompt | null> {
  try {
    const recipe = await window.api.naiRecipe(img.name)
    if (recipe) {
      const request = recipe.request
      return {
        request,
        imageSourceKind: recipe.sourceKind,
        base: request.base,
        negative: request.negative,
        characters: request.characters,
        width: request.params.width,
        height: request.params.height,
        structured: true,
        fromMetadata: true,
      }
    }
    const bytes = await window.api.naiReadImage(img.name)
    return await readPngPrompt(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
  } catch (error2) {
    toast(cleanErr(error2) || '读取图片信息失败')
    return null
  }
}
/** 图片里存的是实际发送的提示词（已含质量词和 UC 预设），导入时会自动关掉这两项避免重复 */
async function loadFromImage(img: NaiImage) {
  if (running.value) {
    return
  }
  const importedPrompt = await readMeta(img)
  // 与图集、收藏的「载入配置」一致：当前标签有内容时新开标签承接，并在新标签里选中这张图
  if (!importedPrompt || !openTabForLoad()) {
    return
  }
  try {
    await importImagePrompt(importedPrompt, '已加载图片记录')
    imageState.currentImage = img
  } catch (error) {
    reportError(error)
  }
}

const fmtTime = (t: number) =>
  new Date(t).toLocaleString(undefined, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
function updateGenerationOptions(patch: Partial<typeof gen>) {
  Object.assign(gen, patch)
}
function updatePromptParameters(patch: Partial<typeof params>) {
  Object.assign(params, patch)
}
function editImagePositions() {
  imageState.positionReference.visible = true
  posEditing.value = true
}
function openImageWorkspace(tool?: WorkspaceToolKind, image = current.value) {
  if (!image) {
    return
  }
  if (tool === 'enhance') {
    openImageToImage(image)
    return
  }
  imageState.workspaceImage = { source: { ...image }, tool }
  shellState.tab = 'workspace'
}

function openImageToImage(image: NaiImage | File) {
  imageState.workspaceImage = { source: image, tool: 'enhance', img2img: true }
  shellState.tab = 'workspace'
}
</script>

<template>
  <div
    id="creation-panel-generate"
    role="tabpanel"
    aria-labelledby="creation-tab-generate"
    class="view generate"
  >
    <Teleport
      defer
      to="#creation-generation-controls"
    >
      <section
        ref="settingsDock"
        class="pane left with-foot creation-generation"
      >
        <div class="generation-tool-buttons">
          <button
            ref="parametersTrigger"
            class="icon-btn creation-parameters-toggle"
            :class="{ active: parametersOpen && !referencePanel }"
            :aria-expanded="parametersOpen && !referencePanel"
            aria-haspopup="dialog"
            aria-controls="creation-generation-settings"
            title="生成设置"
            aria-label="生成设置"
            @click="togglePanel(false)"
          >
            <Icon
              name="sliders"
              :size="16"
            />
          </button>
          <button
            class="btn small reference-trigger"
            :class="{
              active: parametersOpen && referencePanel,
              'has-refs': referenceCount > 0,
            }"
            :aria-expanded="parametersOpen && referencePanel"
            aria-haspopup="dialog"
            aria-controls="creation-generation-settings"
            @click="togglePanel(true)"
          >
            <Icon
              name="layers"
              :size="13"
            />
            <span>参考图</span>
            <span
              v-if="referenceCount"
              class="ref-count"
              >{{ referenceCount }}</span
            >
          </button>
        </div>
        <Transition name="popover-up">
          <div
            v-show="parametersOpen"
            id="creation-generation-settings"
            ref="leftPane"
            class="pane-body scroll generation-settings-popover"
            :class="{ 'reference-popover': referencePanel }"
            role="dialog"
            :aria-label="referencePanel ? '图片参考' : '生成设置'"
            :data-generation-settings-open="parametersOpen ? '' : undefined"
          >
            <template v-if="referencePanel">
              <div
                v-seg-indicator
                class="seg reference-tabs"
                role="group"
                aria-label="图片参考类型"
              >
                <button
                  :class="{ on: referenceTab === 'img2img' }"
                  title="以一张底图为起点重绘。可在「精确参考」中另加画风参考图。"
                  :aria-pressed="referenceTab === 'img2img'"
                  @click="referenceTab = 'img2img'"
                >
                  <Icon
                    name="image"
                    :size="13"
                  />
                  <span>图生图</span>
                  <span
                    v-if="referenceDraft.img2img"
                    class="tab-badge"
                    >1</span
                  >
                </button>
                <button
                  :class="{ on: referenceTab === 'precise' }"
                  :title="`指定要参考的角色或画风。每张参考图、每张输出加收 ${REFERENCE_FEE} Anlas。`"
                  :aria-pressed="referenceTab === 'precise'"
                  @click="referenceTab = 'precise'"
                >
                  <Icon
                    name="layers"
                    :size="13"
                  />
                  <span>精确参考</span>
                  <span
                    v-if="referenceDraft.images.length"
                    class="tab-badge"
                    >{{ referenceDraft.images.length }}</span
                  >
                </button>
                <button
                  :class="{ on: referenceTab === 'vibe' }"
                  title="借用参考图的视觉氛围。相同图片和信息提取量可复用已编码的 Vibe。"
                  :aria-pressed="referenceTab === 'vibe'"
                  @click="referenceTab = 'vibe'"
                >
                  <Icon
                    name="palette"
                    :size="13"
                  />
                  <span>Vibe</span>
                  <span
                    v-if="referenceDraft.vibes.length"
                    class="tab-badge"
                    >{{ referenceDraft.vibes.length }}</span
                  >
                </button>
              </div>
              <div
                :key="referenceTab"
                class="reference-panel-body"
              >
                <Img2ImgReference
                  v-if="referenceTab === 'img2img'"
                  :key="creationTabs.activeId"
                  :entry="referenceDraft.img2img"
                  :width="params.width"
                  :height="params.height"
                  :current="current"
                  :disabled="running"
                  @change="setCreationImg2Img"
                  @match-size="matchImg2ImgSize"
                />
                <VibeReferences
                  v-else-if="referenceTab === 'vibe'"
                  :key="creationTabs.activeId"
                  :entries="referenceDraft.vibes"
                  :version="version"
                  :current="current"
                  :disabled="running"
                  :conflict="!!referenceDraft.images.length"
                  allow-switch
                  @change="setCreationVibes"
                  @switch-model="switchReferenceModel"
                />
                <PreciseReferences
                  v-else
                  :key="creationTabs.activeId"
                  :images="referenceDraft.images"
                  :characters="promptState.characters"
                  :conflict="!!referenceDraft.vibes.length"
                  :model="version"
                  :current="current"
                  :disabled="running"
                  :count="gen.count"
                  @change="setCreationReferences"
                />
              </div>
            </template>
            <template v-else>
              <div class="field-head gen-params-head">
                <label class="field-label">生成参数</label>
                <button
                  class="btn ghost small ml-auto"
                  :disabled="savingRecipe"
                  title="保存当前提示词、模型和全部生成参数，无需先出图"
                  @click="saveRecipe"
                >
                  <Icon
                    name="star"
                    :size="14"
                  />收藏配置
                </button>
                <button
                  class="btn ghost small"
                  :disabled="running"
                  title="在收藏页挑选配置并载入"
                  @click="shellState.tab = 'favorites'"
                >
                  <Icon
                    name="star"
                    :size="14"
                  />载入收藏
                </button>
                <button
                  class="btn ghost small"
                  :disabled="running || isDefault"
                  title="步数、Guidance、采样器、画幅等全部恢复默认"
                  @click="resetDefaults"
                >
                  <Icon
                    name="reset"
                    :size="14"
                  />恢复默认
                </button>
              </div>
              <GenerationParameters
                prompt-presets-in-editor
                expanded-sizes
                :gen="gen"
                :params="params"
                :disabled="running"
                @change-gen="updateGenerationOptions"
                @change-params="updatePromptParameters"
              />
            </template>
          </div>
        </Transition>

        <CollectionPicker class="dock-collection" />
        <label
          class="retention-toggle dock-retention"
          title="自动留存生成图片，从下一批生效"
        >
          <input
            type="checkbox"
            aria-label="自动留存生成图片"
            :checked="!!settingsState.settings?.naiAutoSave"
            :disabled="retentionSaving"
            @change="toggleRetention"
          />
          <span>自动留存</span>
        </label>
        <span
          :class="['fee-status', feeStatus.tone]"
          :title="feeStatus.hint"
          >{{ feeStatus.text }}</span
        >
        <footer class="pane-foot">
          <div
            v-if="error"
            class="error-box"
          >
            <Icon
              name="warn"
              :size="16"
            />{{ error }}
          </div>
          <div class="row run-bar">
            <div class="run-actions">
              <RunButton
                :label="
                  referenceDraft.img2img
                    ? gen.count > 1
                      ? `图生图 ${gen.count} 张`
                      : '图生图'
                    : gen.count > 1
                      ? `生成 ${gen.count} 张`
                      : '生成'
                "
                :running="running"
                :stopping="cancelling"
                :disabled="inpaintBusy || imageState.generating"
                :title="
                  !isActive('compare') && !isActive('generate')
                    ? '生成当前提示词'
                    : `生成（${runKeyLabel}）`
                "
                stop-title="当前这张完成后停止（Esc）"
                @run="run"
                @stop="cancel"
              />
            </div>
          </div>
        </footer>
      </section>
    </Teleport>

    <section
      class="pane right scroll"
      :style="previewStyle"
    >
      <div
        v-if="running && !current"
        class="empty"
      >
        <Mascot
          mood="paint"
          motion="loop"
          :size="300"
        />
        <p>
          NovelAI 正在画<span class="dots"><i></i><i></i><i></i></span>
        </p>
      </div>
      <div
        v-else-if="!current && !gallery.length"
        class="empty"
      >
        <Mascot
          :mood="hasToken ? 'ready' : 'sleep'"
          motion="loop"
          :size="280"
        />
        <p v-if="hasToken">等待生成图片</p>
        <p v-else>请先配置 NovelAI 服务</p>
        <button
          v-if="!hasToken"
          class="btn primary"
          @click="shellState.tab = 'settings'"
        >
          <Icon
            name="settings"
            :size="16"
          />去设置
        </button>
      </div>

      <template v-else>
        <div>
          <p
            v-if="last?.stopped"
            class="muted small"
          >
            {{ last.stopped }} · {{ anlasOutcomeText(last) }}
          </p>

          <GenerationResult
            v-if="resultImage"
            :current="resultImage"
            :running="running"
            :inpaint-busy="inpaintBusy"
            :has-characters="!!promptState.characters.length"
            :pending-delete="pendingDelete"
            :deleting="deleting"
            :seed-fixed="seedFixed"
            :stale="currentIsStale"
            :fresh="!!resultImage && resultImage.name === freshImage"
            @seed="toggleSeed"
            @load-prompt="loadFromImage"
            @copy-image="copyImage"
            @reveal="reveal"
            @save="saveAs"
            @lightbox="lightbox = true"
            @retain="retain"
            @remove="remove"
            @inpaint="openInpaint"
            @positions="editImagePositions"
            @workspace="openImageWorkspace"
          />
          <div
            v-if="resultImage"
            class="preview-handle"
            role="separator"
            tabindex="0"
            aria-orientation="horizontal"
            aria-label="预览卡片高度"
            title="上下拖动调整预览高度，双击恢复默认"
            @pointerdown="startPreviewResize"
            @pointermove="movePreviewResize"
            @pointerup="endPreviewResize"
            @pointercancel="endPreviewResize"
            @dblclick="resetPreviewHeight"
            @keydown="keyPreviewResize"
          ></div>
        </div>
        <div
          v-if="gallery.length"
          class="group preview-gallery"
        >
          <div class="group-head gallery-head">
            <span class="group-badge nl"
              ><Icon
                name="image"
                :size="14"
            /></span>
            <h3>最近生成</h3>
            <ThemeSelect
              v-model="galleryCollection"
              :options="galleryCollections"
              aria-label="图片图集"
            />
            <ThemeSelect
              v-model="galleryFilter"
              :options="[
                { value: 'all', label: '全部状态' },
                { value: 'temporary', label: '临时未留存' },
                { value: 'saved', label: '已留存' },
              ]"
              aria-label="留存状态"
            />
            <span class="group-count">{{ visibleGallery.length }}</span>
            <button
              class="btn ghost small ml-auto"
              @click="openFolder"
            >
              <Icon
                name="folder"
                :size="14"
              />打开文件夹
            </button>
          </div>
          <p
            v-if="!visibleGallery.length"
            class="muted small"
          >
            当前筛选下没有图片
          </p>
          <TransitionGroup
            tag="div"
            name="gallery"
            class="gallery"
            @before-leave="detachLeaving"
          >
            <div
              v-for="(image, index) in visibleGallery"
              :key="image.name"
              :class="['thumb', { on: current?.name === image.name }]"
              :style="{ '--i': Math.min(index, 20) }"
              :title="fmtTime(image.createdAt)"
              @click="current = image"
            >
              <img
                v-fade-img
                :src="image.url"
                loading="lazy"
                alt=""
                draggable="false"
              />
              <div class="thumb-actions">
                <button
                  class="icon-btn sm"
                  title="载入提示词与参数"
                  aria-label="载入提示词与参数"
                  :disabled="running"
                  @click.stop="loadFromImage(image)"
                >
                  <Icon
                    name="import"
                    :size="14"
                  />
                </button>
                <button
                  class="icon-btn sm"
                  title="下载"
                  aria-label="下载"
                  @click.stop="saveAs(image)"
                >
                  <Icon
                    name="download"
                    :size="14"
                  />
                </button>
                <button
                  v-if="pendingDelete === image.name"
                  class="btn small danger-confirm"
                  :disabled="!!deleting"
                  title="再点一次移到回收站"
                  aria-label="确认删除"
                  @click.stop="remove(image)"
                >
                  确认删除
                </button>
                <button
                  v-else
                  class="icon-btn sm"
                  :disabled="!!deleting || image.storage === 'workspace'"
                  aria-label="删除"
                  @click.stop="remove(image)"
                >
                  <Icon
                    name="trash"
                    :size="14"
                  />
                </button>
              </div>
            </div>
          </TransitionGroup>
          <button
            class="gallery-more"
            @click="openGalleryManager"
          >
            {{
              eligibleGallery.length > visibleGallery.length
                ? `更早的图片在图集管理 · 共 ${eligibleGallery.length} 张`
                : '在图集管理查看全部图片'
            }}<Icon
              name="chevron"
              :size="12"
            />
          </button>
        </div>
      </template>
    </section>

    <ImageViewer
      v-if="lightbox && current"
      :image="current"
      :images="visibleGallery"
      :can-previous="galleryIndex > 0"
      :can-next="galleryIndex >= 0 && galleryIndex < visibleGallery.length - 1"
      :can-delete="current.storage !== 'workspace'"
      :confirm-delete="pendingDelete === current.name"
      :deleting="!!deleting"
      @select="current = $event"
      @close="lightbox = false"
      @previous="changeImage(-1)"
      @next="changeImage(1)"
      @delete="remove(current)"
    />
    <PositionEditor
      v-if="posEditing"
      @close="posEditing = false"
    />
    <InpaintEditor
      v-if="inpaintSource"
      ref="inpaintEditor"
      :image="inpaintSource"
      :params="{ ...gen, ...params, ...referenceParams }"
      @close="inpaintSource = null"
      @busy="inpaintBusy = $event"
      @generated="onInpaintGenerated"
    />
  </div>
</template>

<style scoped>
/*
 * 预览窗口固定高度（随软件窗口高度变化，切换图片时不变）：
 * 横图、竖图都在框内完整居中显示，切图时下方缩略图不会被顶上顶下。点击仍可打开大图查看器。
 */
.pane.right :deep(.viewer-stage) {
  height: clamp(240px, var(--preview-stage-height, clamp(320px, 58vh, 760px)), 90vh);
  min-height: 0;
  container-type: size;
}

.pane.right :deep(.viewer-stage img) {
  max-height: calc(100cqh - 28px);
}

/* 预览卡片下方的高度分隔条 */
.preview-handle {
  position: relative;
  height: 12px;
  margin-top: 2px;
  outline: none;
  cursor: row-resize;
  touch-action: none;
}

.preview-handle::after {
  content: '';
  position: absolute;
  top: 4px;
  left: 50%;
  width: 44px;
  height: 3px;
  margin-left: -22px;
  border-radius: 999px;
  background: var(--line2);
  transition:
    background-color var(--dur-fast) var(--ease-out),
    width var(--dur-fast) var(--ease-out),
    margin var(--dur-fast) var(--ease-out);
}

.preview-handle:hover::after,
.preview-handle:focus-visible::after {
  width: 64px;
  margin-left: -32px;
  background: var(--pink);
}

/* 往下滚动缩略图时，标题栏固定在顶部 */
.preview-gallery > .gallery-head {
  position: sticky;
  top: 0;
  z-index: 2;
  margin-bottom: 4px;
  padding-bottom: 8px;
  background: var(--bg);
}

.gallery-more {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  margin-top: 16px;
  padding: 10px;
  border: 1px dashed var(--line2);
  border-radius: 10px;
  color: var(--text2);
  font-size: 12px;
  transition:
    color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out);
}

.gallery-more:hover {
  border-color: var(--pink-line);
  color: var(--pink-deep);
}

.pane.left.creation-generation {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(46px, 1fr) auto minmax(min-content, max-content) auto;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: var(--bg);
  overflow: visible;
}

.creation-generation .pane-foot {
  container-type: normal;
  min-width: 0;
  grid-column: 5;
  grid-row: 1;
  border-top: 0;
  padding: 0;
  background: transparent;
}

.generation-tool-buttons {
  display: flex;
  align-items: center;
  gap: 4px;
}

.creation-parameters-toggle {
  width: 30px;
  height: 30px;
}

.creation-parameters-toggle.active {
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.reference-trigger {
  height: 30px;
  padding: 0 10px;
  gap: 5px;
  font-size: 12px;
  color: var(--text2);
}

.reference-trigger.has-refs {
  border-color: var(--pink-line);
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.reference-trigger.has-refs:hover:not(:disabled) {
  background: color-mix(in srgb, var(--pink-soft) 72%, var(--pink-line));
}

.reference-trigger.active {
  border-color: var(--pink);
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.ref-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--pink);
  color: #fff;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  animation: pop var(--dur-base) var(--ease-out);
}

.reference-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.reference-tabs button {
  min-height: 28px;
  padding: 4px 6px;
  line-height: 18px;
}

.tab-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--pink-soft);
  color: var(--pink-deep);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.reference-tabs button.on .tab-badge {
  background: var(--pink);
  color: #fff;
}

.reference-panel-body {
  animation: view-in var(--dur-base) var(--ease-out);
}

.creation-generation .pane-foot .btn.accent {
  min-width: 86px;
  min-height: 34px;
  padding: 3px 10px;
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.2;
  box-shadow: none;
  gap: 8px;
}

.creation-generation > .fee-status {
  grid-column: 4;
  grid-row: 1;
  justify-self: end;
  padding: 3px 5px;
  border-radius: 5px;
  background: var(--panel);
  color: var(--text2);
  text-align: end;
  font-size: 10px;
  font-weight: 400;
  transition:
    color var(--dur-base) var(--ease-out),
    background-color var(--dur-base) var(--ease-out);
}

.creation-generation > .fee-status.bad {
  color: var(--bad);
}

.creation-generation .generation-settings-popover {
  --popover-width: 520px;

  position: absolute;
  bottom: calc(100% + 8px);
  left: 10px;
  width: min(var(--popover-width), calc(100cqw - 20px));
  z-index: 1;
  max-height: min(65vh, calc(100vh - 180px));
  overflow: auto;
  overscroll-behavior: contain;
  padding: 16px;
  border: 1px solid var(--line2);
  border-radius: 14px;
  background: var(--bg);
  box-shadow: 0 8px 32px #0000001f;
  transform-origin: bottom left;
}

.creation-generation .reference-popover {
  --popover-width: 560px;
}

.generation-settings-popover :deep(.gen-params) {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 175px), 1fr));
}

.generation-settings-popover :deep(.gen-advanced > .gen-params) {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 130px), 1fr));
}

.generation-settings-popover .gen-params-head {
  flex-wrap: wrap;
}

.retention-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text2);
  white-space: nowrap;
  cursor: pointer;
}

.retention-toggle input {
  margin: 0;
  accent-color: var(--pink);
}

.dock-retention {
  grid-column: 3;
  grid-row: 1;
  gap: 5px;
  font-size: 11px;
}

.dock-collection {
  grid-column: 2;
  grid-row: 1;
  width: 100%;
  min-width: 0;
  max-width: 160px;
}

.dock-collection :deep(.theme-select) {
  width: 100%;
  min-width: 0;
  padding: 0 8px;
  gap: 4px;
  font-size: 11px;
  height: 30px;
}

.gallery-head {
  flex-wrap: wrap;
}

.gallery-head :deep(.theme-select) {
  min-width: 0;
  max-width: 170px;
}
</style>
