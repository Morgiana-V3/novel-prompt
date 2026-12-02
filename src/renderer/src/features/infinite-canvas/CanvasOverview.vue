<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import {
  CANVAS_TOOLS,
  type CanvasBox,
  type CanvasPoint,
  type CanvasSession,
} from '@shared/canvas-project'
import { backdropCloser, closeDialogThen } from '../../shared/lib/dialog-motion'
import Icon from '../../shared/ui/Icon.vue'
import { canvasReferenceEntries, referenceSourceLookup } from './canvas-reference-bindings'

type Rect = Omit<CanvasBox, 'id'>
interface MapNode {
  box: CanvasBox
  label: string
  operation: boolean
  links: number[]
}

const props = defineProps<{ session: CanvasSession; viewport: Rect }>()
const emit = defineEmits<{ close: []; navigate: [point: CanvasPoint, nodeId?: number] }>()
const titleId = useId()
const helpId = useId()
const dialog = ref<HTMLDialogElement>()
const map = ref<HTMLButtonElement>()
const surface = ref({ width: 600, height: 280 })
const query = ref('')
const cursor = ref<CanvasPoint>()
const keyboardNode = ref<number>()
let observer: ResizeObserver | undefined
let closing = false

const legacyReferenceSource = computed(() => referenceSourceLookup(props.session.images))
const nodes = computed<MapNode[]>(() => [
  ...props.session.images.map((image) => ({
    box: image,
    label: `${image.asset.label || '图片'} #${image.id}`,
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
      label: `${CANVAS_TOOLS[node.kind]} #${node.id}`,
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

const projection = computed(() => {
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
  const unit = Math.max(
    (right - left) / Math.max(1, width - 32),
    (bottom - top) / Math.max(1, height - 32),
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
      x: finite(Math.max(left, Math.min(right, midX + (x - width / 2) * unit)) * factor),
      y: finite(Math.max(top, Math.min(bottom, midY + (y - height / 2) * unit)) * factor),
    }
  }
  function extent(box: Rect, minimum: number): Rect {
    const mid = screen(center(box))
    const w = Math.max(minimum, box.width / factor / unit)
    const h = Math.max(minimum, box.height / factor / unit)
    return { x: mid.x - w / 2, y: mid.y - h / 2, width: w, height: h }
  }
  return { screen, position, extent }
})

function pathFor(box: Rect) {
  return `M${box.x.toFixed(1)} ${box.y.toFixed(1)}h${box.width.toFixed(1)}v${box.height.toFixed(1)}h-${box.width.toFixed(1)}Z`
}

const scene = computed(() => {
  const images: string[] = []
  const operations: string[] = []
  const edges: string[] = []
  const markers = nodes.value.map((node) => {
    const rect = projection.value.extent(node.box, 4)
    const path = pathFor(rect)
    if (node.operation) {
      operations.push(path)
    } else {
      images.push(path)
    }
    return { node, rect, middle: center(rect) }
  })
  const byId = new Map(markers.map((marker) => [marker.node.box.id, marker]))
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
  return {
    markers,
    byId,
    images: images.join(''),
    operations: operations.join(''),
    edges: edges.join(''),
  }
})

const viewRect = computed(() => projection.value.extent(viewport.value, 8))
const selected = computed(() => scene.value.byId.get(props.session.selectedId ?? -1))
const target = computed(() => scene.value.byId.get(keyboardNode.value ?? -1))
const cursorPoint = computed(() => cursor.value && projection.value.screen(cursor.value))
const matches = computed(() => {
  const text = query.value.trim().toLowerCase()
  if (!text) {
    return []
  }
  const direct = /^#?(\d+)$/.exec(text)
  if (direct) {
    const item = scene.value.byId.get(Number(direct[1]))
    if (item) {
      return [item.node]
    }
  }
  const found: MapNode[] = []
  for (const node of nodes.value) {
    if (node.label.toLowerCase().includes(text)) {
      found.push(node)
      if (found.length === 9) {
        break
      }
    }
  }
  return found
})

function chooseUniqueMatch(event: KeyboardEvent) {
  const [match] = matches.value
  if (!event.isComposing && matches.value.length === 1 && match) {
    event.preventDefault()
    choose(match)
  }
}

function finish(point?: CanvasPoint, id?: number) {
  if (closing) {
    return
  }
  closing = true
  closeDialogThen(dialog.value, () => {
    if (point) {
      emit('navigate', point, id)
    }
    emit('close')
  })
}

function choose(node: MapNode) {
  finish(center(node.box), node.box.id)
}

function activate(event: MouseEvent) {
  if (!event.detail || !map.value) {
    if (target.value) {
      choose(target.value.node)
    } else {
      finish(cursor.value ?? center(viewport.value))
    }
    return
  }
  const bounds = map.value.getBoundingClientRect()
  const x = ((event.clientX - bounds.left) * surface.value.width) / bounds.width
  const y = ((event.clientY - bounds.top) * surface.value.height) / bounds.height
  let nearest: MapNode | undefined
  let distance = Infinity
  for (const { node, rect, middle } of scene.value.markers) {
    if (
      x < rect.x - 2 ||
      x > rect.x + rect.width + 2 ||
      y < rect.y - 2 ||
      y > rect.y + rect.height + 2
    ) {
      continue
    }
    const next = (x - middle.x) ** 2 + (y - middle.y) ** 2
    if (next <= distance) {
      nearest = node
      distance = next
    }
  }
  if (nearest) {
    choose(nearest)
  } else {
    finish(projection.value.position(x, y))
  }
}

function moveCursor(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return
  }
  const steps: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }
  const step = steps[event.key]
  if (step) {
    event.preventDefault()
    const point = cursor.value ?? center(viewport.value)
    const { x, y } = projection.value.screen(point)
    const delta = event.shiftKey ? 36 : 10
    cursor.value = projection.value.position(x + step[0] * delta, y + step[1] * delta)
    keyboardNode.value = undefined
  } else if ((event.key === 'PageDown' || event.key === 'PageUp') && nodes.value.length) {
    event.preventDefault()
    const index = nodes.value.findIndex(
      ({ box }) => box.id === (keyboardNode.value ?? props.session.selectedId),
    )
    const direction = event.key === 'PageDown' ? 1 : -1
    const start = index < 0 && direction < 0 ? 0 : index
    const node = nodes.value[(start + direction + nodes.value.length) % nodes.value.length]!
    keyboardNode.value = node.box.id
    cursor.value = center(node.box)
  }
}

const backdrop = backdropCloser(() => finish())
onMounted(() => {
  dialog.value?.showModal()
  if (map.value) {
    observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && entry.contentRect.height > 0) {
        surface.value = { width: entry.contentRect.width, height: entry.contentRect.height }
      }
    })
    observer.observe(map.value)
    map.value.focus({ preventScroll: true })
  }
})
onBeforeUnmount(() => {
  observer?.disconnect()
  dialog.value?.close()
})
</script>

