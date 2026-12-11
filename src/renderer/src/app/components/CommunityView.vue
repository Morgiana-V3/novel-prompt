<script setup lang="ts">
import { communitySites } from '@shared/communities'
import CommunityBrowser from './CommunityBrowser.vue'
</script>

<template>
  <CommunityBrowser :site="communitySites[0]" />
</template>
