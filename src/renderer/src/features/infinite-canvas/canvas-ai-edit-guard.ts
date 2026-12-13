import { checkReferenceTargets, hasOutfitPreference } from '@shared/generation/references'
import { referenceSourceLookup } from './canvas-reference-bindings'
import { canvasEditTargets } from '@shared/canvas-ai'
import { assertCanvasCharacters, parseCanvasProposalEdit } from '@shared/canvas-ai-proposal'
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

function assertPreciseReferenceModel(
  version: NaiVersion,
  ref: {
    mode?: CanvasAiReferenceMode
    strength?: number
    preferSameOutfit?: boolean
    targetCharacterIds?: string[]
  },
  previousMode?: CanvasAiReferenceMode,
) {
  if (
    (ref.targetCharacterIds !== undefined || ref.preferSameOutfit !== undefined) &&
    (version !== 'v5' || !hasOutfitPreference(ref.mode ?? previousMode ?? 'character'))
  ) {
    throw new Error('仅 V5 角色类精确参考支持关联角色或沿用服装')
  }
  if (version === 'v4.5' && (ref.mode === 'costume' || (ref.strength ?? 0) > 1)) {
    throw new Error('V4.5 精确参考不支持服装用途或超过 1 的强度')
  }
}

export function assertCanvasProposalTargets(session: CanvasSession, edit: CanvasAiEdit) {
  parseCanvasProposalEdit(edit)
  const targets = canvasEditTargets(edit)
  const images = new Map(session.images.map((image) => [image.id, image]))
  const operations = new Map(session.operations.map((operation) => [operation.id, operation]))
  for (const id of targets.imageIds) {
    const image = images.get(id)
    if (!image) {
      throw new Error(`图片 #${id} 不在当前画布，请重新读取画布上下文`)
    }
    if (image.asset.kind !== 'gallery') {
      throw new Error(`图片 #${id} 尚未载入图库，不能用作节点的底图或参考`)
    }
  }
  for (const id of targets.operationIds) {
    const node = operations.get(id)
    if (!node) {
      throw new Error(`节点 #${id} 不在当前画布，请重新读取画布上下文`)
    }
    if (runningCards.has(node)) {
      throw new Error(`节点 #${id} 正在执行，请在任务完成后重新读取画布`)
    }
  }
  const referenceSource = referenceSourceLookup(session.images)
  const targetModels = new Map<
    number | string,
    {
      kind: CanvasOperation['kind']
      version: NaiVersion
      characters: CanvasOperation['request']['characters']
    }
  >()
  for (const id of targets.operationIds) {
    const node = operations.get(id)!
    targetModels.set(id, {
      kind: node.kind,
      version: node.request.version,
      characters: node.request.characters,
    })
  }
  for (const update of edit.updateOperations ?? []) {
    const model = targetModels.get(update.id)!
    model.kind = update.kind ?? model.kind
    model.version = update.version ?? model.version
    model.characters = update.characters ?? model.characters
  }
  // 先在当前快照中核对变更后还会保留的参考，写入前拦住丢失的角色 ID。
  for (const update of edit.updateOperations ?? []) {
    if (update.characters === undefined && update.version === undefined) {
      continue
    }
    const node = operations.get(update.id)!
    const model = targetModels.get(node.id)!
    // 更新可省略版本或只改版本。以所有补丁组合后的真实目标复核，避免采纳后才报错。
    assertCanvasCharacters(model, `操作卡 #${node.id}`)
    for (const ref of node.request.params.preciseReferences ?? []) {
      const source = referenceSource(node, 'precise', ref.imageName)
      const matches = (wire: { role: string; operationId?: number; imageId?: number }) =>
        !!source &&
        wire.role === 'precise' &&
        wire.operationId === node.id &&
        wire.imageId === source.id
      if (edit.disconnectWires?.some(matches)) {
        continue
      }
      const patch = edit.connectWires?.find(matches)
      if (
        patch?.targetCharacterIds !== undefined ||
        (patch?.mode && !hasOutfitPreference(patch.mode))
      ) {
        continue
      }
      assertPreciseReferenceModel(model.version, ref)
      checkReferenceTargets([ref], model.characters)
    }
  }
  for (const spec of edit.createOperations ?? []) {
    const version = spec.version ?? defaultCanvasVersion(spec.kind)
    for (const ref of spec.preciseReferences ?? []) {
      assertPreciseReferenceModel(version, ref)
    }
    if (spec.vibeReferences?.length && version !== 'v4.5') {
      throw new Error('Vibe 参考需要 V4.5 节点')
    }
    if (spec.tempId !== undefined) {
      targetModels.set(spec.tempId, { kind: spec.kind, version, characters: spec.characters ?? [] })
    }
  }
  for (const wire of edit.connectWires ?? []) {
    const target = targetModels.get(wire.operationId ?? wire.operationTempId!)
    if (!target || (wire.role !== 'source' && !isGenerateKind(target.kind))) {
      throw new Error('连线用途与目标节点不符')
    }
    if (wire.role === 'vibe' && target.version !== 'v4.5') {
      throw new Error('Vibe 连线需要 V4.5 节点')
    }
    if (wire.role === 'precise') {
      const node = wire.operationId === undefined ? undefined : operations.get(wire.operationId)
      const previous = node?.request.params.preciseReferences?.find(
        (ref) =>
          wire.imageId !== undefined &&
          referenceSource(node, 'precise', ref.imageName)?.id === wire.imageId,
      )
      assertPreciseReferenceModel(target.version, wire, previous?.mode)
      checkReferenceTargets([wire], target.characters)
    }
  }
}

/** 外部助手提案、用户和助手采纳都在这里复核；仅送检查所需的原稿，不发送底图。 */
export async function checkCanvasPromptChanges(session: CanvasSession, edit: CanvasAiEdit) {
  const targetIds = new Set(
    (edit.updateOperations ?? [])
      .filter(
        (entry) =>
          entry.base !== undefined ||
          entry.negative !== undefined ||
          entry.characters !== undefined,
      )
      .map((entry) => entry.id),
  )
  if (!targetIds.size && !edit.createOperations?.length) {
    return
  }
  const originals = session.operations
    .filter((node) => targetIds.has(node.id))
    .map(({ id, request }) => ({
      id,
      base: request.base,
      negative: request.negative,
      characters: request.characters,
    }))
  const issue = await window.canvasApi.reviewCanvasPrompts(
    JSON.parse(JSON.stringify(edit)),
    JSON.parse(JSON.stringify(originals)),
  )
  if (issue) {
    throw new Error(issue)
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

export class CanvasEditStaleError extends Error {}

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
      throw new CanvasEditStaleError(`画布元素 #${id} 已更改或移除，请根据最新画布重新提问。`)
    }
    if ('request' in node && runningCards.has(node)) {
      throw new Error(`节点 #${id} 正在执行，请等待任务完成后再核对方案。`)
    }
  }
}
