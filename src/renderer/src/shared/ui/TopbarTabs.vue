<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { prefersReducedMotion, useChromeTabs } from '../lib/use-chrome-tabs'
import Icon from './Icon.vue'

interface Tab {
  id: string
  title: string
  badge?: string
  closable?: boolean
  tooltip?: string
}

const props = defineProps<{
  tabs: readonly Tab[]
  activeId?: string
  label: string
  addTitle: string
  addDisabled?: boolean
  renamable?: boolean
}>()

const emit = defineEmits<{
  select: [id: string]
  close: [id: string]
  rename: [id: string, title: string]
  add: []
}>()

const strip = ref<HTMLElement>()
const track = ref<HTMLElement>()
const editing = ref('')
const name = ref('')
const inputs = ref<HTMLInputElement[]>([])
const {
  viewportRef: tabViewport,
  widthOf,
  unfreeze: unfreezeTabs,
  prepareClose: prepareTabClose,
  onTabEnter,
  onTabLeave,
} = useChromeTabs({
  items: () => props.tabs,
  tabClass: 'session-tab',
  maxWidth: 180,
  minWidth: 36,
  paddingLeft: 6,
  paddingRight: 3,
  chromeWidth: 38,
  reserved: () =>
    track.value && strip.value ? track.value.offsetWidth - strip.value.offsetWidth : 0,
  font: '600 12px ' + getComputedStyle(document.documentElement).fontFamily,
})

function sizeClass(id: string) {
  const width = widthOf(id)
  return { 'tab-narrow': width < 76, 'tab-tiny': width < 48 }
}

function reveal() {
  strip.value?.querySelector('.active')?.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  })
}

onMounted(reveal)
watch(() => props.activeId, reveal, { flush: 'post' })

function scroll(event: WheelEvent) {
  if (strip.value && !event.ctrlKey && event.deltaY && !event.deltaX) {
    event.preventDefault()
    strip.value.scrollLeft += event.deltaY
  }
}

async function rename(tab: Tab) {
  if (!props.renamable || tab.id !== props.activeId) {
    return
  }
  editing.value = tab.id
  name.value = tab.title
  await nextTick()
  inputs.value[0]?.select()
}

function finishRename() {
  if (editing.value) {
    emit('rename', editing.value, name.value)
    editing.value = ''
  }
}

function requestClose(id: string) {
  prepareTabClose(id)
  emit('close', id)
}
</script>

<template>
  <div
    ref="tabViewport"
    class="topbar-tabs-slot"
  >
    <div
      ref="track"
      class="topbar-tabs"
      role="group"
      :aria-label="label"
      @mouseleave="unfreezeTabs"
    >
      <slot name="before" />
      <div class="session-tab-viewport">
        <div
          ref="strip"
          class="session-tab-scroll"
          role="tablist"
          :aria-label="label"
          @wheel="scroll"
        >
          <TransitionGroup
            tag="div"
            class="session-tab-track"
            :css="false"
            @enter="onTabEnter"
            @leave="onTabLeave"
          >
            <div
              v-for="tab in tabs"
              :key="tab.id"
              class="session-tab"
              :data-tab-id="tab.id"
              :class="[
                sizeClass(tab.id),
                { active: tab.id === activeId, editing: editing === tab.id },
              ]"
              :style="{
                width: `${editing === tab.id ? Math.max(widthOf(tab.id), 120) : widthOf(tab.id)}px`,
              }"
              :title="tab.tooltip || tab.title"
              @mousedown.middle.prevent
              @auxclick.middle.prevent="tab.closable && requestClose(tab.id)"
            >
              <input
                v-if="editing === tab.id"
                ref="inputs"
                v-model="name"
                class="session-tab-input"
                aria-label="标签名称"
                maxlength="40"
                @keydown.enter.prevent="finishRename"
                @keydown.esc.prevent="editing = ''"
                @blur="finishRename"
              />
              <button
                v-else
                class="session-tab-trigger"
                role="tab"
                :aria-selected="tab.id === activeId"
                @click="emit('select', tab.id)"
                @dblclick="rename(tab)"
              >
                <span class="session-tab-title">{{ tab.title }}</span
                ><small v-if="tab.badge">{{ tab.badge }}</small>
              </button>
              <button
                v-if="tab.closable"
                class="session-tab-close"
                :aria-label="`关闭标签：${tab.title}`"
                title="关闭标签"
                @click="requestClose(tab.id)"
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
          class="session-tab-add"
          :title="addTitle"
          :aria-label="addTitle"
          :disabled="addDisabled"
          @click="emit('add')"
        >
          <Icon
            name="plus"
            :size="14"
          />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.topbar-tabs-slot {
  display: flex;
  flex: 1 1 0;
  align-items: center;
  min-width: 108px;
  max-width: 100%;
}

