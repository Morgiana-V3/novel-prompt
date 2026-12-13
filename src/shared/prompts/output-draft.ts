import type { InpaintDraft } from './types'

/** 比对可编辑的提示词。角色 ID 用于绑定，不能代替文字、角色顺序和位置。 */
export function changedPromptFields(current: InpaintDraft, generated: InpaintDraft): string[] {
  const changed: string[] = []
  if (current.base !== generated.base) {
    changed.push('主提示词')
  }
  if (current.negative !== generated.negative) {
    changed.push('负面提示词')
  }
  const charactersChanged =
    current.characters.length !== generated.characters.length ||
    current.characters.some((character, index) => {
      const prior = generated.characters[index]
      return (
        character.prompt !== prior.prompt ||
        (character.negative ?? '') !== (prior.negative ?? '') ||
        (character.position ?? '') !== (prior.position ?? '')
      )
    })
  if (charactersChanged) {
    changed.push('角色')
  }
  return changed
}
