import { markRaw } from 'vue'
import type {
  CanvasAiAttachment,
  CanvasAiEdit,
  CanvasAiMessage,
  CanvasAiNodeReference,
  CanvasAiRequest,
} from '@shared/canvas-ai'
import { CANVAS_AI_HISTORY_WINDOW, canvasAiRecentReferences } from '@shared/canvas-ai'
import { taskIsActive } from '@shared/tasks/model'
import { cleanErr } from '../../shared/lib/format'
import {
  scopeCanvasAiEditGuard,
  type CanvasAiAppliedTarget,
  type CanvasAiEditGuard,
} from './canvas-ai-edits'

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
  parts?: CanvasDraftPart[]
  references?: CanvasChatReference[]
  skills?: string[]
  deliveryError?: string
  appliedTargets?: CanvasAiAppliedTarget[]
  proposal?: { edit: CanvasAiEdit; guard: CanvasAiEditGuard; applying: boolean; error: string }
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

export function canvasRequestMessages(messages: CanvasChatMessage[]): CanvasAiMessage[] {
  return messages
    .filter((message) => !message.deliveryError)
    .slice(-CANVAS_AI_HISTORY_WINDOW)
    .map(({ role, content, references, attachments }) => ({
      role,
      content,
      attachments: attachments?.map((file) => ({ ...file })),
      references: references?.map(({ id, outputId, sourceId }) => ({ id, outputId, sourceId })),
    }))
}

// A request belongs to the originating conversation even while its drawer is unmounted.
export async function askForCanvasConversation(
  thread: CanvasConversation,
  request: CanvasAiRequest,
  userMessage: CanvasChatMessage,
  guard?: CanvasAiEditGuard,
  frontendId?: string,
) {
  if (thread.pending) {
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
  let offTasks: (() => void) | undefined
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
    const result = await window.canvasApi.askCanvasAi({ ...request, requestId }, frontendId)
    const reply: CanvasChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: result.message,
    }
    if (request.mode === 'edit' && result.edit && guard) {
      const referencedIds = new Set(request.referencedIds)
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
    thread.messages.push(reply)
    return reply
  } catch (reason) {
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
    offTasks?.()
    thread.pending = false
    thread.step = ''
    thread.taskId = undefined
  }
}
