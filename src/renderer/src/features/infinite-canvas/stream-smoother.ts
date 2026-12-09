/**
 * 跨帧结转小数字符预算：起步 22 字/秒，常规上限 72 字/秒（积压超 180 字再平滑加速追赶），
 * 无论 60Hz / 120Hz / 144Hz 屏幕都能保持柔和、接近阅读节拍的流式吐字体验。
 */
export function releaseBudget(
  backlog: number,
  elapsedMs: number,
  credit: number,
  remainingMs?: number,
) {
  const base = Math.min(72, 22 + backlog * 0.32)
  const rate = Math.max(base, (backlog - 180) * 2.2)
  const earned = credit + (elapsedMs * rate) / 1000
  const budget =
    remainingMs === undefined
      ? earned
      : Math.max(earned, (backlog * elapsedMs) / Math.max(1, remainingMs + elapsedMs) + credit)
  const count =
    remainingMs !== undefined && remainingMs <= 0 ? backlog : Math.min(backlog, Math.floor(budget))
  return { count, credit: count === backlog ? 0 : budget - count }
}

// 按剩余字符数动态计算收尾时长（480ms～1400ms），避免收尾阶段突然飙快。
const FINISH_MIN_MS = 480
const FINISH_MAX_MS = 1400
const FINISH_MS_PER_CHAR = 14

export interface ReplyBuffer {
  push: (text: string) => void
  reset: () => void
  stop: () => void
  finish: (finalText: string) => Promise<void>
}

export function createReplyBuffer(
  append: (text: string) => void,
  onReset?: () => void,
): ReplyBuffer {
  let queue: string[] = []
  let offset = 0
  let frame: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let previous = 0
  let credit = 0
  let deadline: number | undefined
  let resolve: (() => void) | undefined
  let stopped = false
  let received = ''

  const reducedMotion = () =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  function stop() {
    stopped = true
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
      frame = undefined
    }
    clearTimeout(timer)
    timer = undefined
    queue = []
    offset = 0
    resolve?.()
    resolve = undefined
  }

  function release(count: number) {
    if (count > 0) {
      append(queue.slice(offset, offset + count).join(''))
    }
    offset += count
    if (offset >= queue.length) {
      queue = []
      offset = 0
    }
  }

  function tick(now: number) {
    frame = undefined
    const budget = releaseBudget(
      queue.length - offset,
      Math.max(0, now - previous),
      credit,
      deadline === undefined ? undefined : deadline - now,
    )
    credit = budget.credit
    previous = now
    release(budget.count)
    if (queue.length > offset) {
      frame = requestAnimationFrame(tick)
    } else if (deadline !== undefined) {
      stop()
    }
  }

  function push(text: string) {
    if (!text || stopped || deadline !== undefined) {
      return
    }
    received += text
    if (reducedMotion()) {
      append(text)
      return
    }
    for (const char of text) {
      queue.push(char)
    }
    if (frame === undefined) {
      previous = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }

  function reset() {
    if (frame !== undefined) {
      cancelAnimationFrame(frame)
      frame = undefined
    }
    clearTimeout(timer)
    timer = undefined
    queue = []
    offset = 0
    credit = 0
    received = ''
    onReset?.()
  }

  return {
    push,
    reset,
    stop,
    async finish(finalText: string) {
      if (finalText.startsWith(received)) {
        push(finalText.slice(received.length))
      } else {
        const trimmed = received.trim()
        if (trimmed && finalText.startsWith(trimmed)) {
          push(finalText.slice(trimmed.length))
        } else if (!received && finalText) {
          push(finalText)
        }
      }
      if (offset >= queue.length || stopped || reducedMotion()) {
        stop()
        return
      }
      const remaining = queue.length - offset
      const finishMs = Math.min(
        FINISH_MAX_MS,
        Math.max(FINISH_MIN_MS, remaining * FINISH_MS_PER_CHAR),
      )
      deadline = performance.now() + finishMs
      await new Promise<void>((done) => {
        resolve = done
        timer = setTimeout(() => {
          release(queue.length - offset)
          stop()
        }, finishMs)
      })
    },
  }
}
