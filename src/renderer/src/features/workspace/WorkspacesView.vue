<script setup lang="ts">
import TopbarTabs from '../../shared/ui/TopbarTabs.vue'
import { registerWorkspaceSource, workspaceSummary, type WorkspaceSummary } from './public'
import AnimatedNumber from '../../shared/ui/AnimatedNumber.vue'
import { detachLeaving } from '../../shared/lib/list-motion'
import { backdropCloser, closeDialogThen } from '../../shared/lib/dialog-motion'
import { reportError } from '../../shared/lib/notifications'
import { promptState } from '../prompts/public/draft'
import {
  imageState,
  clearWorkspaceImage,
  copyPreciseReferences,
  referenceDraft,
  type WorkspaceToolKind,
} from '../generation/public'
import { settingsState } from '../settings/state'
import { shellState } from '../../shared/state/shell'
import {
  computed,
  inject,
  nextTick,
  onMounted,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
  type Ref,
} from 'vue'
import type { DesktopState, FrontendRequest, FrontendContext } from '@shared/contracts/desktop'
import type {
  Img2ImgConfigSource,
  PageWorkspace as Session,
  PageWorkspaceSummary,
} from '@shared/workspace/model'
import { IMAGE_IMPORT_LIMIT, IMAGE_IMPORT_TYPES } from '@shared/images/import'
import type { NaiImage } from '@shared/images/types'
import type { NaiGenParams } from '@shared/generation/types'
import { cleanErr } from '../../shared/lib/format'
import { toast } from '../../shared/lib/notifications'
import { generationParams } from '../generation/public'
import PageWorkspace from './components/PageWorkspace.vue'
import Icon from '../../shared/ui/Icon.vue'
import ThemeSelect from '../../shared/ui/ThemeSelect.vue'

const sessions = ref<PageWorkspaceSummary[]>([])
const current = ref<Session | null>(null)
const creating = ref(false)
const busy = ref(false)
const error = ref('')
const deleting = ref<string | null>(null)
const deletePopover = ref<HTMLElement>()
const deleteTrigger = ref<HTMLButtonElement>()
const deleteError = ref('')
const start = ref('blank')
const title = ref('')
const selectedImage = shallowRef<NaiImage | File | null>(null)
const img2imgConfig = ref<Img2ImgConfigSource | null>(null)
const img2imgPrompt = ref('')
const baseImageUrl = ref('')
const baseImageLabel = computed(() => {
  const image = selectedImage.value
  if (image instanceof File) {
    return image.name
  }
  return image ? image.width + ' × ' + image.height : ''
})
watch(selectedImage, (image, _previous, cleanup) => {
  if (image instanceof File) {
    const url = URL.createObjectURL(image)
    baseImageUrl.value = url
    cleanup(() => URL.revokeObjectURL(url))
  } else {
    baseImageUrl.value = image?.url ?? ''
  }
})
/*
 * 生图创作「去精修」下拉选的工具：只对这次送来图片新建的项目生效，
 * 取消新建或切到别的项目都会清掉，避免之后误打开。
 */
const pendingTool = ref<WorkspaceToolKind | null>(null)
const initialTool = ref<{ id: string; kind: WorkspaceToolKind } | null>(null)
const projectDialog = ref<HTMLDialogElement>()
const frontendControl = inject<{ state: Ref<DesktopState['frontend']>; stop: () => void }>(
  'frontend-control',
)
const frontendRunning = computed(() => frontendControl?.state.value?.status === 'running')
const modalOpen = () => creating.value
const formLeaving = ref(false)
// 只记录来源和是否已尝试提交。内容始终取自手动创建也在用的表单。
const staged = ref<'prepared' | 'submitted'>()
watch(
  () => {
    if (!creating.value) {
      return
    }
    const dependencies = [
      title.value,
      start.value,
      selectedImage.value,
      img2imgConfig.value,
      pendingTool.value,
      settingsState.settings?.naiVersion,
      initialParams(),
    ]
    const draft =
      start.value === 'current'
        ? [promptState.prompt, promptState.negative, promptState.characters]
        : undefined
    return [dependencies, draft]
  },
  () => {
    staged.value = undefined
  },
  { deep: true, flush: 'sync' },
)

function creationState(): DesktopState['workspaceCreation'] {
  if (!creating.value || !staged.value) {
    return
  }
  const image = selectedImage.value
  const source = start.value === 'gallery' ? 'image' : start.value
  if (image instanceof File || (source !== 'blank' && source !== 'current' && source !== 'image')) {
    return
  }
  return {
    title: title.value,
    source,
    imageName: image?.name,
    busy: busy.value,
    canResume: !busy.value && staged.value === 'prepared',
    error: error.value || undefined,
  }
}

