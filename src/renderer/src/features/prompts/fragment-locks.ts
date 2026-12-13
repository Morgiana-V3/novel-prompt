import { computed, shallowRef } from 'vue'
import {
  addFragmentLock,
  fragmentStart,
  type FragmentLock,
  fieldText,
  fragmentConflicts,
  type FragmentSelection,
} from '@shared/prompts/fragment-locks'
import { promptState } from './state'
import { current } from './actions'

export const fragmentIssues = computed(() =>
  fragmentConflicts(promptState.fragmentLocks, current('')),
)

/** 手动与前台 Agent 共用同一处增删。批量请求校验完毕才写入当前标签。 */
export function updateFragmentLocks(add: FragmentSelection[] = [], remove: number[] = []) {
  if (!Array.isArray(add) || !Array.isArray(remove) || (!add.length && !remove.length)) {
    throw new Error('没有指定要调整的锁定片段')
  }
  if (remove.some((index) => !Number.isInteger(index) || !promptState.fragmentLocks[index])) {
    throw new Error('锁定片段已变化，请重新核对')
  }
  const draft = current('')
  const kept = promptState.fragmentLocks.filter((_, index) => !remove.includes(index))
  const next = add.reduce((locks, selection) => addFragmentLock(draft, locks, selection), kept)
  promptState.fragmentLocks = next
}

export function readSelection(
  editor: Element | null | undefined,
  input = document.activeElement,
): FragmentSelection | undefined {
  if (
    !(input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) ||
    !input.dataset.lockField ||
    !editor?.contains(input) ||
    input.readOnly
  ) {
    return
  }
  const first = input.selectionStart ?? 0
  const last = input.selectionEnd ?? first
  if (first === last) {
    return
  }
  const target = {
    field: input.dataset.lockField as FragmentSelection['field'],
    character: input.dataset.roleNumber ? Number(input.dataset.roleNumber) : undefined,
  }
  const raw = fieldText(current(''), target)
  if (!raw || input.value !== raw.replace(/\r\n?/g, '\n')) {
    return
  }
  // textarea 把 CRLF 显示为单个换行，保存到锁的仍是原稿的精确选区。
  const offset = (point: number) => {
    if (raw.length === input.value.length) {
      return point
    }
    let index = 0
    for (let count = 0; count < point; count++) {
      index += raw[index] === '\r' && raw[index + 1] === '\n' ? 2 : 1
    }
    return index
  }
  const start = offset(first)
  const text = raw.slice(start, offset(last))
  return text.trim() ? { ...target, start, text } : undefined
}

export function revealFragment(editor: Element | null | undefined, lock: FragmentLock) {
  const selector =
    '[data-lock-field="' +
    lock.field +
    '"]' +
    (lock.character ? '[data-role-number="' + lock.character + '"]' : '')
  const input = editor?.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  const draft = current('')
  const modelStart = fragmentStart(draft, lock)
  const raw = fieldText(draft, lock)
  if (!input || !raw || modelStart < 0) {
    return
  }
  const start = raw.slice(0, modelStart).replace(/\r\n/g, '\n').length
  if (!input.closest('[inert]')) {
    input.focus({ preventScroll: true })
  }
  input.setSelectionRange(start, start + lock.text.replace(/\r\n/g, '\n').length)
  input.scrollIntoView({ block: 'center', inline: 'nearest' })
  return input
}

// 前台执行期间编辑区保持 inert。直接核对指定输入框的真实选区，用工具栏展示原文。
export const pendingFragment = shallowRef<FragmentSelection>()
export async function previewFragment(
  editor: Element | undefined,
  lock: FragmentLock,
  step: () => Promise<void>,
) {
  const input = revealFragment(editor, lock)
  if (!input) {
    throw new Error('无法在当前编辑器中定位指定片段')
  }
  try {
    pendingFragment.value = readSelection(editor, input)
    await step()
    return readSelection(editor, input)
  } finally {
    pendingFragment.value = undefined
    input.setSelectionRange(input.selectionEnd ?? 0, input.selectionEnd ?? 0)
  }
}
