import { joinPrompt } from '../generation/presets'
import { artistRanges } from '../prompts/artist-protection'
import { promptStructure } from '../prompts/structure'
import type { AnalysisResult } from '../prompts/types'

/** 只复制同段内连续的主词画师原文。不能把负面、角色、分段或隔开的多串折叠为一串。 */
export function recordedArtistMix(base: string, analysis: AnalysisResult) {
  const { tokens, weightWarnings } = analysis
  const names = new Set(
    tokens
      .filter((token) => token.artistRole && token.artistRole !== 'shared')
      .map((token) => token.raw),
  )
  const empty = { recorded: '', automatic: false }
  if (!names.size) {
    return { ...empty, warning: '' }
  }
  const parts = artistRanges(base, promptStructure(base, tokens).groups, names).parts
  if (
    weightWarnings?.length ||
    parts.length !== 1 ||
    parts[0].section !== 0 ||
    /[|]/.test(parts[0].text) ||
    tokens.some((token) => token.artistRole && token.kind !== 'tag')
  ) {
    return { ...empty, warning: '原图的画师组有分段、文字或权重风险，请在原图提示词中核对。' }
  }
  const automatic = tokens.every(
    (token) => token.artistRole !== 'possible' && token.artistRole !== 'shared',
  )
  return {
    recorded: parts[0].text,
    automatic,
    warning: automatic ? '' : '原图记录含待确认的名字或共用权重的其他词，选择前请核对整串。',
  }
}

/** 数据集和人数留在最前面。其他内容和画师组内部均不重新格式化。 */
export function withArtistMix(base: string, style: string) {
  if (!style) {
    return base
  }
  const { groups } = promptStructure(base)
  let end = 0
  for (const group of groups) {
    if (
      !group.tokens.length ||
      group.tokens.some(
        (token) =>
          token.section !== 0 ||
          token.kind !== 'tag' ||
          !/^(?:fur dataset|background dataset|\d+\+?(?:boys?|girls?|others?)|solo|no humans)$/i.test(
            token.core.replaceAll('_', ' '),
          ),
      )
    ) {
      break
    }
    end = group.end
  }
  if (!end) {
    return joinPrompt(style, base)
  }
  return joinPrompt(joinPrompt(base.slice(0, end), style), base.slice(end))
}
