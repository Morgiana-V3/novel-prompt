<script setup lang="ts">
import { computed } from 'vue'
import TopbarTabs from '../../shared/ui/TopbarTabs.vue'
import {
  closeTab,
  createTab,
  creationTabs,
  MAX_TABS,
  renameTab,
  switchTab,
  tabsLocked,
  tabTitle,
} from './tabs'
const tabs = computed(() =>
  creationTabs.list.map((tab) => ({
    id: tab.id,
    title: tabTitle(tab),
    closable: creationTabs.list.length > 1,
    tooltip:
      tabsLocked.value && tab.id !== creationTabs.activeId
        ? '任务进行中，完成后再切换'
        : tabTitle(tab),
  })),
)
</script>

<template>
  <TopbarTabs
    class="creation-session-tabs"
    label="创作标签"
    :tabs="tabs"
    :active-id="creationTabs.activeId"
    :add-disabled="tabs.length >= MAX_TABS"
    :add-title="tabs.length >= MAX_TABS ? `最多同时打开 ${MAX_TABS} 个标签` : '新建创作标签'"
    renamable
    @select="switchTab"
    @rename="renameTab"
    @close="closeTab"
    @add="createTab()"
  />
</template>
