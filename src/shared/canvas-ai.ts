import type { CanvasTool } from './canvas-project'
import type { PreciseReference } from './generation/references'
import type { NaiNoiseSchedule, NaiSampler, NaiVersion, UcPreset } from './generation/types'
import type { AiCharacter } from './prompts/types'

export const MAX_CANVAS_AI_REFERENCES = 6
export const CANVAS_MASK_PREVIEW_EDGE = 256

export type CanvasAiMode = 'chat' | 'edit'
export type CanvasAiWireRole = 'img2img' | 'precise' | 'vibe' | 'source'
export type CanvasAiReferenceMode = PreciseReference['mode']
export type CanvasAiQualityMode = 'standard' | 'light'

export interface CanvasAiNodeReference {
  id: number
  outputId?: string
  sourceId?: number
}

export type CanvasAiAttachment =
  | { kind: 'image'; label: string; imageName: string }
  | { kind: 'document'; label: string; text: string }

export const MAX_CANVAS_DOCUMENT_CHARS = 16_384
export const MAX_CANVAS_DOCUMENT_CONTEXT_CHARS = 48_000

export function validateCanvasAttachments(attachments: CanvasAiAttachment[], nodeCount: number) {
  if (!Array.isArray(attachments) || attachments.length + nodeCount > MAX_CANVAS_AI_REFERENCES) {
    throw new Error(`每条消息最多引用 ${MAX_CANVAS_AI_REFERENCES} 个画布元素或附件`)
  }
  let totalChars = 0
  for (const file of attachments) {
    if (!file || typeof file.label !== 'string' || !file.label.trim() || file.label.length > 120) {
      throw new Error('附件名称无效')
    }
    if (
      file.kind === 'image' &&
      typeof file.imageName === 'string' &&
      /^ref-[a-f0-9]{64}\.png$/.test(file.imageName)
    ) {
      continue
    }
    if (
      file.kind !== 'document' ||
      typeof file.text !== 'string' ||
      !file.text.trim() ||
      file.text.length > MAX_CANVAS_DOCUMENT_CHARS
    ) {
      throw new Error(`文档须包含正文，且每份最多 ${MAX_CANVAS_DOCUMENT_CHARS} 个字符`)
    }
    totalChars += file.text.length
  }
  if (totalChars > MAX_CANVAS_DOCUMENT_CONTEXT_CHARS) {
    throw new Error(`每条消息的文档合计最多 ${MAX_CANVAS_DOCUMENT_CONTEXT_CHARS} 个字符`)
  }
}

export interface CanvasAiMessage {
  role: 'user' | 'assistant'
  content: string
  attachments?: CanvasAiAttachment[]
  references?: CanvasAiNodeReference[]
}

export const CANVAS_AI_HISTORY_WINDOW = 24

export function canvasAiRecentReferences(messages: readonly CanvasAiMessage[]) {
  const recent: { reference: CanvasAiNodeReference; turnsAgo: number }[] = []
  const seen = new Set<string>()
  let turnsAgo = 0
  for (const message of messages.slice(-CANVAS_AI_HISTORY_WINDOW, -1).reverse()) {
    if (message.role !== 'user') {
      continue
    }
    turnsAgo++
    for (const ref of message.references?.slice(0, MAX_CANVAS_AI_REFERENCES) ?? []) {
      const reference = { id: ref.id, sourceId: ref.sourceId, outputId: ref.outputId }
      const key = JSON.stringify(reference)
      if (seen.has(key)) {
        continue
      }
      recent.push({ reference, turnsAgo })
      seen.add(key)
      if (recent.length >= MAX_CANVAS_AI_REFERENCES) {
        return recent
      }
    }
  }
  return recent
}

export interface CanvasAiPreciseRefSummary {
  preferSameOutfit?: boolean
  targetCharacterIds?: string[]
  bindingOverrides?: PreciseReference['bindingOverrides']
  imageName: string
  imageId?: number
  mode: CanvasAiReferenceMode
  strength: number
  fidelity?: number
}

export interface CanvasAiVibeRefSummary {
  imageName: string
  imageId?: number
  strength: number
  information: number
}

