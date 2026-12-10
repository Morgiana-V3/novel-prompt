<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { CanvasWindowAction } from '@shared/contracts/api'
import InfiniteCanvasView from '../features/infinite-canvas/InfiniteCanvasView.vue'
import { useCanvasMcpContext } from '../features/infinite-canvas/use-canvas-mcp-context'
import { useCanvasMcpCommands } from '../features/infinite-canvas/use-canvas-mcp-commands'
import {
  isCanvasProjectDirty,
  useCanvasProjects,
} from '../features/infinite-canvas/use-canvas-projects'
import { useCanvasSubscription } from '../features/infinite-canvas/use-canvas-subscription'
import { refreshSnippets } from '../features/prompts/public/import-export'
import { settingsState } from '../features/settings/state'
import { reportError } from '../shared/lib/notifications'
import { prefersReducedMotion, useChromeTabs } from '../shared/lib/use-chrome-tabs'
import { shellState } from '../shared/state/shell'
import AnimatedNumber from '../shared/ui/AnimatedNumber.vue'
import Icon from '../shared/ui/Icon.vue'
import ConfirmDialog from '../shared/ui/ConfirmDialog.vue'
import type { ConfirmationRequest } from '@shared/contracts/confirmation'

const isMac = navigator.userAgent.includes('Macintosh')
const canvasView = ref<InstanceType<typeof InfiniteCanvasView>>()
const {
  tabs,
  activeId,
  active,
  create,
  open,
  save,
  close,
  closing,
  blocked,
  restoring,
  recoveryError,
  recoveryNotice,
  backupError,
  memoryPaused,
  continueWithProjectFiles,
  retryBackup,
  waitUntilReady,
  restore,
  closePrompt,
  decideClose,
} = useCanvasProjects((): boolean =>
  Boolean(commandStep.value || canvasView.value?.canvasCommandBlocked()),
)
const commandStep = useCanvasMcpCommands(
  tabs,
  activeId,
  create,
  canvasView,
  blocked,
  waitUntilReady,
)
useCanvasMcpContext(tabs, activeId, () => restoring.value || !!recoveryError.value)
const {
  state: subscriptionState,
  balance,
  freePercent,
  tooltip: quotaTooltip,
  refresh: refreshQuota,
} = useCanvasSubscription()

const confirmations = ref<ConfirmationRequest[]>([])
const confirmation = computed(() => confirmations.value[0])
let offConfirmations: (() => void) | undefined
let offSnippets: (() => void) | undefined
let offSettings: (() => void) | undefined

function replyConfirmation(approved: boolean) {
  if (confirmation.value) {
    void window.canvasApi.replyConfirmation(confirmation.value.id, approved).catch(reportError)
  }
}

const galleryOpen = ref(false)
const tabStrip = ref<HTMLElement>()
const tabTrack = ref<HTMLElement>()
const {
  viewportRef: tabViewport,
  widthOf,
  unfreeze: unfreezeTabs,
  prepareClose: prepareTabClose,
  onTabEnter,
  onTabLeave,
} = useChromeTabs({
  items: () => tabs.value.map((tab) => ({ id: tab.id, title: tab.name })),
  tabClass: 'canvas-tab',
  maxWidth: 180,
  minWidth: 34,
  paddingLeft: 8,
  paddingRight: 3,
  chromeWidth: 48,
  reserved: () =>
    tabTrack.value && tabStrip.value ? tabTrack.value.offsetWidth - tabStrip.value.offsetWidth : 0,
  font: '600 12px ' + getComputedStyle(document.documentElement).fontFamily,
})

function tabSizeClass(id: string) {
  const width = widthOf(id)
  return { 'tab-narrow': width < 76, 'tab-tiny': width < 48 }
}

const activeHasUnsaved = computed(() => isCanvasProjectDirty(active.value))

watch(restoring, (isRestoring) => {
  if (!isRestoring) {
    void window.canvasApi.notifyCloseReady().catch(reportError)
  }
})

