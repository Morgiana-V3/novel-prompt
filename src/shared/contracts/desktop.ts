import type { ChatAttachment } from '../workspace/attachments'
import type { Img2ImgBase, NaiGenParams, NaiVersion } from '../generation/types'
import type { ReverseResult } from '../reverse/types'
import type { NaiImage } from '../images/types'
import type { AiChange, AiOptimizeResult, InpaintDraft } from '../prompts/types'
import type { FragmentLock, FragmentSelection } from '../prompts/fragment-locks'
import type { WorkspaceConfigPatch } from '../workspace/config'
import type { PageAgentActivity, PageExternalReply } from '../workspace/model'
import type { PageExecutionObservation } from '../workspace/events'

export const APP_TABS = [
  'creation',
  'compare',
  'ai',
  'preview',
  'reverse',
  'artists',
  'generate',
  'gallery',
  'community',
  'workspace',
  'favorites',
  'search',
  'settings',
] as const
export type AppTab = (typeof APP_TABS)[number]
export const SETTINGS_SECTIONS = [
  'tags',
  'nai',
  'ai',
  'skills',
  'agent',
  'statistics',
  'other',
  'guide',
] as const
export const GUIDE_TOPICS = [
  'tags',
  'prompts',
  'canvas',
  'positions',
  'images',
  'inpaint',
  'skills',
  'agent',
  'settings',
] as const
export type GuideTopicId = (typeof GUIDE_TOPICS)[number]
export type FrontendAction =
  | 'skill-compare'
  | 'reverse-load'
  | 'reverse-compose'
  | 'reverse-propose'
  | 'reverse-adopt'
  | 'reverse-transfer'
  | 'creation-ai-config'
  | 'creation-ai-run'
  | 'creation-ai-propose'
  | 'creation-ai-review'
  | 'creation-config'
  | 'creation-inpaint'
  | 'open'
  | 'create'
  | 'view'
  | 'compose'
  | 'send'
  | 'region'
  | 'region-update'
  | 'region-delete'
  | 'review'
  | 'generate'
  | 'agent'
  | 'reply'
  | 'external-cancel'
  | 'config'
  | 'rename'
  | 'delete-image'
  | 'delete-project'
export interface FrontendRequest {
  action: FrontendAction
  actionId: string
  label: string
  step_delay_ms?: number
  id?: string
  expected_token?: string
  title?: string
  form_action?: 'prepare' | 'resume' | 'cancel'
  image_name?: string
  confirm?: boolean
  source?: 'blank' | 'current' | 'image'
  image?: NaiImage
  /** 已在主进程检查的临时反推图片。仅在当前前台动作中传递，不写入图库。 */
  localReference?: {
    name: string
    bytes: Uint8Array
    type: 'image/png' | 'image/jpeg' | 'image/webp'
  }
  pane?: 'canvas' | 'prompt' | 'changes' | 'images' | 'suggestions' | 'history'
  version_id?: string
  compare_version_id?: string
  text?: string
  region_id?: string | null
  region_ids?: string[]
  reference_ids?: string[]
  attachments?: ChatAttachment[]
  rectangles?: { x: number; y: number; width: number; height: number }[]
  /** 生图创作局部重绘编辑器的主提示词，仅作用于本次执行。 */
  prompt?: string
  instruction?: string
  target?: number | null
  message_id?: string
  decision?: 'accept' | 'reject' | 'undo' | 'switch'
  kind?: 'generate' | 'img2img' | 'inpaint'
  mode?: 'internal' | 'external'
  response?: PageExternalReply
  config_action?: 'begin' | 'resume' | 'update' | 'save' | 'cancel'
  creation_config_action?: 'set_img2img' | 'save' | 'load' | 'preview'
  favorite_id?: string
  keep_seed?: boolean
  strength?: number
  noise?: number
  patch?: WorkspaceConfigPatch
  agent_session?: string
  fresh?: boolean
  allow_artist_changes?: boolean
  lock_fragments?: FragmentSelection[]
  unlock_fragments?: number[]
  compare_action?: 'open' | 'select' | 'preview' | 'save' | 'cancel'
  skill_id?: string
  builtin_id?: string
  compare_revision?: string
  preview_hunk_id?: string
  hunk_ids?: string[]
  artist_source?: ReverseArtistSource
  change_ids?: string[]
  creation_proposal?: { draft: InpaintDraft; summary: string; changes: AiChange[] }
  /** 主进程从当前创作快照提取，外部建议不能指定保护清单。 */
  protectedArtists?: string[]
  reverse_proposal?: { draft: InpaintDraft; summary: string }
}
export interface FrontendContext {
  actionId: string
  agentSession?: string
  signal: AbortSignal
  step: (message: string) => Promise<void>
}

export interface CreationInpaintReceipt {
  sourceImageName: string
  image: NaiImage
  /** 费用观测独立于成品是否已保存。 */
  billing: {
    status: 'known' | 'unknown'
    anlasDelta: number | null
    usageDelta: number | null
  }
  stopped: string | null
}

