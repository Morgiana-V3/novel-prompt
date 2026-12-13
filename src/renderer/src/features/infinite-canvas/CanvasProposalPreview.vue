<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../shared/ui/Icon.vue'
import { previewCanvasProposal } from './canvas-proposal-preview'
import { briefReplacement } from './canvas-proposal-changes'
import type { CanvasSession } from './session'
import type { CanvasChatMessage } from './canvas-ai-chat'

const props = defineProps<{
  session: CanvasSession
  proposal: NonNullable<CanvasChatMessage['proposal']>
}>()
defineEmits<{ apply: []; revise: [] }>()
const actionLabels = {
  created: '新建',
  updated: '修改',
  connected: '连接',
  disconnected: '断开',
  removed: '删除',
}
const preview = computed(() => previewCanvasProposal(props.session, props.proposal))
const heading = computed(() => {
  switch (preview.value.status) {
    case 'stale':
      return '方案已过期'
    case 'unavailable':
      return '方案暂不可用'
    case 'unchanged':
      return '画布已与方案一致'
    default:
      return `画布修改方案 · ${preview.value.differences.length} 个节点`
  }
})
const issue = computed(() => {
  if (preview.value.status === 'stale') {
    return preview.value.error.replace('，请根据最新画布重新提问。', '。')
  }
  return preview.value.error || (preview.value.status === 'pending' ? props.proposal.error : '')
})
const removed = computed(
  () => preview.value.differences.filter(({ target }) => target.action === 'removed').length,
)
</script>

<template>
  <section
    class="proposal-preview"
    :aria-label="heading"
    :data-status="preview.status"
  >
    <div class="proposal-heading">
      <Icon
        :name="preview.status === 'pending' ? 'sliders' : 'info'"
        :size="14"
      />
      <strong>{{ heading }}</strong>
      <span
        v-if="removed"
        class="proposal-remove"
        >含 {{ removed }} 项删除</span
      >
    </div>
    <p
      v-if="issue"
      class="proposal-issue"
      role="status"
    >
      {{ issue }}
    </p>
    <ul
      v-if="preview.differences.length"
      class="proposal-overview"
      aria-label="方案概览"
    >
      <li
        v-for="{ target, fields, anlasEstimate, presetWarnings } in preview.differences"
        :key="target.id"
      >
        <span
          class="proposal-action"
          :data-action="target.action"
          >{{ actionLabels[target.action] }}</span
        >
        <strong :title="target.title">{{ target.title }}</strong>
        <span
          v-if="anlasEstimate"
          class="proposal-estimate"
          title="按当前账户与本卡配置估算一批，含生图参考费。Vibe 首次编码另计，以执行时为准。"
          >{{ anlasEstimate }}</span
        >
        <span class="proposal-summary">{{ target.summary }}</span>
        <span
          v-if="target.action === 'updated' && briefReplacement(fields)"
          class="proposal-summary proposal-snippet"
          >{{ briefReplacement(fields) }}</span
        >
        <span
          v-for="warning in presetWarnings"
          :key="warning"
          class="proposal-warning"
          >{{ warning }}</span
        >
      </li>
    </ul>
    <details
      v-if="preview.differences.length"
      class="proposal-details"
    >
      <summary>
        <Icon
          class="proposal-chevron"
          name="chevron"
          :size="12"
        />
        <span>修改明细</span>
      </summary>
      <div class="proposal-rows">
        <div
          v-for="{ target, fields } in preview.differences"
          :key="target.id"
          class="proposal-node"
        >
          <div class="proposal-node-title">
            <span
              class="proposal-action"
              :data-action="target.action"
              >{{ actionLabels[target.action] }}</span
            >
            <Icon
              :name="target.icon"
              :size="14"
            /><strong>{{ target.title }}</strong>
          </div>
          <dl>
            <template
              v-for="field in fields"
              :key="field.label"
            >
              <dt>{{ field.label }}</dt>
              <dd>
                <span
                  v-if="field.before !== undefined"
                  class="proposal-before"
                  >{{ field.before }}</span
                ><span
                  v-if="field.before !== undefined && field.after !== undefined"
                  class="proposal-separator"
                >
                  → </span
                >{{ field.after }}
              </dd>
            </template>
          </dl>
        </div>
      </div>
    </details>
    <div
      v-if="preview.status === 'pending'"
      class="proposal-actions"
    >
      <button
        type="button"
        class="btn small accent proposal-apply"
        :disabled="proposal.applying"
        @click="$emit('apply')"
      >
        {{ proposal.applying ? '正在应用…' : '应用到画布' }}
      </button>
      <button
        class="btn small proposal-revise"
        type="button"
        :disabled="proposal.applying"
        @click="$emit('revise')"
      >
        重新拟定
      </button>
      <small>应用后手动执行</small>
    </div>
    <button
      v-if="preview.status === 'stale' || preview.status === 'unavailable'"
      type="button"
      class="btn small proposal-revise"
      @click="$emit('revise')"
    >
      用当前画布重新提问
    </button>
  </section>
