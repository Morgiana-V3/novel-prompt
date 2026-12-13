<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../../../shared/ui/Icon.vue'
import { skillsState } from '../state'
import { useEffectiveSkills } from '../use-effective-skills'

const props = defineProps<{ feature: 'optimize' | 'preview' }>()
const { effective, version } = useEffectiveSkills()
const active = computed(() => effective(props.feature))
const description = computed(() => {
  const feature = props.feature === 'optimize' ? '智能优化' : '画面推测'
  const heading = `${feature} · ${version.value.toUpperCase()}`
  if (!active.value.length) {
    return `${heading} 没有匹配的已启用 Skill，点击管理`
  }
  const priority = active.value.map((skill, index) => `${index + 1}. ${skill.name}`)
  return [heading, ...priority, '点击调整启用状态和优先级'].join('\n')
})
</script>

<template>
  <button
    class="skill-summary"
    type="button"
    :title="description"
    :aria-label="description"
    @click="skillsState.skillPanel = true"
  >
    <Icon
      name="skill"
      :size="14"
    />
    <template v-if="active.length">
      <span>{{ active.length }} 个 Skill</span>
      <span class="skill-summary-name">
        {{ active.length > 1 ? '优先使用 ' : '' }}{{ active[0].name }}
      </span>
    </template>
    <span v-else>暂无适用的 Skill</span>
    <Icon
      name="chevron"
      :size="12"
    />
  </button>
</template>

<style scoped>
.skill-summary {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: min(100%, 360px);
  min-height: 30px;
  padding: 4px 10px;
  margin-top: 4px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--panel);
  color: var(--text2);
  font-size: 12px;
  line-height: 1.5;
  white-space: nowrap;
  transition:
    background-color var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out);
}

.skill-summary:hover {
  background: var(--pink-soft);
  border-color: var(--pink-line);
}

.skill-summary-name {
  min-width: 0;
  padding-left: 7px;
  border-left: 1px solid var(--line2);
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
