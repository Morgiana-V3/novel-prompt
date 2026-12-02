import type { CanvasOperation } from './session'
import { operationLabel } from './operations'

export interface ProposalDifference {
  label: string
  before?: string
  after?: string
}

export function describeOperation(node: CanvasOperation) {
  const { request } = node
  const params = request.params
  const text = (value: unknown): string => {
    if (value === undefined || value === null || value === '') {
      return '无'
    }
    if (typeof value === 'boolean') {
      return value ? '开' : '关'
    }
    return String(value)
  }
  const boundName = (role: 'precise' | 'vibe', name: string) => {
    const binding = node.referenceBindings?.find(
      (item) => item.role === role && item.imageName === name,
    )
    return binding ? '#' + binding.imageId : name
  }
  const precise = params.preciseReferences?.map((entry) =>
    [
      boundName('precise', entry.imageName),
      entry.mode,
      '强度 ' + entry.strength,
      entry.fidelity === undefined ? '' : '保真 ' + entry.fidelity,
      entry.preferSameOutfit === undefined ? '' : '沿用服装 ' + text(entry.preferSameOutfit),
    ]
      .filter(Boolean)
      .join(' · '),
  )
  const vibes = params.vibeReferences?.map((entry) =>
    [
      boundName('vibe', entry.imageName),
      '强度 ' + entry.strength,
      '信息 ' + entry.information,
    ].join(' · '),
  )
  return {
    类型: operationLabel(node.kind),
    模型: request.version.toUpperCase(),
    底图: node.sourceId === null ? '无' : '#' + node.sourceId,
    主提示词: text(request.base),
    负面提示词: text(request.negative),
    角色: text(
      request.characters
        .map((item) =>
          [item.prompt, item.negative && '负面 ' + item.negative, item.position]
            .filter(Boolean)
            .join(' · '),
        )
        .join('\n'),
    ),
    画幅: params.width + ' × ' + params.height,
    采样器: text(params.sampler),
    步数: text(params.steps),
    引导: text(params.scale),
    种子: params.seed === null || params.seed === undefined ? '随机' : String(params.seed),
    数量: text(params.count),
    质量词: text(params.qualityTags),
    质量模式: text(params.qualityMode),
    负面预设: text(params.ucPreset),
    强度: text(node.strength),
    噪声: text(node.noise),
    放大倍率: text(node.scale),
    扩图边距: [node.margins.left, node.margins.right, node.margins.top, node.margins.bottom].join(
      ' / ',
    ),
    遮罩: node.strokes.length + ' 笔',
    精确参考: text(precise?.join('\n')),
    Vibe: text(vibes?.join('\n')),
  }
}

export type OperationDescription = ReturnType<typeof describeOperation>
export function proposalDifferences(before?: OperationDescription, after?: OperationDescription) {
  const fields: ProposalDifference[] = []
  for (const key of Object.keys(after ?? before ?? {}) as (keyof OperationDescription)[]) {
    if (before?.[key] !== after?.[key]) {
      fields.push({ label: key, before: before?.[key], after: after?.[key] })
    }
  }
  return fields
}
