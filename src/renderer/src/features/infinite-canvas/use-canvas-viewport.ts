import { MIN_CANVAS_ZOOM, MAX_CANVAS_ZOOM } from '@shared/canvas-project'
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { CanvasAsset, CanvasImage, CanvasPoint, CanvasSession, CanvasBox } from './session'
import { removeCanvasNode } from './operations'
import { freePosition } from './layout'
import { snapMove, snapResize, type SnapLine } from './snapping'

const GRID_STEP_PX = 24
const VIEWPORT_PADDING_PX = 120

interface CanvasGesture {
  mode: 'pan' | 'move' | 'resize'
  pointerId: number
  targets?: CanvasBox[]
  start: CanvasPoint
  origin: CanvasPoint
  originSize?: { width: number; height: number }
  aspectRatio?: number
  minWidth?: number
  maxWidth?: number
  image?: CanvasBox
}

export function useCanvasViewport(getSession: () => CanvasSession) {
  const viewport = ref<HTMLElement>()
  const size = reactive({ width: 0, height: 0 })
  const gestureType = ref<'pan' | 'move' | 'resize'>()
  let resizeObserver: ResizeObserver | undefined
  let gesture: CanvasGesture | undefined
  let pendingPoint: CanvasPoint | undefined
  let frame = 0
  let freeDrag = false
  const worldGuides = ref<SnapLine[]>([])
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
    x: center.value.x + getSession().camera.x,
    y: center.value.y + getSession().camera.y,
  }))
  const visibleWorldViewport = computed(() => ({
    x: -origin.value.x / zoom.value,
    y: -origin.value.y / zoom.value,
    width: size.width / zoom.value,
    height: size.height / zoom.value,
  }))

  let flightFrame = 0
  function cancelFlight() {
    cancelAnimationFrame(flightFrame)
    flightFrame = 0
  }

  function centerOn(point: CanvasPoint, smooth = false) {
    cancelFlight()
    const camera = getSession().camera
    const x = -point.x * zoom.value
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

  function fitImages(availableWidth: number, selection?: CanvasBox[]) {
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
    const usableWidth = availableWidth - 2 * Math.min(64, availableWidth / 5)
    const usableHeight = size.height - 2 * Math.min(56, size.height / 5)
    const fitZoom = Math.min(1, usableWidth / (right - left), usableHeight / (bottom - top))
    if (!selection && fitZoom < MIN_CANVAS_ZOOM) {
      return false
    }
    const fitted = Math.max(MIN_CANVAS_ZOOM, fitZoom)
    camera.zoom = fitted
    camera.x = (availableWidth - size.width) / 2 - (left / 2 + right / 2) * fitted
    camera.y = -(top / 2 + bottom / 2) * fitted
    return fitted === fitZoom
  }

  function selectImage(image?: CanvasBox) {
    getSession().selectedId = image?.id ?? null
  }

  function addImage(asset: CanvasAsset, availableWidth = size.width, atPoint?: CanvasPoint) {
    const session = getSession()
    const widthPx = asset.width ?? 0
    const heightPx = asset.height ?? 0
    const aspectRatio = widthPx > 0 && heightPx > 0 ? widthPx / heightPx : 1
    const maxSide = 300
    const width = maxSide * Math.min(1, aspectRatio)
    const height = maxSide / Math.max(1, aspectRatio)
    const x = atPoint
      ? atPoint.x - width / 2
      : (availableWidth / 2 - origin.value.x) / zoom.value - width / 2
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
    if (session.selectedId === null || !removeCanvasNode(session, session.selectedId)) {
      return
    }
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

  function beginGesture(event: PointerEvent, image?: CanvasBox) {
    cancelFlight()
    if (!viewport.value || gesture || (event.button !== 0 && event.button !== 1)) {
      return
    }
    event.preventDefault()
    focusViewport()
    const start = localPoint(event)
    const session = getSession()
    const movingImage = event.button === 0 ? image : undefined
    const target = movingImage ?? session.camera
    if (event.button === 0) {
      selectImage(movingImage)
    }
    gesture = {
      mode: movingImage ? 'move' : 'pan',
      pointerId: event.pointerId,
      start,
      origin: { x: target.x, y: target.y },
      image: movingImage,
      targets: movingImage ? snapTargets(movingImage) : undefined,
    }
    gestureType.value = gesture.mode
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
    gesture = {
      mode: 'resize',
      pointerId: event.pointerId,
      start: localPoint(event),
      origin: { x: box.x, y: box.y },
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

  function applyGesture(point: CanvasPoint) {
    if (!gesture) {
      return
    }
    const dx = point.x - gesture.start.x
    const dy = point.y - gesture.start.y
    const moving = gesture.image
    if (moving && Math.hypot(dx, dy) < 3) {
      Object.assign(moving, gesture.origin, gesture.originSize)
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
    if (moving) {
      const box = {
        x: gesture.origin.x + dx / zoom.value,
        y: gesture.origin.y + dy / zoom.value,
        width: moving.width,
        height: moving.height,
      }
      const snapped = snapMove(box, freeDrag ? [] : (gesture.targets ?? []), zoom.value)
      Object.assign(moving, snapped.position)
      worldGuides.value = snapped.lines
      return
    }
    Object.assign(getSession().camera, { x: gesture.origin.x + dx, y: gesture.origin.y + dy })
  }

  function trackGesture(event: PointerEvent) {
    if (gesture?.pointerId !== event.pointerId) {
      return
    }
    freeDrag = event.altKey
    pendingPoint = localPoint(event)
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0
        if (pendingPoint) {
          applyGesture(pendingPoint)
        }
      })
    }
  }

  function clearGesture() {
    const pointerId = gesture?.pointerId
    gesture = undefined
    gestureType.value = undefined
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
      freeDrag = event.altKey
      applyGesture(localPoint(event))
      clearGesture()
    }
  }

  function cancelGesture(event?: PointerEvent) {
    if (gesture && (!event || event.pointerId === gesture.pointerId)) {
      if (gesture.mode === 'resize' && gesture.image && gesture.originSize) {
        Object.assign(gesture.image, gesture.originSize)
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
  }

  onMounted(() => {
    if (!viewport.value) {
      return
    }
    window.addEventListener('keydown', changeSnapModifier)
    window.addEventListener('keyup', changeSnapModifier)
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
    clearGesture()
    window.removeEventListener('keydown', changeSnapModifier)
    window.removeEventListener('keyup', changeSnapModifier)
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
  }
}
