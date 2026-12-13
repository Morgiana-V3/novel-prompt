import type { ModelSessionState } from '../prompts/model-session'
import type { SkillComparison, SkillMergeRequest } from '../skills/merge'
import type { CanvasRecoveryResult, CanvasRecoverySession } from './canvas-recovery'
import type { CanvasCloseScope, CanvasCommandReply, CanvasCommandRequest } from './canvas-command'
import type { CanvasContextReply, CanvasContextRequest } from './canvas-context'
import type {
  CanvasAiCompactRequest,
  CanvasAiCompactResult,
  CanvasAiEdit,
  CanvasAiRequest,
  CanvasAiResult,
  CanvasAiStreamEvent,
} from '../canvas-ai'
import type { CanvasSession, CanvasGalleryAsset } from '../canvas-project'
import type { VibeCacheStatus, VibeReference } from '../generation/vibes'
import type { ArtistCatalogPage, ArtistCatalogQuery } from '../artists/catalog'
import type { ConfirmationRequest } from './confirmation'
import type { StatisticsData } from '../statistics/model'
import type { ImageCollection } from '../images/collections'
import type {
  Img2ImgBase,
  NaiFreeCheck,
  NaiGenParams,
  NaiGenRequest,
  NaiGenResult,
  NaiImg2ImgRequest,
  NaiInpaintRequest,
  NaiSubscription,
  NaiAccountReading,
  NaiVersion,
} from '../generation/types'
import type { ImageRecipe, NaiImage, SavedRecipe } from '../images/types'
import type {
  AiInpaintRequest,
  AiInpaintResult,
  AiOptimizeRequest,
  AiOptimizeResult,
  AiPreviewRequest,
  AiPreviewResult,
  AnalysisResult,
  InpaintDraft,
} from '../prompts/types'
import type {
  AiConnectionConfig,
  AiModelsResult,
  Settings,
  VisionTestResult,
} from '../settings/types'
import type { VisionProvider } from '../settings/vision'
import type { ReverseModel, ReverseResult, ReverseStatus } from '../reverse/types'
import type {
  SkillConfigItem,
  SkillDoc,
  SkillEntry,
  SkillInput,
  SkillImportPreview,
} from '../skills/types'
import type { DbStatus, SearchHit, SearchOptions, TagCategory, UpdateProgress } from '../tags/types'
import type { AiStep, NaiStep, TaskSnapshot } from '../tasks/model'
import type { UpdateInfo } from '../updates/types'
import type {
  Img2ImgConfigSource,
  PageAction,
  PageAgentIdentity,
  PageExecution,
  PageImageTool,
  PageExternalReply,
  PageWorkspace,
  PageWorkspaceSummary,
} from '../workspace/model'
import type { DesktopCommand, DesktopReply, DesktopState } from './desktop'
import type { McpInfo } from './mcp'

import type { StorageInfo } from '../settings/storage'
import type { PromptSnippet, SnippetInput } from '../prompts/snippets'
import type { ImportedPrompt } from '../prompts/import'

export type CommunityImagePhase = 'fetching' | 'restoring'
export type CommunityImageResult = { partition: string } & (
  { phase: CommunityImagePhase } | { prompt: ImportedPrompt } | { error: string }
)

