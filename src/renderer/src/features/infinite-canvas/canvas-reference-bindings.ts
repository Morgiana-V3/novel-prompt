import { VIBE_IMAGE_PATTERN } from '@shared/generation/vibes'
import { reactive } from 'vue'
import type { CanvasImage, CanvasOperation } from './session'

export type ReferenceRole = 'precise' | 'vibe'
export const referenceAliases = reactive(new Map<string, string>())
export async function snapshotVibeSource(name: string) {
  if (VIBE_IMAGE_PATTERN.test(name)) {
    return name
  }
  const snapshot = await window.canvasApi.naiImportReference(name)
  referenceAliases.delete(name)
  referenceAliases.set(name, snapshot)
  if (referenceAliases.size > 512) {
    const oldest = referenceAliases.keys().next().value
    if (oldest !== undefined) {
      referenceAliases.delete(oldest)
    }
  }
  return snapshot
}

export function resolvedReferenceName(name: string) {
  return referenceAliases.get(name) ?? name
}

export function canvasReferenceEntries(node: CanvasOperation, role: ReferenceRole) {
  return (
    (role === 'precise'
      ? node.request.params.preciseReferences
      : node.request.params.vibeReferences) ?? []
  )
}

// New projects keep node identity even when another node has exactly the same pixels.
// Filename lookup also supports projects saved before node bindings were recorded.
export function referenceSourceLookup(images: CanvasImage[]) {
  const byId = new Map(images.map((image) => [image.id, image]))
  const byName = new Map<string, CanvasImage>()
  for (const image of images) {
    if (image.asset.kind === 'gallery') {
      for (const name of [image.asset.name, resolvedReferenceName(image.asset.name)]) {
        if (!byName.has(name)) {
          byName.set(name, image)
        }
      }
    }
  }
  return (node: CanvasOperation, role: ReferenceRole, name: string) => {
    const binding = node.referenceBindings?.find(
      (item) => item.role === role && item.imageName === name,
    )
    return binding ? byId.get(binding.imageId) : byName.get(name)
  }
}

export function bindReference(
  node: CanvasOperation,
  role: ReferenceRole,
  imageId: number,
  imageName: string,
) {
  const bindings = (node.referenceBindings ?? []).filter(
    (item) =>
      item.role === role &&
      item.imageName !== imageName &&
      canvasReferenceEntries(node, role).some((entry) => entry.imageName === item.imageName),
  )
  node.referenceBindings = [...bindings, { role, imageName, imageId }]
}

export function referenceMatches(
  node: CanvasOperation,
  role: ReferenceRole,
  image: CanvasImage,
  name: string,
) {
  const binding = node.referenceBindings?.find(
    (item) => item.role === role && item.imageName === name,
  )
  return binding
    ? binding.imageId === image.id
    : image.asset.kind === 'gallery' &&
        (name === image.asset.name || name === resolvedReferenceName(image.asset.name))
}
