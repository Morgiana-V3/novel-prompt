import { ref, shallowRef, watch } from 'vue'
import type { FrontendRequest } from '@shared/contracts/desktop'

// 窗口内只保留当前一张参考图。视图重挂载时重建预览，文件不写入图库或持久化配置。
const image = shallowRef<File>()

export function useReverseReference() {
  const imageUrl = ref('')
  watch(
    image,
    (file, _previous, onCleanup) => {
      const url = file ? URL.createObjectURL(file) : ''
      imageUrl.value = url
      if (url) {
        onCleanup(() => URL.revokeObjectURL(url))
      }
    },
    { immediate: true },
  )
  return { image, imageUrl }
}

export async function frontendReference(request: FrontendRequest) {
  const local = request.localReference
  if (local) {
    return new File([new Uint8Array(local.bytes)], local.name, { type: local.type })
  }
  if (!request.image) {
    throw new Error('请选择图库图片或本机图片')
  }
  const bytes = await window.api.naiReadImage(request.image.name)
  return new File([new Uint8Array(bytes)], request.image.name, { type: 'image/png' })
}
