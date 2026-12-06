import { readdirSync, readFileSync, statSync, type Dirent, type Stats } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { recipeFromTexts, validRecipe } from '../../../shared/images/metadata'
import type { ImageRecipe } from '../../../shared/images/types'
import { pngSize } from '../../providers/novelai/png-response'
import { pngTexts } from './png-record'

interface Metadata {
  width?: number
  height?: number
  recipe: ImageRecipe | null
  recipeError?: Error
}

/** Map insertion order tracks recency. Directory listings are charged by name count. */
class StampedLru<T> {
  private entries = new Map<string, { stamp: string; value: T; weight: number }>()
  private weight = 0
  constructor(private capacity: number) {}

  get(path: string, stamp: string) {
    const cached = this.entries.get(path)
    if (cached?.stamp === stamp) {
      this.entries.delete(path)
      this.entries.set(path, cached)
      return cached.value
    }
  }

  delete(path: string) {
    const cached = this.entries.get(path)
    if (cached) {
      this.entries.delete(path)
      this.weight -= cached.weight
    }
  }

  set(path: string, stamp: string, value: T, weight = 1) {
    this.delete(path)
    if (weight > this.capacity) {
      return
    }
    this.entries.set(path, { stamp, value, weight })
    this.weight += weight
    while (this.weight > this.capacity) {
      this.delete(this.entries.keys().next().value!)
    }
  }
}

const metadataCache = new StampedLru<Metadata>(4096)
const directoryCache = new StampedLru<Dirent[]>(16384)

export function forgetImageMetadata(path: string) {
  metadataCache.delete(path)
  directoryCache.delete(dirname(path))
}

function signature(stats: Stats | undefined) {
  return stats ? `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}` : '-'
}

function remember(path: string, stamp: string, metadata: Metadata) {
  // Transient I/O failures are retried even if neither timestamp changes.
  if (!(metadata.recipeError as NodeJS.ErrnoException | undefined)?.code) {
    metadataCache.set(path, stamp, metadata)
  }
  return metadata
}

function decode(bytes: Buffer, createdAt: number, sidecar: boolean) {
  // The original header reader zero-filled short reads from damaged PNGs.
  const header = bytes.length < 24 ? Buffer.alloc(24) : bytes
  if (header !== bytes) {
    bytes.copy(header)
  }
  const metadata: Metadata = { ...pngSize(header), recipe: null }
  try {
    const texts = pngTexts(bytes)
    if (sidecar && texts.NovelPrompt === undefined) {
      return { metadata, needsSidecar: true }
    }
    metadata.recipe = recipeFromTexts(texts, createdAt)
  } catch (error) {
    // Damaged recipe records still have displayable dimensions.
    metadata.recipeError = error as Error
  }
  return { metadata, needsSidecar: false }
}

function sidecarRecipe(text: string): ImageRecipe {
  const recipe: unknown = JSON.parse(text)
  if (!validRecipe(recipe)) {
    throw new Error('旧版图片生成记录损坏，无法恢复准确配置')
  }
  return recipe
}

function fileState(stats: Stats, sidecar?: Stats) {
  return {
    stamp: signature(stats) + '/' + signature(sidecar),
    createdAt: stats.mtimeMs,
    hasSidecar: !!sidecar,
  }
}

export function imageMetadata(path: string) {
  const state = () => fileState(statSync(path), statSync(path + '.json', { throwIfNoEntry: false }))
  let current = state()
  for (let attempt = 0; attempt < 2; attempt++) {
    const cached = metadataCache.get(path, current.stamp)
    if (cached) {
      return cached
    }
    const { metadata, needsSidecar } = decode(
      readFileSync(path),
      current.createdAt,
      current.hasSidecar,
    )
    if (needsSidecar) {
      try {
        metadata.recipe = sidecarRecipe(readFileSync(path + '.json', 'utf8'))
      } catch (error) {
        metadata.recipeError = error as Error
      }
    }
    const latest = state()
    if (latest.stamp === current.stamp) {
      return remember(path, current.stamp, metadata)
    }
    current = latest
  }
  throw new Error('图片正在被修改，请刷新图库')
}

function missingFile(error: unknown) {
  const { code } = error as NodeJS.ErrnoException
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export async function optionalStat(path: string) {
  try {
    return await stat(path)
  } catch (error) {
    if (!missingFile(error)) {
      throw error
    }
  }
}

export function galleryDirectorySync(path: string) {
  const stats = statSync(path, { throwIfNoEntry: false })
  if (!stats) {
    return []
  }
  const stamp = signature(stats)
  const cached = directoryCache.get(path, stamp)
  if (cached) {
    return cached
  }
  const listing = readdirSync(path, { withFileTypes: true })
  if (signature(statSync(path, { throwIfNoEntry: false })) === stamp) {
    directoryCache.set(path, stamp, listing, listing.length + 1)
  }
  return listing
}

export async function galleryDirectory(path: string) {
  const stats = await optionalStat(path)
  if (!stats) {
    return []
  }
  const stamp = signature(stats)
  const cached = directoryCache.get(path, stamp)
  if (cached) {
    return cached
  }
  try {
    const listing = await readdir(path, { withFileTypes: true })
    if (signature(await optionalStat(path)) === stamp) {
      directoryCache.set(path, stamp, listing, listing.length + 1)
    }
    return listing
  } catch (error) {
    if (!missingFile(error)) {
      throw error
    }
    return []
  }
}

export async function imageMetadataAsync(path: string) {
  const state = async () => {
    const [stats, sidecar] = await Promise.all([stat(path), optionalStat(path + '.json')])
    return fileState(stats, sidecar)
  }
  let current = await state()
  for (let attempt = 0; attempt < 2; attempt++) {
    const cached = metadataCache.get(path, current.stamp)
    if (cached) {
      return { metadata: cached, createdAt: current.createdAt }
    }
    const bytes = await readFile(path)
    const { metadata, needsSidecar } = decode(bytes, current.createdAt, current.hasSidecar)
    if (needsSidecar) {
      try {
        metadata.recipe = sidecarRecipe(await readFile(path + '.json', 'utf8'))
      } catch (error) {
        metadata.recipeError = error as Error
      }
    }
    const latest = await state()
    if (latest.stamp === current.stamp) {
      return { metadata: remember(path, current.stamp, metadata), createdAt: current.createdAt }
    }
    current = latest
  }
  throw new Error('图片正在被修改，请刷新图库')
}
