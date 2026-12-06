import type { ComputedRef, Ref } from 'vue'
import { computed, ref, shallowRef } from 'vue'
import { toCanvasPoint } from './canvas-engine'
import { backupRegion, type MaskEdit, type useMaskHistory } from './history'
import type { Point, Region, RegionBackup, Stroke } from './model'
interface MaskInteractionHost {
  mask: Ref<HTMLCanvasElement | undefined>
  width: Ref<number>
  height: Ref<number>
  editable: ComputedRef<boolean>
  selected: ComputedRef<Region>
  selectedId: Ref<string>
  editingMaskId: Ref<string | null>
  tool: Ref<Stroke['tool']>
  brush: Ref<number>
  history: ReturnType<typeof useMaskHistory>
  confirmingClose: Ref<boolean>
  startFreshRegion: () => boolean
  invalidateRegion: (region: Region) => void
  renderMask: () => void
  measureMask: () => void
  restoreRegion: (region: Region, backup: RegionBackup) => void
}
export function useMaskInteraction({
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
}: MaskInteractionHost) {
  const active = shallowRef<Stroke | null>(null)

  const pointer = ref<number | null>(null)

  function point(event: MouseEvent): Point {
    return toCanvasPoint(event, mask.value!.getBoundingClientRect(), width.value, height.value)
  }

  function down(pointerEvent: PointerEvent) {
    if (!editable.value || pointerEvent.button !== 0 || pointer.value !== null) {
      return
    }
    pointerEvent.preventDefault()
    if (
      selected.value.annotated &&
      editingMaskId.value !== selectedId.value &&
      tool.value !== 'erase' &&
      !startFreshRegion()
    ) {
      return
    }
    pointer.value = pointerEvent.pointerId
    active.value = { tool: tool.value, radius: brush.value / 2, points: [point(pointerEvent)] }
    mask.value!.setPointerCapture(pointerEvent.pointerId)
    renderMask()
  }

  function move(pointerEvent: PointerEvent) {
    if (!active.value || pointer.value !== pointerEvent.pointerId) {
      return
    }
    if (active.value.tool === 'rect') {
      active.value.points = [active.value.points[0], point(pointerEvent)]
    } else {
      active.value.points.push(point(pointerEvent))
    }
    renderMask()
  }

  function up(pointerEvent: PointerEvent) {
    if (!active.value || pointer.value !== pointerEvent.pointerId) {
      return
    }
    const stroke = active.value
    const cancelled = pointerEvent.type === 'pointercancel'
    if (!cancelled) {
      move(pointerEvent)
    }
    active.value = null
    pointer.value = null
    if (mask.value?.hasPointerCapture(pointerEvent.pointerId)) {
      mask.value.releasePointerCapture(pointerEvent.pointerId)
    }
    if (cancelled) {
      renderMask()
      measureMask()
    } else {
      history.apply(strokeEdit(selected.value, stroke))
      confirmingClose.value = false
    }
  }

  function strokeEdit(region: Region, stroke: Stroke): MaskEdit {
    function refresh() {
      invalidateRegion(region)
      renderMask()
      measureMask()
    }
    return {
      undo() {
        region.strokes.pop()
        refresh()
      },
      redo() {
        region.strokes.push(stroke)
        refresh()
      },
    }
  }

  function undo() {
    if (!editable.value || active.value) {
      return
    }
    // A reselected region may still have strokes from this session. Never pop its base mask.
    const region = selected.value
    const stroke = region.strokes.at(-1)
    history.undo(stroke ? strokeEdit(region, stroke) : undefined)
  }

  function redo() {
    if (editable.value && !active.value) {
      history.redo()
    }
  }

  function cancelDraw() {
    const id = pointer.value
    active.value = null
    pointer.value = null
    if (id !== null && mask.value?.hasPointerCapture(id)) {
      mask.value.releasePointerCapture(id)
    }
    renderMask()
    measureMask()
  }

  function clearMask() {
    if (active.value) {
      return
    }
    selected.value.strokes = []
    selected.value.baseMask = null
    invalidateRegion(selected.value)
    renderMask()
    measureMask()
  }

  function userClearMask() {
    if (!editable.value || active.value) {
      return
    }
    const region = selected.value
    const saved = backupRegion(region)
    history.apply({
      label: `已清空${region.annotated ? `区域 ${region.label} 的` : '当前'}遮罩`,
      undo: () => restoreRegion(region, saved),
      redo: clearMask,
    })
  }

  const canUndo = computed(() => !!history.latest.value || selected.value.strokes.length > 0)
  return {
    active,
    point,
    down,
    move,
    up,
    undo,
    redo,
    cancelDraw,
    clearMask,
    userClearMask,
    canUndo,
  }
}
