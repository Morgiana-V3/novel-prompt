import type { AnalyzedToken, InpaintDraft, PromptToken } from './types'
import { parsePrompt } from './parser'
import { addedWeightWarnings, promptStructure, type PromptGroup } from './structure'

type ArtistRole = NonNullable<AnalyzedToken['artistRole']>
export type CategoryOf = (core: string) => number | undefined

/** 仅显式标记和词库分类可确认用途。未收录的短名字只作为保留线索，不宣称已识别。 */
function artistRole(token: PromptToken, category: number | undefined, weighted: boolean) {
  if (token.kind !== 'tag') {
    return
  }
  if (token.prefix === 'artist:' || /(?:^|[，、;；])\s*artist\s*[:：]/i.test(token.raw)) {
    return 'explicit'
  }
  if (category === 1) {
    return 'catalog'
  }
  if (category !== undefined) {
    return
  }
  const name = token.core
  if (
    /^by\s+\S+/i.test(name) ||
    (/^[^,，、。！？]{1,100}$/u.test(name) &&
      name.split(/\s+/).length <= 4 &&
      (weighted || /[@_()\u3040-\u30ff]|[a-z]\d|\d[a-z]|\w\.\w/i.test(name)))
  ) {
    return 'possible'
  }
}

export function inspectPromptArtists(
  text: string,
  categoryOf: CategoryOf,
  tokens = parsePrompt(text),
) {
  const { groups, warnings } = promptStructure(text, tokens)
  const roles = new Map<number, ArtistRole>()
  const uncertain = new Set<number>()
  const artistGroups = new Set<number>()
  for (const [index, group] of groups.entries()) {
    for (const token of group.tokens) {
      if (token.kind !== 'tag') {
        continue
      }
      const category = categoryOf(token.core)
      const role = artistRole(token, category, group.weighted)
      if (role) {
        roles.set(token.start, role)
        artistGroups.add(index)
      } else if (
        category === undefined &&
        token.core.split(/\s+/).length === 1 &&
        !/[，、。！？]|[.!?]$/.test(token.core)
      ) {
        uncertain.add(index)
      }
    }
  }
  // 多画师串中常混有没加前缀的短名字。仅沿同一段的相邻未收录项扩展。
  for (const index of artistGroups) {
    for (const next of [index - 1, index + 1]) {
      if (
        uncertain.has(next) &&
        !artistGroups.has(next) &&
        groups[next].tokens[0]?.section === groups[index].tokens[0]?.section
      ) {
        artistGroups.add(next)
        roles.set(groups[next].tokens[0].start, 'possible')
      }
    }
  }
  for (const index of artistGroups) {
    for (const token of groups[index].tokens) {
      if (!roles.has(token.start)) {
        roles.set(token.start, 'shared')
      }
    }
  }
  return { groups, roles, warnings }
}

export function draftFields(draft: InpaintDraft) {
  return [
    { label: '主提示词', text: draft.base, bucket: 'base' as const },
    { label: '负面提示词', text: draft.negative, bucket: 'negative' as const },
    ...draft.characters.flatMap((character, index) => [
      { label: '角色 ' + (index + 1), text: character.prompt, bucket: 'characters' as const },
      {
        label: '角色 ' + (index + 1) + ' 负面',
        text: character.negative ?? '',
        bucket: 'characters' as const,
      },
    ]),
  ]
}

export function artistRanges(text: string, groups: PromptGroup[], names: ReadonlySet<string>) {
  const fragments: { start: number; end: number; section: number }[] = []
  const anchors = new Map<string, number[]>()
  for (const group of groups) {
    if (!group.tokens.some((token) => token.kind === 'tag' && names.has(token.raw))) {
      for (const token of group.tokens) {
        const key = token.raw.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ')
        const positions = anchors.get(key) ?? []
        positions.push(fragments.length)
        anchors.set(key, positions)
      }
      continue
    }
    const previous = fragments.at(-1)
    if (previous && /^[\s,]*$/.test(text.slice(previous.end, group.start))) {
      previous.end = group.end
    } else {
      fragments.push({ start: group.start, end: group.end, section: group.tokens[0].section })
    }
  }
  return {
    fragments,
    parts: fragments.map(({ start, end, section }) => ({ section, text: text.slice(start, end) })),
    anchors,
  }
}

