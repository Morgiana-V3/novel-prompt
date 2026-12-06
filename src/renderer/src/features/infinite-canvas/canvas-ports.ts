import type { CanvasPoint } from './session'
import type { ScreenRect } from './use-canvas-overlay'

export const PORT_OFFSET = 14
export const PORT_SIDES = ['left', 'right'] as const
export type PortSide = (typeof PORT_SIDES)[number]
const MAGNET_RADIUS = 38
const MAX_PULL = 11

export interface PortPull extends CanvasPoint {
  id: number
  side: PortSide
}

export function portCenter(bounds: ScreenRect, side: PortSide): CanvasPoint {
  const x = side === 'left' ? bounds.left - PORT_OFFSET : bounds.left + bounds.width + PORT_OFFSET
  return { x, y: bounds.top + bounds.height / 2 }
}

export function edgePoint(bounds: ScreenRect, side: PortSide): CanvasPoint {
  const x = side === 'left' ? bounds.left : bounds.left + bounds.width
  return { x, y: bounds.top + bounds.height / 2 }
}

function midpoint(first: CanvasPoint, second: CanvasPoint): CanvasPoint {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 }
}

export function buildCurve(
  start: CanvasPoint,
  startSide: PortSide,
  end: CanvasPoint,
  endSide: PortSide,
  bow = 0,
) {
  const dx = Math.abs(end.x - start.x)
  const dy = Math.abs(end.y - start.y)
  const offset = Math.max(48, Math.min(168, dx * 0.45 + dy * 0.14))
  const first = { x: start.x + (startSide === 'right' ? offset : -offset), y: start.y + bow }
  const last = { x: end.x + (endSide === 'right' ? offset : -offset), y: end.y + bow }

  // 使用 de Casteljau 中点计算标签与浮层锚点，同时保持单一三次贝塞尔路径供流光平滑流动。
  const left = midpoint(start, first)
  const center = midpoint(first, last)
  const right = midpoint(last, end)
  const middleLeft = midpoint(left, center)
  const middleRight = midpoint(center, right)
  const middle = midpoint(middleLeft, middleRight)
  const path = `M ${start.x} ${start.y} C ${first.x} ${first.y}, ${last.x} ${last.y}, ${end.x} ${end.y}`
  return {
    path,
    midX: middle.x,
    midY: middle.y,
    startX: start.x,
    startY: start.y,
    endX: end.x,
    endY: end.y,
  }
}

export function nearestPort(pointer: CanvasPoint, nodes: { id: number; bounds: ScreenRect }[]) {
  let best = MAGNET_RADIUS
  let nearest: PortPull | undefined
  for (const { id, bounds } of nodes) {
    for (const side of PORT_SIDES) {
      const center = portCenter(bounds, side)
      const dx = pointer.x - center.x
      const dy = pointer.y - center.y
      const distance = Math.hypot(dx, dy)
      if (distance >= best) {
        continue
      }
      best = distance
      const t = Math.min(1, (MAGNET_RADIUS - distance) / (MAGNET_RADIUS - MAX_PULL))
      const factor = distance <= MAX_PULL ? 1 : (MAX_PULL / distance) * t * t * (3 - 2 * t)
      nearest = { id, side, x: dx * factor, y: dy * factor }
    }
  }
  return nearest
}
