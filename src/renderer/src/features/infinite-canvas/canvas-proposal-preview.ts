import { checkReferences, V5_INPAINT_REFERENCE_NOTICE } from '@shared/generation/references'
import { MAX_VIBES } from '@shared/generation/vibes'
import { canvasEditTargets } from '@shared/canvas-ai'
import { cleanErr } from '../../shared/lib/format'
import {
  CanvasEditStaleError,
  assertCanvasAiEditCurrent,
  assertCanvasProposalTargets,
} from './canvas-ai-edit-guard'
import { applyCanvasAiEdit } from './canvas-ai-edits'
import type { CanvasChatMessage } from './canvas-ai-chat'
import type { CanvasSession } from './session'

export function previewCanvasProposal(
  session: CanvasSession,
  proposal: NonNullable<CanvasChatMessage['proposal']>,
) {
  try {
    assertCanvasAiEditCurrent(session, proposal.guard)
    assertCanvasProposalTargets(session, proposal.edit)
    const { operationIds, imageIds } = canvasEditTargets(proposal.edit)
    const operations = session.operations.filter((node) => operationIds.has(node.id))
    for (const node of operations) {
      if (node.sourceId !== null) {
        imageIds.add(node.sourceId)
      }
    }
    const placedNames = new Set((proposal.edit.placeImages ?? []).map((item) => item.imageName))
    const images = session.images.filter(
      (image) =>
        imageIds.has(image.id) ||
        (image.operationId !== undefined && operationIds.has(image.operationId)) ||
        (image.asset.kind === 'gallery' && placedNames.has(image.asset.name)),
    )
    // Evaluate the actual edit on copies of its targets, keeping preview and receipt in sync.
    const simulation: CanvasSession = {
      ...session,
      operations: JSON.parse(JSON.stringify(operations)),
      images: images.map((image) => ({ ...image, asset: { ...image.asset } })),
      camera: { ...session.camera },
    }
    const { differences } = applyCanvasAiEdit(simulation, proposal.edit, { x: 0, y: 0 }, new Map())
    for (const node of simulation.operations) {
      const { version, params } = node.request
      const precise = params.preciseReferences ?? []
      checkReferences(precise, version)
      if (
        version === 'v5' &&
        (node.kind === 'inpaint' || node.kind === 'outpaint') &&
        precise.length
      ) {
        throw new Error(V5_INPAINT_REFERENCE_NOTICE)
      }
      if ((params.vibeReferences?.length ?? 0) > MAX_VIBES) {
        throw new Error('Vibe 参考张数超出上限')
      }
    }
    return {
      differences,
      status: differences.length ? ('pending' as const) : ('unchanged' as const),
      error: '',
    }
  } catch (error) {
    return {
      differences: [],
      status: error instanceof CanvasEditStaleError ? ('stale' as const) : ('unavailable' as const),
      error: cleanErr(error),
    }
  }
}
