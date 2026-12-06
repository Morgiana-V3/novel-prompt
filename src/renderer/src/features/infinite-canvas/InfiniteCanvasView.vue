<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRef, useId, watch } from 'vue'
import { MIN_CANVAS_ZOOM, MAX_CANVAS_ZOOM } from '@shared/canvas-project'
import { canvasHistory, type EditCanvasRange } from './canvas-history'
import type { CanvasAiAttachment, CanvasAiEdit, CanvasAiNodeReference } from '@shared/canvas-ai'
import type { CanvasCommandRequest, CanvasCommandResult } from '@shared/contracts/canvas-command'
import type { CanvasAiChatState } from './canvas-ai-chat'
import { cleanErr } from '../../shared/lib/format'
import { REFERENCE_LABELS } from '@shared/generation/references'
import type { NaiGenRequest } from '@shared/generation/types'
import type { NaiImage } from '@shared/images/types'
import { DEFAULT_COLLECTION } from '@shared/images/collections'
import { reportError, toast } from '../../shared/lib/notifications'
import { vSegIndicator } from '../../shared/lib/seg-indicator'
import Icon from '../../shared/ui/Icon.vue'
import ThemeSelect from '../../shared/ui/ThemeSelect.vue'
import CanvasAiDrawer from './CanvasAiDrawer.vue'
import CanvasContextMenu, { type CanvasMenuItem } from './CanvasContextMenu.vue'
import CanvasNodeToolbar, { type SelectedCanvasTarget } from './CanvasNodeToolbar.vue'
import CanvasPortNode from './CanvasPortNode.vue'
import CanvasWireTargetDialog from './CanvasWireTargetDialog.vue'
import { buildCurve, edgePoint, nearestPort, type PortSide } from './canvas-ports'
import {
  appendJumpStub,
  jumpPortStyle,
  LONG_WIRE_PX,
  publicReferenceBadges,
  visiblePort,
  type JumpPort,
  type WorkflowConnection,
} from './canvas-wire-layout'
import CanvasOverview from './CanvasOverview.vue'
import CanvasOperationCard from './CanvasOperationCard.vue'
import CanvasOperationDialog, { type OperationDialogTab } from './CanvasOperationDialog.vue'
import CanvasThumbnail from './CanvasThumbnail.vue'
import CanvasWirePopover, { type ActiveWireEditor } from './CanvasWirePopover.vue'
import {
  applyCanvasAiEdit,
  canvasAiNodeReference,
  type CanvasAiAppliedTarget,
  type CanvasAiEditGuard,
} from './canvas-ai-edits'
import {
  DRAG_ASSET_MIME,
  activeCanvasDrag,
  canvasDragPointer,
  clearCanvasDrag,
  writeCanvasDrag,
} from './canvas-drag'
import { referenceSourceLookup } from './canvas-reference-bindings'
import { freePosition } from './layout'
import {
  CANVAS_PALETTE_TOOLS,
  canvasNodeRemovalLockReason,
  cardErrors,
  runningCards,
  connectImageToOperation,
  disconnectImageFromOperation,
  imageAspectRatio,
  isGenerateKind,
  newOperation,
  operationLabel,
  TOOL_ICONS,
  type CanvasWireRole,
} from './operations'
import {
  CANVAS_TOOLS,
  activeOperationOutput,
  allOperationOutputs,
  canvasClipboard,
  extractOutputAsCanvasImage,
  type CanvasClipboardItem,
  type CanvasAsset,
  type CanvasBox,
  type CanvasGalleryAsset,
  type CanvasImage,
  type CanvasOperation,
  type CanvasPoint,
  type CanvasSession,
  type CanvasTool,
} from './session'
import { materialViewFor } from './canvas-material-cache'
import { useCanvasFavorites, type FavoriteMaterial } from './use-canvas-favorites'
import { useCanvasGallery } from './use-canvas-gallery'
import {
  canvasImageUrl,
  fitsCanvasThumbnail,
  useCanvasPreviews,
  type CanvasPreview,
} from './use-canvas-previews'
import { useCanvasViewport } from './use-canvas-viewport'
import { trackCanvasInsertion } from './use-canvas-projects'

interface PendingWireDrag {
  pointerId: number
  origin: CanvasImage | CanvasOperation
  side: PortSide
  pointer: CanvasPoint
  target?: CanvasImage | CanvasOperation
  targetSide?: PortSide
}

const props = defineProps<{
  tabId: string
  session: CanvasSession
  title: string
  chat: CanvasAiChatState
}>()
const galleryOpen = defineModel<boolean>('galleryOpen', { default: false })
const emit = defineEmits<{ exit: [] }>()

const dragToolMime = 'application/x-novelprompt-canvas-tool'
const dragFavoriteMime = 'application/x-novelprompt-canvas-favorite'

const imageInput = ref<HTMLInputElement>()
const galleryPanel = ref<HTMLElement>()
const galleryHeading = ref<HTMLElement>()
const toolbarRef = ref<InstanceType<typeof CanvasNodeToolbar>>()
const aiDrawerRef = ref<InstanceType<typeof CanvasAiDrawer>>()
const galleryId = useId()
const galleryTitleId = useId()
const materialView = materialViewFor(props.session)
const materialSource = toRef(materialView, 'source')
const galleryBody = ref<HTMLElement>()
const favoritesBody = ref<HTMLElement>()
watch(
  [galleryOpen, materialSource],
  ([open, source]) => {
    if (open) {
      materialView.opened = true
      materialView.visited[source] = true
    }
  },
  { immediate: true },
)

const aiOpen = defineModel<boolean>('aiOpen', { required: true })
const dialogNode = ref<CanvasOperation | null>(null)
const dialogTab = ref<OperationDialogTab>('prompt')
const wireDrag = ref<PendingWireDrag | null>(null)
const activeWireEditor = ref<ActiveWireEditor | null>(null)
const wireGradientPrefix = useId()
const hoveredWireId = ref<string>()
const focusedWireId = ref<string>()
const hoveredPortNode = ref<number>()
const showWireLabels = ref(false)
const altPressed = ref(false)
const wireEditorPanel = ref<InstanceType<typeof CanvasWirePopover>>()
const wireOrigin = ref<CanvasImage | CanvasOperation>()
const overviewOpen = ref(false)
const locatedId = ref<number>()
let locateTimer: ReturnType<typeof setTimeout> | undefined

const compactLayout = window.matchMedia('(max-width: 1040px)')
const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
const prefersReducedMotion = ref(reducedMotionQuery.matches)
function syncReducedMotion() {
  prefersReducedMotion.value = reducedMotionQuery.matches
}
function resolveCompactPanels() {
  if (compactLayout.matches && aiOpen.value && galleryOpen.value) {
    galleryOpen.value = false
  }
}
watch(aiOpen, resolveCompactPanels)
onMounted(() => {
  resolveCompactPanels()
  compactLayout.addEventListener('change', resolveCompactPanels)
  reducedMotionQuery.addEventListener('change', syncReducedMotion)
})
onBeforeUnmount(() => {
  compactLayout.removeEventListener('change', resolveCompactPanels)
  reducedMotionQuery.removeEventListener('change', syncReducedMotion)
  clearTimeout(locateTimer)
})

const browsingGallery = computed(() => galleryOpen.value && materialSource.value === 'gallery')
const browsingFavorites = computed(() => galleryOpen.value && materialSource.value === 'favorites')

const {
  viewport,
  size,
  zoom,
  canvasBackground,
  visibleWorldViewport,
  centerOn,
  visibleImages,
  snapGuides,
  worldPoint,
  getImageBounds,
  gestureType,
  focusViewport,
  setZoom,
  zoomBy,
  zoomAtPointer,
  fitImages,
  selectImage,
  addImage,
  removeSelected,
  beginGesture,
  beginResize,
  trackGesture,
  finishGesture,
  cancelGesture,
} = useCanvasViewport(() => props.session)
const history = canvasHistory(props.session)
const editingGroup = computed(() => !!(gestureType.value || dialogNode.value))
watch(editingGroup, (grouped) => history.setGroup(grouped), { flush: 'sync' })
watch(() => props.session.selectedId, history.endCoalescing, { flush: 'sync' })

function rangeInput(event: Event) {
  const input = event.target
  return input instanceof HTMLInputElement && input.type === 'range' ? input : undefined
}
let rangeDrag: { input: HTMLInputElement; pointerId: number } | undefined
function beginRangeDrag(event: PointerEvent) {
  const input = rangeInput(event)
  if (input && event.isPrimary && event.button === 0) {
    history.endCoalescing()
    rangeDrag = { input, pointerId: event.pointerId }
  }
}
function finishRangeDrag(event: Event) {
  if (!rangeDrag || (event instanceof PointerEvent && event.pointerId !== rangeDrag.pointerId)) {
    return
  }
  if (event.type === 'change' && event.target !== rangeDrag.input) {
    return
  }
  rangeDrag = undefined
  history.endCoalescing()
}
function blurRange(event: FocusEvent) {
  if (rangeInput(event) && (!rangeDrag || event.target === rangeDrag.input)) {
    rangeDrag = undefined
    history.endCoalescing()
  }
}
const editRange: EditCanvasRange = (event, target, field) => {
  const input = event.currentTarget as HTMLInputElement
  history.coalesce(
    input,
    () => {
      target[field] = input.valueAsNumber
    },
    input === rangeDrag?.input ? Infinity : undefined,
  )
}
onMounted(() => {
  window.addEventListener('pointerup', finishRangeDrag, true)
  window.addEventListener('pointercancel', finishRangeDrag, true)
  window.addEventListener('blur', finishRangeDrag)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerup', finishRangeDrag, true)
  window.removeEventListener('pointercancel', finishRangeDrag, true)
  window.removeEventListener('blur', finishRangeDrag)
  history.endCoalescing()
  history.setGroup(false)
})
const historyBusy = computed(
  () => editingGroup.value || props.session.operations.some((node) => runningCards.has(node)),
)
const canUndo = computed(() => !historyBusy.value && history.canUndo.value)
const canRedo = computed(() => !historyBusy.value && history.canRedo.value)
function travelHistory(forward: boolean) {
  if (historyBusy.value || !history.travel(forward)) {
    return false
  }
  toolbarRef.value?.closeTool()
  activeWireEditor.value = null
  focusViewport()
  return true
}

const {
  loading,
  error,
  refreshGallery,
  versionedAsset,
  galleryRevision,
  displayedAssets,
  hasMore: galleryHasMore,
  totalCount: galleryTotalCount,
  loadMore: loadMoreGallery,
  collection,
  collectionOptions,
  selectCollection,
} = useCanvasGallery(
  () => props.session,
  () => browsingGallery.value,
)

const {
  loading: loadingFavorites,
  error: favoritesError,
  refreshFavorites,
  displayedFavorites,
  selectedFavorite,
  selectFavorite,
  favoriteUrlFor,
  hasMore: favoritesHasMore,
  totalCount: favoritesTotalCount,
  loadMore: loadMoreFavorites,
} = useCanvasFavorites(
  () => props.session,
  () => browsingFavorites.value,
)

