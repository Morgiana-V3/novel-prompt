<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { SearchHit, TagCategory } from '@shared/tags/types'
import { CATEGORY_LABEL } from '@shared/tags/types'
import { cleanErr } from '../../shared/lib/format'
import { copy, reportError } from '../../shared/lib/notifications'
import Icon from '../../shared/ui/Icon.vue'
import Mascot from '../../shared/ui/Mascot.vue'
import TagCard from './components/TagCard.vue'
import { CAT_CLASS, tagState } from './state'

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ openTagDownloads: [] }>()

const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const input = ref<HTMLInputElement>()
const pinned = ref(false)
const query = ref('')
const cats = ref<TagCategory[]>([])
const hits = ref<SearchHit[]>([])
const allCats: TagCategory[] = [0, 1, 3, 4, 5, 100]
const examples = ['双马尾', 'school uniform', 'smw', '逆光', 'artist', '猫耳']
const pending = ref(false)
const searchError = ref('')

const pos = ref({
  left: 232,
  bottom: 12,
  width: 420,
  maxHeight: 560,
  arrowBottom: 24,
  showArrow: true,
})

let timer: ReturnType<typeof setTimeout> | undefined
let searchSeq = 0

function copyTag(tagItem: SearchHit) {
  copy(tagItem.category === 1 ? 'artist:' + tagItem.display : tagItem.display).catch(reportError)
}

function toggleCategory(category: TagCategory) {
  const index = cats.value.indexOf(category)
  if (index >= 0) {
    cats.value.splice(index, 1)
  } else {
    cats.value.push(category)
  }
}

async function runSearch(requestId: number, keyword: string, categories: TagCategory[]) {
  try {
    const results = await window.api.search({ query: keyword, categories, limit: 120 })
    if (requestId === searchSeq) {
      hits.value = results
    }
  } catch (error) {
    if (requestId === searchSeq) {
      searchError.value = cleanErr(error)
    }
  } finally {
    if (requestId === searchSeq) {
      pending.value = false
    }
  }
}

watch(
  [query, cats],
  () => {
    const requestId = ++searchSeq
    clearTimeout(timer)
    const keyword = query.value.trim()
    hits.value = []
    searchError.value = ''
    pending.value = !!keyword
    if (keyword) {
      const categories = [...cats.value]
      timer = setTimeout(() => {
        runSearch(requestId, keyword, categories).catch(reportError)
      }, 150)
    }
  },
  { deep: true, flush: 'sync' },
)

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
    input.value?.focus({ preventScroll: true })
  },
  { flush: 'sync', immediate: true },
)

