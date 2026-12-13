import type { PreciseReference } from '@shared/generation/references'
import { copyBindingOverrides } from '@shared/generation/reference-overrides'
import { canvasEditTargets } from '@shared/canvas-ai'
import {
  describeOperation,
  proposalDifferences,
  type OperationDescription,
} from './canvas-proposal-changes'
import type {
  CanvasAiCreateOperation,
  CanvasAiEdit,
  CanvasAiImageSummary,
  CanvasAiNodeReference,
  CanvasAiOperationSummary,
  CanvasAiSnapshot,
  CanvasAiUpdateOperation,
} from '@shared/canvas-ai'
import type { IconName } from '../../shared/ui/icons'
import type { OperationDialogTab } from './CanvasOperationDialog.vue'
import {
  assertCanvasAiEditCurrent,
  assertCanvasProposalTargets,
  type CanvasAiEditGuard,
} from './canvas-ai-edit-guard'
import { referenceSourceLookup } from './canvas-reference-bindings'
import { freePosition } from './layout'
import { generationConflictWarnings } from '@shared/prompts/preset-warnings'
export {
  captureCanvasAiEditGuard,
  scopeCanvasAiEditGuard,
  type CanvasAiEditGuard,
} from './canvas-ai-edit-guard'
import {
  connectImageToOperation,
  disconnectImageFromOperation,
  estimateOperationPrice,
  newOperation,
  operationSize,
  operationSchedule,
  operationTitle,
  removeCanvasNode,
  resolvedReferenceName,
  setCanvasReferenceMode,
  TOOL_ICONS,
} from './operations'
import {
  activeOperationOutput,
  allOperationOutputs,
  type CanvasBox,
  type CanvasImage,
  type CanvasOperation,
  type CanvasPoint,
  type CanvasSession,
} from './session'

const WORKFLOW_GAP_X = 96

const OUTPUT_HISTORY_LIMIT = 12

export function canvasAiNodeReference(session: CanvasSession, id: number): CanvasAiNodeReference {
  const node = session.operations.find((operation) => operation.id === id)
  if (!node) {
    return { id }
  }
  const output = activeOperationOutput(node, allOperationOutputs(session, node))
  if (output) {
    return { id, outputId: output.id }
  }
  return node.sourceId === null ? { id } : { id, sourceId: node.sourceId }
}

