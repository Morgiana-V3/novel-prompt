import { computed } from 'vue'
import { requireFragments } from '@shared/prompts/fragment-locks'
import { cleanErr } from '../../shared/lib/format'
import { promptState } from './state'
import type { InpaintDraft } from '@shared/prompts/types'
import { applyWorkspace, current } from './actions'
import { adoptionPlan } from './partial-adoption'
import { toast } from '../../shared/lib/notifications'
import { tabRef } from '../creation/public/session'

/** scope 区分不同页面；采纳进度跟随生图创作的当前标签 */
export function usePartialAdoption(scope: string) {
  const plan = tabRef<ReturnType<typeof adoptionPlan> | null>(`${scope}.plan`, () => null, {
    shallow: true,
  })
  const selected = tabRef(`${scope}.selected`, () => new Set<string>())
  const changes = computed(() => plan.value?.changes ?? [])
  const all = computed(() => !!changes.value.length && selected.value.size === changes.value.length)
  const stale = computed(() => {
    if (!plan.value) {
      return false
    }
    const expected = plan.value.render(selected.value)
    const draft = current('')
    return (['base', 'negative', 'characters'] as const).some(
      (key) => JSON.stringify(draft[key]) !== JSON.stringify(expected[key]),
    )
  })
  function reset(
    before?: InpaintDraft,
    after?: InpaintDraft,
    protectedArtists?: string[],
    fromDescription = false,
  ) {
    const next =
      before && after ? adoptionPlan(before, after, protectedArtists, fromDescription) : null
    selected.value = new Set()
    plan.value = next
  }
  // 同一个检查同时用于批量操作提示和实际写入。逐项采纳可保留不冲突的修改。
  function lockConflict(before: InpaintDraft, after: InpaintDraft) {
    try {
      requireFragments(promptState.fragmentLocks, before)
      requireFragments(promptState.fragmentLocks, after, before)
      return ''
    } catch (error) {
      return cleanErr(error)
    }
  }
  const allIds = () => new Set(changes.value.map((change) => change.id))
  const bulkLockConflict = computed(() => {
    if (!promptState.fragmentLocks.length || !plan.value || !changes.value.length) {
      return ''
    }
    const before = current('')
    const next = all.value ? new Set<string>() : allIds()
    const result = plan.value.transition(before, selected.value, next)
    return result.draft ? lockConflict(before, result.draft) : ''
  })
  let lastError = ''
  function apply(next: Set<string>) {
    lastError = ''
    if (!plan.value) {
      return false
    }
    const before = current('')
    const result = plan.value.transition(before, selected.value, next)
    if (!result.draft) {
      lastError = result.error
      toast(lastError)
      return false
    }
    // 也检查建议返回后新加的锁。局部拼接和撤销都可能改变某个锁定块。
    lastError = lockConflict(before, result.draft)
    if (lastError) {
      toast(lastError)
      return false
    }
    applyWorkspace(
      result.draft,
      next.size > selected.value.size ? '采纳 AI 修改前' : '取消 AI 采纳前',
    )
    selected.value = next
    return true
  }
  function toggle(id: string) {
    const next = new Set(selected.value)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    return apply(next)
  }
  function toggleMany(ids: string[]) {
    const next = new Set(selected.value)
    const remove = ids.every((id) => next.has(id))
    for (const id of ids) {
      if (remove) {
        next.delete(id)
      } else {
        next.add(id)
      }
    }
    return apply(next)
  }
  return {
    changes,
    bulkLockConflict,
    lastError: () => lastError,
    review: computed(() => plan.value?.review ?? []),
    selected,
    all,
    stale,
    reset,
    toggle,
    toggleMany,
    adoptAll: () => apply(allIds()),
    undoAll: () => apply(new Set()),
  }
}
