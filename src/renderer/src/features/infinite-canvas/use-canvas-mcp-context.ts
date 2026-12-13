import { canvasMaskPreviews } from './canvas-mask-preview'
import { nextTick, onBeforeUnmount, onMounted, type Ref } from 'vue'
import type {
  CanvasContextAttachment,
  CanvasContextDocument,
  CanvasContextQuery,
  CanvasContextReply,
  CanvasWindowContext,
} from '@shared/contracts/canvas-context'
import type { CanvasAiAttachment } from '@shared/canvas-ai'
import { canvasHistory } from './canvas-history'
import { runningCards } from './operations'
import { previewCanvasProposal } from './canvas-proposal-preview'
import { hasCanvasChatDraft, uncompactedConversationMessages } from './canvas-ai-chat'
import { buildCanvasAiSnapshot } from './canvas-ai-edits'
import { reportError } from '../../shared/lib/notifications'

import { isCanvasProjectDirty, type CanvasProjectTab } from './use-canvas-projects'

function summarizeAttachments(
  attachments: CanvasAiAttachment[] | undefined,
  includeText: boolean,
): CanvasContextAttachment[] | undefined {
  return attachments?.map((file) =>
    file.kind === 'image'
      ? { kind: file.kind, label: file.label, imageName: file.imageName }
      : {
          kind: file.kind,
          label: file.label,
          textLength: file.text.length,
          text: includeText ? file.text : undefined,
        },
  )
}

function readChat(tab: CanvasProjectTab, query: CanvasContextQuery): CanvasContextDocument['chat'] {
  const { messageId, includeAttachmentText } = query
  const thread = messageId
    ? tab.chat.conversations.find((entry) =>
        entry.messages.some((message) => message.id === messageId),
      )
    : tab.chat.conversations.find((entry) => entry.id === tab.chat.activeId)
  if (!thread) {
    throw new Error('指定的画布对话或消息不存在')
  }
  const message = messageId
    ? thread.messages.find((entry) => entry.id === messageId)
    : thread.messages.at(-1)
  let proposalStatus: 'pending' | 'unchanged' | 'stale' | 'unavailable' | 'applied' | undefined
  let differences: NonNullable<NonNullable<CanvasContextDocument['chat']>['message']>['differences']
  let proposalIssue: string | undefined
  if (message?.proposal) {
    const preview = previewCanvasProposal(tab.session, message.proposal)
    differences = preview.differences.map(({ target, fields, anlasEstimate, presetWarnings }) => ({
      nodeId: target.id,
      fields,
      anlasEstimate,
      presetWarnings,
    }))
    proposalStatus = preview.status
    proposalIssue = preview.error || undefined
  } else if (message?.appliedTargets) {
    proposalStatus = 'applied'
  }
  return {
    open: tab.chat.open,
    hasDraft: hasCanvasChatDraft(thread) || thread.importingAttachments,
    draftReferences: thread.explicitRefs.map(({ id, outputId, sourceId }) => ({
      id,
      outputId,
      sourceId,
    })),
    draftAttachments: summarizeAttachments(
      thread.attachments,
      !messageId && !!includeAttachmentText,
    ),
    latestUserMessageId: thread.messages
      .slice()
      .reverse()
      .find((entry) => entry.role === 'user')?.id,
    threadId: thread.id,
    pending: thread.pending || !!thread.compacting,
    compactedCount: thread.contextSummary?.compactedCount ?? 0,
    uncompactedCount: uncompactedConversationMessages(thread).length,
    message: message && {
      id: message.id,
      role: message.role,
      text: message.content.slice(0, 8000),
      attachments: summarizeAttachments(
        message.attachments,
        !!messageId && !!includeAttachmentText,
      ),
      references: message.references?.map(({ id, outputId, sourceId }) => ({
        id,
        outputId,
        sourceId,
      })),
      edit: message.proposal?.edit,
      differences,
      proposalId: proposalStatus ? message.id : undefined,
      proposalStatus,
      proposalIssue,
      targetIds: message.appliedTargets?.map((target) => target.id),
    },
  }
}

function readDocument(tab: CanvasProjectTab, query: CanvasContextQuery): CanvasContextDocument {
  const references =
    query.nodeId !== undefined ? [{ id: query.nodeId, outputId: query.outputId }] : []
  const { session } = tab
  const totalNodes = session.images.length + session.operations.length
  const end = query.offset + query.limit
  const nodeIds = new Set<number>()
  if (query.nodeId !== undefined) {
    nodeIds.add(query.nodeId)
  } else {
    for (let index = query.offset; index < Math.min(end, totalNodes); index++) {
      const node =
        index < session.images.length
          ? session.images[index]
          : session.operations[index - session.images.length]
      nodeIds.add(node.id)
    }
  }
  const outputPage =
    query.outputOffset !== undefined
      ? { offset: query.outputOffset, limit: query.outputLimit ?? 30 }
      : undefined
  const { images, operations } = buildCanvasAiSnapshot(
    session,
    tab.name,
    references,
    nodeIds,
    outputPage,
  )
  if (outputPage && !operations.length) {
    throw new Error('请指定操作节点读取结果历史')
  }
  if (query.nodeId !== undefined && !images.length && !operations.length) {
    throw new Error('此节点已移除，请重新读取画布')
  }
  if (
    query.outputId !== undefined &&
    !operations.some((node) => node.outputs.some((output) => output.id === query.outputId))
  ) {
    throw new Error('此节点没有指定的结果版本，请重新读取画布')
  }
  const connections: CanvasContextDocument['connections'] = []
  for (const node of operations) {
    if (node.sourceId !== null) {
      connections.push({
        from: node.sourceId,
        to: node.id,
        role: node.kind === 'generate' || node.kind === 'img2img' ? 'img2img' : 'source',
      })
    }
    for (const ref of node.preciseReferences) {
      if (ref.imageId !== undefined) {
        connections.push({ from: ref.imageId, to: node.id, role: 'precise' })
      }
    }
    for (const ref of node.vibeReferences) {
      if (ref.imageId !== undefined) {
        connections.push({ from: ref.imageId, to: node.id, role: 'vibe' })
      }
    }
  }
  const producers = new Set(session.operations.map((node) => node.id))
  for (const image of images) {
    if (image.operationId !== undefined && producers.has(image.operationId)) {
      connections.push({ from: image.operationId, to: image.id, role: 'output' })
    }
  }
  let nextOutputOffset: number | null | undefined
  if (outputPage) {
    const end = outputPage.offset + outputPage.limit
    nextOutputOffset = end < operations[0].outputCount ? end : null
  }
  const history = canvasHistory(session)
  const idle = !session.operations.some((node) => runningCards.has(node))
  return {
    tabId: tab.id,
    revision: tab.revision,
    camera: { ...session.camera },
    canUndo: idle && history.canUndo.value,
    canRedo: idle && history.canRedo.value,
    selectedId: tab.session.selectedId,
    totalNodes,
    nextOutputOffset,
    nextOffset: query.nodeId === undefined && end < totalNodes ? end : null,
    images,
    operations,
    connections,
    chat: readChat(tab, query),
  }
}

