<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { reportError } from '../../shared/lib/notifications'
import Icon from '../../shared/ui/Icon.vue'
import TagSearchPanel from './TagSearchPanel.vue'

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ openTagDownloads: [] }>()

const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const content = ref<InstanceType<typeof TagSearchPanel>>()
const pinned = ref(false)

const pos = ref({
  left: 232,
  bottom: 12,
  width: 420,
  maxHeight: 560,
  arrowBottom: 24,
  showArrow: true,
})

function place() {
  const button = trigger.value
  const sidebar = button?.closest('.sidebar') ?? document.getElementById('main-sidebar')
  const sidebarRect = sidebar?.getBoundingClientRect()
  const anchorRect = button?.getBoundingClientRect()
  const anchorVisible = Boolean(button?.isConnected && anchorRect && anchorRect.width > 0)
  const preferredLeft = (sidebarRect?.right ?? 64) + 14
  const width = Math.round(Math.min(420, Math.max(300, window.innerWidth - preferredLeft - 16)))
  const left = Math.round(Math.max(12, Math.min(preferredLeft, window.innerWidth - width - 12)))
  const bottom = Math.round(
    anchorVisible && anchorRect ? Math.max(12, window.innerHeight - anchorRect.bottom - 8) : 16,
  )
  const maxHeight = Math.round(Math.min(580, Math.max(260, window.innerHeight - bottom - 16)))
  const panelHeight = Math.min(panel.value?.offsetHeight || maxHeight, maxHeight)
  const arrowBottom = Math.round(
    anchorVisible && anchorRect
      ? Math.max(
          20,
          Math.min(
            window.innerHeight - anchorRect.top - anchorRect.height / 2 - bottom,
            Math.max(20, panelHeight - 20),
          ),
        )
      : 24,
  )
  pos.value = { left, bottom, width, maxHeight, arrowBottom, showArrow: anchorVisible }
}

function handleOutsidePointerDown(event: PointerEvent) {
  if (!open.value || pinned.value) {
    return
  }
  const target = event.target
  if (
    target instanceof Node &&
    !panel.value?.contains(target) &&
    !trigger.value?.contains(target)
  ) {
    open.value = false
  }
}

function handleKeyDown(event: KeyboardEvent) {
  if (!open.value || event.key !== 'Escape' || event.isComposing) {
    return
  }
  if (document.querySelector('dialog:modal')) {
    return
  }
  const target = event.target
  if (target instanceof Element && target.closest('.zh-input')) {
    return
  }
  if (!pinned.value || panel.value?.contains(document.activeElement)) {
    event.preventDefault()
    event.stopPropagation()
    open.value = false
  }
}

function openDownloads() {
  open.value = false
  emit('openTagDownloads')
}

function detachWindow() {
  open.value = false
  void window.api.openTagsWindow().catch(reportError)
}

watch(
  open,
  async (visible, _previous, onCleanup) => {
    if (!visible) {
      return
    }
    place()
    const observer = new ResizeObserver(place)
    const sidebar = trigger.value?.closest('.sidebar') ?? document.getElementById('main-sidebar')
    if (sidebar) {
      observer.observe(sidebar)
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    window.addEventListener('pointerdown', handleOutsidePointerDown, true)
    window.addEventListener('keydown', handleKeyDown, true)
    onCleanup(() => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('pointerdown', handleOutsidePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown, true)
    })
    await nextTick()
    if (!open.value) {
      return
    }
    if (panel.value) {
      observer.observe(panel.value)
    }
    place()
    content.value?.focusInput()
  },
  { flush: 'sync', immediate: true },
)
</script>

<template>
  <div>
    <button
      ref="trigger"
      type="button"
      :class="['tag-trigger', { on: open }]"
      aria-label="词库检索"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="tt-icon">
        <Icon
          name="tag"
          :size="15"
        />
      </span>
      <span class="tt-text">
        <b>词库检索</b>
      </span>
      <Icon
        name="chevron"
        :size="14"
        class="tt-chev"
      />
    </button>

    <Teleport to="body">
      <Transition name="tag-popover">
        <section
          v-if="open"
          ref="panel"
          :class="['tag-search-pop', { 'no-arrow': !pos.showArrow }]"
          role="dialog"
          aria-label="词库检索"
          :style="{
            left: pos.left + 'px',
            bottom: pos.bottom + 'px',
            width: pos.width + 'px',
            maxHeight: pos.maxHeight + 'px',
            '--arrow-bottom': pos.arrowBottom + 'px',
          }"
        >
          <TagSearchPanel
            ref="content"
            :pinned="pinned"
            @toggle-pin="pinned = !pinned"
            @detach="detachWindow"
            @close="open = false"
            @open-tag-downloads="openDownloads"
          />
        </section>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.tag-trigger {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 14px;
  text-align: left;
  background: #fff;
  border: 1px solid var(--line);
  transition:
    border-color var(--dur-fast),
    box-shadow var(--dur-fast),
    transform var(--dur-slow) var(--bounce);
}

.tag-trigger:hover {
  border-color: var(--line2);
}

.tag-trigger:active {
  transform: scale(var(--press));
}

.tag-trigger.on {
  border-color: var(--pink-line);
  box-shadow: 0 0 0 3px var(--pink-soft);
}

.tt-icon {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: var(--pink-soft);
  color: var(--pink);
  flex-shrink: 0;
}

.tt-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.3;
}

.tt-text b {
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text);
}

.tt-chev {
  color: var(--muted);
  flex-shrink: 0;
}

.tag-search-pop {
  position: fixed;
  z-index: 70;
  display: flex;
  flex-direction: column;
  height: min(580px, calc(100vh - 28px));
  background: var(--bg);
  border: 1px solid var(--line2);
  border-radius: 16px;
  box-shadow: var(--shadow-pop);
  transform-origin: left bottom;
}

.tag-search-pop :deep(.tag-search-panel) {
  overflow: hidden;
  border-radius: inherit;
}

.tag-search-pop::before {
  content: '';
  position: absolute;
  left: -6px;
  bottom: calc(var(--arrow-bottom) - 6px);
  width: 10px;
  height: 10px;
  background: var(--bg);
  border-left: 1px solid var(--line2);
  border-bottom: 1px solid var(--line2);
  transform: rotate(45deg);
  pointer-events: none;
}

.tag-search-pop.no-arrow::before {
  display: none;
}

.tag-popover-enter-active {
  transition:
    opacity var(--dur-base) var(--ease-out),
    transform var(--dur-base) var(--ease-glide);
}

.tag-popover-leave-active {
  transition:
    opacity var(--dur-fast) var(--ease-out),
    transform var(--dur-fast) var(--ease-out);
  pointer-events: none;
}

.tag-popover-enter-from,
.tag-popover-leave-to {
  opacity: 0;
  transform: translateX(-8px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .tag-trigger,
  .tag-popover-enter-active,
  .tag-popover-leave-active {
    transition: none;
  }
}
</style>
