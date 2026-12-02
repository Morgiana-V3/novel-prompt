import type { CanvasAiEdit, CanvasAiMode, CanvasAiNodeReference } from '../canvas-ai'
import type { NaiImage } from '../images/types'

export type CanvasCommandAction =
  | { kind: 'open_window' }
  | { kind: 'fit_all' }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'new_tab'; title: string }
  | { kind: 'switch_tab'; targetTabId: string }
  | { kind: 'place_image'; image: NaiImage }
  | { kind: 'select_node'; nodeId: number; outputId?: string }
  | {
      kind: 'nudge_node'
      nodeId: number
      direction: 'left' | 'right' | 'up' | 'down'
      large?: boolean
    }
  | { kind: 'add_ai_reference'; nodeId: number; outputId?: string }
  | { kind: 'set_ai_drawer'; open: boolean }
  | { kind: 'ask_ai'; message: string; mode: CanvasAiMode; references?: CanvasAiNodeReference[] }
  | {
      kind: 'propose_edit'
      message: string
      edit: CanvasAiEdit
      references?: CanvasAiNodeReference[]
    }
  | { kind: 'apply_proposal'; proposalId: string }
  | { kind: 'run_operation'; nodeId: number }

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
  imageName?: string
  message?: string
  aiOpen?: boolean
}
export type CanvasCommandReply = { result: CanvasCommandResult } | { error: string }
