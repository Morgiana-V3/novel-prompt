import { alignCharacters } from './character-alignment'
import type { InpaintDraft } from './types'

export const LOCK_FIELDS = [
  'base',
  'negative',
  'character',
  'characterNegative',
  'position',
] as const
export const MAX_FRAGMENT_LOCKS = 64

export interface FragmentSelection {
  field: (typeof LOCK_FIELDS)[number]
  /** 与界面角色编号一致，从 1 开始。 */
  character?: number
  text: string
  /** 重复时用原字段内的 UTF-16 偏移量消歧，锁定后不依赖绝对位置。 */
  start?: number
}

type Boundary = 'tag' | 'word' | 'any'

export interface FragmentLock extends Omit<FragmentSelection, 'start'> {
  characterId?: string
  left: Boundary
  right: Boundary
  occurrence: number
  count: number
}

export function fragmentLabel(target: Pick<FragmentSelection, 'field' | 'character'>) {
  if (target.field === 'base') {
    return '主提示词'
  }
  if (target.field === 'negative') {
    return '负面词'
  }
  const suffix = { character: '', characterNegative: ' 负面词', position: ' 位置' }
  return '角色 ' + target.character + suffix[target.field]
}

export function fieldText(draft: InpaintDraft, target: Omit<FragmentSelection, 'text'>) {
  if (target.field === 'base' || target.field === 'negative') {
    return target.character === undefined ? draft[target.field] : undefined
  }
  if (!Number.isInteger(target.character) || !target.character || target.character < 1) {
    return
  }
  const role = draft.characters[target.character - 1]
  if (!role) {
    return
  }
  if (target.field === 'character') {
    return role.prompt
  }
  if (target.field === 'characterNegative') {
    return role.negative ?? ''
  }
  if (target.field === 'position') {
    return role.position ?? ''
  }
}

// 完整词条仍须是独立词条，避免例如 hat 被偷偷换成 sun hat 或 hatband。
// 选中词内的一部分时允许保留原有的非词条边界。
function boundary(text: string, at: number, direction: -1 | 1): Boundary {
  const neighbor = text[at]
  while (text[at] === ' ' || text[at] === '\t') {
    at += direction
  }
  if (!text[at] || /[,\n\r，]/.test(text[at])) {
    return 'tag'
  }
  return /[a-zA-Z0-9_]/.test(neighbor) ? 'any' : 'word'
}

function matchesEdge(expected: Boundary, actual: Boundary) {
  return expected === 'any' || expected === actual || actual === 'tag'
}

function locate(value: string, lock: FragmentLock, selectedStart?: number) {
  let position = -1
  let occurrence = 0
  let count = 0
  let start = -1
  if (!lock.text) {
    return { start, count, occurrence }
  }
  while ((position = value.indexOf(lock.text, position + 1)) !== -1) {
    const end = position + lock.text.length
    if (
      matchesEdge(lock.left, boundary(value, position - 1, -1)) &&
      matchesEdge(lock.right, boundary(value, end, 1))
    ) {
      count++
      if (
        position === selectedStart ||
        (selectedStart === undefined && count === lock.occurrence)
      ) {
        start = position
        occurrence = count
      }
    }
  }
  return { start, count, occurrence }
}

export function fragmentStart(draft: InpaintDraft, lock: FragmentLock) {
  const value = fieldText(draft, lock)
  if (
    value === undefined ||
    (lock.characterId && lock.characterId !== draft.characters[(lock.character ?? 0) - 1]?.id)
  ) {
    return -1
  }
  const match = locate(value, lock)
  return match.count === lock.count ? match.start : -1
}

export function isFragmentLock(lock: FragmentLock): boolean {
  const validEdge = (value: Boundary) => ['tag', 'word', 'any'].includes(value)
  return (
    !!lock &&
    LOCK_FIELDS.includes(lock.field) &&
    typeof lock.text === 'string' &&
    !!lock.text.trim() &&
    validEdge(lock.left) &&
    validEdge(lock.right) &&
    Number.isSafeInteger(lock.count) &&
    Number.isSafeInteger(lock.occurrence) &&
    lock.occurrence >= 1 &&
    lock.count >= lock.occurrence &&
    (lock.characterId === undefined || typeof lock.characterId === 'string') &&
    (lock.field === 'base' || lock.field === 'negative'
      ? lock.character === undefined
      : Number.isSafeInteger(lock.character) && Number(lock.character) > 0)
  )
}

