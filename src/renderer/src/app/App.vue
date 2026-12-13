<script setup lang="ts">
import ModelSessionBadge from './ModelSessionBadge.vue'
import { activeModalDialog, topShortcutOverlay } from '../shared/lib/overlay-guard'
import { vSegIndicator } from '../shared/lib/seg-indicator'
import { useDesktopSession } from './desktop/use-desktop-session'
import {
  imageState,
  referenceDraft,
  setCreationImg2Img,
  setCreationReferences,
  setCreationVibes,
} from '../features/generation/public'
import { MAX_REFERENCES } from '@shared/generation/references'
import { MAX_VIBES } from '@shared/generation/vibes'
import ConfirmDialog from '../shared/ui/ConfirmDialog.vue'
import { isMac } from '../shared/lib/shortcuts'
import type { CanvasWindowAction } from '@shared/contracts/api'
import type { ConfirmationRequest } from '@shared/contracts/confirmation'

import { reportError } from '../shared/lib/notifications'
import { settingsState } from '../features/settings/state'
import { tagState } from '../features/tags/state'
import { shellState } from '../shared/state/shell'
import {
  computed,
  defineComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  provide,
  ref,
  watch,
  type ComponentPublicInstance,
} from 'vue'
import { DEFAULT_COLLECTION } from '@shared/images/collections'
import {
  collections,
  galleryCollection,
  refreshCollections,
} from '../features/gallery/collections-state'
import ImageIntakeDialog from './components/ImageIntakeDialog.vue'
import { useImageIntake, type ImageUse } from './use-image-intake'
import { refreshDb } from '../features/tags/state'
import { loadSkills } from '../features/skills/state'
import { saveSettings, checkUpdate, dismissUpdate, receiveUpdate } from '../features/settings/state'
import {
  importImagePrompt,
  flushWorkspace,
  refreshSnippets,
} from '../features/prompts/public/import-export'
import { refreshFavorites } from '../features/favorites/public'
import {
  creationTabs,
  openTabForLoad,
  tabsBlocker,
  tabModelVersion,
  setCreationModel,
  syncTabModel,
} from '../features/creation/public/navigation'
import { cleanErr } from '../shared/lib/format'
import { toast, runToastAction } from '../shared/lib/notifications'
import { type Tab } from '../shared/state/shell'
import { CompareView, AiView, PreviewView } from '../features/prompts/public/views'
import { promptState } from '../features/prompts/public/draft'
import { CreationLayout } from '../features/creation/public/views'
import TagSearchPopover from '../features/tags/TagSearchPopover.vue'
import GenerateView from '../features/generation/GenerateView.vue'
import GalleryView from '../features/gallery/GalleryView.vue'
import CommunityView from './components/CommunityView.vue'
import FavoritesView from '../features/favorites/FavoritesView.vue'
import ReverseView from '../features/reverse/ReverseView.vue'
import { useArtistWorkspace } from '../features/artists/public/studio'
import { ArtistStudio } from '../features/artists/public/views'
import SubscriptionStatus from '../features/generation/components/SubscriptionStatus.vue'
import WorkspacesView from '../features/workspace/WorkspacesView.vue'
import SettingsView from '../features/settings/SettingsView.vue'
import Icon from '../shared/ui/Icon.vue'
import Mascot from '../shared/ui/Mascot.vue'
import SkillPicker from '../features/skills/components/SkillPicker.vue'
import type { IconName } from '../shared/ui/icons'
import type { NaiVersion } from '@shared/generation/types'
import TaskCenter from './components/TaskCenter.vue'
import UpdateAction from '../features/settings/components/UpdateAction.vue'
import { prepareUpdateKey, updateLabel } from '../features/settings/updates'
import { activeTask, connectTasks, cancelTask } from '../shared/state/tasks'

const confirmations = ref<ConfirmationRequest[]>([])
const confirmation = computed(() => confirmations.value[0])
const offConfirmations = window.api.onConfirmations((requests) => {
  confirmations.value = requests
})
onBeforeUnmount(offConfirmations)
function replyConfirmation(approved: boolean) {
  if (confirmation.value) {
    void window.api.replyConfirmation(confirmation.value.id, approved).catch(reportError)
  }
}

/**
 * 侧栏统一用四字「对象 + 动作」名称：先查词，再写提示词并试图，从图片反推，围绕一张图精修；
 * 图集、收藏、设置是工具。
 */
