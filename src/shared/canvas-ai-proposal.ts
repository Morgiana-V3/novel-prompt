import type {
  CanvasAiCreateOperation,
  CanvasAiEdit,
  CanvasAiPlaceImage,
  CanvasAiUpdateOperation,
} from './canvas-ai'
import { assertCanvasReferenceKinds } from './canvas-ai'
import { defaultCanvasVersion } from './canvas-project'
import { MAX_CHARACTERS, isGridPosition, parsePosition } from './generation/presets'
import {
  CHARACTER_ID_SCHEMA,
  MAX_REFERENCES,
  REFERENCE_MODES,
  REFERENCE_SCHEMA,
  checkReferenceTargets,
  hasOutfitPreference,
} from './generation/references'
import {
  NAI_NOISE_SCHEDULES,
  NAI_SAMPLERS,
  NAI_VERSIONS,
  UC_PRESET_NAMES,
} from './generation/types'
import { MAX_VIBES } from './generation/vibes'
import { validBindingOverrides } from './generation/reference-overrides'
import { validateArguments, type Schema } from './contracts/json-schema'

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
const tempId = { type: 'string', minLength: 1, maxLength: 100 }
const text = { type: 'string', maxLength: 30000 }
const fraction = { type: 'number', minimum: 0, maximum: 1 }
const amount = { type: 'number', minimum: 0, maximum: 5 }
const dimension = { type: 'integer', minimum: 64, maximum: 4096 }
const margin = { type: 'integer', minimum: 0, maximum: 1024 }
const kind = { type: 'string', enum: ['generate', 'inpaint', 'outpaint', 'enhance', 'upscale'] }
const role = { type: 'string', enum: ['img2img', 'source', 'precise', 'vibe'] }
const mode = { type: 'string', enum: REFERENCE_MODES }

function object(properties: Record<string, Schema>, required: string[] = []): Schema {
  return { type: 'object', properties, required, additionalProperties: false }
}

function list(items: Schema, maxItems: number, minItems = 0): Schema {
  return { type: 'array', items, minItems, maxItems }
}

const fields = {
  kind,
  base: text,
  negative: text,
  characters: list(
    object(
      {
        id: CHARACTER_ID_SCHEMA,
        prompt: text,
        negative: text,
        position: {
          type: 'string',
          maxLength: 100,
          description:
            '按该卡的模型填写。V4.5 只用 A1～E5 网格，例如 B3。V5 也可用 0～1 的 x,y 坐标，例如 0.35,0.5。不指定时可省略。',
        },
      },
      ['prompt'],
    ),
    MAX_CHARACTERS.v5,
  ),
  version: { type: 'string', enum: NAI_VERSIONS },
  width: dimension,
  height: dimension,
  steps: { type: 'integer', minimum: 1, maximum: 50 },
  guidance: { type: 'number', minimum: 0, maximum: 10 },
  cfgRescale: fraction,
  noiseSchedule: { type: 'string', enum: NAI_NOISE_SCHEDULES },
  sampler: { type: 'string', enum: NAI_SAMPLERS },
  seed: { type: ['integer', 'null'], minimum: 0, maximum: 4294967295 },
  count: { type: 'integer', enum: [1, 2, 4] },
  omitReferenceBindingFields: { type: 'boolean' },
  qualityTags: { type: 'boolean' },
  qualityMode: { type: 'string', enum: ['standard', 'light'] },
  ucPreset: { type: 'string', enum: UC_PRESET_NAMES },
  strength: { type: 'number', minimum: 0.01, maximum: 1 },
  noise: fraction,
  scale: { type: 'number', enum: [1, 1.5] },
  margins: object({ left: margin, right: margin, top: margin, bottom: margin }),
}
const placeImage = object(
  {
    tempId,
    imageName: { type: 'string', minLength: 1, maxLength: 120 },
    label: { type: 'string', minLength: 1, maxLength: 120 },
  } satisfies Record<keyof CanvasAiPlaceImage, Schema>,
  ['tempId', 'imageName'],
)
const bindingFields = {
  preferSameOutfit: REFERENCE_SCHEMA.items.properties.preferSameOutfit,
  bindingOverrides: REFERENCE_SCHEMA.items.properties.bindingOverrides,
  targetCharacterIds: REFERENCE_SCHEMA.items.properties.targetCharacterIds,
}
const create = object(
  {
    ...fields,
    tempId,
    label: {
      type: 'string',
      minLength: 1,
      maxLength: 60,
      description: '新卡的单行短标题，点明实际场景、动作或对照项，避免用序号代替内容。',
    },
    afterTempId: tempId,
    sourceImageId: id,
    sourceImageTempId: tempId,
    preciseReferences: list(
      object({
        imageId: id,
        imageTempId: tempId,
        mode,
        strength: amount,
        fidelity: fraction,
        ...bindingFields,
      }),
      MAX_REFERENCES,
    ),
    vibeReferences: list(
      object({ imageId: id, imageTempId: tempId, strength: fraction, information: fraction }),
      MAX_VIBES,
    ),
  } satisfies Record<keyof CanvasAiCreateOperation, Schema>,
  ['kind'],
)
const update = object(
  {
    ...fields,
    id,
    sourceImageId: { ...id, type: ['integer', 'null'] },
    sourceImageTempId: tempId,
  } satisfies Record<keyof CanvasAiUpdateOperation, Schema>,
  ['id'],
)
const connect = object(
  {
    imageId: id,
    imageTempId: tempId,
    operationId: id,
    operationTempId: tempId,
    role,
    strength: amount,
    noise: fraction,
    mode,
    fidelity: fraction,
    ...bindingFields,
    information: fraction,
  },
  ['role'],
)
const disconnect = object({ imageId: id, operationId: id, role }, [
  'imageId',
  'operationId',
  'role',
])
const MAX_EDIT_ITEMS = 64

