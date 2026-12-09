<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { CanvasBox, CanvasPoint, CanvasSession } from '@shared/canvas-project'
import { canvasReferenceEntries, referenceSourceLookup } from './canvas-reference-bindings'

type Rect = Omit<CanvasBox, 'id'>

interface MapNode {
  box: CanvasBox
  operation: boolean
  links: number[]
}

interface Projection {
  screen: (point: CanvasPoint) => CanvasPoint
  position: (x: number, y: number) => CanvasPoint
  extent: (box: Rect, minimum: number) => Rect
  worldPerPx: number
}

const props = defineProps<{ session: CanvasSession; viewport: Rect }>()
const emit = defineEmits<{ navigate: [point: CanvasPoint]; zoom: [factor: number] }>()

const surfaceEl = ref<HTMLElement>()
const surface = ref({ width: 234, height: 142 })
const dragging = ref(false)
const overViewport = ref(false)

let observer: ResizeObserver | undefined
let activePointerId: number | null = null
let lastPointer: CanvasPoint | null = null

const legacyReferenceSource = computed(() => referenceSourceLookup(props.session.images))
const nodes = computed<MapNode[]>(() => [
  ...props.session.images.map((image) => ({
    box: image,
    operation: false,
    links: image.operationId == null ? [] : [image.operationId],
  })),
  ...props.session.operations.map((node) => {
    const links = new Set(node.referenceBindings?.map((binding) => binding.imageId))
    if (!node.referenceBindings?.length) {
      for (const role of ['precise', 'vibe'] as const) {
        for (const reference of canvasReferenceEntries(node, role)) {
          const image = legacyReferenceSource.value(node, role, reference.imageName)
          if (image) {
            links.add(image.id)
          }
        }
      }
    }
    if (node.sourceId !== null) {
      links.add(node.sourceId)
    }
    return {
      box: node,
      operation: true,
      links: [...links],
    }
  }),
])

function finite(value: number) {
  if (Number.isNaN(value)) {
    return 0
  }
  return Math.max(-Number.MAX_VALUE, Math.min(Number.MAX_VALUE, value))
}

function center(box: Rect): CanvasPoint {
  return { x: finite(box.x + box.width / 2), y: finite(box.y + box.height / 2) }
}

const viewport = computed<Rect>(() => ({
  x: finite(props.viewport.x),
  y: finite(props.viewport.y),
  width: Math.max(0, finite(props.viewport.width)),
  height: Math.max(0, finite(props.viewport.height)),
}))

const liveProjection = computed<Projection>(() => {
  const world = [viewport.value, ...nodes.value.map((node) => node.box)]
  // Normalize before adding extents so widely separated coordinates stay finite.
  let factor = 1
  for (const box of world) {
    factor = Math.max(factor, Math.abs(box.x), Math.abs(box.y), box.width, box.height)
  }
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const box of world) {
    left = Math.min(left, box.x / factor)
    top = Math.min(top, box.y / factor)
    right = Math.max(right, box.x / factor + box.width / factor)
    bottom = Math.max(bottom, box.y / factor + box.height / factor)
  }
  const { width, height } = surface.value
  const padX = 20
  const padY = 16
  const unit = Math.max(
    (right - left) / Math.max(1, width - padX),
    (bottom - top) / Math.max(1, height - padY),
    Number.MIN_VALUE,
  )
  const midX = (left + right) / 2
  const midY = (top + bottom) / 2
  function screen(point: CanvasPoint) {
    return {
      x: width / 2 + (point.x / factor - midX) / unit,
      y: height / 2 + (point.y / factor - midY) / unit,
    }
  }
  function position(x: number, y: number) {
    return {
      x: finite((midX + (x - width / 2) * unit) * factor),
      y: finite((midY + (y - height / 2) * unit) * factor),
    }
  }
  function extent(box: Rect, minimum: number): Rect {
    const mid = screen(center(box))
    const w = Math.max(minimum, box.width / factor / unit)
    const h = Math.max(minimum, box.height / factor / unit)
    return { x: mid.x - w / 2, y: mid.y - h / 2, width: w, height: h }
  }
  return { screen, position, extent, worldPerPx: finite(unit * factor) }
})