watch(
  activeId,
  () => {
    tabStrip.value?.querySelector<HTMLElement>('.canvas-tab.current')?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  },
  { flush: 'post' },
)

function scrollTabs(event: WheelEvent) {
  const strip = tabStrip.value
  if (!strip || strip.scrollWidth <= strip.clientWidth || !event.deltaY || event.deltaX) {
    return
  }
  event.preventDefault()
  const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 14 : event.deltaY
  strip.scrollBy({ left: delta })
}

function focusClassicWindow() {
  void window.canvasApi.focusClassicWindow().catch(reportError)
}

function openProjectFile() {
  void open().catch(reportError)
}

function saveProjectFile(saveAs = false) {
  void save(saveAs).catch(reportError)
}

function closeProjectTab(tabId: string) {
  prepareTabClose(tabId)
  void close(tabId).catch(reportError)
}

function toggleMaterials() {
  galleryOpen.value = !galleryOpen.value
}

function openTagsWindow() {
  void window.canvasApi.openTagsWindow().catch(reportError)
}

function refreshAccountQuota() {
  void refreshQuota(true).catch(reportError)
}

function runWindowAction(action: CanvasWindowAction) {
  if (typeof window.canvasApi.canvasWindowAction !== 'function') {
    if (action === 'close') {
      window.close()
    }
    return
  }
  void window.canvasApi.canvasWindowAction(action).catch(reportError)
}

function handleWindowFocus() {
  if (Date.now() - subscriptionState.updatedAt > 60_000) {
    void refreshQuota().catch(reportError)
  }
}

onMounted(() => {
  offSnippets = window.canvasApi.onSnippetsChanged(() => {
    void refreshSnippets().catch(reportError)
  })
  offConfirmations = window.canvasApi.onConfirmations?.((requests) => {
    confirmations.value = requests
  })
  offSettings = window.canvasApi.onSettingsChanged?.((next) => {
    settingsState.settings = next
  })
  void window.canvasApi
    .getSettings()
    .then((settings) => {
      settingsState.settings = settings
    })
    .catch(reportError)
  void refreshQuota().catch(reportError)
  window.addEventListener('focus', handleWindowFocus)
})

onBeforeUnmount(() => {
  offSnippets?.()
  offConfirmations?.()
  offSettings?.()
  window.removeEventListener('focus', handleWindowFocus)
})
</script>