export interface Api {
  onCommunityImage: (cb: (result: CommunityImageResult) => void) => () => void
  artistCatalog: (query: ArtistCatalogQuery) => Promise<ArtistCatalogPage>
  replyConfirmation: (id: string, approved: boolean) => Promise<void>
  onConfirmations: (cb: (requests: ConfirmationRequest[]) => void) => () => void
  scanReferenceCleanup: (live: string[]) => Promise<{ name: string; bytes: number }[]>
  recycleReferences: (
    live: string[],
    requested: string[],
  ) => Promise<{ moved: number; failed: string[] }>
  naiVibeStatuses: (entries: VibeReference[]) => Promise<VibeCacheStatus[]>
  naiVibeEncode: (entry: VibeReference) => Promise<{ cached: boolean; charge: number | null }>
  naiVibeReset: (entry: VibeReference) => Promise<void>
  imagesImport: (bytes: Uint8Array, collectionId: string) => Promise<NaiImage>
  collectionsList: () => Promise<ImageCollection[]>
  collectionsCreate: (name: string) => Promise<ImageCollection>
  collectionsRename: (id: string, name: string) => Promise<void>
  collectionsDelete: (id: string) => Promise<void>
  collectionsAssign: (names: string[], id: string) => Promise<void>
  statisticsGet: () => Promise<StatisticsData>
  statisticsClear: () => Promise<StatisticsData>
  storageInfo: () => Promise<StorageInfo>
  storageChoose: () => Promise<string | null>
  storageSchedule: (path: string) => Promise<StorageInfo>
  storageCancel: () => Promise<StorageInfo>
  storageOpen: () => Promise<void>
  snippetsList: () => Promise<PromptSnippet[]>
  snippetsSave: (input: SnippetInput) => Promise<PromptSnippet>
  snippetsDelete: (id: string) => Promise<void>
  reverseScore: (reference: number[], name: string) => Promise<number>
  reverseStatus: (models?: ReverseModel[]) => Promise<ReverseStatus>
  reverseInstall: (models?: ReverseModel[]) => Promise<ReverseStatus>
  reverseImport: (models?: ReverseModel[]) => Promise<ReverseStatus>
  reverseCancel: () => Promise<void>
  reverseRemove: (models?: ReverseModel[]) => Promise<void>
  reverseAnalyze: (bytes: Uint8Array, models?: ReverseModel[]) => Promise<ReverseResult>
  publishDesktop: (state: DesktopState) => void
  replyDesktop: (reply: DesktopReply) => void
  onDesktopCommand: (cb: (command: DesktopCommand) => void) => () => void
  cancelFrontend: () => void
  onFrontendCancel: (cb: (id: string) => void) => () => void
  onGalleryChanged: (cb: () => void) => () => void
  onSkillsChanged: (cb: () => void) => () => void
  onSettingsChanged: (cb: (settings: Settings) => void) => () => void
  /** Agent 改动收藏或提示词片段后通知界面刷新 */
  onFavoritesChanged: (cb: () => void) => () => void
  onSnippetsChanged: (cb: () => void) => () => void
  tasksList: () => Promise<TaskSnapshot>
  tasksCancel: (id: string) => Promise<void>
  tasksClear: () => Promise<void>
  onTasks: (cb: (snapshot: TaskSnapshot) => void) => () => void
  windowAction: (action: CanvasWindowAction) => Promise<void>
  openCanvasWindow: () => Promise<void>
  openTagsWindow: () => Promise<void>
  pagesList: () => Promise<PageWorkspaceSummary[]>
  pagesRemoved: () => Promise<{ token: string; title: string; removedAt: number }[]>
  pagesRestore: (token: string) => Promise<PageWorkspace>
  pagesRecoverImage: (
    id: string,
    revision: number,
    versionId: string,
  ) => Promise<PageWorkspace | null>
  recipesList: () => Promise<SavedRecipe[]>
  recipesExport: (id: string) => Promise<boolean>
  recipesCreate: (name: string) => Promise<SavedRecipe>
  recipesCreateConfig: (request: NaiGenRequest, img2img?: Img2ImgBase) => Promise<SavedRecipe>
  recipesCreateWorkspace: (id: string, versionId: string) => Promise<SavedRecipe>
  imagesCleanupStatus: () => Promise<{ pending: number; message: string }>
  imagesCleanupRetry: () => Promise<{ pending: number; message: string }>
  recipesUpdate: (
    id: string,
    patch: Pick<SavedRecipe, 'name' | 'note' | 'tags'>,
  ) => Promise<SavedRecipe>
  recipesDelete: (id: string) => Promise<void>
  naiImportReference: (source: Uint8Array | string) => Promise<string>
  naiRetain: (name: string) => Promise<NaiImage>
  naiRecipe: (name: string) => Promise<ImageRecipe | null>
  agentConnections: () => Promise<PageAgentIdentity[]>
  onAgentConnections: (cb: (agents: PageAgentIdentity[]) => void) => () => void
  pagesAgent: (
    id: string,
    revision: number,
    mode: 'internal' | 'external',
    actionId?: string,
  ) => Promise<PageWorkspace>
  pagesExternalReply: (
    id: string,
    revision: number,
    response: PageExternalReply,
    actionId: string,
  ) => Promise<PageWorkspace>
  pagesExternalCancel: (id: string, revision: number, actionId?: string) => Promise<PageWorkspace>
  pagesImportDropped: (
    bytes: Uint8Array,
    fileName: string,
    params: NaiGenParams,
    model: NaiVersion,
    draft: InpaintDraft,
    img2imgConfig?: Img2ImgConfigSource,
  ) => Promise<PageWorkspace>
  pagesImport: (
    params: NaiGenParams,
    model: NaiVersion,
    draft: InpaintDraft,
  ) => Promise<PageWorkspace | null>
  pagesDelete: (id: string, revision: number) => Promise<void>
  pagesClearImage: (id: string, revision: number, versionId: string) => Promise<PageWorkspace>
  pagesCleanupRemovedImages: () => Promise<number>
  pagesRead: (id: string) => Promise<PageWorkspace>
  pagesCreate: (
    image: string | null,
    params: NaiGenParams,
    model: NaiVersion,
    draft: InpaintDraft,
    img2imgConfig?: Img2ImgConfigSource,
  ) => Promise<PageWorkspace>
  pagesEdit: (id: string, revision: number, action: PageAction) => Promise<PageWorkspace>
  pagesChat: (
    id: string,
    revision: number,
    text: string,
    region: string | string[] | null,
    refs: string[],
    actionId?: string,
    discussionVersionId?: string,
  ) => Promise<PageWorkspace>
  pagesCancel: (id: string) => Promise<void>
  pagesGenerate: (
    id: string,
    revision: number,
    execution: PageExecution,
    actionId?: string,
  ) => Promise<PageWorkspace>
  /** 在当前底稿上放大、扩图或增强，结果保存为新候选 */
  pagesImageTool: (id: string, revision: number, tool: PageImageTool) => Promise<PageWorkspace>
  setImagePreviewActive: (active: boolean) => Promise<void>
  dbStatus: () => Promise<DbStatus>
  dbUpdate: () => Promise<DbStatus>
  aiTranslate: () => Promise<DbStatus>
  dbImplications: () => Promise<DbStatus>
  cancelTask: () => Promise<void>
  search: (opts: SearchOptions) => Promise<SearchHit[]>
  /** 输入时的 tag 补全：前缀 / 拼音首字母 / 中文，走索引，单次通常不到 1 毫秒 */
  tagComplete: (query: string, limit?: number, category?: TagCategory) => Promise<SearchHit[]>
  setZh: (name: string, zh: string) => Promise<void>
  analyze: (text: string) => Promise<AnalysisResult>
  getModelSession: () => Promise<ModelSessionState>
  restoreModelProvider: (revision: number) => Promise<ModelSessionState>
  onModelSessionChanged: (cb: (state: ModelSessionState) => void) => () => void
  getSettings: () => Promise<Settings>
  saveSettings: (patch: Partial<Settings>) => Promise<Settings>
  selectAiProfile: (id: string) => Promise<Settings>
  /** 用填写中的接口发一张测试图，确认模型能否识图 */
  aiVisionTest: (provider: VisionProvider) => Promise<VisionTestResult>
  aiTestConnection: (config: AiConnectionConfig) => Promise<void>
  /** 拉取当前接口的官方可用模型列表 */
  aiListModels: (provider: { baseUrl: string; apiKey: string }) => Promise<AiModelsResult>
  planInpaint: (req: AiInpaintRequest) => Promise<AiInpaintResult>
  cancelInpaintPlan: () => Promise<void>
  optimize: (req: AiOptimizeRequest, actionId?: string) => Promise<AiOptimizeResult>
  preview: (req: AiPreviewRequest) => Promise<AiPreviewResult>
  skillsList: () => Promise<SkillConfigItem[]>
  skillsGet: (id: string) => Promise<SkillDoc | null>
  skillsCompare: (personalId: string, builtinId?: string) => Promise<SkillComparison>
  skillsMerge: (request: SkillMergeRequest) => Promise<SkillDoc>
  skillsCore: () => Promise<string>
  skillsSetConfig: (entries: SkillEntry[]) => Promise<SkillConfigItem[]>
  skillsCreate: (input: SkillInput) => Promise<SkillDoc>
  skillsUpdate: (id: string, patch: Partial<SkillInput>) => Promise<SkillDoc>
  skillsDelete: (id: string) => Promise<void>
  skillsDuplicate: (id: string) => Promise<SkillDoc>
  skillsImportDirectory: () => Promise<SkillImportPreview | null>
  skillsExport: (id: string) => Promise<string | null>
  skillsImport: () => Promise<{ imported: string[]; errors: string[] }>
  skillsReveal: (id?: string) => Promise<void>
  copy: (text: string) => Promise<void>
  readClipboard: () => Promise<string>
  naiSubscription: () => Promise<NaiAccountReading>
  onNaiAccountRead: (cb: (reading: NaiAccountReading) => void) => () => void
  naiFreeCheck: (
    params: NaiGenParams,
    version: NaiVersion,
    sub?: NaiSubscription,
  ) => Promise<NaiFreeCheck>
  naiGenerate: (req: NaiGenRequest | NaiImg2ImgRequest) => Promise<NaiGenResult>
  naiInpaint: (req: NaiInpaintRequest, actionId?: string) => Promise<NaiGenResult>
  naiCancel: () => Promise<void>
  naiList: () => Promise<NaiImage[]>
  naiReadImage: (name: string) => Promise<Uint8Array>
  naiSaveAs: (name: string) => Promise<boolean>
  naiCopyImage: (name: string) => Promise<boolean>
  naiReveal: (name?: string) => Promise<void>
  naiDelete: (name: string) => Promise<boolean>
  onNaiStep: (kind: NaiStep['kind'], cb: (text: string) => void) => () => void
  mcpInfo: () => Promise<McpInfo>
  checkUpdate: (force?: boolean) => Promise<UpdateInfo>
  updateState: () => Promise<UpdateInfo>
  onUpdate: (cb: (info: UpdateInfo) => void) => () => void
  downloadUpdate: () => Promise<void>
  installUpdate: () => Promise<void>
  openUpdatePage: (url: string) => Promise<void>
  openWebUrl: (url: string) => Promise<void>
  onProgress: (cb: (progress: UpdateProgress) => void) => () => void
  onAiStep: (kind: AiStep['kind'], cb: (text: string) => void) => () => void
}

