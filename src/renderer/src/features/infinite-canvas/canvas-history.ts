import { computed, shallowRef, type ComputedRef } from 'vue'
import type { CanvasImage, CanvasOperation, CanvasSession } from './session'

export type EditCanvasRange = <Field extends string>(
  event: Event,
  target: Partial<Record<Field, number>>,
  field: Field,
) => void

type Node = CanvasImage | CanvasOperation
type Snapshot = {
  images: Map<number, string>
  operations: Map<number, string>
  selected: number | null
}
type NodeChange = { id: number; before?: string; after?: string }
type Changes = { nodes: NodeChange[]; order?: [number[], number[]] }
type Step = {
  images: Changes
  operations: Changes
  selection: [number | null, number | null]
  marks: [number, number]
  size: number
}

const maxSteps = 60
const maxBytes = 16 * 1024 * 1024
const sessions = new WeakMap<CanvasSession, ReturnType<typeof createHistory>>()

function compare(previous: Map<number, string>, next: Map<number, string>): Changes {
  const nodes: NodeChange[] = []
  for (const [id, before] of previous) {
    const after = next.get(id)
    if (before !== after) {
      nodes.push({ id, before, after })
    }
  }
  for (const [id, after] of next) {
    if (!previous.has(id)) {
      nodes.push({ id, after })
    }
  }
  const oldOrder = [...previous.keys()]
  const newOrder = [...next.keys()]
  const reordered =
    oldOrder.length !== newOrder.length || oldOrder.some((id, i) => id !== newOrder[i])
  return { nodes, order: reordered ? [oldOrder, newOrder] : undefined }
}

function restoreNodes<T extends Node>(current: T[], changes: Changes, forward: boolean): T[] {
  const byId = new Map(current.map((node) => [node.id, node]))
  for (const item of changes.nodes) {
    const value = forward ? item.after : item.before
    if (value === undefined) {
      byId.delete(item.id)
    } else {
      byId.set(item.id, JSON.parse(value) as T)
    }
  }
  const order = changes.order?.[forward ? 1 : 0] ?? current.map((node) => node.id)
  return order.map((id) => byId.get(id)!)
}

function createHistory(session: CanvasSession) {
  const encoded = new WeakMap<Node, ComputedRef<string>>()
  function records(nodes: Node[]) {
    return new Map(
      nodes.map((node) => {
        let value = encoded.get(node)
        if (!value) {
          value = computed(() => JSON.stringify(node))
          encoded.set(node, value)
        }
        return [node.id, value.value] as const
      }),
    )
  }
  function snapshot(): Snapshot {
    return {
      images: records(session.images),
      operations: records(session.operations),
      selected: session.selectedId,
    }
  }
  let last = snapshot()
  let serial = 0
  let mark = 0
  let savedMark: number | undefined
  let grouping = false
  let cursor = 0
  let bytes = 0
  const steps: Step[] = []
  let coalescing: { key: number | EventTarget; before: Snapshot; time: number } | undefined
  function endCoalescing() {
    coalescing = undefined
  }
  const canUndo = shallowRef(false)
  const canRedo = shallowRef(false)
  function update() {
    canUndo.value = cursor > 0
    canRedo.value = cursor < steps.length
  }
  function capture(force = false) {
    if (grouping && !force) {
      return
    }
    const next = snapshot()
    const images = compare(last.images, next.images)
    const operations = compare(last.operations, next.operations)
    if (images.nodes.length || images.order || operations.nodes.length || operations.order) {
      endCoalescing()
      const step: Step = {
        images,
        operations,
        selection: [last.selected, next.selected],
        marks: [mark, ++serial],
        size: 0,
      }
      for (const change of [images, operations]) {
        step.size +=
          (change.order?.reduce((total, ids) => total + ids.length * 8, 0) ?? 0) +
          change.nodes.reduce(
            (total, item) =>
              total + 48 + ((item.before?.length ?? 0) + (item.after?.length ?? 0)) * 2,
            0,
          )
      }
      for (const discarded of steps.splice(cursor)) {
        bytes -= discarded.size
      }
      steps.push(step)
      bytes += step.size
      while (steps.length > maxSteps || bytes > maxBytes) {
        bytes -= steps.shift()!.size
      }
      cursor = steps.length
      mark = serial
      update()
    }
    last = next
  }
  // The latest step stays available for immediate undo, even during a long drag.
  function coalesce(key: number | EventTarget, edit: () => void, maxGapMs = 700) {
    if (grouping) {
      edit()
      return
    }
    capture()
    edit()
    const now = performance.now()
    if (coalescing?.key === key && now - coalescing.time <= maxGapMs) {
      const previous = steps.pop()!
      cursor--
      bytes -= previous.size
      mark = previous.marks[0]
      last = coalescing.before
    }
    const before = last
    const startMark = mark
    capture()
    coalescing = mark !== startMark && cursor > 0 ? { key, before, time: now } : undefined
    update()
  }
  function setGroup(active: boolean) {
    if (grouping !== active) {
      endCoalescing()
      capture(true)
      grouping = active
    }
  }
  function travel(forward: boolean) {
    endCoalescing()
    if (grouping) {
      return false
    }
    capture()
    const step = steps[forward ? cursor : cursor - 1]
    if (!step) {
      return false
    }
    session.images = restoreNodes(session.images, step.images, forward)
    session.operations = restoreNodes(session.operations, step.operations, forward)
    session.selectedId = step.selection[forward ? 1 : 0]
    // Keep the high-water mark so old AI references can never point to a newly created node.
    mark = step.marks[forward ? 1 : 0]
    cursor += forward ? 1 : -1
    last = snapshot()
    update()
    return true
  }
  function transaction<T>(apply: () => T) {
    endCoalescing()
    capture(true)
    const before = last
    try {
      const result = apply()
      capture(true)
      return result
    } catch (error) {
      const after = snapshot()
      session.images = restoreNodes(session.images, compare(before.images, after.images), false)
      session.operations = restoreNodes(
        session.operations,
        compare(before.operations, after.operations),
        false,
      )
      session.selectedId = before.selected
      last = snapshot()
      throw error
    }
  }
  return {
    canUndo,
    canRedo,
    capture,
    coalesce,
    endCoalescing,
    setGroup,
    travel,
    transaction,
    currentMark() {
      endCoalescing()
      capture(true)
      return mark
    },
    markSaved(value: number) {
      savedMark = value
    },
    isSaved() {
      return !grouping && mark === savedMark
    },
  }
}

export function canvasHistory(session: CanvasSession) {
  let history = sessions.get(session)
  if (!history) {
    history = createHistory(session)
    sessions.set(session, history)
  }
  return history
}