.topbar-tabs,
.session-tab-viewport,
.session-tab-scroll,
.session-tab-track,
.session-tab,
.session-tab-trigger {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 2px;
}

/* 轨道按标签内容动态伸缩，标签少时收紧、放不下时由外层槽位限宽并按比例收窄。 */
.topbar-tabs {
  flex: 0 1 auto;
  max-width: 100%;
  height: 32px;
  padding: 3px;
  border: 1px solid var(--chrome-border);
  border-radius: 10px;
  background: var(--panel);
  -webkit-app-region: no-drag;
}

.session-tab-viewport {
  flex: 0 1 auto;
}

.session-tab-scroll {
  flex: 0 1 auto;
  overflow: auto hidden;
  scrollbar-width: none;
}

.session-tab-track {
  flex: 0 0 auto;
}

.session-tab-scroll::-webkit-scrollbar {
  display: none;
}

.session-tab {
  position: relative;
  flex: 0 0 auto;
  height: 24px;
  padding: 0 6px;
  overflow: hidden;
  border-radius: 7px;
  color: var(--text2);
  transition:
    width 200ms cubic-bezier(0.2, 0, 0, 1),
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-base) var(--ease-out);
}

.session-tab.leaving {
  overflow: hidden;
  pointer-events: none;
}

.session-tab.active {
  padding-right: 3px;
  background: var(--bg);
  box-shadow: var(--shadow-sm);
  color: var(--text);
  font-weight: 600;
}

.session-tab.tab-narrow:not(.active, :hover) .session-tab-close {
  display: none;
}

.session-tab.tab-tiny {
  justify-content: center;
  padding-inline: 3px;
}

.session-tab.tab-tiny .session-tab-trigger small {
  display: none;
}

.session-tab.tab-tiny.active .session-tab-trigger {
  display: none;
}

.session-tab.tab-tiny.active .session-tab-close {
  display: grid;
}

.session-tab-trigger {
  flex: 1 1 auto;
  gap: 5px;
  height: 100%;
  padding: 0 2px;
  font-size: 12px;
}

.session-tab-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-tab-trigger small {
  flex: 0 0 auto;
  font-size: 10px;
  font-weight: 500;
  color: var(--muted);
}

.session-tab-input {
  width: 105px;
  height: 22px;
  padding: 0 4px;
}

.session-tab-add,
.session-tab-close {
  display: grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  color: var(--muted);
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    opacity var(--dur-fast) var(--ease-out),
    transform var(--dur-slow) var(--bounce);
}

.session-tab-close {
  width: 18px;
  height: 18px;
  opacity: 0.72;
}

.session-tab:not(.active) .session-tab-close {
  position: absolute;
  right: 3px;
  background: color-mix(in srgb, var(--hover) 92%, var(--bg));
  opacity: 0;
  pointer-events: none;
}

.session-tab:not(.active):hover .session-tab-close,
.session-tab:not(.active) .session-tab-close:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.session-tab.active .session-tab-close,
.session-tab-close:focus-visible {
  opacity: 1;
}

.session-tab:hover:not(.active),
.session-tab-close:hover,
.session-tab-add:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.session-tab-add:active:not(:disabled),
.session-tab-close:active {
  transform: scale(var(--press-sm));
}

@media (prefers-reduced-motion: reduce) {
  .session-tab,
  .session-tab-add,
  .session-tab-close {
    transition: none;
  }
}
</style>
