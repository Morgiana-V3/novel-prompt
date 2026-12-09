import type { IconName } from '../../shared/ui/icons'
import { canvasReferenceEntries, referenceSourceLookup } from './canvas-reference-bindings'
import type { CanvasSession } from './session'

export type CanvasMentionGroupKey = 'linked' | 'images' | 'operations'

export interface CanvasMentionGroup<T> {
  key: CanvasMentionGroupKey
  label: string
  icon: IconName
  items: T[]
}

export type CanvasMentionRow<T> =
  { kind: 'item'; item: T; quick?: boolean } | { kind: 'group'; group: CanvasMentionGroup<T> }

export interface CanvasMentionMenu<T> {
  cascade: boolean
  rows: CanvasMentionRow<T>[]
  groups: CanvasMentionGroup<T>[]
}

/** 收集与指定画布节点通过底图、精确参考、Vibe 或输出直接相连的节点 ID（去重保序）。 */
export function linkedCanvasNodeIds(session: CanvasSession, sourceId: number): number[] {
  const linked: number[] = []
  const add = (id?: number | null) => {
    if (typeof id === 'number' && id !== sourceId && !linked.includes(id)) {
      linked.push(id)
    }
  }
  const referenceSource = referenceSourceLookup(session.images)
  const operation = session.operations.find((node) => node.id === sourceId)
  if (operation) {
    add(operation.sourceId)
    for (const role of ['precise', 'vibe'] as const) {
      for (const entry of canvasReferenceEntries(operation, role)) {
        add(referenceSource(operation, role, entry.imageName)?.id)
      }
    }
    for (const image of session.images) {
      if (image.operationId === operation.id) {
        add(image.id)
      }
    }
    return linked
  }

  const image = session.images.find((entry) => entry.id === sourceId)
  if (!image) {
    return linked
  }
  add(image.operationId)
  for (const node of session.operations) {
    if (node.sourceId === image.id) {
      add(node.id)
      continue
    }
    for (const role of ['precise', 'vibe'] as const) {
      if (
        canvasReferenceEntries(node, role).some(
          (entry) => referenceSource(node, role, entry.imageName)?.id === image.id,
        )
      ) {
        add(node.id)
        break
      }
    }
  }
  return linked
}

/**
 * 构建画布 AI 的 @ 引用菜单：
 * - 无过滤关键字时统一展示「顶部选中快捷项 + 一级分类 + 二级明细」级联结构；
 * - 在 @ 后继续输入关键字时，展示跨分类平铺匹配结果（当前选中节点仍排在最前）。
 */
export function buildCanvasMentionMenu<T extends { id: number; kind: 'image' | 'operation' }>(
  items: T[],
  session: CanvasSession,
  query: string,
): CanvasMentionMenu<T> {
  const byId = new Map(items.map((item) => [item.id, item]))
  const selectedItem = session.selectedId !== null ? byId.get(session.selectedId) : undefined

  const groups: CanvasMentionGroup<T>[] = []
  if (selectedItem) {
    const linkedItems = linkedCanvasNodeIds(session, selectedItem.id)
      .map((id) => byId.get(id))
      .filter((entry): entry is T => Boolean(entry))
    if (linkedItems.length) {
      groups.push({ key: 'linked', label: '关联节点', icon: 'link', items: linkedItems })
    }
  }

  const images = items.filter((item) => item.kind === 'image')
  if (images.length) {
    groups.push({ key: 'images', label: '画布图片', icon: 'image', items: images })
  }

  const operations = items.filter((item) => item.kind === 'operation')
  if (operations.length) {
    groups.push({ key: 'operations', label: '操作节点', icon: 'generate', items: operations })
  }

  const cascade = !query.trim() && groups.length > 0
  if (cascade) {
    const rows: CanvasMentionRow<T>[] = []
    if (selectedItem) {
      rows.push({ kind: 'item', item: selectedItem, quick: true })
    }
    for (const group of groups) {
      rows.push({ kind: 'group', group })
    }
    return { cascade: true, rows, groups }
  }

  const ordered = selectedItem
    ? [selectedItem, ...items.filter((item) => item.id !== selectedItem.id)]
    : items
  return {
    cascade: false,
    rows: ordered.map((item) => ({
      kind: 'item',
      item,
      quick: selectedItem?.id === item.id,
    })),
    groups,
  }
}