<template>
  <main
    class="canvas-window"
    :inert="closing || restoring"
    :class="{ 'canvas-window-mac': isMac }"
  >
    <header
      class="canvas-topbar"
      aria-label="画布窗口导航"
    >
      <div class="canvas-topbar-start">
        <button
          class="chrome-btn chrome-back"
          type="button"
          aria-label="切回主窗口"
          @click="focusClassicWindow"
        >
          <Icon
            class="chrome-back-icon"
            name="arrow"
            :size="14"
          />
          <span class="chrome-brand-label">主窗口</span>
        </button>

        <button
          class="chrome-btn chrome-materials"
          :class="{ active: galleryOpen }"
          type="button"
          aria-label="素材库"
          :aria-expanded="galleryOpen"
          @click="toggleMaterials"
        >
          <Icon
            name="album"
            :size="15"
          />
          <span>素材</span>
        </button>

        <button
          class="chrome-btn chrome-tags"
          type="button"
          title="独立窗口打开词库检索"
          aria-label="词库检索"
          @click="openTagsWindow"
        >
          <Icon
            name="tag"
            :size="14"
          />
          <span>词库</span>
        </button>

        <div
          ref="tabViewport"
          class="canvas-tab-slot"
        >
          <div
            ref="tabTrack"
            class="canvas-tab-bar"
            role="tablist"
            aria-label="打开的画布项目"
            @mouseleave="unfreezeTabs"
          >
            <div class="canvas-tab-viewport">
              <div
                ref="tabStrip"
                class="canvas-tab-scroll"
                @wheel="scrollTabs"
              >
                <TransitionGroup
                  tag="div"
                  class="canvas-tab-track"
                  :css="false"
                  @enter="onTabEnter"
                  @leave="onTabLeave"
                >
                  <div
                    v-for="tab in tabs"
                    :key="tab.id"
                    class="canvas-tab"
                    :data-tab-id="tab.id"
                    :class="[tabSizeClass(tab.id), { current: activeId === tab.id }]"
                    :style="{ width: `${widthOf(tab.id)}px` }"
                    @mousedown.middle.prevent
                    @auxclick.middle.prevent="closeProjectTab(tab.id)"
                  >
                    <button
                      class="canvas-tab-trigger"
                      type="button"
                      role="tab"
                      :aria-selected="activeId === tab.id"
                      :title="tab.name"
                      @click="activeId = tab.id"
                    >
                      <span
                        v-if="isCanvasProjectDirty(tab)"
                        class="canvas-tab-dirty"
                        aria-label="未保存"
                      />
                      <span class="canvas-tab-title">{{ tab.name }}</span>
                    </button>
                    <button
                      class="canvas-tab-close"
                      type="button"
                      :aria-label="'关闭 ' + tab.name"
                      @click="closeProjectTab(tab.id)"
                    >
                      <Icon
                        name="x"
                        :size="11"
                      />
                    </button>
                  </div>
                </TransitionGroup>
              </div>
              <button
                class="canvas-tab-add"
                type="button"
                title="新建画布 (Ctrl+N)"
                aria-label="新建画布"
                @click="create()"
              >
                <Icon
                  name="plus"
                  :size="14"
                />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div
        class="canvas-drag-area"
        aria-hidden="true"
      />

      <div class="canvas-topbar-end">
        <div
          class="canvas-file-group"
          role="group"
          aria-label="项目文件操作"
        >
          <button
            class="chrome-action"
            type="button"
            title="打开 (Ctrl+O)"
            @click="openProjectFile"
          >
            <Icon
              name="folder"
              :size="14"
            />
            <span>打开</span>
          </button>
          <span
            class="chrome-divider"
            aria-hidden="true"
          />
          <button
            class="chrome-action"
            :class="{ 'is-dirty': activeHasUnsaved }"
            type="button"
            title="保存 (Ctrl+S)"
            :disabled="active.saving"
            @click="saveProjectFile(false)"
          >
            <span
              v-if="activeHasUnsaved"
              class="chrome-save-dot"
              aria-hidden="true"
            />
            <span>{{ active.saving ? '保存中…' : '保存' }}</span>
          </button>
          <button
            class="chrome-action chrome-save-as"
            type="button"
            title="另存为 (Ctrl+Shift+S)"
            :disabled="active.saving"
            @click="saveProjectFile(true)"
          >
            <span>另存为</span>
          </button>
        </div>

        <button
          class="canvas-quota-pill"
          type="button"
          :title="quotaTooltip"
          aria-label="Anlas 余额与免费额度"
          :disabled="subscriptionState.loading"
          @click="refreshAccountQuota"
        >
          <Icon
            class="quota-sparkle"
            name="sparkle"
            :size="14"
            :class="{ 'spin-slow': subscriptionState.loading }"
          />
          <span class="quota-anlas">
            <AnimatedNumber
              v-if="balance !== null"
              :value="balance"
            />
            <template v-else>{{ subscriptionState.loading ? '…' : '—' }}</template>
          </span>
          <template v-if="freePercent !== undefined">
            <span
              class="quota-divider"
              aria-hidden="true"
            />
            <span class="quota-free">免费 {{ freePercent }}%</span>
          </template>
        </button>

        <div
          v-if="!isMac"
          class="window-actions"
          role="group"
          aria-label="窗口操作"
        >
          <button
            type="button"
            title="最小化"
            aria-label="最小化"
            @click="runWindowAction('minimize')"
          >
            <Icon
              name="minus"
              :size="14"
            />
          </button>
          <button
            type="button"
            title="最大化 / 还原"
            aria-label="最大化 / 还原"
            @click="runWindowAction('toggle-maximized')"
          >
            <span
              class="window-maximize-glyph"
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            class="window-close"
            title="关闭窗口"
            aria-label="关闭窗口"
            @click="runWindowAction('close')"
          >
            <Icon
              name="x"
              :size="14"
            />
          </button>
        </div>
      </div>
    </header>

    <section
      v-if="backupError || recoveryNotice || memoryPaused"
      class="canvas-recovery-notice"
      aria-live="polite"
    >
      <template v-if="backupError">
        <p>本机记忆尚未更新。{{ backupError }}</p>
        <button
          class="btn"
          type="button"
          @click="retryBackup"
        >
          重试备份
        </button>
        <button
          class="btn"
          type="button"
          @click="continueWithProjectFiles"
        >
          本次仅使用项目文件
        </button>
      </template>
      <p v-else-if="memoryPaused">
        本次已暂停本机记忆。请将需要保留的画布保存为 .npcanvas，AI 草稿和对话无法随本次关闭保留。
      </p>
      <template v-else>
        <details>
          <summary>查看上次画布的恢复详情</summary>
          <p>{{ recoveryNotice }}</p>
        </details>
        <button
          class="btn"
          type="button"
          @click="recoveryNotice = ''"
        >
          知道了
        </button>
      </template>
    </section>
    <div class="canvas-window-content">
      <div
        v-if="recoveryError"
        class="canvas-restore-state"
        role="alert"
      >
        <p>暂时无法恢复上次的画布。{{ recoveryError }}</p>
        <button
          type="button"
          class="btn"
          @click="restore"
        >
          重新读取
        </button>
        <button
          type="button"
          class="btn"
          @click="continueWithProjectFiles"
        >
          保留原记录，仅使用项目文件
        </button>
      </div>
      <p
        v-else-if="restoring"
        class="canvas-restore-state"
        role="status"
      >
        正在恢复画布…
      </p>
      <InfiniteCanvasView
        v-else
        ref="canvasView"
        :key="active.id"
        v-model:gallery-open="galleryOpen"
        v-model:ai-open="active.chat.open"
        :tab-id="active.id"
        :session="active.session"
        :chat="active.chat"
        :title="active.name"
        @exit="focusClassicWindow"
      />
    </div>

    <p
      v-if="commandStep || shellState.toast"
      class="toast"
      role="status"
    >
      {{ commandStep ? '外部 Agent · ' + commandStep : shellState.toast }}
    </p>
  </main>
  <ConfirmDialog
    v-if="closePrompt"
    :key="closePrompt.tabId"
    :title="closePrompt.title"
    :message="closePrompt.message"
    :confirm-label="closePrompt.dirty ? '保存并关闭' : '关闭'"
    :alternate-label="
      closePrompt.dirty ? (closePrompt.keepForNextOpen ? '保留到下次' : '不保存') : undefined
    "
    cancel-label="取消"
    @confirm="decideClose(closePrompt.dirty ? 'save' : 'discard')"
    @alternate="decideClose('discard')"
    @cancel="decideClose('cancel')"
  />
  <ConfirmDialog
    v-if="confirmation"
    :key="confirmation.id"
    :title="confirmation.title"
    :message="
      confirmation.cost
        ? confirmation.message
        : [confirmation.message, confirmation.detail].filter(Boolean).join('\n\n')
    "
    :cost="confirmation.cost"
    :confirm-label="confirmation.confirmLabel"
    @confirm="replyConfirmation(true)"
    @cancel="replyConfirmation(false)"
  />
