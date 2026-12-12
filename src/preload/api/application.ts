import type { ModelSessionState } from '../../shared/prompts/model-session'
import type { CanvasWindowAction, CommunityImageResult } from '../../shared/contracts/api'
import type { ConfirmationRequest } from '../../shared/contracts/confirmation'
import type { McpInfo } from '../../shared/contracts/mcp'
import type {
  AiConnectionConfig,
  AiModelsResult,
  Settings,
  VisionTestResult,
} from '../../shared/settings/types'
import type { VisionProvider } from '../../shared/settings/vision'
import type { UpdateProgress } from '../../shared/tags/types'
import type { AiStep, NaiStep, TaskSnapshot } from '../../shared/tasks/model'
import type { UpdateInfo } from '../../shared/updates/types'
import type { PageAgentIdentity } from '../../shared/workspace/model'
import { invoke, on } from './bridge'

import type { SnippetInput } from '../../shared/prompts/snippets'

export const applicationApi = {
  onCommunityImage: (cb: (result: CommunityImageResult) => void) =>
    on('community:image-prompt', cb),
  replyConfirmation: (id: string, approved: boolean) => invoke('confirmations:reply', id, approved),
  onConfirmations: (cb: (requests: ConfirmationRequest[]) => void) =>
    on('confirmations:changed', cb),
  statisticsGet: () => invoke('statistics:get'),
  statisticsClear: () => invoke('statistics:clear'),
  storageInfo: () => invoke('storage:info'),
  storageChoose: () => invoke('storage:choose'),
  storageSchedule: (path: string) => invoke('storage:schedule', path),
  storageCancel: () => invoke('storage:cancel'),
  storageOpen: () => invoke('storage:open'),
  snippetsList: () => invoke('snippets:list'),
  snippetsSave: (input: SnippetInput) => invoke('snippets:save', input),
  snippetsDelete: (id: string) => invoke('snippets:delete', id),
  onGalleryChanged: (cb: () => void) => on('gallery:changed', cb),
  onSkillsChanged: (cb: () => void) => on('skills:changed', cb),
  onSettingsChanged: (cb: (settings: Settings) => void) => on('settings:changed', cb),
  onFavoritesChanged: (cb: () => void) => on('favorites:changed', cb),
  onSnippetsChanged: (cb: () => void) => on('snippets:changed', cb),
  onTasks: (cb: (snapshot: TaskSnapshot) => void) => on('tasks:changed', cb),
  onAgentConnections: (cb: (agents: PageAgentIdentity[]) => void) => on('agents:changed', cb),
  windowAction: (action: CanvasWindowAction) => invoke('window:main-action', action),
  openCanvasWindow: () => invoke('window:open-canvas'),
  openTagsWindow: () => invoke('window:open-tags'),
  setImagePreviewActive: (active: boolean): Promise<void> => invoke('window:image-preview', active),
  cancelTask: (): Promise<void> => invoke('task:cancel'),
  getModelSession: () => invoke('ai:session-state'),
  restoreModelProvider: (revision: number) => invoke('ai:session-restore', revision),
  onModelSessionChanged: (cb: (state: ModelSessionState) => void) => on('ai:session-changed', cb),
  getSettings: (): Promise<Settings> => invoke('settings:get'),
  saveSettings: (patch: Partial<Settings>): Promise<Settings> => invoke('settings:save', patch),
  selectAiProfile: (id: string): Promise<Settings> => invoke('settings:select-ai-profile', id),
  aiVisionTest: (provider: VisionProvider): Promise<VisionTestResult> =>
    invoke('ai:vision-test', provider),
  aiTestConnection: (config: AiConnectionConfig) => invoke('ai:test-connection', config),
  aiListModels: (provider: { baseUrl: string; apiKey: string }): Promise<AiModelsResult> =>
    invoke('ai:list-models', provider),
  cancelInpaintPlan: (): Promise<void> => invoke('ai:inpaint-plan-cancel'),
  copy: (text: string): Promise<void> => invoke('clipboard:write', text),
  readClipboard: (): Promise<string> => invoke('clipboard:read'),
  onNaiStep: (kind: NaiStep['kind'], cb: (text: string) => void) =>
    on('nai:step', (event) => {
      if (event.kind === kind) {
        cb(event.step)
      }
    }),
  mcpInfo: (): Promise<McpInfo> => invoke('mcp:info'),
  checkUpdate: (force?: boolean): Promise<UpdateInfo> => invoke('update:check', force),
  updateState: (): Promise<UpdateInfo> => invoke('update:state'),
  onUpdate: (cb: (info: UpdateInfo) => void) => on('update:state', cb),
  downloadUpdate: (): Promise<void> => invoke('update:download'),
  installUpdate: (): Promise<void> => invoke('update:install'),
  openUpdatePage: (url: string): Promise<void> => invoke('update:open', url),
  openWebUrl: (url: string): Promise<void> => invoke('web:open', url),
  onProgress: (cb: (progress: UpdateProgress) => void) => on('progress', cb),
  onAiStep: (kind: AiStep['kind'], cb: (text: string) => void) =>
    on('ai:step', (event) => {
      if (event.kind === kind) {
        cb(event.step)
      }
    }),
}
