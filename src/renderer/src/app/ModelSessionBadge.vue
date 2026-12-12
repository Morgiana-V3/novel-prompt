<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, useId } from 'vue'
import {
  MODEL_TASKS,
  type ModelRoundActivity,
  type ModelSessionState,
} from '@shared/prompts/model-session'
import { settingsState } from '../features/settings/state'
import { cleanErr } from '../shared/lib/format'
import { toast } from '../shared/lib/notifications'

const popover = useId()
const state = computed(() => settingsState.modelSession)
const paused = computed(() => state.value.mode === 'paused')
function describe(current?: ModelRoundActivity) {
  if (!current) {
    return '等待应用发起 AI 请求'
  }
  const status = {
    pending: '等待回复',
    received: '收到回复',
    cancelled: '已取消',
    failed: '未完成',
  }
  const details = [MODEL_TASKS[current.task], '第 ' + current.round + ' 轮', status[current.phase]]
  if (current.images) {
    details.push(current.images + ' 张图片')
  }
  if (current.tools.length) {
    details.push(current.tools.join('、'))
  }
  return details.join(' · ')
}
const activity = computed(() => describe(state.value.recent))
function update(next: ModelSessionState) {
  if (state.value.revision <= next.revision) {
    settingsState.modelSession = next
  }
}
let unsubscribe: (() => void) | undefined
onMounted(async () => {
  unsubscribe = window.api.onModelSessionChanged(update)
  update(await window.api.getModelSession())
})
onBeforeUnmount(() => unsubscribe?.())
async function restore() {
  try {
    update(await window.api.restoreModelProvider(state.value.revision))
    toast('已结束接管，后续请求使用设置中的 AI 接口')
  } catch (error) {
    toast(cleanErr(error))
  }
}
</script>

<template>
  <template v-if="state.mode !== 'off'">
    <button
      type="button"
      class="model-session-toggle"
      :class="{ paused }"
      :popovertarget="popover"
      :title="paused ? '接管已暂停，查看恢复选项' : state.agent + ' · ' + activity"
    >
      <span
        class="indicator"
        aria-hidden="true"
      />
      {{ paused ? 'AI 已暂停' : 'AI 接管中' }}<span v-if="state.pending">{{ state.pending }}</span>
    </button>
    <section
      :id="popover"
      popover="auto"
      class="model-session-info"
      aria-label="应用 AI 接管状态"
    >
      <strong>{{ paused ? '会话已断开' : state.agent }}</strong>
      <p v-if="paused">
        创作 AI 已暂停。助手可重新连接，也可恢复原模型接口。本轮请求不会自动重发。
      </p>
      <template v-else>
        <p>
          当前助手处理应用提交的文字、图片和工具结果。原模型接口已暂停。NovelAI 出图仍需单独执行。
        </p>
        <ol
          v-if="state.history?.length"
          class="summary"
          aria-label="近期模型调用"
          aria-live="polite"
        >
          <li
            v-for="item in state.history"
            :key="item.requestId"
            :title="item.taskId ? '任务 ' + item.taskId : undefined"
          >
            <time>{{ new Date(item.at).toLocaleTimeString('zh-CN', { hour12: false }) }}</time>
            {{ describe(item) }}
          </li>
        </ol>
        <div
          v-else
          class="summary"
          role="status"
        >
          {{ activity }}
        </div>
      </template>
      <button
        type="button"
        class="restore-provider"
        @click="restore"
      >
        {{ state.pending ? '取消待回复请求并恢复原接口' : '恢复原模型接口' }}
      </button>
    </section>
  </template>
</template>

<style scoped>
.model-session-toggle,
.restore-provider {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 10px;
  font-size: 12px;
  font-weight: 600;
  border-radius: 9px;
  -webkit-app-region: no-drag;
}

.model-session-toggle {
  flex: none;
  color: #087553;
  white-space: nowrap;
  background: var(--ok-soft);
  border: 1px solid transparent;
}

.model-session-toggle.paused {
  color: #8b5400;
  background: var(--alias-soft);
}

.model-session-toggle:hover {
  border-color: currentcolor;
}

.indicator {
  width: 6px;
  height: 6px;
  background: currentcolor;
  border-radius: 50%;
}

.model-session-info {
  position: fixed;
  inset: calc(var(--titlebar-safe-height) + 8px) 16px auto auto;
  box-sizing: border-box;
  width: min(380px, 90vw);
  max-height: calc(100vh - var(--titlebar-safe-height) - 24px);
  overflow-y: auto;
  margin: 0;
  padding: 16px;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text);
  overflow-wrap: anywhere;
  background: var(--bg);
  border: 1px solid var(--line2);
  border-radius: 14px;
  box-shadow: var(--shadow-pop);
  -webkit-app-region: no-drag;
}

.model-session-info p {
  margin: 6px 0;
  color: var(--text2);
}

.summary li + li {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--line2);
}

.summary time {
  margin-right: 4px;
  font-variant-numeric: tabular-nums;
  color: var(--text3);
}

.summary {
  margin: 0;
  list-style: none;
  padding: 8px 10px;
  font-size: 12px;
  color: var(--text2);
  background: var(--panel);
  border-radius: 8px;
}

.restore-provider {
  margin-top: 10px;
  color: var(--text);
  background: var(--bg);
  border: 1px solid var(--line2);
}

.restore-provider:hover {
  background: var(--hover);
}
</style>
