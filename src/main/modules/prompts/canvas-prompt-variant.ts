import type { CanvasAiOperationSummary } from '../../../shared/canvas-ai'
import { parseCanvasProposalEdit } from '../../../shared/canvas-ai-proposal'
import { validateArguments, type Schema } from '../../../shared/contracts/json-schema'
import { applyInpaintChanges, changeLabel, changeValue } from '../../../shared/prompts/inpaint-plan'
import type { InpaintChange, InpaintDraft } from '../../../shared/prompts/types'
import { reviewCanvasPrompts } from './canvas-prompt-review'

export const PROMPT_VARIANT_SCHEMA: Schema = {
  type: 'object',
  description:
    '用固定种子的文生图卡另建单张对照。软件保留画师、参数和可定位的参考连线，参考仍按实际生成收费。before 填指定字段唯一原文；仅负面字段确实为空时可以填空串。角色序号从 0 开始。',
  properties: {
    nodeId: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    field: { type: 'string', enum: ['base', 'negative', 'character', 'characterNegative'] },
    characterIndex: { type: 'integer', minimum: 0, maximum: 21 },
    before: { type: 'string', maxLength: 30000 },
    after: { type: 'string', maxLength: 30000 },
  },
  required: ['nodeId', 'field', 'before', 'after'],
  additionalProperties: false,
}

export function parsePromptVariant(raw: unknown) {
  validateArguments(raw, PROMPT_VARIANT_SCHEMA, 'promptVariant')
  const input = raw as Pick<InpaintChange, 'field' | 'characterIndex' | 'before' | 'after'> & {
    nodeId: number
  }
  if (input.field.startsWith('character') !== (input.characterIndex !== undefined)) {
    throw new Error('仅修改角色字段时须传 characterIndex')
  }
  const fillingEmptyNegative =
    input.before === '' &&
    (input.field === 'negative' || input.field === 'characterNegative') &&
    !!input.after.trim()
  if ((!input.before.trim() && !fillingEmptyNegative) || input.before === input.after) {
    throw new Error('需要指定可定位且确实发生变化的原文')
  }
  return input
}

export function supportsPromptVariant(operation: CanvasAiOperationSummary) {
  return (
    operation.kind === 'generate' &&
    operation.sourceId === null &&
    Number.isSafeInteger(operation.params.seed) &&
    operation.preciseReferences.every(
      (ref) =>
        Number.isSafeInteger(ref.imageId) &&
        !!ref.imageName &&
        Number.isFinite(ref.strength) &&
        !!ref.mode,
    ) &&
    operation.vibeReferences.every(
      (ref) =>
        Number.isSafeInteger(ref.imageId) &&
        !!ref.imageName &&
        Number.isFinite(ref.strength) &&
        Number.isFinite(ref.information),
    )
  )
}

/** 模型和外部助手的缩写都扩展成现有的待采纳新建卡。仅引用仍能定位的相同素材，历史结果和任务不复制。 */
export function promptVariantEdit(
  source: CanvasAiOperationSummary,
  input: ReturnType<typeof parsePromptVariant>,
) {
  if (source.id !== input.nodeId || !supportsPromptVariant(source)) {
    throw new Error('单处替换需要固定种子的文生图卡。底图或无法定位的参考图请核对后另建卡。')
  }
  const draft: InpaintDraft = {
    base: source.base,
    negative: source.negative,
    characters: source.characters,
  }
  const { before, after, field, characterIndex } = input
  const original = changeValue(draft, input)
  if (before === '' && original !== '') {
    throw new Error('仅空白负面字段可以用空串作为原文')
  }
  const at = original.indexOf(before)
  if (at === -1 || original.lastIndexOf(before) !== at) {
    throw new Error('原文在指定字段中不存在或出现多次，请读回最新配置并提供唯一片段')
  }
  const change: InpaintChange = {
    field,
    characterIndex,
    before: original,
    after: original.slice(0, at) + after + original.slice(at + before.length),
    reason: '单处替换',
  }
  const next = applyInpaintChanges(draft, [change])
  const issue = reviewCanvasPrompts({ updateOperations: [{ id: source.id, ...next }] }, [source])
  if (issue) {
    throw new Error(issue)
  }
  // Electron 的结构化克隆会保留值为 undefined 的可选参数，外部 MCP 的 JSON 则会省略它们。
  const preciseReferences = source.preciseReferences.map(({ imageName: _name, ...entry }) => entry)
  const vibeReferences = source.vibeReferences.map(({ imageName: _name, ...entry }) => entry)
  const sourceName = source.label?.trim().replace(/[\r\n\u2028\u2029]+/gu, ' ')
  const sourceLabel = sourceName ? ' ' + Array.from(sourceName).slice(0, 10).join('') : ''
  const spec = {
    ...source.params,
    kind: 'generate',
    label: `#${source.id}${sourceLabel} · ${changeLabel(change)}对照`,
    version: source.version,
    count: 1,
    ...next,
    ...(preciseReferences.length ? { preciseReferences } : {}),
    ...(vibeReferences.length ? { vibeReferences } : {}),
  }
  const edit = parseCanvasProposalEdit({ createOperations: [JSON.parse(JSON.stringify(spec))] })
  return {
    edit,
    label:
      `从生图 #${source.id} 新建对照卡，仅${before ? '替换' : '填写'}${changeLabel(change)}${before ? '中的一处原文' : ''}。` +
      (preciseReferences.length || vibeReferences.length
        ? '已保留参考连线，执行前请核对费用。'
        : ''),
  }
}