export function addFragmentLock(
  draft: InpaintDraft,
  locks: FragmentLock[],
  selection: FragmentSelection,
): FragmentLock[] {
  if (locks.length >= MAX_FRAGMENT_LOCKS) {
    throw new Error('单个创作标签最多锁定 ' + MAX_FRAGMENT_LOCKS + ' 个片段')
  }
  const { field, character, text } = selection
  const value = fieldText(draft, selection)
  if (value === undefined || !text?.trim()) {
    throw new Error('请选择当前稿中需要保留的文字')
  }
  const start = selection.start ?? value.indexOf(text)
  if (
    !Number.isInteger(start) ||
    start < 0 ||
    !value.startsWith(text, start) ||
    start >= value.length
  ) {
    throw new Error('找不到所选原文，请重新选择')
  }
  if (selection.start === undefined && start !== value.lastIndexOf(text)) {
    throw new Error('片段出现多次，请通过 start 指明选区起点')
  }
  const characterId = character ? draft.characters[character - 1].id : undefined
  const lock: FragmentLock = {
    field,
    ...(character ? { character } : {}),
    ...(characterId ? { characterId } : {}),
    text,
    left: boundary(value, start - 1, -1),
    right: boundary(value, start + text.length, 1),
    occurrence: 1,
    count: 1,
  }
  const match = locate(value, lock, start)
  lock.count = match.count
  lock.occurrence = match.occurrence
  if (!isFragmentLock(lock)) {
    throw new Error('片段的字段或选区无效')
  }
  const sameField = (item: FragmentLock) => item.field === field && item.character === character
  if (
    locks.some(
      (item) => sameField(item) && item.text === text && fragmentStart(draft, item) === start,
    )
  ) {
    throw new Error('这个片段已锁定')
  }
  const index = locks.findIndex((item) => sameField(item) && fragmentStart(draft, item) > start)
  const next = locks.slice()
  next.splice(index < 0 ? next.length : index, 0, lock)
  return next
}

export function fragmentConflicts(
  locks: FragmentLock[],
  draft: InpaintDraft,
  original?: InpaintDraft,
) {
  if (!Array.isArray(locks) || locks.length > MAX_FRAGMENT_LOCKS || !locks.every(isFragmentLock)) {
    throw new Error('锁定片段无效，请检查后重试')
  }
  const slots =
    original && locks.some((lock) => lock.character)
      ? alignCharacters(original.characters, draft.characters)
      : undefined
  const last = new Map<string, number>()
  return locks.flatMap((lock, index) => {
    const start = fragmentStart(draft, lock)
    const label = fragmentLabel(lock)
    const bucket: 'base' | 'negative' | 'characters' =
      lock.field === 'base' || lock.field === 'negative' ? lock.field : 'characters'
    const moved =
      lock.character &&
      slots !== undefined &&
      !slots?.some((pair) => pair.before === lock.character! - 1 && pair.after === pair.before)
    const reordered = start < (last.get(label) ?? -1)
    last.set(label, start)
    if (start >= 0 && !moved && !reordered) {
      return []
    }
    const name = '锁定片段「' + lock.text.slice(0, 48) + (lock.text.length > 48 ? '…' : '') + '」'
    let reason = name + '的顺序已改变'
    if (
      moved ||
      (lock.characterId && lock.characterId !== draft.characters[(lock.character ?? 0) - 1]?.id)
    ) {
      reason = name + '对应的角色已改变'
    } else if (start < 0) {
      const text = fieldText(draft, lock)
      if (!text?.includes(lock.text)) {
        reason = name + '已被修改或删除'
      } else {
        reason = name + (locate(text, lock).count ? '的出现次数已改变' : '的词条边界已改变')
      }
    }
    return [{ index, bucket, label, reason }]
  })
}

export function requireFragments(
  locks: FragmentLock[],
  draft: InpaintDraft,
  original?: InpaintDraft,
) {
  const [conflict] = fragmentConflicts(locks, draft, original)
  if (conflict) {
    throw new Error(conflict.label + '中的' + conflict.reason + '，请恢复原文或先解锁对应片段')
  }
}
