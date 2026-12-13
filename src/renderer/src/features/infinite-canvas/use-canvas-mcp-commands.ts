import { nextTick, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import type { CanvasCommandRequest, CanvasCommandResult } from '@shared/contracts/canvas-command'
import { cleanErr } from '../../shared/lib/format'
import { reportError } from '../../shared/lib/notifications'
import type { CanvasProjectTab } from './use-canvas-projects'

interface CanvasCommandView {
  canvasCommandBlocked(kind?: CanvasCommandRequest['action']['kind']): boolean
  runCanvasCommand(request: CanvasCommandRequest): Promise<Partial<CanvasCommandResult>>
}

const stepLabels = {
  open_window: '打开画布窗口',
  close_window: '保留所有标签并关闭画布',
  fit_all: '定位所有元素',
  arrange_cards: '排列独立生图卡，便于对照',
  set_camera: '调整画布视角',
  new_tab: '新建画布',
  undo: '撤销画布编辑',
  redo: '重做画布编辑',
  switch_tab: '切换画布标签',
  place_image: '放置图库图片',
  extract_output: '提取节点结果',
  add_mask_strokes: '追加局部重绘遮罩',
  select_node: '定位画布元素',
  nudge_node: '微调画布元素',
  add_ai_reference: '添加节点到 AI 对话',
  set_ai_drawer: '切换画布 AI 面板',
  propose_edit: '向画布提交方案',
  apply_proposal: '应用画布方案',
  ask_ai: '询问画布 AI',
  compact_ai: '整理画布较早的对话',
  run_operation: '执行画布节点',
}

export function useCanvasMcpCommands(
  tabs: Readonly<Ref<CanvasProjectTab[]>>,
  activeId: Ref<string>,
  create: (title?: string) => CanvasProjectTab,
  view: Readonly<Ref<CanvasCommandView | undefined>>,
  closing: Readonly<Ref<boolean>>,
  waitUntilReady: () => Promise<void>,
) {
  const commandStep = ref('')
  let stop: (() => void) | undefined

  function assertVisible(
    tab: CanvasProjectTab,
    revision: { document: number } | { content: number },
    kind: CanvasCommandRequest['action']['kind'],
  ) {
    const changed =
      'content' in revision
        ? tab.contentRevision !== revision.content
        : tab.revision !== revision.document
    if (activeId.value !== tab.id || !tabs.value.includes(tab) || changed) {
      throw new Error('活动画布或文档版本已改变，请重新读取上下文')
    }
    if (
      closing.value ||
      (view.value?.canvasCommandBlocked(kind) ??
        !!document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]'))
    ) {
      throw new Error('请先完成画布上的拖拽、编辑或弹窗确认')
    }
  }

  async function execute(request: CanvasCommandRequest): Promise<CanvasCommandResult> {
    if (request.action.kind === 'open_window') {
      await waitUntilReady()
    }
    if (commandStep.value) {
      throw new Error('另一个画布前台操作正在进行，请稍后再试')
    }
    const tab = tabs.value.find((entry) => entry.id === (request.tabId ?? activeId.value))
    if (!tab) {
      throw new Error('目标标签已关闭，请重新读取画布')
    }
    const revision = { document: request.expectedRevision ?? tab.revision }
    // 入口仍精确校验客户端看到的版本。展示操作期间仅平移或缩放不会改变已锁定的卡片内容。
    const content = { content: tab.contentRevision }
    const originallySelected = tab.session.selectedId
    const conversationId = tab.chat.activeId
    const action = request.action
    assertVisible(tab, revision, action.kind)
    commandStep.value = stepLabels[action.kind]
    try {
      await nextTick()
      if (request.stepDelayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, request.stepDelayMs))
      }
      await window.canvasApi.checkCanvasCommand(request.requestId)
      const pinned =
        action.kind === 'open_window' ||
        action.kind === 'run_operation' ||
        action.kind === 'ask_ai' ||
        action.kind === 'propose_edit' ||
        action.kind === 'apply_proposal'
      assertVisible(tab, pinned ? content : revision, action.kind)
      if (originallySelected !== tab.session.selectedId || conversationId !== tab.chat.activeId) {
        throw new Error('用户已切换选择或对话，请重新读取画布')
      }
      let target = tab
      let result: Partial<CanvasCommandResult> = {}
      if (action.kind === 'switch_tab') {
        const next = tabs.value.find((entry) => entry.id === action.targetTabId)
        if (!next) {
          throw new Error('要切换的标签已关闭')
        }
        target = next
        activeId.value = target.id
      } else if (action.kind === 'new_tab') {
        target = create(action.title)
      } else if (action.kind !== 'open_window' && action.kind !== 'close_window') {
        if (!view.value) {
          throw new Error('当前画布尚未就绪')
        }
        result = await view.value.runCanvasCommand(request)
      }
      await nextTick()
      return {
        ...result,
        tabId: target.id,
        revision: target.revision,
        selectedId: target.session.selectedId,
      }
    } finally {
      commandStep.value = ''
    }
  }

  onMounted(() => {
    stop = window.canvasApi.onCanvasCommand?.((request) => {
      async function reply() {
        let response: { result: CanvasCommandResult } | { error: string }
        try {
          response = { result: await execute(request) }
        } catch (error) {
          response = { error: cleanErr(error) }
        }
        await window.canvasApi.replyCanvasCommand(request.requestId, response)
      }
      reply().catch(reportError)
    })
  })
  onBeforeUnmount(() => stop?.())
  return commandStep
}