export function buildCanvasAiSnapshot(
  session: CanvasSession,
  title: string,
  references: CanvasAiNodeReference[] = [],
  nodeIds?: ReadonlySet<number>,
  outputPage?: { offset: number; limit: number },
): CanvasAiSnapshot {
  const assets = new Map(session.images.map((image) => [image.id, image.asset]))
  const linkedImages = new Map<number, CanvasImage[]>()
  const referenceSource = referenceSourceLookup(session.images)
  for (const image of session.images) {
    if (image.operationId !== undefined && (!nodeIds || nodeIds.has(image.operationId))) {
      const links = linkedImages.get(image.operationId)
      if (links) {
        links.push(image)
      } else {
        linkedImages.set(image.operationId, [image])
      }
    }
  }

  const imageNodes = nodeIds
    ? session.images.filter((image) => nodeIds.has(image.id))
    : session.images
  const operationNodes = nodeIds
    ? session.operations.filter((op) => nodeIds.has(op.id))
    : session.operations
  const images: CanvasAiImageSummary[] = imageNodes.map((image) => ({
    id: image.id,
    label: image.asset.label ?? `图片 ${image.id}`,
    kind: image.asset.kind,
    galleryName: image.asset.kind === 'gallery' ? image.asset.name : undefined,
    favoriteId: image.asset.kind === 'favorite' ? image.asset.favoriteId : undefined,
    workspaceId: image.workspaceId,
    versionId: image.versionId,
    width: image.asset.width,
    height: image.asset.height,
    x: Math.round(image.x),
    y: Math.round(image.y),
    operationId: image.operationId,
  }))

  const operations: CanvasAiOperationSummary[] = operationNodes.map((node) => {
    const links = linkedImages.get(node.id)
    const outputs = links
      ? allOperationOutputs({ ...session, images: links }, node)
      : (node.outputs ?? [])
    const activeOutputId = activeOperationOutput(node, outputs)?.id
    const pinned = new Set(
      references.filter((ref) => ref.id === node.id).map((ref) => ref.outputId),
    )
    const history = outputPage
      ? outputs.slice(outputPage.offset, outputPage.offset + outputPage.limit)
      : outputs.filter(
          (output, index) =>
            index >= outputs.length - OUTPUT_HISTORY_LIMIT ||
            output.id === activeOutputId ||
            pinned.has(output.id),
        )
    return {
      outputMode: 'inline',
      activeOutputId,
      outputCount: outputs.length,
      outputs: history.map((output) => ({
        id: output.id,
        label: output.label,
        galleryName: output.asset.name,
        width: output.asset.width,
        height: output.asset.height,
        workspaceId: output.workspaceId,
        versionId: output.versionId,
      })),
      id: node.id,
      kind: node.kind,
      label: node.label,
      x: Math.round(node.x),
      y: Math.round(node.y),
      width: node.width,
      height: node.height,
      sourceId: node.sourceId,
      version: node.request.version,
      base: node.request.base,
      negative: node.request.negative,
      characters: node.request.characters.map((character) => ({ ...character })),
      params: {
        width: node.request.params.width,
        height: node.request.params.height,
        steps: node.request.params.steps,
        guidance: node.request.params.scale,
        cfgRescale: node.request.params.cfgRescale,
        noiseSchedule: node.request.params.noiseSchedule,
        sampler: node.request.params.sampler,
        seed: node.request.params.seed,
        count: node.request.params.count,
        omitReferenceBindingFields: node.request.params.omitReferenceBindingFields,
        qualityTags: node.request.params.qualityTags,
        qualityMode: node.request.params.qualityMode,
        ucPreset: node.request.params.ucPreset,
      },
      strength: node.strength,
      noise: node.noise,
      scale: node.scale,
      margins: { ...node.margins },
      hasMask: node.strokes.length > 0,
      effectiveNoiseSchedule: operationSchedule(node),
      outputSize: operationSize(
        node,
        node.sourceId === null ? undefined : assets.get(node.sourceId),
      ),
      anlasEstimate: estimateOperationPrice(
        node,
        node.sourceId === null ? undefined : assets.get(node.sourceId),
      ),
      preciseReferences: (node.request.params.preciseReferences ?? []).map((entry) => ({
        imageName: entry.imageName,
        imageId: referenceSource(node, 'precise', entry.imageName)?.id,
        mode: entry.mode,
        strength: entry.strength,
        fidelity: entry.fidelity,
        preferSameOutfit: entry.preferSameOutfit,
        targetCharacterIds: entry.targetCharacterIds?.slice(),
        bindingOverrides: copyBindingOverrides(entry.bindingOverrides),
      })),
      vibeReferences: (node.request.params.vibeReferences ?? []).map((entry) => ({
        imageName: entry.imageName,
        imageId: referenceSource(node, 'vibe', entry.imageName)?.id,
        strength: entry.strength,
        information: entry.information,
      })),
      lastRunMessage: node.lastRun?.message,
    }
  })

  return { title, selectedId: session.selectedId, images, operations }
}

function applyPreciseFields(
  node: CanvasOperation,
  entry: PreciseReference,
  update: Partial<Omit<PreciseReference, 'imageName'>>,
) {
  if (update.mode) {
    setCanvasReferenceMode(entry, update.mode, node.request.version)
  }
  if (update.strength !== undefined) {
    entry.strength = update.strength
  }
  if (update.fidelity !== undefined) {
    entry.fidelity = update.fidelity
  }
  if (update.preferSameOutfit !== undefined) {
    entry.preferSameOutfit = update.preferSameOutfit
  }
  if (update.targetCharacterIds !== undefined) {
    // 重新分配时不能把上一位角色的坐标或描述带给新角色。
    const previous = entry.targetCharacterIds
    if (
      previous?.length !== update.targetCharacterIds.length ||
      previous.some((id) => !update.targetCharacterIds!.includes(id))
    ) {
      delete entry.bindingOverrides
    }
    entry.targetCharacterIds = update.targetCharacterIds.slice()
  }
  if (update.bindingOverrides) {
    entry.bindingOverrides = copyBindingOverrides(update.bindingOverrides)
  }
}