const sourceLoading = computed(() =>
  materialSource.value === 'gallery' ? loading.value : loadingFavorites.value,
)
const sourceError = computed(() =>
  materialSource.value === 'gallery' ? error.value : favoritesError.value,
)
const sourceHasItems = computed(() =>
  materialSource.value === 'gallery'
    ? !!displayedAssets.value.length
    : !!displayedFavorites.value.length,
)
const visibleOperations = computed(() =>
  props.session.operations.flatMap((node) => {
    const bounds = getImageBounds(node)
    return bounds.left + bounds.width >= -120 &&
      bounds.top + bounds.height >= -120 &&
      bounds.left <= size.width + 120 &&
      bounds.top <= size.height + 120
      ? [{ node, bounds }]
      : []
  }),
)

const galleryRowHeight = ref(88)
const galleryBodyHeight = ref(600)
const visibleGalleryAssets = computed(() => {
  if (!browsingGallery.value) {
    return []
  }
  const firstRow = Math.max(0, Math.floor(materialView.scroll.gallery / galleryRowHeight.value) - 2)
  const rows = Math.ceil(galleryBodyHeight.value / galleryRowHeight.value) + 5
  return displayedAssets.value.slice(firstRow * 3, (firstRow + rows) * 3)
})

const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`)
const zoomRange = `${MIN_CANVAS_ZOOM * 100}%～${MAX_CANVAS_ZOOM * 100}%`

const canvasCountLabel = computed(() => {
  const imageCount = props.session.images.length
  const operationCount = props.session.operations.length
  if (!operationCount) {
    return `${imageCount} 张图片`
  }
  return `${imageCount} 图 · ${operationCount} 盒`
})

const removalLockReason = computed(() =>
  canvasNodeRemovalLockReason(props.session, props.session.selectedId),
)
const selectedTarget = computed<SelectedCanvasTarget | null>(() => {
  const selectedId = props.session.selectedId
  if (selectedId === null) {
    return null
  }
  const image = props.session.images.find((item) => item.id === selectedId)
  if (image) {
    return { kind: 'image', image }
  }
  const node = props.session.operations.find((item) => item.id === selectedId)
  if (node) {
    return { kind: 'operation', node }
  }
  return null
})

const selectedBounds = computed(() => {
  const target = selectedTarget.value
  if (!target) {
    return null
  }
  return getImageBounds(target.kind === 'image' ? target.image : target.node)
})

const activeWireImage = computed(() =>
  activeWireEditor.value
    ? (props.session.images.find((image) => image.id === activeWireEditor.value?.imageId) ?? null)
    : null,
)

const activeWireNode = computed(() =>
  activeWireEditor.value
    ? (props.session.operations.find((node) => node.id === activeWireEditor.value?.operationId) ??
      null)
    : null,
)

watch(
  () => activeWireNode.value && runningCards.has(activeWireNode.value),
  (running) => {
    if (running) {
      closeWireEditor()
    }
  },
)

const pointerPosition = ref<CanvasPoint>()
const visiblePorts = computed(() => [
  ...visibleImages.value.map(({ image, bounds }) => ({ id: image.id, box: image, bounds })),
  ...visibleOperations.value.map(({ node, bounds }) => ({ id: node.id, box: node, bounds })),
])
const eligiblePorts = computed(() => {
  const origin = wireDrag.value?.origin
  if (!origin) {
    return visiblePorts.value
  }
  const fromImage = 'asset' in origin
  return visiblePorts.value.filter(({ box }) =>
    fromImage ? 'sourceId' in box && !runningCards.has(box) : 'asset' in box,
  )
})
const magnet = computed(() =>
  !wireDrag.value && pointerPosition.value && !gestureType.value
    ? nearestPort(pointerPosition.value, visiblePorts.value)
    : undefined,
)

function facingSide(from: CanvasBox, to: CanvasBox): PortSide {
  return to.x + to.width / 2 >= from.x + from.width / 2 ? 'right' : 'left'
}

function connectBoxes(fromBox: CanvasBox, toBox: CanvasBox, bow = 0) {
  const side = facingSide(fromBox, toBox)
  const endSide: PortSide = side === 'left' ? 'right' : 'left'
  const fromBounds = getImageBounds(fromBox)
  const toBounds = getImageBounds(toBox)
  return {
    ...buildCurve(edgePoint(fromBounds, side), side, edgePoint(toBounds, endSide), endSide, bow),
    side,
    endSide,
  }
}

const workflowConnections = computed(() => {
  const imagesById = new Map(props.session.images.map((image) => [image.id, image]))
  const referenceSource = referenceSourceLookup(props.session.images)
  const opsById = new Map(props.session.operations.map((node) => [node.id, node]))
  const pairs = new Map<string, WorkflowConnection[]>()
  function addConnection(
    node: CanvasOperation,
    image: CanvasImage,
    edge: Pick<WorkflowConnection, 'id' | 'label' | 'role'>,
  ) {
    const key = `${node.id}:${image.id}`
    const pair = pairs.get(key) ?? []
    pair.push({ ...edge, node, image })
    pairs.set(key, pair)
  }

  for (const node of props.session.operations) {
    if (node.sourceId !== null) {
      const source = imagesById.get(node.sourceId)
      if (source) {
        const isImg2Img = isGenerateKind(node.kind)
        const role: CanvasWireRole = isImg2Img ? 'img2img' : 'source'
        addConnection(node, source, {
          id: `src-${source.id}-${node.id}`,
          label: isImg2Img ? `图生图 · ${node.strength.toFixed(2)}` : '底图',
          role,
        })
      }
    }

    const preciseList = node.request.params.preciseReferences ?? []
    preciseList.forEach((entry, index) => {
      const source = referenceSource(node, 'precise', entry.imageName)
      if (!source) {
        return
      }
      addConnection(node, source, {
        id: `prec-${source.id}-${node.id}-${index}`,
        label: `精确参考 · ${REFERENCE_LABELS[entry.mode]}`,
        role: 'precise',
      })
    })

    const vibeList = node.request.params.vibeReferences ?? []
    vibeList.forEach((entry, index) => {
      const source = referenceSource(node, 'vibe', entry.imageName)
      if (!source) {
        return
      }
      addConnection(node, source, {
        id: `vibe-${source.id}-${node.id}-${index}`,
        label: `Vibe · ${entry.strength.toFixed(2)}`,
        role: 'vibe',
      })
    })
  }

  for (const image of props.session.images) {
    if (image.operationId === undefined) {
      continue
    }
    const producer = opsById.get(image.operationId)
    if (!producer) {
      continue
    }
    addConnection(producer, image, {
      id: `res-${producer.id}-${image.id}`,
      role: 'output',
      label: '操作卡输出',
    })
  }

  return Array.from(pairs.values()).flatMap((pair) =>
    pair.map((edge, index) => ({ ...edge, bow: (index - (pair.length - 1) / 2) * 56 })),
  )
})

const sharedReferences = computed(() => publicReferenceBadges(workflowConnections.value))

const visibleNodeAssets = computed(() => {
  const assets: CanvasGalleryAsset[] = []
  for (const { image, bounds } of visibleImages.value) {
    if (image.asset.kind === 'gallery' && fitsCanvasThumbnail(bounds.width, bounds.height)) {
      assets.push(image.asset)
    }
  }
  for (const { node, bounds } of visibleOperations.value) {
    for (const badge of sharedReferences.value.byCard.get(node.id) ?? []) {
      if (badge.image.asset.kind === 'gallery') {
        assets.push(badge.image.asset)
      }
    }
    if (!fitsCanvasThumbnail(bounds.width, bounds.height)) {
      continue
    }
    if (node.outputMode !== 'branch') {
      const output = activeOperationOutput(node, allOperationOutputs(props.session, node))
      if (output) {
        assets.push(output.asset)
        continue
      }
    }
    const source = props.session.images.find((image) => image.id === node.sourceId)?.asset
    if (source?.kind === 'gallery') {
      assets.push(source)
    }
  }
  return assets
})
const { previewFor: cachedPreview } = useCanvasPreviews(
  () =>
    [
      ...visibleGalleryAssets.value,
      ...(toolbarRef.value?.historyAssets ?? []),
      ...visibleNodeAssets.value,
    ].map(versionedAsset),
  refreshGallery,
)
function previewFor(asset: CanvasGalleryAsset) {
  return cachedPreview(versionedAsset(asset))
}

const positionedEdges = computed(() =>
  workflowConnections.value.map((edge) => {
    const curve =
      edge.role === 'output'
        ? connectBoxes(edge.node, edge.image, edge.bow)
        : connectBoxes(edge.image, edge.node, edge.bow)
    return { ...edge, ...curve }
  }),
)

function isEditedWire(edge: WorkflowConnection) {
  const editor = activeWireEditor.value
  return (
    editor?.imageId === edge.image.id &&
    editor.operationId === edge.node.id &&
    editor.role === edge.role
  )
}

function touchesNode(edge: WorkflowConnection, id?: number | null) {
  return edge.image.id === id || edge.node.id === id
}

function previewTarget(target: EventTarget | null) {
  return target instanceof Element
    ? target.closest<HTMLElement>('[data-wire-preview], [data-port-node]')
    : null
}

function hoverWireTarget(target: EventTarget | null) {
  const element = previewTarget(target)
  hoveredWireId.value = element?.dataset.wirePreview
  hoveredPortNode.value = element?.dataset.portNode ? Number(element.dataset.portNode) : undefined
}

const wireLayout = computed(() => {
  const edges = []
  const ports = new Map<string, JumpPort>()
  const drag = wireDrag.value
  for (const edge of positionedEdges.value) {
    const shared = sharedReferences.value.ids.has(edge.id)
    const preview = hoveredWireId.value === edge.id || focusedWireId.value === edge.id
    const active =
      touchesNode(edge, props.session.selectedId) ||
      isEditedWire(edge) ||
      touchesNode(edge, drag?.origin.id) ||
      touchesNode(edge, drag?.target?.id) ||
      (!shared && touchesNode(edge, hoveredPortNode.value))
    if (active || (shared && preview)) {
      edges.push({ ...edge, active: true })
      continue
    }
    if (shared) {
      continue
    }
    const startVisible = visiblePort(edge.startX, edge.startY, size)
    const endVisible = visiblePort(edge.endX, edge.endY, size)
    if (!startVisible && !endVisible) {
      continue
    }
    const long = Math.hypot(edge.endX - edge.startX, edge.endY - edge.startY) > LONG_WIRE_PX
    if (drag || (startVisible && endVisible && !long)) {
      edges.push({ ...edge, active: preview })
      continue
    }
    // 预览期间保留端口按钮及其键盘焦点，点击仍能沿同一条线跳转。
    if (preview) {
      edges.push({ ...edge, active: true })
    }
    const output = edge.role === 'output'
    const source = output ? edge.node : edge.image
    const target = output ? edge.image : edge.node
    if (startVisible) {
      appendJumpStub(ports, source, edge.side, edge.startX, edge.startY, {
        edge,
        target,
        label: `→ ${output ? '图' : '卡'}#${target.id}`,
      })
    }
    if (endVisible) {
      appendJumpStub(ports, target, edge.endSide, edge.endX, edge.endY, {
        edge,
        target: source,
        label: `← ${output ? '卡' : '图'}#${source.id}`,
      })
    }
  }
  return { edges, ports: [...ports.values()] }
})

const workflowEdges = computed(() => wireLayout.value.edges)

