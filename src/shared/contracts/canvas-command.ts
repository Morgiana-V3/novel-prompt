import type { CanvasCamera, CanvasStroke } from '../canvas-project'
import type { CanvasAiEdit, CanvasAiMode, CanvasAiNodeReference } from '../canvas-ai'
import type { PageExecutionObservation } from '../workspace/events'
import type { NaiImage } from '../images/types'

export type CanvasCommandAction =
  | { kind: 'open_window' }
  | { kind: 'close_window' }
  | { kind: 'fit_all' }
  | { kind: 'arrange_cards' }
  | { kind: 'set_camera'; camera: CanvasCamera }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'new_tab'; title: string }
  | { kind: 'switch_tab'; targetTabId: string }
  | { kind: 'extract_output'; nodeId: number; outputId?: string }
  | { kind: 'add_mask_strokes'; nodeId: number; sourceId: number; strokes: CanvasStroke[] }
  | { kind: 'place_image'; image: NaiImage }
  | { kind: 'select_node'; nodeId: number; outputId?: string }
  | {
      kind: 'nudge_node'
      nodeId: number
      direction: 'left' | 'right' | 'up' | 'down'
      large?: boolean
    }
  | { kind: 'add_ai_reference'; nodeId: number; outputId?: string }
  | { kind: 'set_ai_drawer'; open: boolean; messageId?: string }
  | { kind: 'compact_ai'; threadId: string; lastMessageId: string }
  | { kind: 'ask_ai'; message: string; mode: CanvasAiMode; references?: CanvasAiNodeReference[] }
  | {
      kind: 'propose_edit'
      message: string
      edit: CanvasAiEdit
      references?: CanvasAiNodeReference[]
    }
  | { kind: 'apply_proposal'; proposalId: string }
  | { kind: 'run_operation'; nodeId: number }

export interface CanvasCloseScope {
  tabId: string
  revision: number
}

export interface CanvasCommandRequest {
  requestId: string
  tabId?: string
  expectedRevision?: number
  stepDelayMs: number
  action: CanvasCommandAction
}
export interface CanvasCommandResult {
  tabId: string
  revision: number
  selectedId: number | null
  messageId?: string
  proposalId?: string
  nodeId?: number
  outputId?: string
  workspaceId?: string
  versionId?: string
  outputs?: { outputId: string; versionId?: string; imageName: string }[]
  latestExecution?: PageExecutionObservation | null
  imageName?: string
  message?: string
  aiOpen?: boolean
}
export type CanvasCommandReply = { result: CanvasCommandResult } | { error: string }
