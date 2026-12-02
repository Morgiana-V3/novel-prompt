import type { CanvasBox, CanvasPoint, CanvasSize } from './session'

type Rect = CanvasPoint & CanvasSize
type Axis = 'x' | 'y'
interface Match {
  offset: number
  at: number
  target: Rect
}

export interface SnapLine {
  x1: number
  y1: number
  x2: number
  y2: number
}

function anchors(start: number, length: number) {
  return [start, start + length / 2, start + length]
}

function matchAxis(
  box: Rect,
  targets: readonly CanvasBox[],
  axis: Axis,
  tolerance: number,
  resize: boolean,
) {
  const side = axis === 'x' ? 'width' : 'height'
  const moving = resize ? [box[axis] + box[side]] : anchors(box[axis], box[side])
  let best: Match | undefined
  let distance = Infinity
  for (const target of targets) {
    const crossDistance =
      axis === 'x'
        ? Math.abs(box.y + box.height / 2 - target.y - target.height / 2)
        : Math.abs(box.x + box.width / 2 - target.x - target.width / 2)
    for (const at of anchors(target[axis], target[side])) {
      for (const value of moving) {
        const offset = at - value
        const gap = Math.abs(offset)
        if (
          gap <= tolerance &&
          (!best ||
            gap < Math.abs(best.offset) ||
            (gap === Math.abs(best.offset) && crossDistance < distance))
        ) {
          best = { at, offset, target }
          distance = crossDistance
        }
      }
    }
  }
  return best
}

function guides(box: Rect, x?: Match, y?: Match) {
  const lines: SnapLine[] = []
  if (x) {
    lines.push({
      x1: x.at,
      x2: x.at,
      y1: Math.min(box.y, x.target.y),
      y2: Math.max(box.y + box.height, x.target.y + x.target.height),
    })
  }
  if (y) {
    lines.push({
      y1: y.at,
      y2: y.at,
      x1: Math.min(box.x, y.target.x),
      x2: Math.max(box.x + box.width, y.target.x + y.target.width),
    })
  }
  return lines
}

export function snapMove(box: Rect, targets: readonly CanvasBox[], zoom: number) {
  const x = matchAxis(box, targets, 'x', 6 / zoom, false)
  const y = matchAxis(box, targets, 'y', 6 / zoom, false)
  const position = { x: box.x + (x?.offset ?? 0), y: box.y + (y?.offset ?? 0) }
  return { position, lines: guides({ ...box, ...position }, x, y) }
}

export function snapResize(
  box: Rect,
  targets: readonly CanvasBox[],
  zoom: number,
  ratio: number,
  minWidth: number,
  maxWidth: number,
) {
  let x = matchAxis(box, targets, 'x', 6 / zoom, true)
  let y = matchAxis(box, targets, 'y', 6 / zoom, true)
  if (x && (box.width + x.offset < minWidth || box.width + x.offset > maxWidth)) {
    x = undefined
  }
  if (y && (box.width + y.offset * ratio < minWidth || box.width + y.offset * ratio > maxWidth)) {
    y = undefined
  }
  // Keep the corner on the original diagonal. Only show lines the final corner reaches.
  if (x && y && Math.abs(x.offset - y.offset * ratio) > 0.000001) {
    if (Math.abs(x.offset) <= Math.abs(y.offset * ratio)) {
      y = undefined
    } else {
      x = undefined
    }
  }
  const width = box.width + (x?.offset ?? (y?.offset ?? 0) * ratio)
  const size = { width, height: width / ratio }
  return { size, lines: guides({ ...box, ...size }, x, y) }
}
