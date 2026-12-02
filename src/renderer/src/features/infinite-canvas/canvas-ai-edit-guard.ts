import type { CanvasAiEdit, CanvasAiReferenceMode } from '@shared/canvas-ai'
import type { NaiVersion } from '@shared/generation/types'
import { isGenerateKind, runningCards } from './operations'
import {
  defaultCanvasVersion,
  type CanvasImage,
  type CanvasOperation,
  type CanvasSession,
} from './session'

interface GuardEntry {
  content: string
  sourceId?: number | null
}

export type CanvasAiEditGuard = ReadonlyMap<number, GuardEntry | undefined>

// 平移、缩放与选择只改变视图，不应使待采纳的修改失效。
function captureNode(node: CanvasImage | CanvasOperation): GuardEntry {
  const { x: _x, y: _y, width: _width, height: _height, ...content } = node
  return { content: JSON.stringify(content), sourceId: 'sourceId' in node ? node.sourceId : null }
}

export function captureCanvasAiEditGuard(session: CanvasSession): CanvasAiEditGuard {
  return new Map(
    [...session.images, ...session.operations].map((node) => [node.id, captureNode(node)]),
  )
}

function canvasEditTargets(edit: CanvasAiEdit) {
  const imageIds = new Set<number>()
  const operationIds = new Set(edit.removeOperationIds)
  for (const spec of [...(edit.createOperations ?? []), ...(edit.updateOperations ?? [])]) {
    if ('id' in spec) {
      operationIds.add(spec.id)
    }
    if (typeof spec.sourceImageId === 'number') {
      imageIds.add(spec.sourceImageId)
    }
  }
  for (const spec of edit.createOperations ?? []) {
    for (const ref of [...(spec.preciseReferences ?? []), ...(spec.vibeReferences ?? [])]) {
      imageIds.add(ref.imageId)
    }
  }
  for (const wire of [...(edit.connectWires ?? []), ...(edit.disconnectWires ?? [])]) {
    imageIds.add(wire.imageId)
    if (wire.operationId !== undefined) {
      operationIds.add(wire.operationId)
    }
  }
  return { imageIds, operationIds }
}

function assertPreciseReferenceModel(
  version: NaiVersion,
  ref: { mode?: CanvasAiReferenceMode; strength?: number },
) {
  if (version === 'v4.5' && (ref.mode === 'costume' || (ref.strength ?? 0) > 1)) {
    throw new Error('V4.5 精确参考不支持服装用途或超过 1 的强度')
  }
}

export function assertCanvasProposalTargets(session: CanvasSession, edit: CanvasAiEdit) {
  const targets = canvasEditTargets(edit)
  const images = new Map(session.images.map((image) => [image.id, image]))
  const operations = new Map(session.operations.map((operation) => [operation.id, operation]))
  for (const id of targets.imageIds) {
    const image = images.get(id)
    if (!image) {
      throw new Error(`图片 #${id} 不在当前画布，请重新读取画布上下文`)
    }
    if (image.asset.kind !== 'gallery') {
      throw new Error(`图片 #${id} 尚未载入图库，不能用作操作卡的底图或参考`)
    }
  }
  for (const id of targets.operationIds) {
    const node = operations.get(id)
    if (!node) {
      throw new Error(`操作卡 #${id} 不在当前画布，请重新读取画布上下文`)
    }
    if (runningCards.has(node)) {
      throw new Error(`操作卡 #${id} 正在执行，请在任务完成后重新读取画布`)
    }
  }
  const targetModels = new Map<
    number | string,
    { kind: CanvasOperation['kind']; version: NaiVersion }
  >()
  for (const id of targets.operationIds) {
    const node = operations.get(id)!
    targetModels.set(id, { kind: node.kind, version: node.request.version })
  }
  for (const update of edit.updateOperations ?? []) {
    const model = targetModels.get(update.id)!
    model.kind = update.kind ?? model.kind
    model.version = update.version ?? model.version
  }
  for (const spec of edit.createOperations ?? []) {
    const version = spec.version ?? defaultCanvasVersion(spec.kind)
    for (const ref of spec.preciseReferences ?? []) {
      assertPreciseReferenceModel(version, ref)
    }
    if (spec.vibeReferences?.length && version !== 'v4.5') {
      throw new Error('Vibe 参考需要 V4.5 操作卡')
    }
    if (spec.tempId !== undefined) {
      targetModels.set(spec.tempId, { kind: spec.kind, version })
    }
  }
  for (const wire of edit.connectWires ?? []) {
    const target = targetModels.get(wire.operationId ?? wire.operationTempId!)
    if (!target || (wire.role !== 'source' && !isGenerateKind(target.kind))) {
      throw new Error('连线用途与目标操作卡不符')
    }
    if (wire.role === 'vibe' && target.version !== 'v4.5') {
      throw new Error('Vibe 连线需要 V4.5 操作卡')
    }
    if (wire.role === 'precise') {
      assertPreciseReferenceModel(target.version, wire)
    }
  }
}

export function scopeCanvasAiEditGuard(
  snapshot: CanvasAiEditGuard,
  edit: CanvasAiEdit,
  referencedIds: number[],
): CanvasAiEditGuard {
  const { imageIds, operationIds } = canvasEditTargets(edit)
  const ids = new Set([...referencedIds, ...imageIds, ...operationIds])
  for (const id of ids) {
    const sourceId = snapshot.get(id)?.sourceId
    if (typeof sourceId === 'number') {
      ids.add(sourceId)
    }
  }
  return new Map(Array.from(ids, (id) => [id, snapshot.get(id)]))
}

export function assertCanvasAiEditCurrent(session: CanvasSession, guard: CanvasAiEditGuard) {
  const nodes = new Map<number, CanvasImage | CanvasOperation>()
  for (const node of [...session.images, ...session.operations]) {
    if (guard.has(node.id)) {
      nodes.set(node.id, node)
    }
  }
  for (const [id, expected] of guard) {
    const node = nodes.get(id)
    if (!expected || !node || captureNode(node).content !== expected.content) {
      throw new Error(`画布元素 #${id} 已更改或移除，请根据最新画布重新提问。`)
    }
    if ('request' in node && runningCards.has(node)) {
      throw new Error(`卡片 #${id} 正在执行，请等待任务完成后再核对方案。`)
    }
  }
}
