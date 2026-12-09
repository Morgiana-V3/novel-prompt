<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import {
  aiProfileConfigured,
  aiProfileLabel,
  resolveAiProfiles,
} from '@shared/settings/ai-profiles'
import { modelVision, visionProvider } from '@shared/settings/vision'
import type { AiModelProfile } from '@shared/settings/types'
import { cleanErr } from '../../shared/lib/format'
import { toast } from '../../shared/lib/notifications'
import { shellState } from '../../shared/state/shell'
import Icon from '../../shared/ui/Icon.vue'
import { selectAiProfile, settingsState } from './state'

const props = defineProps<{
  disabled?: boolean
  compact?: boolean
  onManage?: () => void
}>()

const id = useId()
const trigger = ref<HTMLButtonElement>()
const menu = ref<HTMLElement>()
const opened = ref(false)
const busy = ref(false)
const side = ref<'top' | 'bottom'>('top')
const position = ref({ left: '0px', top: '0px' })

const resolved = computed(() => resolveAiProfiles(settingsState.settings))
const profiles = computed(() => resolved.value.profiles)
const active = computed(() => resolved.value.active)
const configured = computed(() => (active.value ? aiProfileConfigured(active.value) : false))
const activeText = computed(() =>
  active.value && configured.value ? aiProfileLabel(active.value) : '配置 AI 模型',
)

function hasVision(profile: AiModelProfile): boolean {
  return modelVision(profile.model) === 'yes' || Boolean(visionProvider(profile))
}

function place() {
  const bounds = trigger.value?.getBoundingClientRect()
  const pop = menu.value
  if (!bounds || !pop) {
    return
  }
  pop.style.left = '0px'
  pop.style.top = '0px'
  const width = pop.offsetWidth || 244
  const height = pop.offsetHeight || 160
  const left = Math.round(Math.max(8, Math.min(bounds.right - width, innerWidth - width - 8)))
  const fitsAbove = bounds.top - height - 8 >= 48
  const fitsBelow = bounds.bottom + height + 8 <= innerHeight - 8
  const preferTop = fitsAbove || !fitsBelow
  side.value = preferTop ? 'top' : 'bottom'
  const top = Math.round(
    preferTop
      ? Math.max(8, bounds.top - height - 6)
      : Math.min(innerHeight - height - 8, bounds.bottom + 6),
  )
  position.value = { left: `${left}px`, top: `${top}px` }
}

function toggle() {
  if (props.disabled || busy.value) {
    return
  }
  menu.value?.togglePopover()
}

async function onToggle(event: ToggleEvent) {
  opened.value = event.newState === 'open'
  if (opened.value) {
    await nextTick()
    place()
  }
}

async function choose(profile: AiModelProfile) {
  menu.value?.hidePopover()
  if (profile.id === active.value?.id || busy.value) {
    return
  }
  busy.value = true
  try {
    await selectAiProfile(profile.id)
    toast(`已切换 AI 模型：${aiProfileLabel(profile)}`)
  } catch (error) {
    toast(`切换模型失败：${cleanErr(error)}`)
  } finally {
    busy.value = false
  }
}

function openSettings() {
  menu.value?.hidePopover()
  if (props.onManage) {
    props.onManage()
    return
  }
  settingsState.settingsAnchor = 'ai'
  shellState.tab = 'settings'
}
</script>

<template>
  <button
    ref="trigger"
    type="button"
    class="ai-model-picker-trigger"
    :class="{ compact, unconfigured: !configured, open: opened }"
    :disabled="disabled || busy"
    :aria-expanded="opened"
    :aria-controls="id"
    aria-haspopup="listbox"
    @click="toggle"
  >
    <span class="amp-label">{{ activeText }}</span>
    <Icon
      name="chevron"
      :size="11"
      class="amp-chev"
    />
  </button>

  <div
    :id="id"
    ref="menu"
    popover="auto"
    class="ai-model-picker-pop"
    :data-side="side"
    :style="position"
    role="listbox"
    aria-label="选择 AI 模型预设"
    @toggle="onToggle"
  >
    <div class="amp-list scroll">
      <button
        v-for="profile in profiles"
        :key="profile.id"
        type="button"
        role="option"
        class="amp-item"
        :class="{ active: profile.id === active?.id }"
        :aria-selected="profile.id === active?.id"
        @click="choose(profile)"
      >
        <span class="amp-item-main">
          <span class="amp-item-head">
            <strong class="amp-item-name">{{ aiProfileLabel(profile) }}</strong>
            <span
              v-if="!aiProfileConfigured(profile)"
              class="amp-badge warn"
              >未配置</span
            >
            <span
              v-else-if="hasVision(profile)"
              class="amp-badge"
              >识图</span
            >
          </span>
          <small
            v-if="profile.model && profile.model !== aiProfileLabel(profile)"
            class="amp-item-model"
            >{{ profile.model }}</small
          >
        </span>
        <Icon
          v-if="profile.id === active?.id"
          name="check"
          :size="14"
          class="amp-check"
        />
      </button>
    </div>
    <button
      type="button"
      class="amp-manage"
      @click="openSettings"
    >
      <Icon
        name="settings"
        :size="13"
      />
      <span>管理模型预设…</span>
    </button>
  </div>
</template>

<style scoped>
.ai-model-picker-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 170px;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--line2);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text2);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    color var(--dur-fast) var(--ease-out);
}

.ai-model-picker-trigger.compact {
  max-width: 148px;
  height: 26px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: color-mix(in srgb, var(--line) 65%, transparent);
  font-size: 11.5px;
}

.ai-model-picker-trigger:hover:not(:disabled),
.ai-model-picker-trigger.open {
  background: var(--hover);
  color: var(--text);
}

.ai-model-picker-trigger.compact:hover:not(:disabled),
.ai-model-picker-trigger.compact.open {
  background: var(--line);
}

.ai-model-picker-trigger:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.amp-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.amp-chev {
  flex-shrink: 0;
  color: var(--muted);
  transform: rotate(90deg);
}

.ai-model-picker-pop {
  position: fixed;
  inset: auto;
  width: 244px;
  max-width: calc(100vw - 16px);
  margin: 0;
  padding: 5px;
  border: 1px solid var(--line2);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-pop);
}

.ai-model-picker-pop::backdrop {
  background: transparent;
}

.amp-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 240px;
  overflow-y: auto;
}

.amp-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border-radius: 8px;
  text-align: left;
  color: var(--text);
  transition: background-color var(--dur-fast) var(--ease-out);
}

.amp-item:hover {
  background: var(--hover);
}

.amp-item.active {
  background: var(--pink-soft);
  color: var(--pink-deep);
}

.amp-item-main {
  display: grid;
  flex: 1;
  min-width: 0;
  gap: 2px;
}

.amp-item-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.amp-item-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 560;
}

.amp-item-model {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-size: 11px;
}

.amp-badge {
  flex-shrink: 0;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--hover);
  color: var(--text2);
  font-size: 10px;
  font-weight: 500;
}

.amp-badge.warn {
  background: var(--alias-soft);
  color: var(--alias);
}

.amp-check {
  flex-shrink: 0;
  color: var(--pink-deep);
}

.amp-manage {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin-top: 4px;
  padding: 7px 8px;
  border-top: 1px solid var(--line);
  border-radius: 0 0 7px 7px;
  color: var(--text2);
  font-size: 12px;
  text-align: left;
}

.amp-manage:hover {
  color: var(--pink-deep);
}
</style>
