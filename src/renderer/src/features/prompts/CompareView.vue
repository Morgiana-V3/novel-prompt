<script setup lang="ts">
import { detachLeaving } from '../../shared/lib/list-motion'
import { promptState } from './state'
import { settingsState } from '../settings/state'
import { tagState } from '../tags/state'
import { shellState } from '../../shared/state/shell'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { AnalysisResult, AnalyzedToken } from '@shared/prompts/types'
import type { TagInfo } from '@shared/tags/types'
import { toast } from '../../shared/lib/notifications'
import { cleanErr } from '../../shared/lib/format'
import { readField, writeField, fieldLabel, fieldList, sameField, validField } from './actions'
import { type FieldRef } from './state'
import { formatPromptSpacing } from '@shared/prompts/format'
import { promptSelectionRanges, removePromptTokens } from '@shared/prompts/remove-tokens'
import { revealTextareaRange } from '../../shared/lib/reveal-textarea-range'
import { highlightTextareaRanges } from '../../shared/lib/textarea-highlights'
import TagCard from '../tags/components/TagCard.vue'
import Icon from '../../shared/ui/Icon.vue'
import Mascot from '../../shared/ui/Mascot.vue'
import { usePagePresentation } from '../../shared/lib/page-presentation'
const { navigate, editor, isActive } = usePagePresentation()

const analyzed = ref<{ key: string; result: AnalysisResult } | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined
let analysisEpoch = 0

/** 当前检查的是哪一段：主提示词 / 角色 N / 角色 N 负面 / 负面 */
const target = ref<FieldRef>({ kind: 'base' })
watch(
  () => promptState.focus,
  () => {
    if (validField(promptState.focus)) {
      target.value = { ...promptState.focus }
    }
  },
  { deep: true, immediate: true },
)
function activeTextarea() {
  const field = target.value
  if (field.kind === 'char') {
    return editor()
      ?.querySelectorAll('.char-block:not(.list-leave-active)')
      [field.index]?.querySelector<HTMLTextAreaElement>(
        `textarea[data-src="${field.neg ? 'neg' : 'pos'}"]`,
      )
  }
  return editor()?.querySelector<HTMLTextAreaElement>(
    `textarea[aria-label="${field.kind === 'base' ? '主提示词' : '负面提示词'}"]`,
  )
}
/** 角色负面只在有内容或正在检查时显示，避免切换条太长 */
const sections = computed(() =>
  fieldList().filter(
    (field) =>
      field.kind !== 'char' ||
      !field.neg ||
      readField(field).trim() ||
      sameField(field, target.value),
  ),
)
watch(
  () => promptState.characters.length,
  () => {
    if (!validField(target.value)) {
      target.value = { kind: 'base' }
    }
  },
)
const text = computed({
  get: () => readField(target.value),
  set: (text2: string) => writeField(target.value, text2),
})
// Hide stale offsets immediately, including switches between fields with identical text.
const analysisKey = computed(() =>
  JSON.stringify([
    target.value,
    text.value,
    settingsState.settings?.naiVersion,
    tagState.db?.tagCount,
  ]),
)
/*
 * 编辑提示词后先保留上一次的检查结果，新结果到了再整体替换：列表不再先清空闪成空状态，
 * 卡片按词条文本保持身份，只有真正新增 / 删除的卡片做进出动画，其余平滑补位。
 * 结果过期期间不允许替换、删除等操作（词条位置可能已变化）。
 */
const result = computed(() => analyzed.value?.result ?? null)
const resultStale = computed(() => !!analyzed.value && analyzed.value.key !== analysisKey.value)
const tokenKeys = computed(() => {
  const keys = new Map<AnalyzedToken, string>()
  const seen = new Map<string, number>()
  for (const token of result.value?.tokens ?? []) {
    const base = `${token.section}|${token.status}|${token.prefix ?? ''}${token.core}`
    const occurrence = seen.get(base) ?? 0
    seen.set(base, occurrence + 1)
    keys.set(token, `${base}#${occurrence}`)
  }
  return keys
})
const tokenKey = (token: AnalyzedToken) => tokenKeys.value.get(token) ?? token.raw
const selectedTokens = ref<AnalyzedToken[]>([])
const ctrlSelection = ref(false)
let clearHighlights: (() => void) | undefined
function clearSelection() {
  ctrlSelection.value = false
  selectedTokens.value = []
}
watch(
  () => [selectedTokens.value, ctrlSelection.value, isActive('compare')],
  () => {
    clearHighlights?.()
    clearHighlights = undefined
    const input = activeTextarea()
    if (input && ctrlSelection.value && selectedTokens.value.length && isActive('compare')) {
      clearHighlights = highlightTextareaRanges(
        input,
        promptSelectionRanges(input.value, selectedTokens.value),
        clearSelection,
      )
    }
  },
  { flush: 'post' },
)
onBeforeUnmount(() => clearHighlights?.())
watch(analysisKey, clearSelection, { flush: 'sync' })
const count = (field: FieldRef) =>
  readField(field)
    .split(/[,\n]/)
    .filter((text2) => text2.trim()).length