export const CANVAS_EDIT_SCHEMA = object({
  placeImages: list(placeImage, MAX_EDIT_ITEMS, 1),
  createOperations: list(create, MAX_EDIT_ITEMS, 1),
  updateOperations: list(update, MAX_EDIT_ITEMS, 1),
  connectWires: list(connect, MAX_EDIT_ITEMS, 1),
  disconnectWires: list(disconnect, MAX_EDIT_ITEMS, 1),
  removeOperationIds: list(id, MAX_EDIT_ITEMS, 1),
} satisfies Record<keyof CanvasAiEdit, Schema>)

export class CanvasCharacterError extends Error {}

export function assertCanvasCharacters(
  { version, characters }: Pick<CanvasAiUpdateOperation, 'version' | 'characters'>,
  label: string,
) {
  if (!characters) {
    return
  }
  if (version && characters.length > MAX_CHARACTERS[version]) {
    throw new CanvasCharacterError(
      `${label} 的 ${version.toUpperCase()} 最多支持 ${MAX_CHARACTERS[version]} 条角色提示词。`,
    )
  }
  for (const [index, character] of characters.entries()) {
    const position = character.position?.trim()
    if (!position || isGridPosition(position)) {
      continue
    }
    const name = `${label} 的角色 ${index + 1}`
    if (version === 'v4.5') {
      throw new CanvasCharacterError(
        `${name} 位置无效。V4.5 只接受 A1～E5 网格，例如 B3。请保留其他字段，仅更正位置。`,
      )
    }
    if (!parsePosition(position)) {
      throw new CanvasCharacterError(
        `${name} 位置无效。请填 A1～E5 网格，V5 也可填 0～1 坐标，例如 0.35,0.5。`,
      )
    }
  }
}

function checkParameters(spec: CanvasAiUpdateOperation | CanvasAiCreateOperation, label: string) {
  const margins = Object.values(spec.margins ?? {})
  if (
    [spec.width, spec.height, ...margins].some((value) => value !== undefined && value % 64 !== 0)
  ) {
    throw new Error(label + ' 的画幅和扩图边距须为 64 的倍数')
  }
  if (spec.width && spec.height && spec.width * spec.height > 4 * 1024 * 1024) {
    throw new Error(label + ' 的画幅总像素超出限制')
  }
  assertCanvasCharacters(spec, label)
}

