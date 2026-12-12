import type { CanvasAiNodeReference, CanvasAiSnapshot } from '../../../shared/canvas-ai'
import { readImageRecipe } from '../images/library'
import { outputExecution } from '../workspace/queries'
import { recordedSampling } from './png-import'
import { reviewPromptSource } from './prompt-integrity'

function savedPrompt(imageName: string) {
  try {
    const recipe = readImageRecipe(imageName)
    if (!recipe) {
      return
    }
    const { request, sourceKind } = recipe
    const summary = { sourceKind, ...recordedSampling(request) }
    const length =
      request.base.length +
      request.negative.length +
      request.characters.reduce(
        (total, item) => total + item.prompt.length + (item.negative?.length ?? 0),
        0,
      )
    if (length > 30000 || request.characters.length > 22) {
      return { ...summary, artistGroupsUnavailable: true }
    }
    const { locks, warnings } = reviewPromptSource(request)
    if (JSON.stringify(locks).length > 3200 || warnings.length > 16) {
      return { ...summary, artistGroupsUnavailable: true }
    }
    return { ...summary, artistGroups: locks, weightWarnings: warnings }
  } catch {
    // 外部导入图可以只含像素。配方缺失时不可用操作卡的当前编辑稿替代。
    return
  }
}

/** 只为本轮选定的图片提取版本证据，不发送原始元数据、账户余额、工作台聊天或其他候选。 */
export function canvasReferenceEvidence(
  canvas: CanvasAiSnapshot,
  references: CanvasAiNodeReference[],
) {
  return references.map((reference) => {
    const operation = canvas.operations.find((node) => node.id === reference.id)
    const picture =
      reference.outputId === undefined
        ? canvas.images.find((image) => image.id === (reference.sourceId ?? reference.id))
        : operation?.outputs.find((output) => output.id === reference.outputId)
    const name = picture?.galleryName
    if (!name) {
      return { reference, savedRecipe: null }
    }
    let execution
    if (picture.workspaceId && picture.versionId) {
      try {
        execution = outputExecution(picture.workspaceId, picture.versionId, name)
      } catch {
        // 版本所在的项目可能已移动或移除。读取历史失败不影响查看仍可读的图片。
      }
    }
    return { reference, savedRecipe: savedPrompt(name) ?? null, execution }
  })
}
