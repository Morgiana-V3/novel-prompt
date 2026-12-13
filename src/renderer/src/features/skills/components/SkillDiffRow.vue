<script setup lang="ts">
import { computed } from 'vue'
import type { SkillDiffFile, SkillHunk } from '@shared/skills/merge'

const props = defineProps<{
  file: SkillDiffFile
  hunk: SkillHunk
  selected: boolean
  busy: boolean
}>()
const emit = defineEmits<{ toggle: [] }>()
const change = computed(() => {
  const { file, hunk } = props
  const before = file.mine.slice(hunk.mine, hunk.mineEnd).join('\n')
  const after = file.builtin.slice(hunk.builtin, hunk.builtinEnd).join('\n')
  const created = hunk.mine === hunk.mineEnd
  const removed = hunk.builtin === hunk.builtinEnd
  let start = 0
  let end = 0
  // 单条长规则只突出实际变化的中段，保留整行作为上下文。
  if (
    before &&
    after &&
    hunk.mineEnd - hunk.mine === 1 &&
    hunk.builtinEnd - hunk.builtin === 1 &&
    before.length + after.length <= 24000
  ) {
    const left = Array.from(before)
    const right = Array.from(after)
    const limit = Math.min(left.length, right.length)
    while (start < limit && left[start] === right[start]) {
      start++
    }
    while (start + end < limit && left[left.length - end - 1] === right[right.length - end - 1]) {
      end++
    }
    start = left.slice(0, start).join('').length
    end = left.slice(left.length - end).join('').length
  }
  function side(label: string, text: string, from: number, to: number, empty: string) {
    const range = from + 1 === to ? String(to) : from + 1 + '–' + to
    const lines = from === to ? '' : '第 ' + range + ' 行'
    const placeholder = text.trim() ? '' : '（空行）'
    return {
      label,
      lines,
      empty: from === to ? empty : placeholder,
      head: text.slice(0, start),
      mark: text.slice(start, text.length - end),
      tail: text.slice(text.length - end),
    }
  }
  const adopt = created ? '加入内置段落' : '采用内置段落'
  const insertAt =
    hunk.mine === file.mine.length
      ? '在个人版末尾添加'
      : '在个人版第 ' + (hunk.mine + 1) + ' 行前添加'
  const neighbor =
    created && !file.added
      ? file.mine
          .slice(Math.max(0, hunk.mine - 4), hunk.mine)
          .reverse()
          .find((line) => line.trim())
      : undefined
  return {
    action: removed ? '移除个人段落' : adopt,
    removed,
    sides: [
      {
        ...side('个人版', before, hunk.mine, hunk.mineEnd, file.added ? '新增参考文件' : insertAt),
        neighbor,
      },
      side('内置版', after, hunk.builtin, hunk.builtinEnd, '内置版不含这段内容'),
    ],
  }
})
</script>

<template>
  <article
    class="hunk"
    :data-hunk="hunk.id"
    :class="{ selected }"
  >
    <header>
      <label :class="{ removal: change.removed }">
        <input
          type="checkbox"
          :checked="selected"
          :disabled="busy"
          @change="emit('toggle')"
        />
        {{ change.action }}
      </label>
      <span :title="hunk.section">{{ hunk.section }}</span>
    </header>
    <div class="rule-columns">
      <div
        v-for="item in change.sides"
        :key="item.label"
        class="rule-text"
      >
        <span class="line-label">{{ item.label }}　{{ item.lines }}</span>
        <span
          v-if="'neighbor' in item && item.neighbor"
          class="neighbor selectable"
          >{{ item.neighbor }}</span
        >
        <span
          v-if="item.empty"
          class="placeholder"
          >{{ item.empty }}</span
        >
        <pre
          v-else
          class="selectable">{{ item.head }}<mark>{{ item.mark }}</mark>{{ item.tail }}</pre>
      </div>
    </div>
  </article>
</template>

<style scoped>
.hunk {
  overflow: hidden;
  border: 1px solid var(--line2);
  border-radius: 12px;
  background: var(--bg);
  transition: border-color var(--dur-fast) var(--ease-out);
}

.hunk.selected {
  border-color: var(--pink-line);
}

header,
label {
  display: flex;
  gap: 8px;
  align-items: center;
}

header {
  justify-content: space-between;
  padding: 9px 14px;
  background: var(--panel);
  font-size: 12px;
}

.selected header {
  background: var(--pink-soft);
}

label {
  flex-shrink: 0;
  cursor: pointer;
  font-weight: 600;
}

.removal {
  color: var(--bad);
}

header span {
  overflow: hidden;
  color: var(--muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rule-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-top: 1px solid var(--line);
}

.rule-text {
  min-width: 0;
  padding: 11px 14px 14px;
}

.rule-text + .rule-text {
  border-left: 1px solid var(--line);
}

.line-label,
.placeholder {
  display: block;
  margin-bottom: 6px;
  color: var(--muted);
  font-size: 12px;
}

.placeholder {
  margin: 0;
}

.neighbor {
  display: -webkit-box;
  margin-bottom: 8px;
  overflow: hidden;
  color: var(--text2);
  line-height: 1.7;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

pre {
  margin: 0;
  font: inherit;
  line-height: 1.75;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

mark {
  padding: 1px 0;
  border-radius: 2px;
  background: var(--bad-soft);
  color: inherit;
}

.rule-text + .rule-text mark {
  background: var(--ok-soft);
}

@media (width < 720px) {
  .rule-columns {
    grid-template-columns: minmax(0, 1fr);
  }

  .rule-text + .rule-text {
    border-top: 1px solid var(--line);
    border-left: none;
  }
}
</style>