export type ReverseArtistSource = 'none' | 'recorded' | 'recommended'

export interface DesktopState {
  reverse?: {
    reference: string
    draft: InpaintDraft
    proposal: AiOptimizeResult | null
    version: NaiVersion
    params: NaiGenParams
    artist: string
    artistSource: ReverseArtistSource
    artistRecorded: string
    artistRecommended: string
    artistWarning: string
    running: boolean
    error: string
    localResult: ReverseResult | null
    localError: string
  }
  token: string
  tab: AppTab
  /** 生图创作当前分页（词条检查 / 智能优化 / 画面推测 / 图片预览）；旧页签 compare、ai、preview、generate 会导航到这里 */
  creationPanel?: AppTab
  settingsPage?: {
    section: (typeof SETTINGS_SECTIONS)[number]
    guideTopic?: GuideTopicId
  }
  skillComparison?: {
    personalId: string
    builtinId: string
    revision: string
    selectedIds: string[]
    preview: boolean
    previewHunkId: string | null
    busy: boolean
    agentOwned: boolean
    error?: string
    sources: { id: string; name: string }[]
    hunks: {
      id: string
      path: string
      section: string
      personalLine: number
      builtinLine: number
      personalCount: number
      builtinCount: number
    }[]
  }
  creationConfig?: { params: NaiGenParams; img2img: Img2ImgBase | null }
  creationAi?: {
    source: 'internal' | 'external'
    instruction: string
    /** 当前展示的结果所对应的要求。重试取消或失败后仍指向上一次成功的建议。 */
    resultInstruction?: string
    fresh: boolean
    allowArtistChanges: boolean
    fragmentLocks: FragmentLock[]
    fragmentIssues: { index: number; label: string; reason: string }[]
    running: boolean
    error: string
    result: AiOptimizeResult | null
    sent: InpaintDraft | null
    adopted: boolean
    stale: boolean
    presetsChanged: boolean
    partialWarnings: string[]
    protectedArtistGroups: { field: string; section: number; original: string }[]
    changes: {
      id: string
      selected: boolean
      bucket: 'base' | 'negative' | 'characters'
      group: string
      label: string
      kind: 'text' | 'add' | 'remove' | 'structure'
      field?: 'prompt' | 'negative' | 'position'
      index?: number
      beforePreview: string
      afterPreview: string
    }[]
  }
  /** 当前创作标签的提示词；其他标签只给概览 */
  draft: InpaintDraft
  /** 生图创作的全部标签：id、名称、是否当前、是否为空 */
  creationTabs?: { id: string; title: string; active: boolean; empty: boolean }[]
  model: NaiVersion
  image: NaiImage | null
  /** 仅向 MCP 提供由 Agent 填写且此后未被手动编辑的新建表单。 */
  workspaceCreation?: {
    title: string
    source: 'blank' | 'current' | 'image'
    imageName?: string
    busy: boolean
    canResume: boolean
    error?: string
  }
  workspace: {
    id: string
    revision: number
    title: string
    versionId: string
    regionId: string | null
    regionIds?: string[]
    pane: string
    editing: boolean
    attachments?: ChatAttachment[]
    composer: string
    viewedVersionId?: string
    viewedGroupId?: string
    adoptedVersionId?: string
    comparisonVersionId?: string | null
    comparisonMode?: 'source' | 'specified'
    discussionVersionId?: string
    historyOpen?: boolean
    references?: string[]
    image?: NaiImage | null
    regions?: { id: string; label: string; instruction: string; target: number | null }[]
    latestProposal?: { id: string; title: string; status: string } | null
    lastMessage?: string
    /** Persistent execution result; image completion and billing verification are separate. */
    latestExecution?: PageExecutionObservation | null
    focusedProposalId?: string | null
    config?: {
      open: boolean
      sourceVersionId: string
      owner: string | null
      dirty: boolean
      draft: InpaintDraft
      params: NaiGenParams
      strength: number
      disabledFields: Record<string, string>
    }
    agentMode?: 'internal' | 'external'
    agentName?: string
    agentConnected?: boolean
    agentStatus?: string
    agentActivity?: PageAgentActivity | null
    pendingRequestId?: string | null
  } | null
  frontend?: { label: string; stage: string; status: 'running' | 'completed' | 'error' } | null
  blockers: string[]
}
export interface DesktopCommand {
  id: string
  type:
    | 'snapshot'
    | 'capture-prepare'
    | 'capture-end'
    | 'navigate'
    | 'apply-prompt'
    | 'workspace-lock'
    | 'workspace-release'
    | 'show-image'
    | 'frontend'
  args: Record<string, unknown>
}
export interface DesktopCaptureReady {
  desktop: DesktopState
  viewport: { width: number; height: number; devicePixelRatio: number }
  redactedFields: number
  redactions: { x: number; y: number; width: number; height: number }[]
  expiresAt: number
}
export interface DesktopReply {
  id: string
  result?: unknown
  error?: string
}
