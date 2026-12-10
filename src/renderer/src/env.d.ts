/// <reference types="vite/client" />
import type { Api, CanvasWindowApi, TagsWindowApi } from '../../shared/contracts/api'

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}

declare global {
  interface Window {
    api: Api
    canvasApi: CanvasWindowApi
    tagsApi: TagsWindowApi
  }
}
