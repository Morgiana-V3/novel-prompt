const metrics = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'wordSpacing',
  'textIndent',
  'textTransform',
  'whiteSpace',
  'overflowWrap',
  'wordBreak',
  'tabSize',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
] as const
let measure: HTMLTextAreaElement | undefined
const measured = new WeakMap<HTMLTextAreaElement, string>()

/** Measure away from the form: collapsing the live textarea resets its parent's scroll position. */
export function autoSize(el: HTMLTextAreaElement): void {
  if (!el.getClientRects().length || !el.offsetWidth) {
    return
  }
  const style = getComputedStyle(el)
  const borderX =
    style.boxSizing === 'border-box'
      ? (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0)
      : 0
  const parsedWidth = parseFloat(style.width)
  const innerWidth =
    Number.isFinite(parsedWidth) && parsedWidth > 0
      ? Math.max(0, parsedWidth - borderX)
      : el.clientWidth
  if (!innerWidth) {
    return
  }
  const key = JSON.stringify([
    el.value,
    el.placeholder,
    Math.round(innerWidth * 100),
    el.wrap,
    style.boxSizing,
    style.minHeight,
    style.maxHeight,
    ...metrics.map((property) => style[property]),
  ])
  if (measured.get(el) === key) {
    return
  }
  if (!measure?.isConnected) {
    measure = document.createElement('textarea')
    measure.tabIndex = -1
    measure.setAttribute('aria-hidden', 'true')
    measure.style.cssText =
      'position:fixed;left:-10000px;top:0;height:0;min-height:0;max-height:none;border:0;box-sizing:border-box;overflow:hidden;visibility:hidden;pointer-events:none;resize:none;'
    document.body.appendChild(measure)
  }
  for (const property of metrics) {
    measure.style[property] = style[property]
  }
  measure.style.width = `${innerWidth}px`
  measure.wrap = el.wrap
  measure.value = el.value
  measure.placeholder = el.placeholder
  const border =
    style.boxSizing === 'border-box'
      ? (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0)
      : 0
  const padding =
    style.boxSizing === 'content-box'
      ? (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0)
      : 0
  const maxHeight = style.maxHeight !== 'none' ? parseFloat(style.maxHeight) : Number.NaN
  const hasMaxHeight = Number.isFinite(maxHeight)
  const targetHeight = Math.ceil(measure.scrollHeight + border - padding)
  if (!hasMaxHeight) {
    // Uncapped autosize fields should grow to fit instead of spawning an internal scrollbar
    // that shrinks clientWidth and triggers a ResizeObserver ping-pong loop.
    el.style.overflowY = 'hidden'
    el.style.height = `${targetHeight}px`
    if (el.scrollHeight > el.clientHeight) {
      el.style.height = `${Math.ceil(el.scrollHeight + border - padding)}px`
    }
  } else {
    el.style.height = `${targetHeight}px`
    el.style.overflowY = targetHeight > maxHeight + 1 ? 'auto' : 'hidden'
  }
  measured.set(el, key)
}

const cleanup = new WeakMap<HTMLTextAreaElement, () => void>()
export const vAutosize = {
  mounted(el: HTMLTextAreaElement) {
    el.classList.add('autosize')
    const input = () => autoSize(el)
    let width = Math.round(el.offsetWidth)
    let frame = 0
    const observer = new ResizeObserver((entries) => {
      const inlineSize = entries[0]?.borderBoxSize?.[0]?.inlineSize
      const nextWidth = Math.round(inlineSize ?? el.offsetWidth)
      // Track border-box width so internal scrollbar visibility cannot re-trigger ResizeObserver.
      if (!nextWidth || nextWidth === width) {
        return
      }
      width = nextWidth
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(input)
    })
    el.addEventListener('input', input)
    observer.observe(el)
    autoSize(el)
    cleanup.set(el, () => {
      el.removeEventListener('input', input)
      observer.disconnect()
      cancelAnimationFrame(frame)
    })
  },
  updated: autoSize,
  unmounted(el: HTMLTextAreaElement) {
    cleanup.get(el)?.()
    cleanup.delete(el)
    measured.delete(el)
  },
}

export function resizeWithin(root?: HTMLElement | null): void {
  root?.querySelectorAll('textarea').forEach(autoSize)
}
