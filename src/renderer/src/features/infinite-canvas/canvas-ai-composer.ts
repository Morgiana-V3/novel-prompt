import type { CanvasAiAttachment, CanvasAiNodeReference } from '@shared/canvas-ai'
import { ICONS, type IconName } from '../../shared/ui/icons'
import type { CanvasChatReference, CanvasDraftPart } from './canvas-ai-chat'

export interface InlineChipMeta {
  label: string
  icon: IconName
  previewUrl?: string
  missing?: boolean
  canPinToCanvas?: boolean
}

export interface InlineTriggerMatch {
  kind: 'mention' | 'skill-slash'
  query: string
  node: Text
  start: number
  end: number
}

const SVG_NS = 'http://www.w3.org/2000/svg'

export function referenceKey(reference: CanvasAiNodeReference) {
  return JSON.stringify([reference.id, reference.outputId, reference.sourceId])
}

function createSvgIcon(name: IconName, size: number, strokeWidth = '1.9'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', strokeWidth)
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = ICONS[name]
  return svg
}

export function createInlineChipElement(
  part: Exclude<CanvasDraftPart, { kind: 'text' }>,
  meta: InlineChipMeta,
): HTMLSpanElement {
  const chip = document.createElement('span')
  let kindClass = 'is-ref'
  if (part.kind === 'skill') {
    kindClass = 'is-skill'
  } else if (part.kind === 'file') {
    kindClass = 'is-file'
  }
  chip.className = `ai-inline-chip ${kindClass}${meta.missing ? ' is-missing' : ''}`
  chip.contentEditable = 'false'
  chip.dataset.chipKind = part.kind
  if (meta.previewUrl) {
    chip.dataset.previewUrl = meta.previewUrl
  }
  if (part.kind === 'ref') {
    chip.dataset.refJson = JSON.stringify(part.reference)
    chip.dataset.refKey = referenceKey(part.reference)
    chip.dataset.refId = String(part.reference.id)
    chip.dataset.chipLabel = meta.label
  } else if (part.kind === 'skill') {
    chip.dataset.skillId = part.skillId
    chip.dataset.skillName = part.name
    chip.dataset.chipLabel = meta.label
  } else {
    chip.dataset.fileJson = JSON.stringify(part.attachment)
    chip.dataset.chipLabel = meta.label
    if (meta.canPinToCanvas) {
      chip.dataset.canPin = '1'
    }
  }

  const lead = document.createElement('span')
  lead.className = 'ai-inline-chip-lead'

  const iconWrap = document.createElement('span')
  iconWrap.className = 'ai-inline-chip-icon'
  iconWrap.appendChild(createSvgIcon(meta.icon, 14))
  lead.appendChild(iconWrap)

  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'ai-inline-chip-remove'
  remove.dataset.chipRemove = '1'
  remove.tabIndex = -1
  remove.setAttribute('aria-label', `移除 ${meta.label}`)
  remove.appendChild(createSvgIcon('x', 10, '2.4'))
  lead.appendChild(remove)

  chip.appendChild(lead)

  const label = document.createElement('span')
  label.className = 'ai-inline-chip-label'
  label.textContent = meta.missing ? `${meta.label}（已移除）` : meta.label
  chip.appendChild(label)

  return chip
}

function appendTextPart(parts: CanvasDraftPart[], raw: string) {
  const text = raw.replace(/\u200B/gu, '')
  if (!text) {
    return
  }
  const previous = parts[parts.length - 1]
  if (previous?.kind === 'text') {
    previous.text += text
  } else {
    parts.push({ kind: 'text', text })
  }
}

function collectParts(node: Node, parts: CanvasDraftPart[]) {
  if (node.nodeType === Node.TEXT_NODE) {
    appendTextPart(parts, node.textContent ?? '')
    return
  }
  if (!(node instanceof HTMLElement)) {
    return
  }
  if (node.dataset.chipKind === 'ref' && node.dataset.refJson) {
    try {
      const reference = JSON.parse(node.dataset.refJson) as CanvasChatReference
      parts.push({ kind: 'ref', reference })
    } catch {
      // Ignore malformed chip payload.
    }
    return
  }
  if (node.dataset.chipKind === 'skill' && node.dataset.skillId) {
    parts.push({
      kind: 'skill',
      skillId: node.dataset.skillId,
      name: node.dataset.skillName ?? '',
    })
    return
  }
  if (node.dataset.chipKind === 'file' && node.dataset.fileJson) {
    try {
      const attachment = JSON.parse(node.dataset.fileJson) as CanvasAiAttachment
      parts.push({ kind: 'file', attachment })
    } catch {
      // Ignore malformed chip payload.
    }
    return
  }
  if (node.tagName === 'BR') {
    appendTextPart(parts, '\n')
    return
  }
  const isBlock = node.tagName === 'DIV' || node.tagName === 'P'
  if (isBlock && parts.length > 0) {
    const previous = parts[parts.length - 1]
    if (previous.kind !== 'text' || !previous.text.endsWith('\n')) {
      appendTextPart(parts, '\n')
    }
  }
  for (const child of Array.from(node.childNodes)) {
    collectParts(child, parts)
  }
}