</template>

<style scoped>
.canvas-recovery-notice {
  position: absolute;
  z-index: 9;
  top: calc(var(--canvas-chrome-height) + 8px);
  left: 50%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  width: max-content;
  max-width: min(660px, 74%);
  max-height: 40%;
  padding: 8px 12px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel, var(--bg));
  color: var(--text);
  transform: translateX(-50%);
}

.canvas-recovery-notice p {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-line;
}

.canvas-recovery-notice summary {
  cursor: pointer;
}

.canvas-restore-state {
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 12px;
  height: 100%;
  margin: 0;
  color: var(--text2);
}

.canvas-window {
  --canvas-chrome-height: 46px;
  --canvas-chrome-fill: color-mix(in srgb, var(--bg) 88%, transparent);
  --canvas-chrome-border: color-mix(in srgb, var(--line2) 86%, transparent);

  position: relative;
  height: 100%;
  min-width: 0;
  overflow: hidden;
  background: var(--side);
}

.canvas-window-content {
  position: absolute;
  inset: 0;
  min-width: 0;
  min-height: 0;
}

.canvas-topbar {
  position: absolute;
  z-index: 10;
  top: 0;
  right: 0;
  left: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: var(--canvas-chrome-height);
  padding: 6px 12px;
  pointer-events: none;
}