const tabs: { key: Tab; label: string; icon: IconName; desc: string; tool?: boolean }[] = [
  {
    key: 'creation',
    label: '生图创作',
    icon: 'generate',
    desc: '在同一页编辑提示词，检查词条、智能优化、推测画面并生成图片',
  },
  {
    key: 'artists',
    label: '画师调试',
    icon: 'brush',
    desc: '编辑画师串，固定内容和种子，对比每次调整的实际效果',
  },
  {
    key: 'reverse',
    label: '图片反推',
    icon: 'reverse',
    desc: '本机识别标签和画师候选，完整反推会将参考图交给当前识图模型',
  },
  {
    key: 'workspace',
    label: '图片精修',
    icon: 'refine',
    desc: '围绕一张图持续讨论、局部重绘和修图，保留每个版本',
  },
  {
    key: 'gallery',
    label: '图集管理',
    icon: 'album',
    desc: '按图集整理、查看和复用生成图片',
    tool: true,
  },
  {
    key: 'favorites',
    label: '收藏管理',
    icon: 'star',
    desc: '查看收藏图片与生成记录，按需载入提示词',
    tool: true,
  },
  {
    key: 'community',
    label: '官方社区',
    icon: 'globe',
    desc: '右键点击作品图片，选择「导入到提示词」',
    tool: true,
  },
  {
    key: 'settings',
    label: '应用设置',
    icon: 'settings',
    desc: '词库、AI 服务与软件设置',
    tool: true,
  },
]
const current = computed(() => tabs.find((tab) => tab.key === shellState.tab) ?? tabs[0])
const tagSearchOpen = ref(false)
const creationPanel = ref<Tab>('compare')
const creationActive = computed(() => shellState.tab === 'creation')
/**
 * 词条检查、智能优化、画面推测、图片预览只在生图创作里提供。
 * 其他页面、任务中心或 MCP 仍可能跳到这些旧页签名称：统一转为生图创作的对应分页。
 */
const CREATION_PANELS: Tab[] = ['compare', 'ai', 'preview', 'generate']
watch(
  () => shellState.tab,
  (tab, previous) => {
    if (tab === 'search') {
      tagSearchOpen.value = true
      shellState.tab =
        previous && previous !== 'search' && !CREATION_PANELS.includes(previous)
          ? previous
          : 'creation'
      return
    }
    if (CREATION_PANELS.includes(tab)) {
      creationPanel.value = tab
      shellState.tab = 'creation'
    }
  },
  { flush: 'sync', immediate: true },
)
function navigateCreation(tab: Tab) {
  shellState.tab = tab
}
const activePage = computed(() => (creationActive.value ? creationPanel.value : shellState.tab))
const mountedPages = ref(new Set<Tab>())
// The generator also owns the toolbar and shortcuts visible on the other creation panels.
const generationControlsMounted = computed(() =>
  CREATION_PANELS.some((panel) => mountedPages.value.has(panel)),
)
watch(
  activePage,
  (page) => {
    mountedPages.value.add(page)
  },
  { immediate: true },
)
const development = ref(false)
const cleanup = ref({ pending: 0, message: '' })
const cleanupBusy = ref(false)
async function retryCleanup() {
  cleanupBusy.value = true
  try {
    cleanup.value = await window.api.imagesCleanupRetry()
    if (!cleanup.value.message) {
      toast('上次运行的临时文件已清理')
    }
  } catch (error) {
    cleanup.value.message = `清理未完成：${cleanErr(error)}`
  } finally {
    cleanupBusy.value = false
  }
}
let offProgress: (() => void) | undefined
let offTasks: (() => void) | undefined
let offUpdate: (() => void) | undefined
let offSkills: (() => void) | undefined
let offLibrary: (() => void)[] = []
let updateTimer: ReturnType<typeof setTimeout> | undefined
let appAlive = true
const workspaceView = ref<InstanceType<typeof WorkspacesView>>()
const settingsView = ref<InstanceType<typeof SettingsView>>()
const reverseView = ref<InstanceType<typeof ReverseView>>()
const generateView = ref<InstanceType<typeof GenerateView>>()
const aiView = ref<InstanceType<typeof AiView>>()
const contentEl = ref<HTMLElement>()

function openTagDownloads() {
  settingsState.settingsAnchor = 'tag-download'
  shellState.tab = 'settings'
}

function handleTagSearchShortcut(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.shiftKey ||
    !(isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) ||
    event.key.toLowerCase() !== 'k'
  ) {
    return
  }
  if (frontend.value?.status === 'running' || activeModalDialog()) {
    return
  }
  event.preventDefault()
  tagSearchOpen.value = !tagSearchOpen.value
}
onMounted(() => window.addEventListener('keydown', handleTagSearchShortcut))
onBeforeUnmount(() => window.removeEventListener('keydown', handleTagSearchShortcut))

