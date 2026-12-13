<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { CommunitySite } from '@shared/communities'
import { openTabForLoad } from '../../features/creation/public/navigation'
import { importImagePrompt } from '../../features/prompts/public/import-export'
import { reportError, toast } from '../../shared/lib/notifications'
import { shellState } from '../../shared/state/shell'
import Icon from '../../shared/ui/Icon.vue'

const props = defineProps<{ site: CommunitySite }>()
const container = ref<HTMLElement>()
const failure = ref('')
const opening = ref(true)
let browser: Electron.WebviewTag
const importing = ref(false)
const offCommunityImage = window.api.onCommunityImage(async (result) => {
  if (result.partition !== props.site.partition || importing.value) {
    return
  }
  if ('phase' in result) {
    shellState.communityImportStatus =
      result.phase === 'fetching' ? '正在获取官方作品记录…' : '正在还原作品提示词…'
    return
  }
  shellState.communityImportStatus = ''
  if (!container.value?.checkVisibility()) {
    return
  }
  if ('error' in result) {
    toast(result.error)
    return
  }
  if (container.value.closest('[inert]') || !openTabForLoad(props.site.label)) {
    return
  }
  importing.value = true
  shellState.communityImportStatus = '正在载入提示词…'
  try {
    await importImagePrompt(result.prompt, '已从官方作品记录载入')
    if (shellState.tab === 'community') {
      shellState.tab = 'creation'
    }
  } catch (error) {
    reportError(error)
  } finally {
    shellState.communityImportStatus = ''
    importing.value = false
  }
})
onBeforeUnmount(() => {
  offCommunityImage()
  shellState.communityImportStatus = ''
})

function openGallery() {
  failure.value = ''
  opening.value = true
  void browser.loadURL(props.site.home).catch((error: Error) => {
    if (!error.message.includes('ERR_ABORTED')) {
      opening.value = false
      failure.value = error.message
    }
  })
}

onMounted(() => {
  browser = document.createElement('webview')
  browser.className = 'community-page'
  browser.partition = props.site.partition
  browser.src = props.site.home
  browser.setAttribute('aria-label', props.site.label)
  browser.addEventListener('did-navigate', () => {
    failure.value = ''
  })
  browser.addEventListener('dom-ready', () => {
    opening.value = false
  })
  browser.addEventListener('did-fail-load', (event) => {
    if (event.isMainFrame && event.errorCode !== -3) {
      opening.value = false
      failure.value = event.errorDescription
    }
  })
  container.value?.append(browser)
})
</script>

<template>
  <section
    class="community-panel"
    :aria-label="site.label"
  >
    <div
      v-if="failure"
      class="community-error"
      role="alert"
    >
      <Icon
        name="warn"
        :size="16"
      />
      <span>无法打开官方社区，请检查网络后重试。{{ failure }}</span>
      <button
        class="btn small"
        @click="openGallery"
      >
        重新加载
      </button>
    </div>
    <div
      ref="container"
      class="community-browser"
      :aria-busy="opening"
    ></div>
    <div
      v-if="opening && !failure"
      class="community-loading"
      role="status"
    >
      <Icon
        name="globe"
        class="spin-slow"
        :size="28"
      />
      正在打开官方社区…
    </div>
  </section>
</template>

<style scoped>
.community-panel {
  position: relative;
  display: flex;
  height: 100%;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.community-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  color: var(--text2);
  font-size: 13px;
  overflow-wrap: anywhere;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
}

.community-error .btn {
  flex: none;
  margin-left: auto;
}

.community-loading {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  color: var(--text2);
  background: var(--bg);
  pointer-events: none;
}

.community-browser {
  flex: 1;
  min-height: 0;
}

.community-browser :deep(.community-page) {
  display: flex;
  width: 100%;
  height: 100%;
}
</style>
