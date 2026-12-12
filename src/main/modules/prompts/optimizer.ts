import { modelSessionState } from './agent-model'
import {
  MAX_CHARACTERS,
  isGridPosition,
  parsePosition,
  textBlockOf,
} from '../../../shared/generation/presets'
import type { NaiVersion } from '../../../shared/generation/types'
import type {
  AiChange,
  AiCharacter,
  AiOptimizeRequest,
  AiOptimizeResult,
  Basis,
  ChangeScope,
  EvidenceInfo,
} from '../../../shared/prompts/types'
import { extractJson, paidChatError, type ChatInputMessage } from '../../providers/chat/client'
import { reverseReference, reverseSystemPrompt } from './reverse-reference'
import { composeTaskSkills } from '../skills/service'
import { getSettings } from '../settings/service'
import { analyzePrompt } from './analyzer'
import { optimizationGuard } from './optimization-review'
import { interactionIssues } from '../../../shared/prompts/interactions'
import { ARTIST_GUIDANCE, PEOPLE_GUIDANCE, reviewReverseDraft } from './prompt-integrity'
import { chat } from './chat'
import { gatherEvidence, type EvSection } from './evidence'
import { TAG_TOOL_DEFS as TOOLS, runTool, type ToolLog } from './tag-tools'
import { presetContext } from './preset-context'
import {
  adoptedPreviousRound,
  canReuseReview,
  parseVerdict,
  reviewKey,
  stabilizeResult,
} from './convergence'

const MAX_TOOL_ROUNDS = 10

function systemPrompt(version: NaiVersion, skillText: string): string {
  const modelName = version === 'v5' ? 'NAI Diffusion V5' : 'NAI Diffusion V4.5'
  const pos =
    version === 'v5'
      ? '最多 22 条；position 只填归一化坐标「x,y」（0~1，原点左上，如 0.3,0.5）或 5×5 网格 A1~E5，不要写自然语言（程序解析不了，生图时会被忽略）'
      : '最多 6 条；position 只填 5×5 网格坐标 A1~E5（列 A~E 左→右，行 1~5 上→下，C3 为中心）'
  return `${skillText}

---
# 程序约定（优先于所有 Skill）
- 目标模型：**${modelName}**（只使用该版本适用的语法与 tag，Skill 中标注另一版本专用的内容不要使用）
- 工具：search_tags / validate_tags 查询本地 tag 库，related_tags / tag_wiki 联网查询 Danbooru 共现统计与释义。新写的普通 tag 须有查询依据。原稿保留项、NAI 专用词、画面文字和自然语言不受新增词校验限制。
- ${ARTIST_GUIDANCE}
- ${PEOPLE_GUIDANCE}
- 修改前区分原稿、用户目标和自动追加词。先确定要改的字段，再做最小改动。已有稿不套用从零编排的排序。避免同时改变多个无关因素。没有实图时不要断言噪点成因，也不能把词库分类当成实际成图效果。
- 查询以已有证据为起点：本地解析已确认的词不重搜；新增的已知拼写批量校验，缺失或语义不确定时才批量搜索。英文关系句不作为 tag 查询。用户明确的年龄等限定必须保留在实际提示词，不能用额外限定年龄或体型的近义词替代；无准确 tag 时保留英文描述。
- 本软件按以下写法解析提示词：
  - tag 之间用英文逗号分隔；英文自然语言短句的句内不用逗号，以句号结尾（句内逗号会把句子拆碎）。
  - 权重写法：\`{tag}\` / \`[tag]\` / \`1.2::tag ::\`。负数、0 和小于 1 的权重有不同含义，不能改写成正向强调或移入负面。
  - 画面文字写成 \`Text: 文字\`，放在所在提示词（主提示词或某条角色提示词）的**最末尾**，之后不能再接任何内容。
  - 互动前缀 \`source#动作\` / \`target#动作\` / \`mutual#动作\` 只能写在角色提示词里。
- 角色提示词（characters）：${pos}。它是带位置的区域提示词，内容会集中在 position 附近。
- 完成后只输出一个 JSON 对象（不要多余文字）：
{"verdict":"changes 或 converged","verdictReason":"一句话说明为什么需要修改或为什么已达标","positive":"主提示词","negative":"完整的负面提示词，可空","characters":[{"prompt":"角色提示词","position":"位置","negative":"该角色的负面提示词，可空"}],"assessment":"整体评估，一两句话","changes":[{"scope":"positive","text":"twin tails → twintails","basis":"rule","evidence":"validate_tags：别名"}]}
- **稳定性原则（收敛）**：优化的目标是一次修到位，而不是每轮都找新问题。只在有明确问题时修改：硬规则错误（rule）、工具数据证实的问题（data）、违反启用 Skill 的明确要求（doc），或用户本次提出的要求。以下都**不算问题**，不要改：同义替换、措辞润色、调换词条顺序、调整空格/逗号/大小写、把已正确的写法换成另一种等价写法、增删不影响画面的修饰词。没有上述明确问题时，verdict 填 converged，positive / negative / characters 原样返回，changes 为空（审美建议仍可放 scope=optional）。有修改时 verdict 填 changes，每条修改都要能说出具体问题。
- scope 取 positive / character / negative / optional。basis 取值：rule = 可被程序校验的硬规则（语法、版本、位置写法）；data = 统计数据或工具结果；doc = 依据启用的 Skill 或官方文档（evidence 写出 Skill 名称）；taste = 你自己的审美判断。**basis 为 taste 的内容只能放在 scope=optional，不能直接改进提示词**；按 Skill 要求做的修改属于 doc，不是 taste。
- assessment 只谈原稿能证实的事实和具体目标，区分“没有限定光线强弱”和“画面过曝”这样的推测。changes 逐项对照实际结果，只写真的改动。不要把保留项、复述原句或无关审美建议列为修改。用户只要求一处时，仅改对应短语，避免扩写整段。必要时提示保留特定区域可考虑局部重绘，不承诺仅靠提示词锁定原图。
- 删除或改写了用户原有的内容时，changes 的 text 里要写出原文；Text: 块里的文字必须逐字符保留。
- scope=character 的每条说明必须用 characterIndex（从 0 开始）、characterField（prompt / negative / position）定位到一个角色字段。characterSide=after 表示输出角色列表；删除角色用 characterSide=before 和输入列表的序号。涉及多个角色或字段时分别写明，不把多项解释混在一起。无法归属具体字段的整体建议用 optional。
- 不需要角色提示词时 characters 为 []。优化时保留原角色顺序、负面和已有的空位，不为调整其他字段而删掉角色。`
}