const scene = computed(() => {
  const proj = liveProjection.value
  const markers = nodes.value.map((node) => {
    const rect = proj.extent(node.box, 3.5)
    const radius = Math.min(2, Math.min(rect.width, rect.height) * 0.25)
    return { node, rect, radius, middle: center(rect) }
  })
  const byId = new Map(markers.map((marker) => [marker.node.box.id, marker]))
  const edges: string[] = []
  for (const { node, middle } of markers) {
    for (const from of node.links) {
      const start = byId.get(from)?.middle
      if (start) {
        edges.push(
          `M${start.x.toFixed(1)} ${start.y.toFixed(1)}L${middle.x.toFixed(1)} ${middle.y.toFixed(1)}`,
        )
      }
    }
  }
  return { markers, edges: edges.join('') }
})

const viewRect = computed(() => liveProjection.value.extent(viewport.value, 10))

function localCoords(event: PointerEvent): CanvasPoint | null {
  const el = surfaceEl.value
  if (!el) {
    return null
  }
  const bounds = el.getBoundingClientRect()
  if (!bounds.width || !bounds.height) {
    return null
  }
  return {
    x: ((event.clientX - bounds.left) * surface.value.width) / bounds.width,
    y: ((event.clientY - bounds.top) * surface.value.height) / bounds.height,
  }
}

function isInsideViewport(pt: CanvasPoint): boolean {
  const rect = viewRect.value
  const pad = 3
  return (
    pt.x >= rect.x - pad &&
    pt.x <= rect.x + rect.width + pad &&
    pt.y >= rect.y - pad &&
    pt.y <= rect.y + rect.height + pad
  )
}

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0) {
    return
  }
  const el = surfaceEl.value
  const pt = localCoords(event)
  if (!el || !pt) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  activePointerId = event.pointerId
  el.setPointerCapture(event.pointerId)
  dragging.value = true
  lastPointer = pt
  overViewport.value = true
  if (!isInsideViewport(pt)) {
    emit('navigate', liveProjection.value.position(pt.x, pt.y))
  }
}

function onPointerMove(event: PointerEvent) {
  const pt = localCoords(event)
  if (!pt) {
    return
  }
  if (dragging.value && activePointerId === event.pointerId && lastPointer) {
    const dx = pt.x - lastPointer.x
    const dy = pt.y - lastPointer.y
    lastPointer = pt
    if (dx !== 0 || dy !== 0) {
      const worldPerPx = liveProjection.value.worldPerPx
      const viewCenter = center(viewport.value)
      emit('navigate', {
        x: finite(viewCenter.x + dx * worldPerPx),
        y: finite(viewCenter.y + dy * worldPerPx),
      })
    }
    return
  }
  overViewport.value = isInsideViewport(pt)
}

function endDrag(event: PointerEvent) {
  if (activePointerId !== event.pointerId) {
    return
  }
  const el = surfaceEl.value
  if (el?.hasPointerCapture(event.pointerId)) {
    el.releasePointerCapture(event.pointerId)
  }
  activePointerId = null
  dragging.value = false
  lastPointer = null
  const pt = localCoords(event)
  overViewport.value = pt ? isInsideViewport(pt) : false
}

function onPointerLeave() {
  if (!dragging.value) {
    overViewport.value = false
  }
}

function onWheel(event: WheelEvent) {
  let delta = event.deltaY
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    delta *= 16
  } else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    delta *= 142
  }
  const factor = Math.exp(-Math.max(-500, Math.min(500, delta)) * 0.0015)
  emit('zoom', factor)
}