export function readPartsFromEditor(root: HTMLElement): CanvasDraftPart[] {
  const parts: CanvasDraftPart[] = []
  for (const child of Array.from(root.childNodes)) {
    collectParts(child, parts)
  }
  if (parts.length === 1 && parts[0].kind === 'text' && parts[0].text === '\n') {
    return []
  }
  return parts
}

export function serializeDraftParts(parts: CanvasDraftPart[]): string {
  const chunks: string[] = []
  for (const part of parts) {
    if (part.kind === 'text') {
      chunks.push(part.text)
    } else if (part.kind === 'ref') {
      chunks.push(`@${part.reference.title}`)
    } else if (part.kind === 'skill') {
      chunks.push(`/${part.name}`)
    } else {
      chunks.push(`[${part.attachment.label}]`)
    }
  }
  return chunks.join('')
}

export function renderPartsToEditor(
  root: HTMLElement,
  parts: CanvasDraftPart[],
  resolveMeta: (part: Exclude<CanvasDraftPart, { kind: 'text' }>) => InlineChipMeta,
) {
  root.replaceChildren()
  for (const part of parts) {
    if (part.kind === 'text') {
      if (part.text) {
        root.appendChild(document.createTextNode(part.text))
      }
    } else {
      root.appendChild(createInlineChipElement(part, resolveMeta(part)))
    }
  }
}

export function placeCaretAfter(node: Node) {
  const selection = window.getSelection()
  if (!selection) {
    return
  }
  const range = document.createRange()
  range.setStartAfter(node)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

export function placeCaretAtEnd(root: HTMLElement) {
  const selection = window.getSelection()
  if (!selection) {
    return
  }
  const range = document.createRange()
  range.selectNodeContents(root)
  range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
}

export function captureEditorRange(root: HTMLElement): Range | null {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount) {
    return null
  }
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null
  }
  return range.cloneRange()
}

export function detectInlineTrigger(root: HTMLElement): InlineTriggerMatch | null {
  const selection = window.getSelection()
  if (!selection || !selection.rangeCount || !selection.isCollapsed) {
    return null
  }
  const range = selection.getRangeAt(0)
  const container = range.startContainer
  if (!root.contains(container) || container.nodeType !== Node.TEXT_NODE) {
    return null
  }
  const textNode = container as Text
  const end = range.startOffset
  const prefix = textNode.data.slice(0, end)
  const slash = prefix.match(/(?:^|\s)[/／]([^/／\s\n]{0,48})$/u)
  const mention = prefix.match(/(?:^|[^A-Za-z0-9_.%+@-])[@＠]([^@＠\n]{0,64})$/u)
  const useSlash = slash && (!mention || slash[1].length < mention[1].length)
  const match = useSlash ? slash : mention
  if (!match) {
    return null
  }
  const query = match[1]
  return {
    kind: useSlash ? 'skill-slash' : 'mention',
    query,
    node: textNode,
    start: end - query.length - 1,
    end,
  }
}

function safeInsertionRange(root: HTMLElement, range: Range | null): Range {
  if (range && root.contains(range.startContainer) && root.contains(range.endContainer)) {
    const enclosingChip = (node: Node) =>
      (node instanceof Element ? node : node.parentElement)?.closest('.ai-inline-chip')
    const insertion = range.cloneRange()
    const startChip = enclosingChip(range.startContainer)
    const endChip = enclosingChip(range.endContainer)
    if (startChip) {
      insertion.setStartAfter(startChip)
    }
    if (endChip) {
      insertion.setEndAfter(endChip)
    }
    return insertion
  }
  const end = document.createRange()
  end.selectNodeContents(root)
  end.collapse(false)
  return end
}

export function insertChipIntoEditor(
  root: HTMLElement,
  chip: HTMLSpanElement,
  target: InlineTriggerMatch | Range | null,
) {
  let range: Range
  if (target && 'node' in target && root.contains(target.node)) {
    range = document.createRange()
    range.setStart(target.node, Math.max(0, Math.min(target.start, target.node.length)))
    range.setEnd(target.node, Math.max(0, Math.min(target.end, target.node.length)))
  } else {
    range = safeInsertionRange(root, target && !('node' in target) ? target : null)
  }
  if (root.childNodes.length === 1 && root.firstChild instanceof HTMLBRElement) {
    root.replaceChildren()
  }
  range.deleteContents()
  const space = document.createTextNode(' ')
  const fragment = document.createDocumentFragment()
  fragment.append(chip, space)
  range.insertNode(fragment)
  placeCaretAfter(space)
}

export function insertPlainTextIntoEditor(
  root: HTMLElement,
  text: string,
  fallbackRange: Range | null = null,
) {
  if (root.childNodes.length === 1 && root.firstChild instanceof HTMLBRElement) {
    root.replaceChildren()
  }
  const range = safeInsertionRange(root, captureEditorRange(root) ?? fallbackRange)
  range.deleteContents()
  const textNode = document.createTextNode(text)
  range.insertNode(textNode)
  const selection = window.getSelection()
  if (!selection) {
    return
  }
  const caret = document.createRange()
  caret.setStart(textNode, textNode.length)
  caret.collapse(true)
  selection.removeAllRanges()
  selection.addRange(caret)
}