// Desktop commands can inspect the workspace before navigation, or open a project by id
// before changing tabs. Only commands that need the editor should mount its actual view.
async function requireWorkspace() {
  mountedPages.value.add('workspace')
  await nextTick()
  if (!workspaceView.value) {
    throw new Error('精修页尚未就绪')
  }
  return workspaceView.value
}
const WorkspacePage = defineComponent({
  setup() {
    const actions = {
      desktopState: () => workspaceView.value?.desktopState() ?? null,
      creationState: () => workspaceView.value?.creationState(),
      isCreating: () => workspaceView.value?.isCreating() ?? false,
      agentOpen: async (id) => (await requireWorkspace()).agentOpen(id),
      frontendAction: async (request, context) =>
        (await requireWorkspace()).frontendAction(request, context),
      beginRemote: async (id, lease) => workspaceView.value?.beginRemote(id, lease),
      endRemote: async (id, lease) => workspaceView.value?.endRemote(id, lease),
      prepareUpdate: async () => (await workspaceView.value?.prepareUpdate()) ?? true,
      stageImageToImage: async (image) => (await requireWorkspace()).stageImageToImage(image),
      importDroppedImage: async (file) => (await requireWorkspace()).importDroppedImage(file),
    } satisfies Omit<InstanceType<typeof WorkspacesView>, keyof ComponentPublicInstance>
    return actions
  },
  render() {
    return this.$slots.default?.()
  },
})
const workspacePage = ref<InstanceType<typeof WorkspacePage>>()
function runWindowAction(action: CanvasWindowAction) {
  if (typeof window.api.windowAction === 'function') {
    window.api.windowAction(action).catch(reportError)
  } else if (action === 'close') {
    window.close()
  }
}

function openCanvasWindow() {
  void window.api.openCanvasWindow().catch(reportError)
}

/** 侧栏选中项的白色高亮块：切换页面时滑到新位置，而不是瞬间跳过去 */
const navEl = ref<HTMLElement>()
const sidebarExpanded = ref(false)
const navMark = ref({ y: 0, height: 0, visible: false, animate: false })
function placeNavMark() {
  const active = navEl.value?.querySelector<HTMLElement>('.nav-item.active')
  if (!active) {
    navMark.value = { ...navMark.value, visible: false }
    return
  }
  navMark.value = {
    y: active.offsetTop,
    height: active.offsetHeight,
    visible: true,
    // 首次定位不播放滑动
    animate: navMark.value.visible,
  }
}
watch(() => shellState.tab, placeNavMark, { flush: 'post' })
let navObserver: ResizeObserver | undefined
onMounted(() => {
  placeNavMark()
  navObserver = new ResizeObserver(() => {
    navMark.value.animate = false
    placeNavMark()
  })
  if (navEl.value) {
    navObserver.observe(navEl.value)
  }
})
onBeforeUnmount(() => navObserver?.disconnect())

// Let Chromium deliver cancel to the front native confirmation, ahead of window-level Esc handlers.
function guardConfirmationEscape(event: KeyboardEvent) {
  if (
    event.key === 'Escape' &&
    !event.isComposing &&
    topShortcutOverlay()?.matches('dialog:modal[role="alertdialog"]')
  ) {
    event.stopImmediatePropagation()
  }
}
onMounted(() => window.addEventListener('keydown', guardConfirmationEscape, true))
onBeforeUnmount(() => window.removeEventListener('keydown', guardConfirmationEscape, true))

const toastBottom = ref(28)
const toastHost = ref<HTMLElement | 'body'>('body')
const toastElement = ref<HTMLElement>()
watch(
  () => !!shellState.toast,
  (visible, _, onCleanup) => {
    if (!visible) {
      return
    }
    function placeToast() {
      // showModal 的顶层和 inert 边界都不能用 z-index 跨过。
      const modal = activeModalDialog()
      toastHost.value = modal ?? 'body'
      const viewer = document.querySelector('.image-viewer')
      const surface = modal ?? viewer ?? document
      let bottom = 28
      for (const bar of surface.querySelectorAll('[data-toast-avoid]')) {
        const rect = bar.getBoundingClientRect()
        if (rect.height && (viewer?.contains(bar) || rect.bottom >= innerHeight - 4)) {
          bottom = Math.max(bottom, Math.round(innerHeight - rect.top + 12))
        }
      }
      toastBottom.value = bottom
    }
    placeToast()
    const observer = new MutationObserver(placeToast)
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open'],
    })
    window.addEventListener('resize', placeToast)
    onCleanup(() => {
      observer.disconnect()
      window.removeEventListener('resize', placeToast)
    })
  },
)
watch(
  [toastElement, toastHost],
  ([element, host]) => {
    if (element && host !== 'body' && !element.matches(':popover-open')) {
      element.showPopover()
    }
  },
  { flush: 'post' },
)

