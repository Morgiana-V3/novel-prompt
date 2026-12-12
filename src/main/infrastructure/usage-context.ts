import { AsyncLocalStorage } from 'node:async_hooks'
import type { TokenUsage } from '../../shared/statistics/model'
import type { TaskKind } from '../../shared/tasks/model'
export interface UsageContext {
  taskId: string
  kind: TaskKind
  onUsage: (usage: TokenUsage) => void
}
export interface UsageReport {
  provider: string
  model: string
  usage: TokenUsage
  feature: string
}
// 同一任务可能先生成摘要再对话，或分多批翻译。即使重建了 messages 也不能中途换接口。
let route = { session: false }
const context = new AsyncLocalStorage<UsageContext & { route: typeof route }>()
export function changeModelRoute(session: boolean) {
  route = { session }
}
export const usageTaskId = () => context.getStore()?.taskId ?? null
export const sessionTask = () => context.getStore()?.route.session ?? false
export function assertModelRoute() {
  const current = context.getStore()
  if (current && current.route !== route) {
    throw new Error('执行期间 AI 连接已改变，当前任务已停止。请确认接管状态后重新发起。')
  }
}
export function assertProviderRoute() {
  assertModelRoute()
  if (route.session) {
    throw new Error('接管期间原模型接口已暂停，请先明确恢复原接口。')
  }
}
let recorder: ((report: UsageReport) => void) | undefined
export const setUsageRecorder = (callback: (report: UsageReport) => void) => {
  recorder = callback
}
export const withUsageContext = <T>(value: UsageContext, work: () => Promise<T>): Promise<T> =>
  context.run({ ...value, route }, work)
export const usageFeature = () => context.getStore()?.kind ?? 'other'
export function reportUsage(provider: string, model: string, usage: TokenUsage): void {
  // Accounting must not discard a successful model response if the disk is unavailable.
  try {
    recorder?.({ provider, model, usage, feature: usageFeature() })
  } catch (error) {
    console.warn('[statistics]', error)
  }
  try {
    context.getStore()?.onUsage(usage)
  } catch (error) {
    console.warn('[task usage]', error)
  }
}