function buildSections(req: AiOptimizeRequest): EvSection[] {
  const chars = req.characters ?? []
  const mk = (label: string, text: string, negative: boolean): EvSection => ({
    label,
    negative,
    tokens: text.trim() ? analyzePrompt(text, req.version).tokens : [],
  })
  return [
    mk('主提示词', req.prompt ?? '', false),
    ...chars.flatMap((character, i) => [
      mk(`角色 ${i + 1}`, character.prompt ?? '', false),
      mk(`角色 ${i + 1} 负面`, character.negative ?? '', true),
    ]),
    mk('负面', req.negative ?? '', true),
  ]
}

/** 本地预检（规则类）：无效 / 别名 tag、正负面重复、角色数 */
function precheck(req: AiOptimizeRequest, sections: EvSection[]): string[] {
  const lines: string[] = []
  for (const section of sections) {
    for (const analyzedToken of section.tokens) {
      if (analyzedToken.artistRole) {
        continue
      }
      if (analyzedToken.status === 'unknown') {
        lines.push(
          `- [${section.label}]「${analyzedToken.raw}」本地未收录，仅供核对。不可据此删除或替换`,
        )
      } else if (analyzedToken.status === 'alias') {
        lines.push(
          `- [${section.label}]「${analyzedToken.raw}」是别名，标准写法 ${analyzedToken.aliasOf!.display}`,
        )
      } else if (analyzedToken.warning) {
        lines.push(`- [${section.label}]「${analyzedToken.raw}」：${analyzedToken.warning}`)
      }
    }
  }
  type Tok = EvSection['tokens'][number]
  const name = (analyzedToken: Tok) =>
    analyzedToken.weight > 0 ? (analyzedToken.tag ?? analyzedToken.aliasOf)?.name : undefined
  const posNames = new Set(
    sections
      .filter((section2) => !section2.negative)
      .flatMap((section2) => section2.tokens.map(name))
      .filter(Boolean),
  )
  const negTokens = sections.find((section2) => section2.label === '负面')!.tokens
  const both = [...new Set(negTokens.map(name).filter((text) => text && posNames.has(text)))]
  if (both.length) {
    lines.push(
      `- 正向（含角色）与负面同时出现：${both.join(', ')}（可能相互压制，需核对目标与作用范围）`,
    )
  }
  const chars = (req.characters ?? []).filter((character) => character.prompt?.trim())
  const limit = MAX_CHARACTERS[req.version]
  if (chars.length > limit) {
    lines.push(`- 角色数 ${chars.length} 超过当前模型上限 ${limit}`)
  }
  lines.push(
    ...interactionIssues(req.prompt, req.characters).map(
      (issue) => `- [${issue.where}] ${issue.text}`,
    ),
  )
  lines.push(...positionProblems(req.characters, req.version).map((text) => `- ${text}`))
  return lines
}