<template>
  <dialog
    ref="dialog"
    class="canvas-overview"
    data-canvas-overview
    :aria-labelledby="titleId"
    @cancel.prevent.stop="finish()"
    @keydown.stop
    @keydown.esc.prevent.stop="finish()"
    @pointerdown="backdrop.onPointerdown"
    @click="backdrop.onClick"
  >
    <header>
      <h2 :id="titleId">画布全览</h2>
      <span>{{ nodes.length }} 个节点</span>
      <button
        class="btn icon-only"
        type="button"
        aria-label="关闭画布全览"
        @click="finish()"
      >
        <Icon
          name="x"
          :size="17"
        />
      </button>
    </header>

    <button
      ref="map"
      type="button"
      class="overview-map"
      aria-label="全览导航地图"
      :aria-describedby="helpId"
      @keydown="moveCursor"
      @click="activate"
    >
      <svg
        :viewBox="`0 0 ${surface.width} ${surface.height}`"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          class="map-links"
          :d="scene.edges"
        />
        <path
          class="map-images"
          :d="scene.images"
        />
        <path
          class="map-operations"
          :d="scene.operations"
        />
        <rect
          v-if="selected"
          class="map-selected"
          v-bind="selected.rect"
        />
        <rect
          class="map-viewport"
          v-bind="viewRect"
        />
        <path
          v-if="cursorPoint"
          class="map-cursor"
          :d="`M${cursorPoint.x - 6} ${cursorPoint.y}h12M${cursorPoint.x} ${cursorPoint.y - 6}v12`"
        />
      </svg>
    </button>
    <div class="overview-legend">
      <span><i class="key-image" />图片</span><span><i class="key-operation" />操作盒</span
      ><span><i class="key-viewport" />当前视口</span
      ><span
        v-if="selected"
        class="overview-selection"
        :title="selected.node.label"
        ><i class="key-selected" />已选<span class="selected-name">{{
          selected.node.label
        }}</span></span
      >
    </div>
    <p :id="helpId">点击地图定位。方向键选位置，Page Up / Page Down 切换节点，Enter 定位。</p>
    <output
      v-if="cursorPoint"
      aria-live="polite"
      >{{ target?.node.label ?? `位置 ${Math.round(cursor!.x)}, ${Math.round(cursor!.y)}` }}</output
    >

    <input
      v-model="query"
      type="search"
      class="input overview-search"
      aria-label="查找画布节点"
      placeholder="按名称或 #编号查找节点"
      @keydown.enter="chooseUniqueMatch"
    />
    <div
      v-if="query.trim()"
      class="overview-results"
      aria-label="匹配节点"
    >
      <p
        v-if="!matches.length"
        role="status"
      >
        没有匹配的节点
      </p>
      <button
        v-for="node in matches.slice(0, 8)"
        :key="node.box.id"
        type="button"
        :title="node.label"
        @click="choose(node)"
      >
        {{ node.label }}
      </button>
      <p
        v-if="matches.length > 8"
        role="status"
      >
        已显示前 8 项，可继续输入名称或编号。
      </p>
    </div>
  </dialog>