function select(field: FieldRef) {
  target.value = field
  promptState.focus = field
}

async function analyze() {
  const key = analysisKey.value
  const epoch = ++analysisEpoch
  try {
    const next = await window.api.analyze(text.value)
    if (epoch === analysisEpoch && key === analysisKey.value) {
      analyzed.value = { key, result: next }
    }
  } catch (error) {
    if (epoch === analysisEpoch && key === analysisKey.value) {
      toast(`检查失败：${cleanErr(error)}`)
    }
  }
}
watch(
  analysisKey,
  () => {
    analysisEpoch++
    clearTimeout(timer)
    timer = setTimeout(analyze, 200)
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  clearTimeout(timer)
  analysisEpoch++
})

const currentTokens = (tokens: AnalyzedToken[]) =>
  !resultStale.value &&
  tokens.length > 0 &&
  tokens.every((analyzedToken) => result.value?.tokens.includes(analyzedToken))

const groups = computed(() => {
  const analyzedToken = result.value?.tokens ?? []
  return {
    valid: analyzedToken.filter((analyzedToken2) => analyzedToken2.status === 'valid'),
    alias: analyzedToken.filter((analyzedToken2) => analyzedToken2.status === 'alias'),
    unknown: analyzedToken.filter((analyzedToken2) => analyzedToken2.status === 'unknown'),
    other: analyzedToken.filter(
      (analyzedToken2) => analyzedToken2.status === 'natural' || analyzedToken2.status === 'text',
    ),
  }
})

const bulkUnknown = computed(() => groups.value.unknown.filter((token) => !token.artistRole))
const bulkAliases = computed(() => groups.value.alias.filter((token) => !token.artistRole))

