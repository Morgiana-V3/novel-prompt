import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { type PageWorkspaceSummary } from '../../../shared/workspace/model'
import { imageInfo } from '../images/library'
import { workspaceImageNames } from './image-references'
import type { PageAccess, PageIndexEntry, PendingPageSummary } from './index-cache'
import { cachedPageIndex, imageSignatureBatch, pageIndex, readIndexes } from './index-cache'
import { readPageSnapshot } from './repository'
import { clone } from './snapshot'
import { directory, file, fileSignature } from './storage-paths'

export function readPageAccess(id: string): PageAccess {
  const path = file(id)
  const entry = pageIndex.get(path)
  // Ownership/execution metadata depends only on the project file, not every
  // historical image. Keep frequent connection checks independent of gallery size.
  if (entry && fileSignature(path) === entry.signature) {
    return clone(entry.access)
  }
  return clone(readIndexes.get(readPageSnapshot(id))!.access)
}

/** 只取与指定图片、版本和批次吻合的记录。可选原稿取自生成快照，不读取当前编辑稿。 */
export function outputExecution(
  workspaceId: string,
  versionId: string,
  imageName: string,
  includeDraft = false,
) {
  const workspace = readPageSnapshot(workspaceId)
  const version = workspace.versions.find((item) => item.id === versionId)
  if (!version?.image || version.image.name !== imageName || version.image.missing) {
    return
  }
  for (const message of workspace.messages) {
    const event = message.event
    if (
      message.role !== 'event' ||
      event?.type !== 'execution' ||
      !event.versionIds.includes(versionId)
    ) {
      continue
    }
    const { status, anlasDelta, usageDelta } = event.billing
    const saved = version.generated
    const editor = saved?.editor?.params
    const draft = includeDraft && event.kind !== 'upscale' ? saved?.editor?.draft : undefined
    const img2img = saved?.execution.kind === 'img2img' ? saved.execution : undefined
    const enhance = saved?.tool?.kind === 'enhance' ? saved.tool : undefined
    return {
      draft: draft && {
        base: draft.base,
        negative: draft.negative,
        characters: draft.characters.map(({ prompt, negative, position }) => ({
          prompt,
          negative,
          position,
        })),
      },
      strength: saved?.inpaint?.strength ?? img2img?.strength ?? enhance?.strength,
      noise: img2img?.noise ?? enhance?.noise,
      editor:
        editor && event.kind !== 'upscale'
          ? {
              qualityTags: editor.qualityTags,
              qualityMode: editor.qualityMode,
              ucPreset: editor.ucPreset,
              noiseSchedule: editor.noiseSchedule,
            }
          : undefined,
      batchId: message.id,
      kind: event.kind,
      outputCount: event.versionIds.length,
      requestedCount: event.requestedCount,
      status: event.status,
      billing: { status, anlasDelta, usageDelta },
    }
  }
}

export function indexedPages(): PageIndexEntry[] {
  const dir = directory()
  const names = readdirSync(dir).filter((filename) => filename.endsWith('.json'))
  const present = new Set(names.map((filename) => join(dir, filename)))
  for (const path of pageIndex.keys()) {
    if (!present.has(path)) {
      pageIndex.delete(path)
    }
  }
  const entries: PageIndexEntry[] = []
  const signatureOf = imageSignatureBatch()
  for (const name of names) {
    try {
      const id = name.slice(0, -5)
      let entry = cachedPageIndex(id, dir, signatureOf)
      if (!entry) {
        entry = readIndexes.get(readPageSnapshot(id))
      }
      if (entry) {
        entries.push(entry)
      }
    } catch (error) {
      console.error('读取创作会话失败', name, String(error))
    }
  }
  return entries.sort(
    (indexEntry, indexEntry2) => indexEntry2.summary.updatedAt - indexEntry.summary.updatedAt,
  )
}

export function listPendingPageRequests(): PendingPageSummary[] {
  return indexedPages().flatMap((indexEntry) =>
    indexEntry.pending ? [clone(indexEntry.pending)] : [],
  )
}

export function listPages(): PageWorkspaceSummary[] {
  return indexedPages().map((indexEntry) => clone(indexEntry.summary))
}

export function pageUsesImage(name: string): boolean {
  if (imageInfo(name)?.storage === 'workspace') {
    return true
  }
  return workspaceImageNames().has(name)
}
