<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { skillMergeSegments, type SkillComparison } from '@shared/skills/merge'
import ThemeSelect from '../../../shared/ui/ThemeSelect.vue'
import Icon from '../../../shared/ui/Icon.vue'
import ConfirmDialog from '../../../shared/ui/ConfirmDialog.vue'
import SkillDiffRow from './SkillDiffRow.vue'

const props = defineProps<{
  comparison: SkillComparison
  selected: string[]
  preview: boolean
  previewId: string
  busy: boolean
  error: string
}>()
const emit = defineEmits<{
  manual: []
  select: [ids: string[]]
  preview: [flag: boolean, id?: string]
  source: [id: string]
  close: []
  save: []
}>()
const scroll = ref<HTMLElement>()
const fileIndex = ref(0)
const previewIndex = ref(0)
const discard = ref<{ source?: string }>()
const file = computed(() => props.comparison.files[fileIndex.value] ?? props.comparison.files[0])
const selectedIds = computed(() => new Set(props.selected))
const merged = computed(() => skillMergeSegments(file.value, selectedIds.value))
const sources = computed(() =>
  props.comparison.sources.map(({ id, name }) => ({ value: id, label: name })),
)
const total = computed(() =>
  props.comparison.files.reduce((count, item) => count + item.hunks.length, 0),
)
const selectedOnPage = computed(() =>
  file.value.hunks.filter((hunk) => selectedIds.value.has(hunk.id)),
)
const additions = computed(() =>
  file.value.hunks.filter((hunk) => hunk.mine === hunk.mineEnd && !selectedIds.value.has(hunk.id)),
)
const converts = computed(
  () =>
    props.comparison.personal.format === 'file' &&
    props.comparison.files.some(
      (item) => item.added && item.hunks.some((hunk) => selectedIds.value.has(hunk.id)),
    ),
)
const mismatch = computed(
  () =>
    props.comparison.personal.scope !== 'all' &&
    props.comparison.builtin.scope !== 'all' &&
    props.comparison.personal.scope !== props.comparison.builtin.scope,
)
const notice = computed(() => {
  if (mismatch.value) {
    return '两份规则的作用范围不同，请核对所选来源。'
  }
  if (converts.value) {
    return '包含新参考文件，保存后个人版将转成文件夹，原名称和优先级不变。'
  }
  if (props.comparison.retainedPaths.length) {
    return '另有 ' + props.comparison.retainedPaths.length + ' 份个人参考文件保持原样。'
  }
  return '只写入勾选的内容，保留名称、作用范围和优先级。'
})
watch(
  () => props.comparison,
  (view) => {
    fileIndex.value = Math.max(
      0,
      view.files.findIndex((item) => item.hunks.length),
    )
  },
  { immediate: true },
)
function goToChange(index: number) {
  const container = scroll.value
  if (!container) {
    return
  }
  const target = props.preview
    ? container.querySelectorAll<HTMLElement>('.adopted')[index]
    : container.querySelector<HTMLElement>('[data-hunk="' + selectedOnPage.value[index]?.id + '"]')
  if (target) {
    previewIndex.value = index
    // 使用滚动容器内的布局坐标，避免弹窗缩放动画或上一页的滚动位置干扰长文定位。
    const padding = props.preview ? container.clientHeight * 0.2 : 12
    container.scrollTop = Math.max(0, target.offsetTop - padding)
  }
}
watch(
  () => props.previewId,
  (id) => {
    if (id && props.preview) {
      const index = props.comparison.files.findIndex((item) =>
        item.hunks.some((hunk) => hunk.id === id),
      )
      if (index >= 0) {
        fileIndex.value = index
      }
    }
  },
)
watch(
  [file, () => props.preview, () => props.previewId],
  ([current, preview, id], [previous, wasPreview]) => {
    const index = preview
      ? selectedOnPage.value.findIndex((hunk) => hunk.id === id)
      : previewIndex.value
    previewIndex.value = 0
    if (preview || (current === previous && wasPreview)) {
      goToChange(Math.max(0, index))
    }
  },
  { flush: 'post' },
)
watch(
  () => props.selected,
  async (ids, previous) => {
    const added = ids.find((id) => !previous.includes(id))
    if (!added) {
      return
    }
    const index = props.comparison.files.findIndex((item) =>
      item.hunks.some((hunk) => hunk.id === added),
    )
    if (index < 0) {
      return
    }
    fileIndex.value = index
    await nextTick()
    const row = scroll.value?.querySelector<HTMLElement>('[data-hunk="' + added + '"]')
    if (row && scroll.value) {
      const bounds = scroll.value.getBoundingClientRect()
      const target = row.getBoundingClientRect()
      if (target.top < bounds.top || target.top >= bounds.bottom - 35) {
        scroll.value.scrollTop += target.top - bounds.top - 12
      }
    }
  },
)
function toggle(id: string) {
  emit('manual')
  emit(
    'select',
    selectedIds.value.has(id)
      ? props.selected.filter((key) => key !== id)
      : [...props.selected, id],
  )
}
function addNew() {
  emit('manual')
  emit('select', [...props.selected, ...additions.value.map((hunk) => hunk.id)])
}
function clearFile() {
  emit('manual')
  const current = new Set(selectedOnPage.value.map((hunk) => hunk.id))
  emit(
    'select',
    props.selected.filter((key) => !current.has(key)),
  )
}
function askToLeave(source?: string) {
  if (props.busy) {
    return
  }
  emit('manual')
  if (props.selected.length) {
    discard.value = { source }
    return
  }
  if (source) {
    emit('source', source)
  } else {
    emit('close')
  }
}
function discardSelection() {
  const source = discard.value?.source
  discard.value = undefined
  if (source) {
    emit('source', source)
  } else {
    emit('close')
  }
}
function showFile(index: number) {
  fileIndex.value = index
  if (props.preview) {
    emit('preview', true, selectedOnPage.value[0]?.id ?? '')
  }
}
function changeView(preview: boolean, index = 0) {
  emit('manual')
  emit('preview', preview, preview ? selectedOnPage.value[index]?.id : undefined)
}
function action() {
  if (props.preview) {
    emit('save')
  } else {
    changeView(true)
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition
      name="modal"
      appear
    >
      <div
        class="comparison-mask"
        @click.self="askToLeave()"
      >
        <section
          class="comparison-dialog modal-panel"
          role="dialog"
          aria-modal="true"
          aria-label="Skill 对照更新"
        >
          <header class="top">
            <div class="heading">
              <Icon
                name="compare"
                :size="19"
              />
              <h3>对照更新</h3>
              <span class="caption">共 {{ total }} 处差异</span>
            </div>
            <button
              title="关闭对照"
              class="icon-btn sm"
              :disabled="busy"
              @click="askToLeave()"
            >
              <Icon
                name="x"
                :size="18"
              />
            </button>
          </header>
          <div class="sources">
            <div class="personal">
              <span class="caption">个人版</span>
              <b :title="comparison.personal.name">{{ comparison.personal.name }}</b>
            </div>
            <div class="reference">
              <span class="caption">对照来源</span>
              <ThemeSelect
                compact
                :model-value="comparison.builtin.id"
                :options="sources"
                :disabled="busy"
                @update:model-value="askToLeave($event)"
              />
            </div>
          </div>
          <div class="toolbar">
            <div
              role="group"
              class="files scroll"
              aria-label="对照文件"
            >
              <button
                v-for="(item, index) in comparison.files"
                :key="item.path"
                :class="{ active: index === fileIndex }"
                :title="item.path"
                @click="showFile(index)"
              >
                <Icon
                  name="file"
                  :size="14"
                /><span>{{ item.path }}</span>
                <b>{{ item.hunks.length }}</b>
              </button>
            </div>
            <div
              v-if="!preview"
              class="tools"
            >
              <button
                v-if="additions.length"
                class="btn small ghost"
                :disabled="busy"
                @click="addNew"
              >
                选中本页新增
              </button>
              <button
                v-if="selectedOnPage.length"
                class="btn small ghost"
                :disabled="busy"
                @click="clearFile"
              >
                取消本页选择
              </button>
            </div>
            <div
              v-else
              class="tools"
            >
              <template v-if="selectedOnPage.length">
                <button
                  class="btn small ghost"
                  :disabled="busy || previewIndex === 0"
                  @click="changeView(true, previewIndex - 1)"
                >
                  上一处
                </button>
                <span class="caption">{{ previewIndex + 1 }} / {{ selectedOnPage.length }}</span>
                <button
                  class="btn small ghost"
                  :disabled="busy || previewIndex + 1 >= selectedOnPage.length"
                  @click="changeView(true, previewIndex + 1)"
                >
                  下一处
                </button>
              </template>
              <button
                class="btn small ghost"
                :disabled="busy"
                @click="changeView(false)"
              >
                返回对照
              </button>
            </div>
          </div>
          <div
            :key="file.path + (preview ? '-preview' : '-compare')"
            ref="scroll"
            class="comparison-body scroll"
          >
            <template v-if="preview">
              <div class="preview-title">
                合并预览 · {{ file.path }} · 本文件采用 {{ selectedOnPage.length }} 处
              </div>
              <pre
                v-if="!file.added || selectedOnPage.length"
                class="skill-merged-text selectable"
              ><span v-for="(part,index) in merged" :key="index" :class="{ adopted:part.adopted, removed:part.removed }">{{ part.text }}</span></pre>
              <p
                v-else
                class="same"
              >
                未勾选这个参考文件，合并时不会添加。
              </p>
            </template>
            <div
              v-else-if="!file.hunks.length"
              class="same"
            >
              <Icon
                name="check"
                :size="24"
              />
              <b>{{ total ? '本文件内容一致' : '与对照版本一致' }}</b>
              <span>{{
                total
                  ? '可以切换到其他文件查看差异。'
                  : '比较的正文和参考文档都没有变化，无需更新。'
              }}</span>
            </div>
            <div
              v-else
              class="changes"
            >
              <SkillDiffRow
                v-for="hunk in file.hunks"
                :key="hunk.id"
                :hunk="hunk"
                :file="file"
                :busy="busy"
                :selected="selectedIds.has(hunk.id)"
                @toggle="toggle(hunk.id)"
              />
            </div>
          </div>
          <div
            v-if="error"
            class="comparison-error"
            role="alert"
          >
            <span>{{ error }}</span>
            <button
              class="btn small"
              :disabled="busy"
              @click="askToLeave(comparison.builtin.id)"
            >
              重新对照
            </button>
          </div>
          <footer>
            <div class="summary">
              <b>已选 {{ selected.length }} 处</b>
              <span
                class="caption"
                :class="{ warning: mismatch || converts }"
                :title="comparison.retainedPaths.join('、')"
                >{{ notice }}</span
              >
            </div>
            <button
              class="btn ghost"
              :disabled="busy"
              @click="askToLeave()"
            >
              {{ selected.length ? '取消' : '关闭' }}
            </button>
            <button
              v-if="total"
              class="btn primary"
              :disabled="busy || !selected.length"
              @click="action"
            >
              {{ busy ? '正在处理…' : preview ? '保存到个人版' : '预览合并' }}
            </button>
          </footer>
        </section>
      </div>
    </Transition>
    <ConfirmDialog
      v-if="discard"
      title="放弃已选差异？"
      message="未保存的选择将被清空，个人版保持不变。"
      confirm-label="放弃选择"
      cancel-label="继续对照"
      @confirm="discardSelection"
      @cancel="discard = undefined"
    />
  </Teleport>
</template>

<style scoped src="./skill-comparison.css"></style>
