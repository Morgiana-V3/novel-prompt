import { computed } from 'vue'
import { refreshSubscription, useAccountDisplay } from '../generation/public'

export { refreshSubscription as refreshCanvasSubscription }

export function useCanvasSubscription() {
  const { state: canvasSubscriptionState, balance, lastUpdate } = useAccountDisplay()
  const freePercent = computed(() => canvasSubscriptionState.subscription?.usagePercent)

  const tooltip = computed(() => {
    const account = canvasSubscriptionState.subscription
    if (!account) {
      return canvasSubscriptionState.error
        ? `余额读取失败：${canvasSubscriptionState.error}（点击重试）`
        : '点击刷新 Anlas 与免费额度'
    }
    const parts: string[] = []
    if (account.tier === 3) {
      parts.push('Opus 会员')
    } else if (account.tier !== undefined) {
      parts.push(`会员等级 ${account.tier}`)
    }
    if (balance.value !== null) {
      parts.push(`Anlas：${balance.value.toLocaleString()}`)
    }
    if (account.usagePercent !== undefined) {
      parts.push(`V5 免费额度：${account.usagePercent}%`)
    }
    if (account.usageNextSeconds) {
      const duration =
        account.usageNextSeconds >= 3600
          ? `${(account.usageNextSeconds / 3600).toFixed(1)} 小时`
          : `${Math.ceil(account.usageNextSeconds / 60)} 分钟`
      parts.push(`约 ${duration}后恢复 1%`)
    }
    if (lastUpdate.value) {
      parts.push(lastUpdate.value)
    }
    if (canvasSubscriptionState.error) {
      parts.push('刷新失败，当前为上次查询的余额')
    }
    parts.push('点击刷新')
    return parts.join('\n')
  })

  return {
    state: canvasSubscriptionState,
    balance,
    freePercent,
    tooltip,
    refresh: refreshSubscription,
  }
}
