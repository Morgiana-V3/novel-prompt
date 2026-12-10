import { contextBridge } from 'electron'
import type { TagsWindowApi } from '../shared/contracts/api'
import { applicationApi } from './api/application'
import { invoke } from './api/bridge'
import { tagsApi } from './api/tags'

const sharedTagApi = {
  dbStatus: tagsApi.dbStatus,
  search: tagsApi.search,
  setZh: tagsApi.setZh,
  copy: applicationApi.copy,
}

const tagsWindowApi: TagsWindowApi = {
  ...sharedTagApi,
  focusClassicWindow: () => invoke('window:focus-classic'),
  tagsWindowAction: (action) => invoke('window:tags-action', action),
  setTagsWindowPinned: (pinned) => invoke('window:tags-pin', pinned),
}

contextBridge.exposeInMainWorld('tagsApi', tagsWindowApi)
// Shared TagSearchPanel and TagCard reuse this minimal subset of the classic API.
contextBridge.exposeInMainWorld('api', sharedTagApi)