export type CanvasCloseRequest = string | { requestId: string; preserve: CanvasCloseScope }

export type CanvasWindowAction = 'minimize' | 'toggle-maximized' | 'close'

export type CanvasWindowApi = Pick<
  Api,
  | 'collectionsList'
  | 'copy'
  | 'getModelSession'
  | 'restoreModelProvider'
  | 'onModelSessionChanged'
  | 'getSettings'
  | 'selectAiProfile'
  | 'naiCopyImage'
  | 'naiList'
  | 'naiReadImage'
  | 'naiReveal'
  | 'naiSaveAs'
  | 'naiSubscription'
  | 'onNaiAccountRead'
  | 'pagesEdit'
  | 'pagesGenerate'
  | 'naiRecipe'
  | 'imagesImport'
  | 'naiImportReference'
  | 'naiVibeEncode'
  | 'naiVibeReset'
  | 'naiVibeStatuses'
  | 'onAiStep'
  | 'onConfirmations'
  | 'onFavoritesChanged'
  | 'onGalleryChanged'
  | 'onNaiStep'
  | 'onSkillsChanged'
  | 'onSettingsChanged'
  | 'onSnippetsChanged'
  | 'onTasks'
  | 'openTagsWindow'
  | 'openWebUrl'
  | 'optimize'
  | 'preview'
  | 'recipesList'
  | 'replyConfirmation'
  | 'skillsList'
  | 'snippetsDelete'
  | 'snippetsList'
  | 'snippetsSave'
  | 'tagComplete'
  | 'tasksCancel'