/** 切页方向：在新视图显示前写入，page-in 动画据此从下方或上方滑入 */
const PAGE_ENTER_OFFSET_PX = 6
/** 生图创作的各分页（检查、优化、推测、预览）在侧栏里同属「生图创作」 */
const SAME_PAGE_OFFSET_PX = 4
function navIndex(tab: Tab): number {
  const key = CREATION_PANELS.includes(tab) ? 'creation' : tab
  return tabs.findIndex((item) => item.key === key)
}
watch(
  () => shellState.tab,
  (next, previous) => {
    const nextIndex = navIndex(next)
    const previousIndex = navIndex(previous)
    let offset = SAME_PAGE_OFFSET_PX
    if (nextIndex > previousIndex) {
      offset = PAGE_ENTER_OFFSET_PX
    } else if (nextIndex < previousIndex) {
      offset = -PAGE_ENTER_OFFSET_PX
    }
    contentEl.value?.style.setProperty('--page-enter-y', `${offset}px`)
  },
  { flush: 'pre' },
)

/**
 * 视图用 v-show 切换，重新显示时其中所有 CSS 进场动画都会重播（卡片依次弹出等）。
 * 切换页面只保留视图自身的淡入（view-in），其余有限次的进场动画直接结束；
 * 之后新出现的元素（新结果、新列表项）仍按原样播放进场动画。
 */
watch(
  () => shellState.tab,
  () => {
    for (const animation of contentEl.value?.getAnimations({ subtree: true }) ?? []) {
      if (
        animation instanceof CSSAnimation &&
        animation.animationName !== 'view-in' &&
        animation.animationName !== 'page-in' &&
        animation.effect?.getComputedTiming().iterations !== Infinity
      ) {
        animation.finish()
      }
    }
  },
  { flush: 'post' },
)
const {
  frontend,
  agentTask,
  agentOperating,
  agentStage,
  showAgentResult,
  stopFrontend,
  connectDesktop,
  markDesktopReady,
} = useDesktopSession({
  settingsView,
  confirmation,
  creationPanel,
  workspaceView: workspacePage,
  generateView,
  aiView,
  reverseView,
})

provide(prepareUpdateKey, async () => {
  await nextTick()
  reverseView.value?.prepareUpdate()
  settingsView.value?.prepareUpdate()
  generateView.value?.prepareUpdate()
  if ((await workspacePage.value?.prepareUpdate()) === false) {
    throw new Error('请先保存或完成图片精修中的编辑，再重启更新')
  }
  flushWorkspace()
})
onBeforeUnmount(() => {
  appAlive = false
  offProgress?.()
  offTasks?.()
  offUpdate?.()
  offSkills?.()
  offLibrary.forEach((off) => off())
  clearTimeout(updateTimer)
})

onMounted(async () => {
  void window.api
    .mcpInfo()
    .then((info) => {
      development.value = info?.runtime?.mode === 'development'
    })
    .catch(() => {})
  void window.api
    .imagesCleanupStatus()
    .then((value) => {
      cleanup.value = value
    })
    .catch(() => {})
  offTasks = connectTasks()
  offSkills = window.api.onSkillsChanged(() => {
    void loadSkills().catch((candidate) => toast(cleanErr(candidate)))
  })
  // Agent 改了收藏、提示词片段或设置时同步刷新
  offLibrary = [
    window.api.onFavoritesChanged(() => {
      void refreshFavorites().catch((candidate) => toast(cleanErr(candidate)))
    }),
    window.api.onSnippetsChanged(() => {
      void refreshSnippets().catch((candidate) => toast(cleanErr(candidate)))
    }),
    window.api.onSettingsChanged?.((next) => {
      settingsState.settings = next
    }) ?? (() => {}),
  ]
  connectDesktop()
  offUpdate = window.api.onUpdate(receiveUpdate)
  void window.api
    .updateState()
    .then(receiveUpdate)
    .catch(() => {})
  const settings = await window.api.getSettings()
  if (!appAlive) {
    return
  }
  settingsState.settings = settings
  await refreshDb()
  if (!appAlive) {
    return
  }
  offProgress = window.api.onProgress((progress) => {
    tagState.progress = progress
    if (progress.stage === 'done' || progress.stage === 'error') {
      refreshDb().catch(reportError)
    }
  })
  if (!tagState.db?.loaded) {
    shellState.tab = 'settings'
  }
  markDesktopReady()
  // 启动后再查；检查与下载都在后台，不影响编辑。
  updateTimer = setTimeout(() => void checkUpdate().catch(reportError), 3000)
})

const artistWorkspace = useArtistWorkspace()
const switchingVersion = ref(false)
const generationRunning = computed(
  () =>
    !!(
      imageState.generating ||
      activeTask('generate') ||
      activeTask('page-generate') ||
      activeTask('inpaint')
    ),
)
const modelHint = computed(() =>
  creationActive.value || shellState.tab === 'artists' ? '切换当前标签模型' : '默认目标模型',
)
const vibeLocked = computed(() => creationActive.value && !!referenceDraft.vibes.length)
watch(
  [() => shellState.tab, () => !!settingsState.settings, generationRunning],
  ([page, ready, running]) => {
    if (!ready || running) {
      return
    }
    if (page === 'creation') {
      syncTabModel(tabModelVersion(creationTabs.activeId)).catch(reportError)
    } else if (page === 'artists') {
      syncTabModel(artistWorkspace.version.value).catch(reportError)
    }
  },
  { immediate: true },
)

