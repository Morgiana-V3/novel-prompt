import type { CanvasAiMessage } from '../../../shared/canvas-ai'

const MAX_COMPACT_SOURCE_CHARS = 32_000

export function* transcriptBatches(messages: CanvasAiMessage[]) {
  let batch = ''
  for (const message of messages) {
    const role = message.role === 'user' ? '用户' : '助手'
    const references = message.references?.length ? JSON.stringify(message.references) : ''
    const attachments = (message.attachments ?? []).map((file) =>
      file.kind === 'document'
        ? file.label + '\n' + file.text
        : file.label + ' (' + file.imageName + ')',
    )
    const block =
      [role, references, message.content, ...attachments].filter(Boolean).join('\n') + '\n\n'
    let offset = 0
    while (offset < block.length) {
      let end = Math.min(offset + MAX_COMPACT_SOURCE_CHARS - batch.length, block.length)
      const full = batch.length + end - offset === MAX_COMPACT_SOURCE_CHARS
      if (end < block.length && /[\uD800-\uDBFF]/.test(block[end - 1])) {
        end--
      }
      batch += block.slice(offset, end)
      offset = end
      if (full) {
        yield batch
        batch = ''
      }
    }
  }
  if (batch) {
    yield batch
  }
}
