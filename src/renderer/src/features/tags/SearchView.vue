<script setup lang="ts">
import { promptState, setPromptFocus } from '../prompts/public/draft'
import { tagState } from './state'
import { shellState } from '../../shared/state/shell'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { SearchHit, TagCategory } from '@shared/tags/types'
import { CATEGORY_LABEL } from '@shared/tags/types'
import { CAT_CLASS } from './state'
import { appendTag, fieldList, fieldLabel, sameField } from '../prompts/public/editing'
import { copy } from '../../shared/lib/notifications'
import { cleanErr } from '../../shared/lib/format'
import TagCard from './components/TagCard.vue'
import Icon from '../../shared/ui/Icon.vue'
import Mascot from '../../shared/ui/Mascot.vue'
import ThemeSelect from '../../shared/ui/ThemeSelect.vue'

const emit = defineEmits<{ openTagDownloads: [] }>()

/** tag 加到哪里：默认是最近编辑过的输入框 */
const fields = computed(() => fieldList())
const targetIndex = computed(() =>
  Math.max(
    0,
    fields.value.findIndex((field) => sameField(field, promptState.focus)),
  ),
)
function setTarget(i: number) {
  const field = fields.value[Number(i)]
  if (field) {
    setPromptFocus(field)
  }
}

const query = ref('')
const cats = ref<TagCategory[]>([])
const hits = ref<SearchHit[]>([])
const allCats: TagCategory[] = [0, 1, 3, 4, 5, 100]
const examples = ['双马尾', 'school uniform', 'smw', '逆光', 'artist', '猫耳']
let timer: ReturnType<typeof setTimeout> | undefined
let searchSeq = 0
const pending = ref(false)
const searchError = ref('')

async function run(requestId: number, keyword: string, categories: TagCategory[]) {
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
      timer = setTimeout(() => run(requestId, keyword, categories), 150)
    }
  },
  { deep: true, flush: 'sync' },
)
onBeforeUnmount(() => {
  clearTimeout(timer)
  searchSeq++
})

function toggle(category: TagCategory) {
  const i = cats.value.indexOf(category)
  if (i >= 0) {
    cats.value.splice(i, 1)
  } else {
    cats.value.push(category)
  }
}

// 视图用 v-show 常驻，autofocus 只在首次生效；切到搜索页时手动聚焦
const input = ref<HTMLInputElement>()
watch(
  () => shellState.tab,
  async (tab) => {
    if (tab !== 'search') {
      return
    }
    await nextTick()
    input.value?.focus()
  },
)
</script>

<template>
  <div class="view search">
    <div class="search-box">
      <Icon
        name="search"
        :size="19"
      />
      <input
        ref="input"
        v-model="query"
        class="search-input"
        placeholder="搜搜看：双马尾 / twin tails / smw"
        autofocus
      />
      <button
        v-if="query"
        class="icon-btn sm clear"
        @click="query = ''"
      >
        <Icon
          name="x"
          :size="14"
        />
      </button>
    </div>
    <div class="cat-filter">
      <button
        v-for="c in allCats"
        :key="c"
        :class="['chip', CAT_CLASS[c], { on: cats.includes(c) }]"
        @click="toggle(c)"
      >
        <span class="cat-dot"></span>{{ CATEGORY_LABEL[c] }}
      </button>
      <span class="hint ml-auto">
        <span class="add-target">
          添加到
          <ThemeSelect
            class="sm"
            :model-value="targetIndex"
            :options="fields.map((f, i) => ({ value: i, label: fieldLabel(f) }))"
            aria-label="添加提示词到"
            @update:model-value="setTarget"
          />
        </span>
      </span>
    </div>

    <div
      class="scroll search-results"
      :aria-busy="pending"
    >
      <div
        v-if="hits.length"
        class="tag-grid wide"
      >
        <div
          v-for="(tagItem, indexItem) in hits"
          :key="tagItem.name"
          class="hit-wrap"
          @contextmenu.prevent="
            copy(tagItem.category === 1 ? 'artist:' + tagItem.display : tagItem.display)
          "
        >
          <TagCard
            :tag="tagItem"
            :via-alias="tagItem.viaAlias"
            :index="indexItem"
            editable
            @click="appendTag(tagItem.display, tagItem.category)"
          />
        </div>
      </div>
      <div
        v-else-if="searchError"
        class="empty"
        role="alert"
      >
        <p>搜索失败：{{ searchError }}</p>
      </div>
      <div
        v-else-if="!pending && tagState.db && !tagState.db.loaded"
        class="empty"
      >
        <Mascot
          mood="point"
          motion="loop"
          :size="220"
        />
        <p>本机还没有 Danbooru 词库。</p>
        <button
          class="btn accent"
          @click="emit('openTagDownloads')"
        >
          前往设置下载词库
        </button>
      </div>
      <div
        v-else-if="!pending && query.trim()"
        class="empty"
      >
        <Mascot
          mood="shrug"
          motion="loop"
          :size="220"
        />
        <p>没找到「{{ query }}」，换个说法试试？</p>
      </div>
      <div
        v-else-if="!pending"
        class="empty"
      >
        <Mascot
          mood="lookup"
          motion="loop"
          :size="220"
        />
        <p>{{ tagState.db?.loaded ? '想找什么 tag？试试这些：' : '正在读取词库状态…' }}</p>
        <div
          v-if="tagState.db?.loaded"
          class="suggest center"
        >
          <button
            v-for="e in examples"
            :key="e"
            class="chip"
            @click="query = e"
          >
            {{ e }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
