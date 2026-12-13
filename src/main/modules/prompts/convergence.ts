import type { NaiVersion } from '../../../shared/generation/types'
import { createHash } from 'node:crypto'
import { findTextBlock } from '../../../shared/generation/presets'
import type {
  AiChange,
  AiCharacter,
  AiOptimizeRequest,
  AiOptimizeResult,
  AiVerdict,
} from '../../../shared/prompts/types'
import { analyzePrompt } from './analyzer'

/**
 * 优化收敛：避免「全部采纳后再优化又大改」的无底洞。
 * AI 给出 verdict，程序再按可校验的事实收紧：
 * - AI 判定 converged 却改了提示词 → 保持原样；
 * - 只调换顺序 / 改格式（概念集合不变）且处于收敛阶段 → 保持原样；
 * - 上一轮输出已被全部采纳、没有新要求 → 只接受 rule / data 依据的硬修改，其余转为可选建议。
 */

interface PromptTexts {
  positive: string
  negative: string
  characters: AiCharacter[]
}

const normText = (text: string | undefined) => {
  const value = text ?? ''
  const at = findTextBlock(value)
  const normal = (part: string) =>
    part
      .replace(/\s*,\s*/g, ', ')
      .replace(/\s+/g, ' ')
      .trim()
  // 画面文字中的大小写、空行、空格与标点不是提示词格式。
  return at < 0 ? normal(value) : JSON.stringify([normal(value.slice(0, at)), value.slice(at)])
}

function sameTexts(left: PromptTexts, right: PromptTexts): boolean {
  const characters = (texts: PromptTexts) =>
    texts.characters.map((character) => [
      normText(character.prompt),
      normText(character.negative),
      (character.position ?? '').trim(),
    ])
  return (
    normText(left.positive) === normText(right.positive) &&
    normText(left.negative) === normText(right.negative) &&
    JSON.stringify(characters(left)) === JSON.stringify(characters(right))
  )
}

/** 概念集合（忽略顺序、空格、下划线、别名）；用来识别只调换顺序或格式的改写 */
function conceptKey(texts: PromptTexts, version: NaiVersion): string {
  const keys = (text: string | undefined) =>
    analyzePrompt(text ?? '', version)
      .tokens.map((token) => {
        if (token.kind === 'text') {
          return `text:${token.raw}`
        }
        const tag = token.tag ?? token.aliasOf
        const core = tag ? tag.name : token.core.toLowerCase().replace(/_/g, ' ').trim()
        return `${token.prefix ?? ''}${core}@${token.weight}`
      })
      .sort()
  return JSON.stringify([
    keys(texts.positive),
    keys(texts.negative),
    texts.characters.map((character) => [
      keys(character.prompt),
      keys(character.negative),
      (character.position ?? '').trim(),
    ]),
  ])
}

const inputTexts = (req: AiOptimizeRequest): PromptTexts => ({
  positive: req.prompt ?? '',
  negative: req.negative ?? '',
  characters: req.characters ?? [],
})

/** Exact text matters here: the receipt must not authorize edits to lettering. */
export function reviewKey(req: AiOptimizeRequest, texts: PromptTexts, context: string): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'prompt-review-v3',
        req.fragmentLocks ?? [],
        req.allowArtistChanges === true,
        context,
        req.version,
        req.promptPresets ?? null,
        req.instruction.trim(),
        texts.positive,
        texts.negative,
        texts.characters.map((character) => [
          character.prompt,
          character.negative ?? '',
          character.position ?? '',
        ]),
      ]),
    )
    .digest('hex')
}

export function canReuseReview(req: AiOptimizeRequest, context: string): boolean {
  if (!req.previous?.reviewKey || !adoptedPreviousRound(req)) {
    return false
  }
  return (
    req.previous.reviewKey ===
    reviewKey(
      { ...req, instruction: req.instruction.trim() || req.previous.instruction },
      inputTexts(req),
      context,
    )
  )
}

