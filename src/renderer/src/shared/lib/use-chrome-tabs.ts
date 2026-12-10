import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const TAB_EASING = 'cubic-bezier(0.2, 0, 0, 1)'

export interface ChromeTabItem {
  id: string
  title: string
  badge?: string
}

export interface ChromeTabsOptions {
  /** 标签列表；宽度按标题自然长度计算，再在可用空间内按比例收缩。 */
  items: () => readonly ChromeTabItem[]
  tabClass: string
  maxWidth?: number
  minWidth?: number
  gap?: number
  addButtonWidth?: number
  /**
   * 轨道里不属于标签滚动区的固定占位（如前置按钮、+ 按钮、内边距）。
   * viewportRef 绑定在测量可用空间的外层槽位上，带底色的轨道按标签内容收缩。
   */
  reserved?: () => number
  paddingLeft?: number
  paddingRight?: number
  /** 标题以外的固定占位：左右内边距 + 图标/圆点 + 间距 + 关闭钮。 */
  chromeWidth?: number
  font?: string
  badgeFont?: string
}

export function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

let measureContext: CanvasRenderingContext2D | null | undefined
const measured = new Map<string, number>()

function textWidth(text: string, font: string): number {
  const key = font + '\u0000' + text
  const cached = measured.get(key)
  if (cached !== undefined) {
    return cached
  }
  measureContext ??= document.createElement('canvas').getContext('2d')
  if (!measureContext) {
    return text.length * 12
  }
  measureContext.font = font
  const width = Math.ceil(measureContext.measureText(text).width)
  if (measured.size > 500) {
    measured.clear()
  }
  measured.set(key, width)
  return width
}

/**
 * 「注水」分配：总宽放得下时每个标签用自然宽度（不超过 maxWidth）；放不下时求统一上限 cap，
 * 短标签保持原宽、长标签截到 cap，cap 不低于 minWidth——与 Chrome 一样所有标签始终可见。
 */
export function fitTabWidths(
  natural: number[],
  available: number,
  minWidth: number,
  maxWidth: number,
): number[] {
  const capped = natural.map((width) => Math.max(minWidth, Math.min(maxWidth, width)))
  const total = capped.reduce((sum, width) => sum + width, 0)
  if (total <= available || !capped.length) {
    return capped
  }
  const sorted = [...capped].sort((a, b) => a - b)
  let remaining = available
  let cap = minWidth
  for (let index = 0; index < sorted.length; index++) {
    const share = remaining / (sorted.length - index)
    if (sorted[index] > share) {
      cap = share
      break
    }
    remaining -= sorted[index]
  }
  cap = Math.max(minWidth, cap)
  return capped.map((width) => Math.min(width, cap))
}

export function useChromeTabs(options: ChromeTabsOptions) {
  const maxWidth = options.maxWidth ?? 180
  const minWidth = options.minWidth ?? 34
  const gap = options.gap ?? 2
  const addButtonWidth = options.addButtonWidth ?? 24
  const paddingLeft = options.paddingLeft ?? 8
  const paddingRight = options.paddingRight ?? 3
  const chromeWidth = options.chromeWidth ?? 44
  const font = options.font ?? '600 12px system-ui, sans-serif'
  const badgeFont = options.badgeFont ?? '500 10px system-ui, sans-serif'

  const viewportRef = ref<HTMLElement>()
  const viewportWidth = ref(0)
  const reservedWidth = ref(0)
  // 关闭非末尾标签后冻结剩余标签宽度，直到指针离开标签栏，便于在原地连续点 ×。
  const frozen = ref<Map<string, number> | null>(null)
  let observer: ResizeObserver | undefined

  function measureReserved() {
    if (options.reserved) {
      reservedWidth.value = Math.max(0, options.reserved())
    }
  }

  const idealWidths = computed(() => {
    const items = options.items()
    const natural = items.map((item) => {
      const badgeExtra = item.badge ? textWidth(item.badge, badgeFont) + 8 : 0
      return textWidth(item.title, font) + chromeWidth + badgeExtra
    })
    const fixed = options.reserved ? reservedWidth.value : addButtonWidth + gap
    const available = viewportWidth.value
      ? Math.max(0, viewportWidth.value - fixed - gap * Math.max(0, items.length - 1))
      : Number.POSITIVE_INFINITY
    const widths = fitTabWidths(natural, available, minWidth, maxWidth)
    return new Map(items.map((item, index) => [item.id, Math.round(widths[index] * 100) / 100]))
  })

  function widthOf(id: string): number {
    return frozen.value?.get(id) ?? idealWidths.value.get(id) ?? maxWidth
  }

  function unfreeze() {
    frozen.value = null
  }

  function prepareClose(id: string) {
    const items = options.items()
    const index = items.findIndex((item) => item.id === id)
    if (index < 0 || index === items.length - 1) {
      frozen.value = null
      return
    }
    const next = new Map(items.map((item) => [item.id, widthOf(item.id)]))
    // 下一个标签接替被关标签的宽度，它的 × 正好滑到指针下方。
    next.set(items[index + 1].id, widthOf(id))
    next.delete(id)
    frozen.value = next
  }

  watch(
    () => options.items().length,
    (count, previous) => {
      if (count > previous) {
        frozen.value = null
      }
    },
  )

  function onTabEnter(element: Element, done: () => void) {
    const node = element as HTMLElement
    if (!node.classList.contains(options.tabClass) || prefersReducedMotion()) {
      done()
      return
    }
    const targetWidth = widthOf(node.dataset.tabId ?? '')
    node.style.overflow = 'hidden'
    node
      .animate(
        [
          {
            width: '0px',
            minWidth: '0px',
            paddingLeft: '0px',
            paddingRight: '0px',
            marginRight: `-${gap}px`,
            opacity: 0,
          },
          {
            width: `${targetWidth}px`,
            minWidth: '0px',
            paddingLeft: `${paddingLeft}px`,
            paddingRight: `${paddingRight}px`,
            marginRight: '0px',
            opacity: 1,
          },
        ],
        { duration: 200, easing: TAB_EASING },
      )
      .finished.then(
        () => {
          node.style.overflow = ''
          done()
        },
        () => {
          node.style.overflow = ''
          done()
        },
      )
  }

  function onTabLeave(element: Element, done: () => void) {
    const node = element as HTMLElement
    if (!node.classList.contains(options.tabClass) || prefersReducedMotion()) {
      done()
      return
    }
    const width = node.getBoundingClientRect().width
    node.classList.add('leaving')
    node
      .animate(
        [
          {
            width: `${width}px`,
            minWidth: '0px',
            paddingLeft: `${paddingLeft}px`,
            paddingRight: `${paddingRight}px`,
            marginRight: '0px',
            opacity: 1,
          },
          {
            width: '0px',
            minWidth: '0px',
            paddingLeft: '0px',
            paddingRight: '0px',
            marginRight: `-${gap}px`,
            opacity: 0,
          },
        ],
        { duration: 170, easing: TAB_EASING, fill: 'forwards' },
      )
      .finished.then(done, done)
  }

  onMounted(() => {
    const el = viewportRef.value
    if (!el) {
      return
    }
    viewportWidth.value = el.clientWidth
    measureReserved()
    nextTick(measureReserved).catch(() => {})
    observer = new ResizeObserver(([entry]) => {
      viewportWidth.value = entry.contentRect.width
      measureReserved()
      frozen.value = null
    })
    observer.observe(el)
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
  })

  return {
    viewportRef,
    widthOf,
    unfreeze,
    prepareClose,
    onTabEnter,
    onTabLeave,
  }
}
