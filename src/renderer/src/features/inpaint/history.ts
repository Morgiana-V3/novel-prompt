import { computed, shallowReactive, type Ref } from 'vue'
import type { Region, RegionBackup } from './model'
export const backupRegion = (region: Region): RegionBackup => ({
  annotated: region.annotated,
  anchor: region.anchor,
  baseMask: region.baseMask,
  instruction: region.instruction,
  target: region.target,
  strokes: [...region.strokes],
  hasPixels: region.hasPixels,
  plan: region.plan,
  checked: [...region.checked],
  accepted: region.accepted,
  number: region.number,
})

export interface MaskEdit {
  label?: string
  undo: () => void
  redo: () => void
}

export function useMaskHistory(status: Ref<string>) {
  const past = shallowReactive<MaskEdit[]>([])
  const future = shallowReactive<MaskEdit[]>([])
  const latest = computed(() => past.at(-1))
  const canRedo = computed(() => future.length > 0)
  let applying = false

  function discardRedo() {
    future.length = 0
  }

  function reset() {
    // Restoring a deletion can itself select a region and invalidate its raster.
    if (!applying) {
      past.length = 0
      discardRedo()
    }
  }

  function run(action: () => void) {
    applying = true
    try {
      action()
    } finally {
      applying = false
    }
  }

  function remember(edit: MaskEdit) {
    // Clear/delete entries can retain a region’s full-resolution base mask.
    if (past.length >= 32) {
      past.shift()
    }
    past.push(edit)
  }

  function apply(edit: MaskEdit) {
    run(edit.redo)
    discardRedo()
    remember(edit)
    if (edit.label) {
      status.value = edit.label + '，可按 Ctrl+Z 或点击「撤销」恢复。'
    }
  }

  function undo(stroke?: MaskEdit) {
    const edit = past.at(-1) ?? stroke
    if (edit) {
      run(edit.undo)
      past.pop()
      future.push(edit)
      status.value = '已撤销：' + (edit.label ?? '遮罩笔画')
    }
  }

  function redo() {
    const edit = future.at(-1)
    if (edit) {
      run(edit.redo)
      future.pop()
      remember(edit)
      status.value = '已重做：' + (edit.label ?? '遮罩笔画')
    }
  }

  return { latest, canRedo, apply, undo, redo, reset, discardRedo }
}