type Fragments = ReturnType<typeof artistRanges>

/** 严格比较原文及出现次数；允许增删普通词，但不能把保留的词移到画师串另一边。 */
function sameArtistFragments(before: Fragments, after: Fragments) {
  if (JSON.stringify(before.parts) !== JSON.stringify(after.parts)) {
    return false
  }
  if (!before.parts.length) {
    return true
  }
  for (const [key, positions] of before.anchors) {
    const updated = after.anchors.get(key)
    if (
      updated?.length === positions.length &&
      positions.some((value, index) => updated[index] !== value)
    ) {
      return false
    }
  }
  return true
}

function inspectDraft(draft: InpaintDraft, categoryOf?: CategoryOf) {
  return draftFields(draft).map((field) => {
    const layout = categoryOf
      ? inspectPromptArtists(field.text, categoryOf)
      : { ...promptStructure(field.text), roles: new Map<number, ArtistRole>() }
    return { ...field, ...layout }
  })
}

function collectNames(fields: ReturnType<typeof inspectDraft>, includePossible: boolean) {
  const names = new Set<string>()
  for (const field of fields) {
    for (const group of field.groups) {
      for (const token of group.tokens) {
        const role = field.roles.get(token.start)
        if (role && role !== 'shared' && (role !== 'possible' || includePossible)) {
          names.add(token.raw)
        }
      }
    }
  }
  return names
}

export interface PromptConflict {
  bucket: keyof InpaintDraft
  fieldIndex: number
  label: string
  reason: string
  kind: 'artist' | 'weight'
}

/** 一次请求只读取同一份底稿。保留清单由程序计算，不接受模型给出的豁免或替代清单。 */
export function reviewArtistGroups(
  draft: InpaintDraft,
  protection: CategoryOf | readonly string[],
  declared: readonly string[] = [],
) {
  // 主进程从本地词库识别，渲染进程按已核实的名录复核逐项采纳的实际结果。
  const categoryOf = typeof protection === 'function' ? protection : undefined
  const fields = inspectDraft(draft, categoryOf)
  const names = typeof protection === 'function' ? collectNames(fields, true) : new Set(protection)
  for (const name of declared) {
    names.add(name)
  }
  const locks = fields.flatMap((field) =>
    artistRanges(field.text, field.groups, names).parts.map((part) => ({
      field: field.label,
      section: part.section + 1,
      original: part.text,
    })),
  )
  const warnings = fields.flatMap((field) =>
    field.warnings.map((warning) => field.label + '：' + warning),
  )
  function compare(candidate: InpaintDraft, allowArtistChanges = false) {
    const updated = inspectDraft(candidate, categoryOf)
    const protectedNames = new Set([...names, ...collectNames(updated, false)])
    // 画师被移到另一字段时，模型也可能去掉前缀或把空格改成下划线。
    if (!allowArtistChanges && names.size) {
      const normalizeName = (name: string) =>
        name
          .replace(/^artist\s*[:：]\s*/i, '')
          .toLowerCase()
          .replace(/_/g, ' ')
          .replace(/\s+/g, ' ')
      const cores = new Set([...names].map(normalizeName))
      for (const field of updated) {
        for (const group of field.groups) {
          for (const token of group.tokens) {
            if (token.kind === 'tag' && cores.has(normalizeName(token.raw))) {
              protectedNames.add(token.raw)
            }
          }
        }
      }
    }
    const conflicts: PromptConflict[] = []
    for (let index = 0; index < Math.max(fields.length, updated.length); index++) {
      const original = fields[index]
      const next = updated[index]
      if (original?.text === next?.text) {
        continue
      }
      const { bucket, label } = original ?? next
      if (!allowArtistChanges && protectedNames.size) {
        const before = artistRanges(original?.text ?? '', original?.groups ?? [], protectedNames)
        const after = artistRanges(next?.text ?? '', next?.groups ?? [], protectedNames)
        if (!sameArtistFragments(before, after)) {
          conflicts.push({
            bucket,
            fieldIndex: index,
            label,
            kind: 'artist',
            reason: '画师或疑似画师的原文、权重、次序或分组发生变化',
          })
        }
      }
      for (const reason of addedWeightWarnings(original?.warnings ?? [], next?.warnings ?? [])) {
        conflicts.push({ bucket, fieldIndex: index, label, kind: 'weight', reason })
      }
    }
    return conflicts
  }
  return { names: [...names], locks, warnings, compare }
}

