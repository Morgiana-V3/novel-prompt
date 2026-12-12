import type { CanvasAiEdit } from '../../../shared/canvas-ai'
import type { InpaintDraft } from '../../../shared/prompts/types'
import { proposalWarning, reviewCreationSource, reviewPromptSource } from './prompt-integrity'

const emptyDraft: InpaintDraft = { base: '', negative: '', characters: [] }

/** 只读取本轮用户正文，不从附件、历史对话或模型说明推断必须采用的画师。 */
export function canvasRequestedArtists(message: string) {
  const source = reviewCreationSource(emptyDraft, message)
  return source.names.length ? source : undefined
}

/** 按实际写入顺序组合更新，同一卡拆成几段提交也只比较最终稿。 */
export function reviewCanvasPrompts(
  edit: CanvasAiEdit,
  originals: (InpaintDraft & { id: number })[],
  requested?: ReturnType<typeof canvasRequestedArtists>,
) {
  // 多卡可能在对比不同画师，不能把其中一串套到每张卡。
  const single = edit.createOperations?.filter((card) => card.kind === 'generate').length === 1
  for (const [index, spec] of (edit.createOperations ?? []).entries()) {
    const locked = single && spec.kind === 'generate' ? requested : undefined
    const conflicts = (locked ?? reviewPromptSource(emptyDraft)).compare(
      {
        base: spec.base ?? '',
        negative: spec.negative ?? '',
        characters: spec.characters ?? [],
      },
      !locked,
    )
    if (conflicts.some((item) => item.kind === 'artist')) {
      return '新卡未完整保留本轮指定的画师串。请按消息原文检查拼写、次数、权重和分组。'
    }
    if (conflicts.length) {
      return `新卡 ${index + 1} 的权重需要修正。` + proposalWarning(conflicts)
    }
  }
  const updates = new Map<number, InpaintDraft>()
  const byId = new Map(originals.map((source) => [source.id, source]))
  for (const update of edit.updateOperations ?? []) {
    if (update.base === undefined && update.negative === undefined && !update.characters) {
      continue
    }
    const before = updates.get(update.id) ?? byId.get(update.id)
    if (!before) {
      return `找不到操作卡 #${update.id} 的原稿，请重新读取画布。`
    }
    updates.set(update.id, {
      base: update.base ?? before.base,
      negative: update.negative ?? before.negative,
      characters: update.characters ?? before.characters,
    })
  }
  for (const [id, next] of updates) {
    const before = byId.get(id)!
    const blank = !before.base.trim() && !before.negative.trim() && !before.characters.length
    const locked = blank && updates.size === 1 ? requested : undefined
    const source = locked ?? reviewPromptSource(before)
    const conflicts = source.compare(next, blank && !locked)
    if (conflicts.length) {
      const issue = conflicts.some((item) => item.kind === 'artist')
        ? '如需试画师组合，请新建对照卡或在原卡手动修改。'
        : '请先修正新增的权重问题。'
      const details = new Set(conflicts.map(({ label, reason }) => label + '：' + reason))
      return `操作卡 #${id} 已保留原稿。` + [...details].join('；') + '。' + issue
    }
  }
  return ''
}