</template>

<style scoped>
.canvas-overview {
  width: min(620px, calc(100vw - 28px));
  max-height: calc(100vh - 28px);
  box-sizing: border-box;
  margin: auto;
  padding: 16px;
  overflow: auto;
  border: 1px solid var(--line2);
  border-radius: 15px;
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-modal);
}

.canvas-overview::backdrop {
  background: var(--scrim);
}

.canvas-overview header,
.overview-legend,
.overview-legend span {
  display: flex;
  align-items: center;
  gap: 7px;
}

.canvas-overview header {
  margin-bottom: 12px;
}

.canvas-overview h2 {
  margin: 0;
  font-size: 16px;
}

.canvas-overview header > span,
.canvas-overview p,
.overview-legend,
.canvas-overview output {
  color: var(--text2);
  font-size: 12px;
}

.canvas-overview header button {
  margin-left: auto;
}

.overview-map {
  display: block;
  width: 100%;
  height: clamp(110px, 36vh, 320px);
  padding: 0;
  overflow: hidden;
  border-radius: 9px;
  background: var(--panel);
  box-shadow: inset 0 0 0 1px var(--line2);
  cursor: crosshair;
  touch-action: manipulation;
}

.overview-map svg {
  display: block;
  width: 100%;
  height: 100%;
}

.canvas-overview :is(button, input):focus-visible {
  box-shadow: inset 0 0 0 2px var(--pink-deep);
}

.map-links {
  fill: none;
  stroke: var(--line2);
}

.map-images {
  fill: var(--nl-soft);
  stroke: var(--nl);
}

.map-operations {
  fill: var(--pink-soft);
  stroke: var(--pink-deep);
}

.map-viewport,
.map-selected,
.map-cursor {
  fill: none;
  stroke-width: 2;
}

.map-viewport {
  stroke: var(--ok);
  stroke-dasharray: 6 3;
}

.map-selected {
  stroke: var(--text);
}

.map-cursor {
  stroke: var(--ink);
  stroke-linecap: round;
}

.overview-legend {
  flex-wrap: wrap;
  gap: 5px 14px;
  margin-top: 8px;
}

.overview-selection {
  min-width: 0;
}

.overview-legend .selected-name {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.overview-legend i {
  display: inline-block;
  width: 12px;
  height: 9px;
  border-radius: 2px;
}

.key-image {
  border: 1px solid var(--nl);
  background: var(--nl-soft);
}

.key-operation {
  border: 1px solid var(--pink-deep);
  background: var(--pink-soft);
}

.key-viewport {
  border: 2px dashed var(--ok);
}

.key-selected {
  border: 2px solid var(--text);
}

.canvas-overview p {
  margin: 8px 0;
}

.canvas-overview output {
  display: block;
  margin-bottom: 5px;
  overflow-wrap: anywhere;
}

.overview-search {
  width: 100%;
}

.overview-results {
  display: grid;
  gap: 2px;
  max-height: 142px;
  margin-top: 4px;
  overflow: auto;
}

.overview-results button {
  overflow: hidden;
  padding: 6px 8px;
  border-radius: 5px;
  color: var(--text2);
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.overview-results button:hover {
  background: var(--hover);
}
</style>
