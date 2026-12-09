import type { CanvasCamera } from '../canvas-project'
import type {
  CanvasAiImageSummary,
  CanvasAiEdit,
  CanvasAiNodeReference,
  CanvasAiOperationSummary,
  CanvasAiWireRole,
} from '../canvas-ai'

export interface CanvasContextQuery {
  tabId?: string
  offset: number
  limit: number
  messageId?: string
  includeAttachmentText?: boolean
  nodeId?: number
  outputId?: string
  outputOffset?: number
  outputLimit?: number
}

export interface CanvasContextRequest extends CanvasContextQuery {
  requestId: string
}

export interface CanvasContextTab {
  id: string
  title: string
  revision: number
  dirty: boolean
  selectedId: number | null
}

export interface CanvasContextAttachment {
  kind: 'image' | 'document'
  label: string
  imageName?: string
  textLength?: number
  text?: string
}

export interface CanvasContextDocument {
  camera: CanvasCamera
  canUndo: boolean
  canRedo: boolean
  tabId: string
  revision: number
  selectedId: number | null
  chat?: {
    open: boolean
    hasDraft: boolean
    threadId: string
    draftReferences?: CanvasAiNodeReference[]
    draftAttachments?: CanvasContextAttachment[]
    latestUserMessageId?: string
    pending: boolean
    message?: {
      id: string
      role: 'user' | 'assistant'
      text: string
      attachments?: CanvasContextAttachment[]
      references?: CanvasAiNodeReference[]
      edit?: CanvasAiEdit
      differences?: {
        nodeId: number
        fields: { label: string; before?: string; after?: string }[]
      }[]
      proposalId?: string
      proposalStatus?: 'pending' | 'unchanged' | 'stale' | 'unavailable' | 'applied'
      proposalIssue?: string
      targetIds?: number[]
    }
  }
  totalNodes: number
  nextOutputOffset?: number | null
  nextOffset: number | null
  images: CanvasAiImageSummary[]
  operations: CanvasAiOperationSummary[]
  connections: { from: number; to: number; role: CanvasAiWireRole | 'output' }[]
}

export interface CanvasWindowContext {
  open: boolean
  activeTabId: string | null
  tabs: CanvasContextTab[]
  document: CanvasContextDocument | null
}

export type CanvasContextReply = { context: CanvasWindowContext } | { error: string }
