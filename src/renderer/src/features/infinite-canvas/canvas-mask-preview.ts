import {
  CANVAS_MASK_PREVIEW_EDGE,
  type CanvasAiMaskPreview,
  type CanvasAiNodeReference,
} from '@shared/canvas-ai'
import type { CanvasSession, CanvasStroke } from './session'

export function renderCanvasMask(strokes: CanvasStroke[], width: number, height: number) {
  const mask = document.createElement('canvas')
  mask.width = width
  mask.height = height
  const ctx = mask.getContext('2d')!
  ctx.fillStyle = 'black'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = 'white'
  ctx.strokeStyle = 'white'
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const stroke of strokes) {
    const first = stroke.points[0]
    if (!first) {
      continue
    }
    const radius = stroke.radius * Math.min(width, height)
    ctx.beginPath()
    ctx.arc(first.x * width, first.y * height, radius, 0, 2 * Math.PI)
    ctx.fill()
    ctx.beginPath()
    ctx.lineWidth = 2 * radius
    ctx.moveTo(first.x * width, first.y * height)
    for (const point of stroke.points.slice(1)) {
      ctx.lineTo(point.x * width, point.y * height)
    }
    ctx.stroke()
  }
  return mask.toDataURL('image/png').split(',')[1]
}

export function canvasMaskPreviews(
  session: CanvasSession,
  references: CanvasAiNodeReference[],
  size: 'preview' | 'source' = 'preview',
) {
  const previews: CanvasAiMaskPreview[] = []
  for (const { id, sourceId } of references) {
    if (sourceId === undefined || previews.some((preview) => preview.operationId === id)) {
      continue
    }
    const card = session.operations.find((node) => node.id === id)
    if (card?.kind !== 'inpaint' || card.sourceId !== sourceId || !card.strokes.length) {
      continue
    }
    const asset = session.images.find((image) => image.id === sourceId)?.asset
    if (!asset?.width || !asset.height) {
      continue
    }
    if (
      size === 'source' &&
      (asset.width * asset.height > 4 * 1024 * 1024 || asset.width % 64 || asset.height % 64)
    ) {
      throw new Error('原尺寸重绘遮罩要求底图宽高均为 64 的倍数且不超过 4194304 像素')
    }
    const ratio =
      size === 'source'
        ? 1
        : Math.min(1, CANVAS_MASK_PREVIEW_EDGE / Math.max(asset.width, asset.height))
    const width = Math.max(1, Math.round(asset.width * ratio))
    const height = Math.max(1, Math.round(asset.height * ratio))
    previews.push({ operationId: id, sourceId, png: renderCanvasMask(card.strokes, width, height) })
  }
  return previews
}
