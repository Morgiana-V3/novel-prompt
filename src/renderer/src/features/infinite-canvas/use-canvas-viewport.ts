import { MIN_CANVAS_ZOOM, MAX_CANVAS_ZOOM, type CanvasCamera } from '@shared/canvas-project'
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, type Ref } from 'vue'
import type { CanvasAsset, CanvasImage, CanvasPoint, CanvasSession, CanvasBox } from './session'
import { removeCanvasNode } from './operations'
import { freePosition } from './layout'
import { snapMove, snapResize, type SnapLine } from './snapping'

const GRID_STEP_PX = 24
const VIEWPORT_PADDING_PX = 120
const TOP_EDGE_INSET_PX = 46
const AUTO_PAN_EDGE_PX = 48
const AUTO_PAN_OUTWARD_PX = 8
const AUTO_PAN_MIN_SPEED = 120
const AUTO_PAN_MAX_SPEED = 640
const LEFT_INSET_DURATION_MS = 280

export type CanvasInteractionMode = 'select' | 'pan'

export interface CanvasViewportOptions {
  leftInset?: Readonly<Ref<number>>
  rightInset?: Readonly<Ref<number>>
}

export interface MarqueeRect {
  left: number
  top: number
  width: number
  height: number
}

interface DragExtrema {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

interface CanvasGesture {
  mode: 'pan' | 'move' | 'resize' | 'marquee'
  pointerId: number
  targets?: CanvasBox[]
  start: CanvasPoint
  origin: CanvasPoint
  startCamera: CanvasPoint
  extrema?: DragExtrema
  hasAutoPanned?: boolean
  deselectOnClick?: boolean
  moved?: boolean
  originSize?: { width: number; height: number }
  aspectRatio?: number
  minWidth?: number
  maxWidth?: number
  image?: CanvasBox
  group?: { box: CanvasBox; origin: CanvasPoint }[]
  marqueeBaseIds?: number[]
}

function easeGlide(t: number) {
  // Matches CSS --ease-glide: cubic-bezier(0.22, 1, 0.36, 1)
  let u = t
  for (let i = 0; i < 4; i++) {
    const inv = 1 - u
    const x = 3 * inv * inv * u * 0.22 + 3 * inv * u * u * 0.36 + u * u * u
    const dx = 3 * inv * inv * 0.22 + 6 * inv * u * (0.36 - 0.22) + 3 * u * u * (1 - 0.36)
    if (Math.abs(dx) < 1e-5) {
      break
    }
    u = Math.max(0, Math.min(1, u - (x - t) / dx))
  }
  const inv = 1 - u
  return 3 * inv * inv * u + 3 * inv * u * u + u * u * u
}

function edgeSpeed(penetration: number) {
  const clamped = Math.max(0, Math.min(1, penetration))
  return AUTO_PAN_MIN_SPEED + (AUTO_PAN_MAX_SPEED - AUTO_PAN_MIN_SPEED) * clamped * clamped
}

export function useCanvasViewport(
  getSession: () => CanvasSession,
  options?: CanvasViewportOptions,
) {
  const viewport = ref<HTMLElement>()
  const size = reactive({ width: 0, height: 0 })
  const gestureType = ref<'pan' | 'move' | 'resize' | 'marquee'>()
  const interactionMode = ref<CanvasInteractionMode>('pan')
  const spacePressed = ref(false)
  const effectiveMode = computed<CanvasInteractionMode>(() => {
    if (!spacePressed.value) {
      return interactionMode.value
    }
    return interactionMode.value === 'pan' ? 'select' : 'pan'
  })
  const selectedIds = ref<number[]>([])
  const marqueeRect = ref<MarqueeRect | null>(null)
  let resizeObserver: ResizeObserver | undefined
  let gesture: CanvasGesture | undefined
  let pendingPoint: CanvasPoint | undefined
  let frame = 0
  let autoPanFrame = 0
  let autoPanLastAt = 0
  let insetFrame = 0
  let freeDrag = false
  const worldGuides = ref<SnapLine[]>([])
  const targetLeftInset = computed(() => {
    const raw = options?.leftInset?.value ?? 0
    if (raw <= 0) {
      return 0
    }
    return size.width > 0 ? Math.min(raw, Math.max(0, size.width - 24)) : raw
  })
  const animatedLeftInset = ref(targetLeftInset.value)
  watch(targetLeftInset, (next) => {
    cancelAnimationFrame(insetFrame)
    insetFrame = 0
    const start = animatedLeftInset.value
    if (
      Math.abs(next - start) < 0.5 ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      animatedLeftInset.value = next
      return
    }
    const startedAt = performance.now()
    function tick(now: number) {
      const progress = Math.min(1, (now - startedAt) / LEFT_INSET_DURATION_MS)
      const eased = easeGlide(progress)
      animatedLeftInset.value = start + (next - start) * eased
      insetFrame = progress < 1 ? requestAnimationFrame(tick) : 0
    }
    insetFrame = requestAnimationFrame(tick)
  })
  const snapGuides = computed(() =>
    worldGuides.value.map((line) => ({
      x1: line.x1 * zoom.value + origin.value.x,
      x2: line.x2 * zoom.value + origin.value.x,
      y1: line.y1 * zoom.value + origin.value.y,
      y2: line.y2 * zoom.value + origin.value.y,
    })),
  )

  const center = computed(() => ({ x: size.width / 2, y: size.height / 2 }))
  const zoom = computed(() => getSession().camera.zoom)
  const origin = computed(() => ({
    x: center.value.x + animatedLeftInset.value + getSession().camera.x,
    y: center.value.y + getSession().camera.y,
  }))
  const visibleWorldViewport = computed(() => ({
    x: (animatedLeftInset.value - origin.value.x) / zoom.value,
    y: -origin.value.y / zoom.value,
    width: Math.max(0, size.width - animatedLeftInset.value) / zoom.value,
    height: size.height / zoom.value,
  }))

  let flightFrame = 0
  function cancelFlight() {
    cancelAnimationFrame(flightFrame)
    flightFrame = 0
  }

  function stopAutoPan() {
    cancelAnimationFrame(autoPanFrame)
    autoPanFrame = 0
    autoPanLastAt = 0
  }

  function centerOn(point: CanvasPoint, smooth = false) {
    cancelFlight()
    const camera = getSession().camera
    const x = -point.x * zoom.value - animatedLeftInset.value / 2
    const y = -point.y * zoom.value
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return
    }
    if (!smooth) {
      Object.assign(camera, { x, y })
      return
    }
    const start = { x: camera.x, y: camera.y }
    const startedAt = performance.now()
    function fly(now: number) {
      const progress = Math.min(1, (now - startedAt) / 300)
      const remaining = (1 - progress) ** 3
      camera.x = x * (1 - remaining) + start.x * remaining
      camera.y = y * (1 - remaining) + start.y * remaining
      flightFrame = progress < 1 ? requestAnimationFrame(fly) : 0
    }
    flightFrame = requestAnimationFrame(fly)
  }