/** 位置写法检查：程序只能解析网格和坐标，V4.5 只用网格 */
function positionProblems(chars: AiCharacter[], version: NaiVersion): string[] {
  const out: string[] = []
  chars.forEach((character, i) => {
    const path = character.position?.trim()
    if (!character.prompt.trim() || !path) {
      return
    }
    if (version === 'v4.5' && !isGridPosition(path)) {
      out.push(`角色 ${i + 1} 的 position「${path}」不是 V4.5 网格坐标，请改成 A1~E5 之一`)
    } else if (!parsePosition(path)) {
      out.push(
        `角色 ${i + 1} 的 position「${path}」无法解析（生图时会被忽略），请改成「x,y」坐标（如 0.3,0.5）或 A1~E5 网格`,
      )
    }
  })
  return out
}

function userPrompt(
  req: AiOptimizeRequest,
  rules: string[],
  dataIssues: string[],
  evidenceBlock: string,
  protection: string,
): string {
  let task = req.mode === 'semantic' ? '将用户描述转换为提示词。' : '根据用户要求调整已有提示词。'
  if (req.referenceImage) {
    task = '根据实际参考图反推完整提示词。'
  }
  return [
    task,
    req.referenceImage
      ? '仅依据参考图、候选证据与固定输出协议，不加载创作 Skill，不额外美化或补写画面内容。'
      : '创作方法和内容组织依据本次启用的 Skill。按 Skill 的适用范围与优先级使用；没有规则覆盖时尊重用户原意，不自行强制特定画风、角色拆分或编排方式。',
    '使用提供的工具核实候选 tag，区分工具证据与推断。列出实际改动及其依据，不把可选建议当成已获用户同意的内容。',
    presetContext(req.version, req.promptPresets, req.prompt, req.negative),
    JSON.stringify({
      description: req.instruction,
      base: req.prompt,
      negative: req.negative,
      characters: req.characters.map(({ prompt, negative, position }) => ({
        prompt,
        negative,
        position,
      })),
    }),
    protection,
    rules.length ? '本地解析检查：\n' + rules.join('\n') : '',
    dataIssues.length ? '数据检查：\n' + dataIssues.join('\n') : '',
    evidenceBlock,
    previousRoundBlock(req),
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** 上一轮的修改与当前状态：已全部采纳时要求只修正新出现的硬问题 */
function previousRoundBlock(req: AiOptimizeRequest): string {
  const previous = req.previous
  if (!previous || req.mode !== 'optimize' || req.allowArtistChanges) {
    return ''
  }
  const changes = (Array.isArray(previous.changes) ? previous.changes : [])
    .filter((change) => change.scope !== 'optional')
    .map((change) => `- [${change.basis}] ${change.text}`)
    .join('\n')
  const header = adoptedPreviousRound(req)
    ? '上一轮优化：当前提示词就是你上一轮的输出，用户已全部采纳，且没有提出新的要求。上一轮已经按 Skill 和规则检查过一遍；除非发现上一轮遗漏的 rule / data 级硬错误，否则必须判定 converged 并原样返回，不要再调整措辞、顺序或换用等价写法。'
    : '上一轮优化：用户只采纳了部分修改或之后另行编辑过。未采纳的修改代表用户的选择，不要重复提出同样的修改；只处理仍然存在的明确问题和本次的新要求。'
  return [header, changes ? `上一轮做过的修改：\n${changes}` : '上一轮没有修改。'].join('\n')
}

function collectInvalid(result: AiOptimizeResult, version: NaiVersion): string[] {
  const texts = [
    result.positive,
    result.negative,
    ...result.characters.flatMap((character) => [character.prompt, character.negative ?? '']),
  ]
  const preserved = new Set(result.protectedArtists)
  const bad = new Set<string>()
  for (const text of texts) {
    for (const analyzedToken of analyzePrompt(text ?? '', version).tokens) {
      if (
        !preserved.has(analyzedToken.raw) &&
        !(preserved.size && analyzedToken.artistRole === 'shared') &&
        (analyzedToken.status === 'unknown' || analyzedToken.status === 'alias')
      ) {
        bad.add(analyzedToken.raw)
      }
    }
  }
  return [...bad]
}

/** 模型上限、位置格式、互动前缀与修改依据的程序校验。 */
function structureIssues(req: AiOptimizeRequest, result: AiOptimizeResult): string[] {
  const version = req.version
  const limit = MAX_CHARACTERS[version]
  const chars = result.characters.filter((character) => character.prompt.trim())
  const out: string[] = []
  if (chars.length > limit) {
    out.push(`角色数 ${chars.length} 超过当前模型上限 ${limit}`)
  }
  if (req.referenceImage) {
    // Only enforce evidence present in the model's own description, never invent people.
    const people = [
      ...result.positive.matchAll(/(?:^|[,\n])\s*(\d+)\+?(?:girls?|boys?|others?)\s*(?=,|$)/gi),
    ].reduce((total, match) => total + Number(match[1]), 0)
    if (people > 0 && chars.length < Math.min(people, limit)) {
      out.push(
        `图片反推已描述 ${people} 个人物，却只提供 ${chars.length} 条角色提示词；请按参考图补全每位人物的可见外观、服装、动作及位置，多格图按出场单元分配。不要通过删除人数标签掩盖遗漏。`,
      )
    }
    chars.forEach((character, index) => {
      if (!character.position?.trim()) {
        out.push(`图片反推角色 ${index + 1} 缺少位置；请依据参考图给出目标模型支持的位置引导`)
      }
    })
  }
  out.push(...positionProblems(result.characters, version))
  out.push(
    ...interactionIssues(result.positive, result.characters).map(
      (issue) => `${issue.where}：${issue.text}`,
    ),
  )
  const taste = result.changes.filter(
    (change) => change.basis === 'taste' && change.scope !== 'optional',
  )
  if (taste.length) {
    out.push(
      `以下修改的依据是审美偏好，不应直接改动用户的提示词：${taste.map((change) => `「${change.text}」`).join('、')}。请把对应改动从提示词中撤回，改为 scope=optional 的建议`,
    )
  }
  return out
}

/** Text: 块按空行拆成独立的文字段 */
const textSegments = (text: string) =>
  text
    .split(/\r?\n\s*\r?\n/)
    .map((text2) => text2.trim())
    .filter(Boolean)

/** 主提示词与所有角色提示词里的文字段 */
const allTextSegments = (prompts: (string | undefined)[]) =>
  prompts.flatMap((path) => {
    const text = textBlockOf(path ?? '')
    return text === null ? [] : textSegments(text)
  })

/**
 * 必须逐字保留的内容：原提示词（主提示词与角色提示词）里的 Text: 块。
 * 文字段可以在主提示词和角色提示词之间移动、按空行拆分，但每一段的内容必须原样存在。
 * 与 dropped 不同，即使 changes 里写了理由也不放行（画面文字的空格、标点都是用户要的结果）。
 */
function fidelityIssues(req: AiOptimizeRequest, result: AiOptimizeResult): string[] {
  if (req.mode !== 'optimize') {
    return []
  }
  const before = allTextSegments([
    req.prompt,
    ...(req.characters ?? []).map((character) => character.prompt),
  ])
  if (!before.length) {
    return []
  }
  const after = new Set(
    allTextSegments([result.positive, ...result.characters.map((character) => character.prompt)]),
  )
  return before
    .filter((text) => !after.has(text))
    .map((text) => `画面文字「${text}」不见了或被改写`)
}

/* ---------- 保真核对：原有内容被删掉却没有说明 ---------- */

type Tok = ReturnType<typeof analyzePrompt>['tokens'][number]
const norm = (text: string) => text.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
/** 同一概念的比较键：tag 用标准名（别名、权重变化不算删除），其余用规整后的原文 */
const keyOf = (analyzedToken: Tok) => {
  const tag = analyzedToken.tag ?? analyzedToken.aliasOf
  return tag
    ? `${analyzedToken.prefix ?? ''}${tag.name}`
    : norm(`${analyzedToken.prefix ?? ''}${analyzedToken.core}`)
}
const tokensOf = (texts: (string | undefined)[], version: NaiVersion) =>
  texts.flatMap((text) => (text?.trim() ? analyzePrompt(text, version).tokens : []))

/**
 * 找出原提示词里有、结果里没有、changes 也没提到的内容。
 * 正向（主提示词 + 角色）合在一起比较：内容在主提示词和角色之间移动不算删除；负面同理。
 */
function droppedItems(req: AiOptimizeRequest, result: AiOptimizeResult): string[] {
  if (req.mode !== 'optimize') {
    return []
  }
  const modelVersion = req.version
  const chars = req.characters ?? []
  const groups: [Tok[], Tok[]][] = [
    [
      tokensOf([req.prompt, ...chars.map((character) => character.prompt)], modelVersion),
      tokensOf(
        [result.positive, ...result.characters.map((character) => character.prompt)],
        modelVersion,
      ),
    ],
    [
      tokensOf([req.negative, ...chars.map((character) => character.negative)], modelVersion),
      tokensOf(
        [result.negative, ...result.characters.map((character) => character.negative)],
        modelVersion,
      ),
    ],
  ]
  const said = norm(result.changes.map((change) => `${change.text} ${change.evidence}`).join('\n'))
  const mentioned = (analyzedToken: Tok) => {
    const core = norm(analyzedToken.core)
    const head = core.split(' ').slice(0, 3).join(' ')
    const tag = analyzedToken.tag ?? analyzedToken.aliasOf
    return (
      said.includes(core) ||
      (core.split(' ').length > 3 && said.includes(head)) ||
      (!!tag && said.includes(norm(tag.display)))
    )
  }
  const out = new Map<string, string>()
  for (const [before, after] of groups) {
    const kept = new Set(after.map(keyOf))
    for (const analyzedToken of before) {
      // 画面文字由 fidelityIssues 逐段核对（允许移动、拆分）
      if (analyzedToken.kind === 'text') {
        continue
      }
      const text = keyOf(analyzedToken)
      if (!kept.has(text) && !out.has(text) && !mentioned(analyzedToken)) {
        out.set(text, analyzedToken.raw)
      }
    }
  }
  return [...out.values()]
}

const BASES: Basis[] = ['rule', 'data', 'doc', 'taste']
const SCOPES: ChangeScope[] = ['positive', 'character', 'negative', 'optional']

function normalizeChanges(raw: unknown): AiChange[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw
    .map((character) => {
      const record = (
        character && typeof character === 'object' ? character : { text: character }
      ) as Record<string, unknown>
      return {
        scope: SCOPES.includes(record.scope as ChangeScope)
          ? (record.scope as ChangeScope)
          : 'positive',
        text: String(record.text ?? '').trim(),
        basis: BASES.includes(record.basis as Basis) ? (record.basis as Basis) : 'doc',
        evidence: String(record.evidence ?? '').trim(),
        ...(Number.isSafeInteger(record.characterIndex) && Number(record.characterIndex) >= 0
          ? {
              characterIndex: Number(record.characterIndex),
              characterSide:
                record.characterSide === 'before' ? ('before' as const) : ('after' as const),
              characterField: (['prompt', 'negative', 'position'].includes(
                String(record.characterField),
              )
                ? record.characterField
                : 'prompt') as NonNullable<AiChange['characterField']>,
            }
          : {}),
      }
    })
    .filter((change) => change.text)
}

function normalizeResult(
  raw: Record<string, unknown>,
  evidence: EvidenceInfo,
  preserveSlots: boolean,
): AiOptimizeResult {
  const chars = Array.isArray(raw.characters) ? (raw.characters as Partial<AiCharacter>[]) : []
  const normalizedCharacters = chars.map((character) => ({
    prompt: String(character?.prompt ?? ''),
    position: character?.position ? String(character.position).trim() : undefined,
    negative: character?.negative ? String(character.negative) : undefined,
  }))
  const keep = (character: AiCharacter) => preserveSlots || !!character.prompt.trim()
  const indices = new Map<number, number>()
  normalizedCharacters.forEach((character, index) => {
    if (keep(character)) {
      indices.set(index, indices.size)
    }
  })
  const changes = normalizeChanges(raw.changes).map((change) =>
    change.scope === 'character' &&
    change.characterIndex !== undefined &&
    change.characterSide !== 'before'
      ? { ...change, characterIndex: indices.get(change.characterIndex) ?? -1 }
      : change,
  )
  return {
    positive: String(raw.positive ?? ''),
    negative: String(raw.negative ?? ''),
    characters: normalizedCharacters.filter(keep),
    notes: String(raw.assessment ?? raw.notes ?? '').trim(),
    verdict: parseVerdict(raw.verdict),
    verdictReason: String(raw.verdictReason ?? '').trim(),
    changes,
    invalid: [],
    dropped: [],
    fidelity: [],
    evidence,
  }
}

export async function optimizePrompt(
  req: AiOptimizeRequest,
  onStep: (text: string) => void,
  signal?: AbortSignal,
): Promise<AiOptimizeResult> {
  const reference = req.referenceImage ? await reverseReference(req.referenceImage) : undefined
  if (reference && req.mode !== 'semantic') {
    throw new Error('图片反推必须使用语义生成模式')
  }
  const sections = buildSections(req)
  const guard = reference ? undefined : optimizationGuard(req)
  if (guard?.protectedArtists.length) {
    onStep('已识别并保护画师串和共用权重，本轮仅调整其他内容')
  }
  const rules = precheck(req, sections)
  const ev = await gatherEvidence(
    sections,
    onStep,
    signal,
    req.allowArtistChanges === true && !reference,
  )
  const dataIssues = ev.issues.map((issue) => `- [${issue.where}] ${issue.text}`)

  // 图片反推与创作规则隔离：不加载 Skill 正文，也不向模型开放 Skill 资料读取。
  const skills = reference
    ? undefined
    : composeTaskSkills('optimize', req.version, [
        req.instruction,
        req.prompt,
        ...req.characters.map((c) => c.prompt),
      ])
  const system = reference
    ? reverseSystemPrompt(req.version)
    : systemPrompt(req.version, skills!.text)
  const settings = getSettings()
  const reviewContext = JSON.stringify([
    system,
    ev.block,
    ev.info,
    modelSessionState().mode === 'active'
      ? ['session', modelSessionState().agent]
      : [settings.model, settings.baseUrl, settings.reasoningEffort],
  ])
  if (
    !reference &&
    modelSessionState().mode === 'off' &&
    !rules.length &&
    !guard?.warnings.length &&
    !dataIssues.length &&
    !ev.info.failed.length &&
    canReuseReview(req, reviewContext)
  ) {
    signal?.throwIfAborted()
    onStep('已采纳稿与需求、模型配置、Skill 和证据一致，本地复查无新问题，未再次请求 AI')
    return {
      positive: req.prompt,
      negative: req.negative,
      characters: req.characters.map((character) => ({ ...character })),
      notes:
        '沿用已采纳的方案；本轮未再次调用模型。有新的画面要求或实图问题时，请补充具体修改要求。',
      changes: [],
      invalid: [],
      dropped: [],
      fidelity: [],
      evidence: ev.info,
      verdict: 'converged',
      verdictReason: '输入与检查上下文未变，本地复查未发现新问题。此结论不代表实际画面已达标。',
      reviewKey: reviewKey(
        req,
        { positive: req.prompt, negative: req.negative, characters: req.characters },
        reviewContext,
      ),
      reused: true,
      protectedArtists: guard?.protectedArtists,
    }
  }
  const prompt = userPrompt(req, rules, dataIssues, ev.block, guard?.instructions ?? '')
  const messages: ChatInputMessage[] = [
    {
      role: 'system',
      content: system,
    },
    { role: 'user', content: reference ? [{ type: 'text', text: prompt }, reference] : prompt },
  ]
  const log: ToolLog = {
    related: new Set(ev.info.related),
    wiki: new Set(),
    failed: new Set(ev.info.failed),
  }
  const evidence = (): EvidenceInfo => ({
    related: [...log.related],
    wiki: [...log.wiki],
    failed: [...log.failed].filter(
      (filename) => !log.related.has(filename) && !log.wiki.has(filename),
    ),
    implications: ev.info.implications,
  })

  let result: AiOptimizeResult | null = null
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const forced = round === MAX_TOOL_ROUNDS
    if (forced) {
      messages.push({ role: 'user', content: '检索已足够，请不要再调用工具，直接输出最终 JSON。' })
    }
    onStep(forced ? 'AI 正在整理最终结果…' : 'AI 思考中…')
    // 始终携带 tools：DeepSeek 思考模式下带 tools 的多轮对话需要完整回传 reasoning_content
    const msg = await chat(messages, {
      task: reference ? 'reverse' : req.mode,
      requireVision: !!reference,
      json: true,
      skillSnapshot: skills?.snapshot,
      allowSkillReads: !reference,
      tools: TOOLS,
      temperature: 0.6,
      signal,
    })
    messages.push(msg)

    if (msg.tool_calls?.length) {
      for (const call of msg.tool_calls) {
        let preview = ''
        try {
          const candidate = JSON.parse(call.function.arguments || '{}')
          preview = (candidate.queries ?? candidate.tags ?? []).slice(0, 6).join(', ')
        } catch {
          /* ignore */
        }
        const label =
          {
            search_tags: '查询 tag',
            validate_tags: '校验 tag',
            related_tags: '查共现统计',
            tag_wiki: '查 wiki 释义',
          }[call.function.name] ?? call.function.name
        onStep(`${label}：${preview}`)
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: await runTool(call.function.name, call.function.arguments, log, signal),
        })
      }
      continue
    }

    const raw = extractJson<Record<string, unknown>>(msg.content ?? '')
    if (typeof raw.positive !== 'string') {
      throw paidChatError('AI 返回的优化结果缺少有效的主提示词字段')
    }
    if (
      req.mode === 'optimize' &&
      ((req.negative.trim() && typeof raw.negative !== 'string') ||
        (req.characters.length && !Array.isArray(raw.characters)))
    ) {
      throw paidChatError('AI 没有返回完整负面词或角色列表，原稿已保留')
    }
    const preserveSlots =
      req.mode === 'optimize' && req.characters.some((character) => !character.prompt.trim())
    result = normalizeResult(raw, evidence(), preserveSlots)
    break
  }

  if (!result) {
    throw paidChatError('AI 在工具查询轮数上限内未返回最终结果')
  }
  // 收敛校验：AI 判定已达标或只做了无实质改写时保持原提示词，警告按最终内容重算
  const blocked = guard?.check(result) ?? []
  result = stabilizeResult(req, result)
  if (reference) {
    try {
      result.protectedArtists = reviewReverseDraft({
        base: result.positive,
        negative: result.negative,
        characters: result.characters,
      })
    } catch (error) {
      throw paidChatError(error instanceof Error ? error.message : '反推稿检查失败')
    }
  }
  result.invalid = collectInvalid(result, req.version)
  result.dropped = req.mode === 'optimize' ? droppedItems(req, result) : null
  result.fidelity = fidelityIssues(req, result)
  result.warnings = [
    ...new Set([
      ...blocked,
      ...(guard?.remainingWarnings(result) ?? []),
      ...structureIssues(req, result),
    ]),
  ]
  result.evidence = evidence()
  if (
    !result.invalid.length &&
    !result.fidelity.length &&
    !result.dropped?.length &&
    !result.warnings.length
  ) {
    result.reviewKey = reviewKey(req, result, reviewContext)
  }
  onStep('完成')
  return result
}
