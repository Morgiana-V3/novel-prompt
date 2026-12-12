import { randomUUID } from 'node:crypto'
import type { TaskKind } from '../../../shared/tasks/model'
import { findImageByName } from '../../modules/images/access'
import type { TaskManager } from '../../modules/tasks/task-manager'
import type { DesktopBridge } from '../desktop/bridge'
import type { McpSessionOptions } from './types'

export function agentExecutor(
  tasks: TaskManager,
  desktop: DesktopBridge,
  send: (channel: string, value: unknown) => void,
): NonNullable<McpSessionOptions['execute']> {
  const kinds: Record<string, TaskKind> = {
    optimize_prompt: 'optimize',
    preview_prompt: 'preview',
    preview_tag_translations: 'db-translate',
    plan_inpaint: 'inpaint-plan',
    generate_image: 'generate',
    inpaint_image: 'inpaint',
    generate_workspace: 'page-generate',
    run_workspace_image_tool: 'page-generate',
    analyze_prompt: 'agent',
    reverse_image: 'reverse-analyze',
  }
  return async (tool, args, signal, report) => {
    if (signal.aborted) {
      throw new Error('已取消')
    }
    // Frontend actions invoke the renderer's existing task handlers. Registering a
    // second outer task here would duplicate task ownership and generation locks.
    if (tool.name.startsWith('ui_')) {
      return tool.run(args, signal, report)
    }
    if (
      tool.name === 'answer_ai_request' ||
      tool.name === 'set_ai_session' ||
      tool.name === 'cancel_task' ||
      tool.name === 'get_app_state' ||
      tool.name === 'list_tasks' ||
      (tool.annotations?.readOnlyHint && !kinds[tool.name])
    ) {
      return tool.run(args, signal, report)
    }
    const kind = kinds[tool.name] ?? 'agent'
    const generation = ['generate', 'inpaint', 'page-generate'].includes(kind)
    // 生图共用生成锁；图片反推与界面共用本地识图锁
    let resource: 'generation' | 'reverse' | undefined
    if (generation) {
      resource = 'generation'
    } else if (kind === 'reverse-analyze') {
      resource = 'reverse'
    }
    return tasks.run(
      kind,
      async (ctx) => {
        const cancel = () => tasks.cancel(ctx.id)
        signal.addEventListener('abort', cancel, { once: true })
        if (signal.aborted) {
          cancel()
        }
        const progress = (message: string, current?: number, total?: number) => {
          ctx.progress(message, current, total)
          report(message, current, total)
        }
        progress(tool.title ?? tool.name)
        try {
          if (ctx.signal.aborted) {
            throw new Error('已取消')
          }
          const result = await tool.run(args, ctx.signal, progress)
          if (generation) {
            send('gallery:changed', null)
            if (
              desktop.connected() &&
              !desktop.state?.blockers.length &&
              typeof result === 'string'
            ) {
              try {
                const output = JSON.parse(result)
                const name = output.images?.at(-1)?.name ?? output.image?.name
                const image = name ? await findImageByName(name) : null
                if (image) {
                  await desktop.request('show-image', { image })
                }
              } catch {
                /* A saved result must not be reported as a failed generation because its UI closed. */
              }
            }
          }
          if (tool.name.includes('skill')) {
            send('skills:changed', null)
          }
          if (tool.name.includes('favorite')) {
            send('favorites:changed', null)
          }
          if (tool.name.includes('snippet')) {
            send('snippets:changed', null)
          }
          return result
        } finally {
          signal.removeEventListener('abort', cancel)
          if (['delete_image', 'delete_workspace', 'delete_workspace_image'].includes(tool.name)) {
            send('gallery:changed', null)
          }
        }
      },
      {
        key: kind === 'agent' ? randomUUID() : kind,
        resource,
        cancelMode: generation ? 'after-current' : 'abort',
        origin: 'agent',
        label: tool.title ?? tool.name,
        targetId: typeof args.id === 'string' ? args.id : undefined,
      },
    )
  }
}