  const canvasBackground = computed(() => {
    const gridZoom = Math.pow(2, Math.floor(Math.log2(zoom.value)))
    const step = (GRID_STEP_PX * zoom.value) / gridZoom
    return {
      backgroundSize: `${step}px ${step}px`,
      backgroundPosition: `${origin.value.x % step}px ${origin.value.y % step}px`,
    }
  })

  function getImageBounds(image: CanvasBox) {
    return {
      left: image.x * zoom.value + origin.value.x,
      top: image.y * zoom.value + origin.value.y,
      width: image.width * zoom.value,
      height: image.height * zoom.value,
    }
  }

  const visibleImages = computed(() =>
    getSession().images.flatMap((image) => {
      const bounds = getImageBounds(image)
      const isVisible =
        bounds.left <= size.width + VIEWPORT_PADDING_PX &&
        bounds.top <= size.height + VIEWPORT_PADDING_PX &&
        bounds.left + bounds.width >= -VIEWPORT_PADDING_PX &&
        bounds.top + bounds.height >= -VIEWPORT_PADDING_PX
      return isVisible ? [{ image, bounds }] : []
    }),
  )

  function focusViewport() {
    viewport.value?.focus({ preventScroll: true })
  }

  function localPoint(event: MouseEvent): CanvasPoint {
    const bounds = viewport.value?.getBoundingClientRect()
    return {
      x: event.clientX - (bounds?.left ?? 0),
      y: event.clientY - (bounds?.top ?? 0),
    }
  }

