import MarkdownIt from 'markdown-it'
import { isWebUrl } from '../../../../shared/web-url'

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: false, typographer: false })
markdown.validateLink = isWebUrl
// AI responses should not silently load remote images or tracking URLs.
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content)
export interface CanvasMention {
  id: number
  title: string
  label?: string
}

const MENTION_PATTERN =
  /(?:(?:图片|节点|操作卡|生图|局部重绘|扩图|增强|放大|底图|参考图)\s*#(\d+)|(?:图片|节点|操作卡|生图|局部重绘|扩图|增强|放大)\s*(\d+)(?!\s*(?:px|%|×|x|张|步|轮|次|秒|倍))|(?<![\w#])#(\d+)\b|「([^」\n]+)」)/gu

function resolveCanvasMention(
  mentions: CanvasMention[],
  rawId?: string,
  rawName?: string,
): CanvasMention | undefined {
  if (rawId) {
    const id = Number(rawId)
    return mentions.find((item) => item.id === id)
  }
  const name = rawName?.trim()
  if (!name) {
    return undefined
  }
  const byExact = mentions.filter((item) => item.title === name || item.label === name)
  if (byExact.length === 1) {
    return byExact[0]
  }
  const idMatch =
    /^(?:(?:图片|节点|操作卡|生图|局部重绘|扩图|增强|放大|底图|参考图)\s*#?|#)(\d+)$/.exec(name)
  if (idMatch) {
    const id = Number(idMatch[1])
    return mentions.find((item) => item.id === id)
  }
  return undefined
}

markdown.core.ruler.after('inline', 'canvas-mentions', (state) => {
  const mentions = (state.env as { mentions?: CanvasMention[] } | undefined)?.mentions
  if (!mentions?.length) {
    return
  }
  for (const block of state.tokens) {
    if (!block.children) {
      continue
    }
    let inLink = false
    block.children = block.children.flatMap((token) => {
      if (token.type === 'link_open') {
        inLink = true
      }
      if (token.type === 'link_close') {
        inLink = false
      }
      if (inLink || (token.type !== 'text' && token.type !== 'code_inline')) {
        return [token]
      }
      const makeMentionToken = (ref: CanvasMention, display: string) => {
        const next = new state.Token('canvas_mention', '', 0)
        next.meta = { ref, display }
        return next
      }
      if (token.type === 'code_inline') {
        const ref = resolveCanvasMention(mentions, undefined, token.content)
        return ref ? [makeMentionToken(ref, ref.title)] : [token]
      }
      const result: typeof block.children = []
      let offset = 0
      for (const match of token.content.matchAll(MENTION_PATTERN)) {
        const idText = match[1] ?? match[2] ?? match[3]
        const ref = resolveCanvasMention(mentions, idText, match[4])
        if (!ref) {
          continue
        }
        if (match.index > offset) {
          const before = new state.Token('text', '', 0)
          before.content = token.content.slice(offset, match.index)
          result.push(before)
        }
        result.push(makeMentionToken(ref, ref.title))
        offset = match.index + match[0].length
      }
      if (!offset) {
        return [token]
      }
      if (offset < token.content.length) {
        const after = new state.Token('text', '', 0)
        after.content = token.content.slice(offset)
        result.push(after)
      }
      return result
    })
  }
})

markdown.renderer.rules.canvas_mention = (tokens, index) => {
  const meta = tokens[index].meta as { ref: CanvasMention; display: string }
  const esc = markdown.utils.escapeHtml
  return (
    `<button type="button" class="canvas-mention" data-node-id="${meta.ref.id}" title="在画布中定位 ${esc(meta.ref.title)}">` +
    esc(meta.display) +
    '</button>'
  )
}

export function renderMarkdown(text: string, mentions?: CanvasMention[]): string {
  return markdown.render(text, { mentions })
}

export interface MarkdownTailResult {
  sealed: string
  tail: string
  offset: number
  appendable?: 'text' | '`' | '~'
}

/**
 * 仅重算最后一个未封口的顶层块（含列表、表格或未闭合代码块），
 * 前面已稳定的顶层块直接封存，避免流式输出时每帧全量重绘。
 */
export function renderMarkdownTail(source: string, mentions?: CanvasMention[]): MarkdownTailResult {
  const env = { mentions }
  const tokens = markdown.parse(source, env)
  let last = -1
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (tokens[i].level === 0 && tokens[i].map) {
      last = i
      break
    }
  }
  const line = last >= 0 ? (tokens[last].map?.[0] ?? 0) : 0
  const lines = /\r\n|\n|\r/g
  for (let i = 0; i < line; i++) {
    lines.exec(source)
  }
  const offset = lines.lastIndex
  const tail = source.slice(offset)
  const block = last >= 0 ? tokens[last] : undefined
  let appendable: 'text' | '`' | '~' | undefined
  if (
    block?.type === 'paragraph_open' &&
    /^[\p{L}\p{N}，。！？、 ]+$/u.test(tail) &&
    (!mentions?.length || !/\d/.test(tail))
  ) {
    appendable = 'text'
  } else if (block?.type === 'fence' && tail.startsWith(block.markup) && tail.includes('\n')) {
    const code = tail.slice(tail.indexOf('\n') + 1)
    if (block.content === code || block.content === code + '\n') {
      block.content = code
      appendable = block.markup[0] === '~' ? '~' : '`'
    }
  }
  const render = (parts: typeof tokens) => markdown.renderer.render(parts, markdown.options, env)
  const split = Math.max(0, last)
  return {
    sealed: render(tokens.slice(0, split)),
    tail: render(tokens.slice(split)),
    offset,
    appendable,
  }
}

export interface MarkdownOptions {
  localLinks?: boolean
  resolveImage?: (path: string) => string | null
}

export function renderDocumentMarkdown(text: string, options: MarkdownOptions): string {
  const document = new MarkdownIt({
    html: false,
    breaks: false,
    linkify: false,
    typographer: false,
  })
  document.validateLink = (url) =>
    isWebUrl(url) ||
    (!!options.localLinks && !/^[a-z][a-z0-9+.-]*:|^[/\\]|[\\\x00-\x1f]/i.test(url))
  document.renderer.rules.image = (tokens, index) => {
    const token = tokens[index]
    const url = options.resolveImage?.(String(token.attrGet('src') ?? ''))
    const alt = document.utils.escapeHtml(token.content)
    return url
      ? `<img src="${document.utils.escapeHtml(url)}" alt="${alt}" />`
      : `<span>${alt || '图片未包含在 Skill 中'}</span>`
  }
  const headings = new Map<string, number>()
  document.renderer.rules.heading_open = (tokens, index, renderOptions, environment, renderer) => {
    const base =
      (tokens[index + 1]?.content ?? '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, '')
        .trim()
        .replace(/\s+/g, '-') || 'section'
    const count = headings.get(base) ?? 0
    headings.set(base, count + 1)
    tokens[index].attrSet('id', count ? `${base}-${count}` : base)
    return renderer.renderToken(tokens, index, renderOptions)
  }
  return document.render(text)
}
