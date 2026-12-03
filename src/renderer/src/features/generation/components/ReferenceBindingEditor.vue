<script setup lang="ts">
import { computed, ref } from 'vue'
import { characterCaptions } from '@shared/generation/character-captions'
import type { PreciseReference } from '@shared/generation/references'
import type {
  ReferenceBindingOverrides,
  ReferenceTargetOverride,
} from '@shared/generation/reference-overrides'
import type { AiCharacter } from '@shared/prompts/types'
import Icon from '../../../shared/ui/Icon.vue'
import ThemeSelect from '../../../shared/ui/ThemeSelect.vue'

const props = defineProps<{
  image: PreciseReference
  characters: AiCharacter[]
  disabled?: boolean
}>()
const emit = defineEmits<{ change: [value: ReferenceBindingOverrides | undefined] }>()
const positionError = ref('')
const rows = computed(() => {
  const captions = characterCaptions(props.characters)
  return captions.list.flatMap((character, index) => {
    const id = character.id
    if (!id || !props.image.targetCharacterIds?.includes(id)) {
      return []
    }
    return [
      {
        id,
        number: props.characters.indexOf(character) + 1,
        caption: captions.positive[index],
        override: props.image.bindingOverrides?.targets?.find((item) => item.characterId === id),
      },
    ]
  })
})
const flags = [
  {
    key: 'useCoords',
    label: '使用坐标',
    hint: '自动时，只要有角色卡指定位置，或本图有自定义坐标，就开启 use_coords。手动关闭时仍发送坐标值，开关传 false。',
  },
  {
    key: 'useOrder',
    label: '使用顺序',
    hint: '自动和开启都发送 use_order=true，关闭发送 false。切换时角色条目的排列保持原样。官方未说明精确参考如何使用此开关。',
  },
] as const
const descriptionHint =
  '默认跟随角色卡的正面提示词。自定义后，可只写希望这张图参考的特征，例如棕发、白头巾。留空会发送空描述。'
const centerHint =
  '角色在生成画面中的中心位置。X 从左到右、Y 从上到下，范围都是 0～1。默认跟随角色位置，自定义只影响这张参考图。'
const options = [
  { value: null, label: '自动' },
  { value: true, label: '开启' },
  { value: false, label: '关闭' },
]

