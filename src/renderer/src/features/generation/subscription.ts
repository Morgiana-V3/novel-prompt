import { computed, onBeforeUnmount, onMounted, reactive, shallowReadonly, watch } from 'vue'
import type { NaiAccountReading, NaiSubscription } from '@shared/generation/types'
import { estimateGeneration, type GenerationPriceInput } from '@shared/generation/pricing'
import { settingsState } from '../settings/state'
import { cleanErr } from '../../shared/lib/format'
import { reportError } from '../../shared/lib/notifications'

export const subscriptionState = reactive({
  subscription: null as NaiSubscription | null,
  loading: false,
  error: '',
  updatedAt: 0,
})

/** 仅使用现有账户读数。没有可靠读数时，沿用定价模块的区间估算，不为每张卡重复查询。 */
export function estimateForAccount(request: GenerationPriceInput) {
  return estimateGeneration(
    request,
    subscriptionState.error ? undefined : subscriptionState.subscription,
  )
}

let lastQuery = 0
function acceptReading({ queryId, observedAt, ...subscription }: NaiAccountReading) {
  if (!settingsState.settings?.naiToken?.trim() || queryId <= lastQuery) {
    return
  }
  lastQuery = queryId
  Object.assign(subscriptionState, { subscription, updatedAt: observedAt, error: '' })
}

/** 主界面和画布共享查询语义；每个窗口只注册一个只读事件监听器。 */
export function useAccountDisplay() {
  const stop = window.api.onNaiAccountRead(acceptReading)
  function refreshIfStale() {
    if (Date.now() - subscriptionState.updatedAt > 60_000) {
      refreshSubscription().catch(reportError)
    }
  }
  watch(
    () => settingsState.settings?.naiToken,
    () => {
      resetSubscription()
      refreshSubscription().catch(reportError)
    },
    { immediate: true, flush: 'sync' },
  )
  onMounted(() => window.addEventListener('focus', refreshIfStale))
  onBeforeUnmount(() => {
    stop()
    window.removeEventListener('focus', refreshIfStale)
  })
  const balance = computed(() => {
    const account = subscriptionState.subscription
    if (!account || (account.anlasFixed === undefined && account.anlasPurchased === undefined)) {
      return null
    }
    return (account.anlasFixed ?? 0) + (account.anlasPurchased ?? 0)
  })
  const lastUpdate = computed(() =>
    subscriptionState.updatedAt
      ? '最近查询 ' +
        new Date(subscriptionState.updatedAt).toLocaleTimeString('zh-CN', { hour12: false })
      : '',
  )
  return { state: shallowReadonly(subscriptionState), balance, lastUpdate }
}

let revision = 0
let pending: Promise<void> | null = null
let refreshQueued = false

export function resetSubscription() {
  revision++
  pending = null
  refreshQueued = false
  Object.assign(subscriptionState, { subscription: null, loading: false, error: '', updatedAt: 0 })
}

/** Share one request; after generation, also refresh any query started before it finished. */
export function refreshSubscription(afterGeneration = false): Promise<void> {
  const token = settingsState.settings?.naiToken?.trim()
  if (!token) {
    return Promise.resolve()
  }
  if (pending) {
    refreshQueued ||= afterGeneration
    return pending
  }
  const requestRevision = ++revision
  const priorReading = lastQuery
  subscriptionState.loading = true
  subscriptionState.error = ''
  pending = (async () => {
    try {
      const reading = await window.api.naiSubscription()
      if (requestRevision === revision && token === settingsState.settings?.naiToken?.trim()) {
        acceptReading(reading)
      }
    } catch (error) {
      if (
        requestRevision === revision &&
        priorReading === lastQuery &&
        token === settingsState.settings?.naiToken?.trim()
      ) {
        subscriptionState.error = cleanErr(error)
      }
    } finally {
      if (requestRevision === revision) {
        pending = null
        subscriptionState.loading = false
        if (refreshQueued) {
          refreshQueued = false
          refreshSubscription().catch((error) => {
            subscriptionState.error = cleanErr(error)
          })
        }
      }
    }
  })()
  return pending
}
