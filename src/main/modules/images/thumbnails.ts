import { readFile, stat } from 'node:fs/promises'
import sharp from 'sharp'

const maxBytes = 48 * 1024 * 1024
const maxEntries = 512
const maxEncoders = 2
class ImageChanged extends Error {}

const entries = new Map<string, { source: string; version: string; bytes: Buffer }>()
interface ThumbnailJob {
  bytes: Promise<Buffer>
  clients: Set<AbortSignal>
}
const pending = new Map<string, ThumbnailJob>()
const waiting: (() => void)[] = []
let active = 0
let totalBytes = 0

function evict(key: string) {
  const entry = entries.get(key)
  if (entry) {
    entries.delete(key)
    totalBytes -= entry.bytes.length
  }
}

function forgetOlderVersions(source: string, version?: string) {
  for (const [key, entry] of entries) {
    if (entry.source === source && entry.version !== version) {
      evict(key)
    }
  }
}

async function fileVersion(path: string) {
  const stats = await stat(path)
  return JSON.stringify([path, stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs])
}

async function encode(path: string, size: number, version: string, clients: Set<AbortSignal>) {
  if (active < maxEncoders) {
    active++
  } else {
    await new Promise<void>((resolve) => waiting.push(resolve))
  }
  try {
    if ([...clients].every((client) => client.aborted)) {
      throw new Error('Thumbnail request cancelled')
    }
    const bytes = await sharp(await readFile(path))
      .resize(size, size, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78, effort: 2 })
      .toBuffer()
    if ((await fileVersion(path)) !== version) {
      throw new ImageChanged('Image changed during thumbnail generation')
    }
    return bytes
  } finally {
    const next = waiting.shift()
    if (next) {
      next()
    } else {
      active--
    }
  }
}

async function thumbnailBytes(source: string, path: string, size: number, signal: AbortSignal) {
  const version = await fileVersion(path)
  const key = JSON.stringify([version, size])
  const entry = entries.get(key)
  if (entry) {
    entries.delete(key)
    entries.set(key, entry)
    return entry.bytes
  }
  const existing = pending.get(key)
  if (existing) {
    existing.clients.add(signal)
    return existing.bytes
  }
  forgetOlderVersions(source, version)
  const clients = new Set([signal])
  const bytes = encode(path, size, version, clients)
    .then((encoded) => {
      entries.set(key, { source, version, bytes: encoded })
      totalBytes += encoded.length
      while (entries.size > maxEntries || totalBytes > maxBytes) {
        evict(entries.keys().next().value!)
      }
      return encoded
    })
    .finally(() => pending.delete(key))
  pending.set(key, { bytes, clients })
  return bytes
}

export async function thumbnailResponse(
  source: string,
  path: string | null,
  size: number,
  signal: AbortSignal,
) {
  if (!path) {
    forgetOlderVersions(source)
    return new Response('Not found', { status: 404 })
  }
  try {
    const bytes = await thumbnailBytes(source, path, size, signal).catch((error: unknown) => {
      if (error instanceof ImageChanged && !signal.aborted) {
        return thumbnailBytes(source, path, size, signal)
      }
      throw error
    })
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      forgetOlderVersions(source)
      return new Response('Not found', { status: 404 })
    }
    return new Response('Thumbnail unavailable', { status: 422 })
  }
}