export function parseCanvasProposalEdit(raw: unknown): CanvasAiEdit {
  validateArguments(raw, CANVAS_EDIT_SCHEMA, 'edit')
  const edit = raw as CanvasAiEdit
  const count = Object.values(edit).reduce(
    (total: number, items: unknown[]) => total + items.length,
    0,
  )
  if (!count || count > MAX_EDIT_ITEMS) {
    throw new Error('一份画布建议需要包含 1～64 项修改')
  }
  const imageTempIds = new Set<string>()
  for (const placed of edit.placeImages ?? []) {
    if (!placed.tempId.trim() || imageTempIds.has(placed.tempId)) {
      throw new Error('放入画布图片的 tempId 不能为空或重复')
    }
    if (!/^ref-[a-f0-9]{64}\.png$/.test(placed.imageName)) {
      throw new Error('放入画布图片的 imageName 格式无效')
    }
    imageTempIds.add(placed.tempId)
  }
  const assertImageSource = (imageId: number | undefined, imageTempId: string | undefined) => {
    if ((imageId === undefined) === (imageTempId === undefined)) {
      throw new Error('图片引用必须指定且只指定 imageId 或 imageTempId 之一')
    }
    if (imageTempId !== undefined && !imageTempIds.has(imageTempId)) {
      throw new Error(`引用的临时图片 ${imageTempId} 未在 placeImages 中声明`)
    }
  }
  const tempIds = new Set<string>()
  for (const [index, spec] of (edit.createOperations ?? []).entries()) {
    if (
      spec.label !== undefined &&
      (!spec.label.trim() || /[\r\n\u2028\u2029]/u.test(spec.label))
    ) {
      throw new Error('新建操作卡的标题需要一行可见文字')
    }
    if (spec.sourceImageId !== undefined && spec.sourceImageTempId !== undefined) {
      throw new Error('新建操作卡不能同时指定 sourceImageId 和 sourceImageTempId')
    }
    if (spec.sourceImageTempId !== undefined && !imageTempIds.has(spec.sourceImageTempId)) {
      throw new Error(`底图临时引用 ${spec.sourceImageTempId} 未在 placeImages 中声明`)
    }
    const version = spec.version ?? defaultCanvasVersion(spec.kind)
    checkParameters({ ...spec, version }, `新卡 ${index + 1}`)
    for (const ref of spec.preciseReferences ?? []) {
      assertImageSource(ref.imageId, ref.imageTempId)
      if (
        ref.preferSameOutfit !== undefined &&
        (version !== 'v5' || !hasOutfitPreference(ref.mode ?? 'character'))
      ) {
        throw new Error('仅 V5 角色类精确参考支持沿用服装')
      }
      if (!validBindingOverrides(ref.bindingOverrides, ref.targetCharacterIds)) {
        throw new Error('参考覆盖的角色、描述或坐标无效')
      }
      if (
        ref.targetCharacterIds !== undefined &&
        (version !== 'v5' ||
          !hasOutfitPreference(ref.mode ?? 'character') ||
          new Set(ref.targetCharacterIds).size !== ref.targetCharacterIds.length)
      ) {
        throw new Error('仅 V5 角色类精确参考支持不重复的关联角色')
      }
    }
    for (const vibe of spec.vibeReferences ?? []) {
      assertImageSource(vibe.imageId, vibe.imageTempId)
    }
    checkReferenceTargets(spec.preciseReferences ?? [], spec.characters ?? [])
    if (
      version === 'v4.5' &&
      spec.preciseReferences?.some((ref) => ref.mode === 'costume' || (ref.strength ?? 0) > 1)
    ) {
      throw new Error('V4.5 精确参考不支持服装用途或超过 1 的强度')
    }
    if (spec.afterTempId && !tempIds.has(spec.afterTempId)) {
      throw new Error('afterTempId 必须指向同一建议中更早创建的操作卡')
    }
    if (spec.tempId !== undefined) {
      if (!spec.tempId.trim() || tempIds.has(spec.tempId)) {
        throw new Error('新建卡片的 tempId 不能为空或重复')
      }
      tempIds.add(spec.tempId)
    }
    if (
      spec.kind !== 'generate' &&
      (spec.preciseReferences?.length || spec.vibeReferences?.length)
    ) {
      throw new Error('精确参考和 Vibe 连线需要生图卡')
    }
    if (spec.vibeReferences?.length && (spec.preciseReferences?.length || version === 'v5')) {
      throw new Error('Vibe 需要 V4.5 且不能与精确参考同时使用')
    }
  }
  for (const update of edit.updateOperations ?? []) {
    if (Object.keys(update).length === 1) {
      throw new Error('更新操作卡必须提供需要修改的字段')
    }
    if (update.sourceImageId !== undefined && update.sourceImageTempId !== undefined) {
      throw new Error('更新操作卡不能同时指定 sourceImageId 和 sourceImageTempId')
    }
    if (update.sourceImageTempId !== undefined && !imageTempIds.has(update.sourceImageTempId)) {
      throw new Error(`底图临时引用 ${update.sourceImageTempId} 未在 placeImages 中声明`)
    }
    checkParameters(update, `操作卡 #${update.id}`)
  }
  for (const wire of edit.connectWires ?? []) {
    assertImageSource(wire.imageId, wire.imageTempId)
    if ((wire.operationId === undefined) === (wire.operationTempId === undefined)) {
      throw new Error('连线必须指定且只指定一个现有卡片或新建卡片')
    }
    if (wire.operationTempId !== undefined && !tempIds.has(wire.operationTempId)) {
      throw new Error('连线引用的临时卡片不存在')
    }
    const hasBinding = wire.targetCharacterIds !== undefined || wire.preferSameOutfit !== undefined
    if (
      wire.role !== 'precise' &&
      (wire.mode !== undefined ||
        wire.fidelity !== undefined ||
        hasBinding ||
        wire.bindingOverrides !== undefined)
    ) {
      throw new Error('模式、保真、沿用服装和角色绑定仅适用于精确参考连线')
    }
    if (
      !validBindingOverrides(wire.bindingOverrides, wire.targetCharacterIds) ||
      (wire.targetCharacterIds &&
        new Set(wire.targetCharacterIds).size !== wire.targetCharacterIds.length) ||
      (hasBinding && wire.mode && !hasOutfitPreference(wire.mode))
    ) {
      throw new Error('精确参考连线的模式、关联角色或绑定覆盖无效')
    }
    if (wire.role !== 'vibe' && wire.information !== undefined) {
      throw new Error('information 仅适用于 Vibe 连线')
    }
    if ((wire.role === 'precise' || wire.role === 'vibe') && wire.noise !== undefined) {
      throw new Error('noise 仅适用于底图连线')
    }
    if (wire.role !== 'precise' && wire.strength !== undefined && wire.strength > 1) {
      throw new Error('底图和 Vibe 强度不能超过 1')
    }
  }
  assertCanvasReferenceKinds(edit)
  return edit
}
