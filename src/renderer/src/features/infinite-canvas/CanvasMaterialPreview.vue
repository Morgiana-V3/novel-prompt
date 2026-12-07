<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { NaiGenRequest } from '@shared/generation/types'
import CanvasThumbnail from './CanvasThumbnail.vue'
import type { CanvasGalleryAsset } from './session'
import type { FavoriteMaterial } from './use-canvas-favorites'
import type { CanvasPreview } from './use-canvas-previews'

export type MaterialPreviewItem =
  | { kind: 'gallery'; asset: CanvasGalleryAsset; preview: CanvasPreview; count: number }
  | { kind: 'favorite'; material: FavoriteMaterial; preview: CanvasPreview }

const props = defineProps<{
  item?: MaterialPreviewItem
  anchor?: HTMLButtonElement
  sidebar?: HTMLElement
}>()
const emit = defineEmits<{
  close: []
  placeImage: [asset: CanvasGalleryAsset]
  placeFavorite: [material: FavoriteMaterial]
  createOperation: [request: NaiGenRequest]
}>()
const panel = ref<HTMLElement>()
const position = ref({ left: '8px', top: '8px' })
const asset = computed(() =>
  props.item?.kind === 'favorite' ? props.item.material.asset : props.item?.asset,
)
const title = computed(() =>
  asset.value?.kind === 'gallery' ? asset.value.name : asset.value?.label,
)
const favorite = computed(() => (props.item?.kind === 'favorite' ? props.item.material : undefined))

function place() {
  if (!panel.value || !props.anchor?.isConnected || !props.sidebar?.isConnected) {
    return
  }
  const bounds = panel.value.getBoundingClientRect()
  const left = Math.min(
    props.sidebar.getBoundingClientRect().right + 10,
    innerWidth - bounds.width - 8,
  )
  const top = Math.min(props.anchor.getBoundingClientRect().top, innerHeight - bounds.height - 8)
  position.value = { left: Math.max(8, left) + 'px', top: Math.max(8, top) + 'px' }
}

function outside(event: PointerEvent) {
  const target = event.target
  if (
    target instanceof Element &&
    !panel.value?.contains(target) &&
    !target.closest('.canvas-gallery-tile, .canvas-favorite-row')
  ) {
    emit('close')
  }
}

function escape(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.isComposing && !document.querySelector('dialog:modal')) {
    event.preventDefault()
    event.stopPropagation()
    props.anchor?.focus({ preventScroll: true })
    emit('close')
  }
}

watch(
  [panel, () => props.sidebar, () => props.anchor],
  ([element, sidebar, anchor], _, onCleanup) => {
    if (!element || !sidebar || !anchor) {
      return
    }
    place()
    element.focus({ preventScroll: true })
    const observer = new ResizeObserver(place)
    observer.observe(sidebar)
    observer.observe(element)
    sidebar.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape, true)
    onCleanup(() => {
      observer.disconnect()
      sidebar.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape, true)
    })
  },
  { flush: 'post' },
)

function createOperation(request: NaiGenRequest) {
  emit('close')
  emit('createOperation', request)
}
</script>

<template>
  <Teleport to="body">
    <Transition name="material-preview">
      <section
        v-if="item"
        ref="panel"
        class="canvas-material-preview"
        role="dialog"
        tabindex="-1"
        :aria-label="'素材预览 · ' + title"
        :style="position"
      >
        <div
          v-if="item.preview.state === 'ready'"
          class="preview-image"
        >
          <CanvasThumbnail
            :preview="item.preview"
            show-error
          />
        </div>
        <p
          v-else
          class="preview-empty"
        >
          {{ item.kind === 'favorite' ? '此收藏没有可用的图片预览' : '暂无可用图片预览' }}
        </p>
        <strong
          class="preview-title"
          :title="title"
          >{{ title }}</strong
        >
        <div class="preview-meta">
          <span v-if="favorite?.request">{{ favorite.request.version.toUpperCase() }}</span>
          <span v-if="asset?.width && asset.height">{{ asset.width }} × {{ asset.height }} px</span>
          <span v-if="item.kind === 'gallery'">画布中 {{ item.count }} 张</span>
        </div>
        <template v-if="favorite">
          <strong>主提示词</strong>
          <p
            class="preview-prompt"
            tabindex="0"
          >
            {{ favorite.prompt || '这个方案的主提示词为空' }}
          </p>
        </template>
        <footer>
          <button
            v-if="item.kind === 'gallery'"
            type="button"
            class="btn small accent"
            @click="emit('placeImage', item.asset)"
          >
            放入画布
          </button>
          <button
            v-if="favorite?.request"
            type="button"
            class="btn small accent"
            @click="createOperation(favorite.request)"
          >
            创建生图节点
          </button>
          <button
            v-if="favorite?.imageUrl"
            type="button"
            class="btn small"
            @click="emit('placeFavorite', favorite)"
          >
            放入画布
          </button>
        </footer>
      </section>
    </Transition>
  </Teleport>
</template>

<style scoped>
.canvas-material-preview {
  position: fixed;
  z-index: 90;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  width: min(268px, calc(100vw - 16px));
  max-height: calc(100vh - 16px);
  padding: 12px;
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--line2);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
  box-shadow: var(--shadow-pop);
  transition: top 140ms var(--ease-out);
}

.preview-image {
  height: min(170px, 35vh);
  overflow: hidden;
  border-radius: 8px;
  background: repeating-conic-gradient(#f0f0f2 0 25%, #fafafa 0 50%) 0 0 / 16px 16px;
}

.preview-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview-meta,
.canvas-material-preview footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.preview-meta,
.preview-empty {
  margin: 0;
  color: var(--muted);
}

.preview-prompt {
  max-height: 104px;
  margin: 0;
  padding: 8px;
  overflow: auto;
  overscroll-behavior: contain;
  border-radius: 8px;
  background: var(--panel);
  line-height: 1.5;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  user-select: text;
}

.material-preview-enter-active,
.material-preview-leave-active {
  transition:
    opacity 120ms var(--ease-out),
    transform 120ms var(--ease-out);
}

.material-preview-leave-active {
  pointer-events: none;
}

.material-preview-enter-from,
.material-preview-leave-to {
  opacity: 0;
  transform: translateX(-4px);
}

@media (prefers-reduced-motion: reduce) {
  .canvas-material-preview {
    transition: none;
  }
}
</style>
