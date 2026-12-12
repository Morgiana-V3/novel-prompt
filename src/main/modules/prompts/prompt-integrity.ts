import {
  describedArtistMix,
  inspectPromptArtists,
  reviewArtistGroups,
  type PromptConflict,
} from '../../../shared/prompts/artist-protection'
import type { InpaintDraft, InpaintPlan, PromptToken } from '../../../shared/prompts/types'
import { interactionIssues } from '../../../shared/prompts/interactions'
import { applyInpaintChanges } from '../../../shared/prompts/inpaint-plan'
import { tagStore } from '../tags/store'

export const ARTIST_GUIDANCE =
  '已有画师串可能含 artist:、裸名、别名、未收录名字或共用权重的多个词。未收录不能证明无效，重名时以原稿用途为准。除非用户明确要求变动画师，否则连同原有前缀、拼写、次数、次序、权重、空格和分组逐字保留在原字段与原段落，不把姓名拆成普通词，不跨画师串重排。新写数值权重用 1.2::内容 ::，结束符前留空格，尤其不能紧贴名字或年份末尾的数字。不要引入未闭合或叠套的数值权重。新写权重的绝对值超过 10 时软件会提示复核，这是本地保护阈值。'

export const PEOPLE_GUIDANCE =
  '涉及人物时先区分原稿意图和真实画面。没有图只谈文字依据和待验证项。看图逐张核对头顶、可见眼睛与视线、手腕到指尖的归属、手和物件接触点、前后遮挡及光落在哪一侧。涉及鞋带、背带、伞杆等细长物时，沿每一段从手指追到物件连接处。分别说明能看到的接触、悬空或遮挡，双手分开不能证明物件连通。编排时写清每只手握哪一段、另一端连到哪里。出框或遮挡处不能断言清晰，单帧共同持物不能证明传递方向。景别词不保证构图。需要留白时优先写人物在画面中的可见范围，避免引入挡脸的前景物。多次裁切时核对主体排列、画幅和相机距离，按需求提出等像素画幅对照。编排时全局交代共享物体、场景和相对位置，动作、衣物及受光面归对应角色。多人共享物体时核对谁握住哪一端、同一景深和实际遮挡范围。角色特征串色可对照绑定、角色负面和局部选区，逐处确认残留，不保证单个负面词消除串色。只在确有多人互动时核对互动前缀。不要把持物写成两人互动，不用词库统计替代图像证据。'

function categoryOf(core: string) {
  const { tag, aliasOf } = tagStore.lookup(core)
  return (tag ?? aliasOf)?.category
}

export function inspectField(text: string, tokens?: PromptToken[]) {
  return inspectPromptArtists(text, categoryOf, tokens)
}

export function reviewPromptSource(draft: InpaintDraft) {
  return {
    ...reviewArtistGroups(draft, categoryOf),
    interactionWarnings: interactionIssues(draft.base, draft.characters),
  }
}

/** 从零编排时没有可退回的原稿。用户粘贴的明确画师组仍须原样出现在主词中。 */
export function reviewCreationSource(draft: InpaintDraft, description?: string) {
  const source = reviewPromptSource(draft)
  if (!description || source.names.length) {
    return source
  }
  const mix = describedArtistMix(description, categoryOf)
  if (!mix.names.length) {
    return source
  }
  const expected = { ...draft, base: mix.base }
  const review = reviewArtistGroups(expected, categoryOf, mix.names)
  return {
    ...source,
    names: review.names,
    locks: review.locks,
    warnings: [...new Set([...source.warnings, ...review.warnings])],
    compare(candidate: InpaintDraft, allowArtistChanges = false) {
      const weights = source.compare(candidate, true)
      if (allowArtistChanges) {
        return weights
      }
      return [
        ...weights,
        ...review
          .compare(candidate)
          .filter(({ kind }) => kind === 'artist')
          .map((conflict) => ({
            ...conflict,
            reason: '用户在本轮描述中指定的画师串缺失或原文、权重、次数、次序发生变化',
          })),
      ]
    },
  }
}

/** 反推没有可回退的提示词，独立核验外部建议和模型输出，不能再叠加第二串画师。 */
export function reviewReverseDraft(draft: InpaintDraft) {
  const source = reviewPromptSource(draft)
  if (source.warnings.length) {
    throw new Error('反推稿有权重风险，未应用。' + source.warnings.join('；'))
  }
  return source.names
}

/** 工作台、画布和重绘可明确讨论换画师。将风险放到采纳前的建议卡，避免被模型说明掩盖。 */
export function proposalWarning(conflicts: PromptConflict[]) {
  const notes = new Set(conflicts.map(({ label, reason }) => label + '：' + reason))
  if (conflicts.some((entry) => entry.kind === 'artist')) {
    notes.add('请确认本次确实要修改画师串，否则保留原稿。')
  }
  return [...notes].join('；')
}

/** 各条重绘修改替换一个完整字段，按原稿独立核验，保留其它区域与合法修改。 */
export function reviewInpaintEdits(
  draft: InpaintDraft,
  plan: InpaintPlan,
  source = reviewPromptSource(draft),
  target?: number | null,
) {
  const scoped = plan.changes.filter(
    (change) =>
      target == null || change.characterIndex === undefined || change.characterIndex === target,
  )
  const outside = scoped.length !== plan.changes.length
  const conflicts = source.compare(applyInpaintChanges(draft, scoped))
  const weights = new Set(
    conflicts.filter((item) => item.kind === 'weight').map((item) => item.fieldIndex),
  )
  const artists = new Set(
    conflicts.filter((item) => item.kind === 'artist').map((item) => item.fieldIndex),
  )
  const resolved = scoped.flatMap((change) => {
    // draftFields 先列主词与负面，再按角色列出正负面。
    let index = change.field === 'base' ? 0 : 1
    if (change.characterIndex !== undefined) {
      index = 2 + change.characterIndex * 2 + Number(change.field === 'characterNegative')
    }
    if (weights.has(index)) {
      return []
    }
    return [artists.has(index) ? { ...change, requiresArtistReview: true } : change]
  })
  plan.changes = resolved
  plan.warning = [
    outside ? '已排除针对其他角色的修改，原稿保留。请按选区核对剩余建议。' : '',
    weights.size ? '新增权重异常的字段已保留原稿，不会采纳。' : '',
    resolved.some((change) => change.requiresArtistReview)
      ? '画师改动默认未勾选，确认要改时请单独勾选。'
      : '',
    proposalWarning(conflicts),
    plan.warning,
  ]
    .filter(Boolean)
    .join('\n')
}

export function assertProposalWeights(conflicts: PromptConflict[]) {
  const weights = conflicts.filter((entry) => entry.kind === 'weight')
  if (weights.length) {
    throw new Error('建议新增了异常权重，原稿已保留。' + proposalWarning(weights))
  }
}