const WIRE_FLOW_PALETTES: Record<CanvasWireRole | 'output', readonly [string, string]> = {
  source: ['#f0518a', '#ff8fb7'],
  img2img: ['#f0518a', '#ff8fb7'],
  precise: ['#3b82f6', '#7dd3fc'],
  vibe: ['#d97706', '#fbbf24'],
  output: ['#1f9d68', '#5eead4'],
}

const highlightedWorkflowEdges = computed(() => workflowEdges.value.filter((edge) => edge.active))

function wireFlowGradientId(edgeId: string) {
  return `${wireGradientPrefix}-${edgeId.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

function wireFlowStops(role: CanvasWireRole | 'output') {
  return WIRE_FLOW_PALETTES[role]
}

function wireFlowVector(edge: (typeof workflowEdges.value)[number]) {
  const dx = edge.endX - edge.startX
  const dy = edge.endY - edge.startY
  if (Math.hypot(dx, dy) < 1) {
    return { x2: edge.startX + 1, y2: edge.startY, shift: '1 0' }
  }
  return { x2: edge.endX, y2: edge.endY, shift: `${dx} ${dy}` }
}

function wireHint(edge: WorkflowConnection) {
  if (edge.role === 'output') {
    return `操作卡 #${edge.node.id} → 结果图 #${edge.image.id} · 只读来源`
  }
  if (runningCards.has(edge.node)) {
    return `${edge.label} · 操作卡运行中`
  }
  return `${edge.label} · 点击配置 · Alt+点击断开`
}

function operationAspectRatio(node: CanvasOperation) {
  const source = props.session.images.find((image) => image.id === node.sourceId)
  const hasInlineOutput =
    node.outputMode !== 'branch' && allOperationOutputs(props.session, node).length > 0
  return source && !hasInlineOutput ? imageAspectRatio(source, node) : node.width / node.height
}

function resizeByKey(event: KeyboardEvent, box: CanvasBox, ratio: number, min = 120, max = 1400) {
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return
  }
  const delta = event.shiftKey ? 10 : 1
  let width = box.width
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowUp':
      width += delta
      break
    case 'ArrowLeft':
    case 'ArrowDown':
      width -= delta
      break
    case 'Home':
      width = min
      break
    case 'End':
      width = max
      break
    default:
      return
  }
  event.preventDefault()
  event.stopPropagation()
  selectImage(box)
  box.width = Math.max(min, Math.min(max, width))
  box.height = box.width / ratio
}

const wirePreviewPath = computed(() => {
  const drag = wireDrag.value
  if (!drag) {
    return ''
  }
  const bounds = getImageBounds(drag.origin)
  const start = edgePoint(bounds, drag.side)
  const endSide = drag.targetSide ?? (drag.pointer.x >= start.x ? 'left' : 'right')
  const end = drag.target ? edgePoint(getImageBounds(drag.target), endSide) : drag.pointer
  return 'asset' in drag.origin
    ? buildCurve(start, drag.side, end, endSide).path
    : buildCurve(end, endSide, start, drag.side).path
})

function localViewportPoint(clientX: number, clientY: number): CanvasPoint {
  const rect = viewport.value?.getBoundingClientRect()
  return {
    x: clientX - (rect?.left ?? 0),
    y: clientY - (rect?.top ?? 0),
  }
}

function trackCanvasPointer(event: PointerEvent) {
  altPressed.value = event.altKey
  trackGesture(event)
  if (!wireDrag.value) {
    pointerPosition.value = gestureType.value
      ? undefined
      : localViewportPoint(event.clientX, event.clientY)
  }
}

function handleWirePointerMove(event: PointerEvent) {
  const drag = wireDrag.value
  if (!drag || event.pointerId !== drag.pointerId) {
    return
  }
  drag.pointer = localViewportPoint(event.clientX, event.clientY)
  const element = document.elementFromPoint(event.clientX, event.clientY)
  pointerPosition.value = viewport.value?.contains(element) ? drag.pointer : undefined
  const owner = element?.closest<HTMLElement>('[data-port-node]')
  drag.target = eligiblePorts.value.find(
    (entry) => entry.id === Number(owner?.dataset.portNode),
  )?.box
  drag.targetSide = drag.target ? facingSide(drag.target, drag.origin) : undefined
}

function finishWireDrag(event: PointerEvent) {
  const drag = wireDrag.value
  if (!drag || event.pointerId !== drag.pointerId) {
    return
  }
  handleWirePointerMove(event)
  stopWireListeners()
  const target = drag.target
  wireDrag.value = null
  if (!target) {
    return
  }
  connectWire(drag.origin, target)
}

function connectWire(origin: CanvasImage | CanvasOperation, target: CanvasImage | CanvasOperation) {
  const node = 'sourceId' in target ? target : origin
  const image = 'asset' in target ? target : origin
  if (!('sourceId' in node) || !('asset' in image) || runningCards.has(node)) {
    return
  }
  let role: CanvasWireRole = 'source'
  if (isGenerateKind(node.kind)) {
    const alreadyHasOtherBase = node.sourceId !== null && node.sourceId !== image.id
    role = alreadyHasOtherBase ? 'precise' : 'img2img'
  }
  if (role === 'precise' && node.request.params.vibeReferences?.length) {
    toast('已切换为精确参考，原有 Vibe 参考已解除')
  }
  if (node.sourceId !== image.id || role === 'precise') {
    connectImageToOperation(node, image, role)
  }
  selectImage(node)
  const midpoint = connectBoxes(image, node)
  activeWireEditor.value = {
    imageId: image.id,
    operationId: node.id,
    role,
    x: midpoint.midX,
    y: midpoint.midY,
  }
}

function wireTargetLabel(box: CanvasImage | CanvasOperation) {
  const label = 'asset' in box ? box.asset.label || '图片' : operationLabel(box.kind)
  return `${label} #${box.id}`
}

const wireOptions = computed(() => {
  const origin = wireOrigin.value
  if (!origin) {
    return []
  }
  const targets =
    'asset' in origin
      ? props.session.operations.filter((node) => !runningCards.has(node))
      : props.session.images
  return targets.map((box) => ({ value: box.id, label: wireTargetLabel(box) }))
})

function chooseWire(origin: CanvasImage | CanvasOperation) {
  if ('sourceId' in origin && runningCards.has(origin)) {
    return
  }
  activeWireEditor.value = null
  wireOrigin.value = origin
}

async function finishWireChoice(id: number) {
  const origin = wireOrigin.value
  const session = props.session
  wireOrigin.value = undefined
  if (!origin) {
    return
  }
  const target =
    'asset' in origin
      ? session.operations.find((box) => box.id === id)
      : session.images.find((box) => box.id === id)
  if (target) {
    connectWire(origin, target)
    await nextTick()
    wireEditorPanel.value?.focusEditor()
  }
}

function closeWireEditor() {
  activeWireEditor.value = null
  focusViewport()
}

function cancelWireDrag() {
  if (!wireDrag.value) {
    return false
  }
  stopWireListeners()
  wireDrag.value = null
  return true
}

function stopWireListeners() {
  window.removeEventListener('pointermove', handleWirePointerMove)
  window.removeEventListener('pointerup', finishWireDrag)
  window.removeEventListener('pointercancel', cancelWireDrag)
  window.removeEventListener('blur', cancelWireDrag)
}

function startWire(
  origin: CanvasImage | CanvasOperation,
  event: PointerEvent,
  side: PortSide = 'right',
) {
  if (event.button !== 0 || wireDrag.value || ('sourceId' in origin && runningCards.has(origin))) {
    return
  }
  activeWireEditor.value = null
  focusViewport()
  wireDrag.value = {
    pointerId: event.pointerId,
    origin,
    side,
    pointer: localViewportPoint(event.clientX, event.clientY),
  }
  window.addEventListener('pointermove', handleWirePointerMove)
  window.addEventListener('pointerup', finishWireDrag)
  window.addEventListener('pointercancel', cancelWireDrag)
  window.addEventListener('blur', cancelWireDrag)
}

function activateWire(
  event: MouseEvent | KeyboardEvent,
  edge: (typeof workflowEdges.value)[number],
) {
  if (edge.role === 'output' || runningCards.has(edge.node) || wireDrag.value) {
    return
  }
  if (event.altKey) {
    disconnectWire(edge)
    return
  }
  const { image, node, role } = edge
  if (activeWireEditor.value && !isEditedWire(edge)) {
    activeWireEditor.value = null
  }
  const point =
    event instanceof MouseEvent && event.detail
      ? localViewportPoint(event.clientX, event.clientY)
      : {
          x: edge.midX,
          y: edge.midY,
        }
  activeWireEditor.value = { imageId: image.id, operationId: node.id, role, ...point }
  nextTick(() => wireEditorPanel.value?.focusEditor()).catch(reportError)
}

function disconnectWire(edge: WorkflowConnection) {
  const { image, node, role } = edge
  if (role === 'output' || runningCards.has(node)) {
    return
  }
  history.transaction(() => disconnectImageFromOperation(node, image, role))
  if (isEditedWire(edge)) {
    closeWireEditor()
  }
  hoveredWireId.value = undefined
  focusedWireId.value = undefined
}

