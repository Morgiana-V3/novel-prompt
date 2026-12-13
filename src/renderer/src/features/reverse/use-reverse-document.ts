import { reactive, toRefs, watch } from 'vue'
import type { ReverseArtistSource } from '@shared/contracts/desktop'
import type { AiOptimizeResult, InpaintDraft } from '@shared/prompts/types'

function emptyDocument(file?: File) {
  return {
    file,
    draft: { base: '', negative: '', characters: [] } as InpaintDraft,
    proposal: null as AiOptimizeResult | null,
    notes: '',
    diagnostics: [] as string[],
    error: '',
    choice: undefined as ReverseArtistSource | undefined,
    conflict: '',
  }
}

// 每个窗口只有一个反推文档。组件重挂载沿用同一文件的内容，同名新文件也必须重置。
const documentState = reactive(emptyDocument())

export function useReverseDocument(currentFile: () => File | undefined) {
  watch(
    currentFile,
    (file) => {
      if (documentState.file !== file) {
        Object.assign(documentState, emptyDocument(file))
      }
    },
    { immediate: true, flush: 'sync' },
  )
  return toRefs(documentState)
}
