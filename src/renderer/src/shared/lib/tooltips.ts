/** One delegated tooltip for existing title hints, including disabled buttons and teleported dialogs. */
export function installTooltips(): () => void {
  const tip = document.createElement('div')
  tip.id = 'app-tooltip'
  tip.className = 'app-tooltip'
  tip.setAttribute('role', 'tooltip')
  tip.setAttribute('popover', 'manual')
  let target: HTMLElement | null = null
  let timer = 0
  let temporaryLabel = false
  const titles = new Map<HTMLElement, string>()
  let measuredAnchor = false
  const anchorResize = new ResizeObserver((entries) => {
    const entry = entries.find((item) => item.target === target)
    if (entry) {
      if (measuredAnchor || !entry.target.getClientRects().length) {
        hide()
      }
      measuredAnchor = true
    }
  })
  function visibleText(element: HTMLElement): string {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let text = ''
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent) {
        continue
      }
      let hidden = false
      for (let cur: HTMLElement | null = parent; cur; cur = cur.parentElement) {
        if (cur.classList.contains('sr-only')) {
          hidden = true
          break
        }
        const style = getComputedStyle(cur)
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          parseFloat(style.opacity) === 0 ||
          (style.overflow === 'hidden' &&
            (cur.getBoundingClientRect().width < 1 || cur.getBoundingClientRect().height < 1))
        ) {
          hidden = true
          break
        }
        if (cur === element) {
          break
        }
      }
      if (!hidden) {
        text += node.nodeValue ?? ''
      }
    }
    return text.replace(/\s+/g, ' ').trim()
  }
  function isClipped(element: HTMLElement): boolean {
    const check = (el: HTMLElement) => {
      const style = getComputedStyle(el)
      const clipX = style.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1
      const clipY = style.overflowY !== 'visible' && el.scrollHeight > el.clientHeight + 1
      return clipX || clipY
    }
    if (check(element)) {
      return true
    }
    for (const child of element.querySelectorAll<HTMLElement>('*')) {
      if (child.textContent?.trim() && check(child)) {
        return true
      }
    }
    return false
  }
  function isRedundant(element: HTMLElement, label: string): boolean {
    const normalized = label.replace(/\s+/g, ' ').trim()
    if (!normalized) {
      return true
    }
    const visible = visibleText(element)
    return !!visible && visible === normalized && !isClipped(element)
  }
  function hide() {
    clearTimeout(timer)
    anchorResize.disconnect()
    document.removeEventListener('scroll', hide, true)
    window.removeEventListener('resize', hide)
    if (tip.matches(':popover-open')) {
      tip.hidePopover()
    }
    tip.style.left = ''
    tip.style.top = ''
    tip.remove()
    if (target) {
      const ids = (target.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter((id) => id && id !== tip.id)
      if (ids.length) {
        target.setAttribute('aria-describedby', ids.join(' '))
      } else {
        target.removeAttribute('aria-describedby')
      }
    }
  }
  const observer = new MutationObserver((records) => {
    if (!target?.isConnected) {
      reset()
      return
    }
    for (const record of records) {
      if (Array.from(record.removedNodes).some((node) => node.contains(target))) {
        reset()
        return
      }
      const element = record.target
      if (record.type !== 'attributes' || !(element instanceof HTMLElement)) {
        continue
      }
      const value = element.getAttribute('title')
      if (value !== null) {
        titles.set(element, value)
        element.removeAttribute('title')
      }
    }
    const label = titles.get(target) ?? ''
    if (tip.isConnected && tip.textContent !== label) {
      if (isRedundant(target, label)) {
        hide()
        return
      }
      tip.textContent = label
      place()
    }
  })
  function reset() {
    hide()
    observer.disconnect()
    for (const [element, title] of titles) {
      if (!element.hasAttribute('title')) {
        element.setAttribute('title', title)
      }
    }
    if (temporaryLabel) {
      target?.removeAttribute('aria-label')
    }
    titles.clear()
    target = null
    temporaryLabel = false
  }
  function place() {
    if (!target?.isConnected || !target.getClientRects().length) {
      reset()
      return
    }
    const anchor = target.getBoundingClientRect()
    if (anchor.bottom < 0 || anchor.top > innerHeight) {
      reset()
      return
    }
    // Reset to origin before measuring so a previous right-edge position cannot squish width.
    tip.style.left = '0px'
    tip.style.top = '0px'
    const box = tip.getBoundingClientRect()
    const left = Math.max(
      12,
      Math.min(anchor.left + (anchor.width - box.width) / 2, innerWidth - box.width - 12),
    )
    const below = anchor.bottom + 7
    const fitsBelow = below + box.height <= innerHeight - 12
    const top = fitsBelow ? below : Math.max(12, anchor.top - box.height - 7)
    const roundedLeft = Math.round(left)
    const innerWidthBox = Math.max(18, box.width - tip.clientLeft * 2)
    const arrowX = Math.round(
      Math.max(
        9,
        Math.min(anchor.left + anchor.width / 2 - roundedLeft - tip.clientLeft, innerWidthBox - 9),
      ),
    )
    tip.dataset.side = fitsBelow ? 'bottom' : 'top'
    tip.style.setProperty('--tooltip-arrow-x', `${arrowX}px`)
    tip.style.left = `${roundedLeft}px`
    tip.style.top = `${Math.round(top)}px`
  }
  function find(node: EventTarget | null): HTMLElement | null {
    for (
      let element = node instanceof Element ? node : null;
      element;
      element = element.parentElement
    ) {
      if (
        element instanceof HTMLElement &&
        (titles.get(element) ?? element.getAttribute('title'))?.trim()
      ) {
        return element
      }
    }
    return null
  }
  function begin(element: HTMLElement | null, delay: number) {
    if (element === target) {
      return
    }
    reset()
    if (!element) {
      return
    }
    target = element
    // Suppress ancestor titles too; otherwise the browser displays a second, native tooltip.
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      const text = node.getAttribute('title')
      if (text !== null) {
        titles.set(node, text)
        node.removeAttribute('title')
      }
      // Observe the anchor's parent chain so removing any ancestor dismisses the tip.
      observer.observe(node, { childList: true, attributeFilter: ['title'] })
    }
    if (
      !element.hasAttribute('aria-label') &&
      !element.textContent?.trim() &&
      element.matches('button, a, input')
    ) {
      element.setAttribute('aria-label', titles.get(element) ?? '')
      temporaryLabel = true
    }
    document.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    timer = window.setTimeout(() => {
      if (!target?.isConnected || !target.getClientRects().length || target.closest('[inert]')) {
        reset()
        return
      }
      const label = titles.get(target) ?? ''
      if (isRedundant(target, label)) {
        return
      }
      tip.textContent = label
      ;(target.closest('dialog') ?? document.body).appendChild(tip)
      tip.style.left = '0px'
      tip.style.top = '0px'
      tip.showPopover()
      const described = target.getAttribute('aria-describedby')
      target.setAttribute('aria-describedby', [described, tip.id].filter(Boolean).join(' '))
      place()
      if (target) {
        measuredAnchor = false
        anchorResize.observe(target)
      }
    }, delay)
  }
  const over = (pointerEvent: PointerEvent) => {
    if (pointerEvent.pointerType !== 'touch') {
      begin(find(pointerEvent.target), 450)
    }
  }
  const out = (pointerEvent: PointerEvent) => {
    if (
      target &&
      !(pointerEvent.relatedTarget instanceof Node && target.contains(pointerEvent.relatedTarget))
    ) {
      reset()
    }
  }
  const focus = (event2: FocusEvent) => {
    if ((event2.target as HTMLElement)?.matches(':focus-visible')) {
      begin(find(event2.target), 200)
    }
  }
  const blur = (event2: FocusEvent) => {
    if (target?.contains(event2.target as Node)) {
      reset()
    }
  }
  const key = () => hide()
  document.addEventListener('pointerover', over, true)
  document.addEventListener('pointerout', out, true)
  document.addEventListener('focusin', focus, true)
  document.addEventListener('focusout', blur, true)
  document.addEventListener('pointerdown', hide, true)
  document.addEventListener('keydown', key, true)
  window.addEventListener('blur', reset)
  return () => {
    reset()
    document.removeEventListener('pointerover', over, true)
    document.removeEventListener('pointerout', out, true)
    document.removeEventListener('focusin', focus, true)
    document.removeEventListener('focusout', blur, true)
    document.removeEventListener('pointerdown', hide, true)
    document.removeEventListener('keydown', key, true)
    window.removeEventListener('blur', reset)
  }
}
