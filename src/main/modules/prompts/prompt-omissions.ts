import { alignCharacters } from '../../../shared/prompts/character-alignment'
import type { AiOptimizeRequest, AiOptimizeResult } from '../../../shared/prompts/types'
import { analyzePrompt } from './analyzer'

type Tok = ReturnType<typeof analyzePrompt>['tokens'][number]
const norm = (text: string) => text.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
/** 同一概念的比较键：tag 用标准名（别名、权重变化不算删除），其余用规整后的原文 */
const keyOf = (analyzedToken: Tok) => {
  const tag = analyzedToken.tag ?? analyzedToken.aliasOf
  return tag
    ? `${analyzedToken.prefix ?? ''}${tag.name}`
    : norm(`${analyzedToken.prefix ?? ''}${analyzedToken.core}`)
}

const englishWords = (input: string) =>
  input.toLowerCase().match(/[a-z0-9]+(?:['’-][a-z0-9]+)*/gu) ?? []

/** 同一句中的局部替换。两侧须有足够的原文作锚点，且同一条说明要能覆盖完整的旧、新短语。 */
export function explainedSentenceEdit(before: string, after: string, explanation: string) {
  if (![before, after].every((text) => /^[a-z0-9 '’!?.-]+$/iu.test(text))) {
    return false
  }
  const left = englishWords(before)
  const right = englishWords(after)
  const min = Math.min(left.length, right.length)
  let start = 0
  while (start < min && left[start] === right[start]) {
    start++
  }
  let end = 0
  while (start + end < min && left.at(-1 - end) === right.at(-1 - end)) {
    end++
  }
  // 整句换写、纯删除及新增都不靠局部说明豁免。
  if (start + end < 3 || start + end === min) {
    return false
  }
  const note = ' ' + englishWords(explanation).join(' ') + ' '
  const mentioned = (words: string[]) => note.includes(' ' + words.join(' ') + ' ')
  const a = left.slice(start, left.length - end)
  const b = right.slice(start, right.length - end)
  if (mentioned([...a, ...b])) {
    return true
  }
  // 说明往往引用含限定词的短语，例如 a red flower → a white flower。
  const next = left[left.length - end]
  const prev = left[start - 1]
  return (
    (end > 0 && mentioned([...a, next]) && mentioned([...b, next])) ||
    (start > 0 &&
      !/^(?:a|an|the|of|and|is|with|in|on)$/u.test(prev) &&
      mentioned([prev, ...a]) &&
      mentioned([prev, ...b]))
  )
}

/** 正向与负面各自允许跨区域移动。局部改写的说明则须对齐原字段与角色。 */
export function droppedItems(req: AiOptimizeRequest, result: AiOptimizeResult): string[] {
  if (req.mode !== 'optimize') {
    return []
  }
  const chars = req.characters ?? []
  const pairs = alignCharacters(chars, result.characters)
  const tokens = (text?: string) => (text?.trim() ? analyzePrompt(text, req.version).tokens : [])
  const out = new Map<string, string>()
  for (const field of ['prompt', 'negative'] as const) {
    const scope = field === 'prompt' ? 'positive' : 'negative'
    const before = [req[field], ...chars.map((character) => character[field])].map(tokens)
    const after = [result[scope], ...result.characters.map((character) => character[field])].map(
      tokens,
    )
    const kept = new Set(after.flatMap((items) => items.map(keyOf)))
    for (const [slot, items] of before.entries()) {
      const target = slot ? pairs?.find((pair) => pair.before === slot - 1)?.after : undefined
      let updated = after[0]
      if (slot) {
        updated = target === undefined ? [] : after[target + 1]
      }
      const notes = result.changes.filter((change) => {
        if (!slot) {
          return change.scope === scope
        }
        const index = change.characterSide === 'before' ? slot - 1 : target
        return (
          change.scope === 'character' &&
          index !== undefined &&
          change.characterIndex === index &&
          (change.characterField ?? 'prompt') === field
        )
      })
      const sentences = updated.filter((token) => token.status === 'natural')
      let sentence = 0
      for (const token of items) {
        const next = token.status === 'natural' ? sentences[sentence++] : undefined
        // Text: 原文由 fidelityIssues 独立逐段检查，不因解释而放过。
        const key = keyOf(token)
        if (token.kind === 'text' || kept.has(key) || out.has(key)) {
          continue
        }
        const raw = norm(token.core)
        const tag = token.tag ?? token.aliasOf
        const mentioned = notes.some((change) => {
          const text = norm(change.text + ' ' + change.evidence)
          return (
            text.includes(raw) ||
            (tag?.display && text.includes(norm(tag.display))) ||
            (next && explainedSentenceEdit(token.core, next.core, change.text))
          )
        })
        if (!mentioned) {
          out.set(key, token.raw)
        }
      }
    }
  }
  return [...out.values()]
}
