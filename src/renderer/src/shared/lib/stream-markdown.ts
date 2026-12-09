import {
  renderMarkdown,
  renderMarkdownTail,
  type CanvasMention,
  type MarkdownTailResult,
} from './markdown'

const PRESERVED_STREAM_CLASSES = ['stream-caret', 'stream-fresh']

/** 原地协调 DOM 节点，保留文本选区、避免整树销毁重建导致的闪烁和动效丢失。 */
function patchNode(current: Node, next: Node) {
  if (current.nodeName !== next.nodeName) {
    current.parentNode?.replaceChild(next, current)
    return
  }
  if (current instanceof Text && next instanceof Text) {
    const value = next.data
    if (value.startsWith(current.data)) {
      if (value.length > current.length) {
        current.appendData(value.slice(current.length))
      }
    } else {
      let prefix = 0
      while (prefix < current.length && current.data[prefix] === value[prefix]) {
        prefix++
      }
      current.replaceData(prefix, current.length - prefix, value.slice(prefix))
    }
    return
  }
  if (current instanceof Element && next instanceof Element) {
    for (const name of PRESERVED_STREAM_CLASSES) {
      if (current.classList.contains(name)) {
        next.classList.add(name)
      }
    }
    for (const attr of current.getAttributeNames()) {
      if (!next.hasAttribute(attr)) {
        current.removeAttribute(attr)
      }
    }
    for (const attr of next.attributes) {
      if (current.getAttribute(attr.name) !== attr.value) {
        current.setAttribute(attr.name, attr.value)
      }
    }
    const existing = Array.from(current.childNodes)
    const wanted = Array.from(next.childNodes)
    for (const [index, node] of wanted.entries()) {
      if (existing[index]) {
        patchNode(existing[index], node)
      } else {
        current.appendChild(node)
      }
    }
    for (const child of existing.slice(wanted.length)) {
      current.removeChild(child)
    }
  }
}

export function createIncrementalMarkdown(root: HTMLElement) {
  let offset = 0
  let sealedCount = 0
  let previous = ''
  let previousMentionsKey = ''
  let caret: Element | undefined
  let appendable: MarkdownTailResult['appendable']
  const template = document.createElement('template')

  function mentionsKey(mentions?: CanvasMention[]) {
    return mentions?.length
      ? mentions.map((item) => `${item.id}:${item.title}:${item.label ?? ''}`).join('|')
      : ''
  }

  function patchBlocks(html: string, start: number, fresh: boolean): number {
    template.innerHTML = html
    let index = start
    for (const block of Array.from(template.content.children)) {
      const current = root.children[index++]
      if (current) {
        patchNode(current, block)
      } else {
        if (fresh) {
          block.classList.add('stream-fresh')
        }
        root.appendChild(block)
      }
    }
    return index
  }

  return (source: string, streaming: boolean, mentions?: CanvasMention[]) => {
    const nextMentionsKey = mentionsKey(mentions)
    if (!streaming || nextMentionsKey !== previousMentionsKey || !source.startsWith(previous)) {
      offset = 0
      sealedCount = 0
    } else if (appendable && caret) {
      const extra = source.slice(previous.length)
      const plain =
        appendable === 'text'
          ? /^[\p{L}\p{N}，。！？、 ]+$/u.test(extra) && (!mentions?.length || !/\d/.test(extra))
          : !extra.includes(appendable) && !/[\r\0]/.test(extra)
      if (plain) {
        if (caret.lastChild instanceof Text) {
          caret.lastChild.appendData(extra)
        } else {
          caret.append(document.createTextNode(extra))
        }
        previous = source
        return
      }
    }

    previous = source
    previousMentionsKey = nextMentionsKey
    let end: number
    if (streaming) {
      const part = renderMarkdownTail(source.slice(offset), mentions)
      appendable = part.appendable
      sealedCount = patchBlocks(part.sealed, sealedCount, false)
      offset += part.offset
      end = patchBlocks(part.tail, sealedCount, true)
    } else {
      appendable = undefined
      end = patchBlocks(renderMarkdown(source, mentions), 0, false)
    }

    while (root.children.length > end) {
      root.lastElementChild?.remove()
    }

    let target: Element | null = streaming ? root.lastElementChild : null
    while (target) {
      let child = target.lastChild
      while (child instanceof Text && !child.data.trim()) {
        child = child.previousSibling
      }
      if (!(child instanceof Element) || child.matches('br,hr,input')) {
        break
      }
      target = child
    }
    if (target !== caret) {
      caret?.classList.remove('stream-caret')
    }
    target?.classList.add('stream-caret')
    caret = target ?? undefined
  }
}
