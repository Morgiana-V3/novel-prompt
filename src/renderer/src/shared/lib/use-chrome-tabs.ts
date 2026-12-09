import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const TAB_EASING = 'cubic-bezier(0.2, 0, 0, 1)'

export interface ChromeTabsOptions {
  count: () => number
  tabClass: string
  maxWidth?: number
  minWidth?: number
  gap?: number
  addButtonWidth?: number
  paddingLeft?: number
  paddingRight?: number
}

export function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function useChromeTabs(options: ChromeTabsOptions) {
  const maxWidth = options.maxWidth ?? 168
  const minWidth = options.minWidth ?? 44
  const gap = options.gap ?? 2
  const addButtonWidth = options.addButtonWidth ?? 24
  const paddingLeft = options.paddingLeft ?? 8
  const paddingRight = options.paddingRight ?? 3

  const viewportRef = ref<HTMLElement>()
  const viewportWidth = ref(0)
  const frozenWidth = ref<number | null>(null)
  let observer: ResizeObserver | undefined

  const idealTabWidth = computed(() => {
    const count = Math.max(1, options.count())
    if (!viewportWidth.value) {
      return maxWidth
    }
    const available = Math.max(0, viewportWidth.value - addButtonWidth - gap)
    const perTab = (available - gap * (count - 1)) / count
    return Math.max(minWidth, Math.min(maxWidth, perTab))
  })

  const tabWidth = computed(() => frozenWidth.value ?? idealTabWidth.value)

  function unfreeze() {
    frozenWidth.value = null
  }

  function prepareClose(index: number) {
    const count = options.count()
    if (index >= 0 && index < count - 1) {
      frozenWidth.value = tabWidth.value
    } else {
      frozenWidth.value = null
    }
  }

  watch(options.count, (next, prev) => {
    if (next > prev) {
      frozenWidth.value = null
    }
  })

  function onTabEnter(element: Element, done: () => void) {
    const node = element as HTMLElement
    if (!node.classList.contains(options.tabClass) || prefersReducedMotion()) {
      done()
      return
    }
    const targetWidth = Math.round(tabWidth.value * 100) / 100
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
    observer = new ResizeObserver(([entry]) => {
      viewportWidth.value = entry.contentRect.width
      if (frozenWidth.value !== null && idealTabWidth.value < frozenWidth.value) {
        frozenWidth.value = null
      }
    })
    observer.observe(el)
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
  })

  return {
    viewportRef,
    tabWidth,
    unfreeze,
    prepareClose,
    onTabEnter,
    onTabLeave,
  }
}
