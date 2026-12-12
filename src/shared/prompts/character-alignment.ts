import type { InpaintDraft } from './types'

export interface CharacterPair {
  before?: number
  after?: number
}

/** Exact, unique anchors avoid treating a middle insertion as edits to all later roles.
 * Ambiguous structural changes stay atomic: an AI rewrite cannot assign identities. */
export function alignCharacters(
  before: InpaintDraft['characters'],
  after: InpaintDraft['characters'],
): CharacterPair[] | null {
  const key = (c: InpaintDraft['characters'][number]) =>
    JSON.stringify([c.prompt, c.negative || '', c.position || ''])
  const a = before.map(key)
  const b = after.map(key)
  const anchors = a.flatMap((value, index) => {
    const target = b.indexOf(value)
    return target >= 0 &&
      a.indexOf(value) === a.lastIndexOf(value) &&
      target === b.lastIndexOf(value)
      ? [{ before: index, after: target }]
      : []
  })
  if (anchors.some((pair, i) => i > 0 && pair.after <= anchors[i - 1].after)) {
    return null
  }
  const pairs: CharacterPair[] = []
  let left = 0
  let right = 0
  for (const anchor of [...anchors, { before: a.length, after: b.length }]) {
    const oldCount = anchor.before - left
    const newCount = anchor.after - right
    if (oldCount && newCount && oldCount !== newCount) {
      return null
    }
    for (let i = 0; i < Math.max(oldCount, newCount); i++) {
      pairs.push({
        before: i < oldCount ? left + i : undefined,
        after: i < newCount ? right + i : undefined,
      })
    }
    if (anchor.before < a.length) {
      pairs.push(anchor)
    }
    left = anchor.before + 1
    right = anchor.after + 1
  }
  return pairs
}

/** 使用与逐项采纳相同的对应关系。标识来自本地源稿，不要求模型记住或重写。 */
export function preserveCharacterSlots(
  before: InpaintDraft['characters'],
  after: InpaintDraft['characters'],
): { characters: InpaintDraft['characters']; warning?: string } {
  if (!before.some((character) => character.id || !character.prompt.trim())) {
    return { characters: after }
  }
  const pairs = alignCharacters(before, after)
  const ambiguous = {
    characters: before.map((character) => ({ ...character })),
    warning: '无法确认原有角色标识或空位的对应关系，已保留原角色列表。请核对位置和参考图关联。',
  }
  if (!pairs) {
    return ambiguous
  }
  const characters = after.map((character) => ({ ...character }))
  for (const pair of pairs) {
    if (pair.before === undefined) {
      continue
    }
    const original = before[pair.before]
    if (pair.after === undefined) {
      if (original.id || !original.prompt.trim()) {
        return ambiguous
      }
      continue
    }
    const next = characters[pair.after]
    if (original.id) {
      const movedToOther =
        next.position &&
        next.position !== original.position &&
        before.some((character) => character !== original && character.position === next.position)
      if (
        (original.prompt.trim() && !next.prompt.trim()) ||
        (next.id && next.id !== original.id) ||
        movedToOther
      ) {
        return ambiguous
      }
      next.id = original.id
    }
  }
  return { characters }
}