export function useCanvasMcpContext(
  tabs: Readonly<Ref<CanvasProjectTab[]>>,
  activeId: Readonly<Ref<string>>,
  restoring: () => boolean,
) {
  let stop: (() => void) | undefined
  function read(query: CanvasContextQuery): CanvasWindowContext {
    if (restoring()) {
      throw new Error('画布正在恢复，请稍后重新读取')
    }
    const tab = tabs.value.find((item) => item.id === (query.tabId ?? activeId.value))
    if (!tab) {
      throw new Error('指定的画布标签已关闭，请重新读取标签列表')
    }
    const document = readDocument(tab, query)
    let maskPreviewPng: string | undefined
    if (query.maskSize) {
      const node = document.operations[0]
      if (
        !node ||
        node.id !== query.nodeId ||
        node.kind !== 'inpaint' ||
        node.sourceId === null ||
        !node.hasMask
      ) {
        throw new Error('请指定已连接底图且已绘制遮罩的局部重绘节点')
      }
      maskPreviewPng = canvasMaskPreviews(
        tab.session,
        [{ id: node.id, sourceId: node.sourceId }],
        query.maskSize,
      )[0]?.png
      if (!maskPreviewPng) {
        throw new Error('底图尺寸不可用，无法预览遮罩')
      }
    }
    return {
      open: true,
      maskPreviewPng,
      activeTabId: activeId.value,
      tabs: tabs.value.map((item) => ({
        id: item.id,
        title: item.name,
        revision: item.revision,
        dirty: isCanvasProjectDirty(item),
        selectedId: item.session.selectedId,
      })),
      document,
    }
  }

  onMounted(() => {
    stop = window.canvasApi.onContextRequest?.(async (query) => {
      let reply: CanvasContextReply
      try {
        if (query.awaitPaint) {
          await nextTick()
          // 等待抽屉实际展开，避开进场动画的半透明帧。无关的加载动画不应阻塞截图。
          const panels = document.querySelectorAll(
            '.canvas-ai-drawer-enter-active, .canvas-ai-drawer-leave-active, .canvas-drawer-enter-active, .canvas-drawer-leave-active',
          )
          const animations = Array.from(panels).flatMap((panel) => panel.getAnimations())
          await Promise.allSettled(
            animations
              .filter(
                (animation) =>
                  animation.playState === 'running' &&
                  Number.isFinite(animation.effect?.getComputedTiming().endTime),
              )
              .map((animation) => animation.finished),
          )
          await waitForVisiblePreviews()
        }
        reply = { context: read(query) }
      } catch (error) {
        reply = { error: error instanceof Error ? error.message : '无法读取画布' }
      }
      // Reactive settings can contain proxies; IPC accepts only plain structured data.
      void window.canvasApi
        .replyContext(query.requestId, JSON.parse(JSON.stringify(reply)))
        .catch(reportError)
    })
  })
  onBeforeUnmount(() => stop?.())
}

// 适配全图后才会开始解码先前视口外的缩略图。只在截屏时等待，不拖慢普通读取。
async function waitForVisiblePreviews() {
  const viewport = document.querySelector('.canvas-viewport')
  const deadline = performance.now() + 750
  const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  await nextFrame()
  if (viewport) {
    const visible = viewport.getBoundingClientRect()
    const decoded = new Set<HTMLImageElement>()
    while (performance.now() < deadline) {
      let pending = false
      const images: HTMLImageElement[] = []
      for (const element of viewport.querySelectorAll(
        '[data-preview-loading], img.canvas-thumbnail',
      )) {
        const box = element.getBoundingClientRect()
        if (
          box.right <= visible.left ||
          box.left >= visible.right ||
          box.bottom <= visible.top ||
          box.top >= visible.bottom
        ) {
          continue
        }
        if (element instanceof HTMLImageElement) {
          if (!decoded.has(element)) {
            images.push(element)
          }
        } else {
          pending = true
        }
      }
      if (images.length) {
        // complete 只表明字节传输结束。异步解码的大图此时仍可能只绘制了上半部分。
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          Promise.allSettled(images.map((image) => image.decode())),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.max(0, deadline - performance.now()))
          }),
        ])
        clearTimeout(timer)
        images.forEach((image) => decoded.add(image))
        pending = true
      }
      if (!pending) {
        break
      }
      await nextFrame()
    }
  }
  await nextFrame()
}
