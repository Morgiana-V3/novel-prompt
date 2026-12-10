<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { SearchHit, TagCategory } from '@shared/tags/types'
import { CATEGORY_LABEL } from '@shared/tags/types'
import { cleanErr } from '../../shared/lib/format'
import { copy, reportError } from '../../shared/lib/notifications'
import Icon from '../../shared/ui/Icon.vue'
import Mascot from '../../shared/ui/Mascot.vue'
import TagCard from './components/TagCard.vue'
import { CAT_CLASS, tagState } from './state'

const props = defineProps<{
  pinned?: boolean
  standalone?: boolean
}>()

const pinAriaLabel = computed(() => {
  if (props.standalone) {
    return props.pinned ? '取消窗口置顶' : '窗口置顶'
  }
  return props.pinned ? '取消固定词库面板' : '固定词库面板'
})

const pinTitle = computed(() => {
  if (props.standalone) {
    return props.pinned ? '已置顶 · 始终悬浮在其他窗口上方' : '置顶窗口 · 方便随时对照查词'
  }
  return props.pinned ? '已固定 · 点击外部不收起' : '固定面板 · 点击外部不收起'
})

const emit = defineEmits<{
  togglePin: []
  detach: []
  minimize: []
  close: []
  openTagDownloads: []
}>()

const input = ref<HTMLInputElement>()
const query = ref('')
const cats = ref<TagCategory[]>([])
const hits = ref<SearchHit[]>([])
const allCats: TagCategory[] = [0, 1, 3, 4, 5, 100]
const examples = ['双马尾', 'school uniform', 'smw', '逆光', 'artist', '猫耳']
const pending = ref(false)
const searchError = ref('')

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

function focusInput() {
  input.value?.focus({ preventScroll: true })
}

onBeforeUnmount(() => {
  clearTimeout(timer)
  searchSeq++
})

defineExpose({ focusInput })
</script>

<template>
  <div :class="['tag-search-panel', { 'is-standalone': standalone }]">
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
          v-if="!standalone"
          type="button"
          class="icon-btn sm"
          aria-label="在独立浮窗中打开词库检索"
          title="独立窗口打开 · 可拖到任意位置参考"
          @click="emit('detach')"
        >
          <Icon
            name="popout"
            :size="14"
          />
        </button>
        <button
          type="button"
          class="icon-btn sm tsp-pin"
          :class="{ on: pinned }"
          :aria-pressed="pinned"
          :aria-label="pinAriaLabel"
          :title="pinTitle"
          @click="emit('togglePin')"
        >
          <Icon
            name="pin"
            :size="14"
          />
        </button>
        <button
          v-if="standalone"
          type="button"
          class="icon-btn sm"
          aria-label="最小化词库窗口"
          title="最小化"
          @click="emit('minimize')"
        >
          <Icon
            name="minus"
            :size="14"
          />
        </button>
        <button
          type="button"
          class="icon-btn sm tsp-close"
          aria-label="关闭词库检索"
          :title="standalone ? '关闭窗口' : '关闭（Esc）'"
          @click="emit('close')"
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
          @click="emit('openTagDownloads')"
        >
          {{ standalone ? '前往主窗口下载词库' : '前往设置下载词库' }}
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
  </div>
</template>

<style scoped>
.tag-search-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--bg);
}

.tsp-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  padding: 11px 10px 8px 14px;
}

.is-standalone .tsp-head {
  -webkit-app-region: drag;
  padding-top: 10px;
}

.tsp-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  color: var(--text);
  white-space: nowrap;
}

.tsp-title .icon {
  color: var(--pink);
}

.tsp-hint {
  color: var(--muted);
  font-size: 11.5px;
  white-space: nowrap;
}

.tsp-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  -webkit-app-region: no-drag;
}

.tsp-pin.on {
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.is-standalone .tsp-close:hover {
  background: var(--bad-soft);
  color: var(--bad);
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

/* 搜索框聚焦时沿用常态边框。 */
.tsp-input:focus,
.tsp-input:focus-visible {
  border-color: var(--line2);
  background: var(--bg);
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
</style>
