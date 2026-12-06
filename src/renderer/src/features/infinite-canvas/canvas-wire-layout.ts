import type { CanvasWireRole } from './operations'
import type { CanvasBox, CanvasImage, CanvasOperation, CanvasPoint } from './session'
import type { PortSide } from './canvas-ports'

export interface WorkflowConnection {
  id: string
  node: CanvasOperation
  image: CanvasImage
  label: string
  role: CanvasWireRole | 'output'
}

export function publicReferenceBadges(connections: WorkflowConnection[]) {
  const cardsByImage = new Map<number, Set<number>>()
  const inputsByCard = new Map<number, Set<number>>()
  const references = connections.filter((edge) => edge.role === 'precise' || edge.role === 'vibe')

  for (const { node, image, role } of connections) {
    if (role !== 'output' && image.operationId !== undefined) {
      const producers = inputsByCard.get(node.id) ?? new Set<number>()
      producers.add(image.operationId)
      inputsByCard.set(node.id, producers)
    }
  }
  for (const { node, image } of references) {
    const cards = cardsByImage.get(image.id) ?? new Set<number>()
    cards.add(node.id)
    cardsByImage.set(image.id, cards)
  }

  // 从产出卡沿输入回溯，识别直接回引以及取自下游的结果图。
  function closesLoop(consumer: number, producer?: number) {
    const pending = producer === undefined ? [] : [producer]
    const visited = new Set<number>()
    while (pending.length) {
      const card = pending.pop()!
      if (card === consumer) {
        return true
      }
      if (!visited.has(card)) {
        visited.add(card)
        for (const input of inputsByCard.get(card) ?? []) {
          pending.push(input)
        }
      }
    }
    return false
  }

  const byCard = new Map<number, WorkflowConnection[]>()
  const ids = new Set<string>()
  for (const edge of references) {
    if (
      (cardsByImage.get(edge.image.id)?.size ?? 0) < 2 &&
      !closesLoop(edge.node.id, edge.image.operationId)
    ) {
      continue
    }
    ids.add(edge.id)
    const badges = byCard.get(edge.node.id) ?? []
    badges.push(edge)
    byCard.set(edge.node.id, badges)
  }
  return { byCard, ids }
}

interface ViewportSize {
  width: number
  height: number
}

export function visiblePort(x: number, y: number, size: ViewportSize) {
  return x >= 0 && x <= size.width && y >= 0 && y <= size.height
}

export const LONG_WIRE_PX = 900

export interface JumpStub {
  edge: WorkflowConnection
  target: CanvasBox
  label: string
}

export interface JumpPort extends CanvasPoint {
  key: string
  owner: CanvasBox
  side: PortSide
  stubs: JumpStub[]
}

export function appendJumpStub(
  ports: Map<string, JumpPort>,
  owner: CanvasBox,
  side: PortSide,
  x: number,
  y: number,
  stub: JumpStub,
) {
  const key = `${owner.id}:${side}`
  const port = ports.get(key) ?? { key, owner, side, x, y, stubs: [] }
  port.stubs.push(stub)
  ports.set(key, port)
}

export function jumpPortStyle(port: JumpPort, size: ViewportSize, zoom: number) {
  const width = 72
  const gap = 30
  const height = Math.min(port.stubs.length, 4) * 24
  const idealX = port.side === 'right' ? port.x + gap : port.x - gap - width
  let centerY = port.y
  if (idealX < 0 || idealX + width > size.width) {
    // 端口贴着窗口边缘时，沿卡片上沿或下沿放置，避免遮住正文。
    const halfHeight = (port.owner.height * zoom) / 2
    centerY = port.y + halfHeight + height / 2 + 6
    if (centerY + height / 2 > size.height) {
      centerY = port.y - halfHeight - height / 2 - 24
    }
  }
  return {
    left: Math.max(0, Math.min(idealX, size.width - width)) + 'px',
    top: Math.max(0, Math.min(centerY - height / 2, size.height - height)) + 'px',
    width: width + 'px',
    maxHeight: height + 'px',
  }
}
