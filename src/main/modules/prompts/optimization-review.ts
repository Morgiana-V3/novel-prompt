import type {
  AiOptimizeRequest,
  AiOptimizeResult,
  InpaintDraft,
} from '../../../shared/prompts/types'
import { preserveCharacterSlots } from '../../../shared/prompts/character-alignment'
import { paidChatError } from '../../providers/chat/client'
import { reviewCreationSource, reviewPromptSource } from './prompt-integrity'

export function optimizationGuard(request: AiOptimizeRequest) {
  const original: InpaintDraft = {
    base: request.prompt,
    negative: request.negative,
    characters: request.characters,
  }
  const optimize = request.mode === 'optimize'
  const source = reviewCreationSource(
    original,
    optimize || request.allowArtistChanges ? undefined : request.instruction,
  )
  const locked = (optimize || source.names.length > 0) && request.allowArtistChanges !== true
  const protectedArtists = locked ? source.names : []
  const keep = optimize
    ? '本轮已开启画师保护。不要新增、删除或替换画师，不能借整理、纠错、去重、拆角色或修正权重改变画师串。涉及画师的建议仅写入 optional。'
    : '本轮按描述编排，画师串来自用户明确提供的原文。请写入指定字段并逐字保留，不纠错、不改别名。'
  const instructions = [
    locked ? keep : '仅按用户明确指定的范围调整画师，保留其他原有写法。',
    locked && source.locks.length
      ? '以下原文必须逐字保留，包含疑似名字和与画师共用权重的内容。不得拆组或插词。' +
        JSON.stringify(source.locks)
      : '',
    ...source.warnings.map((warning) => '原稿需核对：' + warning),
  ]
    .filter(Boolean)
    .join('\n')

  function check(result: AiOptimizeResult) {
    const slots = optimize
      ? preserveCharacterSlots(original.characters, result.characters)
      : undefined
    if (slots) {
      result.characters = slots.characters
    }
    const proposed: InpaintDraft = {
      base: result.positive,
      negative: result.negative,
      characters: result.characters,
    }
    const conflicts = source.compare(proposed, !locked)
    const warnings = [...new Set(conflicts.map(({ label, reason }) => label + '：' + reason))]
    if (!optimize && warnings.length) {
      throw paidChatError(
        '新稿更改了指定画师串或引入异常权重。原文已保留，未提供可采纳稿。' + warnings.join('；'),
      )
    }
    if (protectedArtists.length) {
      result.protectedArtists = protectedArtists
    }
    if (!conflicts.length && !slots?.warning) {
      return []
    }
    // 字段内未必能可靠定位被改坏或完全消失的画师串。拒绝猜测插入位置和角色对应关系。
    const rejected = new Set(conflicts.map((entry) => entry.bucket))
    if (slots?.warning) {
      rejected.add('characters')
      warnings.push(slots.warning)
    }
    if (rejected.has('base')) {
      result.positive = original.base
    }
    if (rejected.has('negative')) {
      result.negative = original.negative
    }
    if (rejected.has('characters')) {
      result.characters = original.characters.map((character) => ({ ...character }))
    }
    const labels = { base: '主提示词', negative: '负面提示词', characters: '角色列表' }
    const restored = [...rejected].map((bucket) => labels[bucket]).join('、')
    const scopes = { base: 'positive', negative: 'negative', characters: 'character' } as const
    const removed = new Set<string>([...rejected].map((bucket) => scopes[bucket]))
    result.changes = result.changes.filter((change) => !removed.has(change.scope))
    result.notes =
      '已保留' + restored + '的原稿，相关修改不进入采纳列表。其他字段请按对比结果核对。'
    result.verdictReason = '部分建议未通过原稿、角色关联或权重检查。'
    result.stabilized = [...(result.stabilized ?? []), ...warnings]
    return warnings
  }

  function remainingWarnings(result: AiOptimizeResult) {
    if (!source.warnings.length) {
      return []
    }
    return reviewPromptSource({
      base: result.positive,
      negative: result.negative,
      characters: result.characters,
    }).warnings.map((warning) => '原稿仍需核对：' + warning)
  }

  return { instructions, protectedArtists, warnings: source.warnings, remainingWarnings, check }
}
