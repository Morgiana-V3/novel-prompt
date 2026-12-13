import type { CanvasBox, CanvasOperation, CanvasSession } from './session'
export function freePosition(session: CanvasSession, box: Omit<CanvasBox, 'id'> & { id?: number }) {
  let x = box.x
  const row = [...session.operations, ...session.images]
    .filter((other) => other.id !== box.id)
    .filter((other) => other.y < box.y + box.height + 24 && other.y + other.height + 24 > box.y)
    .sort((a, b) => a.x - b.x)
  for (const other of row) {
    if (x + box.width + 24 <= other.x) {
      break
    }
    if (x < other.x + other.width + 24) {
      x = other.x + other.width + 36
    }
  }
  return x
}

export function inlineOutputHeight(width: number, asset: { width: number; height: number }) {
  return Math.max(80, Math.round((width * asset.height) / asset.width))
}

// 只处理独立的文生图卡。素材、工作流和参考图连线具有空间含义，不能按网格打散。
export function canArrangeCards(session: CanvasSession) {
  return (
    !session.images.length &&
    session.operations.length > 1 &&
    session.operations.every(
      (node) =>
        node.kind === 'generate' &&
        node.sourceId === null &&
        !node.request.params.preciseReferences?.length &&
        !node.request.params.vibeReferences?.length,
    )
  )
}

/** 按固定种子归组，随机种子各自独立。只算位置，不移动、缩放或重排原节点数组。 */
export function comparisonLayout(cards: CanvasOperation[], width: number, height: number) {
  const groups = new Map<string, CanvasOperation[]>()
  let left = Infinity
  let top = Infinity
  for (const card of cards) {
    const key = String(card.request.params.seed ?? `id-${card.id}`)
    const group = groups.get(key) ?? []
    group.push(card)
    groups.set(key, group)
    left = Math.min(left, card.x)
    top = Math.min(top, card.y)
  }
  const ordered = [...groups.values()].flat()
  const areaWidth = Math.max(width - 128, width * 0.6)
  const areaHeight = Math.max(height - 112, height * 0.6)
  const gap = 40
  const heading = 32
  function measure(columns: number) {
    let y = 0
    let totalWidth = 0
    let split = 0
    const positions = []
    for (let start = 0; start < ordered.length; start += columns) {
      const first = ordered[start]
      const seed = first.request.params.seed
      if (
        start &&
        seed !== undefined &&
        seed !== null &&
        ordered[start - 1].request.params.seed === seed
      ) {
        split++
      }
      let x = 0
      let rowHeight = 0
      for (const card of ordered.slice(start, start + columns)) {
        positions.push({ card, x: left + x, y: top + y })
        // 竖幅首张出图后卡片会增高，提前为结果留位。
        const params = card.request.params
        rowHeight = Math.max(
          rowHeight,
          card.height,
          params.width && params.height ? inlineOutputHeight(card.width, params) : 0,
        )
        x += card.width + gap
      }
      totalWidth = Math.max(totalWidth, x - gap)
      y += rowHeight + gap + heading
    }
    const zoom = Math.min(areaWidth / totalWidth, areaHeight / (y - gap))
    // 接近同样清晰时，优先保持同种对照在一行内。
    return { positions, score: zoom / (1 + Math.min(split, 3) * 0.08) }
  }
  let best = measure(1)
  // 覆盖一般画幅的候选行列数，避免对大型项目做全量平方扫描。
  const limit = Math.min(cards.length, Math.max(8, Math.ceil(3 * Math.sqrt(cards.length))))
  for (let columns = 2; columns <= limit; columns++) {
    const candidate = measure(columns)
    if (candidate.score > best.score) {
      best = candidate
    }
  }
  return best.positions
}
