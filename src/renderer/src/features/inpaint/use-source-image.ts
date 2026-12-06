import { onBeforeUnmount, ref, type Ref } from 'vue'
import type { NaiImage } from '@shared/images/types'
import type { NaiGenParams } from '@shared/generation/types'
import type { InpaintDraft } from '@shared/prompts/types'
import type { PageEditorState } from '@shared/workspace/model'
import { readPngPrompt } from '../prompts/public/import-export'
import { toDrafts } from '../prompts/public/draft'
import { cleanErr } from '../../shared/lib/format'

interface SourceImageHost {
  source: Ref<NaiImage>
  sourceUrl: Ref<string>
  loading: Ref<boolean>
  error: Ref<string>
  width: Ref<number>
  height: Ref<number>
  draft: InpaintDraft
  settings: NaiGenParams & { strength: number }
  promptNote: Ref<string>
  initialEditor: () => PageEditorState | undefined
  isAlive: () => boolean
  resetEditor: (readPrompt: boolean, isCurrent: () => boolean) => Promise<void>
}

/** Owns decoding, metadata import and the lifetime of the source object URL. */
export function useSourceImage(host: SourceImageHost) {
  const { source, sourceUrl, loading, error, width, height, draft, settings, promptNote } = host
  const sourceHadPreciseReferences = ref(false)
  let loadSeq = 0
  async function loadSource(image: NaiImage, readPrompt = true) {
    const requestId = ++loadSeq
    const isCurrent = () => requestId === loadSeq && host.isAlive()
    if (!isCurrent()) {
      return
    }
    loading.value = true
    error.value = ''
    let url = ''
    try {
      const bytes = await window.api.naiReadImage(image.name)
      if (!isCurrent()) {
        return
      }
      const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' })
      url = URL.createObjectURL(blob)
      const img = new Image()
      img.src = url
      await img.decode()
      if (!isCurrent()) {
        return
      }
      if (
        img.naturalWidth * img.naturalHeight > 4 * 1024 * 1024 ||
        img.naturalWidth % 64 ||
        img.naturalHeight % 64
      ) {
        throw new Error('原图宽高需为 64 的倍数，总像素不超过 4096×1024；重绘会保持原图尺寸。')
      }
      if (readPrompt) {
        try {
          const meta = await readPngPrompt(blob)
          if (!isCurrent()) {
            return
          }
          draft.base = meta.base
          draft.negative = meta.negative
          draft.characters = toDrafts(meta.characters)
          settings.qualityTags = false
          settings.ucPreset = 'none'
          sourceHadPreciseReferences.value = !!meta.request?.params.preciseReferences?.length
          if (meta.request && !host.initialEditor()) {
            // Reference cards belong to the current operation. A PNG records a previous request.
            Object.assign(settings, meta.request.params, {
              count: 1,
              preciseReferences: settings.preciseReferences,
              vibeReferences: settings.vibeReferences,
            })
          }
          promptNote.value = ''
        } catch {
          if (!isCurrent()) {
            return
          }
          sourceHadPreciseReferences.value = false
          promptNote.value = '这张图没有生成记录，已带入当前提示词，请核对后修改。'
        }
      } else {
        sourceHadPreciseReferences.value = false
      }
      if (sourceUrl.value) {
        URL.revokeObjectURL(sourceUrl.value)
      }
      sourceUrl.value = url
      url = '' // The editor now owns the URL until replacement or unmount.
      source.value = image
      width.value = img.naturalWidth
      height.value = img.naturalHeight
      await host.resetEditor(readPrompt, isCurrent)
    } catch (cause) {
      if (isCurrent()) {
        error.value = cleanErr(cause)
        if (readPrompt && sourceUrl.value) {
          // A workspace may already have switched owners. Its save must not use the previous mask.
          URL.revokeObjectURL(sourceUrl.value)
          sourceUrl.value = ''
          sourceHadPreciseReferences.value = false
        }
      }
    } finally {
      if (url) {
        URL.revokeObjectURL(url)
      }
      if (isCurrent()) {
        loading.value = false
      }
    }
  }

  onBeforeUnmount(() => {
    loadSeq++
    if (sourceUrl.value) {
      URL.revokeObjectURL(sourceUrl.value)
    }
  })
  return { loadSource, sourceHadPreciseReferences }
}
