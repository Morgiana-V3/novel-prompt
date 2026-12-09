import type {
  CanvasCommandAction,
  CanvasCommandRequest,
  CanvasCommandResult,
} from '../../../../shared/contracts/canvas-command'
import type { CanvasAiNodeReference } from '../../../../shared/canvas-ai'
import { imageInfo } from '../../../modules/images/library'
import { requireCanvasAgentPermission } from '../../desktop/canvas-commands'
import { CANVAS_EDIT_SCHEMA, parseCanvasProposalEdit } from '../canvas-edit-input'
import type { McpTool, McpProgress } from '../types'
import type { Schema } from '../schema'

const id = { type: 'string', minLength: 1, maxLength: 256 }
const nodeId = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
// Discovery and runtime rejection use the same action signatures.
const actionDomains = {
  窗口与视图: {
    open_window: [],
    close_window: [],
    new_tab: ['title'],
    switch_tab: ['target_tab_id'],
    fit_all: [],
    select_node: ['node_id', 'output_id'],
    set_ai_drawer: ['open'],
  },
  素材与编辑: {
    place_image: ['image_name'],
    extract_output: ['node_id', 'output_id'],
    nudge_node: ['node_id', 'direction', 'large'],
    undo: [],
    redo: [],
    add_ai_reference: ['node_id', 'output_id'],
    propose_edit: ['message', 'edit', 'references'],
    apply_proposal: ['proposal_id'],
  },
  授权执行: {
    ask_ai: ['message', 'mode', 'references', 'confirm'],
    run_operation: ['node_id', 'confirm'],
  },
}
const fields: Record<CanvasCommandAction['kind'], string[]> = {
  ...actionDomains.窗口与视图,
  ...actionDomains.素材与编辑,
  ...actionDomains.授权执行,
}
const optional = new Set(['output_id', 'references', 'large', 'mode'])
const signatures = Object.entries(actionDomains)
  .map(([domain, actions]) => {
    const names = Object.entries(actions).map(([action, keys]) => {
      const parameters = keys.map((key: string) => (optional.has(key) ? key + '?' : key))
      return parameters.length ? `${action}(${parameters.join(',')})` : action
    })
    return domain + '：' + names.join('、')
  })
  .join('。')
function actionFrom(args: Record<string, unknown>): CanvasCommandAction {
  const kind = args.action as CanvasCommandAction['kind']
  const allowed = fields[kind]
  const guarded = kind !== 'open_window'
  const scope = guarded ? ['tab_id', 'expected_revision'] : []
  if (
    Object.keys(args).some(
      (key) => !['action', 'step_delay_ms', ...scope, ...allowed].includes(key),
    )
  ) {
    throw new Error('存在不属于当前画布动作的参数')
  }
  for (const key of [...scope, ...allowed.filter((key) => !optional.has(key))]) {
    const value = args[key]
    if (value === undefined || (typeof value === 'string' && !value.trim())) {
      throw new Error('画布动作缺少有效参数 ' + key)
    }
  }
  if (kind === 'ask_ai' || kind === 'run_operation') {
    if (args.confirm !== true) {
      throw new Error('须获得用户授权并提供 confirm:true')
    }
    requireCanvasAgentPermission(kind)
  }
  const message = String(args.message ?? '').trim()
  const refs = args.references as CanvasAiNodeReference[] | undefined
  switch (kind) {
    case 'undo':
    case 'redo':
    case 'fit_all':
    case 'close_window':
    case 'open_window':
      return { kind }
    case 'new_tab':
      return { kind, title: String(args.title).trim() }
    case 'switch_tab':
      return { kind, targetTabId: String(args.target_tab_id) }
    case 'place_image': {
      const image = imageInfo(String(args.image_name))
      if (!image) {
        throw new Error('请使用图库中可读取的真实图片名称')
      }
      return { kind, image }
    }
    case 'extract_output':
    case 'add_ai_reference':
    case 'select_node':
      return { kind, nodeId: Number(args.node_id), outputId: args.output_id as string | undefined }
    case 'nudge_node':
      return {
        kind,
        nodeId: Number(args.node_id),
        direction: args.direction as 'left' | 'right' | 'up' | 'down',
        large: args.large as boolean | undefined,
      }
    case 'set_ai_drawer':
      return { kind, open: args.open === true }
    case 'propose_edit':
      return { kind, message, edit: parseCanvasProposalEdit(args.edit), references: refs }
    case 'apply_proposal':
      return { kind, proposalId: String(args.proposal_id) }
    case 'ask_ai':
      return { kind, message, mode: args.mode === 'chat' ? 'chat' : 'edit', references: refs }
    case 'run_operation':
      return { kind, nodeId: Number(args.node_id) }
  }
}
const properties: Record<string, Schema> = {
  action: { type: 'string', enum: Object.keys(fields) },
  tab_id: { ...id, description: '当前活动标签 id，切换时仍填原活动标签' },
  expected_revision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  title: { type: 'string', minLength: 1, maxLength: 160 },
  target_tab_id: id,
  image_name: { type: 'string', minLength: 1, maxLength: 255 },
  node_id: nodeId,
  output_id: id,
  direction: { type: 'string', enum: ['left', 'right', 'up', 'down'] },
  large: { type: 'boolean' },
  open: { type: 'boolean' },
  message: { type: 'string', minLength: 1, maxLength: 8000 },
  mode: { type: 'string', enum: ['chat', 'edit'] },
  references: {
    type: 'array',
    maxItems: 6,
    items: {
      type: 'object',
      properties: { id: nodeId, outputId: id, sourceId: nodeId },
      required: ['id'],
      additionalProperties: false,
    },
  },
  edit: CANVAS_EDIT_SCHEMA,
  proposal_id: id,
  confirm: { type: 'boolean' },
  step_delay_ms: { type: 'integer', minimum: 0, maximum: 5000 },
}
export function canvasCommandTool(
  run: (
    input: Omit<CanvasCommandRequest, 'requestId'>,
    signal: AbortSignal,
    report: McpProgress,
  ) => Promise<CanvasCommandResult>,
): McpTool {
  return {
    name: 'ui_infinite_canvas',
    title: '前台 · 操作画布',
    description: `${signatures}。? 为可选参数。每次先生成 operation_id；除 open_window 外须传活动 tab_id、expected_revision。close_window 将所有标签与草稿写入本机恢复记录后关闭画布。propose_edit 仅提议，apply_proposal 仅采纳；ask_ai 与 run_operation 单独授权并传 confirm:true。结果未知查询 get_operation。`,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties,
      required: ['action', 'operation_id'],
      additionalProperties: false,
    },
    run: async (args, signal, progress = () => {}) => {
      const action = actionFrom(args)
      return JSON.stringify(
        await run(
          {
            action,
            tabId: args.tab_id as string | undefined,
            expectedRevision: args.expected_revision as number | undefined,
            stepDelayMs: Number(args.step_delay_ms ?? 300),
          },
          signal,
          progress,
        ),
      )
    },
  }
}
