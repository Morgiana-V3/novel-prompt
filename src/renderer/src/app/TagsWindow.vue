<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { CanvasWindowAction } from '@shared/contracts/api'
import TagSearchPanel from '../features/tags/TagSearchPanel.vue'
import { refreshDb } from '../features/tags/state'
import { reportError } from '../shared/lib/notifications'
import { shellState } from '../shared/state/shell'
import Icon from '../shared/ui/Icon.vue'

const isMac = navigator.userAgent.includes('Macintosh')
const panel = ref<InstanceType<typeof TagSearchPanel>>()
const pinned = ref(true)

function runWindowAction(action: CanvasWindowAction) {
  if (typeof window.tagsApi?.tagsWindowAction !== 'function') {
    if (action === 'close') {
      window.close()
    }
    return
  }
  void window.tagsApi.tagsWindowAction(action).catch(reportError)
}

function togglePin() {
  const next = !pinned.value
  void window.tagsApi
    .setTagsWindowPinned(next)
    .then((result) => {
      pinned.value = result
    })
    .catch(reportError)
}

function focusMainWindow() {
  void window.tagsApi.focusClassicWindow().catch(reportError)
}

function handleFocus() {
  void refreshDb().catch(reportError)
  panel.value?.focusInput()
}

onMounted(() => {
  void refreshDb().catch(reportError)
  void window.tagsApi
    .setTagsWindowPinned()
    .then((result) => {
      pinned.value = result
    })
    .catch(reportError)
  panel.value?.focusInput()
  window.addEventListener('focus', handleFocus)
})

onBeforeUnmount(() => {
  window.removeEventListener('focus', handleFocus)
})
</script>

<template>
  <main :class="['tags-window', { 'tags-window-mac': isMac }]">
    <TagSearchPanel
      ref="panel"
      standalone
      :pinned="pinned"
      @toggle-pin="togglePin"
      @minimize="runWindowAction('minimize')"
      @close="runWindowAction('close')"
      @open-tag-downloads="focusMainWindow"
    />

    <Transition name="toast">
      <div
        v-if="shellState.toast"
        class="toast tags-toast"
        role="status"
        aria-live="polite"
      >
        <Icon
          name="paw"
          :size="15"
        />
        <span>{{ shellState.toast }}</span>
      </div>
    </Transition>
  </main>
</template>

<style scoped>
.tags-window {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg);
}

.tags-window-mac :deep(.tsp-head) {
  padding-left: 78px;
}

.tags-toast {
  bottom: 16px;
}
</style>
