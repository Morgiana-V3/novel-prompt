import { basename } from 'node:path'
import { modelAvailable } from '../../../modules/prompts/agent-model'
import { MAX_REFERENCES, REFERENCE_MODES } from '../../../../shared/generation/references'
import type {
  DesktopState,
  FrontendAction,
  FrontendRequest,
} from '../../../../shared/contracts/desktop'
import type { InpaintDraft } from '../../../../shared/prompts/types'
import {
  LOCK_FIELDS,
  MAX_FRAGMENT_LOCKS,
  requireFragments,
} from '../../../../shared/prompts/fragment-locks'
import { WORKSPACE_CONFIG_SCHEMA } from '../../../../shared/workspace/config'
import { imageInfo } from '../../../modules/images/library'
import { inspectReferenceType } from '../../../modules/images/import'
import { reviewCreationSource, reviewReverseDraft } from '../../../modules/prompts/prompt-integrity'
import { getSettings } from '../../../modules/settings/service'
import { requireAgent } from '../../../modules/workspace/agent-sessions'
import { readPage } from '../../../modules/workspace/repository'
import { checkDraft } from '../../../modules/workspace/validation'
import type { DesktopBridge } from '../../desktop/bridge'
import { runFrontend } from '../../desktop/frontend-operations'
import { EXTERNAL_RESPONSE_SCHEMA } from './external-workspace'
import type { McpTool } from '../types'
import { CHARACTERS_SCHEMA } from '../tool-input'
import { readImageFile } from '../file-access'

