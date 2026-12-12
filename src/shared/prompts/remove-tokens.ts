import { scanPrompt, type Atom } from './structure'

type Range = { start: number; end: number }

/** Include weight syntax only when every token sharing that syntax is selected. */
export function promptSelectionRanges(input: string, targets: Range[]): Range[] {
  const { tokens, scopes, atoms } = scanPrompt(input)
  const selected = new Set(
    tokens.filter((t) => targets.some((r) => r.start === t.start && r.end === t.end)),
  )
  const ownedScopes = new Set(
    scopes.filter((scope) => {
      const contained = tokens.filter((t) => t.start >= scope.contentStart && t.end <= scope.end)
      return contained.length > 0 && contained.every((t) => selected.has(t))
    }),
  )
  const ranges: Range[] = [...selected].map(({ start, end }) => ({ start, end }))
  for (const atom of atoms) {
    if (atom.scopes?.length && atom.scopes.every((scope) => ownedScopes.has(scope))) {
      ranges.push({ start: atom.start, end: atom.end })
    }
  }
  const merged: Range[] = []
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1)
    if (
      previous &&
      (range.start <= previous.end || /^\s*$/.test(input.slice(previous.end, range.start)))
    ) {
      previous.end = Math.max(previous.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

/** Remove occurrences, then clean only the affected separators and newly empty weight scopes. */
export function removePromptTokens(input: string, targets: Range[]): string {
  const { tokens, scopes, atoms } = scanPrompt(input)
  const removed = new Set(
    tokens.filter((t) => targets.some((r) => r.start === t.start && r.end === t.end)),
  )
  if (!removed.size) {
    return input
  }
  // Do not clean pre-existing empty syntax unrelated to this removal.
  const empty = new Set(
    scopes.filter((scope) => {
      const contained = tokens.filter((t) => t.start >= scope.contentStart && t.end <= scope.end)
      return contained.length > 0 && contained.every((t) => removed.has(t))
    }),
  )
  const removedStarts = new Set([...removed].map((t) => t.start))
  let output = ''
  let gap = ''
  let dirty = false
  let lostBoundary = false
  let previous: Atom['kind'] | undefined
  function flush(next?: Atom['kind']) {
    if (dirty) {
      if (
        !previous ||
        previous === 'open' ||
        previous === 'section' ||
        !next ||
        next === 'close' ||
        next === 'section'
      ) {
        gap = gap.replace(/,/g, '')
        if (!previous || !next || previous === 'open' || next === 'close') {
          gap = ''
        }
      } else if (gap.includes(',')) {
        gap = gap.includes('\n') ? ',' + gap.replace(/,/g, '').replace(/[ \t]+\r?\n/g, '\n') : ', '
      } else if (
        lostBoundary &&
        previous === 'content' &&
        next === 'content' &&
        !/[\r\n]/.test(gap)
      ) {
        // Removing a whole weight group must not merge its two neighbouring tags.
        gap = ', '
      }
    }
    output += gap
    gap = ''
    dirty = false
    lostBoundary = false
  }
  for (const atom of atoms) {
    const discard =
      atom.kind === 'content'
        ? removedStarts.has(atom.start)
        : !!atom.scopes?.length && atom.scopes.every((s) => empty.has(s))
    if (discard) {
      dirty = true
      lostBoundary ||= atom.kind === 'open' || atom.kind === 'close'
      continue
    }
    const text = input.slice(atom.start, atom.end)
    if (atom.kind === 'gap' && /^[\s,]+$/.test(text)) {
      gap += text
      continue
    }
    flush(atom.kind)
    output += text
    previous = atom.kind
  }
  flush()
  return output
}