function requireStagedForm(request: FrontendRequest) {
  const form = creationState()
  if (
    !form ||
    form.busy ||
    request.title !== form.title ||
    request.source !== form.source ||
    (form.source === 'image' && request.image_name !== form.imageName)
  ) {
    throw new Error('没有匹配的 Agent 新建表单，或表单已被手动编辑。请读取最新界面，保留用户输入。')
  }
  if (request.form_action !== 'cancel' && !form.canResume) {
    throw new Error('已尝试提交，不能重复创建。请先核对 get_operation 和项目列表。')
  }
}
function closeCreationForm() {
  creating.value = false
  pendingTool.value = null
  error.value = ''
}
function dismissDialog() {
  if (frontendRunning.value) {
    frontendControl?.stop()
    return
  }
  if (busy.value) {
    return
  }
  closeCreationForm()
}
const projectBackdrop = backdropCloser(() => dismissDialog())
watch([creating, () => shellState.tab], async () => {
  await nextTick()
  if (modalOpen() && shellState.tab === 'workspace') {
    if (!projectDialog.value?.open) {
      projectDialog.value?.showModal()
    }
  } else if (projectDialog.value?.open) {
    // 表单保留到退场动画结束，避免关闭时先变成空壳再缩小
    formLeaving.value = true
    closeDialogThen(projectDialog.value, () => {
      formLeaving.value = false
      if (!creating.value) {
        selectedImage.value = null
      }
    })
  }
})
const workspace = ref<InstanceType<typeof PageWorkspace>>()
const topbarReady = ref(false)
const openTabIds = ref<string[]>([])
const summaries = ref(new Map<string, WorkspaceSummary>())
const openProjects = computed(() => openTabIds.value.flatMap((id) => summaries.value.get(id) ?? []))
const projectTabs = computed(() =>
  openProjects.value.map((project) => ({
    id: project.id,
    title: project.title || '新标签',
    closable: true,
  })),
)
function remember(project: Session) {
  if (!openTabIds.value.includes(project.id)) {
    openTabIds.value.push(project.id)
  }
  const existing = summaries.value.get(project.id)
  if (!existing || existing.revision <= project.revision) {
    summaries.value.set(project.id, workspaceSummary(project))
  }
}
watch(
  current,
  (project) => {
    if (project) {
      remember(project)
    }
  },
  { flush: 'sync' },
)

