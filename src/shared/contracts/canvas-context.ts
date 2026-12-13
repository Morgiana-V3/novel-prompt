import type { CanvasCamera } from '../canvas-project'
import type {
  CanvasAiImageSummary,
  CanvasAiEdit,
  CanvasAiNodeReference,
  CanvasAiOperationSummary,
  CanvasAiWireRole,
} from '../canvas-ai'

export interface CanvasContextQuery {
  /** 画布截图内部使用，普通读取不等待绘制。 */
  awaitPaint?: boolean
  tabId?: string
  offset: number
  limit: number
  messageId?: string
  includeAttachmentText?: boolean
  /** 缩略预览或与实际重绘共用的原尺寸灰度图。 */
  maskSize?: 'preview' | 'source'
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
    compactedCount: number
    uncompactedCount: number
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
        anlasEstimate?: string
        presetWarnings?: string[]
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

export const CANVAS_VISIBILITY = ['closed', 'hidden', 'minimized', 'visible'] as const
export type CanvasVisibility = (typeof CANVAS_VISIBILITY)[number]

export interface CanvasWindowContext {
  /** 主进程读取真实窗口后补入，渲染端的文档快照不决定可见性。 */
  visibility?: CanvasVisibility
  /** IPC only. MCP returns this PNG as a separate image block. */
  maskPreviewPng?: string
  open: boolean
  activeTabId: string | null
  tabs: CanvasContextTab[]
  document: CanvasContextDocument | null
}

export type CanvasContextReply = { context: CanvasWindowContext } | { error: string }