/**
 * 仅认明确的画师行或独立 tag 串。描述里的举例、排除和普通自然语言不作为须插入的名字。
 * 返回原文片段，不按别名反查成词库标准写法。
 */
export function describedArtistMix(instruction: string, categoryOf: CategoryOf) {
  const fragments: string[] = []
  const names = new Set<string>()
  let nextLabel = false
  let skipFollowing = false
  const excluded =
    /(?:去掉|排除|删掉|删除|移除|清空|避免|不用|别用|不要(?:用|加|使用|添加)|不要$|负面|举例|例如|比如|示例|\b(?:except|remove|avoid|without|negative|example|not|don't)\b)/i
  // 在逗号后换行仍是同一串，权重可能跨行，不能逐行拆开后重排版。
  for (const sentence of instruction.split(/(?<![,\r][ \t]*)\r?\n|[。！？；]/u)) {
    const line = sentence.trim()
    if (!line) {
      continue
    }
    const label =
      /(?:画师(?:串|组(?:合)?|标签|风格)?|artist (?:mix|tags?|string)|artists)\s*[:：]\s*|画师(?:串|组(?:合)?|标签)[ \t]+(?=[a-z0-9_@.{[-])/i.exec(
        line,
      )
    const lead = label ? line.slice(0, label.index).trim() : ''
    const labelled = !!label || nextLabel
    const skipped = skipFollowing && !label
    nextLabel = false
    skipFollowing = false
    if (excluded.test(lead) || (!label && excluded.test(line))) {
      skipFollowing = /(?:[:：]|画师(?:串|组(?:合)?|标签)?)$/.test(line)
      continue
    }
    const body = (label ? line.slice(label.index + label[0].length) : line)
      .split(/[，,]\s*(?=不要|保持|保留|只改|不用|不改|原样|别动|请|其他|其余)/u, 1)[0]
      .trim()
    if (skipped || /^(?:Text\s*[:：]|["“])|\|/i.test(body) || (label && excluded.test(body))) {
      continue
    }
    if (
      !body ||
      (!label && /(?:以下|下面|保留|沿用|继续用).{0,10}画师串[，, ]?[^:：]*$/u.test(body))
    ) {
      nextLabel = true
      continue
    }
    // 不能把“人物在画架前，画风如…”或包含负面例子的段落当成一条手填画师串。
    if (!labelled && /[\u4e00-\u9fff]/u.test(body) && !/^artist\s*[:：]/i.test(body)) {
      continue
    }
    const { roles, groups } = inspectPromptArtists(body, categoryOf)
    const current = new Set<string>()
    for (const group of groups) {
      for (const token of group.tokens) {
        if (token.kind !== 'tag') {
          continue
        }
        const role = roles.get(token.start)
        if (
          role === 'explicit' ||
          role === 'catalog' ||
          (labelled &&
            (role === 'possible' ||
              (categoryOf(token.core) === undefined &&
                /^[\w@.()\- \u3040-\u30ff]{1,80}$/u.test(token.core) &&
                token.core.split(/\s+/).length <= 4)))
        ) {
          current.add(token.raw)
        }
      }
    }
    if (!current.size) {
      continue
    }
    // 确认有明确依据后才扩展到同串的相邻未收录名字。
    for (const group of groups) {
      for (const token of group.tokens) {
        if (roles.get(token.start) === 'possible') {
          current.add(token.raw)
        }
      }
    }
    for (const name of current) {
      names.add(name)
    }
    fragments.push(...artistRanges(body, groups, current).parts.map((part) => part.text))
  }
  return { base: fragments.join(', '), names: [...names] }
}
