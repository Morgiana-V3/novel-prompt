import type {
  CanvasContextQuery,
  CanvasWindowContext,
} from '../../../../shared/contracts/canvas-context'
import {
  parsePromptVariant,
  promptVariantEdit,
  PROMPT_VARIANT_SCHEMA,
} from '../../../modules/prompts/canvas-prompt-variant'
import {
  MIN_CANVAS_ZOOM,
  MAX_CANVAS_ZOOM,
  type CanvasCamera,
  type CanvasStroke,
} from '../../../../shared/canvas-project'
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
    set_camera: ['camera'],
    select_node: ['node_id', 'output_id'],
    set_ai_drawer: ['open', 'message_id'],
  },
  素材与编辑: {
    arrange_cards: [],
    place_image: ['image_name'],
    extract_output: ['node_id', 'output_id'],
    add_mask_strokes: ['node_id', 'source_id', 'strokes'],
    nudge_node: ['node_id', 'direction', 'large'],
    undo: [],
    redo: [],
    add_ai_reference: ['node_id', 'output_id'],
    propose_edit: ['message', 'edit', 'references'],
    propose_prompt_variant: ['message', 'variant'],
    apply_proposal: ['proposal_id'],
  },
  授权执行: {
    compact_ai: ['thread_id', 'last_message_id', 'confirm'],
    ask_ai: ['message', 'mode', 'references', 'confirm'],
    run_operation: ['node_id', 'confirm'],
  },
}
type CommandKind = CanvasCommandAction['kind'] | 'propose_prompt_variant'
type ReadCanvas = (query: CanvasContextQuery, signal: AbortSignal) => Promise<CanvasWindowContext>

const fields: Record<CommandKind, string[]> = {
  ...actionDomains.窗口与视图,
  ...actionDomains.素材与编辑,
  ...actionDomains.授权执行,
}
const optional = new Set(['output_id', 'references', 'large', 'mode', 'message_id'])
const signatures = Object.entries(actionDomains)
  .map(([domain, actions]) => {
    const names = Object.entries(actions).map(([action, keys]) => {
      const parameters = keys.map((key: string) => (optional.has(key) ? key + '?' : key))
      return parameters.length ? `${action}(${parameters.join(',')})` : action
    })
    return domain + '：' + names.join('、')
  })
  .join('。')
async function actionFrom(
  args: Record<string, unknown>,
  read: ReadCanvas,
  signal: AbortSignal,
): Promise<CanvasCommandAction> {
  const kind = args.action as CommandKind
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
  if (kind === 'ask_ai' || kind === 'compact_ai' || kind === 'run_operation') {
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
    case 'arrange_cards':
    case 'close_window':
    case 'open_window':
      return { kind }
    case 'set_camera': {
      const { x, y, zoom } = args.camera as CanvasCamera
      return { kind, camera: { x, y, zoom } }
    }
    case 'compact_ai':
      return { kind, threadId: String(args.thread_id), lastMessageId: String(args.last_message_id) }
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
    case 'add_mask_strokes':
      return {
        kind,
        nodeId: Number(args.node_id),
        sourceId: Number(args.source_id),
        strokes: args.strokes as CanvasStroke[],
      }
    case 'nudge_node':
      return {
        kind,
        nodeId: Number(args.node_id),
        direction: args.direction as 'left' | 'right' | 'up' | 'down',
        large: args.large as boolean | undefined,
      }
    case 'set_ai_drawer':
      if (
        args.message_id !== undefined &&
        (args.open !== true || !String(args.message_id).trim())
      ) {
        throw new Error('定位消息需要 open:true 和有效的 message_id')
      }
      return { kind, open: args.open === true, messageId: args.message_id as string | undefined }
    case 'propose_prompt_variant': {
      const input = parsePromptVariant(args.variant)
      const context = await read({ nodeId: input.nodeId, offset: 0, limit: 1 }, signal)
      const node = context.document?.operations[0]
      if (
        !node ||
        context.activeTabId !== args.tab_id ||
        context.document?.revision !== args.expected_revision
      ) {
        throw new Error('源卡或画布已变化，请重新读取完整操作卡')
      }
      const { edit, label } = promptVariantEdit(node, input)
      return {
        kind: 'propose_edit',
        edit,
        message: label + '\n' + message,
        references: [{ id: node.id }],
      }
    }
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
  thread_id: id,
  last_message_id: id,
  message_id: {
    ...id,
    description: '指定当前会话要显示的消息，与 set_ai_drawer(open:true) 一起使用',
  },
  camera: {
    type: 'object',
    description:
      '使用 get_infinite_canvas_context 的 document.camera 恢复可见区域，只调整当前视角。',
    properties: {
      x: { type: 'number', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER },
      y: { type: 'number', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER },
      zoom: { type: 'number', minimum: MIN_CANVAS_ZOOM, maximum: MAX_CANVAS_ZOOM },
    },
    required: ['x', 'y', 'zoom'],
    additionalProperties: false,
  },
  image_name: { type: 'string', minLength: 1, maxLength: 255 },
  node_id: nodeId,
  source_id: { ...nodeId, description: '要绘制遮罩的局部重绘卡当前连接的底图节点编号' },
  strokes: {
    type: 'array',
    description:
      '追加到现有遮罩，可撤销。x/y 从底图左上角起按宽/高归一化，笔刷半径 radius 为短边比例。白色覆盖区参与重绘。',
    minItems: 1,
    maxItems: 64,
    items: {
      type: 'object',
      properties: {
        radius: { type: 'number', minimum: 0.0001, maximum: 0.5 },
        points: {
          type: 'array',
          minItems: 1,
          maxItems: 256,
          items: {
            type: 'object',
            properties: {
              x: { type: 'number', minimum: 0, maximum: 1 },
              y: { type: 'number', minimum: 0, maximum: 1 },
            },
            required: ['x', 'y'],
            additionalProperties: false,
          },
        },
      },
      required: ['radius', 'points'],
      additionalProperties: false,
    },
  },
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
  variant: PROMPT_VARIANT_SCHEMA,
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
  read: ReadCanvas,
): McpTool {
  return {
    name: 'ui_infinite_canvas',
    title: '前台 · 操作画布',
    description: `${signatures}。? 为可选参数。窗口收起时先用 open_window 并复查 visibility。每次先生成 operation_id；除 open_window 外须传活动 tab_id、expected_revision。close_window 将所有标签与草稿写入本机恢复记录后关闭画布。fit_all 只定位。arrange_cards 排列至少两张独立文生图卡，会移动卡片，可 undo；含素材或参考的画布不适用。add_mask_strokes 只追加笔画，执行前用 get_infinite_canvas_context(node_id, include_mask_preview:true) 核对黑白选区。propose_prompt_variant 用 variant 指定源卡和唯一原文片段，复制原卡全部其他提示词和参数。它与 propose_edit 仅提议，apply_proposal 仅采纳；compact_ai 传当前 chat.threadId 和 chat.message.id，仅在用户确需整理至少 6 条未压缩消息时使用。ask_ai、compact_ai 与 run_operation 各自授权并传 confirm:true。结果未知查询 get_operation。`,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: 'object',
      properties,
      required: ['action', 'operation_id'],
      additionalProperties: false,
    },
    run: async (args, signal, progress = () => {}) => {
      const action = await actionFrom(args, read, signal)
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