> & {
  saveCanvasSession: (session: CanvasRecoverySession) => Promise<void>
  restoreCanvasSession: (unreadableChats?: string[]) => Promise<CanvasRecoveryResult>
  openProject: (tab: string) => Promise<{ name: string; session: CanvasSession } | null>
  saveProject: (
    tab: string,
    title: string,
    session: CanvasSession,
    saveAs: boolean,
  ) => Promise<string | null>
  pagesCreate: (
    image: string | null,
    params: NaiGenParams,
    model: NaiVersion,
    draft: InpaintDraft,
    img2imgConfig?: Img2ImgConfigSource,
    canvasRequestId?: string,
  ) => Promise<PageWorkspace>
  pagesImageTool: (
    id: string,
    revision: number,
    tool: PageImageTool,
    canvasRequestId?: string,
  ) => Promise<PageWorkspace>
  onCanvasCommand: (callback: (request: CanvasCommandRequest) => void) => () => void
  checkCanvasCommand: (requestId: string) => Promise<void>
  onCanvasCommandCancel: (callback: (requestId: string) => void) => () => void
  replyCanvasCommand: (requestId: string, reply: CanvasCommandReply) => Promise<void>
  onContextRequest: (callback: (request: CanvasContextRequest) => void) => () => void
  replyContext: (requestId: string, reply: CanvasContextReply) => Promise<void>
  closeProject: (tab: string) => Promise<void>
  favoriteImage: (id: string) => Promise<CanvasGalleryAsset>
  canvasOutputDraft: (
    workspaceId: string,
    versionId: string,
    imageName: string,
  ) => Promise<InpaintDraft | null>
  reviewCanvasPrompts: (
    edit: CanvasAiEdit,
    originals: (InpaintDraft & { id: number })[],
  ) => Promise<string>
  askCanvasAi: (req: CanvasAiRequest, canvasRequestId?: string) => Promise<CanvasAiResult>
  compactCanvasAi: (req: CanvasAiCompactRequest, ticket?: string) => Promise<CanvasAiCompactResult>
  onCanvasAiStream: (callback: (event: CanvasAiStreamEvent) => void) => () => void
  focusClassicWindow: () => Promise<void>
  onCloseRequest: (callback: (request: CanvasCloseRequest) => void) => () => void
  notifyCloseReady: () => Promise<void>
  finishCloseRequest: (requestId: string, approved: boolean) => Promise<void>
  canvasWindowAction: (action: CanvasWindowAction) => Promise<void>
}

export interface TagsWindowApi {
  dbStatus: Api['dbStatus']
  search: Api['search']
  setZh: Api['setZh']
  copy: Api['copy']
  focusClassicWindow: () => Promise<void>
  tagsWindowAction: (action: CanvasWindowAction) => Promise<void>
  setTagsWindowPinned: (pinned?: boolean) => Promise<boolean>
}