function locateWireNode(box: CanvasBox) {
  activeWireEditor.value = null
  hoveredWireId.value = undefined
  focusViewport()
  selectImage(box)
  centerOn({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, !prefersReducedMotion.value)
  highlightLocated(box.id)
}

function placeOperation(
  kind: CanvasTool,
  event?: MouseEvent,
  recipe?: NaiGenRequest,
  placement?: { point?: CanvasPoint; source?: CanvasImage },
) {
  const session = props.session
  const source = placement
    ? placement.source
    : session.images.find((image) => image.id === session.selectedId)
  const node = newOperation(kind, session.nextImageId++, source)
  if (kind === 'generate' && source && !event) {
    connectImageToOperation(node, source, 'img2img')
  }
  const at = placement?.point ?? worldPoint(event)
  node.x = at.x - node.width / 2
  node.y = at.y - node.height / 2
  if (source && !event) {
    node.x = source.x + source.width + 48
    node.y = source.y
  }
  if (recipe) {
    node.request = JSON.parse(JSON.stringify(recipe))
  }
  if (kind === 'inpaint' && source?.asset.width && source.asset.height) {
    Object.assign(node.request.params, { width: source.asset.width, height: source.asset.height })
  }
  if (!event && !placement?.point) {
    node.x = freePosition(session, node)
    const bounds = getImageBounds(node)
    if (
      bounds.left < 84 ||
      bounds.left + bounds.width > unobstructedWidth() - 16 ||
      bounds.top < 54 ||
      bounds.top + bounds.height > size.height - 54
    ) {
      fitImages(unobstructedWidth(), source ? [source, node] : [node])
    }
  }
  session.operations.push(node)
  selectImage(node)
  activeWireEditor.value = null
  galleryOpen.value = false
}

function previewImageDimensions(widthPx?: number, heightPx?: number) {
  const aspectRatio = widthPx && heightPx && widthPx > 0 && heightPx > 0 ? widthPx / heightPx : 1
  const maxSide = 300
  return {
    width: maxSide * Math.min(1, aspectRatio),
    height: maxSide / Math.max(1, aspectRatio),
  }
}

const dragPreview = computed(() => {
  const item = activeCanvasDrag.value
  if (!item) {
    return null
  }
  if (item.kind === 'tool') {
    const node = newOperation(item.tool, 0)
    return { kind: 'operation' as const, node, width: node.width, height: node.height }
  }
  if (item.kind === 'gallery') {
    const { width, height } = previewImageDimensions(item.asset.width, item.asset.height)
    return {
      kind: 'image' as const,
      label: item.asset.label ?? item.asset.name,
      meta: item.asset.width && item.asset.height ? `${item.asset.width}×${item.asset.height}` : '',
      preview: imagePreview(item.asset),
      width,
      height,
    }
  }
  if (item.material.imageUrl || item.material.thumbnail) {
    const { width, height } = previewImageDimensions(
      item.material.asset.width,
      item.material.asset.height,
    )
    return {
      kind: 'image' as const,
      label: item.material.asset.label,
      meta: '',
      preview: favoritePreview(item.material.imageUrl || item.material.thumbnail),
      width,
      height,
    }
  }
  const node = newOperation('generate', 0)
  if (item.material.request) {
    node.request = JSON.parse(JSON.stringify(item.material.request))
  }
  return { kind: 'operation' as const, node, width: node.width, height: node.height }
})

const dragPreviewStyle = computed(() => {
  const preview = dragPreview.value
  const cursor = canvasDragPointer.value
  if (!preview || !cursor) {
    return null
  }
  return {
    left: `${cursor.x - (preview.width * zoom.value) / 2}px`,
    top: `${cursor.y - (preview.height * zoom.value) / 2}px`,
    width: `${preview.width}px`,
    height: `${preview.height}px`,
    transform: `scale(${zoom.value})`,
  }
})

function dragTool(event: DragEvent, kind: CanvasTool) {
  event.dataTransfer?.setData(dragToolMime, kind)
  writeCanvasDrag(event, { kind: 'tool', tool: kind })
}

function dragGalleryAsset(event: DragEvent, asset: CanvasGalleryAsset) {
  if (!event.dataTransfer) {
    return
  }
  event.dataTransfer.setData(DRAG_ASSET_MIME, JSON.stringify(asset))
  writeCanvasDrag(event, { kind: 'gallery', asset })
}

function dragFavoriteMaterial(event: DragEvent, material: FavoriteMaterial) {
  if (!event.dataTransfer) {
    return
  }
  event.dataTransfer.setData(
    dragFavoriteMime,
    JSON.stringify({
      favoriteId: material.asset.favoriteId,
      label: material.asset.label,
      hasThumbnail: Boolean(material.imageUrl),
      request: material.request,
    }),
  )
  writeCanvasDrag(event, { kind: 'favorite', material })
}

async function importFile(file: File, atPoint?: CanvasPoint) {
  if (file.size > 40 * 1024 * 1024) {
    throw new Error('图片不能超过 40 MB')
  }
  await trackCanvasInsertion(props.session, async () => {
    const image = await window.canvasApi.imagesImport(
      new Uint8Array(await file.arrayBuffer()),
      DEFAULT_COLLECTION,
    )
    placeImage(
      {
        kind: 'gallery',
        name: image.name,
        width: image.width,
        height: image.height,
        label: file.name,
      },
      atPoint,
    )
  })
}

async function placeChatAttachment(
  file: Extract<CanvasAiAttachment, { kind: 'image' }>,
): Promise<CanvasImage> {
  const session = props.session
  const findExisting = () =>
    session.images.find(
      (image) => image.asset.kind === 'gallery' && image.asset.name === file.imageName,
    )
  const existing = findExisting()
  if (existing) {
    return existing
  }
  let placed: CanvasImage | undefined
  await trackCanvasInsertion(session, async () => {
    const asset: CanvasGalleryAsset = { kind: 'gallery', name: file.imageName, label: file.label }
    const picture = new Image()
    picture.src = canvasImageUrl(asset)
    await picture.decode()
    placed = findExisting()
    if (!placed) {
      if (!viewport.value?.isConnected || props.session !== session) {
        throw new Error('请返回原画布后再添加附件')
      }
      placeImage({ ...asset, width: picture.naturalWidth, height: picture.naturalHeight })
      placed = findExisting()
    }
  })
  if (!placed) {
    throw new Error('附件未能放入当前画布')
  }
  return placed
}

async function pickFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  const point = importPoint
  importPoint = undefined
  try {
    for (const [index, file] of files.entries()) {
      const at = point && { x: point.x + index * 24, y: point.y + index * 24 }
      await importFile(file, at)
    }
  } catch (reason) {
    reportError(reason)
  }
}

async function dropOnCanvas(event: DragEvent) {
  const transfer = event.dataTransfer
  clearCanvasDrag()
  if (!transfer) {
    return
  }
  const dropWorld = worldPoint(event)

  const kind = transfer.getData(dragToolMime)
  if (Object.hasOwn(CANVAS_TOOLS, kind)) {
    placeOperation(kind as CanvasTool, event)
    return
  }

  const assetJson = transfer.getData(DRAG_ASSET_MIME)
  if (assetJson) {
    try {
      const asset = JSON.parse(assetJson) as CanvasGalleryAsset
      placeImage(asset, dropWorld)
    } catch (reason) {
      reportError(reason)
    }
    return
  }

  const favoriteJson = transfer.getData(dragFavoriteMime)
  if (favoriteJson) {
    try {
      const payload = JSON.parse(favoriteJson) as {
        favoriteId: string
        label: string
        hasThumbnail: boolean
        request?: NaiGenRequest
      }
      if (payload.hasThumbnail) {
        await insertFavoriteImage(payload.favoriteId, payload.label, dropWorld)
      } else if (payload.request) {
        placeOperation('generate', event, payload.request)
      }
    } catch (reason) {
      reportError(reason)
    }
    return
  }

  try {
    for (const file of Array.from(transfer.files)) {
      await importFile(file, dropWorld)
    }
  } catch (reason) {
    reportError(reason)
  }
}

function assetTitle(asset: CanvasAsset) {
  return asset.kind === 'favorite' ? asset.label : asset.name
}

function favoritePreview(url?: string): CanvasPreview {
  return url ? { state: 'ready', url } : { state: 'failed' }
}

function originalPreview(asset: CanvasGalleryAsset): CanvasPreview {
  const url = new URL(canvasImageUrl(versionedAsset(asset)))
  if (galleryRevision.value) {
    url.searchParams.set('revision', String(galleryRevision.value))
  }
  return { state: 'ready', url: url.href }
}

function imagePreview(asset: CanvasAsset) {
  return asset.kind === 'favorite'
    ? favoritePreview(favoriteUrlFor(asset.favoriteId))
    : (previewFor(asset) ?? originalPreview(asset))
}

function nodePreview(asset: CanvasAsset, bounds: { width: number; height: number }) {
  if (asset.kind === 'gallery' && !fitsCanvasThumbnail(bounds.width, bounds.height)) {
    return originalPreview(asset)
  }
  return imagePreview(asset)
}

function operationSourcePreview(node: CanvasOperation, bounds: { width: number; height: number }) {
  if (node.sourceId === null) {
    return undefined
  }
  const source = props.session.images.find((image) => image.id === node.sourceId)
  return source ? nodePreview(source.asset, bounds) : undefined
}

watch(
  galleryOpen,
  (open) => {
    if (open) {
      if (compactLayout.matches) {
        aiOpen.value = false
      }
      galleryHeading.value?.focus()
    } else {
      focusViewport()
    }
  },
  { flush: 'post' },
)

function toggleGallery() {
  galleryOpen.value = !galleryOpen.value
}