const ID = { type: 'string', description: '当前已打开工作台的 id；先用 ui_open_workspace 打开' }
const TOKEN = {
  type: 'string',
  description: '最新 get_app_state.desktop.token，界面变化时拒绝覆盖',
}
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
const REGION_FIELDS = {
  instruction: { type: 'string', minLength: 1, maxLength: 6000 },
  target: { type: ['integer', 'null'], minimum: 0 },
  rectangles: {
    type: 'array',
    minItems: 1,
    maxItems: 32,
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        x: { type: 'integer', minimum: 0 },
        y: { type: 'integer', minimum: 0 },
        width: { type: 'integer', minimum: 1 },
        height: { type: 'integer', minimum: 1 },
      },
      required: ['x', 'y', 'width', 'height'],
    },
  },
}
const nonempty = (value: unknown, label: string) => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`缺少${label}`)
  }
  return value
}
function generationGate() {
  const settings = getSettings()
  if (!settings.mcpAllowGenerate) {
    return '请先开启允许 Agent 生图'
  }
  if (!settings.naiToken) {
    return '请先配置 NovelAI Token'
  }
  return null
}
export function frontendTools(desktop: DesktopBridge): McpTool[] {
  function tool(
    name: string,
    label: string,
    action: FrontendAction,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    validate: (argumentsRecord: Record<string, unknown>) => void = () => {},
    gate?: () => string | null,
  ): McpTool {
    const guarded = !['open', 'create'].includes(action)
    const creation =
      action.startsWith('creation-') || action.startsWith('reverse-') || action === 'skill-compare'
    return {
      name,
      title: `前台 · ${label}`,
      description: `【前台可视化】${description} 操作会在应用窗口中执行并等待界面反馈；可穿插后台读取，不要混用后台写入。首次操作先读 agent_guide(topic=workflows)。`,
      inputSchema: {
        type: 'object',
        properties: {
          ...(guarded ? { ...(creation ? {} : { id: ID }), expected_token: TOKEN } : {}),
          step_delay_ms: {
            type: 'integer',
            minimum: 0,
            maximum: 5000,
            description: '每个可见步骤的停留时间，默认 300 毫秒；演示可设为 2000',
          },
          ...properties,
        },
        required: [
          ...(guarded ? [...(creation ? [] : ['id']), 'expected_token'] : []),
          ...required,
        ],
      },
      annotations: {
        ...WRITE,
        destructiveHint: ['delete-image', 'delete-project', 'region-delete'].includes(action),
        openWorldHint: !!gate,
      },
      gate,
      run: async (argumentsRecord, signal, report = () => {}) => {
        if (guarded) {
          if (!creation) {
            nonempty(argumentsRecord.id, '会话 id')
          }
          nonempty(argumentsRecord.expected_token, '界面 token')
        }
        if (
          argumentsRecord.step_delay_ms !== undefined &&
          (!Number.isInteger(argumentsRecord.step_delay_ms) ||
            Number(argumentsRecord.step_delay_ms) < 0 ||
            Number(argumentsRecord.step_delay_ms) > 5000)
        ) {
          throw new Error('步骤停留时间须为 0～5000 毫秒的整数')
        }
        validate(argumentsRecord)
        if (
          [
            'rename',
            'delete-image',
            'delete-project',
            'region',
            'region-update',
            'region-delete',
          ].includes(action)
        ) {
          const workspace = readPage(String(argumentsRecord.id))
          if (
            workspace.agentMode === 'external' &&
            workspace.externalAgent?.sessionId !== requireAgent().sessionId
          ) {
            throw new Error('当前 Agent 未接管此会话')
          }
        }
        if (action === 'send' && readPage(String(argumentsRecord.id)).agentMode !== 'external') {
          if (!getSettings().mcpAllowAi || !modelAvailable(!!getSettings().apiKey)) {
            throw new Error('请开启允许 Agent 调用 AI 并配置 AI 服务')
          }
        }
        if (action === 'agent' || action === 'reply' || action === 'external-cancel') {
          requireAgent()
        }
        const { path: localPath, ...frontendArgs } = argumentsRecord
        const request = { ...frontendArgs, action, label } as unknown as FrontendRequest
        delete request.localReference
        request.agent_session = requireAgent().sessionId
        if (action === 'reverse-propose' && request.reverse_proposal) {
          request.protectedArtists = reviewReverseDraft(request.reverse_proposal.draft)
        }
        if (action === 'creation-ai-propose' && request.creation_proposal) {
          const snapshot = (await desktop.request('snapshot')) as DesktopState
          if (snapshot.token !== request.expected_token) {
            throw new Error('创作稿已变化，请读取最新界面后再提交建议')
          }
          const { base, negative, characters } = snapshot.draft
          const locks = snapshot.creationAi?.fragmentLocks ?? []
          requireFragments(locks, snapshot.draft)
          requireFragments(locks, request.creation_proposal.draft, snapshot.draft)
          const empty =
            !base.trim() &&
            !negative.trim() &&
            !characters.some((character) => character.prompt.trim() || character.negative?.trim())
          const source = reviewCreationSource(
            snapshot.draft,
            empty ? snapshot.creationAi?.instruction : undefined,
          )
          const unlocked =
            (empty && !source.names.length) || argumentsRecord.allow_artist_changes === true
          const issues = source.compare(request.creation_proposal.draft, unlocked)
          if (issues.length) {
            throw new Error(
              '未接收建议，请按原稿核对。' +
                issues.map((entry) => entry.label + '：' + entry.reason).join('；'),
            )
          }
          request.protectedArtists = unlocked ? [] : source.names
        }
        if (action === 'reverse-load' && typeof localPath === 'string') {
          const bytes = readImageFile(localPath, 'any')
          const type = await inspectReferenceType(bytes)
          signal?.throwIfAborted()
          request.localReference = { name: basename(localPath), bytes, type }
        } else if (
          (action === 'create' &&
            argumentsRecord.source === 'image' &&
            request.form_action !== 'cancel') ||
          action === 'reverse-load' ||
          action === 'creation-inpaint' ||
          (action === 'creation-config' &&
            (request.creation_config_action === 'set_img2img' ||
              request.creation_config_action === 'preview'))
        ) {
          request.image = imageInfo(String(argumentsRecord.image_name)) ?? undefined
          if (!request.image) {
            throw new Error('图库图片不存在')
          }
        }
        let target = typeof argumentsRecord.id === 'string' ? argumentsRecord.id : undefined
        if (
          action.startsWith('reverse-') ||
          action === 'creation-inpaint' ||
          action === 'creation-ai-run'
        ) {
          target = ''
        }
        return runFrontend(action, target, label, signal, report, async (actionId, abort) => {
          const cancel = () => desktop.cancelVisibleAction(actionId)
          abort.addEventListener('abort', cancel, { once: true })
          try {
            report(`前台：${label}`)
            return JSON.stringify(
              await desktop.request('frontend', { ...request, actionId }, true, abort),
            )
          } finally {
            abort.removeEventListener('abort', cancel)
          }
        })
      },
    }
  }
  return [
    tool(
      'ui_inpaint_creation_image',
      '创作页局部重绘',
      'creation-inpaint',
      '在生图创作的局部重绘编辑器打开图库图片，显示矩形选区并执行。先用 read_image 查看原图并核对尺寸。坐标使用原图像素，原点在左上角。可用 prompt 修改本次主提示词，角色和负面提示词沿用编辑器。费用按现有 Agent 授权规则处理。返回实际图片、独立费用观测和停止原因，可用 get_operation 复查。',
      {
        image_name: { type: 'string', minLength: 1, description: 'list_images 返回的图库文件名' },
        rectangles: REGION_FIELDS.rectangles,
        prompt: {
          type: 'string',
          maxLength: 30000,
          description:
            '本次局部重绘的主提示词。显式传空会清空主提示词，角色和负面提示词沿用编辑器。',
        },
        confirm: { type: 'boolean' },
      },
      ['image_name', 'rectangles', 'confirm'],
      (input) => {
        nonempty(input.image_name, '图库图片名')
        if (input.confirm !== true) {
          throw new Error('必须获得用户生成授权并传 confirm:true')
        }
      },
      generationGate,
    ),
    tool(
      'ui_creation_config',
      '预览图片或管理创作配置',
      'creation-config',
      'preview 仅在当前创作标签预览图库 image_name，保留提示词、参数和底图。set_img2img 用图库内的 image_name 设底图，必须同时提供 strength 和 noise。先用 apply_app_prompt(target:fresh_tab) 可以在新标签编辑。save 收藏当前配置。load 需要 favorite_id，按载入规则保留用户现有标签，可传 keep_seed。底图与参数在 desktop.creationConfig 中，收藏详情用 get_favorite 读取。',
      {
        creation_config_action: {
          type: 'string',
          enum: ['set_img2img', 'save', 'load', 'preview'],
        },
        image_name: { type: 'string', description: 'list_images 返回的图库文件名' },
        strength: { type: 'number', minimum: 0.01, maximum: 0.99 },
        noise: { type: 'number', minimum: 0, maximum: 0.99 },
        favorite_id: { type: 'string', description: 'list_favorites 返回的收藏 id' },
        keep_seed: { type: 'boolean' },
      },
      ['creation_config_action'],
      (input) => {
        const action = input.creation_config_action
        if (action === 'preview') {
          nonempty(input.image_name, '图库图片名')
          const incompatible = ['strength', 'noise', 'favorite_id', 'keep_seed']
          if (incompatible.some((key) => input[key] !== undefined)) {
            throw new Error('预览只接收图库图片名，请移除底图参数和收藏选项')
          }
        } else if (action === 'set_img2img') {
          nonempty(input.image_name, '图库图片名')
          if (
            typeof input.strength !== 'number' ||
            !Number.isFinite(input.strength) ||
            input.strength < 0.01 ||
            input.strength > 0.99 ||
            typeof input.noise !== 'number' ||
            !Number.isFinite(input.noise) ||
            input.noise < 0 ||
            input.noise > 0.99
          ) {
            throw new Error('重绘强度须为 0.01～0.99，额外噪声须为 0～0.99')
          }
        } else if (action === 'load') {
          nonempty(input.favorite_id, '收藏 id')
          if (input.keep_seed !== undefined && typeof input.keep_seed !== 'boolean') {
            throw new Error('keep_seed 须为布尔值')
          }
        } else if (action !== 'save') {
          throw new Error('未知创作配置操作')
        }
      },
    ),
    tool(
      'ui_load_reverse_image',
      '载入反推参考图',
      'reverse-load',
      '将图库图片或本机 PNG、JPEG、WebP 文件载入空反推页。image_name 与 path 二选一。已有参考图或草稿时拒绝覆盖。仅载入，不入库、不调用 AI。',
      {
        image_name: { type: 'string', minLength: 1, description: '图库图片名' },
        path: {
          type: 'string',
          minLength: 1,
          description: '本机静态图片的绝对路径，最多 40 MB、2400 万像素',
        },
      },
      [],
      (input) => {
        if ((input.image_name === undefined) === (input.path === undefined)) {
          throw new Error('请在 image_name 和 path 中选择一个图片来源')
        }
        if (input.path !== undefined) {
          nonempty(input.path, '本机图片路径')
        } else {
          nonempty(input.image_name, '图库图片名')
        }
      },
    ),
    tool(
      'ui_compose_reverse_prompt',
      '反推画师与完整提示词',
      'reverse-compose',
      '先取得所选本地模型的标签和身份候选，再调用当前接管会话或用户配置的识图模型，展示画师候选、分类标签和只读的完整提示词。本地模型未就绪或识别失败时仍可继续完整反推。跟随全局目标模型，不读取内置或用户创作 Skill。图片会交给当前模型，未接管时消耗配置接口额度，不生图。',
      {},
      [],
      () => {},
      () => (getSettings().mcpAllowAi ? null : '请先开启允许 Agent 调用 AI'),
    ),
    tool(
      'ui_adopt_reverse_prompt',
      '采纳完整反推草稿',
      'reverse-adopt',
      '采纳当前已展示的反推方案，作为带入生图的结果。先检查 desktop.reverse.proposal。不会生图。',
      {},
      [],
    ),
    tool(
      'ui_propose_reverse_prompt',
      '展示外部 Agent 反推草稿',
      'reverse-propose',
      '外部 Agent 看过参考图后提交完整生图草稿供审阅，不调用内置 AI、不自动采纳。先读取图片并自行校验标签，依据画面填写全局、负面建议和带位置的角色提示词；反推不依赖 prompt_guide 或创作 Skill。summary 说明画面依据和不确定性，不声称恢复原始生成参数。',
      {
        reverse_proposal: {
          type: 'object',
          required: ['draft', 'summary'],
          properties: {
            draft: {
              type: 'object',
              required: ['base', 'negative', 'characters'],
              properties: {
                base: { type: 'string' },
                negative: { type: 'string' },
                characters: CHARACTERS_SCHEMA,
              },
            },
            summary: { type: 'string', minLength: 1, maxLength: 6000 },
          },
        },
      },
      ['reverse_proposal'],
      (input) => {
        const proposal = input.reverse_proposal as FrontendRequest['reverse_proposal']
        if (!proposal) {
          throw new Error('缺少完整反推草稿')
        }
        checkDraft(proposal.draft)
        nonempty(proposal.summary, '反推依据与不确定性说明')
      },
    ),
    tool(
      'ui_transfer_reverse_prompt',
      '将反推提示词带入生图',
      'reverse-transfer',
      '将完整反推稿带入生图页，保留已有创作，不生成图片。省略 artist_source 跟随页面当前选择。recorded 使用原图中可核实的主词画师串，recommended 添加本地推测的画风组合，none 不附加。先读 desktop.reverse 核对实际原文、候选与风险。',
      {
        artist_source: { type: 'string', enum: ['none', 'recorded', 'recommended'] },
        title: { type: 'string', minLength: 1, maxLength: 40 },
      },
      [],
    ),
    tool(
      'ui_propose_creation_edit',
      '展示外部 Agent 创作建议',
      'creation-ai-propose',
      '将外部 Agent 的完整建议稿放入当前生图创作标签的差异审阅界面，不自动采纳、不调用内置 AI、不生图。先读取当前稿、适用 Skill 与检查结果；summary 说明目标、依据和未验证之处，changes 按具体改动列明依据。无必要修改时提交原稿并解释停止理由。之后使用 ui_review_creation_ai 逐项采纳或撤销。',
      {
        allow_artist_changes: {
          type: 'boolean',
          description:
            '默认拒绝修改原画师串，仅用户明确要求调整画师时传 true。新引入的权重风险仍会被拒绝。',
        },
        creation_proposal: {
          type: 'object',
          additionalProperties: false,
          properties: {
            draft: {
              type: 'object',
              additionalProperties: false,
              properties: {
                base: { type: 'string', maxLength: 30000 },
                negative: { type: 'string', maxLength: 30000 },
                characters: { ...CHARACTERS_SCHEMA, maxItems: 22 },
              },
              required: ['base', 'negative', 'characters'],
            },
            summary: { type: 'string', minLength: 1, maxLength: 16000 },
            changes: {
              type: 'array',
              maxItems: 100,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  scope: {
                    type: 'string',
                    enum: ['positive', 'character', 'negative', 'optional'],
                  },
                  basis: { type: 'string', enum: ['rule', 'data', 'doc', 'taste'] },
                  text: { type: 'string', minLength: 1, maxLength: 6000 },
                  evidence: { type: 'string', minLength: 1, maxLength: 6000 },
                  characterIndex: { type: 'integer', minimum: 0, maximum: 21 },
                  characterSide: { type: 'string', enum: ['before', 'after'] },
                  characterField: { type: 'string', enum: ['prompt', 'negative', 'position'] },
                },
                required: ['scope', 'basis', 'text', 'evidence'],
              },
            },
          },
          required: ['draft', 'summary', 'changes'],
        },
      },
      ['creation_proposal'],
      (args) => {
        const proposal = args.creation_proposal as NonNullable<FrontendRequest['creation_proposal']>
        nonempty(proposal?.summary, '建议说明')
        checkDraft(proposal?.draft as InpaintDraft, getSettings().naiVersion)
        if (!Array.isArray(proposal.changes)) {
          throw new Error('建议须包含修改依据列表')
        }
      },
    ),
    tool(
      'ui_compare_skill',
      '对照与合并 Skill',
      'skill-compare',
      '在设置里对照个人 Skill 与内置版或随包模板。每步都传相同的 skill_id 和最新 expected_token，除 open 外还要传当前 compare_revision。open 后读 desktop.skillComparison 和 get_skill 核对原文。select 用 hunk_ids 指定全部勾选项。preview 预览合并全文。仅在用户授权后用同一连接和相同的 hunk_ids 执行 save。cancel 放弃选择。启用状态和优先级不变。',
      {
        compare_action: { type: 'string', enum: ['open', 'select', 'preview', 'save', 'cancel'] },
        skill_id: {
          type: 'string',
          description: '每步必填，使用 list_skills 中同一份个人 Skill 的 id',
        },
        builtin_id: {
          type: 'string',
          description:
            'open 可指定 builtin:prompt、builtin:inpaint、builtin:preview 或 template:nai-manga-prompt-design',
        },
        compare_revision: {
          type: 'string',
          description: '除 open 外必填，取自当前 desktop.skillComparison.revision',
        },
        preview_hunk_id: {
          type: 'string',
          description: 'preview 可指定一处已勾选的差异，跳转到对应文件和段落，不更改选择。',
        },
        hunk_ids: { type: 'array', uniqueItems: true, items: { type: 'string' } },
      },
      ['compare_action', 'skill_id'],
      (args) => {
        nonempty(args.skill_id, '个人 Skill id')
        if (args.compare_action !== 'open') {
          nonempty(args.compare_revision, '最新对照版本')
        }
        if (args.preview_hunk_id !== undefined) {
          if (args.compare_action !== 'preview') {
            throw new Error('仅 preview 可指定要定位的差异')
          }
          nonempty(args.preview_hunk_id, '已选差异编号')
        }
        if (args.compare_action === 'select' || args.compare_action === 'save') {
          if (
            !Array.isArray(args.hunk_ids) ||
            (args.compare_action === 'save' && !args.hunk_ids.length)
          ) {
            throw new Error('请明确提供要采用的差异编号')
          }
        } else if (args.hunk_ids !== undefined) {
          throw new Error('仅 select 和 save 接受差异编号')
        }
        if (args.compare_action !== 'open' && args.builtin_id !== undefined) {
          throw new Error('仅 open 可指定对照来源')
        }
      },
    ),
    tool(
      'ui_configure_creation_ai',
      '填写智能优化要求',
      'creation-ai-config',
      '设置当前标签的智能优化要求或手动片段锁，不调用 AI。lock_fragments 追加当前稿原文，角色编号从 1 开始，重复时用 start 指定 UTF-16 起点。仅用户明确要求时用 unlock_fragments 指定最新 desktop.creationAi.fragmentLocks 的零基下标解锁。fresh=true 需先解锁。画师授权与片段锁互相独立。',
      {
        instruction: { type: 'string', maxLength: 6000 },
        fresh: { type: 'boolean' },
        lock_fragments: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_FRAGMENT_LOCKS,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['field', 'text'],
            properties: {
              field: { type: 'string', enum: LOCK_FIELDS },
              character: { type: 'integer', minimum: 1 },
              text: { type: 'string', minLength: 1 },
              start: { type: 'integer', minimum: 0 },
            },
          },
        },
        unlock_fragments: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_FRAGMENT_LOCKS,
          uniqueItems: true,
          items: { type: 'integer', minimum: 0 },
        },
      },
      [],
      (args) => {
        if (
          args.instruction === undefined &&
          args.fresh === undefined &&
          !args.lock_fragments &&
          !args.unlock_fragments
        ) {
          throw new Error('请填写修改要求或指定要调整的片段')
        }
        for (const values of [args.lock_fragments, args.unlock_fragments]) {
          if (
            values !== undefined &&
            (!Array.isArray(values) || !values.length || values.length > MAX_FRAGMENT_LOCKS)
          ) {
            throw new Error('片段列表无效')
          }
        }
        if (args.fresh && (args.lock_fragments || args.unlock_fragments)) {
          throw new Error('按描述重新生成前，请单独核对并解锁片段')
        }
      },
    ),
    tool(
      'ui_run_creation_ai',
      '运行智能优化',
      'creation-ai-run',
      '在当前创作标签用界面相同的要求、预设与模型运行智能优化或按描述生成。先 ui_configure_creation_ai，再取最新 expected_token。已有稿和描述中指定的画师串默认保护。只显示差异，不自动采纳，不生图。未接管时会消耗配置接口额度。接管时须用同一连接并发读取并回答请求。',
      {
        allow_artist_changes: {
          type: 'boolean',
          description: '仅用户明确允许本轮改动已有稿的画师时传 true。',
        },
      },
      [],
      () => {},
      () =>
        getSettings().mcpAllowAi && modelAvailable(!!getSettings().apiKey)
          ? null
          : '请开启允许 Agent 调用 AI 并接入可用模型',
    ),
    tool(
      'ui_review_creation_ai',
      '采用智能优化建议',
      'creation-ai-review',
      '展示并采用或撤销当前标签的智能优化建议。decision=accept|undo。省略 change_ids 处理全部修改。请按 get_app_state.desktop.creationAi.changes 的 bucket、group、label、beforePreview、afterPreview 核对并选择当前 id。部分采纳后检查 partialWarnings 和 protectedArtistGroups。保留冲突的手动编辑，不调用 AI、不生图。',
      {
        decision: { type: 'string', enum: ['accept', 'undo'] },
        change_ids: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string' } },
      },
      ['decision'],
    ),
    tool(
      'ui_update_workspace_region',
      '修改已有区域',
      'region-update',
      '在选区编辑器中定位已采用候选的指定区域，修改批注、目标角色或替换遮罩并保存。保留区域 id 与其他区域；省略字段保持原值。取消保存前的步骤不写入。不会生成图片。version_id 必须是已采用候选。',
      { version_id: { type: 'string' }, region_id: { type: 'string' }, ...REGION_FIELDS },
      ['version_id', 'region_id'],
      (argumentsRecord) => {
        nonempty(argumentsRecord.version_id, '候选 id')
        nonempty(argumentsRecord.region_id, '区域 id')
        if (
          ![argumentsRecord.instruction, argumentsRecord.target, argumentsRecord.rectangles].some(
            (value) => value !== undefined,
          )
        ) {
          throw new Error('请提供要修改的区域字段')
        }
        if (argumentsRecord.instruction !== undefined) {
          nonempty(argumentsRecord.instruction, '区域批注')
        }
      },
    ),
    tool(
      'ui_delete_workspace_region',
      '删除已有区域',
      'region-delete',
      '在选区编辑器中定位指定区域并展示删除步骤，然后删除该区域的遮罩与批注。保留其他区域、图片和历史；不生成。须已获用户授权且 confirm:true，version_id 必须是已采用候选。',
      {
        version_id: { type: 'string' },
        region_id: { type: 'string' },
        confirm: { type: 'boolean' },
      },
      ['version_id', 'region_id', 'confirm'],
      (argumentsRecord) => {
        nonempty(argumentsRecord.version_id, '候选 id')
        nonempty(argumentsRecord.region_id, '区域 id')
        if (argumentsRecord.confirm !== true) {
          throw new Error('删除区域须有用户授权并传 confirm:true')
        }
      },
    ),
    tool(
      'ui_rename_workspace',
      '重命名项目',
      'rename',
      '在项目标题处展示并保存新名称，不改变提示词。',
      { title: { type: 'string', minLength: 1, maxLength: 100 } },
      ['title'],
      (argumentsRecord) => {
        if (
          typeof argumentsRecord.title !== 'string' ||
          !argumentsRecord.title.trim() ||
          argumentsRecord.title.length > 100
        ) {
          throw new Error('项目名称须为 1～100 字符')
        }
      },
    ),
    tool(
      'ui_delete_workspace_image',
      '删除指定候选图片',
      'delete-image',
      '在工作台图库定位指定候选，展示删除提示后清理图片。保留提示词和历史，其他项目引用的文件保留。须先获用户删除授权。',
      { version_id: { type: 'string' }, confirm: { type: 'boolean' } },
      ['version_id', 'confirm'],
      (argumentsRecord) => {
        nonempty(argumentsRecord.version_id, '候选 id')
        if (argumentsRecord.confirm !== true) {
          throw new Error('删除须有用户授权并传 confirm:true')
        }
      },
    ),
    tool(
      'ui_delete_workspace',
      '删除项目',
      'delete-project',
      '在项目列表展示目标及删除提示，然后归档记录、清理所属图片。共享文件保留。须先获用户删除授权。',
      { confirm: { type: 'boolean' } },
      ['confirm'],
      (argumentsRecord) => {
        if (argumentsRecord.confirm !== true) {
          throw new Error('删除须有用户授权并传 confirm:true')
        }
      },
    ),
    tool(
      'ui_edit_workspace_config',
      '编辑下一版生图配置',
      'config',
      '从底部入口打开独立的下一版配置。config_action=begin 开始；resume 显式接续已断线 Agent 的草稿（不保存）；update 修改同一表单的提示词或参数；save 保存并返回原查看面板；cancel 放弃未保存修改。无需 AI 建议，不生成图片，也不改变查看、采用版本或图片快照。先读取最新 token；用户手动操作后拒绝覆盖，也不能接续其他在线 Agent 的编辑。get_app_state.desktop.workspace.config 返回当前表单，connection.workspace.editor.canResume 标记可否接续。',
      {
        config_action: { type: 'string', enum: ['begin', 'resume', 'update', 'save', 'cancel'] },
        patch: WORKSPACE_CONFIG_SCHEMA,
      },
      ['config_action'],
      (argumentsRecord) => {
        if (
          !['begin', 'resume', 'update', 'save', 'cancel'].includes(
            String(argumentsRecord.config_action),
          )
        ) {
          throw new Error('未知配置操作')
        }
        if (
          argumentsRecord.config_action === 'update' &&
          (!argumentsRecord.patch ||
            typeof argumentsRecord.patch !== 'object' ||
            Array.isArray(argumentsRecord.patch))
        ) {
          throw new Error('修改配置需要 patch')
        }
        if (argumentsRecord.config_action !== 'update' && argumentsRecord.patch !== undefined) {
          throw new Error('仅 update 可传 patch')
        }
      },
    ),
    tool(
      'ui_cancel_workspace_request',
      '取消外部需求',
      'external-cancel',
      '取消当前待处理的外部需求并显示结果；保留原始消息和修改记录。',
      {},
      [],
    ),
    tool(
      'ui_set_workspace_agent',
      '设置会话处理方式',
      'agent',
      '显示并切换内置 AI / 外部 Agent。external 绑定当前 MCP 连接，断开后等待连接，不回退内置 AI。',
      { mode: { type: 'string', enum: ['internal', 'external'] } },
      ['mode'],
      (argumentsRecord) => {
        if (!['internal', 'external'].includes(String(argumentsRecord.mode))) {
          throw new Error('未知的处理方式')
        }
      },
    ),
    tool(
      'ui_reply_workspace_request',
      '展示外部 Agent 回复',
      'reply',
      '把当前 Agent 自己的回复和可选方案写入右侧对话，并展示完整修改对比。使用 get_workspace_context 的 request.id；无需配置内置 AI，不自动采纳或生成。',
      { response: EXTERNAL_RESPONSE_SCHEMA },
      ['response'],
    ),
    tool(
      'ui_open_workspace',
      '打开工作台',
      'open',
      '显示应用并打开指定会话。保留未发送输入，正在编辑时拒绝离开。',
      { id: ID },
      ['id'],
      (argumentsRecord) => {
        nonempty(argumentsRecord.id, '会话 id')
      },
    ),
    tool(
      'ui_create_workspace',
      '新建会话',
      'create',
      '默认填写并创建会话。form_action=prepare 仅打开表单。中断后先查 get_operation 和 get_app_state 的 desktop.workspaceCreation，只有未提交且未手动改动的 Agent 表单可 resume，cancel 仅关闭 Agent 表单。恢复或关闭需最新 expected_token、相同 title、source 与 image_name。',
      {
        title: { type: 'string' },
        expected_token: TOKEN,
        form_action: { type: 'string', enum: ['prepare', 'resume', 'cancel'] },
        source: { type: 'string', enum: ['blank', 'current', 'image'] },
        image_name: { type: 'string' },
      },
      ['title', 'source'],
      (argumentsRecord) => {
        if (argumentsRecord.form_action === 'resume' || argumentsRecord.form_action === 'cancel') {
          nonempty(argumentsRecord.expected_token, '新建表单的最新界面 token')
        }
        if (argumentsRecord.source === 'image') {
          nonempty(argumentsRecord.image_name, '图库图片名')
        }
        if (
          typeof argumentsRecord.title !== 'string' ||
          argumentsRecord.title.length > 100 ||
          !['blank', 'current', 'image'].includes(String(argumentsRecord.source))
        ) {
          throw new Error('会话名称或来源无效')
        }
      },
    ),
    tool(
      'ui_view_workspace',
      '查看项目内容',
      'view',
      '工作台在界面称为精修项目；pane=prompt 为完整生图配置（提示词与参数），changes 仅展示变化项，images 展示当前版本组的候选缩略图；选择查看不会采用，suggestions 是兼容入口：展开对话中对应方案，保持当前面板，focusedProposalId 返回定位的方案。所有面板跟随同一个查看版本。version_id 是候选 id，省略保留当前查看对象；只查看，不采用。changes 面板可传 compare_version_id 指定另一个候选作为参照，空字符串恢复生成来源；不改变查看或采用对象。',
      {
        pane: {
          type: 'string',
          enum: ['canvas', 'prompt', 'changes', 'images', 'suggestions', 'history'],
        },
        version_id: { type: 'string' },
        compare_version_id: { type: 'string' },
      },
      ['pane'],
      (argumentsRecord) => {
        if (
          !['canvas', 'prompt', 'changes', 'images', 'suggestions', 'history'].includes(
            String(argumentsRecord.pane),
          )
        ) {
          throw new Error('未知工作台页面')
        }
        if (
          argumentsRecord.compare_version_id !== undefined &&
          (typeof argumentsRecord.compare_version_id !== 'string' ||
            argumentsRecord.pane !== 'changes')
        ) {
          throw new Error('对比对象仅用于修改对比面板')
        }
      },
    ),
    tool(
      'ui_set_workspace_input',
      '填写讨论内容',
      'compose',
      '在可见的工作台输入框填写需求，选择区域和参考版本。只填入，不发送、不调用 AI；随后使用 ui_send_workspace_message。',
      {
        text: { type: 'string' },
        region_id: { type: ['string', 'null'] },
        region_ids: { type: 'array', items: { type: 'string' }, maxItems: 16, uniqueItems: true },
        attachments: {
          type: 'array',
          maxItems: MAX_REFERENCES,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['imageName', 'label', 'purpose'],
            properties: {
              imageName: { type: 'string', description: '本机图库或参考素材文件名' },
              label: { type: 'string', minLength: 1, maxLength: 120 },
              purpose: {
                type: 'string',
                enum: ['discussion', ...REFERENCE_MODES],
              },
            },
          },
        },
        reference_ids: { type: 'array', items: { type: 'string' }, maxItems: 2 },
      },
      ['text'],
      (argumentsRecord) => {
        if (typeof argumentsRecord.text !== 'string' || argumentsRecord.text.length > 6000) {
          throw new Error('讨论内容须为不超过 6000 字的文本')
        }
        if (
          argumentsRecord.reference_ids !== undefined &&
          (!Array.isArray(argumentsRecord.reference_ids) ||
            argumentsRecord.reference_ids.length > 2 ||
            argumentsRecord.reference_ids.some((storedValue) => typeof storedValue !== 'string'))
        ) {
          throw new Error('最多引用两个版本')
        }
      },
    ),
    tool(
      'ui_send_workspace_message',
      '提交讨论',
      'send',
      '提交当前输入。内置模式调用配置的 AI；外部接管模式只保存待处理需求，不调用内置 AI，不自动唤醒外部 Agent。随后读取 get_workspace_context 并写回回复。不会自动采纳或生图。',
      {},
      [],
      undefined,
      () => null,
    ),
    tool(
      'ui_add_workspace_region',
      '绘制区域批注',
      'region',
      '打开前台选区编辑器，用原图像素矩形绘制一个新区域，显示批注后保存回工作台。保留已有区域；不调用 AI 或生成。返回状态包含新区域 id。',
      {
        rectangles: {
          type: 'array',
          minItems: 1,
          maxItems: 32,
          items: {
            type: 'object',
            properties: {
              x: { type: 'integer' },
              y: { type: 'integer' },
              width: { type: 'integer' },
              height: { type: 'integer' },
            },
            required: ['x', 'y', 'width', 'height'],
          },
        },
        instruction: { type: 'string' },
        target: { type: ['integer', 'null'] },
      },
      ['rectangles', 'instruction'],
      (argumentsRecord) => {
        if (
          typeof argumentsRecord.instruction !== 'string' ||
          !argumentsRecord.instruction.trim() ||
          argumentsRecord.instruction.length > 6000
        ) {
          throw new Error('请填写有效区域批注')
        }
        if (
          !Array.isArray(argumentsRecord.rectangles) ||
          !argumentsRecord.rectangles.length ||
          argumentsRecord.rectangles.length > 32 ||
          argumentsRecord.rectangles.some(
            (record) =>
              !record ||
              !['x', 'y', 'width', 'height'].every((text) => Number.isInteger(record[text])) ||
              record.x < 0 ||
              record.y < 0 ||
              record.width <= 0 ||
              record.height <= 0,
          )
        ) {
          throw new Error('选区矩形无效')
        }
        if (
          argumentsRecord.target != null &&
          (!Number.isInteger(argumentsRecord.target) || Number(argumentsRecord.target) < 0)
        ) {
          throw new Error('角色索引无效')
        }
      },
    ),
    tool(
      'ui_review_workspace',
      '处理建议或版本',
      'review',
      '先显示对应建议及修改对比，再采纳、拒绝或撤销。decision=switch 显示历史并从指定版本继续；不生图。',
      {
        decision: { type: 'string', enum: ['accept', 'reject', 'undo', 'switch'] },
        message_id: { type: 'string' },
        version_id: { type: 'string' },
      },
      ['decision'],
      (argumentsRecord) => {
        if (!['accept', 'reject', 'undo', 'switch'].includes(String(argumentsRecord.decision))) {
          throw new Error('未知审核操作')
        }
        nonempty(
          argumentsRecord.decision === 'switch'
            ? argumentsRecord.version_id
            : argumentsRecord.message_id,
          '目标 id',
        )
      },
    ),
    tool(
      'ui_generate_workspace',
      '执行生成或重绘',
      'generate',
      '从已采纳稿执行按提示词生图、整图图生图或局部重绘。img2img 使用当前底图；可沿用已采纳方案的强度和噪声，或同时传 strength、noise。局部重绘须明示区域。执行前保存打开的下一版配置，结果进入工作台历史，费用按现有授权规则处理。',
      {
        kind: { type: 'string', enum: ['generate', 'img2img', 'inpaint'] },
        strength: { type: 'number', minimum: 0.01, maximum: 0.99 },
        noise: { type: 'number', minimum: 0, maximum: 0.99 },
        region_id: { type: 'string' },
        region_ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 16,
          uniqueItems: true,
        },
        confirm: { type: 'boolean' },
      },
      ['kind', 'confirm'],
      (argumentsRecord) => {
        if (argumentsRecord.confirm !== true) {
          throw new Error('必须获得用户生成授权并传 confirm:true')
        }
        if (!['generate', 'img2img', 'inpaint'].includes(String(argumentsRecord.kind))) {
          throw new Error('未知生成方式')
        }
        if (argumentsRecord.kind === 'inpaint' && argumentsRecord.region_ids === undefined) {
          nonempty(argumentsRecord.region_id, '重绘区域 id')
        }
        if (argumentsRecord.kind === 'img2img') {
          if (argumentsRecord.region_id !== undefined || argumentsRecord.region_ids !== undefined) {
            throw new Error('整图图生图不使用局部重绘区域')
          }
          const { strength, noise } = argumentsRecord
          if (
            (strength !== undefined || noise !== undefined) &&
            (typeof strength !== 'number' ||
              !Number.isFinite(strength) ||
              strength < 0.01 ||
              strength > 0.99 ||
              typeof noise !== 'number' ||
              !Number.isFinite(noise) ||
              noise < 0 ||
              noise > 0.99)
          ) {
            throw new Error('请同时提供重绘强度（0.01～0.99）与额外噪声（0～0.99）')
          }
        }
      },
      generationGate,
    ),
  ]
}