onMounted(() => {
  if (surfaceEl.value) {
    observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        surface.value = { width: entry.contentRect.width, height: entry.contentRect.height }
      }
    })
    observer.observe(surfaceEl.value)
  }
})

onBeforeUnmount(() => {
  observer?.disconnect()
})
</script>

<template>
  <aside
    class="canvas-minimap"
    data-canvas-overview
    aria-label="画布小地图"
    @pointerdown.stop
    @wheel.prevent.stop="onWheel"
  >
    <div
      ref="surfaceEl"
      class="minimap-surface"
      :class="{ dragging, 'over-viewport': overViewport }"
      role="application"
      aria-label="拖动视口或点击定位画布区域"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="endDrag"
      @pointercancel="endDrag"
      @pointerleave="onPointerLeave"
    >
      <svg
        :viewBox="`0 0 ${surface.width} ${surface.height}`"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          v-if="scene.edges"
          class="minimap-links"
          :d="scene.edges"
        />
        <rect
          v-for="marker in scene.markers"
          :key="marker.node.box.id"
          :class="[
            marker.node.operation ? 'minimap-operation' : 'minimap-image',
            { selected: marker.node.box.id === props.session.selectedId },
          ]"
          v-bind="marker.rect"
          :rx="marker.radius"
          :ry="marker.radius"
        />
        <rect
          class="minimap-viewport"
          :class="{ active: dragging || overViewport }"
          v-bind="viewRect"
          rx="2.5"
          ry="2.5"
        />
      </svg>
    </div>
  </aside>
</template>

<style scoped>
.canvas-minimap {
  position: absolute;
  z-index: 4;
  left: calc(14px + var(--canvas-left-offset, 0px));
  bottom: calc(var(--canvas-edge) + 42px);
  width: 248px;
  height: 156px;
  padding: 6px;
  border: 1px solid var(--canvas-dock-border);
  border-radius: 13px;
  background: var(--canvas-dock-bg);
  box-shadow: var(--shadow-pop);
  backdrop-filter: blur(14px);
  transform-origin: bottom left;
  user-select: none;
  transition: left var(--dur-slow) var(--ease-glide);
}

@media (prefers-reduced-motion: reduce) {
  .canvas-minimap {
    transition: none;
  }
}

.minimap-surface {
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 8px;
  background: color-mix(in srgb, var(--side) 88%, var(--bg));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--line) 85%, transparent);
  cursor: pointer;
  touch-action: none;
}

.minimap-surface.over-viewport {
  cursor: grab;
}

.minimap-surface.dragging {
  cursor: grabbing;
}

.minimap-surface svg {
  display: block;
  width: 100%;
  height: 100%;
}

.minimap-links {
  fill: none;
  stroke: color-mix(in srgb, var(--line2) 70%, transparent);
  stroke-width: 1;
}

.minimap-image {
  fill: color-mix(in srgb, var(--nl) 24%, var(--bg));
  stroke: color-mix(in srgb, var(--nl) 50%, transparent);
  stroke-width: 0.9;
}

.minimap-operation {
  fill: color-mix(in srgb, var(--pink) 24%, var(--bg));
  stroke: color-mix(in srgb, var(--pink-deep) 52%, transparent);
  stroke-width: 0.9;
}

.minimap-image.selected,
.minimap-operation.selected {
  fill: color-mix(in srgb, var(--pink) 34%, var(--bg));
  stroke: var(--pink-deep);
  stroke-width: 1.25;
}

.minimap-viewport {
  fill: color-mix(in srgb, var(--text) 4%, transparent);
  stroke: color-mix(in srgb, var(--text) 42%, transparent);
  stroke-width: 1.5;
  transition:
    fill var(--dur-fast) var(--ease-out),
    stroke var(--dur-fast) var(--ease-out);
}

.minimap-viewport.active {
  fill: color-mix(in srgb, var(--pink) 8%, transparent);
  stroke: color-mix(in srgb, var(--pink-deep) 78%, transparent);
}
</style>