function applyFields(
  node: CanvasOperation,
  patch: Omit<CanvasAiCreateOperation, 'kind' | 'tempId' | 'afterTempId'> | CanvasAiUpdateOperation,
) {
  if (patch.base !== undefined) {
    node.request.base = patch.base
  }
  if (patch.negative !== undefined) {
    node.request.negative = patch.negative
  }
  if (patch.characters !== undefined) {
    node.request.characters = patch.characters.map((character) => ({ ...character }))
  }
  if (patch.version !== undefined) {
    node.request.version = patch.version
    if (patch.version === 'v5' && node.request.params.vibeReferences?.length) {
      node.request.params.vibeReferences = []
      node.referenceBindings = node.referenceBindings?.filter((item) => item.role !== 'vibe')
    }
  }
  if (patch.width !== undefined) {
    node.request.params.width = patch.width
  }
  if (patch.height !== undefined) {
    node.request.params.height = patch.height
  }
  if (patch.steps !== undefined) {
    node.request.params.steps = patch.steps
  }
  if (patch.guidance !== undefined) {
    node.request.params.scale = patch.guidance
  }
  if (patch.cfgRescale !== undefined) {
    node.request.params.cfgRescale = patch.cfgRescale
  }
  if (patch.noiseSchedule !== undefined) {
    node.request.params.noiseSchedule = patch.noiseSchedule
  }
  if (patch.sampler !== undefined) {
    node.request.params.sampler = patch.sampler
  }
  if (patch.seed !== undefined) {
    node.request.params.seed = patch.seed
  }
  if (patch.count !== undefined) {
    node.request.params.count = patch.count
  }
  if (patch.omitReferenceBindingFields !== undefined) {
    node.request.params.omitReferenceBindingFields = patch.omitReferenceBindingFields
  }
  if (patch.qualityTags !== undefined) {
    node.request.params.qualityTags = patch.qualityTags
  }
  if (patch.qualityMode !== undefined) {
    node.request.params.qualityMode = patch.qualityMode
  }
  if (patch.ucPreset !== undefined) {
    node.request.params.ucPreset = patch.ucPreset
  }
  if (patch.strength !== undefined) {
    node.strength = patch.strength
  }
  if (patch.noise !== undefined) {
    node.noise = patch.noise
  }
  if (patch.scale !== undefined) {
    node.scale = patch.scale
  }
  if (patch.margins !== undefined) {
    node.margins = { ...node.margins, ...patch.margins }
  }
}

export interface CanvasAiAppliedTarget {
  id: number
  nodeKind: 'operation' | 'image'
  action: 'created' | 'updated' | 'connected' | 'disconnected' | 'removed'
  title: string
  summary: string
  icon: IconName
  openTab?: OperationDialogTab
}

interface OperationChange {
  node: CanvasOperation
  action: CanvasAiAppliedTarget['action']
  tabs: Set<OperationDialogTab>
  details: Set<string>
}

function operationTarget(
  change: OperationChange,
  images: Map<number, CanvasImage>,
): CanvasAiAppliedTarget {
  const { node, action, tabs, details } = change
  const size = operationSize(
    node,
    node.sourceId === null ? undefined : images.get(node.sourceId)?.asset,
  )
  const summary = [node.request.version.toUpperCase()]
  if (size) {
    summary.push(`${size.width}×${size.height}`)
  }
  summary.push(...details)
  let openTab: OperationDialogTab = 'references'
  if (tabs.has('prompt')) {
    openTab = 'prompt'
  } else if (tabs.has('params')) {
    openTab = 'params'
  }
  return {
    id: node.id,
    nodeKind: 'operation',
    action,
    title: operationTitle(node),
    summary: action === 'removed' ? '节点已从画布移除' : summary.join(' · '),
    icon: TOOL_ICONS[node.kind],
    openTab: action === 'removed' ? undefined : openTab,
  }
}

function boundReference<T extends { imageName: string }>(
  entries: T[] | undefined,
  image: CanvasImage,
) {
  const asset = image.asset
  if (asset.kind === 'gallery') {
    const alias = resolvedReferenceName(asset.name)
    return entries?.find((entry) => entry.imageName === asset.name || entry.imageName === alias)
  }
}

