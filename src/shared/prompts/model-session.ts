/** 只向前台公开连接状态和本轮进度，不广播模型上下文。 */
export const MODEL_TASKS = {
  optimize: '优化提示词',
  semantic: '描述转提示词',
  reverse: '图片反推',
  preview: '画面推测',
  inpaint: '重绘规划',
  workspace: '工作台讨论',
  canvas: '画布助手',
  summary: '画布对话摘要',
  translate: '词库翻译',
} as const
export type ModelTask = keyof typeof MODEL_TASKS

export interface ModelSessionState {
  mode: 'off' | 'active' | 'paused'
  revision: number
  agent?: string
  expiresAt?: number
  pending: number
  history?: ModelRoundActivity[]
  recent?: ModelRoundActivity
}

export interface ModelRoundActivity {
  taskId: string | null
  requestId: string
  at: number
  task: ModelTask
  round: number
  phase: 'pending' | 'received' | 'cancelled' | 'failed'
  images: number
  tools: string[]
}