watch(
  [galleryOpen, materialSource, galleryBody, favoritesBody, collection, sourceHasItems],
  ([open, source], _previous, onCleanup) => {
    const container = source === 'gallery' ? galleryBody.value : favoritesBody.value
    if (!open || !container || !sourceHasItems.value) {
      return
    }
    container.scrollTop = materialView.scroll[source]
    const onScroll = () => {
      if (!container.clientHeight) {
        return
      }
      materialView.scroll[source] = container.scrollTop
      if (container.scrollHeight - container.scrollTop - container.clientHeight < 140) {
        if (source === 'gallery') {
          loadMoreGallery()
        } else {
          loadMoreFavorites()
        }
      }
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    onCleanup(() => container.removeEventListener('scroll', onScroll))
    if (source === 'gallery') {
      const observer = new ResizeObserver(([entry]) => {
        // Three square columns with 8px gaps in .canvas-gallery-grid.
        galleryRowHeight.value = Math.max(1, (entry.contentRect.width + 8) / 3)
        galleryBodyHeight.value = entry.contentRect.height
      })
      observer.observe(container)
      onCleanup(() => observer.disconnect())
    }
  },
  { flush: 'post' },
)

function refreshMaterials() {
  if (browsingGallery.value) {
    refreshGallery()
  } else {
    refreshFavorites()
  }
}

async function placeFavorite() {
  const favorite = selectedFavorite.value
  if (!favorite?.imageUrl) {
    return
  }
  try {
    await insertFavoriteImage(favorite.asset.favoriteId, favorite.asset.label)
  } catch (reason) {
    reportError(reason)
  }
}

function insertFavoriteImage(id: string, label: string, point?: CanvasPoint) {
  return trackCanvasInsertion(props.session, async () => {
    const asset = await window.canvasApi.favoriteImage(id)
    placeImage({ ...asset, label }, point)
  })
}

function unobstructedWidth() {
  return size.width
}

function placeImage(asset: CanvasAsset, atPoint?: CanvasPoint) {
  addImage(asset, unobstructedWidth(), atPoint)
  focusViewport()
}

function highlightLocated(id: number) {
  clearTimeout(locateTimer)
  locatedId.value = id
  locateTimer = setTimeout(() => {
    locatedId.value = undefined
  }, 900)
}

function showResult(id: number) {
  const result = props.session.images.filter((image) => image.operationId === id).at(-1)
  const node = props.session.operations.find((item) => item.id === id)
  if (!result || !node) {
    return
  }
  const source = props.session.images.find((item) => item.id === node.sourceId)
  fitImages(unobstructedWidth(), source ? [source, node, result] : [node, result])
  selectImage(result)
  highlightLocated(result.id)
}

function openOperationDialog(node: CanvasOperation, tab: OperationDialogTab) {
  activeWireEditor.value = null
  dialogNode.value = node
  dialogTab.value = tab
}

function bindGallerySource(galleryImage: NaiImage) {
  const card = dialogNode.value
  if (!card || runningCards.has(card)) {
    return
  }
  const session = props.session
  let image = session.images.find(
    (item) => item.asset.kind === 'gallery' && item.asset.name === galleryImage.name,
  )
  if (!image) {
    const { width, height } = previewImageDimensions(galleryImage.width, galleryImage.height)
    const y = card.y + (card.height - height) / 2
    let x = card.x - width - 48
    // 从盒子左侧向外找空位，保留已有节点的位置。
    const row = [...session.operations, ...session.images]
      .filter((item) => item.y < y + height + 24 && item.y + item.height + 24 > y)
      .sort((first, second) => second.x - first.x)
    for (const item of row) {
      if (x < item.x + item.width + 24 && x + width + 24 > item.x) {
        x = item.x - width - 48
      }
    }
    addImage(
      {
        kind: 'gallery',
        name: galleryImage.name,
        width: galleryImage.width,
        height: galleryImage.height,
        modifiedAt: galleryImage.createdAt,
      },
      unobstructedWidth(),
      { x: x + width / 2, y: y + height / 2 },
    )
    image = session.images.at(-1)
    selectImage(card)
  }
  if (image) {
    connectImageToOperation(card, image, 'img2img')
    cardErrors.delete(card)
  }
}

function closeOperationDialog() {
  dialogNode.value = null
  focusViewport()
}

async function openSelectedPrimaryTool(node: CanvasOperation) {
  selectImage(node)
  await nextTick()
  toolbarRef.value?.openPrimaryTool()
}

async function openAiDrawer() {
  if (compactLayout.matches) {
    galleryOpen.value = false
  }
  aiOpen.value = true
  await nextTick()
  aiDrawerRef.value?.focusInput()
}

function closeAiDrawer() {
  aiOpen.value = false
  focusViewport()
}

function focusAiNode(id: number, tab?: OperationDialogTab) {
  const operation = props.session.operations.find((node) => node.id === id)
  const box = operation ?? props.session.images.find((image) => image.id === id)
  if (!box) {
    toast('该节点已从画布移除')
    return
  }
  selectImage(box)
  fitImages(unobstructedWidth(), [box])
  highlightLocated(box.id)
  if (tab && operation) {
    openOperationDialog(operation, tab)
  }
}

async function focusAiReference(reference: CanvasAiNodeReference) {
  if (!reference.outputId) {
    focusAiNode(reference.sourceId ?? reference.id)
    return
  }
  const operation = props.session.operations.find((node) => node.id === reference.id)
  const output =
    operation &&
    allOperationOutputs(props.session, operation).find((entry) => entry.id === reference.outputId)
  if (!operation || !output) {
    toast('这次引用的结果版本已移除')
    return
  }
  if (operation.outputMode === 'branch') {
    const branch = props.session.images.find(
      (image) =>
        image.operationId === operation.id &&
        image.asset.kind === 'gallery' &&
        image.asset.name === output.asset.name &&
        image.workspaceId === output.workspaceId &&
        image.versionId === output.versionId,
    )
    if (branch) {
      focusAiNode(branch.id)
      return
    }
  }
  focusAiNode(operation.id)
  await nextTick()
  await toolbarRef.value?.revealVersion(output)
}

function handleAiEdit(
  edit: CanvasAiEdit,
  guard: CanvasAiEditGuard,
  done: (targets: CanvasAiAppliedTarget[], error?: string) => void,
) {
  try {
    const result = history.transaction(() =>
      applyCanvasAiEdit(props.session, edit, worldPoint(), guard),
    )
    if (result.selectedId !== null) {
      const target = props.session.operations.find((item) => item.id === result.selectedId)
      if (target) {
        selectImage(target)
      }
    }
    if (result.focusBoxes.length) {
      fitImages(unobstructedWidth(), result.focusBoxes)
    }
    if (result.summaries.length) {
      toast(`画布已更新：${result.summaries.slice(0, 2).join(' · ')}`)
    }
    done(result.targets)
  } catch (reason) {
    done([], cleanErr(reason))
  }
}

function handleViewportPointerDown(event: PointerEvent) {
  activeWireEditor.value = null
  beginGesture(event)
}

function recenterImages() {
  if (overviewOpen.value) {
    closeOverview()
    return
  }
  if (fitImages(unobstructedWidth()) === false) {
    overviewOpen.value = true
    return '已打开画布全览，可定位节点或再次定位全部以返回编辑。'
  }
}

function closeOverview() {
  overviewOpen.value = false
  nextTick(focusViewport).catch(reportError)
}

function navigateOverview(point: CanvasPoint, nodeId?: number) {
  centerOn(point)
  if (nodeId !== undefined) {
    const box =
      props.session.images.find((item) => item.id === nodeId) ??
      props.session.operations.find((item) => item.id === nodeId)
    if (box) {
      selectImage(box)
      highlightLocated(box.id)
    }
  }
}

function resetZoom() {
  setZoom(1)
}

let importPoint: CanvasPoint | undefined

function triggerFileImport(point?: CanvasPoint) {
  importPoint = point
  imageInput.value?.click()
}

const contextMenu = ref<{ screen: CanvasPoint; world: CanvasPoint; serial: number }>()
let menuSerial = 0
function openCanvasMenu(event: MouseEvent) {
  const element = event.target instanceof Element ? event.target : null
  const nodeId = Number(element?.closest<HTMLElement>('[data-port-node]')?.dataset.portNode)
  const session = props.session
  selectImage(
    session.images.find((image) => image.id === nodeId) ??
      session.operations.find((node) => node.id === nodeId),
  )
  activeWireEditor.value = null
  toolbarRef.value?.closeTool()
  focusViewport()
  contextMenu.value = {
    screen: { x: event.clientX, y: event.clientY },
    world: worldPoint(event),
    serial: ++menuSerial,
  }
}

function closeCanvasMenu() {
  contextMenu.value = undefined
}

function nudgeSelection(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    gestureType.value ||
    wireDrag.value ||
    activeWireEditor.value ||
    contextMenu.value ||
    dialogNode.value ||
    activeCanvasDrag.value ||
    document.querySelector('dialog[open]')
  ) {
    return
  }
  const target = selectedTarget.value
  const direction = nudgeKeys.get(event.key)
  if (!target || !direction) {
    return
  }
  const box = target.kind === 'image' ? target.image : target.node
  event.preventDefault()
  event.stopPropagation()
  history.coalesce(box.id, () => nudgeBox(box, direction, event.shiftKey))
}

function nudgeBox(box: CanvasBox, direction: CanvasPoint, large = false) {
  const distance = large ? 10 : 1
  box.x += direction.x * distance
  box.y += direction.y * distance
}

const nudgeDirections = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
}
const nudgeKeys = new Map(
  Object.entries(nudgeDirections).map(([name, vector]) => [
    'Arrow' + name.charAt(0).toUpperCase() + name.slice(1),
    vector,
  ]),
)

function canvasCommandBlocked(kind?: CanvasCommandRequest['action']['kind']) {
  const navigating = kind === 'fit_all' || kind === 'select_node'
  const modals = document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]')
  return !!(
    dialogNode.value ||
    gestureType.value ||
    wireDrag.value ||
    activeWireEditor.value ||
    activeCanvasDrag.value ||
    contextMenu.value ||
    [...modals].some((dialog) => !navigating || !dialog.hasAttribute('data-canvas-overview'))
  )
}

async function addNodeToAiChat(id: number, outputId?: string) {
  const reference = outputId ? { id, outputId } : canvasAiNodeReference(props.session, id)
  await openAiDrawer()
  if (!aiDrawerRef.value) {
    throw new Error('画布 AI 面板尚未就绪')
  }
  aiDrawerRef.value.attachNodeReference(reference)
  return reference
}

async function runCanvasCommand(
  request: CanvasCommandRequest,
): Promise<Partial<CanvasCommandResult>> {
  if (canvasCommandBlocked(request.action.kind)) {
    throw new Error('画布正在编辑或操作中，请稍后再试')
  }
  const action = request.action
  const session = props.session
  if (action.kind === 'fit_all') {
    if (!size.width || !size.height) {
      throw new Error('画布视口尚未就绪，请稍后重新定位')
    }
    return { message: recenterImages() }
  }
  if (action.kind === 'undo' || action.kind === 'redo') {
    if (!travelHistory(action.kind === 'redo')) {
      throw new Error(action.kind === 'redo' ? '当前没有可以重做的编辑' : '当前没有可以撤销的编辑')
    }
    return {}
  }
  if (action.kind === 'place_image') {
    const { name, width, height, createdAt } = action.image
    placeImage({ kind: 'gallery', name, width, height, modifiedAt: createdAt })
    return { nodeId: session.selectedId ?? undefined, imageName: name }
  }
  if (action.kind === 'add_ai_reference') {
    const reference = await addNodeToAiChat(action.nodeId, action.outputId)
    return { nodeId: reference.id, outputId: reference.outputId, aiOpen: true }
  }
  if (action.kind === 'set_ai_drawer') {
    if (action.open) {
      await openAiDrawer()
    } else {
      closeAiDrawer()
    }
    await nextTick()
    return { aiOpen: aiOpen.value }
  }
  if (
    action.kind === 'ask_ai' ||
    action.kind === 'propose_edit' ||
    action.kind === 'apply_proposal'
  ) {
    await openAiDrawer()
    if (!aiDrawerRef.value) {
      throw new Error('画布 AI 面板尚未就绪')
    }
    return aiDrawerRef.value.runCanvasCommand(request)
  }
  if (
    action.kind === 'select_node' ||
    action.kind === 'nudge_node' ||
    action.kind === 'run_operation'
  ) {
    const node = session.operations.find((item) => item.id === action.nodeId)
    const box = node ?? session.images.find((item) => item.id === action.nodeId)
    if (!box) {
      throw new Error('画布节点已移除，请重新读取画布')
    }
    if (action.kind === 'nudge_node') {
      selectImage(box)
      nudgeBox(box, nudgeDirections[action.direction], action.large)
      focusViewport()
      return { nodeId: box.id }
    }
    if (action.kind === 'select_node') {
      if (overviewOpen.value) {
        closeOverview()
      }
      if (action.outputId !== undefined) {
        if (
          !node ||
          !allOperationOutputs(session, node).some((output) => output.id === action.outputId)
        ) {
          throw new Error('该卡片不存在指定结果版本')
        }
        await focusAiReference({ id: box.id, outputId: action.outputId })
      } else {
        focusAiNode(box.id)
      }
      return { nodeId: box.id, outputId: action.outputId }
    }
    if (!node || runningCards.has(node)) {
      throw new Error('请选择可执行且空闲的操作卡')
    }
    focusAiNode(node.id)
    await nextTick()
    if (!toolbarRef.value || session.selectedId !== node.id) {
      throw new Error('操作卡已变化，请重新读取画布')
    }
    const workspaceId = await toolbarRef.value.runOperation(request.requestId)
    const output = node.outputs?.filter((item) => item.workspaceId === workspaceId).at(-1)
    if (!workspaceId || !output) {
      throw new Error('本次操作没有返回新图片，请核对任务、工作台和余额')
    }
    return {
      nodeId: node.id,
      workspaceId,
      outputId: output.id,
      versionId: output.versionId,
      imageName: output.asset.name,
    }
  }
  throw new Error('当前画布视图不支持此操作')
}

defineExpose({ runCanvasCommand, canvasCommandBlocked })

function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function snapshotTarget(target: SelectedCanvasTarget): CanvasClipboardItem {
  if (target.kind === 'image') {
    return { kind: 'image', image: cloneValue(target.image) }
  }
  const source = props.session.images.find((image) => image.id === target.node.sourceId)
  const node = cloneValue({
    ...target.node,
    outputs: [],
    lastRun: undefined,
    activeOutputId: undefined,
  })
  return { kind: 'operation', node, source: source && cloneValue(source), originTab: props.tabId }
}

