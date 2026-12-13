import { computed, ref, shallowRef } from 'vue'
import type { DesktopState, FrontendContext, FrontendRequest } from '@shared/contracts/desktop'
import { selectedSkillHunks, type SkillComparison } from '@shared/skills/merge'
import { cleanErr } from '../../shared/lib/format'
import { reportError, toast } from '../../shared/lib/notifications'
import { loadSkills } from './state'

export function useSkillComparison(isEditing: () => boolean) {
  const comparison = shallowRef<SkillComparison>()
  const busy = ref(false)
  const error = ref('')
  const selected = ref<string[]>([])
  const preview = ref(false)
  const previewId = ref('')
  const owner = ref<string>()
  const state = computed<DesktopState['skillComparison']>(() => {
    const view = comparison.value
    if (!view) {
      return
    }
    return {
      personalId: view.personal.id,
      builtinId: view.builtin.id,
      revision: view.revision,
      selectedIds: selected.value,
      preview: preview.value,
      previewHunkId: preview.value && previewId.value ? previewId.value : null,
      busy: busy.value,
      agentOwned: !!owner.value,
      error: error.value || undefined,
      sources: view.sources.map(({ id, name }) => ({ id, name })),
      hunks: view.files.flatMap((file) =>
        file.hunks.map((hunk) => ({
          id: hunk.id,
          path: file.path,
          section: hunk.section,
          personalLine: hunk.mine + 1,
          builtinLine: hunk.builtin + 1,
          personalCount: hunk.mineEnd - hunk.mine,
          builtinCount: hunk.builtinEnd - hunk.builtin,
        })),
      ),
    }
  })
  function takeOver() {
    owner.value = undefined
  }
  function showPreview(show: boolean, id?: string) {
    if (show && id && !selected.value.includes(id)) {
      throw new Error('只能定位本次已勾选的差异')
    }
    previewId.value = show ? (id ?? selected.value[0] ?? '') : ''
    preview.value = show
  }
  function close() {
    if (busy.value) {
      return
    }
    comparison.value = undefined
    selected.value = []
    showPreview(false)
    error.value = ''
    takeOver()
  }
  async function open(id: string, builtinId?: string, agent?: string) {
    if (busy.value || isEditing()) {
      throw new Error('请先完成现有的 Skill 编辑、导入或对照操作')
    }
    busy.value = true
    try {
      const view = await window.api.skillsCompare(id, builtinId)
      if (isEditing()) {
        throw new Error('已在编辑另一份 Skill，请先完成编辑')
      }
      comparison.value = view
      selected.value = []
      showPreview(false)
      owner.value = agent
      error.value = ''
    } catch (cause) {
      if (comparison.value) {
        error.value = cleanErr(cause)
      }
      throw cause
    } finally {
      busy.value = false
    }
  }
  function select(ids: string[]) {
    if (!comparison.value || busy.value) {
      throw new Error('Skill 对照尚未就绪')
    }
    selectedSkillHunks(comparison.value, ids)
    selected.value = [...ids]
    showPreview(false)
    error.value = ''
  }
  async function save() {
    const view = comparison.value
    if (!view || busy.value || !selected.value.length) {
      throw new Error('请先选择需要合并的差异')
    }
    busy.value = true
    error.value = ''
    const hunkIds = selected.value.slice()
    try {
      await window.api.skillsMerge({
        personalId: view.personal.id,
        builtinId: view.builtin.id,
        revision: view.revision,
        hunkIds,
      })
    } catch (cause) {
      error.value = cleanErr(cause)
      throw cause
    } finally {
      busy.value = false
    }
    close()
    toast('已合并 ' + hunkIds.length + ' 处差异，启用状态和优先级不变')
    loadSkills().catch(reportError)
  }
  async function frontendAction(input: FrontendRequest, context: FrontendContext) {
    const agent = context.agentSession
    if (!agent || !input.skill_id) {
      throw new Error('缺少前台连接或用户 Skill')
    }
    if (input.compare_action === 'open') {
      if (comparison.value) {
        throw new Error('已打开一份对照，未替换当前选择')
      }
      await open(input.skill_id, input.builtin_id, agent)
      await context.step('已并排展示个人版和内置版，尚未选择改动')
      return
    }
    const requireCurrent = () => {
      const view = comparison.value
      if (
        !view ||
        busy.value ||
        owner.value !== agent ||
        input.compare_revision !== view.revision ||
        input.skill_id !== view.personal.id
      ) {
        throw new Error('对照内容已变化或已转为手动操作，未修改个人版')
      }
    }
    requireCurrent()
    switch (input.compare_action) {
      case 'select':
        select(input.hunk_ids ?? [])
        await context.step('已选 ' + selected.value.length + ' 处差异，尚未写入')
        break
      case 'preview':
        showPreview(true, input.preview_hunk_id)
        await context.step('正在展示合并预览，尚未写入')
        break
      case 'save': {
        const ids = new Set(input.hunk_ids)
        if (
          !ids.size ||
          ids.size !== input.hunk_ids?.length ||
          ids.size !== selected.value.length ||
          selected.value.some((id) => !ids.has(id))
        ) {
          throw new Error('保存的编号与当前勾选内容不一致，请重新核对')
        }
        await context.step('正在核对个人原件与本次选择')
        requireCurrent()
        await save()
        await context.step('所选改动已写入用户 Skill，未更改启用状态和优先级')
        break
      }
      case 'cancel':
        close()
        await context.step('已关闭对照，未保存改动')
        break
      default:
        throw new Error('未知的 Skill 对照操作')
    }
  }
  return {
    comparison,
    busy,
    error,
    selected,
    preview,
    previewId,
    showPreview,
    state,
    takeOver,
    close,
    open,
    select,
    save,
    frontendAction,
  }
}