export interface CanvasAiImageSummary {
  id: number
  label: string
  kind: 'gallery' | 'favorite'
  galleryName?: string
  favoriteId?: string
  workspaceId?: string
  versionId?: string
  width?: number
  height?: number
  x: number
  y: number
  operationId?: number
}

export interface CanvasAiOutputSummary {
  id: string
  label: string
  galleryName: string
  workspaceId?: string
  versionId?: string
  width?: number
  height?: number
}

export interface CanvasAiOperationSummary {
  id: number
  kind: CanvasTool
  label?: string
  x: number
  y: number
  width: number
  height: number
  sourceId: number | null
  version: NaiVersion
  base: string
  negative: string
  characters: AiCharacter[]
  params: {
    width: number
    height: number
    steps: number
    guidance: number
    cfgRescale: number
    noiseSchedule: NaiNoiseSchedule
    sampler: NaiSampler
    seed: number | null
    count: number
    omitReferenceBindingFields?: boolean
    qualityTags: boolean
    qualityMode?: CanvasAiQualityMode
    ucPreset: UcPreset
  }
  strength: number
  noise: number
  scale: 1 | 1.5
  margins: { left: number; right: number; top: number; bottom: number }
  hasMask: boolean
  /** 与画布执行栏相同的估算，缺少订阅信息时返回区间。 */
  anlasEstimate?: string
  effectiveNoiseSchedule?: NaiNoiseSchedule
  outputSize?: { width: number; height: number }
  preciseReferences: CanvasAiPreciseRefSummary[]
  vibeReferences: CanvasAiVibeRefSummary[]
  outputMode: 'inline' | 'branch'
  activeOutputId?: string
  outputs: CanvasAiOutputSummary[]
  outputCount: number
  lastRunMessage?: string
}

export interface CanvasAiSnapshot {
  selectedId: number | null
  title: string
  images: CanvasAiImageSummary[]
  operations: CanvasAiOperationSummary[]
}

export interface CanvasAiPlaceImage {
  tempId: string
  imageName: string
  label?: string
}

export interface CanvasAiCreateOperation {
  tempId?: string
  label?: string
  kind: Exclude<CanvasTool, 'img2img'>
  sourceImageId?: number
  sourceImageTempId?: string
  afterTempId?: string
  base?: string
  negative?: string
  characters?: AiCharacter[]
  version?: NaiVersion
  width?: number
  height?: number
  steps?: number
  guidance?: number
  cfgRescale?: number
  noiseSchedule?: NaiNoiseSchedule
  sampler?: NaiSampler
  seed?: number | null
  count?: number
  omitReferenceBindingFields?: boolean
  qualityTags?: boolean
  qualityMode?: CanvasAiQualityMode
  ucPreset?: UcPreset
  strength?: number
  noise?: number
  scale?: 1 | 1.5
  margins?: Partial<{ left: number; right: number; top: number; bottom: number }>
  preciseReferences?: {
    imageId?: number
    imageTempId?: string
    mode?: CanvasAiReferenceMode
    strength?: number
    fidelity?: number
    preferSameOutfit?: boolean
    targetCharacterIds?: string[]
    bindingOverrides?: PreciseReference['bindingOverrides']
  }[]
  vibeReferences?: {
    imageId?: number
    imageTempId?: string
    strength?: number
    information?: number
  }[]
}

export interface CanvasAiUpdateOperation {
  id: number
  kind?: Exclude<CanvasTool, 'img2img'>
  sourceImageId?: number | null
  sourceImageTempId?: string
  base?: string
  negative?: string
  characters?: AiCharacter[]
  version?: NaiVersion
  width?: number
  height?: number
  steps?: number
  guidance?: number
  cfgRescale?: number
  noiseSchedule?: NaiNoiseSchedule
  sampler?: NaiSampler
  seed?: number | null
  count?: number
  omitReferenceBindingFields?: boolean
  qualityTags?: boolean
  qualityMode?: CanvasAiQualityMode
  ucPreset?: UcPreset
  strength?: number
  noise?: number
  scale?: 1 | 1.5
  margins?: Partial<{ left: number; right: number; top: number; bottom: number }>
}

