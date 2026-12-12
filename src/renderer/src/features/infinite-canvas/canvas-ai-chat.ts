import { markRaw } from 'vue'
import type {
  CanvasAiAttachment,
  CanvasAiEdit,
  CanvasAiMessage,
  CanvasAiNodeReference,
  CanvasAiRequest,
  CanvasAiUsage,
} from '@shared/canvas-ai'
import { canvasAiRecentReferences } from '@shared/canvas-ai'
import { taskIsActive } from '@shared/tasks/model'
import { cleanErr } from '../../shared/lib/format'
import {
  scopeCanvasAiEditGuard,
  type CanvasAiAppliedTarget,
  type CanvasAiEditGuard,
} from './canvas-ai-edits'
import { createReplyBuffer } from './stream-smoother'

export interface CanvasChatReference extends CanvasAiNodeReference {
  title: string
}

export type CanvasDraftPart =
  | { kind: 'text'; text: string }
  | { kind: 'ref'; reference: CanvasChatReference }
  | { kind: 'skill'; skillId: string; name: string }
  | { kind: 'file'; attachment: CanvasAiAttachment }

export interface CanvasChatMessage extends CanvasAiMessage {
  id: string
  origin?: 'external'
  streaming?: boolean
  parts?: CanvasDraftPart[]
  references?: CanvasChatReference[]
  skills?: string[]
  deliveryError?: string
  appliedTargets?: CanvasAiAppliedTarget[]
  proposal?: { edit: CanvasAiEdit; guard: CanvasAiEditGuard; applying: boolean; error: string }
}

export interface CanvasContextSummaryState {
  coverageVersion: 2
  text: string
  upToMessageId: string
  compactedCount: number
  updatedAt: number
}

export interface CanvasConversation {
  id: string
  draft: string
  draftParts: CanvasDraftPart[]
  attachments: CanvasAiAttachment[]
  importingAttachments: boolean
  explicitRefs: CanvasChatReference[]
  selectedSkillIds: string[]
  messages: CanvasChatMessage[]
  pending: boolean
  compacting?: boolean
  contextSummary?: CanvasContextSummaryState
  lastUsage?: CanvasAiUsage
  taskId?: string
  step: string
  error: string
}

export interface CanvasAiChatState {
  open: boolean
  activeId: string
  conversations: CanvasConversation[]
}

export function createConversation(): CanvasConversation {
  return {
    id: crypto.randomUUID(),
    draft: '',
    draftParts: [],
    attachments: [],
    importingAttachments: false,
    explicitRefs: [],
    selectedSkillIds: [],
    messages: [],
    pending: false,
    compacting: false,
    step: '',
    error: '',
  }
}

export function createCanvasAiChat(): CanvasAiChatState {
  const conversation = createConversation()
  return { activeId: conversation.id, open: false, conversations: [conversation] }
}

export function hasCanvasChatDraft(thread: CanvasConversation) {
  return Boolean(
    thread.draft ||
    thread.attachments.length ||
    thread.explicitRefs.length ||
    thread.selectedSkillIds.length,
  )
}

export function conversationBusy(entry: CanvasConversation) {
  return (
    entry.pending ||
    Boolean(entry.compacting) ||
    entry.importingAttachments ||
    entry.messages.some((message) => message.proposal?.applying)
  )
}

export function removeCanvasConversation(chat: CanvasAiChatState, id: string) {
  const index = chat.conversations.findIndex((entry) => entry.id === id)
  const entry = chat.conversations[index]
  if (!entry || conversationBusy(entry)) {
    return
  }
  chat.conversations.splice(index, 1)
  if (!chat.conversations.length) {
    chat.conversations.push(createConversation())
  }
  if (chat.activeId === id) {
    chat.activeId = chat.conversations[Math.min(index, chat.conversations.length - 1)].id
  }
}

/** 返回尚未被压缩摘要覆盖的有效消息列表 */
export function uncompactedConversationMessages(
  thread: Pick<CanvasConversation, 'messages' | 'contextSummary'>,
  extra?: CanvasChatMessage,
): CanvasChatMessage[] {
  const valid = thread.messages.filter((message) => !message.deliveryError)
  if (extra) {
    valid.push(extra)
  }
  const anchorId = thread.contextSummary?.upToMessageId
  if (!anchorId) {
    return valid
  }
  const index = valid.findIndex((message) => message.id === anchorId)
  return index >= 0 ? valid.slice(index + 1) : valid
}

export function canvasRequestMessages(messages: CanvasChatMessage[]): CanvasAiMessage[] {
  return messages
    .filter((message) => !message.deliveryError)
    .map(({ role, content, references, attachments }) => ({
      role,
      content,
      attachments: attachments?.map((file) => ({ ...file })),
      references: references?.map(({ id, outputId, sourceId }) => ({ id, outputId, sourceId })),
    }))
}

export async function compactCanvasThread(
  thread: CanvasConversation,
  canvasTitle?: string,
  ticket?: string,
) {
  if (thread.pending || thread.compacting) {
    return
  }
  const active = uncompactedConversationMessages(thread)
  if (active.length < 4) {
    return
  }
  const requestId = crypto.randomUUID()
  thread.compacting = true
  thread.error = ''
  thread.step = '正在压缩上下文…'
  try {
    const result = await window.canvasApi.compactCanvasAi(
      {
        requestId,
        previousSummary: thread.contextSummary?.text,
        messages: canvasRequestMessages(active),
        canvasTitle,
      },
      ticket,
    )
    const boundary = active[result.compactedDeltaCount - 1]
    if (boundary) {
      thread.contextSummary = {
        coverageVersion: 2,
        text: result.summary,
        upToMessageId: boundary.id,
        compactedCount: (thread.contextSummary?.compactedCount ?? 0) + result.compactedDeltaCount,
        updatedAt: Date.now(),
      }
      thread.lastUsage = undefined
    }
  } catch (reason) {
    thread.error = cleanErr(reason)
  } finally {
    thread.compacting = false
    thread.step = ''
  }
}