export interface IpcContract {
  'canvas:command-reply': { args: Parameters<CanvasWindowApi['replyCanvasCommand']>; result: void }
  'canvas:command-check': { args: [string]; result: void }
  'canvas:agent-create': {
    args: [string, ...Parameters<Api['pagesCreate']>]
    result: PageWorkspace
  }
  'canvas:agent-generate': { args: [string, string, number, PageExecution]; result: PageWorkspace }
  'canvas:agent-image-tool': {
    args: [string, ...Parameters<Api['pagesImageTool']>]
    result: PageWorkspace
  }
  'canvas:agent-compact': { args: [string, CanvasAiCompactRequest]; result: CanvasAiCompactResult }
  'canvas:agent-ask': { args: [string, CanvasAiRequest]; result: CanvasAiResult }
  'canvas:context-reply': { args: Parameters<CanvasWindowApi['replyContext']>; result: void }
  'canvas:session-save': {
    args: Parameters<CanvasWindowApi['saveCanvasSession']>
    result: void
  }
  'canvas:session-restore': {
    args: Parameters<CanvasWindowApi['restoreCanvasSession']>
    result: CanvasRecoveryResult
  }
  'canvas:project-open': {
    args: Parameters<CanvasWindowApi['openProject']>
    result: Awaited<ReturnType<CanvasWindowApi['openProject']>>
  }
  'canvas:project-save': {
    args: Parameters<CanvasWindowApi['saveProject']>
    result: Awaited<ReturnType<CanvasWindowApi['saveProject']>>
  }
  'canvas:project-close': {
    args: Parameters<CanvasWindowApi['closeProject']>
    result: Awaited<ReturnType<CanvasWindowApi['closeProject']>>
  }
  'canvas:favorite-image': {
    args: Parameters<CanvasWindowApi['favoriteImage']>
    result: Awaited<ReturnType<CanvasWindowApi['favoriteImage']>>
  }
  'canvas:output-draft': {
    args: Parameters<CanvasWindowApi['canvasOutputDraft']>
    result: InpaintDraft | null
  }
  'canvas:review-prompts': {
    args: Parameters<CanvasWindowApi['reviewCanvasPrompts']>
    result: string
  }
  'ai:canvas-ask': {
    args: [CanvasAiRequest]
    result: Awaited<ReturnType<CanvasWindowApi['askCanvasAi']>>
  }
  'ai:canvas-compact': {
    args: [CanvasAiCompactRequest]
    result: CanvasAiCompactResult
  }
  'window:main-action': { args: Parameters<Api['windowAction']>; result: void }
  'window:open-canvas': { args: Parameters<Api['openCanvasWindow']>; result: void }
  'window:open-tags': { args: Parameters<Api['openTagsWindow']>; result: void }
  'window:focus-classic': { args: Parameters<CanvasWindowApi['focusClassicWindow']>; result: void }
  'canvas:close-ready': { args: []; result: void }
  'canvas:close-decision': { args: Parameters<CanvasWindowApi['finishCloseRequest']>; result: void }
  'window:canvas-action': { args: Parameters<CanvasWindowApi['canvasWindowAction']>; result: void }
  'window:tags-action': { args: Parameters<TagsWindowApi['tagsWindowAction']>; result: void }
  'window:tags-pin': { args: Parameters<TagsWindowApi['setTagsWindowPinned']>; result: boolean }
  'artists:catalog': {
    args: Parameters<Api['artistCatalog']>
    result: Awaited<ReturnType<Api['artistCatalog']>>
  }
  'confirmations:reply': { args: Parameters<Api['replyConfirmation']>; result: void }
  'images:scan-reference-cleanup': {
    args: Parameters<Api['scanReferenceCleanup']>
    result: Awaited<ReturnType<Api['scanReferenceCleanup']>>
  }
  'images:recycle-references': {
    args: Parameters<Api['recycleReferences']>
    result: Awaited<ReturnType<Api['recycleReferences']>>
  }
  'nai:vibe-statuses': {
    args: Parameters<Api['naiVibeStatuses']>
    result: Awaited<ReturnType<Api['naiVibeStatuses']>>
  }
  'nai:vibe-encode': {
    args: Parameters<Api['naiVibeEncode']>
    result: Awaited<ReturnType<Api['naiVibeEncode']>>
  }
  'nai:vibe-reset': {
    args: Parameters<Api['naiVibeReset']>
    result: Awaited<ReturnType<Api['naiVibeReset']>>
  }
  'images:import': {
    args: Parameters<Api['imagesImport']>
    result: Awaited<ReturnType<Api['imagesImport']>>
  }
  'collections:list': {
    args: Parameters<Api['collectionsList']>
    result: Awaited<ReturnType<Api['collectionsList']>>
  }
  'collections:create': {
    args: Parameters<Api['collectionsCreate']>
    result: Awaited<ReturnType<Api['collectionsCreate']>>
  }
  'collections:rename': { args: Parameters<Api['collectionsRename']>; result: void }
  'collections:delete': { args: Parameters<Api['collectionsDelete']>; result: void }
  'collections:assign': { args: Parameters<Api['collectionsAssign']>; result: void }
  'storage:info': { args: []; result: StorageInfo }
  'storage:choose': { args: []; result: string | null }
  'storage:schedule': { args: [path: string]; result: StorageInfo }
  'storage:cancel': { args: []; result: StorageInfo }
  'storage:open': { args: []; result: void }
  'snippets:list': { args: []; result: PromptSnippet[] }
  'snippets:save': { args: [input: SnippetInput]; result: PromptSnippet }
  'snippets:delete': { args: [id: string]; result: void }
  'reverse:status': { args: [ReverseModel[]?]; result: ReverseStatus }
  'reverse:install': { args: [ReverseModel[]?]; result: ReverseStatus }
  'reverse:import': { args: [ReverseModel[]?]; result: ReverseStatus }
  'reverse:cancel': { args: []; result: void }
  'reverse:remove': { args: [ReverseModel[]?]; result: void }
  'reverse:analyze': { args: [Uint8Array, ReverseModel[]?]; result: ReverseResult }
  'reverse:score': { args: [number[], string]; result: number }
  'statistics:get': { args: []; result: StatisticsData }
  'statistics:clear': { args: []; result: StatisticsData }
  'tasks:list': {
    args: Parameters<Api['tasksList']>
    result: Awaited<ReturnType<Api['tasksList']>>
  }
  'tasks:cancel': {
    args: Parameters<Api['tasksCancel']>
    result: Awaited<ReturnType<Api['tasksCancel']>>
  }
  'tasks:clear': {
    args: Parameters<Api['tasksClear']>
    result: Awaited<ReturnType<Api['tasksClear']>>
  }
  'pages:list': {
    args: Parameters<Api['pagesList']>
    result: Awaited<ReturnType<Api['pagesList']>>
  }
  'pages:removed': {
    args: Parameters<Api['pagesRemoved']>
    result: Awaited<ReturnType<Api['pagesRemoved']>>
  }
  'pages:restore': {
    args: Parameters<Api['pagesRestore']>
    result: Awaited<ReturnType<Api['pagesRestore']>>
  }
  'pages:recover-image': {
    args: Parameters<Api['pagesRecoverImage']>
    result: Awaited<ReturnType<Api['pagesRecoverImage']>>
  }
  'recipes:list': {
    args: Parameters<Api['recipesList']>
    result: Awaited<ReturnType<Api['recipesList']>>
  }
  'recipes:export': { args: [id: string]; result: boolean }
  'recipes:create': {
    args: Parameters<Api['recipesCreate']>
    result: Awaited<ReturnType<Api['recipesCreate']>>
  }
  'recipes:config': {
    args: Parameters<Api['recipesCreateConfig']>
    result: Awaited<ReturnType<Api['recipesCreateConfig']>>
  }
  'recipes:workspace': {
    args: Parameters<Api['recipesCreateWorkspace']>
    result: Awaited<ReturnType<Api['recipesCreateWorkspace']>>
  }
  'images:cleanup-status': {
    args: Parameters<Api['imagesCleanupStatus']>
    result: Awaited<ReturnType<Api['imagesCleanupStatus']>>
  }
  'images:cleanup-retry': {
    args: Parameters<Api['imagesCleanupRetry']>
    result: Awaited<ReturnType<Api['imagesCleanupRetry']>>
  }
  'recipes:update': {
    args: Parameters<Api['recipesUpdate']>
    result: Awaited<ReturnType<Api['recipesUpdate']>>
  }
  'recipes:delete': {
    args: Parameters<Api['recipesDelete']>
    result: Awaited<ReturnType<Api['recipesDelete']>>
  }
  'nai:import-reference': {
    args: Parameters<Api['naiImportReference']>
    result: Awaited<ReturnType<Api['naiImportReference']>>
  }
  'nai:retain': {
    args: Parameters<Api['naiRetain']>
    result: Awaited<ReturnType<Api['naiRetain']>>
  }
  'nai:recipe': {
    args: Parameters<Api['naiRecipe']>
    result: Awaited<ReturnType<Api['naiRecipe']>>
  }
  'ai:session-state': {
    args: Parameters<Api['getModelSession']>
    result: Awaited<ReturnType<Api['getModelSession']>>
  }
  'ai:session-restore': {
    args: Parameters<Api['restoreModelProvider']>
    result: Awaited<ReturnType<Api['restoreModelProvider']>>
  }
  'agents:list': {
    args: Parameters<Api['agentConnections']>
    result: Awaited<ReturnType<Api['agentConnections']>>
  }
  'pages:agent': {
    args: Parameters<Api['pagesAgent']>
    result: Awaited<ReturnType<Api['pagesAgent']>>
  }
  'pages:external-reply': {
    args: Parameters<Api['pagesExternalReply']>
    result: Awaited<ReturnType<Api['pagesExternalReply']>>
  }
  'pages:external-cancel': {
    args: Parameters<Api['pagesExternalCancel']>
    result: Awaited<ReturnType<Api['pagesExternalCancel']>>
  }
  'pages:import-dropped': {
    args: Parameters<Api['pagesImportDropped']>
    result: Awaited<ReturnType<Api['pagesImportDropped']>>
  }
  'pages:import': {
    args: Parameters<Api['pagesImport']>
    result: Awaited<ReturnType<Api['pagesImport']>>
  }
  'pages:delete': {
    args: Parameters<Api['pagesDelete']>
    result: Awaited<ReturnType<Api['pagesDelete']>>
  }
  'pages:clear-image': {
    args: Parameters<Api['pagesClearImage']>
    result: Awaited<ReturnType<Api['pagesClearImage']>>
  }
  'pages:cleanup-removed-images': {
    args: Parameters<Api['pagesCleanupRemovedImages']>
    result: Awaited<ReturnType<Api['pagesCleanupRemovedImages']>>
  }
  'pages:read': {
    args: Parameters<Api['pagesRead']>
    result: Awaited<ReturnType<Api['pagesRead']>>
  }
  'pages:create': {
    args: Parameters<Api['pagesCreate']>
    result: Awaited<ReturnType<Api['pagesCreate']>>
  }
  'pages:edit': {
    args: Parameters<Api['pagesEdit']>
    result: Awaited<ReturnType<Api['pagesEdit']>>
  }
  'pages:chat': {
    args: Parameters<Api['pagesChat']>
    result: Awaited<ReturnType<Api['pagesChat']>>
  }
  'pages:cancel': {
    args: Parameters<Api['pagesCancel']>
    result: Awaited<ReturnType<Api['pagesCancel']>>
  }
  'pages:generate': {
    args: Parameters<Api['pagesGenerate']>
    result: Awaited<ReturnType<Api['pagesGenerate']>>
  }
  'pages:image-tool': {
    args: Parameters<Api['pagesImageTool']>
    result: Awaited<ReturnType<Api['pagesImageTool']>>
  }
  'window:image-preview': {
    args: Parameters<Api['setImagePreviewActive']>
    result: Awaited<ReturnType<Api['setImagePreviewActive']>>
  }
  'db:status': { args: Parameters<Api['dbStatus']>; result: Awaited<ReturnType<Api['dbStatus']>> }
  'db:update': { args: Parameters<Api['dbUpdate']>; result: Awaited<ReturnType<Api['dbUpdate']>> }
  'db:aiTranslate': {
    args: Parameters<Api['aiTranslate']>
    result: Awaited<ReturnType<Api['aiTranslate']>>
  }
  'db:implications': {
    args: Parameters<Api['dbImplications']>
    result: Awaited<ReturnType<Api['dbImplications']>>
  }
  'task:cancel': {
    args: Parameters<Api['cancelTask']>
    result: Awaited<ReturnType<Api['cancelTask']>>
  }
  'tag:search': { args: Parameters<Api['search']>; result: Awaited<ReturnType<Api['search']>> }
  'tag:complete': {
    args: Parameters<Api['tagComplete']>
    result: Awaited<ReturnType<Api['tagComplete']>>
  }
  'tag:setZh': { args: Parameters<Api['setZh']>; result: Awaited<ReturnType<Api['setZh']>> }
  'prompt:analyze': {
    args: Parameters<Api['analyze']>
    result: Awaited<ReturnType<Api['analyze']>>
  }
  'settings:get': {
    args: Parameters<Api['getSettings']>
    result: Awaited<ReturnType<Api['getSettings']>>
  }
  'settings:save': {
    args: Parameters<Api['saveSettings']>
    result: Awaited<ReturnType<Api['saveSettings']>>
  }
  'settings:select-ai-profile': {
    args: Parameters<Api['selectAiProfile']>
    result: Awaited<ReturnType<Api['selectAiProfile']>>
  }
  'ai:vision-test': {
    args: Parameters<Api['aiVisionTest']>
    result: Awaited<ReturnType<Api['aiVisionTest']>>
  }
  'ai:test-connection': {
    args: Parameters<Api['aiTestConnection']>
    result: Awaited<ReturnType<Api['aiTestConnection']>>
  }
  'ai:list-models': {
    args: Parameters<Api['aiListModels']>
    result: Awaited<ReturnType<Api['aiListModels']>>
  }
  'ai:inpaint-plan': {
    args: Parameters<Api['planInpaint']>
    result: Awaited<ReturnType<Api['planInpaint']>>
  }
  'ai:inpaint-plan-cancel': {
    args: Parameters<Api['cancelInpaintPlan']>
    result: Awaited<ReturnType<Api['cancelInpaintPlan']>>
  }
  'ai:optimize': { args: Parameters<Api['optimize']>; result: Awaited<ReturnType<Api['optimize']>> }
  'ai:preview': { args: Parameters<Api['preview']>; result: Awaited<ReturnType<Api['preview']>> }
  'skills:list': {
    args: Parameters<Api['skillsList']>
    result: Awaited<ReturnType<Api['skillsList']>>
  }
  'skills:get': {
    args: Parameters<Api['skillsGet']>
    result: Awaited<ReturnType<Api['skillsGet']>>
  }
  'skills:core': {
    args: Parameters<Api['skillsCore']>
    result: Awaited<ReturnType<Api['skillsCore']>>
  }
  'skills:setConfig': {
    args: Parameters<Api['skillsSetConfig']>
    result: Awaited<ReturnType<Api['skillsSetConfig']>>
  }
  'skills:create': {
    args: Parameters<Api['skillsCreate']>
    result: Awaited<ReturnType<Api['skillsCreate']>>
  }
  'skills:update': {
    args: Parameters<Api['skillsUpdate']>
    result: Awaited<ReturnType<Api['skillsUpdate']>>
  }
  'skills:compare': {
    args: Parameters<Api['skillsCompare']>
    result: Awaited<ReturnType<Api['skillsCompare']>>
  }
  'skills:merge': {
    args: Parameters<Api['skillsMerge']>
    result: Awaited<ReturnType<Api['skillsMerge']>>
  }
  'skills:delete': {
    args: Parameters<Api['skillsDelete']>
    result: Awaited<ReturnType<Api['skillsDelete']>>
  }
  'skills:duplicate': {
    args: Parameters<Api['skillsDuplicate']>
    result: Awaited<ReturnType<Api['skillsDuplicate']>>
  }
  'skills:import-directory': {
    args: Parameters<Api['skillsImportDirectory']>
    result: Awaited<ReturnType<Api['skillsImportDirectory']>>
  }
  'skills:export': {
    args: Parameters<Api['skillsExport']>
    result: Awaited<ReturnType<Api['skillsExport']>>
  }
  'skills:import': {
    args: Parameters<Api['skillsImport']>
    result: Awaited<ReturnType<Api['skillsImport']>>
  }
  'skills:reveal': {
    args: Parameters<Api['skillsReveal']>
    result: Awaited<ReturnType<Api['skillsReveal']>>
  }
  'clipboard:write': { args: Parameters<Api['copy']>; result: Awaited<ReturnType<Api['copy']>> }
  'clipboard:read': {
    args: Parameters<Api['readClipboard']>
    result: Awaited<ReturnType<Api['readClipboard']>>
  }
  'nai:subscription': {
    args: Parameters<Api['naiSubscription']>
    result: Awaited<ReturnType<Api['naiSubscription']>>
  }
  'nai:freeCheck': {
    args: Parameters<Api['naiFreeCheck']>
    result: Awaited<ReturnType<Api['naiFreeCheck']>>
  }
  'nai:generate': {
    args: Parameters<Api['naiGenerate']>
    result: Awaited<ReturnType<Api['naiGenerate']>>
  }
  'nai:inpaint': {
    args: Parameters<Api['naiInpaint']>
    result: Awaited<ReturnType<Api['naiInpaint']>>
  }
  'nai:cancel': {
    args: Parameters<Api['naiCancel']>
    result: Awaited<ReturnType<Api['naiCancel']>>
  }
  'nai:list': { args: Parameters<Api['naiList']>; result: Awaited<ReturnType<Api['naiList']>> }
  'nai:readImage': {
    args: Parameters<Api['naiReadImage']>
    result: Awaited<ReturnType<Api['naiReadImage']>>
  }
  'nai:saveAs': {
    args: Parameters<Api['naiSaveAs']>
    result: Awaited<ReturnType<Api['naiSaveAs']>>
  }
  'nai:copyImage': {
    args: Parameters<Api['naiCopyImage']>
    result: Awaited<ReturnType<Api['naiCopyImage']>>
  }
  'nai:reveal': {
    args: Parameters<Api['naiReveal']>
    result: Awaited<ReturnType<Api['naiReveal']>>
  }
  'nai:delete': {
    args: Parameters<Api['naiDelete']>
    result: Awaited<ReturnType<Api['naiDelete']>>
  }
  'mcp:info': { args: Parameters<Api['mcpInfo']>; result: Awaited<ReturnType<Api['mcpInfo']>> }
  'update:check': {
    args: Parameters<Api['checkUpdate']>
    result: Awaited<ReturnType<Api['checkUpdate']>>
  }
  'update:state': {
    args: Parameters<Api['updateState']>
    result: Awaited<ReturnType<Api['updateState']>>
  }
  'update:download': {
    args: Parameters<Api['downloadUpdate']>
    result: Awaited<ReturnType<Api['downloadUpdate']>>
  }
  'update:install': {
    args: Parameters<Api['installUpdate']>
    result: Awaited<ReturnType<Api['installUpdate']>>
  }
  'update:open': {
    args: Parameters<Api['openUpdatePage']>
    result: Awaited<ReturnType<Api['openUpdatePage']>>
  }
  'web:open': {
    args: Parameters<Api['openWebUrl']>
    result: Awaited<ReturnType<Api['openWebUrl']>>
  }
}