async function setVersion(modelVersion: NaiVersion) {
  if (
    switchingVersion.value ||
    generationRunning.value ||
    (vibeLocked.value && modelVersion === 'v5') ||
    settingsState.settings?.naiVersion === modelVersion
  ) {
    return
  }
  switchingVersion.value = true
  try {
    if (creationActive.value) {
      await setCreationModel(modelVersion)
    } else if (shellState.tab === 'artists') {
      await artistWorkspace.setModel(modelVersion)
    } else {
      await syncTabModel(modelVersion)
    }
    toast(`已切换至 NovelAI ${modelVersion.toUpperCase()}`)
  } catch (error) {
    reportError(error)
  } finally {
    switchingVersion.value = false
  }
}

async function prepareReferenceCleanup() {
  if (
    frontend.value?.status === 'running' ||
    (await workspacePage.value?.prepareUpdate()) === false
  ) {
    throw new Error('请先完成当前工作台编辑或任务，再回收参考素材')
  }
  generateView.value?.prepareUpdate()
}

const {
  dragging: imageDragging,
  image: incomingImage,
  busy: imageIntakeBusy,
  error: imageIntakeError,
  close: closeImageIntake,
  choose: chooseImageUse,
  onDragOver,
  onDragLeave,
  onDrop,
} = useImageIntake({
  blocked: () => frontend.value?.status === 'running',
  onOpen: () => void refreshCollections().catch(reportError),
  decode: async (record) => {
    if (!openTabForLoad()) {
      throw new Error('当前无法载入配置，请完成手头操作或关闭一个创作标签')
    }
    await importImagePrompt(record, '已读取生成记录')
    shellState.tab = 'creation'
  },
  reverse: (file) => {
    if (!reverseView.value) {
      throw new Error('反推页尚未就绪')
    }
    reverseView.value.loadDroppedImage(file)
    shellState.tab = 'reverse'
  },
  workspace: async (file) => {
    const view = await requireWorkspace()
    await view.importDroppedImage(file)
    shellState.tab = 'workspace'
    toast('已创建精修项目')
  },
  img2img: async (file) => {
    const tabId = creationTabs.activeId
    function checkTarget() {
      const blocked = tabsBlocker()
      if (blocked || tabId !== creationTabs.activeId) {
        throw new Error(blocked || '创作标签已切换，请重新选择底图')
      }
    }
    checkTarget()
    const imageName = await window.api.naiImportReference(new Uint8Array(await file.arrayBuffer()))
    checkTarget()
    setCreationImg2Img({
      imageName,
      strength: referenceDraft.img2img?.strength ?? 0.7,
      noise: referenceDraft.img2img?.noise ?? 0.2,
    })
    shellState.tab = 'generate'
    await nextTick()
    generateView.value?.openReferenceTab('img2img')
    toast('已设为图生图底图，调整强度与噪声后可直接生成')
  },
  reference: async (file, mode) => {
    const tabId = creationTabs.activeId
    function checkTarget() {
      const blocked = tabsBlocker()
      if (blocked || tabId !== creationTabs.activeId) {
        throw new Error(blocked || '创作标签已切换，请重新选择参考图')
      }
      if (referenceDraft.vibes.length) {
        throw new Error('请先移除当前标签的 Vibe，或在新标签中添加精确参考')
      }
      if (referenceDraft.images.length >= MAX_REFERENCES) {
        throw new Error(`当前标签已达本应用 ${MAX_REFERENCES} 张精确参考上限`)
      }
    }
    checkTarget()
    const imageName = await window.api.naiImportReference(new Uint8Array(await file.arrayBuffer()))
    checkTarget()
    if (referenceDraft.images.some((image) => image.imageName === imageName)) {
      throw new Error('这张图已在当前标签的精确参考中')
    }
    setCreationReferences([...referenceDraft.images, { imageName, mode, strength: 1, fidelity: 1 }])
    shellState.tab = 'generate'
    await nextTick()
    generateView.value?.openReferenceTab('precise')
    toast('已添加到当前标签的精确参考')
  },
  vibe: async (file) => {
    const tabId = creationTabs.activeId
    function checkTarget() {
      const blocked = tabsBlocker()
      if (blocked || tabId !== creationTabs.activeId) {
        throw new Error(blocked || '创作标签已切换，请重新添加 Vibe')
      }
      if (referenceDraft.images.length) {
        throw new Error('请先移除当前标签的精确参考，或在新标签中添加 Vibe')
      }
      if (referenceDraft.vibes.length >= MAX_VIBES) {
        throw new Error('当前标签最多可添加 16 张 Vibe')
      }
    }
    checkTarget()
    const imageName = await window.api.naiImportReference(new Uint8Array(await file.arrayBuffer()))
    checkTarget()
    if (referenceDraft.vibes.some((entry) => entry.imageName === imageName)) {
      throw new Error('这张图已经加入当前标签的 Vibe')
    }
    if (settingsState.settings?.naiVersion !== 'v4.5') {
      await saveSettings({ naiVersion: 'v4.5' })
    }
    checkTarget()
    setCreationVibes([...referenceDraft.vibes, { imageName, information: 1, strength: 0.6 }])
    shellState.tab = 'generate'
    await nextTick()
    generateView.value?.openReferenceTab('vibe')
    toast('已添加 Vibe，可在参考图面板编码')
  },
  gallery: async (file, collection) => {
    const saved = await window.api.imagesImport(
      new Uint8Array(await file.arrayBuffer()),
      collection,
    )
    toast('已保存到图库', {
      label: '在图库查看',
      run: () => {
        galleryCollection.value = saved.collectionId ?? DEFAULT_COLLECTION
        shellState.tab = 'gallery'
      },
    })
  },
})
async function chooseIncomingImage(action: ImageUse, choice?: string) {
  if (action === 'reverse' && !reverseView.value) {
    mountedPages.value.add(action)
    await nextTick()
  }
  await chooseImageUse(action, choice)
}
</script>

