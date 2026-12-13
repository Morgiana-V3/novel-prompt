import { computed, ref, watch, type Ref } from 'vue'
import type { ReverseArtistSource } from '@shared/contracts/desktop'
import { recordedArtistMix } from '@shared/reverse/artist-source'
import { readPngPrompt } from '../prompts/public/import-export'

export function useReverseArtists(
  props: { file?: File; artistStyle: string },
  choice: Ref<ReverseArtistSource | undefined>,
  conflict: Ref<string>,
) {
  const recorded = ref('')
  const warning = ref('')
  const inspecting = ref(false)
  let ready = Promise.resolve()
  // 元数据只在本地用于选择带入内容，不进入视觉模型，避免用提示词代替看图。
  watch(
    () => props.file,
    (file, _, onCleanup) => {
      let stale = false
      onCleanup(() => {
        stale = true
      })
      recorded.value = ''
      warning.value = ''
      inspecting.value = false
      ready = Promise.resolve()
      if (!file || (!/\.png$/i.test(file.name) && file.type !== 'image/png')) {
        return
      }
      inspecting.value = true
      ready = (async () => {
        try {
          const record = await readPngPrompt(file)
          if (stale || !record.base || !record.fromMetadata) {
            return
          }
          const analysis = await window.api.analyze(record.base)
          if (stale) {
            return
          }
          const mix = recordedArtistMix(record.base, analysis)
          recorded.value = mix.recorded
          warning.value = mix.warning
          if (mix.automatic && record.request && !conflict.value && choice.value === undefined) {
            choice.value = 'recorded'
          }
        } catch {
          // 无信息、损坏、无法核实的图片仍能独立反推；不使用推测组合兜底。
          if (!stale) {
            warning.value = '未读到可核对的 PNG 画师记录。'
          }
        } finally {
          if (!stale) {
            inspecting.value = false
          }
        }
      })()
    },
    { immediate: true },
  )
  function protectDraft(names?: string[]) {
    conflict.value = names?.length ? '反推稿含画师或疑似名字，未叠加其他画师串。' : ''
    if (conflict.value) {
      choice.value = 'none'
    }
  }
  const source = computed<ReverseArtistSource>(() => {
    if (choice.value === 'recorded' && !recorded.value) {
      return 'none'
    }
    if (choice.value === 'recommended' && !props.artistStyle) {
      return 'none'
    }
    return choice.value ?? 'none'
  })
  const artist = computed(() => {
    if (source.value === 'recorded') {
      return recorded.value
    }
    return source.value === 'recommended' ? props.artistStyle : ''
  })
  function select(value: ReverseArtistSource) {
    if (
      value !== 'none' &&
      (conflict.value || !(value === 'recorded' ? recorded.value : props.artistStyle))
    ) {
      throw new Error(conflict.value || '所选画师来源不可用，请重新核对原图或候选。')
    }
    choice.value = value
  }
  return {
    recorded,
    source,
    artist,
    select,
    protectDraft,
    inspecting,
    ready: () => ready,
    conflict,
    warning: computed(() => conflict.value || warning.value),
  }
}
