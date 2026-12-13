import type { SkillDiffFile, SkillHunk } from '../../../shared/skills/merge'

/** 每次只对当前内置文件做行对齐。先剔除相同首尾，矩阵最多约 4 MB。
 * 超长个人稿按双方唯一的相同行二分，完全无共同锚点时才展示整个待确认块。 */
function changedRanges(
  mine: string[],
  builtin: string[],
  emit: (a: number, b: number, c: number, d: number) => void,
) {
  const maxCells = 1_500_000
  function align(a: number, b: number, c: number, d: number) {
    while (a < b && c < d && mine[a] === builtin[c]) {
      a++
      c++
    }
    while (a < b && c < d && mine[b - 1] === builtin[d - 1]) {
      b--
      d--
    }
    if (a === b && c === d) {
      return
    }
    if (a === b || c === d) {
      return emit(a, b, c, d)
    }
    const rows = b - a + 1
    const cols = d - c + 1
    if (rows * cols > maxCells) {
      const unique = new Map<string, number>()
      for (let index = c; index < d; index++) {
        const line = builtin[index]
        if (line.trim()) {
          unique.set(line, unique.has(line) ? -1 : index)
        }
      }
      const anchors = new Map<string, number>()
      for (let index = a; index < b; index++) {
        const line = mine[index]
        if (unique.has(line)) {
          anchors.set(line, anchors.has(line) ? -1 : index)
        }
      }
      let left = -1
      let right = -1
      let distance = Infinity
      for (const [line, at] of anchors) {
        const match = unique.get(line)!
        if (at < 0 || match < 0) {
          continue
        }
        const score = Math.abs((match - c) / (d - c) - 0.5) + Math.abs((at - a) / (b - a) - 0.5)
        if (score < distance) {
          left = at
          right = match
          distance = score
        }
      }
      if (left < 0) {
        return emit(a, b, c, d)
      }
      align(a, left, c, right)
      align(left + 1, b, right + 1, d)
      return
    }
    const scores = new Uint16Array(rows * cols)
    for (let row = rows - 2; row >= 0; row--) {
      for (let col = cols - 2; col >= 0; col--) {
        const at = row * cols + col
        scores[at] =
          mine[a + row] === builtin[c + col]
            ? 1 + scores[at + cols + 1]
            : Math.max(scores[at + 1], scores[at + cols])
      }
    }
    let row = 0
    let col = 0
    let firstMine = a
    let firstBuiltin = c
    while (a + row < b && c + col < d) {
      if (mine[a + row] === builtin[c + col]) {
        if (firstMine < a + row || firstBuiltin < c + col) {
          emit(firstMine, a + row, firstBuiltin, c + col)
        }
        firstMine = a + ++row
        firstBuiltin = c + ++col
      } else if (scores[(row + 1) * cols + col] >= scores[row * cols + col + 1]) {
        row++
      } else {
        col++
      }
    }
    if (firstMine < b || firstBuiltin < d) {
      emit(firstMine, b, firstBuiltin, d)
    }
  }
  align(0, mine.length, 0, builtin.length)
}

function lines(text?: string) {
  if (!text) {
    return []
  }
  // 对异常大的参考文件不构造海量行对象。此时以整份文件为一个选择。
  return text.length > 1_000_000 ? [text.replace(/\r\n/g, '\n')] : text.split(/\r?\n/)
}

/** 将同一标题下连续新增的规则拆开。表格、示例代码、跨章节和引用块保持完整。 */
function insertedRules(lines: string[], start: number, end: number) {
  if (end - start < 2 || end - start > 200) {
    return
  }
  let bodyStart = start
  while (bodyStart < end && !lines[bodyStart].trim()) {
    bodyStart++
  }
  if (/^#{1,6}\s/.test(lines[bodyStart] ?? '')) {
    bodyStart++
    while (bodyStart < end && !lines[bodyStart].trim()) {
      bodyStart++
    }
  }
  let bodyEnd = end
  while (bodyEnd > bodyStart && !lines[bodyEnd - 1].trim()) {
    bodyEnd--
  }
  const points = [bodyStart]
  for (let index = bodyStart; index < bodyEnd; index++) {
    const line = lines[index]
    if (/^\s*(?:```|~~~|\||>|#{1,6}\s)/.test(line)) {
      return
    }
    if (
      index > bodyStart &&
      (/^[-+*]\s/.test(line) || (!lines[index - 1].trim() && /^\S/.test(line)))
    ) {
      points.push(index)
    }
  }
  if (points.length > 1) {
    return { points, group: { start, bodyStart, bodyEnd, end } }
  }
}

export function diffSkillFile(
  index: number,
  path: string,
  personalText: string | undefined,
  builtinText: string,
): SkillDiffFile {
  const mine = lines(personalText)
  const builtin = lines(builtinText)
  const hunks: SkillHunk[] = []
  const push = (
    from: number,
    to: number,
    start: number,
    end: number,
    group?: SkillHunk['group'],
  ) => {
    let section = ''
    for (let line = Math.min(start, builtin.length - 1); line >= 0; line--) {
      const heading = /^#{1,6}\s+(.+)/.exec(builtin[line])
      if (heading) {
        section = heading[1].slice(0, 100)
        break
      }
    }
    hunks.push({
      id: 'f' + index + '-h' + hunks.length,
      mine: from,
      mineEnd: to,
      builtin: start,
      builtinEnd: end,
      section,
      group,
    })
  }
  if (personalText === undefined) {
    push(0, 0, 0, builtin.length)
  } else {
    changedRanges(mine, builtin, (from, to, start, end) => {
      const split = from === to ? insertedRules(builtin, start, end) : undefined
      if (split) {
        split.points.forEach((line, part) =>
          push(from, to, line, split.points[part + 1] ?? split.group.bodyEnd, split.group),
        )
        return
      }
      // 相邻等长的多条规则可逐行选择，不强迫用户一次替换整组。
      if (to - from === end - start && to - from > 1 && to - from <= 60) {
        for (let offset = 0; offset < to - from; offset++) {
          push(from + offset, from + offset + 1, start + offset, start + offset + 1)
        }
      } else {
        push(from, to, start, end)
      }
    })
  }
  return { path, added: personalText === undefined, mine, builtin, hunks }
}
