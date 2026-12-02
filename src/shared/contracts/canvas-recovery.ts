import type { CanvasSession } from '../canvas-project'

export interface CanvasRecoveryTab {
  id: string
  name: string
  revision: number
  contentRevision: number
  saved: number
  session: CanvasSession
  chat: string
  /** Original source no longer exists or its pixels changed. Restore guards against the same snapshot. */
  assetRenames?: Record<string, string>
}

export interface CanvasRecoverySession {
  activeId: string
  tabs: CanvasRecoveryTab[]
}

export interface CanvasRecoveryResult extends CanvasRecoverySession {
  /** Preserved original index and PNG bundles when a local session needed repair. */
  archive?: string
  warnings: string[]
}
