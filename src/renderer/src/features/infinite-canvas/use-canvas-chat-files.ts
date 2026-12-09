import { ref, type Ref } from 'vue'
import {
  MAX_CANVAS_AI_REFERENCES,
  MAX_CANVAS_DOCUMENT_CHARS,
  validateCanvasAttachments,
  type CanvasAiAttachment,
} from '@shared/canvas-ai'
import { cleanErr } from '../../shared/lib/format'
import type { CanvasConversation } from './canvas-ai-chat'

export const canvasFileAccept = '.png,.jpg,.jpeg,.webp,.md,.markdown,.txt'
const supportsImage = (file: File) =>
  /^(image\/(png|jpeg|webp))$/i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name)

async function readFile(file: File): Promise<CanvasAiAttachment> {
  const label = (file.name.trim() || '粘贴的图片').slice(0, 120)
  if (supportsImage(file)) {
    if (file.size > 40 * 1024 * 1024) {
      throw new Error('单张图片不能超过 40 MB')
    }
    const imageName = await window.canvasApi.naiImportReference(
      new Uint8Array(await file.arrayBuffer()),
    )
    return { kind: 'image', label, imageName }
  }
  if (!/\.(md|markdown|txt)$/i.test(file.name)) {
    throw new Error('支持 PNG、JPEG、WebP 图片和 Markdown、TXT 文档')
  }
  if (file.size > MAX_CANVAS_DOCUMENT_CHARS * 4) {
    throw new Error(`每份文档最多 ${MAX_CANVAS_DOCUMENT_CHARS} 个字符`)
  }
  const bytes = await file.arrayBuffer()
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('请将文档保存为 UTF-8 编码')
  }
  if (
    Array.from(text).some((char) => char.charCodeAt(0) < 32 && !['\t', '\r', '\n'].includes(char))
  ) {
    throw new Error('文档须为 UTF-8 纯文本')
  }
  return { kind: 'document', label, text }
}

function sameAttachment(left: CanvasAiAttachment, right: CanvasAiAttachment) {
  if (left.kind === 'image' && right.kind === 'image') {
    return left.imageName === right.imageName
  }
  return (
    left.kind === 'document' &&
    right.kind === 'document' &&
    left.label === right.label &&
    left.text === right.text
  )
}

export function useCanvasChatFiles(
  conversation: Readonly<Ref<CanvasConversation>>,
  onAdded?: (attachment: CanvasAiAttachment) => void,
) {
  const fileInput = ref<HTMLInputElement>()
  const dragging = ref(false)
  let dragDepth = 0

  async function addFiles(files: File[]) {
    const thread = conversation.value
    if (!files.length) {
      return
    }
    if (thread.importingAttachments) {
      thread.error = '请等待当前附件读取完成'
      return
    }
    if (
      files.length + thread.attachments.length + thread.explicitRefs.length >
      MAX_CANVAS_AI_REFERENCES
    ) {
      thread.error = `每条消息最多引用 ${MAX_CANVAS_AI_REFERENCES} 个画布元素或附件`
      return
    }
    thread.importingAttachments = true
    thread.error = ''
    const errors = new Set<string>()
    try {
      for (const file of files) {
        try {
          const attachment = await readFile(file)
          if (thread.attachments.some((existing) => sameAttachment(existing, attachment))) {
            throw new Error('相同附件已经添加')
          }
          const next = [...thread.attachments, attachment]
          validateCanvasAttachments(next, thread.explicitRefs.length)
          thread.attachments = next
          onAdded?.(attachment)
        } catch (error) {
          errors.add((file.name || '粘贴的文件') + '：' + cleanErr(error))
        }
      }
      thread.error = [...errors].join(' · ')
    } finally {
      thread.importingAttachments = false
    }
  }

  function pickFiles(event: Event) {
    const input = event.target as HTMLInputElement
    const files = Array.from(input.files ?? [])
    input.value = ''
    return addFiles(files)
  }

  function pasteFiles(event: ClipboardEvent) {
    const data = event.clipboardData
    if (!data) {
      return
    }
    const files = Array.from(data.files)
    if (!files.length) {
      for (const item of Array.from(data.items)) {
        const file = item.kind === 'file' ? item.getAsFile() : null
        if (file) {
          files.push(file)
        }
      }
    }
    if (files.length) {
      event.stopPropagation()
      event.preventDefault()
      return addFiles(files)
    }
  }

  function fileDrag(event: DragEvent) {
    return event.dataTransfer?.types.some((type) => type === 'Files' || type === 'text/uri-list')
  }

  function dragEnter(event: DragEvent) {
    if (fileDrag(event)) {
      event.preventDefault()
      dragDepth++
      dragging.value = true
    }
  }
  function dragOver(event: DragEvent) {
    if (fileDrag(event) && event.dataTransfer) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }
  }
  function dragLeave() {
    dragDepth = Math.max(0, dragDepth - 1)
    dragging.value = dragDepth > 0
  }
  function dropFiles(event: DragEvent) {
    dragDepth = 0
    dragging.value = false
    const data = event.dataTransfer
    if (data && fileDrag(event)) {
      event.preventDefault()
      const files = Array.from(data.files)
      if (files.length) {
        return addFiles(files)
      }
      conversation.value.error = '请拖入本地文件，或复制图片后粘贴'
    }
  }
  return { fileInput, dragging, pickFiles, pasteFiles, dragEnter, dragOver, dragLeave, dropFiles }
}
