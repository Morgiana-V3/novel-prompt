<script setup lang="ts">
import SnippetButton from './SnippetButton.vue'
import { promptState } from '../state'
import { computed } from 'vue'
import type { InpaintDraft } from '@shared/prompts/types'
import type { NaiGenParams, NaiVersion } from '@shared/generation/types'
import type { NaiImage } from '@shared/images/types'
import { importPrompt } from '../actions'
import { vAutosize } from '../../../shared/lib/autosize'
import { vTagComplete } from '../tag-complete'
import { parsePromptText } from '@shared/prompts/import'
import CharacterEditor from './CharacterEditor.vue'
import PromptFragmentLocks from './PromptFragmentLocks.vue'
import PromptPresetControl from './PromptPresetControl.vue'
import { deleteSelectedToken } from '../prompt-keyboard'

/** 统一表单顺序：主提示词 → 负面（UC）→ 角色；项目传入独立草稿，其他页面使用共享内容。 */
const props = withDefaults(
  defineProps<{
    draft?: InpaintDraft
    model?: NaiVersion
    params?: { width: number; height: number }
    image?: NaiImage | null
    disabled?: boolean
    showPresets?: boolean
    showLocks?: boolean
    presetParams?: Pick<NaiGenParams, 'qualityTags' | 'qualityMode' | 'ucPreset'>
    baseLabel?: string
    baseHint?: string
    charLabel?: string
    charHint?: string
    negHint?: string
  }>(),
  {
    draft: undefined,
    model: undefined,
    params: undefined,
    presetParams: undefined,
    // 未指定时沿用图片预览；显式 null 表示独立草稿没有参考图。
    image: undefined,
    baseLabel: '主提示词',
    baseHint: '',
    charLabel: '角色提示词',
    charHint: '',
    negHint: '',
  },
)

const emit = defineEmits<{
  changeDraft: [patch: Partial<InpaintDraft>]
  changeParams: [patch: Partial<Pick<NaiGenParams, 'qualityTags' | 'qualityMode' | 'ucPreset'>>]
}>()
const presetsVisible = computed(() => props.showPresets && (!props.draft || !!props.presetParams))
const base = computed({
  get: () => props.draft?.base ?? promptState.prompt,
  set: (text) => {
    if (props.draft) {
      emit('changeDraft', { base: text })
    } else {
      promptState.prompt = text
    }
  },
})
const negative = computed({
  get: () => props.draft?.negative ?? promptState.negative,
  set: (text) => {
    if (props.draft) {
      emit('changeDraft', { negative: text })
    } else {
      promptState.negative = text
    }
  },
})
/** 粘贴分节文本 / NAI 元数据时，自动拆到主提示词、角色、负面三处 */
function onPaste(event2: ClipboardEvent) {
  if (props.disabled) {
    return
  }
  const importedPrompt = parsePromptText(event2.clipboardData?.getData('text/plain') ?? '')
  if (!importedPrompt.structured) {
    return
  }
  event2.preventDefault()
  if (props.draft) {
    emit('changeDraft', {
      base: importedPrompt.base,
      negative: importedPrompt.negative,
      characters: importedPrompt.characters.map((character) => ({ ...character })),
    })
  } else {
    importPrompt(importedPrompt, '已自动拆分')
  }
}
</script>

<template>
  <PromptFragmentLocks v-if="showLocks && !draft" />
  <div class="field">
    <label
      class="field-label"
      :title="baseHint"
      >{{ baseLabel }}</label
    >
    <div
      class="composer short"
      :class="{ 'with-presets': presetsVisible }"
    >
      <SnippetButton :disabled="disabled" />
      <textarea
        v-model="base"
        v-autosize
        v-tag-complete
        :readonly="disabled"
        aria-label="主提示词"
        data-lock-field="base"
        data-src="pos"
        spellcheck="false"
        :placeholder="disabled ? '未设置主提示词' : '输入主提示词'"
        @paste="onPaste"
        @keydown="deleteSelectedToken"
        @focus="!draft && (promptState.focus = { kind: 'base' })"
      ></textarea>
      <PromptPresetControl
        v-if="presetsVisible"
        kind="quality"
        :params="presetParams"
        :model="model"
        :disabled="disabled"
        @change-params="emit('changeParams', $event)"
      />
    </div>
  </div>

  <div class="field">
    <label
      class="field-label"
      :title="negHint"
      >负面提示词（UC）</label
    >
    <div
      class="composer short neg"
      :class="{ 'with-presets': presetsVisible }"
    >
      <SnippetButton :disabled="disabled" />
      <textarea
        v-model="negative"
        v-autosize
        v-tag-complete
        :readonly="disabled"
        aria-label="负面提示词"
        data-lock-field="negative"
        data-src="neg"
        spellcheck="false"
        :placeholder="disabled ? '未设置负面提示词' : '输入负面提示词（可选）'"
        @keydown="deleteSelectedToken"
        @focus="!draft && (promptState.focus = { kind: 'negative' })"
      ></textarea>
      <PromptPresetControl
        v-if="presetsVisible"
        kind="uc"
        :params="presetParams"
        :model="model"
        :disabled="disabled"
        @change-params="emit('changeParams', $event)"
      />
    </div>
  </div>

  <CharacterEditor
    :label="charLabel"
    :hint="charHint"
    :characters="draft?.characters"
    :model="model"
    :params="params"
    :image="image"
    :disabled="disabled"
  />
</template>

<style scoped>
.with-presets {
  position: relative;
}

.with-presets textarea {
  padding-bottom: 32px;
}

/* 有预设选择的输入框底部本来就是一行工具栏：复制 / 片段常驻显示，和左侧选择对齐 */
.with-presets :deep(.snippet-rail) {
  opacity: 1;
}
</style>