/** 检查摘要：只列有数量的项，问题排在前面；点一下滚动到对应分组 */
const summary = computed(() => {
  const stats = result.value?.stats
  if (!stats) {
    return []
  }
  return [
    {
      kind: 'unknown',
      label: '未收录',
      count: stats.unknown,
      title: '词库未收录，不代表模型一定不认识',
    },
    {
      kind: 'alias',
      label: '别名',
      count: stats.alias,
      title: '批量修正会保留画师串及其共用权重组',
    },
    {
      kind: 'other',
      label: '自然语言',
      count: stats.natural + stats.text,
      title: '句子或文字内容',
    },
    { kind: 'valid', label: '有效', count: stats.valid, title: '词库中的标准 tag' },
  ].filter((item) => item.count > 0)
})
const rightPane = ref<HTMLElement>()
function jump(kind: string) {
  rightPane.value
    ?.querySelector(`[data-group="${kind}"]`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function locate(analyzedToken: AnalyzedToken, event?: MouseEvent | KeyboardEvent) {
  if (!currentTokens([analyzedToken])) {
    return
  }
  if (event?.ctrlKey || event?.metaKey) {
    event.preventDefault()
    ctrlSelection.value = true
    selectedTokens.value = selectedTokens.value.includes(analyzedToken)
      ? selectedTokens.value.filter((token) => token !== analyzedToken)
      : [...selectedTokens.value, analyzedToken]
    ;(event.target as HTMLElement)
      ?.closest<HTMLElement>('.token-selectable')
      ?.focus({ preventScroll: true })
    const input = activeTextarea()
    input?.setSelectionRange(input.selectionEnd, input.selectionEnd)
    return
  }
  clearHighlights?.()
  clearHighlights = undefined
  ctrlSelection.value = false
  selectedTokens.value = []
  const el = activeTextarea()
  if (!el) {
    return
  }
  el.focus({ preventScroll: true })
  const ranges = promptSelectionRanges(el.value, [analyzedToken])
  const range = ranges.length === 1 ? ranges[0] : analyzedToken
  el.setSelectionRange(range.start, range.end)
  revealTextareaRange(el, range.start, range.end)
}

function removeSelected() {
  if (!currentTokens(selectedTokens.value)) {
    clearSelection()
    return
  }
  setPrompt(removePromptTokens(text.value, selectedTokens.value))
  clearSelection()
}
function selectionKey(event: KeyboardEvent) {
  if (
    (event.target as HTMLElement).closest('input, textarea, [contenteditable="true"]') ||
    event.isComposing
  ) {
    return
  }
  if (event.key === 'Escape') {
    clearSelection()
  } else if (
    ['Delete', 'Backspace'].includes(event.key) &&
    selectedTokens.value.length &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    event.preventDefault()
    event.stopPropagation()
    removeSelected()
  }
}

/** 通过 execCommand 写入文本框，保留原生撤销栈，误清空/误替换后可以 Ctrl+Z 恢复 */
function setPrompt(text: string) {
  const el = activeTextarea()
  if (el && el.offsetParent !== null && text !== el.value) {
    el.focus()
    el.select()
    const ok = text
      ? document.execCommand('insertText', false, text)
      : document.execCommand('delete')
    if (ok && el.value === text) {
      return
    }
  }
  writeField(target.value, text)
}

function replacement(analyzedToken: AnalyzedToken, tag: TagInfo): string {
  const resolvePrefix = () => {
    if (analyzedToken.prefix && analyzedToken.kind === 'action') {
      return analyzedToken.prefix
    }
    if (tag.category === 1) {
      return 'artist:' as const
    }
    return '' as const
  }
  const prefix = resolvePrefix()
  return prefix + tag.display
}

function applyReplacements(items: { t: AnalyzedToken; text: string }[]) {
  if (!currentTokens(items.map((item) => item.t))) {
    return false
  }
  let path = text.value
  for (const { t, text } of [...items].sort(
    (leftReplacement, rightReplacement) => rightReplacement.t.start - leftReplacement.t.start,
  )) {
    path = path.slice(0, t.start) + text + path.slice(t.end)
  }
  setPrompt(path)
  return true
}

function replaceWith(analyzedToken: AnalyzedToken, tag: TagInfo) {
  if (applyReplacements([{ t: analyzedToken, text: replacement(analyzedToken, tag) }])) {
    toast(`已替换为 ${tag.display}`)
  }
}

function fixAllAliases() {
  if (
    applyReplacements(
      bulkAliases.value.map((analyzedToken) => ({
        t: analyzedToken,
        text: replacement(analyzedToken, analyzedToken.aliasOf!),
      })),
    )
  ) {
    toast('已修正普通别名，保留画师串和共用权重组')
  }
}

function removeToken(analyzedToken: AnalyzedToken) {
  if (!currentTokens([analyzedToken])) {
    return
  }
  setPrompt(removePromptTokens(text.value, [analyzedToken]))
}

function removeAllUnknown() {
  if (!currentTokens(bulkUnknown.value)) {
    return
  }
  setPrompt(removePromptTokens(text.value, bulkUnknown.value))
  toast('已移除未收录的普通词，保留画师串和共用权重组，可 Ctrl+Z 撤销')
}

function formatPrompt() {
  if (!result.value || resultStale.value) {
    toast('正在检查画师串，请稍后再整理')
    return
  }
  setPrompt(formatPromptSpacing(text.value, result.value.tokens))
  toast('已整理格式，保留画师串和共用权重组')
}
</script>

<template>
  <div
    id="creation-panel-compare"
    role="tabpanel"
    aria-labelledby="creation-tab-compare"
    class="view compare"
  >
    <section
      ref="rightPane"
      class="pane right scroll"
      :class="{ 'compare-stale': resultStale }"
      @keydown="selectionKey"
    >
      <div class="section-tabs">
        <button
          v-for="field in sections"
          :key="fieldLabel(field)"
          :class="['section-tab', { on: sameField(field, target) }]"
          @click="select(field)"
        >
          {{ fieldLabel(field) }} <span class="section-count">{{ count(field) }}</span>
        </button>
      </div>
      <div
        v-if="result"
        class="check-toolbar"
      >
        <div
          class="stats check-summary"
          aria-label="检查结果"
        >
          <button
            v-for="item in summary"
            :key="item.kind"
            class="summary-item"
            :class="item.kind"
            :title="item.title"
            @click="jump(item.kind)"
          >
            <i></i>{{ item.label }}<b>{{ item.count }}</b>
          </button>
          <span
            v-if="!summary.length"
            class="muted small"
            >这一段还没有内容</span
          >
        </div>
        <div class="check-actions">
          <button
            v-if="selectedTokens.length > 1"
            class="btn ghost small"
            @click="removeSelected"
          >
            <Icon
              name="trash"
              :size="13"
            />删除所选
          </button>
          <button
            class="btn ghost small"
            @click="formatPrompt"
          >
            整理格式</button
          ><button
            class="btn ghost small"
            @click="navigate('ai')"
          >
            <Icon
              name="sparkle"
              :size="13"
            />交给 AI 调整
          </button>
        </div>
      </div>
      <p
        v-for="warning in new Set(result?.weightWarnings ?? [])"
        :key="warning"
        class="evidence-note warn"
      >
        {{ warning }}
      </p>
      <div
        v-if="!tagState.db?.loaded"
        class="empty"
      >
        <Mascot
          mood="sleep"
          motion="loop"
          :size="280"
        />
        <p>还没有 tag 数据哦，先去下载 Danbooru 的 tag 库吧</p>
        <button
          class="btn primary"
          @click="shellState.tab = 'settings'"
        >
          <Icon
            name="download"
            :size="16"
          />去下载
        </button>
      </div>
      <div
        v-else-if="!result?.tokens.length"
        class="empty"
      >
        <Mascot
          mood="reading"
          motion="loop"
          :size="280"
        />
        <p>在左边输入提示词，我会帮你一个个检查～</p>
      </div>

      <div
        v-if="groups.unknown.length"
        class="group"
        data-group="unknown"
      >
        <div class="group-head">
          <span class="group-badge unlisted"
            ><Icon
              name="book"
              :size="14"
              :stroke="2.2"
          /></span>
          <h3>词库未收录</h3>
          <span class="group-count">{{ groups.unknown.length }}</span>
          <button
            v-if="bulkUnknown.length"
            class="btn ghost small ml-auto"
            title="移除本组未收录的普通词，保留识别到的画师及其共用权重组。可用 Ctrl+Z 撤销"
            @click="removeAllUnknown"
          >
            <Icon
              name="trash"
              :size="14"
            />移除 {{ bulkUnknown.length }} 个普通词
          </button>
        </div>
        <p class="unlisted-hint">模型仍可能理解这些词。近似词按拼写推荐，替换前请核对含义。</p>
        <TransitionGroup
          tag="div"
          name="list"
          class="token-list list-motion"
          @before-leave="detachLeaving"
        >
          <div
            v-for="(group, index) in groups.unknown"
            :key="tokenKey(group)"
            class="unknown-item token-selectable"
            :class="{ 'token-selected': ctrlSelection && selectedTokens.includes(group) }"
            tabindex="0"
            role="button"
            :aria-pressed="ctrlSelection && selectedTokens.includes(group)"
            :style="{ '--i': index }"
            @keydown.enter.self.prevent="locate(group, $event)"
            @keydown.space.self.prevent="locate(group, $event)"
          >
            <div
              class="unknown-head"
              @click="locate(group, $event)"
            >
              <span
                class="tag-raw"
                :title="group.raw"
                >{{ group.raw }}</span
              >
              <span
                v-if="group.section"
                class="muted small"
                >第 {{ group.section + 1 }} 段</span
              >
              <button
                class="icon-btn sm ml-auto"
                :title="group.artistRole ? '单独移除这段画师相关内容' : '移除此词'"
                :aria-label="`移除 ${group.raw}`"
                @click.stop="removeToken(group)"
              >
                <Icon
                  name="x"
                  :size="14"
                />
              </button>
            </div>
            <div
              v-if="group.artistRole"
              class="muted small"
            >
              {{ group.warning || '与画师共用权重，批量操作会保留。' }}
            </div>
            <div
              v-else-if="group.suggestions?.length"
              class="suggest"
            >
              <span class="muted small">近似词</span>
              <button
                v-for="tag in group.suggestions"
                :key="tag.name"
                class="chip"
                @click="replaceWith(group, tag)"
              >
                {{ tag.display
                }}<span
                  v-if="tag.zh"
                  class="chip-zh"
                  >{{ tag.zh }}</span
                >
              </button>
            </div>
          </div>
        </TransitionGroup>
      </div>

      <div
        v-if="groups.alias.length"
        class="group"
        data-group="alias"
      >
        <div class="group-head">
          <span class="group-badge alias"
            ><Icon
              name="swap"
              :size="14"
              :stroke="2"
          /></span>
          <h3>别名 / 非标准写法</h3>
          <span class="group-count">{{ groups.alias.length }}</span>
          <button
            v-if="bulkAliases.length"
            class="btn ghost small ml-auto"
            @click="fixAllAliases"
          >
            <Icon
              name="check"
              :size="14"
            />{{ bulkAliases.length === groups.alias.length ? '全部修正' : '修正普通别名' }}
          </button>
        </div>
        <TransitionGroup
          tag="div"
          name="list"
          class="token-list list-motion"
          @before-leave="detachLeaving"
        >
          <div
            v-for="(group, index) in groups.alias"
            :key="tokenKey(group)"
            class="alias-item token-selectable"
            :class="{ 'token-selected': ctrlSelection && selectedTokens.includes(group) }"
            tabindex="0"
            role="button"
            :aria-pressed="ctrlSelection && selectedTokens.includes(group)"
            :style="{ '--i': index }"
            @keydown.enter.self.prevent="locate(group, $event)"
            @keydown.space.self.prevent="locate(group, $event)"
            @click="locate(group, $event)"
          >
            <div class="alias-source">
              <span
                class="tag-raw"
                :title="group.raw"
                >{{ group.raw }}</span
              >
              <span
                v-if="group.artistRole"
                class="muted small"
                >画师串 · 批量保留</span
              >
            </div>
            <span class="arrow"
              ><Icon
                name="arrow"
                :size="16"
            /></span>
            <TagCard :tag="group.aliasOf!" />
            <button
              class="btn small"
              @click.stop="replaceWith(group, group.aliasOf!)"
            >
              修正
            </button>
          </div>
        </TransitionGroup>
      </div>

      <div
        v-if="groups.valid.length"
        class="group"
        data-group="valid"
      >
        <div class="group-head">
          <span class="group-badge ok"
            ><Icon
              name="check"
              :size="14"
              :stroke="2.2"
          /></span>
          <h3>有效 tag</h3>
          <span class="group-count">{{ groups.valid.length }}</span>
          <button
            class="btn ghost small ml-auto"
            title="前往词库检索管理翻译"
            @click="shellState.tab = 'search'"
          >
            词库翻译
          </button>
        </div>
        <TransitionGroup
          tag="div"
          name="list"
          class="tag-grid list-motion"
          @before-leave="detachLeaving"
        >
          <div
            v-for="(group, indexItem) in groups.valid"
            :key="tokenKey(group)"
            class="valid-wrap token-selectable"
            :class="{ 'token-selected': ctrlSelection && selectedTokens.includes(group) }"
            tabindex="0"
            role="button"
            :aria-pressed="ctrlSelection && selectedTokens.includes(group)"
            @keydown.enter.self.prevent="locate(group, $event)"
            @keydown.space.self.prevent="locate(group, $event)"
          >
            <TagCard
              :tag="group.tag!"
              :weight="group.weight"
              :prefix="group.prefix"
              :index="indexItem"
              @click="locate(group, $event)"
            />
            <div
              v-if="group.warning"
              class="warn-line"
            >
              <Icon
                name="warn"
                :size="13"
              />{{ group.warning }}
            </div>
          </div>
        </TransitionGroup>
      </div>

      <div
        v-if="groups.other.length"
        class="group"
        data-group="other"
      >
        <div class="group-head">
          <span class="group-badge nl"
            ><Icon
              name="chat"
              :size="14"
              :stroke="2"
          /></span>
          <h3>自然语言 / 文字</h3>
          <span class="group-count">{{ groups.other.length }}</span>
        </div>
        <TransitionGroup
          tag="div"
          name="list"
          class="token-list list-motion"
          @before-leave="detachLeaving"
        >
          <div
            v-for="(group, index) in groups.other"
            :key="tokenKey(group)"
            class="nl-item token-selectable"
            :class="{ 'token-selected': ctrlSelection && selectedTokens.includes(group) }"
            tabindex="0"
            role="button"
            :aria-pressed="ctrlSelection && selectedTokens.includes(group)"
            :style="{ '--i': index }"
            @keydown.enter.self.prevent="locate(group, $event)"
            @keydown.space.self.prevent="locate(group, $event)"
            @click="locate(group, $event)"
          >
            <span :class="['badge', group.status]">{{
              group.status === 'text' ? '文字' : '句子'
            }}</span>
            <span>{{ group.prefix ?? '' }}{{ group.core }}</span>
            <div
              v-if="group.warning"
              class="warn-line"
            >
              <Icon
                name="warn"
                :size="13"
              />{{ group.warning }}
            </div>
          </div>
        </TransitionGroup>
      </div>
    </section>
  </div>
</template>

<style scoped>
.token-selectable {
  border-radius: 12px;
}

.token-selected:not(.valid-wrap),
.token-selected :deep(.tag-card) {
  border-color: var(--pink-line);
  background: var(--pink-soft);
  box-shadow: none;
}

.token-selected :deep(.tag-card:hover) {
  transform: none;
}

.token-selected:focus-visible {
  box-shadow: none;
}
</style>
