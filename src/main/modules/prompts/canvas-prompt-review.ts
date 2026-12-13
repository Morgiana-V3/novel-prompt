import type { CanvasAiEdit } from '../../../shared/canvas-ai'
import type { InpaintDraft } from '../../../shared/prompts/types'
import { proposalWarning, reviewCreationSource, reviewPromptSource } from './prompt-integrity'

const emptyDraft: InpaintDraft = { base: '', negative: '', characters: [] }

/** 多幅图默认可以各用不同画师。只为明确要求全部沿用的单组原文开启逐卡检查。 */
function ambiguousMix(message: string) {
  const labels = message.match(
    /(?:画师(?:串|组(?:合)?|标签)?|artist (?:mix|tags?|string)|artists)\s*[:：]/gi,
  )
  return (
    (labels?.length ?? 0) > 1 ||
    /(?:除了|除外|例外|另一张|不同画师|各用不同|不要共用|不共用|\b(?:except|different artists?)\b)/iu.test(
      message,
    )
  )
}

// 只处理意图判断用的副本。否定修改意味着保留，禁止执行则与画师的取舍无关。
// 原始画师组始终从用户的原文提取，不从这些归一化的字句中提取。
function artistIntent(message: string) {
  return (
    message
      .replace(
        /(?:不要|不用|别|不许|请勿|不能|禁止|不准|不得|勿|不)(?:擅自|再)?(?:修改|改变|更改|改动|调整|打乱|重排|改|动|换|删掉|删除)(?=(?:掉|任何|原有|原来的|这组|上轮|上一条|刚才的)?(?:画师|名字|名称|顺序|次序|权重|空格|换行|标点)|[。！？，,；;\r\n]|$)/gu,
        '原样保留',
      )
      // “不要额外收费”“不要改人物”不能否定另一分句的画师要求。只看相关分句，
      // 保留原标点，防止把不相邻的词拼成新的指示。费用、画幅等限制仍在模型原文中。
      .split(/(?<=[，,。！？；;\r\n])/u)
      .filter((part) =>
        /画师|权重|次序|顺序|名字|改名|保留原串|原样|沿用|共用|照抄|照搬|统一用|每一?[张幅]都|另一张(?:不|另|换|用)|除外|例外|示例|举例|\b(?:artist|artists|except)\b/iu.test(
          part,
        ),
      )
      .join('')
  )
}

function sharesArtistMix(message: string) {
  if (ambiguousMix(message)) {
    return false
  }
  const clauses = message.split(/[。！？；;\r\n]/u)
  return clauses.some((clause) => {
    if (
      /(?:不要|不必|不用|不再|不沿用|不使用|不保留|别用|分别使用|各自|\b(?:not|except|different)\b)/iu.test(
        clause,
      )
    ) {
      return false
    }
    const every =
      /(?:每一?[张幅个]|全部|所有|[两二三四五六七八九十\d]+[张幅](?=都))[^，,]{0,18}(?:共用|沿用|保留|使用|套用|照抄|原样用|都用)/u
    const shared = /(?:共用|统一用)(?:下面|这|同一|一|以下)?(?:套|条|组)?的?画师串/u
    return (
      (every.test(clause) && /画师(?:串|组|标签)/u.test(clause)) ||
      shared.test(clause) ||
      /\b(?:each|every|all|both)\b[^.,;]{0,42}\b(?:same|shared) artist (?:mix|tags?|string)\b/iu.test(
        clause,
      )
    )
  })
}

/** 仅接受本轮原文或明确要求沿用的上一条用户原文，永不从模型回复、附件或摘要补齐。 */
export function canvasRequestedArtists(message: string, previousUser?: string) {
  const source = reviewCreationSource(emptyDraft, message)
  const intent = artistIntent(message)
  const shared = sharesArtistMix(intent)
  if (source.names.length) {
    return { ...source, shared: source.locks.length === 1 && shared, fromPrevious: false }
  }
  if (
    !previousUser ||
    ambiguousMix(intent) ||
    !/(?:上(?:一)?[轮条]|刚才|刚刚|前一条)[^。！？；\n]{0,14}画师(?:串|组|标签)/u.test(message) ||
    !/(?:沿用|保留|照抄|改回|还原|照搬|继续用|都用|原样|不动|不变)/u.test(intent) ||
    /(?:不要|不用|别用|别沿用|不使用|不保留|不沿用|不必|改掉|不再|忽略|更换|换掉|替换|删|移除|去掉|取消|示例|举例|不是|不同|改画师|改权重)/u.test(
      intent,
    ) ||
    ambiguousMix(artistIntent(previousUser)) ||
    !/(?:画师(?:串|组(?:合)?|标签)?|artist (?:mix|tags?|string)|artists)\s*[:：]/iu.test(
      previousUser,
    )
  ) {
    return
  }
  const prior = reviewCreationSource(emptyDraft, previousUser)
  if (prior.locks.length === 1) {
    return { ...prior, shared, fromPrevious: true }
  }
}

/** 按实际写入顺序组合更新，同一卡拆成几段提交也只比较最终稿。 */
export function reviewCanvasPrompts(
  edit: CanvasAiEdit,
  originals: (InpaintDraft & { id: number })[],
  requested?: ReturnType<typeof canvasRequestedArtists>,
) {
  const single = edit.createOperations?.filter((card) => card.kind === 'generate').length === 1
  for (const [index, spec] of (edit.createOperations ?? []).entries()) {
    const locked = (single || requested?.shared) && spec.kind === 'generate' ? requested : undefined
    const conflicts = (locked ?? reviewPromptSource(emptyDraft)).compare(
      {
        base: spec.base ?? '',
        negative: spec.negative ?? '',
        characters: spec.characters ?? [],
      },
      !locked,
    )
    if (conflicts.some((item) => item.kind === 'artist')) {
      return `新卡 ${index + 1} 未完整保留指定的画师串。请按${requested?.fromPrevious ? '上条' : '本轮'}消息原文检查拼写、换行、次数、权重和分组。`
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
    const locked = blank && (updates.size === 1 || requested?.shared) ? requested : undefined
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