async function refreshSummary(id: string) {
  if (!openTabIds.value.includes(id)) {
    return
  }
  const project = await window.api.pagesRead(id)
  if (openTabIds.value.includes(id)) {
    remember(project)
  }
}
function forget(id: string) {
  openTabIds.value = openTabIds.value.filter((tabId) => tabId !== id)
  summaries.value.delete(id)
}
onMounted(() => {
  topbarReady.value = true
})
onBeforeUnmount(
  registerWorkspaceSource({
    currentId: () => current.value?.id,
    projects: () => openProjects.value,
    open,
  }),
)
async function prepareUpdate(): Promise<boolean> {
  if (busy.value || modalOpen()) {
    return false
  }
  dismissDelete(false)
  return current.value ? !!(await workspace.value?.prepareLeave()) : true
}
async function agentOpen(id: string) {
  if (!(await prepareUpdate())) {
    throw new Error('请先完成当前项目编辑或新建操作')
  }
  if (current.value?.id === id) {
    return
  }
  const doc = await window.api.pagesRead(id)
  current.value = doc
}
async function beginRemote(id: string, lease: string) {
  if (current.value?.id === id) {
    await workspace.value?.beginRemote(lease)
  }
}
async function endRemote(id: string, lease: string) {
  await refresh()
  if (!error.value && !sessions.value.some((project) => project.id === id)) {
    forget(id)
    if (current.value?.id === id) {
      current.value = null
    }
    return
  }
  if (current.value?.id === id) {
    await workspace.value?.endRemote(lease)
  } else {
    await refreshSummary(id)
  }
}
const desktopState = () => workspace.value?.desktopState() ?? null
const isCreating = () => creating.value
async function frontendAction(request: FrontendRequest, ctx: FrontendContext) {
  if (request.action === 'open') {
    await agentOpen(request.id!)
    await nextTick()
    await ctx.step('已打开工作台项目')
  } else if (request.action === 'create') {
    if (request.form_action === 'resume' || request.form_action === 'cancel') {
      requireStagedForm(request)
      await ctx.step(
        request.form_action === 'resume' ? '继续提交已核对的新建表单' : '关闭尚未完成的新建表单',
      )
      requireStagedForm(request)
      if (request.form_action === 'cancel') {
        closeCreationForm()
        await nextTick()
        return
      }
    } else {
      if (!(await prepareUpdate())) {
        throw new Error('请先完成当前编辑或新建操作，已有 Agent 表单可用最新界面 token 恢复或关闭')
      }
      newSession(request.image)
      title.value = request.title!
      start.value = request.source === 'image' ? 'gallery' : request.source!
      staged.value = 'prepared'
      await ctx.step('已填写新建项目表单')
      requireStagedForm(request)
      if (request.form_action === 'prepare') {
        return
      }
    }
    await create()
    if (error.value || !current.value || creating.value) {
      throw new Error(error.value || '项目未创建')
    }
    await nextTick()
    await ctx.step('项目已创建并显示')
  } else {
    if (creating.value || busy.value || !workspace.value || current.value?.id !== request.id) {
      throw new Error('目标项目未在前台打开，请先使用 ui_open_workspace')
    }
    if (request.action === 'delete-project') {
      if (request.confirm !== true) {
        throw new Error('缺少删除授权')
      }
      if (!(await prepareUpdate())) {
        throw new Error('请先完成当前编辑')
      }
      const doc = await window.api.pagesRead(request.id!)
      current.value = null
      await refresh()
      await nextTick()
      const index = sessions.value.findIndex((image) => image.id === request.id)
      const button = document.querySelectorAll<HTMLButtonElement>('.session-delete')[index]
      if (!button) {
        throw new Error('项目未在列表中显示，请重新读取状态')
      }
      await confirmDelete(request.id!, { currentTarget: button } as unknown as MouseEvent)
      try {
        await ctx.step('已显示目标项目与图片清理提示')
        busy.value = true
        await window.api.pagesDelete(doc.id, doc.revision)
        forget(doc.id)
        dismissDelete(false)
        await refresh()
        await ctx.step('项目已归档，所属图片已清理')
      } finally {
        busy.value = false
        dismissDelete(false)
      }
    } else {
      await workspace.value.frontendAction(request, ctx)
    }
  }
}
defineExpose({
  stageImageToImage,
  importDroppedImage,
  prepareUpdate,
  agentOpen,
  beginRemote,
  endRemote,
  desktopState,
  creationState,
  isCreating,
  frontendAction,
})
async function refresh() {
  error.value = ''
  try {
    sessions.value = await window.api.pagesList()
  } catch (error2) {
    error.value = cleanErr(error2)
  }
}
watch(
  () => shellState.tab,
  (tab) => {
    if (tab === 'workspace' && !current.value) {
      void refresh().catch(reportError)
    }
  },
)
onMounted(refresh)
// Hold the navigation lock through the editor's asynchronous notes flush and the read.
async function changeProject(action: () => void | Promise<void>): Promise<boolean> {
  if (busy.value || frontendRunning.value || creating.value) {
    return false
  }
  busy.value = true
  dismissDelete(false)
  error.value = ''
  try {
    if (current.value && !(await workspace.value?.prepareLeave())) {
      return false
    }
    await action()
    return true
  } catch (cause) {
    error.value = cleanErr(cause)
    toast(error.value)
    return false
  } finally {
    busy.value = false
  }
}
async function open(id: string) {
  if (current.value?.id === id) {
    return true
  }
  return changeProject(async () => {
    current.value = await window.api.pagesRead(id)
  })
}
function allProjects() {
  return changeProject(close)
}
function startProject() {
  return changeProject(() => newSession())
}
async function closeTab(id: string) {
  if (frontendRunning.value || busy.value || creating.value) {
    return
  }
  if (current.value?.id === id) {
    const index = openTabIds.value.indexOf(id)
    const adjacent = openTabIds.value[index + 1] ?? openTabIds.value[index - 1]
    const left = adjacent ? await open(adjacent) : await allProjects()
    if (!left) {
      return
    }
  }
  forget(id)
}
function newSession(image?: NaiImage | File) {
  dismissDelete(false)
  creating.value = true
  start.value = image ? 'gallery' : 'blank'
  selectedImage.value = image ?? null
  img2imgConfig.value = null
  img2imgPrompt.value = ''
  pendingTool.value = null
  title.value = ''
  error.value = ''
}
function hasCreationPrompt() {
  return !!promptState.prompt.trim() || promptState.characters.some((item) => item.prompt.trim())
}

async function stageImageToImage(image: NaiImage | File) {
  if (
    image instanceof File &&
    (!IMAGE_IMPORT_TYPES.some((type) => type === image.type) || image.size > IMAGE_IMPORT_LIMIT)
  ) {
    throw new Error('请选择不超过 40 MB 的 PNG、JPEG 或 WebP 底图')
  }
  if (!(await prepareUpdate()) || busy.value) {
    throw new Error('请先保存或完成当前精修项目的编辑')
  }
  newSession(image)
  img2imgConfig.value =
    hasCreationPrompt() || (image instanceof File && image.type !== 'image/png')
      ? 'creation'
      : 'original'
  pendingTool.value = 'enhance'
}