  function worldPoint(event?: MouseEvent) {
    const point = event ? localPoint(event) : center.value
    return {
      x: (point.x - origin.value.x) / zoom.value,
      y: (point.y - origin.value.y) / zoom.value,
    }
  }

  function setCamera({ x, y, zoom: scale }: CanvasCamera) {
    if (
      gesture ||
      ![x, y, scale].every(Number.isFinite) ||
      scale < MIN_CANVAS_ZOOM ||
      scale > MAX_CANVAS_ZOOM
    ) {
      throw new Error('当前有手势操作或画布视角无效')
    }
    cancelFlight()
    Object.assign(getSession().camera, { x, y, zoom: scale })
  }

  function setZoom(next: number, anchor = center.value) {
    cancelFlight()
    if (gesture || !Number.isFinite(next)) {
      return
    }
    const camera = getSession().camera
    const nextZoom = Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, next))
    if (nextZoom === camera.zoom) {
      return
    }
    const ratio = nextZoom / camera.zoom
    const x = camera.x + (anchor.x - origin.value.x) * (1 - ratio)
    const y = camera.y + (anchor.y - origin.value.y) * (1 - ratio)
    if (Number.isFinite(x) && Number.isFinite(y)) {
      Object.assign(camera, { x, y, zoom: nextZoom })
    }
  }

  function zoomBy(factor: number) {
    setZoom(zoom.value * factor)
  }

  function zoomAtPointer(event: WheelEvent) {
    let delta = event.deltaY
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
      delta *= 16
    } else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
      delta *= size.height
    }
    const factor = Math.exp(-Math.max(-500, Math.min(500, delta)) * 0.0015)
    setZoom(zoom.value * factor, localPoint(event))
  }

  function fitImages(availableWidth: number, selection?: CanvasBox[], smooth = false) {
    cancelFlight()
    const session = getSession()
    const camera = session.camera
    if (availableWidth <= 0 || size.height <= 0) {
      return
    }
    const boxes = selection ?? [...session.images, ...session.operations]
    if (!boxes.length) {
      Object.assign(camera, { x: 0, y: 0, zoom: 1 })
      return true
    }

    let left = Infinity
    let right = -Infinity
    let top = Infinity
    let bottom = -Infinity
    for (const image of boxes) {
      left = Math.min(left, image.x)
      right = Math.max(right, Math.min(Number.MAX_VALUE, image.x + image.width))
      top = Math.min(top, image.y - 32)
      bottom = Math.max(bottom, Math.min(Number.MAX_VALUE, image.y + image.height))
    }
    // Leave room for the viewport tools without consuming a narrow viewport.
    const leftMargin = targetLeftInset.value
    const spanWidth = Math.max(120, availableWidth - leftMargin)
    const usableWidth = spanWidth - 2 * Math.min(64, spanWidth / 5)
    const usableHeight = size.height - 2 * Math.min(56, size.height / 5)
    const fitZoom = Math.min(1, usableWidth / (right - left), usableHeight / (bottom - top))
    if (!selection && fitZoom < MIN_CANVAS_ZOOM) {
      return false
    }
    const fitted = Math.max(MIN_CANVAS_ZOOM, fitZoom)
    const targetX = (spanWidth - size.width) / 2 - (left / 2 + right / 2) * fitted
    const targetY = -(top / 2 + bottom / 2) * fitted
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!smooth || reduced) {
      camera.zoom = fitted
      camera.x = targetX
      camera.y = targetY
      return fitted === fitZoom
    }
    const start = { x: camera.x, y: camera.y, zoom: camera.zoom }
    const startedAt = performance.now()
    function fly(now: number) {
      const progress = Math.min(1, (now - startedAt) / 300)
      const remaining = (1 - progress) ** 3
      camera.x = targetX * (1 - remaining) + start.x * remaining
      camera.y = targetY * (1 - remaining) + start.y * remaining
      camera.zoom = fitted * (1 - remaining) + start.zoom * remaining
      flightFrame = progress < 1 ? requestAnimationFrame(fly) : 0
    }
    flightFrame = requestAnimationFrame(fly)
    return fitted === fitZoom
  }

  function currentSelectionIds(): number[] {
    if (selectedIds.value.length) {
      return [...selectedIds.value]
    }
    const id = getSession().selectedId
    return id === null ? [] : [id]
  }

  function setSelectionIds(ids: number[]) {
    const unique = [...new Set(ids)]
    selectedIds.value = unique
    getSession().selectedId = unique.length === 1 ? unique[0] : null
  }

  function isSelected(id: number) {
    if (selectedIds.value.length) {
      return selectedIds.value.includes(id)
    }
    return getSession().selectedId === id
  }

  function selectImage(image?: CanvasBox) {
    if (image) {
      setSelectionIds([image.id])
    } else {
      setSelectionIds([])
    }
  }

  function toggleSelect(image: CanvasBox) {
    const current = currentSelectionIds()
    const next = current.includes(image.id)
      ? current.filter((id) => id !== image.id)
      : [...current, image.id]
    setSelectionIds(next)
  }

  function addImage(asset: CanvasAsset, availableWidth = size.width, atPoint?: CanvasPoint) {
    const session = getSession()
    const widthPx = asset.width ?? 0
    const heightPx = asset.height ?? 0
    const aspectRatio = widthPx > 0 && heightPx > 0 ? widthPx / heightPx : 1
    const maxSide = 300
    const width = maxSide * Math.min(1, aspectRatio)
    const height = maxSide / Math.max(1, aspectRatio)
    const leftMargin = targetLeftInset.value
    const x = atPoint
      ? atPoint.x - width / 2
      : ((leftMargin + availableWidth) / 2 - origin.value.x) / zoom.value - width / 2
    const y = atPoint
      ? atPoint.y - height / 2
      : (center.value.y - origin.value.y) / zoom.value - height / 2
    const image: CanvasImage = { id: session.nextImageId, asset, x, y, width, height }

    if (!atPoint) {
      image.x = freePosition(session, image)
    }
    session.nextImageId += 1
    session.images.push(image)
    const bounds = getImageBounds(image)
    if (!atPoint && bounds.left + bounds.width > availableWidth) {
      const selected = [...session.images, ...session.operations].find(
        (box) => box.id === session.selectedId,
      )
      fitImages(availableWidth, selected ? [selected, image] : [image])
    }
    selectImage(image)
  }

  function removeSelected() {
    const session = getSession()
    const targets = currentSelectionIds()
    if (!targets.length) {
      return
    }
    let removed = false
    const remaining: number[] = []
    for (const id of targets) {
      if (removeCanvasNode(session, id)) {
        removed = true
      } else {
        remaining.push(id)
      }
    }
    if (!removed) {
      return
    }
    setSelectionIds(remaining)
    focusViewport()
  }

  function snapTargets(moving: CanvasBox) {
    const session = getSession()
    return [...session.images, ...session.operations].filter((box) => {
      if (box.id === moving.id) {
        return false
      }
      const bounds = getImageBounds(box)
      return (
        bounds.left < size.width &&
        bounds.top < size.height &&
        bounds.left + bounds.width > 0 &&
        bounds.top + bounds.height > 0
      )
    })
  }

  function createExtrema(point: CanvasPoint): DragExtrema {
    return { minX: point.x, maxX: point.x, minY: point.y, maxY: point.y }
  }

  function updateExtrema(extrema: DragExtrema | undefined, point: CanvasPoint) {
    if (!extrema) {
      return
    }
    extrema.minX = Math.min(extrema.minX, point.x)
    extrema.maxX = Math.max(extrema.maxX, point.x)
    extrema.minY = Math.min(extrema.minY, point.y)
    extrema.maxY = Math.max(extrema.maxY, point.y)
  }

  function beginGesture(event: PointerEvent, image?: CanvasBox) {
    cancelFlight()
    if (!viewport.value || gesture || (event.button !== 0 && event.button !== 1)) {
      return
    }
    event.preventDefault()
    focusViewport()
    const start = localPoint(event)
    const session = getSession()
    const startCamera = { x: session.camera.x, y: session.camera.y }
    const panCanvas = event.button === 1 || (!image && effectiveMode.value === 'pan')
    if (panCanvas) {
      gesture = {
        mode: 'pan',
        pointerId: event.pointerId,
        start,
        origin: { ...startCamera },
        startCamera,
        deselectOnClick: !image && event.button === 0 && !event.shiftKey,
      }
      gestureType.value = 'pan'
      viewport.value.setPointerCapture(event.pointerId)
      return
    }
    if (!image) {
      const current = currentSelectionIds()
      if (!event.shiftKey) {
        selectImage()
      }
      gesture = {
        mode: 'marquee',
        pointerId: event.pointerId,
        start,
        origin: start,
        startCamera,
        extrema: createExtrema(start),
        marqueeBaseIds: event.shiftKey ? current : [],
      }
      gestureType.value = 'marquee'
      viewport.value.setPointerCapture(event.pointerId)
      return
    }
    if (event.shiftKey) {
      toggleSelect(image)
      return
    }
    const activeIds = currentSelectionIds()
    const allBoxes: CanvasBox[] = [...session.images, ...session.operations]
    const movingGroup =
      activeIds.length > 1 && activeIds.includes(image.id)
        ? allBoxes
            .filter((box) => activeIds.includes(box.id))
            .map((box) => ({ box, origin: { x: box.x, y: box.y } }))
        : undefined
    if (!movingGroup) {
      selectImage(image)
    }
    gesture = {
      mode: 'move',
      pointerId: event.pointerId,
      start,
      origin: { x: image.x, y: image.y },
      startCamera,
      extrema: createExtrema(start),
      image,
      group: movingGroup,
      targets: movingGroup ? undefined : snapTargets(image),
    }
    gestureType.value = 'move'
    viewport.value.setPointerCapture(event.pointerId)
  }

  function beginResize(
    event: PointerEvent,
    box: CanvasBox,
    aspectRatio: number,
    minWidth = 120,
    maxWidth = 1400,
  ) {
    cancelFlight()
    if (!viewport.value || gesture || event.button !== 0) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    focusViewport()
    selectImage(box)
    const safeRatio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1
    const session = getSession()
    gesture = {
      mode: 'resize',
      pointerId: event.pointerId,
      start: localPoint(event),
      origin: { x: box.x, y: box.y },
      startCamera: { x: session.camera.x, y: session.camera.y },
      originSize: { width: box.width, height: box.height },
      aspectRatio: safeRatio,
      minWidth,
      maxWidth,
      image: box,
      targets: snapTargets(box),
    }
    gestureType.value = 'resize'
    viewport.value.setPointerCapture(event.pointerId)
  }

  function computeEdgePanVelocity(point: CanvasPoint): CanvasPoint {
    if (!gesture || !gesture.extrema || (gesture.mode !== 'move' && gesture.mode !== 'marquee')) {
      return { x: 0, y: 0 }
    }
    const extrema = gesture.extrema
    const leftBound = animatedLeftInset.value
    const rawRight = options?.rightInset?.value ?? 0
    const rightMargin = rawRight > 0 ? Math.min(rawRight, Math.round(size.width * 0.42) + 12) : 0
    const rightBound = Math.max(leftBound + 120, size.width - rightMargin)
    const topBound = Math.min(TOP_EDGE_INSET_PX, Math.max(0, size.height / 4))
    const bottomBound = size.height

    let vx = 0
    let vy = 0

    const penLeft = (leftBound + AUTO_PAN_EDGE_PX - point.x) / AUTO_PAN_EDGE_PX
    const penRight = (point.x - (rightBound - AUTO_PAN_EDGE_PX)) / AUTO_PAN_EDGE_PX
    if (penLeft > 0 && point.x <= extrema.maxX - AUTO_PAN_OUTWARD_PX) {
      vx = edgeSpeed(penLeft)
    } else if (penRight > 0 && point.x >= extrema.minX + AUTO_PAN_OUTWARD_PX) {
      vx = -edgeSpeed(penRight)
    }

    const penTop = (topBound + AUTO_PAN_EDGE_PX - point.y) / AUTO_PAN_EDGE_PX
    const penBottom = (point.y - (bottomBound - AUTO_PAN_EDGE_PX)) / AUTO_PAN_EDGE_PX
    if (penTop > 0 && point.y <= extrema.maxY - AUTO_PAN_OUTWARD_PX) {
      vy = edgeSpeed(penTop)
    } else if (penBottom > 0 && point.y >= extrema.minY + AUTO_PAN_OUTWARD_PX) {
      vy = -edgeSpeed(penBottom)
    }

    return { x: vx, y: vy }
  }

  function stepAutoPan(now: number) {
    autoPanFrame = 0
    if (!gesture || !pendingPoint) {
      autoPanLastAt = 0
      return
    }
    const velocity = computeEdgePanVelocity(pendingPoint)
    if (!velocity.x && !velocity.y) {
      autoPanLastAt = 0
      return
    }
    const dt = autoPanLastAt ? Math.min(0.05, Math.max(0, (now - autoPanLastAt) / 1000)) : 1 / 60
    autoPanLastAt = now
    const panX = velocity.x * dt
    const panY = velocity.y * dt
    const camera = getSession().camera
    camera.x += panX
    camera.y += panY
    if (gesture.mode === 'marquee') {
      gesture.start = { x: gesture.start.x + panX, y: gesture.start.y + panY }
    }
    gesture.hasAutoPanned = true
    applyGesture(pendingPoint, true)
    autoPanFrame = requestAnimationFrame(stepAutoPan)
  }

  function ensureAutoPan(point: CanvasPoint) {
    const velocity = computeEdgePanVelocity(point)
    if (velocity.x || velocity.y) {
      if (!autoPanFrame) {
        autoPanLastAt = 0
        autoPanFrame = requestAnimationFrame(stepAutoPan)
      }
    } else if (autoPanFrame) {
      stopAutoPan()
    }
  }

  function applyGesture(point: CanvasPoint, autoPanning = false) {
    if (!gesture) {
      return
    }
    const session = getSession()
    const dx = point.x - gesture.start.x
    const dy = point.y - gesture.start.y
    if (gesture.mode === 'marquee') {
      if (!gesture.hasAutoPanned && Math.hypot(dx, dy) < 3) {
        marqueeRect.value = null
        return
      }
      const left = Math.min(gesture.start.x, point.x)
      const top = Math.min(gesture.start.y, point.y)
      const width = Math.abs(dx)
      const height = Math.abs(dy)
      marqueeRect.value = { left, top, width, height }
      const hitIds: number[] = [...(gesture.marqueeBaseIds ?? [])]
      for (const box of [...session.images, ...session.operations]) {
        const bounds = getImageBounds(box)
        const intersects =
          bounds.left <= left + width &&
          bounds.left + bounds.width >= left &&
          bounds.top <= top + height &&
          bounds.top + bounds.height >= top
        if (intersects) {
          hitIds.push(box.id)
        }
      }
      setSelectionIds(hitIds)
      return
    }
    const moving = gesture.image
    if (moving && !gesture.hasAutoPanned && Math.hypot(dx, dy) < 3) {
      if (gesture.group) {
        for (const item of gesture.group) {
          Object.assign(item.box, item.origin)
        }
      } else {
        Object.assign(moving, gesture.origin, gesture.originSize)
      }
      worldGuides.value = []
      return
    }
    if (gesture.mode === 'resize' && moving && gesture.originSize && gesture.aspectRatio) {
      const ratio = gesture.aspectRatio
      const deltaX = (dx + dy / ratio) / ((1 + 1 / (ratio * ratio)) * zoom.value)
      const minW = gesture.minWidth ?? 120
      const maxW = gesture.maxWidth ?? 1400
      const nextWidth = Math.max(
        minW,
        Math.min(maxW, Math.round(gesture.originSize.width + deltaX)),
      )
      const rawSize = { width: nextWidth, height: nextWidth / ratio }
      const snapped = snapResize(
        { ...gesture.origin, ...rawSize },
        freeDrag ? [] : (gesture.targets ?? []),
        zoom.value,
        ratio,
        minW,
        maxW,
      )
      Object.assign(moving, snapped.size)
      worldGuides.value = snapped.lines
      return
    }
    const camDx = session.camera.x - gesture.startCamera.x
    const camDy = session.camera.y - gesture.startCamera.y
    if (gesture.group) {
      const worldDx = (dx - camDx) / zoom.value
      const worldDy = (dy - camDy) / zoom.value
      for (const item of gesture.group) {
        item.box.x = item.origin.x + worldDx
        item.box.y = item.origin.y + worldDy
      }
      worldGuides.value = []
      return
    }
    if (moving) {
      const box = {
        x: gesture.origin.x + (dx - camDx) / zoom.value,
        y: gesture.origin.y + (dy - camDy) / zoom.value,
        width: moving.width,
        height: moving.height,
      }
      const snapped =
        freeDrag || autoPanning
          ? { position: { x: box.x, y: box.y }, lines: [] }
          : snapMove(box, gesture.targets ?? [], zoom.value)
      Object.assign(moving, snapped.position)
      worldGuides.value = snapped.lines
      return
    }
    if (Math.hypot(dx, dy) >= 4) {
      gesture.moved = true
    }
    Object.assign(session.camera, { x: gesture.origin.x + dx, y: gesture.origin.y + dy })
  }

  function trackGesture(event: PointerEvent) {
    if (gesture?.pointerId !== event.pointerId) {
      return
    }
    freeDrag = event.altKey
    pendingPoint = localPoint(event)
    updateExtrema(gesture.extrema, pendingPoint)
    if (gesture.mode === 'move' || gesture.mode === 'marquee') {
      ensureAutoPan(pendingPoint)
    }
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0
        if (pendingPoint) {
          applyGesture(pendingPoint, Boolean(autoPanFrame))
        }
      })
    }
  }

  function clearGesture() {
    const pointerId = gesture?.pointerId
    stopAutoPan()
    gesture = undefined
    gestureType.value = undefined
    marqueeRect.value = null
    worldGuides.value = []
    freeDrag = false
    pendingPoint = undefined
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    if (pointerId !== undefined && viewport.value?.hasPointerCapture(pointerId)) {
      viewport.value.releasePointerCapture(pointerId)
    }
  }

  function finishGesture(event: PointerEvent) {
    if (gesture?.pointerId === event.pointerId) {
      stopAutoPan()
      freeDrag = event.altKey
      applyGesture(localPoint(event))
      const shouldDeselect =
        gesture.mode === 'pan' && Boolean(gesture.deselectOnClick) && !gesture.moved
      clearGesture()
      if (shouldDeselect) {
        selectImage()
      }
    }
  }

  function cancelGesture(event?: PointerEvent) {
    if (gesture && (!event || event.pointerId === gesture.pointerId)) {
      stopAutoPan()
      if (gesture.hasAutoPanned) {
        Object.assign(getSession().camera, gesture.startCamera)
      }
      if (gesture.mode === 'marquee') {
        setSelectionIds(gesture.marqueeBaseIds ?? [])
      } else if (gesture.mode === 'resize' && gesture.image && gesture.originSize) {
        Object.assign(gesture.image, gesture.originSize)
      } else if (gesture.group) {
        for (const item of gesture.group) {
          Object.assign(item.box, item.origin)
        }
      } else {
        Object.assign(gesture.image ?? getSession().camera, gesture.origin)
      }
      clearGesture()
      return true
    }
    return false
  }

  function changeSnapModifier(event: KeyboardEvent) {
    if (event.key === 'Alt' && gesture?.image && pendingPoint) {
      event.preventDefault()
      freeDrag = event.type === 'keydown'
      applyGesture(pendingPoint)
    }
    if (event.code === 'Space') {
      const target = event.target instanceof Element ? event.target : null
      const editable = target?.closest(
        'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
      )
      if (event.type === 'keydown' && !editable) {
        if (target === viewport.value || target === document.body) {
          event.preventDefault()
        }
        spacePressed.value = true
      } else if (event.type === 'keyup') {
        spacePressed.value = false
      }
    }
  }

  function resetModifiers() {
    spacePressed.value = false
  }

  onMounted(() => {
    if (!viewport.value) {
      return
    }
    window.addEventListener('keydown', changeSnapModifier)
    window.addEventListener('keyup', changeSnapModifier)
    window.addEventListener('blur', resetModifiers)
    size.width = viewport.value.clientWidth
    size.height = viewport.value.clientHeight
    resizeObserver = new ResizeObserver(([entry]) => {
      size.width = entry.contentRect.width
      size.height = entry.contentRect.height
    })
    resizeObserver.observe(viewport.value)
    focusViewport()
  })

  onBeforeUnmount(() => {
    cancelFlight()
    cancelAnimationFrame(insetFrame)
    insetFrame = 0
    clearGesture()
    window.removeEventListener('keydown', changeSnapModifier)
    window.removeEventListener('keyup', changeSnapModifier)
    window.removeEventListener('blur', resetModifiers)
    resizeObserver?.disconnect()
  })

  return {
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
    interactionMode,
    effectiveMode,
    spacePressed,
    selectedIds,
    marqueeRect,
    isSelected,
    setSelectionIds,
    focusViewport,
    setCamera,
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
  }
}