function placeClipboardItem(item: CanvasClipboardItem, point?: CanvasPoint) {
  const session = props.session
  const copy = cloneValue(item)
  const box = copy.kind === 'operation' ? copy.node : copy.image
  box.id = session.nextImageId++
  if (point) {
    box.x = point.x - box.width / 2
    box.y = point.y - box.height / 2
  } else {
    box.x += box.width + 40
    box.x = freePosition(session, box)
  }
  if (copy.kind === 'image') {
    delete copy.image.operationId
    session.images.push(copy.image)
  } else {
    if (copy.originTab !== props.tabId) {
      delete copy.node.referenceBindings
    }
    const source = copy.source
    if (source) {
      const original = source.asset
      const matching = session.images.filter(({ asset }) =>
        original.kind === 'gallery'
          ? asset.kind === 'gallery' && asset.name === original.name
          : asset.kind === 'favorite' && asset.favoriteId === original.favoriteId,
      )
      let bound = matching.find((image) => image.id === source.id) ?? matching[0]
      if (!bound) {
        bound = { ...source, id: session.nextImageId++, x: box.x - source.width - 40, y: box.y }
        delete bound.operationId
        session.images.push(bound)
      }
      copy.node.sourceId = bound.id
    } else {
      copy.node.sourceId = null
    }
    session.operations.push(copy.node)
  }
  selectImage(box)
  focusViewport()
}

function selectExtracted(image: CanvasImage) {
  selectImage(image)
  const bounds = getImageBounds(image)
  if (
    bounds.left < 0 ||
    bounds.left + bounds.width > unobstructedWidth() ||
    bounds.top < 50 ||
    bounds.top + bounds.height > size.height
  ) {
    fitImages(unobstructedWidth(), [image])
  }
  focusViewport()
}

async function imageFileAction(action: 'copy' | 'save' | 'reveal', asset: CanvasAsset) {
  const file =
    asset.kind === 'gallery' ? asset : await window.canvasApi.favoriteImage(asset.favoriteId)
  if (action === 'copy') {
    const copied = await window.canvasApi.naiCopyImage(file.name)
    toast(copied ? '图片已复制到系统剪贴板' : '未能复制图片')
  } else if (action === 'save') {
    if (await window.canvasApi.naiSaveAs(file.name)) {
      toast('图片已另存')
    }
  } else {
    await window.canvasApi.naiReveal(file.name)
  }
}

async function createFromRecipe(image: CanvasImage) {
  await trackCanvasInsertion(props.session, async () => {
    const recipe =
      image.asset.kind === 'gallery' ? await window.canvasApi.naiRecipe(image.asset.name) : null
    if (!recipe) {
      toast('这张图片没有可载入的生成配方')
      return
    }
    placeOperation('generate', undefined, recipe.request, {
      point: { x: image.x + image.width + 168, y: image.y + 112 },
    })
  })
}

const menuGroups = computed<CanvasMenuItem[][]>(() => {
  const session = props.session
  const target = selectedTarget.value
  const point = contextMenu.value?.world
  const source = target?.kind === 'image' ? target.image : undefined
  const newNodes: CanvasMenuItem = {
    label: source ? '以此图新建' : '新建节点',
    children: CANVAS_PALETTE_TOOLS.map((kind) => ({
      label: source && kind === 'generate' ? '生图（图生图）' : operationLabel(kind),
      run: () => placeOperation(kind, undefined, undefined, source ? { source } : { point }),
    })),
  }
  const paste: CanvasMenuItem = {
    label: '粘贴',
    shortcut: 'Ctrl+V',
    disabled: !canvasClipboard.value,
    run: () => {
      if (canvasClipboard.value) {
        placeClipboardItem(canvasClipboard.value, point ?? worldPoint())
      }
    },
  }
  if (!target) {
    return [
      [newNodes],
      [
        {
          label: '从素材库选择',
          run: () => {
            galleryOpen.value = true
          },
        },
        { label: '本地上传图片', run: () => triggerFileImport(point) },
      ],
      [paste],
      [
        {
          label: '定位全部元素',
          run: () => {
            recenterImages()
          },
        },
        { label: '恢复 100% 缩放', run: resetZoom },
      ],
    ]
  }
  const addToChat: CanvasMenuItem = {
    label: '添加到 AI 对话',
    run: async () => {
      const id = target.kind === 'image' ? target.image.id : target.node.id
      await addNodeToAiChat(id)
    },
  }
  const copy: CanvasMenuItem = {
    label: '复制',
    shortcut: 'Ctrl+C',
    run: () => {
      canvasClipboard.value = snapshotTarget(target)
      toast('已复制到画布剪贴板')
    },
  }
  const duplicate: CanvasMenuItem = {
    label: '创建副本',
    shortcut: 'Ctrl+D',
    run: () => placeClipboardItem(snapshotTarget(target)),
  }
  const remove: CanvasMenuItem = {
    label: '删除',
    shortcut: 'Delete',
    danger: true,
    run: removeSelected,
    disabled: !!removalLockReason.value,
    title: removalLockReason.value,
  }
  const fileItem = (
    action: 'copy' | 'save' | 'reveal',
    label: string,
    asset?: CanvasAsset,
  ): CanvasMenuItem => ({
    label,
    shortcut: action === 'copy' ? 'Ctrl+Shift+C' : undefined,
    disabled: !asset,
    run: () => asset && imageFileAction(action, asset),
  })
  if (target.kind === 'image') {
    const image = target.image
    return [
      [addToChat],
      [copy, duplicate, fileItem('copy', '复制图片到系统剪贴板', image.asset), paste],
      [newNodes, { label: '载入该图提示词新建生图盒', run: () => createFromRecipe(image) }],
      [fileItem('save', '另存为…', image.asset), fileItem('reveal', '在文件夹中显示', image.asset)],
      [remove],
    ]
  }
  const node = target.node
  const history = allOperationOutputs(session, node)
  const output = activeOperationOutput(node, history)
  const base = session.images.find((image) => image.id === node.sourceId)
  const useBase = !!base && (!output || node.outputMode === 'branch')
  const asset = useBase ? base.asset : output?.asset
  const extract: CanvasMenuItem = {
    label: '复制为图片',
    disabled: !asset,
    run: () => {
      let image: CanvasImage | undefined
      if (useBase) {
        image = {
          ...cloneValue(base),
          id: session.nextImageId++,
          x: node.x + node.width + 40,
          y: node.y,
        }
        delete image.operationId
        image.x = freePosition(session, image)
        session.images.push(image)
      } else {
        image = extractOutputAsCanvasImage(session, node, output)
      }
      if (image) {
        canvasClipboard.value = snapshotTarget({ kind: 'image', image })
        selectExtracted(image)
      }
    },
  }
  const actions: CanvasMenuItem[] = [
    {
      label: '立即执行',
      disabled: runningCards.has(node),
      run: async () => {
        await toolbarRef.value?.runOperation()
      },
    },
    { label: '编辑提示词与参数', run: () => openOperationDialog(node, 'prompt') },
  ]
  if (history.length) {
    actions.push({
      label: '查看历史版本 (' + history.length + ')',
      run: () => toolbarRef.value?.openHistory(),
    })
  }
  actions.push(fileItem('save', '另存图片…', output?.asset))
  return [
    [addToChat],
    [copy, duplicate, extract, fileItem('copy', '复制图片到系统剪贴板', asset), paste],
    actions,
    [remove],
  ]
})

function handleCanvasShortcut(event: KeyboardEvent) {
  const element = event.target instanceof Element ? event.target : null
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    dialogNode.value ||
    document.querySelector('dialog[open]') ||
    element?.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], .ai-drawer, .canvas-gallery',
    )
  ) {
    return
  }
  const key = event.key.toLowerCase()
  if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) {
      travelHistory(key === 'y' || event.shiftKey)
    }
    return
  }
  let shortcut: string
  if ((event.ctrlKey || event.metaKey) && ['c', 'd', 'v'].includes(event.key.toLowerCase())) {
    shortcut = 'Ctrl+' + (event.shiftKey ? 'Shift+' : '') + event.key.toUpperCase()
  } else if (
    ['Delete', 'Backspace'].includes(event.key) &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey
  ) {
    shortcut = 'Delete'
  } else {
    return
  }
  const item = menuGroups.value.flat().find((entry) => entry.shortcut === shortcut)
  if (!item?.run || (item.disabled && shortcut !== 'Delete')) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) {
    closeCanvasMenu()
    Promise.resolve().then(item.run).catch(reportError)
  }
}

function trackAltKey(event: KeyboardEvent) {
  altPressed.value = event.altKey
}

function resetAltKey() {
  altPressed.value = false
}

onMounted(() => {
  window.addEventListener('keydown', handleCanvasShortcut, true)
  window.addEventListener('keydown', trackAltKey, true)
  window.addEventListener('keyup', trackAltKey, true)
  window.addEventListener('blur', resetAltKey)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleCanvasShortcut, true)
  window.removeEventListener('keydown', trackAltKey, true)
  window.removeEventListener('keyup', trackAltKey, true)
  window.removeEventListener('blur', resetAltKey)
})

function handleEscape(event: KeyboardEvent) {
  if (activeCanvasDrag.value) {
    event.stopPropagation()
    clearCanvasDrag()
  } else if (cancelWireDrag()) {
    event.stopPropagation()
  } else if (cancelGesture()) {
    event.stopPropagation()
  } else if (activeWireEditor.value) {
    event.stopPropagation()
    activeWireEditor.value = null
  } else if (toolbarRef.value?.closeTool()) {
    event.stopPropagation()
  } else if (aiOpen.value) {
    event.stopPropagation()
    closeAiDrawer()
  } else if (galleryPanel.value?.contains(document.activeElement)) {
    event.stopPropagation()
    toggleGallery()
  } else if (props.session.selectedId !== null) {
    event.stopPropagation()
    selectImage()
  }
}

onBeforeUnmount(() => {
  stopWireListeners()
  clearCanvasDrag()
})
</script>

