import type { NaiAccountReading } from '../../../shared/generation/types'
import { getSettings } from '../settings/service'
import { getSubscription } from './service'

let nextId = 0
let published = 0
const listeners = new Set<(reading: NaiAccountReading) => void>()
export function onAccountRead(listener: (reading: NaiAccountReading) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 只共享主动查询的结果。计费前后读数仍由对应批次独立处理，不在这里结算或重试。 */
export async function readAccount(signal?: AbortSignal): Promise<NaiAccountReading> {
  const key = getSettings().naiToken.trim()
  const queryId = ++nextId
  const subscription = await getSubscription(signal)
  signal?.throwIfAborted()
  if (key !== getSettings().naiToken.trim()) {
    throw new Error('查询期间 NovelAI 账户已切换，请重新读取余额')
  }
  const reading = { ...subscription, queryId, observedAt: Date.now() }
  if (queryId > published) {
    published = queryId
    for (const listener of listeners) {
      listener(reading)
    }
  }
  return reading
}
