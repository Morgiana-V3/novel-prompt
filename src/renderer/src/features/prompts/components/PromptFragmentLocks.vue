<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  fragmentLabel,
  type FragmentLock,
  type FragmentSelection,
} from '@shared/prompts/fragment-locks'
import Icon from '../../../shared/ui/Icon.vue'
import { toast } from '../../../shared/lib/notifications'
import { cleanErr } from '../../../shared/lib/format'
import { promptState } from '../state'
import {
  fragmentIssues,
  pendingFragment,
  updateFragmentLocks,
  readSelection,
  revealFragment,
} from '../fragment-locks'

const root = ref<HTMLElement>()
const expanded = ref(true)
const locks = computed(() => promptState.fragmentLocks)
const selection = ref<FragmentSelection>()
const issues = computed(
  () => new Map(fragmentIssues.value.map((issue) => [issue.index, issue.reason])),
)
const editor = () => root.value?.closest('.creation-editor')

function syncSelection() {
  selection.value = readSelection(editor())
}
onMounted(() => {
  document.addEventListener('selectionchange', syncSelection)
  document.addEventListener('select', syncSelection, true)
  document.addEventListener('focusin', syncSelection)
})
onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', syncSelection)
  document.removeEventListener('select', syncSelection, true)
  document.removeEventListener('focusin', syncSelection)
})
watch(locks, () => {
  expanded.value = true
  selection.value = undefined
})

function lockSelection() {
  const input = document.activeElement
  const target = readSelection(editor(), input)
  if (!target) {
    return
  }
  try {
    updateFragmentLocks([target])
    if (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) {
      input.setSelectionRange(input.selectionEnd, input.selectionEnd)
    }
    toast('已锁定' + fragmentLabel(target) + '中的选区')
  } catch (error) {
    toast(cleanErr(error))
  }
}
function unlock(index: number) {
  updateFragmentLocks([], [index])
}
function locate(lock: FragmentLock) {
  if (!revealFragment(editor(), lock)) {
    toast('原文或位置已变，请检查后解锁并重新选择')
  }
}
const hint = computed(() => {
  const selected = pendingFragment.value ?? selection.value
  if (selected) {
    return fragmentLabel(selected) + ' · ' + selected.text
  }
  if (issues.value.size) {
    return issues.value.size + ' 处原文有变，请恢复或解锁'
  }
  if (locks.value.length) {
    return '智能优化会保留原文和顺序'
  }
  return '选中提示词后锁定，智能优化时保留原文'
})
</script>

<template>
  <div
    ref="root"
    class="fragment-bar"
    :class="{ pending: !!pendingFragment }"
  >
    <div class="fragment-header">
      <button
        class="btn small"
        :class="{ accent: !!selection }"
        :disabled="!selection"
        @mousedown.prevent
        @click="lockSelection"
      >
        <Icon
          name="lock"
          :size="14"
        />{{ pendingFragment ? '核对选区' : '锁定选区' }}
      </button>
      <span
        class="fragment-hint"
        :class="{ invalid: issues.size && !selection }"
        :title="hint"
        >{{ hint }}</span
      >
      <button
        v-if="locks.length"
        class="fragment-count"
        :aria-expanded="expanded"
        @mousedown.prevent
        @click="expanded = !expanded"
      >
        已锁 {{ locks.length }} 处<Icon
          name="chevron"
          :size="13"
        />
      </button>
    </div>
    <div
      v-if="expanded && locks.length"
      class="fragment-list scroll"
    >
      <div
        v-for="(lock, index) in locks"
        :key="index"
        class="fragment"
        :class="{ invalid: issues.has(index) }"
      >
        <button
          class="locate"
          :title="issues.get(index) || '定位原文 · ' + lock.text"
          @click="locate(lock)"
        >
          <Icon
            v-if="issues.has(index)"
            name="warn"
            :size="13"
          />
          <span>{{ fragmentLabel(lock) }}</span>
          <b>{{ lock.text }}</b>
          <span v-if="lock.count > 1">×{{ lock.count }}</span>
        </button>
        <button
          class="unlock"
          :title="'解锁 · ' + lock.text"
          :aria-label="'解锁' + fragmentLabel(lock) + ' ' + lock.text"
          @click="unlock(index)"
        >
          <Icon
            name="x"
            :size="13"
          />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fragment-bar {
  position: sticky;
  top: 0;
  z-index: 3;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--bg);
  color: var(--muted);
  font-size: 12px;
}

.fragment-bar.pending {
  border-color: var(--pink-line);
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.fragment-header,
.fragment-list,
.fragment,
.fragment-count,
.locate,
.unlock {
  display: flex;
  align-items: center;
  min-width: 0;
}

.fragment-header {
  gap: 10px;
}

.fragment-header .btn {
  flex-shrink: 0;
  height: 26px;
  padding: 0 8px;
  font-size: 12px;
  box-shadow: none;
}

.fragment-hint,
.locate b {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fragment-hint {
  flex: 1;
}

.fragment-count {
  gap: 3px;
  color: var(--pink-deep);
  font-weight: 600;
}

.fragment-count[aria-expanded='true'] .icon {
  transform: rotate(90deg);
}

.fragment-list {
  flex-wrap: wrap;
  gap: 6px;
  max-height: 84px;
  margin-top: 6px;
}

.fragment {
  max-width: 100%;
  border-radius: 6px;
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.fragment.invalid {
  background: var(--bad-soft);
}

.invalid {
  color: var(--bad);
}

.locate,
.unlock {
  height: 24px;
  gap: 6px;
  padding: 0 6px;
  border-radius: inherit;
  color: inherit;
}

.locate span,
.unlock {
  flex-shrink: 0;
}

.locate b {
  color: var(--text);
  font-weight: 500;
}

.unlock:hover,
.locate:hover {
  background: color-mix(in srgb, currentcolor 10%, transparent);
}
</style>
