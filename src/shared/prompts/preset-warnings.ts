import { effectiveQualityMode, qualityTagsFor, UC_LABEL, UC_PRESETS } from '../generation/presets'
import type { NaiGenParams, NaiVersion } from '../generation/types'
import { parsePrompt } from './parser'
import type { InpaintDraft } from './types'

interface PresetInput {
  version: NaiVersion
  base: string
  characters: ReadonlyArray<{ prompt: string }>
  params: Pick<NaiGenParams, 'ucPreset' | 'qualityTags' | 'qualityMode'>
}

function tagKey(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[_\s]+/gu, ' ')
}

// 这里只提示自动追加项与明确的正向要求重合，既不猜别名，也不改写原稿。
export function presetWarnings({ version, base, characters, params }: PresetInput): string[] {
  const activeUc = new Set(
    parsePrompt(UC_PRESETS[version][params.ucPreset])
      .filter((token) => token.kind === 'tag' && token.weight > 0 && !token.prefix)
      .map((token) => tagKey(token.core)),
  )
  const quality = qualityTagsFor(version, effectiveQualityMode(version, params))
  const hasNoText = quality.split(', ').includes('no text')
  if (!activeUc.size && !hasNoText) {
    return []
  }
  const hits = new Set<string>()
  let hasText = false
  for (const field of [base, ...characters.map((character) => character.prompt)]) {
    for (const token of parsePrompt(field)) {
      if (token.weight <= 0) {
        continue
      }
      if (
        token.kind === 'text' &&
        token.core.trim() &&
        (version === 'v5' || token.prefix === 'Text:')
      ) {
        hasText = true
      }
      if (token.kind === 'tag' && !token.prefix && activeUc.has(tagKey(token.core))) {
        hits.add(tagKey(token.core))
      }
    }
  }
  const warnings: string[] = []
  if (hits.size) {
    warnings.push(`${UC_LABEL[params.ucPreset]} 负面预设也包含正向词 ${[...hits].join('、')}`)
  }
  if (hasText && hasNoText) {
    warnings.push('质量词会追加 no text，可能压制画面文字')
  }
  return warnings
}

function activeTags(text: string) {
  return parsePrompt(text)
    .filter((token) => token.kind === 'tag' && token.weight > 0 && !token.prefix)
    .map((token) => tagKey(token.core))
    .filter(Boolean)
}

/** 采纳后的实稿可能只包含部分改动。每个角色的负面仅与自身比较，不阻止有意抵消。 */
export function draftConflictWarnings(
  draft: InpaintDraft,
  version: NaiVersion,
  params?: PresetInput['params'],
) {
  const warnings = params ? presetWarnings({ ...draft, version, params }) : []
  const positive = new Set(activeTags(draft.base))
  const report = (label: string, tags: Set<string>, negative: string) => {
    const hits = [...new Set(activeTags(negative).filter((name) => tags.has(name)))]
    if (hits.length) {
      const names = hits.slice(0, 6).join('、')
      warnings.push(`${label}同时包含 ${names}${hits.length > 6 ? ' 等词' : ''}，可能互相压制`)
    }
  }
  draft.characters.forEach((character, index) => {
    const own = new Set(activeTags(character.prompt))
    for (const name of own) {
      positive.add(name)
    }
    if (character.negative) {
      report(`角色 ${index + 1} 的正负面`, own, character.negative)
    }
  })
  report('正向与全局负面', positive, draft.negative)
  return warnings
}

export function generationConflictWarnings(request: PresetInput & InpaintDraft) {
  return draftConflictWarnings(request, request.version, request.params)
}
