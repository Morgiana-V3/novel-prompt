<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { backdropCloser, closeDialogThen } from '../../shared/lib/dialog-motion'
import ThemeSelect from '../../shared/ui/ThemeSelect.vue'

const props = defineProps<{ origin: string; options: { value: number; label: string }[] }>()
const emit = defineEmits<{ close: []; connect: [id: number] }>()
const titleId = useId()
const dialog = ref<HTMLDialogElement>()
const target = ref(props.options[0]?.value)
function finish(id?: number) {
  closeDialogThen(dialog.value, () => {
    if (id !== undefined) {
      emit('connect', id)
    } else {
      emit('close')
    }
  })
}
const backdrop = backdropCloser(() => finish())
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<template>
  <dialog
    ref="dialog"
    class="wire-target"
    :aria-labelledby="titleId"
    @cancel.stop.prevent="finish()"
    @pointerdown="backdrop.onPointerdown"
    @click="backdrop.onClick"
    @keydown.stop
  >
    <h2 :id="titleId">{{ origin }} · 连接到</h2>
    <ThemeSelect
      v-if="options.length"
      :model-value="target ?? options[0]!.value"
      :options="options"
      aria-label="连线目标"
      @update:model-value="target = $event"
    />
    <p
      v-else
      role="status"
    >
      画布上没有可连接的目标
    </p>
    <footer>
      <button
        type="button"
        class="btn small"
        @click="finish()"
      >
        取消
      </button>
      <button
        type="button"
        class="btn small primary"
        :disabled="!options.some((option) => option.value === target)"
        @click="finish(target)"
      >
        连接
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.wire-target {
  width: min(360px, calc(100% - 32px));
  margin: auto;
  padding: 18px;
  border: 1px solid var(--line2);
  border-radius: 14px;
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-modal);
}

.wire-target::backdrop {
  background: var(--scrim);
}

.wire-target h2 {
  margin: 0 0 14px;
  font-size: 15px;
}

.wire-target footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
</style>