<template>
  <section
    class="infinite-canvas"
    :class="{ 'has-drawer': galleryOpen, 'has-ai-drawer': aiOpen }"
    aria-label="无限画布"
    @keydown.esc="handleEscape"
  >
    <Transition name="canvas-drawer">
      <aside
        v-if="materialView.opened"
        v-show="galleryOpen"
        :id="galleryId"
        ref="galleryPanel"
        class="canvas-gallery"
        :inert="!galleryOpen"
        :aria-labelledby="galleryTitleId"
      >
        <header class="canvas-gallery-header">
          <h2
            :id="galleryTitleId"
            ref="galleryHeading"
            tabindex="-1"
          >
            素材库
          </h2>
          <div class="canvas-gallery-header-actions">
            <button
              class="icon-btn sm"
              type="button"
              aria-label="刷新素材"
              title="刷新素材"
              @click="refreshMaterials"
            >
              <Icon
                name="refresh"
                :size="15"
              />
            </button>
            <button
              class="icon-btn sm"
              type="button"
              aria-label="导入本机图片"
              title="导入本机图片"
              @click="triggerFileImport()"
            >
              <Icon
                name="upload"
                :size="15"
              />
            </button>
            <button
              class="icon-btn sm"
              type="button"
              aria-label="关闭素材库"
              title="关闭素材库"
              @click="toggleGallery"
            >
              <Icon
                name="x"
                :size="15"
              />
            </button>
          </div>
        </header>

        <div class="canvas-gallery-toolbar">
          <div
            v-seg-indicator
            class="seg block canvas-material-sources"
            role="group"
            aria-label="素材来源"
          >
            <button
              class="canvas-source"
              :class="{ on: materialSource === 'gallery' }"
              type="button"
              :aria-pressed="materialSource === 'gallery'"
              @click="materialSource = 'gallery'"
            >
              图集
            </button>
            <button
              class="canvas-source"
              :class="{ on: materialSource === 'favorites' }"
              type="button"
              :aria-pressed="materialSource === 'favorites'"
              @click="materialSource = 'favorites'"
            >
              收藏方案
            </button>
          </div>
          <div
            v-show="materialSource === 'gallery'"
            class="canvas-gallery-filter"
          >
            <ThemeSelect
              :model-value="collection"
              :options="collectionOptions"
              :disabled="!browsingGallery"
              aria-label="选择图集"
              compact
              @update:model-value="selectCollection"
            />
          </div>
        </div>

        <div
          v-if="sourceError"
          class="canvas-gallery-message canvas-gallery-error"
          role="alert"
        >
          <p>{{ sourceError }}</p>
          <button
            class="btn small"
            type="button"
            @click="refreshMaterials"
          >
            重试
          </button>
        </div>
        <p
          v-else-if="sourceLoading && !sourceHasItems"
          class="canvas-gallery-message"
          role="status"
        >
          正在读取素材…
        </p>
        <p
          v-else-if="!sourceHasItems"
          class="canvas-gallery-message"
        >
          {{ materialSource === 'gallery' ? '这个图集还没有图片' : '还没有收藏方案' }}
        </p>
        <div
          v-if="materialView.visited.gallery"
          v-show="materialSource === 'gallery'"
          ref="galleryBody"
          class="canvas-gallery-body"
        >
          <div class="canvas-gallery-grid">
            <button
              v-for="(asset, index) in displayedAssets"
              :key="asset.name"
              type="button"
              class="canvas-gallery-image"
              draggable="true"
              :aria-label="`点击或拖入第 ${index + 1} 张图片到画布`"
              :title="asset.name + '（点击或拖入画布）'"
              :disabled="previewFor(asset)?.state === 'failed'"
              @dragstart="dragGalleryAsset($event, asset)"
              @click="placeImage(asset)"
            >
              <CanvasThumbnail :preview="previewFor(asset)" />
              <span class="canvas-gallery-add">
                <Icon
                  name="plus"
                  :size="14"
                />
              </span>
            </button>
          </div>
          <p
            v-if="displayedAssets.length"
            class="canvas-gallery-scroll-hint"
          >
            已加载 {{ displayedAssets.length }} / {{ galleryTotalCount }} 张{{
              galleryHasMore ? ' · 向下滚动加载更多' : ''
            }}
          </p>
        </div>
        <div
          v-if="materialView.visited.favorites"
          v-show="materialSource === 'favorites'"
          ref="favoritesBody"
          class="canvas-gallery-body"
        >
          <div class="canvas-favorite-list">
            <button
              v-for="material in displayedFavorites"
              :key="material.asset.favoriteId"
              class="canvas-favorite"
              type="button"
              draggable="true"
              :title="material.asset.label + '（可拖入画布）'"
              :aria-pressed="selectedFavorite?.asset.favoriteId === material.asset.favoriteId"
              @dragstart="dragFavoriteMaterial($event, material)"
              @click="selectFavorite(material.asset.favoriteId)"
            >
              <span class="canvas-favorite-preview">
                <CanvasThumbnail
                  v-if="material.thumbnail"
                  :preview="favoritePreview(material.thumbnail)"
                />
                <Icon
                  v-else
                  name="file"
                  :size="16"
                />
              </span>
              <span class="canvas-favorite-name">{{ material.asset.label }}</span>
            </button>
          </div>
          <p
            v-if="displayedFavorites.length"
            class="canvas-gallery-scroll-hint"
          >
            已加载 {{ displayedFavorites.length }} / {{ favoritesTotalCount }} 项{{
              favoritesHasMore ? ' · 向下滚动加载更多' : ''
            }}
          </p>
          <section
            v-if="selectedFavorite"
            class="canvas-favorite-detail"
            aria-label="收藏方案详情"
          >
            <h3>主提示词</h3>
            <p class="canvas-favorite-prompt">
              {{ selectedFavorite.prompt || '这个方案的主提示词为空' }}
            </p>
            <div class="canvas-favorite-actions">
              <button
                v-if="selectedFavorite.request"
                class="btn small accent"
                type="button"
                @click="placeOperation('generate', undefined, selectedFavorite.request)"
              >
                <Icon
                  name="generate"
                  :size="14"
                />
                创建生图盒
              </button>
              <button
                v-if="selectedFavorite.imageUrl"
                class="btn small"
                type="button"
                @click="placeFavorite"
              >
                <Icon
                  name="plus"
                  :size="14"
                />
                放入画布
              </button>
            </div>
            <p
              v-if="!selectedFavorite.imageUrl"
              class="canvas-favorite-note"
            >
              此收藏没有可用的图片预览。
            </p>
          </section>
        </div>
      </aside>
    </Transition>

    <div class="canvas-surface">
      <div
        ref="viewport"
        class="canvas-viewport"
        :class="{
          'is-panning': gestureType === 'pan',
          'is-moving': gestureType === 'move',
          'is-wiring': Boolean(wireDrag),
          'has-alt-key': altPressed,
        }"
        :style="canvasBackground"
        tabindex="0"
        aria-label="画布视口"
        aria-description="拖动或缩放元素时自动对齐，按住 Alt 暂停吸附。方向键微调选中元素，按住 Shift 每次移动 10 个画布单位"
        @contextmenu.prevent="openCanvasMenu"
        @dragover.prevent
        @drop.prevent="dropOnCanvas"
        @pointerdown.capture="beginRangeDrag"
        @change="finishRangeDrag"
        @focusout="blurRange"
        @pointerdown="handleViewportPointerDown"
        @pointermove="trackCanvasPointer"
        @pointerover="hoverWireTarget($event.target)"
        @pointerout="hoverWireTarget($event.relatedTarget)"
        @focusin="focusedWireId = previewTarget($event.target)?.dataset.wirePreview"
        @focusout.capture="focusedWireId = undefined"
        @pointerleave="pointerPosition = undefined"
        @pointerup="finishGesture"
        @pointercancel="cancelGesture"
        @lostpointercapture="cancelGesture"
        @wheel.prevent="zoomAtPointer"
        @keydown.self="nudgeSelection"
      >
        <svg
          v-if="snapGuides.length"
          class="canvas-snap-guides"
          aria-hidden="true"
        >
          <line
            v-for="(guide, index) in snapGuides"
            :key="index"
            v-bind="guide"
          />
        </svg>
        <svg
          v-if="workflowEdges.length || wirePreviewPath"
          class="canvas-relations"
          aria-label="画布连线"
        >
          <defs v-if="highlightedWorkflowEdges.length && !prefersReducedMotion">
            <linearGradient
              v-for="edge in highlightedWorkflowEdges"
              :id="wireFlowGradientId(edge.id)"
              :key="edge.id"
              gradientUnits="userSpaceOnUse"
              spreadMethod="repeat"
              :x1="edge.startX"
              :y1="edge.startY"
              :x2="wireFlowVector(edge).x2"
              :y2="wireFlowVector(edge).y2"
            >
              <stop
                offset="0%"
                :stop-color="wireFlowStops(edge.role)[0]"
                stop-opacity="0"
              />
              <stop
                offset="36%"
                :stop-color="wireFlowStops(edge.role)[0]"
                stop-opacity="0"
              />
              <stop
                offset="43%"
                :stop-color="wireFlowStops(edge.role)[0]"
                stop-opacity="0.4"
              />
              <stop
                offset="50%"
                :stop-color="wireFlowStops(edge.role)[0]"
                stop-opacity="0.95"
              />
              <stop
                offset="57%"
                :stop-color="wireFlowStops(edge.role)[1]"
                stop-opacity="0.88"
              />
              <stop
                offset="64%"
                :stop-color="wireFlowStops(edge.role)[1]"
                stop-opacity="0"
              />
              <stop
                offset="100%"
                :stop-color="wireFlowStops(edge.role)[1]"
                stop-opacity="0"
              />
              <animateTransform
                attributeName="gradientTransform"
                type="translate"
                from="0 0"
                :to="wireFlowVector(edge).shift"
                dur="2.4s"
                repeatCount="indefinite"
              />
            </linearGradient>
          </defs>
          <g
            v-for="edge in workflowEdges"
            :key="edge.id"
            :class="[
              'wire-' + edge.role,
              {
                active: edge.active,
                'can-disconnect': edge.role !== 'output' && !runningCards.has(edge.node),
              },
            ]"
            :data-wire-preview="edge.id"
          >
            <path
              class="canvas-relation-path"
              :d="edge.path"
            />
            <path
              v-if="edge.active && !prefersReducedMotion"
              class="canvas-wire-flow"
              :d="edge.path"
              :stroke="`url(#${wireFlowGradientId(edge.id)})`"
              aria-hidden="true"
            />
            <path
              class="canvas-wire-hit"
              :d="edge.path"
              :role="edge.role === 'output' ? 'img' : 'button'"
              :tabindex="edge.role === 'output' || runningCards.has(edge.node) ? undefined : 0"
              :aria-label="wireHint(edge)"
              :aria-disabled="edge.role !== 'output' && runningCards.has(edge.node)"
              @pointerdown.left.stop
              @click.stop="activateWire($event, edge)"
              @keydown.enter.stop.prevent="activateWire($event, edge)"
              @keydown.space.stop.prevent="activateWire($event, edge)"
            >
              <title>{{ wireHint(edge) }}</title>
            </path>
            <foreignObject
              v-if="showWireLabels"
              class="canvas-wire-label"
              :x="edge.midX - 80"
              :y="edge.midY - 11"
              width="160"
              height="22"
            >
              <component
                :is="edge.role === 'output' ? 'span' : 'button'"
                class="canvas-wire-pill"
                :type="edge.role === 'output' ? undefined : 'button'"
                :disabled="edge.role !== 'output' && runningCards.has(edge.node)"
                :title="wireHint(edge)"
                @pointerdown.left.stop
                @click.stop="activateWire($event, edge)"
              >
                {{ edge.label }}
              </component>
            </foreignObject>
          </g>
          <path
            v-if="wirePreviewPath"
            class="canvas-relation-path is-preview"
            :d="wirePreviewPath"
          />
        </svg>

        <div
          v-for="port in wireLayout.ports"
          :key="port.key"
          class="canvas-jump-port"
          :class="{ 'is-left': port.side === 'left' }"
          :style="jumpPortStyle(port, size, zoom)"
          @wheel.stop
        >
          <button
            v-for="stub in port.stubs"
            :key="stub.edge.id"
            type="button"
            class="canvas-jump-stub"
            :class="'wire-' + stub.edge.role"
            :data-wire-preview="stub.edge.id"
            :title="`${stub.edge.label} · 点击定位 ${stub.label}`"
            @pointerdown.stop
            @click.stop="locateWireNode(stub.target)"
          >
            {{ stub.label }}
          </button>
        </div>

        <CanvasPortNode
          v-for="{ image, bounds } in visibleImages"
          :key="image.id"
          class="canvas-image-wrap"
          :class="{ 'canvas-target-located': locatedId === image.id }"
          :data-image-id="image.id"
          :data-port-node="image.id"
          :bounds="bounds"
          :selected="image.id === session.selectedId"
          :wiring="Boolean(wireDrag)"
          :pull="magnet?.id === image.id ? magnet : undefined"
          :label="`画布图片 ${image.id}`"
          @wire="(event, side) => startWire(image, event, side)"
          @choose-wire="chooseWire(image)"
        >
          <button
            class="canvas-image"
            :class="{ 'wire-hovered': wireDrag?.target?.id === image.id }"
            type="button"
            :data-canvas-image-id="image.id"
            :aria-label="`画布图片 ${image.id}`"
            :aria-pressed="image.id === session.selectedId"
            @pointerdown.stop="beginGesture($event, image)"
            @keydown.self="nudgeSelection"
            @focus="selectImage(image)"
            @click="selectImage(image)"
          >
            <span
              v-if="bounds.width >= 65"
              class="canvas-image-label"
              :title="assetTitle(image.asset)"
            >
              <Icon
                name="image"
                :size="12"
              />
              <span class="canvas-image-name">{{ image.asset.label ?? `图片 ${image.id}` }}</span>
              <span
                v-if="image.asset.width && image.asset.height && bounds.width >= 160"
                class="canvas-image-meta"
              >
                {{ image.asset.width }}×{{ image.asset.height }}
              </span>
            </span>
            <span class="canvas-image-frame">
              <CanvasThumbnail
                :preview="nodePreview(image.asset, bounds)"
                show-error
              />
            </span>
          </button>
          <button
            class="canvas-resize-handle"
            type="button"
            role="slider"
            aria-label="图片尺寸，方向键调整，Shift 加速"
            :aria-valuenow="Math.round(image.width)"
            :aria-valuetext="`${Math.round(image.width)} × ${Math.round(image.height)}`"
            :aria-valuemin="120"
            :aria-valuemax="1400"
            @keydown="resizeByKey($event, image, imageAspectRatio(image))"
            @pointerdown.stop="beginResize($event, image, imageAspectRatio(image))"
          />
        </CanvasPortNode>

        <CanvasPortNode
          v-for="{ node, bounds } in visibleOperations"
          :key="'op-' + node.id"
          :class="{ 'canvas-target-located': locatedId === node.id }"
          :data-port-node="node.id"
          :bounds="bounds"
          :selected="node.id === session.selectedId"
          :wiring="Boolean(wireDrag)"
          :pull="magnet?.id === node.id ? magnet : undefined"
          :label="`操作盒 ${node.id}`"
          @wire="(event, side) => startWire(node, event, side)"
          @choose-wire="chooseWire(node)"
        >
          <CanvasOperationCard
            :node="node"
            :session="session"
            :source-preview="operationSourcePreview(node, bounds)"
            :image-preview="(asset) => nodePreview(asset, bounds)"
            :reference-badges="sharedReferences.byCard.get(node.id)"
            :badge-preview="imagePreview"
            :selected="node.id === session.selectedId"
            :wire-hovered="wireDrag?.target?.id === node.id"
            :style="{
              width: node.width + 'px',
              height: node.height + 'px',
              transform: 'scale(' + zoom + ')',
            }"
            @drag="beginGesture($event, node)"
            @resize="beginResize($event, node, operationAspectRatio(node), 180, 760)"
            @resize-key="resizeByKey($event, node, operationAspectRatio(node), 180, 760)"
            @nudge="nudgeSelection"
            @select="selectImage(node)"
            @open-primary="openSelectedPrimaryTool(node)"
            @locate-reference="locateWireNode"
            @disconnect-reference="disconnectWire"
          />
        </CanvasPortNode>
      </div>

      <div class="canvas-node-overlay">
        <Transition name="canvas-toolbar">
          <CanvasNodeToolbar
            v-if="
              selectedTarget && selectedBounds && !gestureType && !wireDrag && !activeWireEditor
            "
            ref="toolbarRef"
            :target="selectedTarget"
            :anchor="selectedBounds"
            :viewport-size="size"
            :session="session"
            :title="title"
            :history-preview="previewFor"
            :removal-lock-reason="removalLockReason"
            :edit-range="editRange"
            :image-preview="imagePreview"
            @remove="removeSelected"
            @spawn-operation="placeOperation"
            @start-wire="startWire"
            @choose-wire="chooseWire"
            @open-dialog="openOperationDialog"
            @show-result="showResult"
            @extracted="selectExtracted"
            @dismiss="selectImage()"
          />
        </Transition>

        <CanvasWirePopover
          v-if="activeWireEditor && activeWireImage && activeWireNode"
          :key="`${activeWireImage.id}:${activeWireNode.id}`"
          ref="wireEditorPanel"
          :editor="activeWireEditor"
          :edit-range="editRange"
          :image="activeWireImage"
          :node="activeWireNode"
          :viewport-width="size.width"
          :viewport-height="size.height"
          @update:role="activeWireEditor.role = $event"
          @close="closeWireEditor"
        />
      </div>

      <nav
        class="canvas-tools"
        aria-label="画布工具"
      >
        <button
          v-for="kind in CANVAS_PALETTE_TOOLS"
          :key="kind"
          class="canvas-tool-btn"
          type="button"
          draggable="true"
          :aria-label="'拖入或点击添加' + operationLabel(kind)"
          @dragstart="dragTool($event, kind)"
          @click="placeOperation(kind)"
        >
          <Icon
            :name="TOOL_ICONS[kind]"
            :size="18"
          />
          <span
            class="canvas-tool-tip"
            aria-hidden="true"
          >
            {{ operationLabel(kind) }}
          </span>
        </button>
        <hr />
        <button
          class="canvas-tool-btn"
          :class="{ active: galleryOpen }"
          type="button"
          aria-label="素材库"
          :aria-pressed="galleryOpen"
          @click="toggleGallery"
        >
          <Icon
            name="album"
            :size="18"
          />
          <span
            class="canvas-tool-tip"
            aria-hidden="true"
          >
            素材库
          </span>
        </button>
        <button
          class="canvas-tool-btn"
          type="button"
          aria-label="导入本机图片"
          @click="triggerFileImport()"
        >
          <Icon
            name="upload"
            :size="18"
          />
          <span
            class="canvas-tool-tip"
            aria-hidden="true"
          >
            导入图片
          </span>
        </button>
      </nav>

      <input
        ref="imageInput"
        type="file"
        hidden
        multiple
        accept="image/png,image/jpeg,image/webp"
        @change="pickFiles"
      />

      <div
        class="canvas-zoom"
        role="group"
        aria-label="画布视口控制"
      >
        <button
          type="button"
          class="canvas-zoom-step"
          title="撤销画布编辑 (Ctrl+Z)"
          aria-label="撤销画布编辑"
          :disabled="!canUndo"
          @click="travelHistory(false)"
        >
          <Icon
            name="undo"
            :size="15"
          />
        </button>
        <button
          type="button"
          class="canvas-zoom-step"
          title="重做画布编辑 (Ctrl+Shift+Z)"
          aria-label="重做画布编辑"
          :disabled="!canRedo"
          @click="travelHistory(true)"
        >
          <Icon
            name="redo"
            :size="15"
          />
        </button>
        <span
          class="canvas-dock-divider"
          aria-hidden="true"
        />
        <button
          class="canvas-zoom-step"
          type="button"
          aria-label="缩小"
          :title="`缩小（最低 ${MIN_CANVAS_ZOOM * 100}%）`"
          :disabled="zoom <= MIN_CANVAS_ZOOM"
          @click="zoomBy(1 / 1.25)"
        >
          <Icon
            name="minus"
            :size="15"
          />
        </button>
        <button
          class="canvas-zoom-value"
          type="button"
          aria-label="恢复 100% 缩放"
          :title="`恢复 100% 缩放（编辑范围 ${zoomRange}）`"
          @click="resetZoom"
        >
          {{ zoomPercent }}
        </button>
        <button
          class="canvas-zoom-step"
          type="button"
          aria-label="放大"
          :title="`放大（最高 ${MAX_CANVAS_ZOOM * 100}%）`"
          :disabled="zoom >= MAX_CANVAS_ZOOM"
          @click="zoomBy(1.25)"
        >
          <Icon
            name="plus"
            :size="15"
          />
        </button>
        <span
          class="canvas-dock-divider"
          aria-hidden="true"
        />
        <button
          type="button"
          title="显示或隐藏连线标签"
          aria-label="显示连线标签"
          :aria-pressed="showWireLabels"
          @click="showWireLabels = !showWireLabels"
        >
          <Icon
            name="tag"
            :size="15"
          />
        </button>
        <button
          class="canvas-fit"
          type="button"
          aria-label="定位所有元素"
          title="定位所有元素，超出编辑范围时打开全览"
          @click="recenterImages"
        >
          <Icon
            name="frame"
            :size="16"
          />
        </button>
        <span
          class="canvas-dock-divider"
          aria-hidden="true"
        />
        <span
          class="canvas-count"
          aria-live="polite"
        >
          {{ canvasCountLabel }}
        </span>
      </div>

      <button
        v-if="!aiOpen"
        class="canvas-ai-launcher"
        type="button"
        @click="openAiDrawer"
      >
        <Icon
          name="sparkle"
          :size="16"
        />
        <span>与 AI 对话</span>
      </button>
    </div>

    <Transition name="canvas-ai-drawer">
      <CanvasAiDrawer
        v-if="aiOpen"
        ref="aiDrawerRef"
        :place-attachment="placeChatAttachment"
        :session="session"
        :title="title"
        :chat="chat"
        :image-preview="imagePreview"
        @focus-reference="focusAiReference"
        @close="closeAiDrawer"
        @focus-classic="emit('exit')"
        @apply-edit="handleAiEdit"
        @focus-node="focusAiNode"
        @open-node="focusAiNode"
      />
    </Transition>

    <CanvasOverview
      v-if="overviewOpen"
      :session="session"
      :viewport="visibleWorldViewport"
      @navigate="navigateOverview"
      @close="closeOverview"
    />

    <CanvasContextMenu
      v-if="contextMenu"
      :key="contextMenu.serial"
      :at="contextMenu.screen"
      :groups="menuGroups"
      @close="closeCanvasMenu"
    />

    <CanvasWireTargetDialog
      v-if="wireOrigin"
      :origin="wireTargetLabel(wireOrigin)"
      :options="wireOptions"
      @close="wireOrigin = undefined"
      @connect="finishWireChoice"
    />

    <CanvasOperationDialog
      :node="dialogNode"
      :initial-tab="dialogTab"
      :session="session"
      @close="closeOperationDialog"
      @bind-gallery="bindGallerySource"
    />

    <Teleport to="body">
      <div
        v-if="dragPreview && dragPreviewStyle"
        class="canvas-drag-card"
        :style="dragPreviewStyle"
        aria-hidden="true"
        inert
      >
        <CanvasOperationCard
          v-if="dragPreview.kind === 'operation'"
          :node="dragPreview.node"
          :session="session"
          :selected="false"
          preview
          :style="{
            width: `${dragPreview.width}px`,
            height: `${dragPreview.height}px`,
          }"
        />
        <div
          v-else
          class="canvas-drag-image"
        >
          <span class="canvas-drag-image-label">
            <Icon
              name="image"
              :size="12"
            />
            <span class="canvas-drag-image-name">{{ dragPreview.label }}</span>
            <span
              v-if="dragPreview.meta"
              class="canvas-drag-image-meta"
            >
              {{ dragPreview.meta }}
            </span>
          </span>
          <span class="canvas-drag-image-frame">
            <CanvasThumbnail :preview="dragPreview.preview" />
          </span>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped src="./canvas.css"></style>