.canvas-window-mac .canvas-topbar {
  padding-left: 84px;
}

.canvas-topbar-start,
.canvas-drag-area,
.canvas-topbar-end {
  pointer-events: auto;
}

.canvas-topbar-start,
.canvas-topbar-end {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.canvas-topbar-start {
  flex: 100 1 0;
  height: 100%;
  -webkit-app-region: drag;
}

.canvas-topbar-end {
  flex: 0 0 auto;
}

.canvas-drag-area {
  flex: 1 0 24px;
  height: 100%;
  -webkit-app-region: drag;
  user-select: none;
}

.chrome-btn,
.canvas-tab-bar,
.canvas-file-group,
.canvas-quota-pill,
.window-actions {
  height: 32px;
  border: 1px solid var(--canvas-chrome-border);
  border-radius: 10px;
  background: var(--canvas-chrome-fill);
  box-shadow: var(--shadow-sm);
  backdrop-filter: blur(12px);
  -webkit-app-region: no-drag;
}

.chrome-btn {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 0 10px;
  color: var(--text2);
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-slow) var(--bounce);
}

.chrome-btn:hover {
  background: var(--bg);
  color: var(--text);
}

.chrome-btn:active {
  transform: scale(var(--press-sm));
}

.chrome-btn.active {
  color: var(--text);
}

.chrome-btn.active .icon {
  color: var(--pink-deep);
}

.chrome-back-icon {
  transform: rotate(180deg);
}

.canvas-tab-slot {
  display: flex;
  flex: 1 1 0;
  align-items: center;
  min-width: 108px;
  max-width: min(56vw, 760px);
  height: 100%;
  -webkit-app-region: drag;
}

/* 轨道按标签内容动态伸缩，标签少时收紧、放不下时由外层槽位限宽并按比例收窄。 */
.canvas-tab-bar {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  padding: 3px;
}

.canvas-tab-viewport {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

.canvas-tab-scroll {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  min-width: 0;
  overflow: auto hidden;
  scrollbar-width: none;
}

.canvas-tab-track {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 2px;
}

.canvas-tab-scroll::-webkit-scrollbar {
  display: none;
}

.canvas-tab {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 2px;
  height: 24px;
  padding: 0 6px 0 8px;
  overflow: hidden;
  border-radius: 7px;
  color: var(--text2);
  font-size: 12px;
  transition:
    width 200ms cubic-bezier(0.2, 0, 0, 1),
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-base) var(--ease-out);
}

.canvas-tab.tab-narrow:not(.current, :hover) .canvas-tab-close {
  display: none;
}

.canvas-tab.tab-tiny {
  justify-content: center;
  padding-inline: 3px;
}

.canvas-tab.tab-tiny.current .canvas-tab-trigger {
  display: none;
}

