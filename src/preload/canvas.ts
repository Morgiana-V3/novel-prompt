import { contextBridge } from 'electron'
import type { CanvasWindowApi } from '../shared/contracts/api'
import { applicationApi } from './api/application'
import { invoke, on } from './api/bridge'
import { generationApi } from './api/generation'
import { imagesApi } from './api/images'
import { promptsApi } from './api/prompts'
import { tagsApi } from './api/tags'
import { workspaceApi } from './api/workspace'

const sharedApi = {
  copy: applicationApi.copy,
  getSettings: applicationApi.getSettings,
  getModelSession: applicationApi.getModelSession,
  onModelSessionChanged: applicationApi.onModelSessionChanged,
  restoreModelProvider: applicationApi.restoreModelProvider,
  selectAiProfile: applicationApi.selectAiProfile,
  onSettingsChanged: applicationApi.onSettingsChanged,
  naiImportReference: (source: Uint8Array | string) => invoke('nai:import-reference', source),
  naiList: () => invoke('nai:list'),
  naiSubscription: generationApi.naiSubscription,
  onNaiAccountRead: generationApi.onNaiAccountRead,
  naiVibeStatuses: imagesApi.naiVibeStatuses,
  naiVibeEncode: imagesApi.naiVibeEncode,
  naiVibeReset: imagesApi.naiVibeReset,
  onAiStep: applicationApi.onAiStep,
  onSnippetsChanged: applicationApi.onSnippetsChanged,
  onTasks: applicationApi.onTasks,
  openWebUrl: applicationApi.openWebUrl,
  optimize: promptsApi.optimize,
  preview: promptsApi.preview,
  snippetsDelete: applicationApi.snippetsDelete,
  snippetsList: applicationApi.snippetsList,
  snippetsSave: applicationApi.snippetsSave,
  tagComplete: tagsApi.tagComplete,
  tasksCancel: (id: string) => invoke('tasks:cancel', id),
}

const canvasApi: CanvasWindowApi = {
  ...sharedApi,
  onNaiStep: applicationApi.onNaiStep,
  onSkillsChanged: applicationApi.onSkillsChanged,
  skillsList: () => invoke('skills:list'),
  pagesCreate: (image, params, model, draft, source, ticket) =>
    ticket !== undefined
      ? invoke('canvas:agent-create', ticket, image, params, model, draft, source)
      : workspaceApi.pagesCreate(image, params, model, draft, source),
  pagesEdit: workspaceApi.pagesEdit,
  pagesGenerate: (id, revision, execution, ticket) =>
    ticket !== undefined
      ? invoke('canvas:agent-generate', ticket, id, revision, execution)
      : workspaceApi.pagesGenerate(id, revision, execution),
  pagesImageTool: (id, revision, tool, ticket) =>
    ticket !== undefined
      ? invoke('canvas:agent-image-tool', ticket, id, revision, tool)
      : workspaceApi.pagesImageTool(id, revision, tool),
  naiRecipe: (name) => invoke('nai:recipe', name),
  imagesImport: imagesApi.imagesImport,
  onCanvasCommand: (callback) => on('canvas:command', callback),
  onCanvasCommandCancel: (callback) => on('canvas:command-cancel', callback),
  checkCanvasCommand: (ticket) => invoke('canvas:command-check', ticket),
  replyCanvasCommand: (requestId, reply) => invoke('canvas:command-reply', requestId, reply),
  onContextRequest: (callback) => on('canvas:context-request', callback),
  replyContext: (requestId, reply) => invoke('canvas:context-reply', requestId, reply),
  saveCanvasSession: (session) => invoke('canvas:session-save', session),
  restoreCanvasSession: (unreadableChats) => invoke('canvas:session-restore', unreadableChats),
  openProject: (tab) => invoke('canvas:project-open', tab),
  closeProject: (tab) => invoke('canvas:project-close', tab),
  saveProject: (tab, title, session, saveAs) =>
    invoke('canvas:project-save', tab, title, session, saveAs),
  favoriteImage: (id) => invoke('canvas:favorite-image', id),
  reviewCanvasPrompts: (edit, originals) => invoke('canvas:review-prompts', edit, originals),
  canvasOutputDraft: (workspaceId, versionId, imageName) =>
    invoke('canvas:output-draft', workspaceId, versionId, imageName),
  askCanvasAi: (req, ticket) =>
    ticket !== undefined ? invoke('canvas:agent-ask', ticket, req) : invoke('ai:canvas-ask', req),
  compactCanvasAi: (req, ticket) =>
    ticket !== undefined
      ? invoke('canvas:agent-compact', ticket, req)
      : invoke('ai:canvas-compact', req),
  onCanvasAiStream: (callback) => on('ai:canvas-stream', callback),
  collectionsList: () => invoke('collections:list'),
  naiCopyImage: (name) => invoke('nai:copyImage', name),
  naiReadImage: (name) => invoke('nai:readImage', name),
  naiReveal: (name) => invoke('nai:reveal', name),
  naiSaveAs: (name) => invoke('nai:saveAs', name),
  onConfirmations: applicationApi.onConfirmations,
  replyConfirmation: (id, approved) => invoke('confirmations:reply', id, approved),
  recipesList: () => invoke('recipes:list'),
  onGalleryChanged: applicationApi.onGalleryChanged,
  onFavoritesChanged: applicationApi.onFavoritesChanged,
  focusClassicWindow: () => invoke('window:focus-classic'),
  openTagsWindow: applicationApi.openTagsWindow,
  onCloseRequest: (callback) => on('canvas:close-request', callback),
  notifyCloseReady: () => invoke('canvas:close-ready'),
  finishCloseRequest: (requestId, approved) => invoke('canvas:close-decision', requestId, approved),
  canvasWindowAction: (action) => invoke('window:canvas-action', action),
}

contextBridge.exposeInMainWorld('canvasApi', canvasApi)
// Shared prompt, snippet, and reference editors use this subset of the classic API.
contextBridge.exposeInMainWorld('api', sharedApi)
