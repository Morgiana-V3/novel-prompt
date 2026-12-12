import type { CanvasAiCompactRequest, CanvasAiRequest } from '../../../shared/canvas-ai'
import type { IpcActions } from '../../../shared/contracts/api'
import type {
  AiInpaintRequest,
  AiOptimizeRequest,
  AiPreviewRequest,
} from '../../../shared/prompts/types'
import type { TaskContext } from '../tasks/context'
import { askCanvasAi, compactCanvasConversation } from './canvas-agent'
import { planInpaint } from './inpaint-planner'
import { optimizePrompt } from './optimizer'
import { previewPrompt } from './previewer'
import { getSettings } from '../settings/service'

export function createPromptsActions(context: TaskContext) {
  const { tasks, send } = context

  function canvasTask<T>(
    requestId: string | undefined,
    perform: (onStep: (step: string) => void, signal: AbortSignal) => Promise<T>,
  ) {
    const front = context.canvasCommand
    return tasks.run(
      'canvas-ai',
      async ({ id, signal, progress }) => {
        const cancel = () => tasks.cancel(id)
        front?.signal.throwIfAborted()
        front?.signal.addEventListener('abort', cancel, { once: true })
        try {
          return await perform((step) => {
            if (progress(step)) {
              front?.report(step)
              send('ai:step', { id, kind: 'canvas', step })
            }
          }, signal)
        } finally {
          front?.signal.removeEventListener('abort', cancel)
        }
      },
      { targetId: requestId, ...(front ? { origin: 'agent', label: front.label } : {}) },
    )
  }

  return {
    'ai:optimize': (req: AiOptimizeRequest, actionId?: string) => {
      const front = context.claimFrontend(
        actionId,
        req.referenceImage ? 'reverse-compose' : 'creation-ai-run',
        '',
      )
      if (front && !getSettings().mcpAllowAi) {
        throw new Error('Agent 调用 AI 的权限已关闭')
      }
      return tasks.run(
        'optimize',
        async ({ id, signal, progress }) => {
          const cancel = () => tasks.cancel(id)
          front?.signal.throwIfAborted()
          front?.signal.addEventListener('abort', cancel, { once: true })
          try {
            return await optimizePrompt(
              req,
              (step) => {
                front?.report(step)
                if (progress(step)) {
                  send('ai:step', { id, kind: 'optimize', step })
                }
              },
              signal,
            )
          } finally {
            front?.signal.removeEventListener('abort', cancel)
          }
        },
        front ? { origin: 'agent', label: front.label } : {},
      )
    },
    'ai:preview': (req: AiPreviewRequest) =>
      tasks.run('preview', ({ id, signal, progress }) =>
        previewPrompt(
          req,
          (step) => {
            if (progress(step)) {
              send('ai:step', { id, kind: 'preview', step })
            }
          },
          signal,
        ),
      ),
    'ai:inpaint-plan': (req: AiInpaintRequest) =>
      tasks.run('inpaint-plan', async ({ signal, progress }) => {
        progress('正在分析图片与区域批注…')
        const result = await planInpaint(req, signal)
        progress('分析完成')
        return result
      }),
    'ai:inpaint-plan-cancel': () => tasks.cancelKey('inpaint-plan'),
    'ai:canvas-ask': (req: CanvasAiRequest) =>
      canvasTask(req.requestId, (onStep, signal) =>
        askCanvasAi(req, onStep, signal, (event) => send('ai:canvas-stream', event)),
      ),
    'ai:canvas-compact': (req: CanvasAiCompactRequest) =>
      canvasTask(req.requestId, (onStep, signal) => compactCanvasConversation(req, onStep, signal)),
  } satisfies Partial<IpcActions>
}