export interface CanvasAiConnectWire {
  imageId?: number
  imageTempId?: string
  operationId?: number
  operationTempId?: string
  role: CanvasAiWireRole
  strength?: number
  noise?: number
  mode?: CanvasAiReferenceMode
  fidelity?: number
  preferSameOutfit?: boolean
  targetCharacterIds?: string[]
  bindingOverrides?: PreciseReference['bindingOverrides']
  information?: number
}

export interface CanvasAiDisconnectWire {
  imageId: number
  operationId: number
  role: CanvasAiWireRole
}

export interface CanvasAiEdit {
  placeImages?: CanvasAiPlaceImage[]
  createOperations?: CanvasAiCreateOperation[]
  updateOperations?: CanvasAiUpdateOperation[]
  connectWires?: CanvasAiConnectWire[]
  disconnectWires?: CanvasAiDisconnectWire[]
  removeOperationIds?: number[]
}

export interface CanvasAiMaskPreview {
  operationId: number
  sourceId: number
  png: string
}

export interface CanvasContextCompaction {
  text: string
  /** 本次新压缩覆盖的未压缩消息条数（从请求 messages 头部起算） */
  compactedDeltaCount: number
}

export interface CanvasAiUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** 接管助手未声明模型上限时省略。 */
  contextWindow?: number
  estimated?: boolean
}

export interface CanvasAiStreamEvent {
  requestId: string
  kind: 'delta' | 'step' | 'reset'
  text?: string
  step?: string
}

export interface CanvasAiCompactRequest {
  requestId?: string
  previousSummary?: string
  messages: CanvasAiMessage[]
  canvasTitle?: string
}

export interface CanvasAiCompactResult {
  summary: string
  compactedDeltaCount: number
}

export interface CanvasAiRequest {
  maskPreviews?: CanvasAiMaskPreview[]
  mode: CanvasAiMode
  messages: CanvasAiMessage[]
  /** 更早对话的压缩摘要（Codex 风格自动/手动上下文压缩结果） */
  contextSummary?: string
  /** 上一轮服务端返回的真实 prompt tokens，用于判断是否接近自动压缩阈值 */
  lastPromptTokens?: number
  requestId?: string
  references?: CanvasAiNodeReference[]
  referencedIds: number[]
  /** 本轮显式指定的 Skill，按优先级排列，最多 6 个。 */
  skillIds?: string[]
  canvas: CanvasAiSnapshot
}

export interface CanvasAiResult {
  message: string
  /** 本轮由主进程确认返回过完整配置的卡片，采纳时需要检查原稿。 */
  inspectedOperationIds?: number[]
  edit?: CanvasAiEdit
  compaction?: CanvasContextCompaction
  usage?: CanvasAiUsage
}

export function canvasEditTargets(edit: CanvasAiEdit) {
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
      if (typeof ref.imageId === 'number') {
        imageIds.add(ref.imageId)
      }
    }
  }
  for (const wire of [...(edit.connectWires ?? []), ...(edit.disconnectWires ?? [])]) {
    if (typeof wire.imageId === 'number') {
      imageIds.add(wire.imageId)
    }
    if (wire.operationId !== undefined) {
      operationIds.add(wire.operationId)
    }
  }
  return { imageIds, operationIds }
}

export function assertCanvasReferenceKinds(edit: CanvasAiEdit) {
  const roles = new Map<string | number, 'precise' | 'vibe'>()
  function assign(target: string | number, role: 'precise' | 'vibe') {
    if (roles.has(target) && roles.get(target) !== role) {
      throw new Error('同一操作卡不能在一份方案中同时连接精确参考和 Vibe，请只保留一种用途')
    }
    roles.set(target, role)
  }
  for (const spec of edit.createOperations ?? []) {
    if (spec.preciseReferences?.length && spec.vibeReferences?.length) {
      throw new Error('同一操作卡不能同时使用精确参考和 Vibe')
    }
    if (spec.tempId && spec.preciseReferences?.length) {
      assign(spec.tempId, 'precise')
    }
    if (spec.tempId && spec.vibeReferences?.length) {
      assign(spec.tempId, 'vibe')
    }
  }
  for (const wire of edit.connectWires ?? []) {
    const target = wire.operationId ?? wire.operationTempId
    if (target !== undefined && (wire.role === 'precise' || wire.role === 'vibe')) {
      assign(target, wire.role)
    }
  }
}