export interface RendererMessages {
  'desktop:state': Parameters<Api['publishDesktop']>
  'desktop:reply': Parameters<Api['replyDesktop']>
  'desktop:cancel-frontend': Parameters<Api['cancelFrontend']>
}

export interface AppEvents {
  'community:image-prompt': CommunityImageResult
  'canvas:command': CanvasCommandRequest
  'canvas:command-cancel': string
  'canvas:close-request': CanvasCloseRequest
  'canvas:context-request': CanvasContextRequest
  'confirmations:changed': ConfirmationRequest[]
  'desktop:command': DesktopCommand
  'desktop:frontend-cancel': string
  'gallery:changed': null
  'skills:changed': null
  'settings:changed': Settings
  'favorites:changed': null
  'snippets:changed': null
  'tasks:changed': TaskSnapshot
  'agents:changed': PageAgentIdentity[]
  'ai:session-changed': ModelSessionState
  'nai:account-read': NaiAccountReading
  'nai:step': NaiStep
  'update:state': UpdateInfo
  progress: UpdateProgress
  'ai:step': AiStep
  'ai:canvas-stream': CanvasAiStreamEvent
}

export type IpcActions = {
  [TChannel in keyof IpcContract]: (
    ...args: IpcContract[TChannel]['args']
  ) => IpcContract[TChannel]['result'] | Promise<IpcContract[TChannel]['result']>
}
