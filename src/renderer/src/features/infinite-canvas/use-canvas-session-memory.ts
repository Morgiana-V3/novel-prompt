import { markRaw, type Ref } from 'vue'
import type { CanvasRecoverySession, CanvasRecoveryTab } from '@shared/contracts/canvas-recovery'
import { createCanvasAiChat, type CanvasAiChatState } from './canvas-ai-chat'
import type { CanvasProjectTab } from './use-canvas-projects'

function serializeChat(chat: CanvasAiChatState) {
  return JSON.stringify(chat, (_key, value) => (value instanceof Map ? [...value] : value))
}

export function restoreCanvasChat(entry: CanvasRecoveryTab): CanvasAiChatState {
  if (!entry.chat) {
    return createCanvasAiChat()
  }
  const chat = JSON.parse(entry.chat) as CanvasAiChatState
  if (
    !chat ||
    !Array.isArray(chat.conversations) ||
    !chat.conversations.some((thread) => thread.id === chat.activeId)
  ) {
    throw new Error('无法读取本机保存的画布对话')
  }
  for (const thread of chat.conversations) {
    if (
      !thread ||
      typeof thread.id !== 'string' ||
      typeof thread.draft !== 'string' ||
      !Array.isArray(thread.messages) ||
      !Array.isArray(thread.explicitRefs) ||
      !Array.isArray(thread.selectedSkillIds) ||
      (thread.attachments != null && !Array.isArray(thread.attachments)) ||
      thread.messages.some((message) => !message || typeof message.content !== 'string')
    ) {
      throw new Error('画布对话内容无法读取')
    }
    thread.attachments ??= []
    thread.draftParts = Array.isArray(thread.draftParts) ? thread.draftParts : []
    if (thread.pending) {
      thread.error = '上次退出时回复尚未完成。请核对对话后再发送。'
    }
    thread.pending = false
    thread.compacting = false
    thread.importingAttachments = false
    thread.taskId = undefined
    thread.step = ''
    if (
      thread.contextSummary &&
      (thread.contextSummary.coverageVersion !== 2 ||
        typeof thread.contextSummary.text !== 'string' ||
        typeof thread.contextSummary.upToMessageId !== 'string' ||
        typeof thread.contextSummary.compactedCount !== 'number')
    ) {
      delete thread.contextSummary
    }
    for (const message of thread.messages) {
      delete message.streaming
      const proposal = message.proposal
      if (!proposal) {
        continue
      }
      if (!Array.isArray(proposal.guard)) {
        delete message.proposal
        continue
      }
      const guard = new Map<number, { content: string; sourceId?: number | null } | undefined>()
      for (const [id, item] of proposal.guard) {
        if (item && entry.assetRenames) {
          const renames = entry.assetRenames
          const content = JSON.parse(item.content, (key, value) =>
            (key === 'name' || key === 'imageName') &&
            typeof value === 'string' &&
            Object.hasOwn(renames, value)
              ? renames[value]
              : value,
          )
          item.content = JSON.stringify(content)
        }
        guard.set(id, item ?? undefined)
      }
      proposal.guard = markRaw(guard)
      proposal.applying = false
    }
  }
  return chat
}

export function useCanvasSessionMemory(
  tabs: Ref<CanvasProjectTab[]>,
  activeId: Ref<string>,
  onError: (error: unknown) => void,
  onSaved: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let pendingSince = 0
  let pendingWrite: Promise<void> = Promise.resolve()
  let reportedFailure = false
  let scheduledWrite: Promise<void> | undefined

  function cancelTimer() {
    clearTimeout(timer)
    pendingSince = 0
  }
  function flush(remaining = tabs.value, active = activeId.value) {
    cancelTimer()
    const snapshot: CanvasRecoverySession = {
      activeId: active,
      tabs: remaining.map((tab) => ({
        id: tab.id,
        name: tab.name,
        revision: tab.revision,
        contentRevision: tab.contentRevision,
        saved: tab.saved,
        session: JSON.parse(JSON.stringify(tab.session)),
        chat: serializeChat(tab.chat),
      })),
    }
    const write = pendingWrite.then(() => window.canvasApi.saveCanvasSession(snapshot))
    pendingWrite = write.catch(() => {})
    return write.then(() => {
      reportedFailure = false
      onSaved()
    })
  }
  function schedule() {
    clearTimeout(timer)
    pendingSince ||= Date.now()
    timer = setTimeout(
      async () => {
        if (scheduledWrite) {
          return
        }
        scheduledWrite = flush().catch((error) => {
          if (!reportedFailure) {
            reportedFailure = true
            onError(error)
          }
        })
        try {
          await scheduledWrite
        } finally {
          scheduledWrite = undefined
          if (pendingSince) {
            schedule()
          }
        }
      },
      Math.max(0, Math.min(1600, 12000 - (Date.now() - pendingSince))),
    )
  }
  return { flush, schedule, cancelTimer }
}