watch(
  () => imageState.workspaceImage,
  async (input) => {
    if (!input) {
      return
    }
    clearWorkspaceImage()
    try {
      if (input.img2img) {
        await stageImageToImage(input.source)
        return
      }
      if (busy.value || (current.value && !(await workspace.value?.prepareLeave()))) {
        throw new Error('请先保存或完成当前精修项目的编辑')
      }
      if (creating.value) {
        selectedImage.value = input.source
        start.value = 'gallery'
        error.value = ''
      } else {
        newSession(input.source)
      }
      pendingTool.value = input.tool ?? null
      void refresh().catch(reportError)
    } catch (cause) {
      toast(cleanErr(cause))
    }
  },
  { immediate: true },
)
function initialParams(): NaiGenParams {
  return { ...promptState.params, ...generationParams, count: 1, seed: null }
}
async function importDroppedImage(file: File) {
  if (!(await prepareUpdate()) || busy.value) {
    throw new Error('请先保存或完成当前精修项目的编辑')
  }
  busy.value = true
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    current.value = await window.api.pagesImportDropped(
      bytes,
      file.name,
      initialParams(),
      settingsState.settings?.naiVersion ?? 'v5',
      { base: '', negative: '', characters: [] },
    )
    pendingTool.value = null
    initialTool.value = null
    await refresh()
  } finally {
    busy.value = false
  }
}
async function create() {
  if (busy.value || (start.value === 'gallery' && !selectedImage.value)) {
    return
  }
  if (staged.value) {
    staged.value = 'submitted'
  }
  busy.value = true
  error.value = ''
  try {
    // 沿用图片预览里的步数、Guidance、采样器等设置（种子随机、每次一张），不再悄悄换成默认值
    const model = settingsState.settings?.naiVersion ?? 'v5'
    const config = img2imgConfig.value ?? undefined
    const params = initialParams()
    if (config === 'creation') {
      params.preciseReferences = copyPreciseReferences(referenceDraft.images)
      params.vibeReferences = referenceDraft.vibes.map((vibe) => ({ ...vibe }))
    }
    const draft =
      start.value === 'current' || config === 'creation'
        ? {
            base:
              config === 'creation' && !hasCreationPrompt()
                ? img2imgPrompt.value.trim()
                : promptState.prompt,
            negative: promptState.negative,
            characters: promptState.characters.map((character) => ({ ...character })),
          }
        : { base: '', negative: '', characters: [] }
    const resolveDoc = async () => {
      if (start.value === 'import') {
        return await window.api.pagesImport(params, model, draft)
      }
      const image = start.value === 'gallery' ? selectedImage.value : null
      if (image instanceof File) {
        const bytes = new Uint8Array(await image.arrayBuffer())
        return await window.api.pagesImportDropped(bytes, image.name, params, model, draft, config)
      }
      return await window.api.pagesCreate(image?.name ?? null, params, model, draft, config)
    }
    let doc = await resolveDoc()
    if (!doc) {
      return
    }
    // 项目已经建好：改名失败也直接打开，避免用户再点「开始项目」建出重复的项目
    let renameError = ''
    if (title.value.trim()) {
      try {
        doc = await window.api.pagesEdit(doc.id, doc.revision, {
          type: 'notes',
          title: title.value,
          goal: doc.goal,
          preserve: doc.preserve,
          composer: '',
        })
      } catch (error2) {
        renameError = cleanErr(error2)
      }
    }
    initialTool.value =
      start.value === 'gallery' && pendingTool.value
        ? { id: doc.id, kind: pendingTool.value }
        : null
    pendingTool.value = null
    current.value = doc
    creating.value = false
    await nextTick()
    initialTool.value = null
    await refresh()
    if (renameError) {
      toast(`项目已创建，但名称未保存：${renameError}。可在项目顶部点击标题重命名`)
    }
  } catch (error3) {
    error.value = cleanErr(error3)
  } finally {
    busy.value = false
  }
}
const deletePosition = ref({ left: '0px', top: '0px', '--arrow-x': '50%' })
const deleteAbove = ref(true)
function dismissDelete(restoreFocus = true) {
  deletePopover.value?.hidePopover()
  deleting.value = null
  deleteError.value = ''
  if (restoreFocus && deleteTrigger.value?.isConnected) {
    deleteTrigger.value.focus({ preventScroll: true })
  }
}
async function confirmDelete(id: string, event: MouseEvent) {
  if (busy.value) {
    return
  }
  deleteTrigger.value = event.currentTarget as HTMLButtonElement
  deleting.value = id
  deleteError.value = ''
  await nextTick()
  const popup = deletePopover.value
  const trigger = deleteTrigger.value
  if (!popup || !trigger) {
    return
  }
  popup.style.left = '0px'
  popup.style.top = '0px'
  popup.showPopover()
  const bounds = trigger.getBoundingClientRect()
  const bounds2 = popup.getBoundingClientRect()
  const safeTop = Math.max(
    48,
    parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--titlebar-safe-height'),
    ) || 48,
  )
  deleteAbove.value = bounds.top - bounds2.height - 9 >= safeTop
  const rawTop = deleteAbove.value ? bounds.top - bounds2.height - 9 : bounds.bottom + 9
  const left = Math.round(
    Math.max(8, Math.min(bounds.right - bounds2.width, innerWidth - bounds2.width - 8)),
  )
  const top = Math.round(Math.max(safeTop, Math.min(rawTop, innerHeight - bounds2.height - 8)))
  const border = popup.clientLeft
  const innerBoxWidth = Math.max(24, bounds2.width - border * 2)
  const arrowX = Math.round(
    Math.max(12, Math.min(bounds.left + bounds.width / 2 - left - border, innerBoxWidth - 12)),
  )
  deletePosition.value = {
    left: `${left}px`,
    top: `${top}px`,
    '--arrow-x': `${arrowX}px`,
  }
  await nextTick()
  popup.querySelector<HTMLButtonElement>('.delete-cancel')?.focus({ preventScroll: true })
}
function deleteToggle(event: Event) {
  if ((event as ToggleEvent).newState === 'closed') {
    deleting.value = null
    deleteError.value = ''
  }
}
function deleteScroll(event: Event) {
  if (!deletePopover.value?.contains(event.target as Node)) {
    dismissDelete(false)
  }
}
function deleteResize() {
  dismissDelete(false)
}
watch(
  () => shellState.tab,
  () => dismissDelete(false),
)
watch(
  () => deleting.value !== null,
  (open, _previous, onCleanup) => {
    if (!open) {
      return
    }
    document.addEventListener('scroll', deleteScroll, true)
    window.addEventListener('resize', deleteResize)
    onCleanup(() => {
      document.removeEventListener('scroll', deleteScroll, true)
      window.removeEventListener('resize', deleteResize)
    })
  },
  { flush: 'sync' },
)
async function remove(id: string) {
  if (busy.value) {
    return
  }
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('.session-delete')]
  const index = buttons.indexOf(deleteTrigger.value!)
  const next = buttons[index + 1] ?? buttons[index - 1]
  busy.value = true
  deleteError.value = ''
  try {
    if (id === 'removed-images') {
      const count = await window.api.pagesCleanupRemovedImages()
      toast(count ? `已清理 ${count} 张遗留图片，空目录一并移除` : '已检查并清理遗留图片和空目录')
    } else {
      const doc = await window.api.pagesRead(id)
      await window.api.pagesDelete(id, doc.revision)
      forget(id)
      toast('项目已删除，所属图片已清理；其他项目引用的图片保留')
    }
    dismissDelete(false)
    await refresh()
    busy.value = false
    await nextTick()
    next?.focus({ preventScroll: true })
  } catch (error2) {
    deleteError.value = cleanErr(error2)
    if (!deleting.value) {
      error.value = deleteError.value
    }
  } finally {
    busy.value = false
  }
}
async function close() {
  current.value = null
  await refresh()
}
</script>

