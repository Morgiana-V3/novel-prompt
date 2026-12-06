import { computed, ref, watch, type Ref } from 'vue'

export function thumbnailUrl(original: string, size: number, revision?: number) {
  if (!original.startsWith('np-img://')) {
    return original
  }
  const url = new URL(original)
  url.searchParams.set('thumb', String(size))
  if (revision !== undefined) {
    url.searchParams.set('v', String(revision))
  }
  return url.href
}

interface GridLayout {
  minWidth: number
  columnGap: number
  rowGap: number
  cardHeight: (width: number) => number
}

/** Both axes use the same index window. Only the inner track carries spacer padding. */
export function useVirtualImages(
  viewport: Ref<HTMLElement | undefined>,
  count: () => number,
  layout: GridLayout | { itemWidth: number; gap: number },
) {
  const width = ref(0)
  const height = ref(0)
  const offset = ref(0)
  const horizontal = 'itemWidth' in layout
  function readScroll() {
    offset.value = (horizontal ? viewport.value?.scrollLeft : viewport.value?.scrollTop) ?? 0
  }
  watch(
    viewport,
    (element, _, onCleanup) => {
      readScroll()
      if (!element) {
        return
      }
      const observer = new ResizeObserver(([entry]) => {
        width.value = entry.contentRect.width
        height.value = entry.contentRect.height
        readScroll()
      })
      observer.observe(element)
      element.addEventListener('scroll', readScroll, { passive: true })
      onCleanup(() => {
        observer.disconnect()
        element.removeEventListener('scroll', readScroll)
      })
    },
    { flush: 'post' },
  )

  const columns = computed(() =>
    horizontal
      ? 1
      : Math.max(
          1,
          Math.floor((width.value + layout.columnGap) / (layout.minWidth + layout.columnGap)),
        ),
  )
  const itemSize = computed(() => {
    if (horizontal) {
      return layout.itemWidth
    }
    const cardWidth = (width.value - (columns.value - 1) * layout.columnGap) / columns.value
    return Math.ceil(layout.cardHeight(cardWidth))
  })
  const stride = computed(() => itemSize.value + (horizontal ? layout.gap : layout.rowGap))
  const extent = computed(() => (horizontal ? width.value : height.value))
  const rows = computed(() => Math.ceil(count() / columns.value))
  const overscan = horizontal ? 3 : 2
  const first = computed(() =>
    Math.min(rows.value, Math.max(0, Math.floor(offset.value / stride.value) - overscan)),
  )
  const last = computed(() =>
    Math.min(rows.value, Math.ceil((offset.value + extent.value) / stride.value) + overscan),
  )
  const start = computed(() => first.value * columns.value)
  const end = computed(() => last.value * columns.value)
  const trackStyle = computed(() => {
    const before = `${first.value * stride.value}px`
    const after = `${(rows.value - last.value) * stride.value}px`
    if (horizontal) {
      return { paddingInlineStart: before, paddingInlineEnd: after }
    }
    return {
      paddingTop: before,
      paddingBottom: after,
      gridTemplateColumns: `repeat(${columns.value}, minmax(0, 1fr))`,
      gridAutoRows: `${itemSize.value}px`,
    }
  })
  function reveal(index: number, align: 'nearest' | 'center' = 'nearest') {
    const element = viewport.value
    if (!element || !extent.value || index < 0 || index >= count()) {
      return
    }
    readScroll()
    const leading = Math.floor(index / columns.value) * stride.value
    const trailing = leading + itemSize.value
    const target =
      align === 'center'
        ? (leading + trailing - extent.value) / 2
        : Math.min(leading, Math.max(offset.value, trailing - extent.value))
    if (horizontal) {
      element.scrollLeft = target
    } else {
      element.scrollTop = target
    }
    readScroll()
  }
  return { columns, start, end, trackStyle, extent, reveal }
}