export function applyCanvasAiEdit(
  session: CanvasSession,
  edit: CanvasAiEdit,
  anchorPoint: CanvasPoint,
  guard: CanvasAiEditGuard,
  placedDimensions?: ReadonlyMap<string, { width: number; height: number }>,
) {
  assertCanvasAiEditCurrent(session, guard)
  assertCanvasProposalTargets(session, edit)
  const imagesById = new Map(session.images.map((image) => [image.id, image]))
  const describe = (node: CanvasOperation, created = false) =>
    describeOperation(
      node,
      node.sourceId === null ? undefined : imagesById.get(node.sourceId)?.asset,
      created,
    )
  const before = new Map<number, OperationDescription>()
  const { operationIds } = canvasEditTargets(edit)
  for (const node of session.operations) {
    if (operationIds.has(node.id)) {
      before.set(node.id, describe(node))
    }
  }
  const changes = new Map<number, OperationChange>()
  const placedImageResults: {
    target: CanvasAiAppliedTarget
    anlasEstimate?: string
    presetWarnings?: string[]
    fields: { label: string; before?: string; after?: string }[]
  }[] = []
  const focusBoxes: CanvasBox[] = []
  const imagesByTempId = new Map<string, CanvasImage>()
  const createdByTempId = new Map<string, CanvasOperation>()
  let lastCreated: CanvasOperation | null = null
  let selectedId: number | null = null

  const resolveImage = (imageId?: number, imageTempId?: string) => {
    if (imageTempId !== undefined) {
      return imagesByTempId.get(imageTempId)
    }
    if (imageId !== undefined) {
      return imagesById.get(imageId)
    }
    return undefined
  }

  // 0. Place chat attachment images requested by the AI proposal
  for (const [index, placed] of (edit.placeImages ?? []).entries()) {
    const existing = session.images.find(
      (image) => image.asset.kind === 'gallery' && image.asset.name === placed.imageName,
    )
    if (existing) {
      imagesByTempId.set(placed.tempId, existing)
      focusBoxes.push(existing)
      continue
    }
    const dim = placedDimensions?.get(placed.imageName)
    const naturalWidth = dim?.width || 832
    const naturalHeight = dim?.height || 1216
    const ratio = naturalWidth / naturalHeight
    const width = 300 * Math.min(1, ratio)
    const height = 300 / Math.max(1, ratio)
    const targetY = anchorPoint.y - height / 2 + index * (height + 28)
    const targetX = anchorPoint.x - width - WORKFLOW_GAP_X / 2
    const image: CanvasImage = {
      id: session.nextImageId++,
      asset: {
        kind: 'gallery',
        name: placed.imageName,
        label: placed.label?.trim() || undefined,
        width: dim?.width,
        height: dim?.height,
      },
      x: 0,
      y: targetY,
      width,
      height,
    }
    image.x = freePosition(session, { ...image, x: targetX, y: targetY })
    session.images.push(image)
    imagesById.set(image.id, image)
    imagesByTempId.set(placed.tempId, image)
    focusBoxes.push(image)
    const title = image.asset.label?.trim() || `图片 ${image.id}`
    placedImageResults.push({
      target: {
        id: image.id,
        nodeKind: 'image',
        action: 'created',
        title,
        summary: '从对话附图放入画布',
        icon: 'image',
      },
      fields: [
        { label: '类型', after: '画布图片' },
        { label: '来源', after: image.asset.label ?? placed.imageName },
      ],
    })
  }

  function recordChange(
    node: CanvasOperation,
    action: CanvasAiAppliedTarget['action'],
    tab: OperationDialogTab,
    detail?: string,
  ) {
    const change: OperationChange = changes.get(node.id) ?? {
      node,
      action,
      tabs: new Set(),
      details: new Set(),
    }
    if (action === 'removed' || (change.action !== 'created' && change.action !== 'updated')) {
      change.action = action
    }
    change.tabs.add(tab)
    if (detail) {
      change.details.add(detail)
    }
    changes.set(node.id, change)
  }

  // 1. Update existing operations
  for (const update of edit.updateOperations ?? []) {
    const node = session.operations.find((item) => item.id === update.id)
    if (!node) {
      continue
    }
    if (update.kind && update.kind !== node.kind) {
      node.kind = update.kind
    }
    applyFields(node, update)
    const hasSourcePatch =
      update.sourceImageId !== undefined || update.sourceImageTempId !== undefined
    if (hasSourcePatch) {
      const nextSource =
        update.sourceImageId === null
          ? undefined
          : resolveImage(update.sourceImageId, update.sourceImageTempId)
      const nextSourceId = nextSource?.id ?? null
      if (nextSourceId !== node.sourceId) {
        const previousSource = node.sourceId === null ? undefined : imagesById.get(node.sourceId)
        if (previousSource) {
          disconnectImageFromOperation(node, previousSource, 'source')
        }
        if (nextSource) {
          connectImageToOperation(node, nextSource, 'source')
        }
      }
    }
    const {
      id: _id,
      base,
      negative,
      characters,
      sourceImageId,
      sourceImageTempId,
      ...params
    } = update
    if (base !== undefined || negative !== undefined || characters !== undefined) {
      recordChange(node, 'updated', 'prompt', '已更新提示词')
    }
    if (Object.values(params).some((value) => value !== undefined)) {
      recordChange(node, 'updated', 'params', '已更新参数')
    }
    if (sourceImageId !== undefined || sourceImageTempId !== undefined) {
      recordChange(node, 'updated', 'references', '已调整底图')
    }
    focusBoxes.push(node)
    selectedId = node.id
  }

  // 2. Create new operations (chaining workflow nodes left-to-right cleanly)
  for (const spec of edit.createOperations ?? []) {
    const sourceImage = resolveImage(spec.sourceImageId, spec.sourceImageTempId)
    const firstRefImage =
      resolveImage(
        spec.preciseReferences?.[0]?.imageId,
        spec.preciseReferences?.[0]?.imageTempId,
      ) ?? resolveImage(spec.vibeReferences?.[0]?.imageId, spec.vibeReferences?.[0]?.imageTempId)
    const node = newOperation(spec.kind, session.nextImageId++, sourceImage)
    if (spec.label) {
      node.label = spec.label.trim()
    }
    applyFields(node, spec)
    if (sourceImage) {
      connectImageToOperation(node, sourceImage, 'source')
    }
    recordChange(node, 'created', spec.kind === 'generate' ? 'prompt' : 'params')

    const anchorImage = sourceImage ?? firstRefImage
    const predecessor =
      (spec.afterTempId ? createdByTempId.get(spec.afterTempId) : undefined) ??
      (anchorImage && !createdByTempId.size ? anchorImage : lastCreated)

    let targetX = anchorPoint.x - node.width / 2
    let targetY = anchorPoint.y - node.height / 2
    if (predecessor) {
      targetX = predecessor.x + predecessor.width + WORKFLOW_GAP_X
      targetY = predecessor.y
    }
    node.x = freePosition(session, { ...node, x: targetX, y: targetY })
    node.y = targetY

    session.operations.push(node)
    if (spec.tempId) {
      createdByTempId.set(spec.tempId, node)
    }
    lastCreated = node
    focusBoxes.push(node)
    if (sourceImage) {
      focusBoxes.push(sourceImage)
    }
    selectedId = node.id

    // Attach inline precise references declared directly on createOperations
    for (const ref of spec.preciseReferences ?? []) {
      const image = resolveImage(ref.imageId, ref.imageTempId)
      if (!image || image.asset.kind !== 'gallery') {
        continue
      }
      connectImageToOperation(node, image, 'precise')
      const entry = boundReference(node.request.params.preciseReferences, image)
      recordChange(node, 'connected', 'references', '已连接精确参考')
      if (entry) {
        applyPreciseFields(node, entry, ref)
      }
      focusBoxes.push(image)
    }

    // Attach inline Vibe references declared directly on createOperations (V4.5 only)
    for (const vibe of spec.vibeReferences ?? []) {
      const image = resolveImage(vibe.imageId, vibe.imageTempId)
      if (!image || image.asset.kind !== 'gallery' || node.request.version === 'v5') {
        continue
      }
      connectImageToOperation(node, image, 'vibe')
      const entry = boundReference(node.request.params.vibeReferences, image)
      recordChange(node, 'connected', 'references', '已连接 Vibe')
      if (entry) {
        if (vibe.strength !== undefined) {
          entry.strength = vibe.strength
        }
        if (vibe.information !== undefined) {
          entry.information = vibe.information
        }
      }
      focusBoxes.push(image)
    }
  }

  // 3. Connect explicit wires
  for (const wire of edit.connectWires ?? []) {
    const image = resolveImage(wire.imageId, wire.imageTempId)
    const node = wire.operationTempId
      ? createdByTempId.get(wire.operationTempId)
      : session.operations.find((item) => item.id === wire.operationId)
    if (!image || !node) {
      continue
    }
    if ((wire.role === 'precise' || wire.role === 'vibe') && image.asset.kind !== 'gallery') {
      continue
    }
    connectImageToOperation(node, image, wire.role)
    recordChange(
      node,
      'connected',
      'references',
      '已连接' + (image.asset.label?.trim() || `图片 ${image.id}`),
    )
    if (wire.role === 'img2img' || wire.role === 'source') {
      if (wire.strength !== undefined) {
        node.strength = wire.strength
      }
      if (wire.noise !== undefined) {
        node.noise = wire.noise
      }
    } else if (wire.role === 'precise') {
      const entry = boundReference(node.request.params.preciseReferences, image)
      if (entry) {
        applyPreciseFields(node, entry, wire)
      }
    } else if (wire.role === 'vibe') {
      const entry = boundReference(node.request.params.vibeReferences, image)
      if (entry) {
        if (wire.strength !== undefined) {
          entry.strength = wire.strength
        }
        if (wire.information !== undefined) {
          entry.information = wire.information
        }
      }
    }
    focusBoxes.push(image, node)
    selectedId = node.id
  }

  // 4. Disconnect wires
  for (const wire of edit.disconnectWires ?? []) {
    const image = imagesById.get(wire.imageId)
    const node = session.operations.find((item) => item.id === wire.operationId)
    if (!image || !node) {
      continue
    }
    if (wire.role === 'precise' && !boundReference(node.request.params.preciseReferences, image)) {
      continue
    }
    if (wire.role === 'vibe' && !boundReference(node.request.params.vibeReferences, image)) {
      continue
    }
    if ((wire.role === 'img2img' || wire.role === 'source') && node.sourceId !== image.id) {
      continue
    }
    disconnectImageFromOperation(node, image, wire.role)
    recordChange(
      node,
      'disconnected',
      'references',
      '已断开' + (image.asset.label?.trim() || `图片 ${image.id}`),
    )
    focusBoxes.push(node)
    selectedId = node.id
  }

  // 5. Remove explicitly requested operation boxes
  const removeIds = new Set(edit.removeOperationIds ?? [])
  if (removeIds.size) {
    for (const node of session.operations) {
      if (removeIds.has(node.id)) {
        recordChange(node, 'removed', 'params')
      }
    }
    for (const id of removeIds) {
      removeCanvasNode(session, id)
    }
  }

  const results = [
    ...placedImageResults,
    ...Array.from(changes.values()).flatMap((change) => {
      const original = before.get(change.node.id)
      const after = change.action === 'removed' ? undefined : describe(change.node, !original)
      const fields = proposalDifferences(original, after)
      if (!fields.length) {
        return []
      }
      const target = operationTarget(change, imagesById)
      if (original && after) {
        const links = fields.filter((field) => ['底图', '精确参考', 'Vibe'].includes(field.label))
        target.action = 'updated'
        if (links.length === fields.length && links.every((field) => field.before === '无')) {
          target.action = 'connected'
        } else if (links.length === fields.length && links.every((field) => field.after === '无')) {
          target.action = 'disconnected'
        }
        target.summary = fields.map(({ label }) => label).join('、') + '已更改'
      } else if (after) {
        target.summary = [
          after.模型,
          after.画幅?.replace(' × ', '×'),
          after.数量 && after.数量 !== '1' ? after.数量 + ' 张' : '',
          after.底图 !== '无' ? '底图 ' + after.底图 : '',
          after.精确参考 && after.精确参考 !== '无' ? '精确参考' : '',
          after.Vibe && after.Vibe !== '无' ? 'Vibe' : '',
        ]
          .filter(Boolean)
          .join(' · ')
      }
      const sourceId = change.node.sourceId
      const source = sourceId === null ? undefined : imagesById.get(sourceId)?.asset
      const anlasEstimate = after ? estimateOperationPrice(change.node, source) : undefined
      const warnings =
        after && change.node.kind !== 'upscale'
          ? generationConflictWarnings(change.node.request)
          : []
      return [
        { target, fields, anlasEstimate, presetWarnings: warnings.length ? warnings : undefined },
      ]
    }),
  ]
  return {
    summaries: results.map(({ target }) => target.title + ' · ' + target.summary),
    targets: results.map(({ target }) => target),
    differences: results,
    focusBoxes: focusBoxes.filter((box) => !removeIds.has(box.id)),
    selectedId: selectedId !== null && removeIds.has(selectedId) ? null : selectedId,
  }
}