<template>
  <ConfirmDialog
    v-if="confirmation"
    :key="confirmation.id"
    :title="confirmation.title"
    :message="
      confirmation.cost
        ? confirmation.message
        : [confirmation.message, confirmation.detail].filter(Boolean).join('\n\n')
    "
    :cost="confirmation.cost"
    :confirm-label="confirmation.confirmLabel"
    @confirm="replyConfirmation(true)"
    @cancel="replyConfirmation(false)"
  />
  <ImageIntakeDialog
    v-if="incomingImage"
    :file-name="incomingImage.file.name"
    :image-url="incomingImage.url"
    :width="incomingImage.width"
    :height="incomingImage.height"
    :metadata="incomingImage.metadata"
    :image-source-kind="incomingImage.record?.imageSourceKind"
    :busy="imageIntakeBusy"
    :error="imageIntakeError"
    :collections="collections"
    :default-collection-id="DEFAULT_COLLECTION"
    :model="settingsState.settings?.naiVersion ?? 'v4.5'"
    @choose="chooseIncomingImage"
    @cancel="closeImageIntake"
  />
  <div
    class="layout"
    :class="{ 'layout-mac': isMac }"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <aside
      id="main-sidebar"
      class="sidebar"
      :class="{ expanded: sidebarExpanded }"
      :inert="frontend?.status === 'running'"
    >
      <div class="brand">
        <button
          class="icon-btn sidebar-toggle"
          aria-controls="main-sidebar"
          :aria-expanded="sidebarExpanded"
          :aria-label="sidebarExpanded ? '收起侧栏' : '展开侧栏'"
          :title="sidebarExpanded ? '收起侧栏' : '展开侧栏'"
          @click="sidebarExpanded = !sidebarExpanded"
        >
          <Icon name="panel" />
        </button>
        <Mascot
          mood="avatar"
          :size="46"
          class="brand-avatar"
        />
        <div>
          <div class="brand-name">Novel<b>Prompt</b></div>
          <div class="brand-sub">
            {{ development ? '开发版 · 独立数据' : 'NovelAI 创作工作台' }}
          </div>
        </div>
      </div>

      <nav
        ref="navEl"
        :class="{ sliding: navMark.visible }"
      >
        <span
          class="nav-mark"
          :class="{ animate: navMark.animate }"
          :style="{
            opacity: navMark.visible ? 1 : 0,
            transform: `translateY(${navMark.y}px)`,
            height: `${navMark.height}px`,
          }"
          aria-hidden="true"
        ></span>
        <template
          v-for="(t, index) in tabs"
          :key="t.key"
        >
          <div
            v-if="t.tool && !tabs[index - 1]?.tool"
            class="nav-sep"
          ></div>
          <button
            :class="['nav-item', { active: shellState.tab === t.key }]"
            :aria-label="t.label"
            :title="t.label"
            @click="shellState.tab = t.key"
          >
            <Icon :name="t.icon" />
            <span class="nav-label">{{ t.label }}</span>
          </button>
        </template>
      </nav>

      <div class="side-bottom">
        <div
          v-if="settingsState.update?.newer && !settingsState.updateDismissed"
          class="update-card"
        >
          <div class="update-head">
            <Icon
              name="download"
              :size="14"
            />
            <b>{{ updateLabel(settingsState.update) }}</b>
          </div>
          <div class="update-actions">
            <UpdateAction />
            <button
              class="btn ghost small"
              @click="dismissUpdate"
            >
              忽略
            </button>
          </div>
        </div>
        <TagSearchPopover
          v-model:open="tagSearchOpen"
          @open-tag-downloads="openTagDownloads"
        />
        <SkillPicker v-if="settingsState.settings" />
        <SubscriptionStatus v-if="settingsState.settings" />
      </div>
    </aside>

    <main class="main">
      <header class="topbar">
        <span class="topbar-title sr-only">{{ current.label }}</span>
        <div
          id="app-topbar-tabs"
          class="topbar-tabs-host"
          :inert="frontend?.status === 'running'"
        >
          <span
            v-if="shellState.tab === 'community'"
            class="community-import-hint"
            :class="{ pending: shellState.communityImportStatus }"
            role="status"
          >
            <Icon
              :name="shellState.communityImportStatus ? 'refresh' : 'pointer'"
              :class="{ 'spin-slow': shellState.communityImportStatus }"
              :size="15"
              aria-hidden="true"
            />
            {{ shellState.communityImportStatus || current.desc }}
          </span>
        </div>
        <div
          class="topbar-drag-area"
          aria-hidden="true"
        />
        <div class="topbar-end">
          <ModelSessionBadge />
          <div
            class="agent-status-slot"
            aria-live="polite"
          >
            <Transition
              name="status-pill"
              mode="out-in"
            >
              <div
                v-if="agentOperating"
                class="agent-operating"
                role="status"
                :title="agentStage"
              >
                <Icon
                  name="agent"
                  :size="14"
                  class="spin-slow"
                /><b>外部 Agent 正在操作</b><span>{{ agentStage }}</span
                ><button
                  class="btn ghost small"
                  @click="
                    frontend?.status === 'running'
                      ? stopFrontend()
                      : agentTask && cancelTask(agentTask.id)
                  "
                >
                  停止
                </button>
              </div>
              <details
                v-else-if="frontend?.status === 'error'"
                class="agent-error"
              >
                <summary class="disclosure">Agent 操作未完成</summary>
                <div role="alert">
                  {{ frontend.stage
                  }}<button
                    class="btn ghost small"
                    @click="frontend = null"
                  >
                    关闭
                  </button>
                </div>
              </details>
              <span
                v-else-if="showAgentResult"
                class="muted small"
                role="status"
                >Agent 操作已完成</span
              >
            </Transition>
          </div>
          <button
            type="button"
            class="topbar-canvas-btn"
            aria-label="画布"
            @click="openCanvasWindow"
          >
            <Icon
              name="canvas"
              :size="14"
            />
            <span>画布</span>
          </button>
          <div
            v-if="settingsState.settings"
            v-seg-indicator
            class="topbar-model"
            role="group"
            :aria-label="modelHint"
            :title="modelHint"
          >
            <button
              v-for="model in ['v4.5', 'v5'] as const"
              :key="model"
              :aria-pressed="settingsState.settings.naiVersion === model"
              :title="vibeLocked && model === 'v5' ? 'Vibe 标签使用 V4.5' : modelHint"
              :disabled="
                switchingVersion ||
                generationRunning ||
                frontend?.status === 'running' ||
                (vibeLocked && model === 'v5')
              "
              @click="setVersion(model)"
            >
              {{ model.toUpperCase() }}
            </button>
          </div>
          <TaskCenter />
          <div
            v-if="!isMac"
            class="window-actions"
            role="group"
            aria-label="窗口操作"
          >
            <button
              type="button"
              title="最小化"
              aria-label="最小化"
              @click="runWindowAction('minimize')"
            >
              <Icon
                name="minus"
                :size="14"
              />
            </button>
            <button
              type="button"
              title="最大化 / 还原"
              aria-label="最大化 / 还原"
              @click="runWindowAction('toggle-maximized')"
            >
              <span
                class="window-maximize-glyph"
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              class="window-close"
              title="关闭窗口"
              aria-label="关闭窗口"
              @click="runWindowAction('close')"
            >
              <Icon
                name="x"
                :size="14"
              />
            </button>
          </div>
        </div>
      </header>
      <div
        v-if="cleanup.message"
        class="frontend-status"
        role="status"
      >
        <span>{{ cleanup.message }} 本次新生成的临时图片会保留到退出。</span
        ><button
          class="btn small"
          :disabled="cleanupBusy"
          @click="retryCleanup"
        >
          {{ cleanupBusy ? '正在清理' : '重试清理' }}
        </button>
      </div>
      <div
        ref="contentEl"
        class="content"
        :inert="frontend?.status === 'running'"
      >
        <CreationLayout
          :active="creationActive"
          :panel="creationPanel"
          @navigate="navigateCreation"
        >
          <CompareView
            v-if="mountedPages.has('compare')"
            v-show="activePage === 'compare'"
          />
          <AiView
            v-if="mountedPages.has('ai') || promptState.fragmentLocks.length"
            v-show="activePage === 'ai'"
            ref="aiView"
          />
          <PreviewView
            v-if="mountedPages.has('preview')"
            v-show="activePage === 'preview'"
          />
          <GenerateView
            v-if="generationControlsMounted"
            v-show="activePage === 'generate'"
            ref="generateView"
          />
        </CreationLayout>
        <ReverseView
          v-if="mountedPages.has('reverse')"
          v-show="shellState.tab === 'reverse'"
          ref="reverseView"
        />
        <ArtistStudio
          v-if="mountedPages.has('artists')"
          v-show="shellState.tab === 'artists'"
        />
        <WorkspacePage ref="workspacePage">
          <WorkspacesView
            v-if="mountedPages.has('workspace')"
            v-show="shellState.tab === 'workspace'"
            ref="workspaceView"
          />
        </WorkspacePage>
        <GalleryView
          v-if="mountedPages.has('gallery')"
          v-show="shellState.tab === 'gallery'"
          :prepare-reference-cleanup="prepareReferenceCleanup"
        />
        <FavoritesView
          v-if="mountedPages.has('favorites')"
          v-show="shellState.tab === 'favorites'"
        />
        <CommunityView
          v-if="mountedPages.has('community')"
          v-show="shellState.tab === 'community'"
        />
        <SettingsView
          v-if="mountedPages.has('settings')"
          v-show="shellState.tab === 'settings'"
          ref="settingsView"
        />
      </div>
    </main>

    <transition name="fade">
      <div
        v-if="imageDragging"
        class="drop-overlay"
      >
        <div class="drop-card">
          <Icon
            name="import"
            :size="30"
          />
          <b>松手选择图片用途</b>
        </div>
      </div>
    </transition>

    <Teleport :to="toastHost">
      <transition name="toast">
        <div
          v-if="shellState.toast"
          ref="toastElement"
          class="toast"
          :popover="toastHost === 'body' ? undefined : 'manual'"
          :style="{ bottom: `${toastBottom}px` }"
          role="status"
          aria-live="polite"
        >
          <Icon
            name="paw"
            :size="16"
          />
          <span>{{ shellState.toast }}</span>
          <button
            v-if="shellState.toastAction"
            class="toast-action"
            @click="runToastAction"
          >
            {{ shellState.toastAction.label }}
          </button>
        </div>
      </transition>
    </Teleport>
  </div>
