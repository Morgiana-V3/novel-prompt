import type { NaiVersion } from '../../../shared/generation/types'
import type { AnalysisResult, AnalyzedToken, PromptToken } from '../../../shared/prompts/types'
import { tagStore } from '../tags/store'
import { parsePrompt, possibleSentenceBreak } from '../../../shared/prompts/parser'
import { inspectField } from './prompt-integrity'

const SENTENCE_PUNCT = /[.!?。！？]/

function isNatural(core: string): boolean {
  const words = core.split(/\s+/).filter(Boolean)
  return words.length >= 4 || SENTENCE_PUNCT.test(core) || /[\u3040-\u30ff\u4e00-\u9fff]/.test(core)
}

const FULLWIDTH_SEP = /[，、；]/

/** 「text. Text: …」这类写法里句号只是结束符，词本身仍是 tag */
function lookupCore(core: string) {
  const lookup = tagStore.lookup(core)
  if (lookup.tag || lookup.aliasOf || !/[.。]$/.test(core) || core.split(/\s+/).length >= 4) {
    return lookup
  }
  return tagStore.lookup(core.replace(/[.。]+$/, ''))
}

function analyzeToken(
  promptToken: PromptToken,
  version: NaiVersion,
  artistRole?: AnalyzedToken['artistRole'],
): AnalyzedToken {
  if (promptToken.kind === 'text') {
    const warning =
      !promptToken.prefix && version === 'v4.5'
        ? 'V4.5 不会自动识别引号文字，请写成 Text: 块并放在提示词末尾'
        : undefined
    return { ...promptToken, status: 'text', warning }
  }
  if (promptToken.kind === 'natural') {
    return { ...promptToken, status: 'natural' }
  }

  const { tag, aliasOf } = lookupCore(promptToken.core)
  if (artistRole === 'explicit' && (tag ?? aliasOf)?.category !== 1) {
    return {
      ...promptToken,
      status: 'unknown',
      warning: '原稿标为画师，本地画师词库未确认。保留原名和权重。',
    }
  }
  if (tag) {
    const res: AnalyzedToken = { ...promptToken, status: 'valid', tag }
    if (tag.versions && !tag.versions.includes(version)) {
      res.warning = `NAI ${tag.versions.join('/')} 专用 tag，当前版本可能无效`
    }
    return res
  }
  if (aliasOf) {
    return { ...promptToken, status: 'alias', aliasOf }
  }

  if (artistRole === 'possible') {
    return { ...promptToken, status: 'unknown', warning: '可能是画师名或自定义词，保留原写法。' }
  }
  if (promptToken.kind === 'tag' && isNatural(promptToken.core)) {
    return { ...promptToken, status: 'natural' }
  }
  const res: AnalyzedToken = {
    ...promptToken,
    status: 'unknown',
    suggestions: tagStore.suggest(promptToken.core),
  }
  if (FULLWIDTH_SEP.test(promptToken.core)) {
    res.warning = '含全角逗号 / 顿号：提示词只按半角逗号「,」分隔 tag，这里会被当成一整个词'
  }
  return res
}

export function analyzePrompt(input: string, version: NaiVersion): AnalysisResult {
  const parsed = parsePrompt(input)
  const { roles, warnings } = inspectField(input, parsed)
  const tokens = parsed.map((promptToken, index) => {
    const artistRole = roles.get(promptToken.start)
    const analyzed = analyzeToken(promptToken, version, artistRole)
    if (
      !artistRole &&
      analyzed.status === 'unknown' &&
      !analyzed.warning &&
      possibleSentenceBreak(input, parsed, index)
    ) {
      analyzed.warning =
        '可能被英文逗号拆成了单独的标签。若属于一句描述，请用 and 连接或拆成完整短句。若是专名，请保留原文。'
    }
    return artistRole ? { ...analyzed, artistRole } : analyzed
  })
  const count = (status2: AnalyzedToken['status']) =>
    tokens.filter((analyzedToken) => analyzedToken.status === status2).length
  return {
    tokens,
    ...(warnings.length ? { weightWarnings: warnings } : {}),
    stats: {
      total: tokens.length,
      valid: count('valid'),
      alias: count('alias'),
      unknown: count('unknown'),
      natural: count('natural'),
      text: count('text'),
    },
  }
}
