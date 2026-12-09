import type { NaiGenRequest, NaiVersion } from './generation/types'

export const CANVAS_TOOLS = {
  generate: '文生图',
  img2img: '图生图',
  inpaint: '局部重绘',
  outpaint: '扩图',
  enhance: '增强',
  upscale: '放大 2×',
} as const

export type CanvasTool = keyof typeof CANVAS_TOOLS

export function isGenerateKind(kind: CanvasTool): boolean {
  return kind === 'generate' || kind === 'img2img'
}

export function defaultCanvasVersion(kind: CanvasTool): NaiVersion {
  return isGenerateKind(kind) ? 'v5' : 'v4.5'
}

export interface CanvasStroke {
  radius: number
  points: CanvasPoint[]
}
export interface CanvasBox extends CanvasPoint, CanvasSize {
  id: number
}
export type CanvasOutputMode = 'inline' | 'branch'

export interface CanvasOperationOutput {
  id: string
  asset: CanvasGalleryAsset
  label: string
  workspaceId?: string
  versionId?: string
  createdAt: number
}

export interface CanvasOperation extends CanvasBox {
  kind: CanvasTool
  label?: string
  sourceId: number | null
  referenceBindings?: { role: 'precise' | 'vibe'; imageName: string; imageId: number }[]
  saveToGallery?: boolean
  outputMode?: CanvasOutputMode
  outputs?: CanvasOperationOutput[]
  activeOutputId?: string
  lastRun?: { workspaceId: string; message: string }
  request: NaiGenRequest
  strength: number
  noise: number
  scale: 1 | 1.5
  margins: { left: number; right: number; top: number; bottom: number }
  strokes: CanvasStroke[]
}
export interface CanvasPoint {
  x: number
  y: number
}

export interface CanvasSize {
  width: number
  height: number
}

export interface CanvasGalleryAsset {
  kind: 'gallery'
  name: string
  label?: string
  modifiedAt?: number
  width?: number
  height?: number
}

export interface CanvasFavoriteAsset {
  kind: 'favorite'
  favoriteId: string
  label: string
  width?: number
  height?: number
}

export type CanvasAsset = CanvasGalleryAsset | CanvasFavoriteAsset

export interface CanvasImage extends CanvasPoint, CanvasSize {
  id: number
  asset: CanvasAsset
  operationId?: number
  workspaceId?: string
  versionId?: string
}

export const MAX_CANVAS_ZOOM = 4
export const MIN_CANVAS_ZOOM = 1 / MAX_CANVAS_ZOOM

export interface CanvasCamera extends CanvasPoint {
  zoom: number
}

// Project and recovery readers call this before strict session validation.
export function normalizeStoredCanvasCamera(camera: CanvasCamera | undefined) {
  if (!camera || ![camera.x, camera.y, camera.zoom].every(Number.isFinite) || camera.zoom <= 0) {
    return
  }
  const originalZoom = camera.zoom
  const zoom = Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, originalZoom))
  if (zoom === originalZoom) {
    return
  }

  const ratio = zoom / originalZoom
  const limit = Number.MAX_VALUE * Math.min(zoom, 1)
  function rescale(offset: number) {
    // A subnormal stored zoom can overflow the ratio even when the world center is small.
    const scaled = Number.isFinite(ratio) ? offset * ratio : (offset / originalZoom) * zoom
    return Math.max(-limit, Math.min(limit, scaled))
  }
  camera.x = rescale(camera.x)
  camera.y = rescale(camera.y)
  camera.zoom = zoom
}

export interface CanvasSession {
  operations: CanvasOperation[]
  images: CanvasImage[]
  selectedId: number | null
  camera: CanvasCamera
  nextImageId: number
}

export function createCanvasSession(): CanvasSession {
  return {
    operations: [],
    images: [],
    selectedId: null,
    camera: { x: 0, y: 0, zoom: 1 },
    nextImageId: 1,
  }
}