</template>

<style scoped>
.community-import-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text2);
  font-size: 13px;
}

.community-import-hint.pending {
  color: var(--text);
  font-weight: 600;
}

.sidebar-toggle {
  display: none;
}

@media (width <= 960px) {
  .layout {
    padding-left: 64px;
  }

  .sidebar {
    position: absolute;
    inset: 0 auto 0 0;
    z-index: 10;
    width: 64px;
    padding-inline: 6px;
  }

  .sidebar.expanded {
    width: 220px;
    box-shadow: var(--shadow-pop);
  }

  .sidebar-toggle {
    display: inline-grid;
    flex: none;
    -webkit-app-region: no-drag;
  }

  .brand-avatar,
  .sidebar:not(.expanded) .brand > div,
  .sidebar:not(.expanded) .nav-label,
  .sidebar:not(.expanded) .side-bottom {
    display: none;
  }

  .sidebar:not(.expanded) .brand,
  .sidebar:not(.expanded) .nav-item {
    justify-content: center;
  }
}

/* Teleported modal surfaces own focus even when their opener was a page shortcut target. */
:global(body:has(> .pos-mask, > .position-compare-mask, > .ip-mask, > .pit-mask) #app) {
  interactivity: inert;
}

.agent-status-slot {
  min-width: 0;
  max-width: 470px;
  -webkit-app-region: no-drag;
}