</template>

<style scoped>
.proposal-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--line2);
  border-radius: 9px;
  background: var(--panel);
  color: var(--text2);
  font-size: 12px;
  line-height: 1.5;
}

.proposal-preview[data-status='pending'] {
  border-color: color-mix(in srgb, var(--pink-line) 72%, var(--line2));
  border-radius: 11px;
  background: var(--bg);
  box-shadow: var(--shadow-sm);
}

.proposal-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-top: 9px;
  border-top: 1px solid var(--line);
}

.proposal-heading,
.proposal-details summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}

.proposal-heading > svg,
.proposal-chevron {
  flex: none;
}

.proposal-heading strong {
  color: var(--text);
  font-size: 13px;
  font-weight: 650;
}

.proposal-overview {
  display: grid;
  gap: 8px;
  max-height: min(26vh, 208px);
  margin: 0;
  padding: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  list-style: none;
}

.proposal-overview li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 2px 7px;
  align-items: center;
}

.proposal-overview strong {
  overflow: hidden;
  color: var(--text);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proposal-summary {
  grid-column: 2 / -1;
  overflow-wrap: anywhere;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.proposal-estimate {
  color: var(--text2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.proposal-warning {
  grid-column: 2 / -1;
  overflow-wrap: anywhere;
  color: var(--bad);
  font-size: 11px;
}

.proposal-snippet {
  color: var(--text);
  user-select: text;
}

.proposal-actions small {
  color: var(--text2);
  font-size: 11px;
}

.proposal-remove {
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--bad-soft);
  color: var(--bad);
  font-size: 11px;
}

.proposal-apply {
  font-weight: 620;
}

.proposal-issue {
  margin: 0;
  overflow-wrap: anywhere;
  user-select: text;
}

.proposal-details summary {
  width: fit-content;
  max-width: 100%;
  cursor: pointer;
  list-style: none;
  border-radius: 4px;
}

.proposal-details summary::-webkit-details-marker {
  display: none;
}

.proposal-chevron {
  transition: transform var(--dur-fast) var(--ease-out);
}

.proposal-details[open] .proposal-chevron {
  transform: rotate(90deg);
}

.proposal-rows {
  max-height: min(32vh, 250px);
  overflow-y: auto;
  overscroll-behavior: contain;
  margin-top: 5px;
  border-top: 1px solid var(--line2);
}

.proposal-node {
  padding: 7px 0 2px;
  overflow-wrap: anywhere;
}

.proposal-node-title {
  display: flex;
  align-items: center;
  gap: 6px;
}

.proposal-action {
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, currentcolor 9%, var(--bg));
  color: var(--pink-deep);
  font-size: 11px;
}

.proposal-action[data-action='created'] {
  color: var(--ok);
}

.proposal-action[data-action='connected'] {
  color: #42759c;
}

.proposal-action[data-action='disconnected'] {
  color: #996830;
}

.proposal-action[data-action='removed'] {
  color: var(--bad);
}

.proposal-node-title strong {
  color: var(--text);
  font-weight: 600;
}

.proposal-node dl {
  display: grid;
  grid-template-columns: fit-content(6em) minmax(0, 1fr);
  gap: 5px 8px;
  margin: 4px 0;
}

.proposal-node dd {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--text);
  user-select: text;
}

.proposal-before {
  text-decoration: line-through;
}

.proposal-before,
.proposal-separator {
  color: var(--text2);
}

.proposal-revise {
  justify-self: start;
}

@media (prefers-reduced-motion: reduce) {
  .proposal-chevron {
    transition: none;
  }
}
</style>
