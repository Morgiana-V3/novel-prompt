import { referenceTargetLabel } from '@shared/generation/references'
import type { CanvasOperation, CanvasAsset } from './session'
import { isGenerateKind, operationLabel, operationSchedule, operationSize } from './operations'

export interface ProposalDifference {
  label: string
  before?: string
  after?: string
}

/** 只在能完整展示一处替换时提取短对照。完整字段仍保存在明细中。 */
export function briefReplacement(fields: ProposalDifference[]) {
  if (fields.length !== 1) {
    return ''
  }
  const { before, after, label } = fields[0]
  if (!before || !after || !['角色', '主提示词', '负面提示词'].includes(label)) {
    return ''
  }
  const previous = before.split(/[,\n]/u)
  const next = after.split(/[,\n]/u)
  if (previous.length !== next.length) {
    return ''
  }
  const index = previous.findIndex((part, offset) => part !== next[offset])
  if (index < 0 || previous.some((part, offset) => offset !== index && part !== next[offset])) {
    return ''
  }
  const original = previous[index].trim()
  const replacement = next[index].trim()
  if (
    !original ||
    !replacement ||
    original === replacement ||
    original.length + replacement.length > 64
  ) {
    return ''
  }
  return `${original} → ${replacement}`
}

export function describeOperation(node: CanvasOperation, source?: CanvasAsset, created = false) {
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
      entry.targetCharacterIds?.length
        ? '角色 ' +
          referenceTargetLabel(entry, request.characters) +
          (params.omitReferenceBindingFields ? '（未发送绑定）' : '')
        : '',
      entry.bindingOverrides ? '绑定覆盖 ' + JSON.stringify(entry.bindingOverrides) : '',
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
  const size = operationSize(node, source)
  const schedule = operationSchedule(node)
  const noiseLabel =
    schedule && schedule !== params.noiseSchedule
      ? params.noiseSchedule + '（实际使用 ' + schedule + '）'
      : params.noiseSchedule
  const generates = isGenerateKind(node.kind)
  const samples = node.kind !== 'upscale'
  // 新卡只列会送往当前操作的参数。更新旧卡时，未生效但已被写入的值也必须可见。
  const display = (value: unknown, active: boolean) => {
    if (active) {
      return text(value)
    }
    return created ? undefined : text(value) + '（当前不生效）'
  }
  const usesNoise = (generates && node.sourceId !== null) || node.kind === 'enhance'
  return {
    名称: node.label?.trim() || undefined,
    类型: operationLabel(node.kind),
    模型: display(request.version.toUpperCase(), samples),
    底图: node.sourceId === null ? '无' : '#' + node.sourceId,
    主提示词: display(request.base, samples),
    负面提示词: display(request.negative, samples),
    角色: display(
      request.characters
        .map((item) =>
          [item.prompt, item.negative && '负面 ' + item.negative, item.position]
            .filter(Boolean)
            .join(' · '),
        )
        .join('\n'),
      samples,
    ),
    画幅: size ? size.width + ' × ' + size.height : '连接底图后计算',
    采样器: display(params.sampler, samples),
    步数: display(params.steps, samples),
    引导: display(params.scale, samples),
    引导重标定: display(params.cfgRescale, samples),
    噪声调度: display(noiseLabel, samples),
    种子: display(params.seed ?? '随机', samples),
    数量: display(params.count, samples),
    质量词: display(params.qualityTags, samples),
    质量模式: display(params.qualityMode, samples),
    负面预设: display(params.ucPreset, samples),
    强度: display(node.strength, usesNoise || node.kind === 'inpaint'),
    噪声: display(node.noise, usesNoise),
    放大倍率: display(node.scale, node.kind === 'enhance'),
    扩图边距: display(
      [node.margins.left, node.margins.right, node.margins.top, node.margins.bottom].join(' / '),
      node.kind === 'outpaint',
    ),
    遮罩: display(node.strokes.length + ' 笔', node.kind === 'inpaint'),
    精确参考: display(precise?.join('\n'), generates || !!precise?.length),
    Vibe: display(vibes?.join('\n'), (generates && request.version === 'v4.5') || !!vibes?.length),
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