/** 当前提示词就是上一轮的输出，且用户没有提出新的要求 */
export function adoptedPreviousRound(req: AiOptimizeRequest): boolean {
  const previous = req.previous
  if (
    !previous ||
    req.allowArtistChanges === true ||
    req.mode !== 'optimize' ||
    typeof previous.positive !== 'string' ||
    !Array.isArray(previous.characters)
  ) {
    return false
  }
  const instruction = String(req.instruction ?? '').trim()
  const sameInstruction = !instruction || instruction === String(previous.instruction ?? '').trim()
  return sameInstruction && sameTexts(inputTexts(req), previous)
}

export function parseVerdict(raw: unknown): AiVerdict | undefined {
  if (raw === 'converged' || raw === 'changes') {
    return raw
  }
  return undefined
}

/** 把会改动提示词的说明降级为可选建议（提示词保持原样，但建议仍可查看） */
function asOptional(changes: AiChange[], prefix: string): AiChange[] {
  return changes.map((change) => {
    if (change.scope === 'optional') {
      return change
    }
    const { characterIndex: _index, characterSide: _side, characterField: _field, ...rest } = change
    return { ...rest, scope: 'optional', text: `${prefix}${change.text}` }
  })
}

function keepInput(
  req: AiOptimizeRequest,
  result: AiOptimizeResult,
  note: string,
  reason: string,
  prefix: string,
): AiOptimizeResult {
  const input = inputTexts(req)
  return {
    ...result,
    positive: input.positive,
    negative: input.negative,
    characters: input.characters.map((character) => ({ ...character })),
    changes: asOptional(result.changes, prefix),
    verdict: 'converged',
    verdictReason: reason,
    stabilized: [...(result.stabilized ?? []), note],
  }
}

export function stabilizeResult(
  req: AiOptimizeRequest,
  result: AiOptimizeResult,
): AiOptimizeResult {
  if (req.mode !== 'optimize') {
    return { ...result, verdict: result.verdict ?? 'changes' }
  }
  const input = inputTexts(req)
  // 删除没有实际差异的说明，避免“保留原文”等被当成可采纳的修改或收敛依据。
  const charactersChanged = !sameTexts(input, { ...input, characters: result.characters })
  result = {
    ...result,
    changes: result.changes.filter((change) => {
      if (change.scope === 'positive' || change.scope === 'negative') {
        return normText(input[change.scope]) !== normText(result[change.scope])
      }
      if (change.scope !== 'character') {
        return true
      }
      const { characterIndex: index, characterField: field } = change
      if (index === undefined || !field || input.characters.length !== result.characters.length) {
        return charactersChanged
      }
      return (
        normText(input.characters[index]?.[field]) !== normText(result.characters[index]?.[field])
      )
    }),
  }
  const differs = !sameTexts(input, result)
  const verdictReason = result.verdictReason?.trim() ?? ''
  if (!differs) {
    return {
      ...result,
      ...input,
      verdict: 'converged',
      verdictReason: verdictReason || '当前提示词没有需要修正的问题，保持原样。',
    }
  }
  if (result.verdict === 'converged') {
    return keepInput(
      req,
      result,
      'AI 判定已达标，但输出里带有细微改写；为保持稳定已恢复为原提示词。',
      verdictReason || '当前提示词已达标，无需继续优化。',
      '（未应用）',
    )
  }
  const converging = adoptedPreviousRound(req)
  if (converging && conceptKey(input, req.version) === conceptKey(result, req.version)) {
    return keepInput(
      req,
      result,
      '本轮只调换了词条顺序或格式，内容与上一轮一致，未应用。',
      '上一轮的修改已全部采纳，本轮没有发现新的实质问题。',
      '（仅顺序/格式，未应用）',
    )
  }
  if (converging) {
    const hard = result.changes.some(
      (change) =>
        change.scope !== 'optional' && (change.basis === 'rule' || change.basis === 'data'),
    )
    if (!hard) {
      return keepInput(
        req,
        result,
        '上一轮修改已全部采纳且没有新的要求；本轮只有经验或偏好类的再调整，已转为可选建议，提示词保持不变。',
        '上一轮的修改已全部采纳，没有发现可被规则或数据证实的新问题。',
        '（可选）',
      )
    }
  }
  return {
    ...result,
    verdict: 'changes',
    verdictReason: verdictReason || '发现需要修正的问题，已给出修改。',
  }
}
