import { computed } from 'vue'
import type { SkillConfigItem, SkillScope } from '@shared/skills/types'
import { settingsState } from '../settings/state'
import { skillsState } from './state'

type SkillFeature = Exclude<SkillScope, 'all'> | 'workspace'

/** 侧栏和创作入口共用当前配置。显式选篇及已冻结的工作台对话由对应任务展示。 */
export function useEffectiveSkills() {
  const version = computed(() => settingsState.settings?.naiVersion ?? 'v4.5')
  const list = computed(() => skillsState.skills)
  const enabled = computed(() => list.value.filter((skill) => skill.enabled))
  const fits = (skill: SkillConfigItem) => skill.model === 'all' || skill.model === version.value

  function effective(feature: SkillFeature) {
    return enabled.value.filter(
      (skill) =>
        fits(skill) &&
        (feature === 'workspace' || skill.scope === 'all' || skill.scope === feature),
    )
  }

  return { version, list, enabled, fits, effective }
}