.canvas-tab.tab-tiny.current .canvas-tab-close {
  display: grid;
}

.canvas-tab.leaving {
  overflow: hidden;
  pointer-events: none;
}

.canvas-tab:hover {
  background: color-mix(in srgb, var(--hover) 82%, transparent);
  color: var(--text);
}

.canvas-tab.current {
  padding-right: 3px;
  background: var(--bg);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 2px rgb(20 20 30 / 8%);
}

.canvas-tab-trigger {
  display: inline-flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 5px;
  min-width: 0;
  height: 100%;
  padding-right: 2px;
}

.canvas-tab-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.canvas-tab-dirty {
  flex: 0 0 6px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--pink);
}

.canvas-tab-close {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  color: var(--muted);
  transition:
    opacity var(--dur-fast) var(--ease-out),
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-slow) var(--bounce);
}

.canvas-tab:not(.current) .canvas-tab-close {
  position: absolute;
  right: 3px;
  background: color-mix(in srgb, var(--hover) 92%, var(--bg));
  opacity: 0;
  pointer-events: none;
}

.canvas-tab:not(.current):hover .canvas-tab-close,
.canvas-tab:not(.current) .canvas-tab-close:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.canvas-tab-close:hover {
  background: var(--hover);
  color: var(--text);
}

.canvas-tab-add {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  color: var(--text2);
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    transform var(--dur-slow) var(--bounce);
}

.canvas-tab-add:hover {
  background: var(--hover);
  color: var(--text);
}

.canvas-tab-add:active,
.canvas-tab-close:active {
  transform: scale(var(--press-sm));
}

@media (prefers-reduced-motion: reduce) {
  .canvas-tab,
  .canvas-tab-add,
  .canvas-tab-close {
    transition: none;
  }
}

.canvas-file-group {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 2px;
  padding: 3px;
}

.chrome-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: 7px;
  color: var(--text2);
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.chrome-action:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.chrome-action:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.chrome-action.is-dirty {
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.chrome-action.is-dirty:hover:not(:disabled) {
  background: color-mix(in srgb, var(--pink-soft) 72%, var(--pink-line));
}

.chrome-save-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--pink);
}

.chrome-divider {
  width: 1px;
  height: 14px;
  margin: 0 2px;
  background: var(--line2);
}

/* ---------- 右上角积分与免费额度（即梦风格） ---------- */
.canvas-quota-pill {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  padding: 0 11px;
  border-radius: 999px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    transform var(--dur-slow) var(--bounce);
}

.canvas-quota-pill:hover:not(:disabled) {
  border-color: var(--pink-line);
  background: var(--bg);
}

.canvas-quota-pill:active:not(:disabled) {
  transform: scale(var(--press-sm));
}

.quota-sparkle {
  color: var(--pink-deep);
}

.quota-divider {
  width: 1px;
  height: 12px;
  background: var(--line2);
}

.quota-free {
  color: var(--ok);
  font-size: 11.5px;
  font-weight: 600;
}

.window-actions {
  display: flex;
  flex-shrink: 0;
  align-items: stretch;
  overflow: hidden;
}

.window-actions button {
  display: grid;
  width: 34px;
  place-items: center;
  color: var(--text2);
}

.window-actions button:hover {
  background: var(--hover);
  color: var(--text);
}

.window-actions .window-close:hover {
  background: var(--bad-soft);
  color: var(--bad);
}

.window-maximize-glyph {
  width: 10px;
  height: 10px;
  border: 1px solid currentcolor;
  border-radius: 1px;
}

@media (width <= 960px) {
  .chrome-brand-label,
  .chrome-save-as,
  .quota-free,
  .quota-divider {
    display: none;
  }

  .canvas-tab-bar {
    flex-basis: min(50vw, 420px);
    width: min(50vw, 420px);
    max-width: min(50vw, 420px);
  }
}
</style>
