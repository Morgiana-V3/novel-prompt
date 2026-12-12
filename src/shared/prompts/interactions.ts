import { parsePrompt } from './parser'
import type { PreviewIssue } from './types'

type Role = 'source' | 'target' | 'mutual'
type Roles = Record<Role, Set<number>>

/** 只检查明确写出的互动标记。普通持物动作和自然语言关系不推断参与人数。 */
export function interactionIssues(base: string, characters: { prompt: string }[]): PreviewIssue[] {
  const issues: PreviewIssue[] = []
  const roles = new Map<string, Roles>()
  function warn(where: string, text: string) {
    issues.push({ kind: 'warn', basis: 'rule', where, text })
  }
  for (const token of parsePrompt(base)) {
    if (token.kind === 'action') {
      warn(
        '主提示词',
        `${token.prefix}${token.core} 写在主提示词里，互动前缀应放在对应角色的提示词中`,
      )
    }
  }

  characters.forEach((character, index) => {
    for (const token of parsePrompt(character.prompt)) {
      if (token.kind !== 'action' || !(token.weight > 0)) {
        continue
      }
      const key = token.core
        .toLowerCase()
        .replace(/[_\s]+/g, ' ')
        .trim()
      if (!key) {
        warn(`角色 ${index + 1}`, `${token.prefix} 后缺少动作名称`)
        continue
      }
      const role = token.prefix!.slice(0, -1) as Role
      const group: Roles = roles.get(key) ?? {
        source: new Set(),
        target: new Set(),
        mutual: new Set(),
      }
      group[role].add(index + 1)
      roles.set(key, group)
    }
  })

  for (const [action, group] of roles) {
    for (const role of ['source', 'target', 'mutual'] as const) {
      const other = { source: 'target', target: 'source', mutual: 'mutual' } as const
      const partner = other[role]
      const alone = [...group[role]].filter(
        (index) => ![...group[partner]].some((candidate) => candidate !== index),
      )
      if (alone.length) {
        warn(
          '角色 ' + alone.join('、'),
          `${role}#${action} 在其他角色的正向提示词中没有对应的正权重 ${partner}#${action}，请核对动作双方`,
        )
      }
    }
  }
  return issues
}
