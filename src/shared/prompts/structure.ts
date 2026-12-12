import { NUM_WEIGHT_RE, parsePrompt } from './parser'
import type { PromptToken } from './types'

// 本地 AI 建议的复核阈值，不是 NovelAI 的数值上限。避免误把姓名数字或年份用作倍率。
const REVIEW_WEIGHT_MAGNITUDE = 10

type Range = { start: number; end: number }
interface Scope extends Range {
  kind: 'brace' | 'bracket' | 'num'
  contentStart: number
}
export interface Atom extends Range {
  kind: 'content' | 'open' | 'close' | 'gap' | 'section'
  scopes?: Scope[]
}
function lastScope(list: Scope[], kind: Scope['kind']): number {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].kind === kind) {
      return i
    }
  }
  return -1
}

export function scanPrompt(input: string, tokens = parsePrompt(input)) {
  const byStart = new Map(tokens.map((token) => [token.start, token]))
  const stack: Scope[] = []
  const terminated: Scope[] = []
  const scopes: Scope[] = []
  const atoms: Atom[] = []
  for (let i = 0; i < input.length;) {
    const token = byStart.get(i)
    if (token) {
      atoms.push({ ...token, kind: 'content' })
      i = token.end
      continue
    }
    const ch = input[i]
    const numeric = NUM_WEIGHT_RE.exec(input.slice(i))
    if (numeric || ch === '{' || ch === '[') {
      const end = i + (numeric?.[0].length ?? 1)
      let kind: Scope['kind'] = ch === '{' ? 'brace' : 'bracket'
      if (numeric) {
        kind = 'num'
      }
      const scope: Scope = { start: i, contentStart: end, end: input.length, kind }
      stack.push(scope)
      scopes.push(scope)
      atoms.push({ start: i, end, kind: 'open', scopes: [scope] })
      i = end
      continue
    }
    if (input.slice(i, i + 2) === '::' || ch === '}' || ch === ']') {
      const numericEnd = input.slice(i, i + 2) === '::'
      const end = i + (numericEnd ? 2 : 1)
      let closing: Scope[] = []
      if (numericEnd) {
        closing = stack.splice(0)
        terminated.push(...closing.filter((scope) => scope.kind !== 'num'))
      } else {
        const kind = ch === '}' ? 'brace' : 'bracket'
        const index = lastScope(stack, kind)
        if (index >= 0) {
          closing = stack.splice(index, 1)
        } else {
          const endedIndex = lastScope(terminated, kind)
          if (endedIndex >= 0) {
            atoms.push({ start: i, end, kind: 'close', scopes: terminated.splice(endedIndex, 1) })
            i = end
            continue
          }
        }
      }
      for (const scope of closing) {
        scope.end = i
      }
      atoms.push({ start: i, end, kind: 'close', scopes: closing })
      i = end
      continue
    }
    atoms.push({ start: i, end: i + 1, kind: ch === '|' ? 'section' : 'gap' })
    i++
  }
  return { tokens, scopes, atoms }
}

export interface PromptGroup extends Range {
  tokens: PromptToken[]
  weighted: boolean
}

/** 权重组的边界取自原文。不能从舍入后的乘积反推出括号、结束符或空格。 */
export function promptStructure(input: string, tokens = parsePrompt(input)) {
  const { atoms } = scanPrompt(input, tokens)
  const groups: PromptGroup[] = []
  const warnings: string[] = []
  const active = new Set<Scope>()
  let group: PromptGroup | undefined
  let tokenIndex = 0
  let numeric = false
  for (const atom of atoms) {
    if (atom.kind === 'content') {
      const token = tokens[tokenIndex++]
      if (group) {
        group.tokens.push(token)
      } else {
        groups.push({ start: token.start, end: token.end, tokens: [token], weighted: false })
      }
    } else if (atom.kind === 'open') {
      group ??= { start: atom.start, end: input.length, tokens: [], weighted: true }
      const scope = atom.scopes![0]
      active.add(scope)
      if (scope.kind === 'num') {
        if (numeric) {
          warnings.push('上一段数值权重尚未用 :: 结束，又开启了新权重')
        }
        numeric = true
        const weight = input.slice(atom.start, atom.end - 2)
        if (!Number.isFinite(Number(weight))) {
          warnings.push('数值权重超出可表示范围')
        } else if (Math.abs(Number(weight)) > REVIEW_WEIGHT_MAGNITUDE) {
          warnings.push(
            '权重 ' +
              weight.slice(0, 32) +
              ' 的绝对值超过本地复核阈值 10，请确认数字是否属于名字或年份',
          )
        }
      }
    } else if (atom.kind === 'close') {
      const closing = input.slice(atom.start, atom.end)
      if (!atom.scopes?.length) {
        warnings.push('多余的权重结束符 ' + closing)
      }
      if (closing === '::') {
        numeric = false
        if (/\d/.test(input[atom.start - 1] ?? '')) {
          const name = tokens[tokenIndex - 1]?.raw ?? ''
          warnings.push(
            '「' +
              name.slice(-60) +
              '」末尾的数字紧贴 ::，可能被当成新权重。请在结束符前留一个空格',
          )
        }
      }
      for (const scope of atom.scopes ?? []) {
        active.delete(scope)
      }
      if (!active.size && group) {
        group.end = atom.end
        if (!group.tokens.length) {
          warnings.push('权重组为空')
        }
        groups.push(group)
        group = undefined
      }
    }
  }
  if (group) {
    groups.push(group)
    warnings.push(
      '权重未闭合，后续内容和自动追加词可能一同受影响。请检查「' +
        input.slice(group.start, group.start + 48) +
        '」',
    )
  }
  return { groups, warnings }
}

export function addedWeightWarnings(before: string[], after: string[]) {
  const remaining = new Map<string, number>()
  for (const warning of before) {
    remaining.set(warning, (remaining.get(warning) ?? 0) + 1)
  }
  return after.filter((warning) => {
    const count = remaining.get(warning) ?? 0
    if (!count) {
      return true
    }
    remaining.set(warning, count - 1)
    return false
  })
}
