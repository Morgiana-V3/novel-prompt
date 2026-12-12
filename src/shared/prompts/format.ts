import { findTextBlock } from '../generation/presets'
import { artistRanges } from './artist-protection'
import { promptStructure } from './structure'
import type { AnalyzedToken } from './types'

/** 批量整理只更改普通词的间隔，保留整串画师、引号和 Text: 原文。 */
export function formatPromptSpacing(input: string, tokens: AnalyzedToken[]) {
  const names = new Set(
    tokens
      .filter((token) => token.artistRole && token.artistRole !== 'shared')
      .map((token) => token.raw),
  )
  const { fragments } = artistRanges(input, promptStructure(input, tokens).groups, names)
  const textAt = findTextBlock(input)
  const parts: string[] = []
  let fragment = 0
  let content = ''
  let inQuote = false
  let verbatim = false
  function flush() {
    if (content.trim()) {
      parts.push(verbatim ? content.trim() : content.replace(/\s+/g, ' ').trim())
    }
    content = ''
    verbatim = false
  }
  for (let index = 0; index < input.length; index++) {
    if (index === textAt) {
      // Text: 后的换行、制表符和末尾空格也可能属于画面文字。
      parts.push(content.trimStart() + input.slice(index))
      return parts.join(', ')
    }
    const range = fragments[fragment]
    if (index === range?.start) {
      content += input.slice(index, range.end)
      index = range.end - 1
      fragment++
      verbatim = true
      continue
    }
    const ch = input[index]
    if (ch === '"') {
      inQuote = !inQuote
      verbatim = true
    }
    if (!inQuote && (ch === ',' || ch === '\n' || ch === '\r')) {
      flush()
    } else {
      content += ch
    }
  }
  flush()
  return parts.join(', ')
}