<template>
  <div class="sessions-view">
    <Teleport
      v-if="shellState.tab === 'workspace' && topbarReady"
      to="#app-topbar-tabs"
    >
      <TopbarTabs
        label="精修项目标签"
        :tabs="projectTabs"
        :active-id="current?.id"
        add-title="新建精修项目"
        :add-disabled="frontendRunning || busy || creating"
        @add="startProject"
        @select="open"
        @close="closeTab"
      >
        <template #before
          ><button
            class="all-projects"
            :aria-pressed="!current"
            :disabled="frontendRunning || busy || creating"
            @click="allProjects"
          >
            全部项目
          </button></template
        >
      </TopbarTabs>
    </Teleport>
    <PageWorkspace
      v-if="current"
      ref="workspace"
      :key="current.id"
      :workspace="current"
      :inert="busy"
      :initial-tool="initialTool?.id === current.id ? initialTool.kind : null"
      @updated="refreshSummary(current.id).catch(reportError)"
      @close="close"
    />
    <section
      v-else
      class="sessions-home scroll"
    >
      <header>
        <div>
          <h1>
            精修项目 <span class="pill"><AnimatedNumber :value="sessions.length" /></span>
          </h1>
        </div>
        <div class="row">
          <button
            class="btn ghost small"
            :disabled="busy"
            title="清理以前删除的项目留下的图片"
            @click="confirmDelete('removed-images', $event)"
          >
            <Icon
              name="trash"
              :size="14"
            />清理遗留图片</button
          ><button
            class="btn accent"
            :disabled="busy"
            @click="newSession()"
          >
            <Icon name="plus" />新建项目
          </button>
        </div>
      </header>
      <div
        v-if="error && !modalOpen()"
        class="error-box"
        role="alert"
      >
        {{ error }}
      </div>
      <div
        v-if="!sessions.length"
        class="session-empty"
      >
        <Icon
          name="refine"
          :size="36"
        />
        <p>暂无项目</p>
        <button
          class="btn primary"
          @click="newSession()"
        >
          创建第一个项目
        </button>
      </div>
      <TransitionGroup
        tag="div"
        name="list"
        class="session-grid list-motion"
        @before-leave="detachLeaving"
      >
        <article
          v-for="s in sessions"
          :key="s.id"
          class="session-card"
        >
          <button
            class="session-open"
            :disabled="busy"
            @click="open(s.id)"
          >
            <img
              v-if="s.image && !s.image.missing"
              :src="s.image.url"
              alt=""
              loading="lazy"
            /><span
              v-else
              class="session-placeholder"
              ><Icon
                name="chat"
                :size="26" /></span
            ><span
              ><b :title="s.title">{{ s.title }}</b
              ><small>{{ s.versions }} 个版本记录 · {{ s.messages }} 条讨论</small
              ><small class="session-time">{{
                new Date(s.updatedAt).toLocaleString('zh-CN')
              }}</small></span
            ><Icon name="arrow" />
          </button>
          <button
            class="session-delete"
            :disabled="busy"
            title="删除项目"
            :aria-label="`删除项目：${s.title}`"
            aria-haspopup="dialog"
            :aria-expanded="deleting === s.id"
            @click="confirmDelete(s.id, $event)"
          >
            <Icon
              name="trash"
              :size="14"
            />
          </button>
        </article>
      </TransitionGroup>
    </section>
    <div
      ref="deletePopover"
      popover="auto"
      class="session-delete-popover"
      :data-above="deleteAbove"
      :style="deletePosition"
      role="alertdialog"
      aria-label="确认删除项目"
      aria-describedby="delete-project-question"
      @toggle="deleteToggle"
    >
      <p id="delete-project-question">
        {{ deleting === 'removed-images' ? '清理已删项目的遗留图片？' : '删除项目并清理图片？' }}
      </p>
      <span
        class="delete-project-name"
        :title="sessions.find((s) => s.id === deleting)?.title"
        >{{ sessions.find((s) => s.id === deleting)?.title }}</span
      >
      <span class="delete-project-detail"
        >{{
          deleting === 'removed-images'
            ? '清理已删项目与无归属项目的图片及生成文件。'
            : '项目记录归档，所属图片及生成文件移入系统回收站。'
        }}其他项目仍引用的图片保留。</span
      >
      <p
        v-if="deleteError"
        class="delete-error"
        role="alert"
      >
        {{ deleteError }}
      </p>
      <div class="row">
        <button
          class="btn ghost small delete-cancel"
          :disabled="busy"
          @click="dismissDelete()"
        >
          取消</button
        ><button
          class="btn primary small"
          :disabled="busy || !deleting"
          @click="deleting && remove(deleting)"
        >
          {{ busy ? '清理中…' : deleting === 'removed-images' ? '确认清理' : '确认删除' }}
        </button>
      </div>
    </div>
    <dialog
      ref="projectDialog"
      class="project-dialog"
      aria-label="精修项目管理"
      @cancel.prevent="dismissDialog"
      @pointerdown="projectBackdrop.onPointerdown"
      @click="projectBackdrop.onClick"
    >
      <button
        v-if="frontendRunning"
        class="btn small ghost project-agent-stop"
        @click="frontendControl?.stop()"
      >
        Agent 正在操作 · 停止
      </button>
      <section
        v-if="creating || formLeaving"
        class="session-create"
        :inert="frontendRunning"
      >
        <div class="row">
          <h3>{{ img2imgConfig ? '使用图片改画' : '新建项目' }}</h3>
          <button
            class="icon-btn ml-auto"
            :disabled="busy"
            title="取消新建"
            @click="dismissDialog"
          >
            <Icon name="x" />
          </button>
        </div>
        <label
          >项目名称（可选）<input
            v-model="title"
            class="input"
            maxlength="100"
            placeholder="输入项目名称"
            :disabled="busy"
        /></label>
        <label v-if="!img2imgConfig"
          >从哪里开始<ThemeSelect
            v-model="start"
            :disabled="busy"
            :options="[
              { value: 'blank', label: '从描述开始' },
              { value: 'current', label: '复制当前提示词' },
              { value: 'gallery', label: '使用图库图片' },
              { value: 'import', label: '导入 PNG 图片' },
            ]"
        /></label>
        <fieldset
          v-else
          class="img2img-config"
          :disabled="busy"
        >
          <legend>提示词与生成配置</legend>
          <label class="img2img-choice">
            <input
              v-model="img2imgConfig"
              type="radio"
              name="img2img-config"
              value="creation"
            />
            使用当前创作配置
          </label>
          <label class="img2img-choice">
            <input
              v-model="img2imgConfig"
              type="radio"
              name="img2img-config"
              value="original"
            />
            沿用原图生成配置
          </label>
        </fieldset>
        <label v-if="img2imgConfig === 'creation' && !hasCreationPrompt()">
          本次改画提示词
          <input
            v-model="img2imgPrompt"
            class="input"
            maxlength="30000"
            placeholder="描述要保留或改动的画面"
            :disabled="busy"
          />
        </label>
        <div
          v-if="start === 'gallery'"
          class="session-image"
        >
          <template v-if="selectedImage"
            ><img
              :src="baseImageUrl"
              alt="项目基础图片"
            />
            <div>
              <b>基础图片</b>
              <span>{{ baseImageLabel }}</span>
            </div></template
          >
          <button
            v-if="!img2imgConfig"
            class="btn small"
            :disabled="busy"
            @click="shellState.tab = 'generate'"
          >
            <Icon
              name="image"
              :size="14"
            />{{ selectedImage ? '重新选择' : '前往图片预览选图' }}
          </button>
        </div>
        <button
          class="btn primary"
          :disabled="
            busy ||
            (start === 'gallery' && !selectedImage) ||
            (img2imgConfig === 'creation' && !hasCreationPrompt() && !img2imgPrompt.trim())
          "
          @click="create"
        >
          {{ img2imgConfig ? '打开图生图' : start === 'import' ? '选择 PNG 并开始' : '开始项目' }}
        </button>
      </section>

      <div
        v-if="error"
        class="error-box"
        role="alert"
      >
        {{ error }}
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.all-projects {
  flex: none;
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  color: var(--text2);
  font-size: 12px;
}