function publish(value: ReferenceBindingOverrides) {
  if (!value.targets?.length) {
    delete value.targets
  }
  emit('change', Object.keys(value).length ? value : undefined)
}
function setFlag(key: 'useCoords' | 'useOrder', value: boolean | null) {
  const next = { ...props.image.bindingOverrides }
  if (value === null) {
    delete next[key]
  } else {
    next[key] = value
  }
  publish(next)
}
function patchTarget(id: string, patch: Partial<Omit<ReferenceTargetOverride, 'characterId'>>) {
  const current = props.image.bindingOverrides
  const targets = (current?.targets ?? []).filter((t) => t.characterId !== id)
  const next = { ...current?.targets?.find((t) => t.characterId === id), characterId: id, ...patch }
  if (next.description === undefined) {
    delete next.description
  }
  if (!next.center) {
    delete next.center
  }
  if (next.description !== undefined || next.center) {
    targets.push(next)
  }
  positionError.value = ''
  publish({ ...current, targets })
}
function editCoordinate(row: (typeof rows.value)[number], axis: 'x' | 'y', event: Event) {
  const input = event.target as HTMLInputElement
  const center = row.override?.center ?? row.caption.centers[0]
  const value = input.valueAsNumber
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    positionError.value = '请输入 0 到 1 之间的坐标，已保留原值。'
    input.value = String(center[axis])
    return
  }
  patchTarget(row.id, { center: { ...center, [axis]: value } })
}
</script>
<template>
  <details class="binding-editor">
    <summary title="描述和坐标可以分别跟随角色卡，也可以只为这张参考图改其中一项。">
      <strong>参考描述与坐标</strong>
      <span
        v-if="image.bindingOverrides"
        class="custom-status"
        >已自定义</span
      >
      <Icon
        class="disclosure-icon"
        name="chevron"
        :size="13"
      />
    </summary>
    <fieldset
      v-for="row in rows"
      :key="row.id"
      :disabled="disabled"
    >
      <legend>
        <Icon
          name="user"
          :size="13"
        />
        角色 {{ row.number }}
      </legend>
      <div class="binding-field">
        <span :title="descriptionHint">参考描述</span>
        <button
          type="button"
          class="field-action"
          :title="
            row.override?.description === undefined
              ? '复制当前角色描述，作为本图可单独编辑的文字。'
              : '清除本图的自定义描述，重新跟随角色卡的正面提示词。'
          "
          @click="
            patchTarget(row.id, {
              description:
                row.override?.description === undefined ? row.caption.char_caption : undefined,
            })
          "
        >
          {{ row.override?.description === undefined ? '自定义' : '恢复跟随' }}
        </button>
      </div>
      <textarea
        v-if="row.override?.description !== undefined"
        :value="row.override.description"
        :title="descriptionHint"
        :aria-label="'角色 ' + row.number + ' 参考描述'"
        maxlength="30000"
        rows="4"
        @input="patchTarget(row.id, { description: ($event.target as HTMLTextAreaElement).value })"
      />
      <small
        v-else
        class="following"
        >{{ row.caption.char_caption }}</small
      >
      <div class="binding-field">
        <span :title="centerHint">目标坐标</span>
        <button
          type="button"
          class="field-action"
          :title="
            row.override?.center
              ? '清除本图的自定义坐标，重新跟随角色位置。'
              : '从当前中心位置开始，为本图单独设置坐标。'
          "
          @click="
            patchTarget(row.id, {
              center: row.override?.center ? undefined : { ...row.caption.centers[0] },
            })
          "
        >
          {{ row.override?.center ? '恢复跟随' : '自定义' }}
        </button>
      </div>
      <div
        v-if="row.override?.center"
        class="binding-coordinates"
      >
        <label
          v-for="axis in ['x', 'y'] as const"
          :key="axis"
          :title="
            axis === 'x' ? '水平位置，0 为最左，1 为最右。' : '垂直位置，0 为最上，1 为最下。'
          "
          >{{ axis.toUpperCase() }}
          <input
            type="number"
            min="0"
            max="1"
            step="any"
            :aria-label="'角色 ' + row.number + ' 参考坐标 ' + axis"
            :value="row.override.center[axis]"
            @change="editCoordinate(row, axis, $event)"
          />
        </label>
      </div>
      <small
        v-else
        class="following"
        >跟随 · {{ row.caption.centers[0].x }}, {{ row.caption.centers[0].y }}</small
      >
    </fieldset>
    <small
      v-if="positionError"
      role="alert"
      >{{ positionError }}</small
    >
    <details class="binding-flags">
      <summary title="这两个开关只随本张参考图发送。画布勾选「省略角色绑定字段」时，会一起省略。">
        参考图开关<Icon
          class="disclosure-icon"
          name="chevron"
          :size="13"
        />
      </summary>
      <div
        v-for="flag in flags"
        :key="flag.key"
        class="binding-field"
        :title="flag.hint"
      >
        <span>{{ flag.label }}</span>
        <ThemeSelect
          compact
          :aria-label="'参考图' + flag.label"
          :model-value="image.bindingOverrides?.[flag.key] ?? null"
          :options="options"
          :disabled="disabled"
          @update:model-value="setFlag(flag.key, $event)"
        />
      </div>
    </details>
  </details>
</template>
<style scoped>
.binding-editor {
  margin-top: 9px;
  padding-top: 5px;
  border-top: 1px solid var(--line);
  color: var(--text2);
}

summary,
.binding-field,
.binding-coordinates,
.binding-coordinates label {
  display: flex;
  align-items: center;
  gap: 8px;
}

summary {
  min-height: 30px;
  list-style: none;
  cursor: pointer;
}

.custom-status {
  color: var(--pink-deep);
  font-size: 10px;
}

.disclosure-icon {
  margin-inline-start: auto;
  transition: transform var(--dur-fast) var(--ease-out);
}

details[open] > summary .disclosure-icon {
  transform: rotate(90deg);
}

fieldset {
  display: grid;
  gap: 5px;
  min-width: 0;
  margin: 4px 0 8px;
  padding: 0 10px 10px;
  border: 0;
  border-radius: 8px;
  background: var(--panel);
}

legend {
  float: left;
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 9px 0 4px;
  color: var(--text);
  font-weight: 600;
}

.binding-field {
  justify-content: space-between;
  min-height: 22px;
}

.field-action {
  padding: 3px 6px;
  border-radius: 5px;
  color: var(--pink-deep);
  font: inherit;
  font-size: 11px;
}

.field-action:hover:not(:disabled) {
  background: var(--pink-soft);
}

.binding-coordinates label {
  flex: 1;
  min-width: 0;
  font-size: 11px;
}

textarea,
input {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--line2);
  border-radius: 6px;
  background: var(--bg);
  color: var(--text);
  font: inherit;
}

textarea {
  line-height: 1.55;
  resize: vertical;
}

textarea:focus,
input:focus {
  border-color: var(--pink);
}

.following {
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.binding-flags {
  font-size: 11px;
}

.binding-flags .binding-field {
  padding: 3px 0;
}
</style>
