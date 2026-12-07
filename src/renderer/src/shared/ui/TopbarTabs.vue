<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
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

const TAB_EASING = 'cubic-bezier(0.2, 0, 0, 1)'
const strip = ref<HTMLElement>()
const editing = ref('')
const name = ref('')
const inputs = ref<HTMLInputElement[]>([])

function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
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

function onTabEnter(element: Element, done: () => void) {
  const node = element as HTMLElement
  if (!node.classList.contains('session-tab') || prefersReducedMotion()) {
    done()
    return
  }
  const width = node.getBoundingClientRect().width
  node.style.overflow = 'hidden'
  node
    .animate(
      [
        { maxWidth: '0px', paddingLeft: '0px', paddingRight: '0px', opacity: 0 },
        { maxWidth: `${width}px`, paddingLeft: '3px', paddingRight: '3px', opacity: 1 },
      ],
      { duration: 200, easing: TAB_EASING },
    )
    .finished.then(
      () => {
        node.style.overflow = ''
        done()
      },
      () => {
        node.style.overflow = ''
        done()
      },
    )
}

function onTabLeave(element: Element, done: () => void) {
  const node = element as HTMLElement
  if (!node.classList.contains('session-tab') || prefersReducedMotion()) {
    done()
    return
  }
  const width = node.getBoundingClientRect().width
  node.classList.add('leaving')
  node
    .animate(
      [
        { maxWidth: `${width}px`, paddingLeft: '3px', paddingRight: '3px', opacity: 1 },
        { maxWidth: '0px', paddingLeft: '0px', paddingRight: '0px', opacity: 0 },
      ],
      { duration: 170, easing: TAB_EASING, fill: 'forwards' },
    )
    .finished.then(done, done)
}
</script>

<template>
  <div
    class="topbar-tabs"
    role="group"
    :aria-label="label"
  >
    <slot name="before" />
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
          :class="{ active: tab.id === activeId }"
          :title="tab.tooltip || tab.title"
          @mousedown.middle.prevent
          @auxclick.middle.prevent="tab.closable && emit('close', tab.id)"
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
            @click="emit('close', tab.id)"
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
</template>

<style scoped>
.topbar-tabs,
.session-tab-scroll,
.session-tab-track,
.session-tab,
.session-tab-trigger {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 2px;
}

.topbar-tabs {
  height: 32px;
  max-width: min(100%, 54vw, 860px);
  padding: 3px;
  border: 1px solid var(--chrome-border);
  border-radius: 10px;
  background: var(--panel);
}

.session-tab-scroll {
  overflow: auto hidden;
  scrollbar-width: none;
}

.session-tab-scroll::-webkit-scrollbar {
  display: none;
}

.session-tab {
  flex: none;
  height: 24px;
  max-width: 172px;
  padding: 0 3px;
  border-radius: 7px;
  color: var(--text2);
  transition:
    background-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-base) var(--ease-out);
}

.session-tab.leaving {
  overflow: hidden;
  pointer-events: none;
}

.session-tab.active {
  background: var(--bg);
  box-shadow: var(--shadow-sm);
  color: var(--text);
  font-weight: 600;
}

.session-tab-trigger {
  gap: 5px;
  height: 100%;
  padding: 0 4px;
  font-size: 12px;
}

.session-tab-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-tab-trigger small {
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
  opacity: 0.55;
}

.session-tab:hover .session-tab-close,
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