onBeforeUnmount(() => {
  clearTimeout(timer)
  searchSeq++
})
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
          <header class="tsp-head">
            <span class="tsp-title">
              <Icon
                name="tag"
                :size="15"
              />
              <b>词库检索</b>
            </span>
            <span class="tsp-hint">点击词条复制</span>
            <div class="tsp-actions">
              <button
                type="button"
                class="icon-btn sm tsp-pin"
                :class="{ on: pinned }"
                :aria-pressed="pinned"
                :aria-label="pinned ? '取消固定词库面板' : '固定词库面板'"
                :title="pinned ? '已固定 · 点击外部不收起' : '固定面板 · 点击外部不收起'"
                @click="pinned = !pinned"
              >
                <Icon
                  name="pin"
                  :size="14"
                />
              </button>
              <button
                type="button"
                class="icon-btn sm"
                aria-label="关闭词库检索"
                title="关闭（Esc）"
                @click="open = false"
              >
                <Icon
                  name="x"
                  :size="14"
                />
              </button>
            </div>
          </header>

          <div class="tsp-search">
            <div class="tsp-box">
              <Icon
                name="search"
                :size="16"
              />
              <input
                ref="input"
                v-model="query"
                class="tsp-input"
                placeholder="搜索中文、英文或拼音首字母"
              />
              <button
                v-if="query"
                type="button"
                class="icon-btn sm tsp-clear"
                aria-label="清空搜索"
                @click="query = ''"
              >
                <Icon
                  name="x"
                  :size="13"
                />
              </button>
            </div>
            <div class="tsp-cats">
              <button
                v-for="category in allCats"
                :key="category"
                type="button"
                :class="['chip', 'tsp-chip', CAT_CLASS[category], { on: cats.includes(category) }]"
                @click="toggleCategory(category)"
              >
                <span class="cat-dot"></span>{{ CATEGORY_LABEL[category] }}
              </button>
            </div>
          </div>

          <div
            class="scroll tsp-results"
            :aria-busy="pending"
          >
            <div
              v-if="hits.length"
              class="tsp-grid"
            >
              <div
                v-for="(tagItem, indexItem) in hits"
                :key="tagItem.name"
                class="hit-wrap"
                @contextmenu.prevent="copyTag(tagItem)"
              >
                <TagCard
                  :tag="tagItem"
                  :via-alias="tagItem.viaAlias"
                  :index="indexItem"
                  editable
                  @click="copyTag(tagItem)"
                />
              </div>
            </div>
            <div
              v-else-if="searchError"
              class="tsp-empty"
              role="alert"
            >
              <p>搜索失败：{{ searchError }}</p>
            </div>
            <div
              v-else-if="!pending && tagState.db && !tagState.db.loaded"
              class="tsp-empty"
            >
              <Mascot
                mood="point"
                motion="loop"
                :size="120"
              />
              <p>本机还没有 Danbooru 词库。</p>
              <button
                type="button"
                class="btn small accent"
                @click="openDownloads"
              >
                前往设置下载词库
              </button>
            </div>
            <div
              v-else-if="!pending && query.trim()"
              class="tsp-empty"
            >
              <Mascot
                mood="shrug"
                motion="loop"
                :size="120"
              />
              <p>未找到匹配「{{ query }}」的词条</p>
            </div>
            <div
              v-else-if="!pending"
              class="tsp-empty"
            >
              <Mascot
                mood="lookup"
                motion="loop"
                :size="112"
              />
              <p>{{ tagState.db?.loaded ? '输入关键词检索本地词库' : '正在读取词库状态…' }}</p>
              <div
                v-if="tagState.db?.loaded"
                class="tsp-suggest"
              >
                <button
                  v-for="example in examples"
                  :key="example"
                  type="button"
                  class="chip tsp-chip"
                  @click="query = example"
                >
                  {{ example }}
                </button>
              </div>
            </div>
          </div>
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

.tsp-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  padding: 11px 10px 8px 14px;
}

.tsp-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  color: var(--text);
}

.tsp-title .icon {
  color: var(--pink);
}

.tsp-hint {
  color: var(--muted);
  font-size: 11.5px;
}

.tsp-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}

.tsp-pin.on {
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.tsp-search {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
  padding: 0 12px 10px;
  border-bottom: 1px solid var(--line);
}

.tsp-box {
  position: relative;
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.tsp-box > .icon {
  position: absolute;
  left: 12px;
  color: var(--muted);
  pointer-events: none;
}

.tsp-input {
  width: 100%;
  height: 36px;
  padding: 0 36px;
  border: 1px solid var(--line2);
  border-radius: 999px;
  background: var(--panel);
  font-size: 13px;
}

.tsp-input::placeholder {
  color: var(--muted);
}

/* 词库搜索框不显示聚焦高亮，显式覆盖 base.css 的全局 focus-visible 轮廓。 */
.tsp-input:focus,
.tsp-input:focus-visible {
  border-color: var(--line2);
  background: var(--bg);
  outline: none !important;
}

.tsp-clear {
  position: absolute;
  right: 5px;
}

.tsp-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.tsp-chip {
  height: 24px;
  padding: 0 9px;
  font-size: 11.5px;
}

.tsp-results {
  flex: 1;
  min-height: 0;
  padding: 10px 12px 12px;
}

.tsp-grid {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.tsp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 240px;
  padding: 16px 8px;
  text-align: center;
  color: var(--muted);
  font-size: 12.5px;
}

.tsp-empty p {
  margin: 0;
}

.tsp-suggest {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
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