.all-projects[aria-pressed='true'] {
  background: var(--bg);
  box-shadow: var(--shadow-sm);
  color: var(--text);
}

.delete-project-detail {
  display: block;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
  margin-top: 8px;
}

.project-agent-stop {
  position: absolute;
  right: 18px;
  top: 18px;
  color: var(--pink-deep);
  background: var(--bg);
  z-index: 1;
}

.project-dialog {
  width: min(600px, calc(100vw - 48px));
  max-height: calc(100vh - 100px);
  padding: 24px;
  border: 1px solid var(--pink-line);
  border-radius: 18px;
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-modal);
  overflow: auto;
}

.project-dialog::backdrop {
  background: var(--scrim);
  backdrop-filter: blur(3px);
}

.project-dialog .session-create {
  padding: 0;
  border: 0;
  margin: 0;
  background: transparent;
  max-width: none;
}

.img2img-config {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.img2img-config legend {
  margin-bottom: 6px;
  padding: 0;
  font-size: 12px;
  color: var(--text2);
}

.session-create .img2img-choice {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--line2);
  border-radius: 10px;
  background: var(--bg);
  color: var(--text);
  cursor: pointer;
  transition:
    transform var(--dur-slow) var(--bounce),
    border-color var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out);
}

.session-create .img2img-choice:hover {
  border-color: var(--pink-line);
  background: var(--panel);
}