// A request belongs to the originating conversation even while its drawer is unmounted.
export async function askForCanvasConversation(
  thread: CanvasConversation,
  request: CanvasAiRequest,
  userMessage: CanvasChatMessage,
  guard?: CanvasAiEditGuard,
  frontendId?: string,
  sentValidMessages?: CanvasChatMessage[],
) {
  if (thread.pending || thread.compacting) {
    return
  }
  const requestId = crypto.randomUUID()
  const draft = thread.draft
  const draftParts = thread.draftParts
  const attachments = thread.attachments
  const explicitRefs = thread.explicitRefs
  const selectedSkillIds = thread.selectedSkillIds
  thread.pending = true
  thread.step = '正在理解画布与需求…'
  thread.error = ''
  thread.draft = ''
  thread.draftParts = []
  thread.attachments = []
  thread.explicitRefs = []
  thread.selectedSkillIds = []
  thread.messages.push(userMessage)
  const replyId = crypto.randomUUID()
  let replyMessage: CanvasChatMessage | undefined
  function ensureReplyMessage(): CanvasChatMessage {
    if (!replyMessage) {
      thread.messages.push({
        id: replyId,
        role: 'assistant',
        content: '',
        streaming: true,
      })
      replyMessage = thread.messages.find((entry) => entry.id === replyId)
    }
    return replyMessage!
  }
  const buffer = createReplyBuffer(
    (chunk) => {
      ensureReplyMessage().content += chunk
    },
    () => {
      if (replyMessage) {
        replyMessage.content = ''
      }
    },
  )
  let offTasks: (() => void) | undefined
  let offStream: (() => void) | undefined
  try {
    offTasks = window.canvasApi.onTasks((snapshot) => {
      const task = snapshot.tasks.find(
        (entry) => entry.kind === 'canvas-ai' && entry.targetId === requestId,
      )
      if (task) {
        thread.taskId = task.status === 'running' ? task.id : undefined
        if (taskIsActive(task)) {
          thread.step = task.message
        }
      }
    })
    offStream = window.canvasApi.onCanvasAiStream((event) => {
      if (event.requestId !== requestId) {
        return
      }
      if (event.kind === 'delta' && event.text) {
        buffer.push(event.text)
      } else if (event.kind === 'reset') {
        buffer.reset()
      } else if (event.kind === 'step' && event.step) {
        thread.step = event.step
      }
    })
    const result = await window.canvasApi.askCanvasAi({ ...request, requestId }, frontendId)
    await buffer.finish(result.message)
    const reply = ensureReplyMessage()
    if (reply.content !== result.message) {
      reply.content = result.message
    }
    delete reply.streaming
    if (result.compaction && sentValidMessages?.length) {
      const boundary = sentValidMessages[result.compaction.compactedDeltaCount - 1]
      if (boundary) {
        thread.contextSummary = {
          coverageVersion: 2,
          text: result.compaction.text,
          upToMessageId: boundary.id,
          compactedCount:
            (thread.contextSummary?.compactedCount ?? 0) + result.compaction.compactedDeltaCount,
          updatedAt: Date.now(),
        }
      }
    }
    if (result.usage) {
      thread.lastUsage = result.usage
    }
    if (request.mode === 'edit' && result.edit && guard) {
      const referencedIds = new Set([
        ...request.referencedIds,
        ...(result.inspectedOperationIds ?? []),
      ])
      // 保护请求中冻结的底图；已移除的历史卡片不妨碍仍可定位的原始底图。
      const recentReferences = canvasAiRecentReferences(request.messages).map(
        ({ reference }) => reference,
      )
      for (const reference of [...(request.references ?? []), ...recentReferences]) {
        if (guard.has(reference.id)) {
          referencedIds.add(reference.id)
        }
        if (reference.sourceId !== undefined && guard.has(reference.sourceId)) {
          referencedIds.add(reference.sourceId)
        }
      }
      reply.proposal = {
        edit: result.edit,
        guard: markRaw(scopeCanvasAiEditGuard(guard, result.edit, [...referencedIds])),
        applying: false,
        error: '',
      }
    }
    return reply
  } catch (reason) {
    buffer.stop()
    if (replyMessage) {
      thread.messages = thread.messages.filter((message) => message.id !== replyId)
    }
    const error = cleanErr(reason)
    if (hasCanvasChatDraft(thread) || thread.importingAttachments) {
      const failedMessage = thread.messages.find((message) => message.id === userMessage.id)
      if (failedMessage) {
        failedMessage.deliveryError = error
      }
    } else {
      thread.messages = thread.messages.filter((message) => message.id !== userMessage.id)
      thread.attachments = attachments
      thread.draft = draft
      thread.draftParts = draftParts
      thread.explicitRefs = explicitRefs
      thread.selectedSkillIds = selectedSkillIds
      thread.error = error
    }
    if (frontendId) {
      throw reason
    }
  } finally {
    buffer.stop()
    offStream?.()
    offTasks?.()
    thread.pending = false
    thread.step = ''
    thread.taskId = undefined
  }
}
