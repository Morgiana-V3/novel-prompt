import type { AiCharacter } from '../prompts/types'
import { parsePosition } from './presets'

export function characterCaptions(chars: AiCharacter[]) {
  const list = chars.filter((character) => character.prompt?.trim())
  const parsed = list.map((character) => parsePosition(character.position))
  const useCoords = parsed.some(Boolean)
  // 有任意角色指定了位置就启用坐标，没写位置的角色按顺序从左到右均匀排开
  const centers = parsed.map(
    (position, i) => position ?? { x: Math.round(((i + 1) / (list.length + 1)) * 10) / 10, y: 0.5 },
  )
  return {
    list,
    useCoords,
    positive: list.map((character, i) => ({
      char_caption: character.prompt.trim(),
      centers: [centers[i]],
    })),
    negative: list.map((character, i) => ({
      char_caption: character.negative?.trim() ?? '',
      centers: [centers[i]],
    })),
  }
}