.session-create .img2img-choice:active {
  transform: scale(var(--press));
}

.img2img-choice:has(input:checked) {
  border-color: var(--pink-line);
  background: var(--pink-soft);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--pink) 12%, transparent);
}

.img2img-choice input {
  margin: 0;
  accent-color: var(--pink-deep);
}

.project-dialog h3 {
  margin: 0;
  font-size: 16px;
}

.project-dialog p {
  font-size: 12px;
  line-height: 1.8;
  color: var(--text2);
}

.project-dialog .error-box {
  margin-top: 14px;
}

.sessions-home header p {
  margin: 8px 0 0;
}

.project-dialog .session-remove span {
  width: auto;
}

.sessions-view {
  height: 100%;
  min-height: 0;
  background: var(--panel);
}

/*
 * 滚动容器铺满整页，滚动条贴住页面右缘（与图集、收藏一致）；
 * 内容最大 1436px 居中，靠左右内边距实现，右侧扣掉滚动条槽位保持视觉对称。
 */
.sessions-home {
  --sessions-inline: max(32px, calc((100% - 1436px) / 2));

  height: 100%;
  padding: 32px calc(var(--sessions-inline) - var(--scrollbar-size)) 32px var(--sessions-inline);
}

.sessions-home > header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 20px;
  margin-bottom: 30px;
}