.agent-operating {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 32px;
  padding: 2px 4px 2px 10px;
  border: 1px solid var(--pink-line);
  border-radius: 10px;
  font-size: 11px;
  color: var(--pink-deep);
  background: var(--pink-soft);
}

.agent-operating b {
  white-space: nowrap;
  font-weight: 500;
}

.agent-operating > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  max-width: 180px;
}

.agent-operating button {
  flex-shrink: 0;
}

.agent-error {
  position: relative;
  font-size: 12px;
  color: var(--bad);
}

.agent-error summary {
  cursor: pointer;
}

.agent-error > div {
  position: absolute;
  right: 0;
  top: 28px;
  z-index: 100;
  width: 300px;
  padding: 16px;
  line-height: 1.8;
  overflow-wrap: anywhere;
  border: 1px solid var(--pink-line);
  border-radius: 12px;
  background: var(--bg);
  box-shadow: 0 8px 24px #0002;
}

.agent-error button {
  display: block;
  margin-left: auto;
}

@media (width <= 1200px) {
  .agent-operating > span {
    display: none;
  }
}

.frontend-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 9px 20px;
  border-bottom: 1px solid var(--pink-line);
  background: var(--panel);
  font-size: 12px;
}

.frontend-status b {
  margin-right: 12px;
}
</style>
