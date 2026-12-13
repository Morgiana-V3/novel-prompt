import type { SkillMeta } from './types'

export interface SkillHunk {
  id: string
  /** 两边行区间均为左闭右开，显示时转换为 1 起始的行号。 */
  mine: number
  mineEnd: number
  builtin: number
  builtinEnd: number
  section: string
  /** 同一新增区块的标题和首尾空行。只在至少选中一条时加入一次。 */
  group?: { start: number; bodyStart: number; bodyEnd: number; end: number }
}

export interface SkillDiffFile {
  path: string
  added: boolean
  mine: string[]
  builtin: string[]
  hunks: SkillHunk[]
}

type CompareSource = Pick<SkillMeta, 'id' | 'name' | 'scope' | 'format'>

export interface SkillComparison {
  sources: CompareSource[]
  personal: CompareSource
  builtin: CompareSource
  revision: string
  files: SkillDiffFile[]
  retainedPaths: string[]
}

export interface SkillMergeRequest {
  personalId: string
  builtinId: string
  revision: string
  hunkIds: string[]
}

export function selectedSkillHunks(comparison: SkillComparison, ids: string[]) {
  if (!Array.isArray(ids)) {
    throw new Error('请选择要采用的差异')
  }
  const selected = new Set(ids)
  const matches = comparison.files.reduce(
    (total, file) => total + file.hunks.filter((hunk) => selected.has(hunk.id)).length,
    0,
  )
  if (matches !== ids.length) {
    throw new Error('差异编号已变化或重复，请重新对照')
  }
  return selected
}

/** 从个人原文正向拼接。未勾选区间始终取个人版，预览和实际写入共用。 */
export function skillMergeSegments(file: SkillDiffFile, ids: ReadonlySet<string>) {
  const result: { text: string; adopted: boolean; removed?: boolean }[] = []
  let offset = 0
  const chosen = file.hunks.filter((hunk) => ids.has(hunk.id))
  for (const [index, hunk] of chosen.entries()) {
    if (offset < hunk.mine) {
      result.push({ text: file.mine.slice(offset, hunk.mine).join('\n'), adopted: false })
    }
    if (hunk.builtin < hunk.builtinEnd) {
      const group = hunk.group
      const lines = file.builtin.slice(hunk.builtin, hunk.builtinEnd)
      if (group && chosen[index - 1]?.group?.start !== group.start) {
        lines.unshift(...file.builtin.slice(group.start, group.bodyStart))
      }
      if (group && chosen[index + 1]?.group?.start !== group.start) {
        // 只挑选一部分段落时，末段之后不再需要组内的段间空行。
        while (hunk.builtinEnd < group.bodyEnd && lines.length && !lines.at(-1)?.trim()) {
          lines.pop()
        }
        lines.push(...file.builtin.slice(group.bodyEnd, group.end))
      }
      result.push({
        text: lines.join('\n'),
        adopted: true,
      })
    } else {
      // 预览仍可逐处定位删除项。标记没有文本，也不参与换行拼接。
      result.push({ text: '', adopted: true, removed: true })
    }
    offset = hunk.mineEnd
  }
  if (offset < file.mine.length) {
    result.push({ text: file.mine.slice(offset).join('\n'), adopted: false })
  }
  let hasLines = false
  return result.map((part) => {
    if (part.removed) {
      return part
    }
    const text = (hasLines ? '\n' : '') + part.text
    hasLines = true
    return { ...part, text }
  })
}

export function mergeSkillFile(file: SkillDiffFile, ids: ReadonlySet<string>) {
  return skillMergeSegments(file, ids)
    .map((part) => part.text)
    .join('')
}