.sessions-home h1 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 20px;
  margin: 0;
}

.sessions-home p {
  font-size: 13px;
  color: var(--muted);
  line-height: 1.8;
}

.session-create {
  border: 1px solid var(--pink-line);
  background: var(--bg);
  border-radius: 18px;
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 640px;
  margin-bottom: 28px;
}

.session-create label {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
}

.session-create > .btn {
  align-self: flex-start;
}

.session-list-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 25px 0 15px;
}

.session-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
}

.session-card {
  position: relative;
  border: 1px solid var(--line);
  background: var(--bg);
  border-radius: 16px;
  overflow: hidden;
  padding: 6px;
  transition:
    border-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-base) var(--ease-out),
    transform var(--dur-slow) var(--ease-glide);
}

.session-card:has(.session-open:hover:not(:disabled)) {
  border-color: var(--pink-line);
  transform: translateY(var(--lift-card));
}

.session-open {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 14px;
  text-align: left;
  padding: 12px;
  border-radius: 11px;
  transition: background-color var(--dur-fast) var(--ease-out);
}

.session-open:hover:not(:disabled) {
  background: var(--panel);
}

.session-open:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.session-open img,
.session-placeholder {
  width: 58px;
  height: 76px;
  object-fit: contain;
  background: var(--panel);
  border-radius: 8px;
  flex-shrink: 0;
}

.session-placeholder {
  display: grid;
  place-items: center;
  color: var(--pink);
}

.session-open > span:not(.session-placeholder) {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 8px;
}

.session-open b {
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.session-open small {
  font-size: 11px;
  color: var(--muted);
}

.session-delete {
  position: absolute;
  right: 18px;
  bottom: 18px;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  color: var(--muted);
  background: var(--bg);
  transition:
    color var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out);
}

.session-time {
  padding-right: 24px;
  white-space: nowrap;
}

.session-open > svg {
  flex-shrink: 0;
  align-self: flex-start;
  margin-top: 16px;
}

.session-delete:hover {
  color: var(--bad);
  background: var(--bad-soft);
}

.session-remove {
  border-top: 1px solid var(--line);
  padding: 12px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
}

.session-remove span {
  width: 100%;
}

.session-empty {
  padding: 65px;
  text-align: center;
  color: var(--muted);
}

.session-empty .btn {
  margin-top: 16px;
}

.session-image {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  flex-wrap: wrap;
}

.session-image img {
  width: 120px;
  height: 150px;
  object-fit: contain;
  background: var(--panel);
  border-radius: 8px;
}

.session-image > div {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
}

.session-image span {
  color: var(--muted);
}

.session-image .btn {
  margin-left: auto;
}

.session-delete-popover {
  position: fixed;
  inset: auto;
  margin: 0;
  width: 250px;
  max-width: calc(100vw - 16px);
  padding: 14px;
  border: 1px solid var(--line2);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-pop);
  overflow: visible;

  --pop-y: 4px;
}

.session-delete-popover[data-above='false'] {
  --pop-y: -4px;
}

/* 只做进场：关闭时内容会被同步清空，播放离场反而会闪出空文案 */
.session-delete-popover:popover-open {
  transition:
    opacity var(--dur-base) var(--ease-out),
    transform var(--dur-base) var(--ease-out);
}

@starting-style {
  .session-delete-popover:popover-open {
    opacity: 0;
    transform: translateY(var(--pop-y));
  }
}

.session-delete-popover::after {
  content: '';
  position: absolute;
  left: var(--arrow-x, 50%);
  bottom: -5px;
  width: 8px;
  height: 8px;
  background: var(--bg);
  border-right: 1px solid var(--line2);
  border-bottom: 1px solid var(--line2);
  transform: translateX(-50%) rotate(45deg);
}

.session-delete-popover[data-above='false']::after {
  top: -5px;
  bottom: auto;
  border: 0;
  border-top: 1px solid var(--line2);
  border-left: 1px solid var(--line2);
}

.session-delete-popover::backdrop {
  background: transparent;
}

.session-delete-popover p {
  margin: 0 0 6px;
  font-size: 13px;
  font-weight: 600;
}

.delete-project-name {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-size: 12px;
}

.session-delete-popover .row {
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
}

.session-delete-popover .delete-error {
  color: var(--bad);
  font-size: 12px;
  font-weight: 400;
  margin-top: 10px;
  overflow-wrap: anywhere;
}
</style>
