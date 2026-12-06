import { onBeforeUnmount, onMounted, shallowReactive, shallowRef, watch } from 'vue'
import type { CanvasGalleryAsset } from './session'

const PREVIEW_SIDE = 480
const PREVIEW_LIMIT = 288
const READ_CONCURRENCY = 4
const VERIFY_INTERVAL_MS = 8_000
const VERIFY_MAX_AGE_MS = 120_000

export type CanvasPreview = { state: 'loading' | 'failed' } | { state: 'ready'; url: string }

export function fitsCanvasThumbnail(width: number, height: number) {
  return Math.max(width, height) * window.devicePixelRatio <= PREVIEW_SIDE
}

export function canvasImageUrl(asset: CanvasGalleryAsset): string {
  const version = asset.modifiedAt !== undefined ? `?v=${asset.modifiedAt}` : ''
  return `np-img://img/${encodeURIComponent(asset.name)}${version}`
}

function assetKey(asset: CanvasGalleryAsset): string {
  return `${asset.name}:${asset.modifiedAt ?? 'unlisted'}`
}

function previewSize(bytes: Uint8Array) {
  if (bytes.length < 24) {
    throw new Error('图片缺少尺寸')
  }
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = header.getUint32(16)
  const height = header.getUint32(20)
  if (!width || !height) {
    throw new Error('图片尺寸无效')
  }
  const scale = Math.min(1, PREVIEW_SIDE / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

async function compressPreview(bytes: Uint8Array<ArrayBuffer>, isWanted: () => boolean) {
  const { width, height } = previewSize(bytes)
  const source = new Blob([bytes], { type: 'image/png' })
  const bitmap = await createImageBitmap(source, {
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: 'high',
  })
  try {
    if (!isWanted()) {
      return
    }
    const surface = new OffscreenCanvas(width, height)
    const context = surface.getContext('2d')
    if (!context) {
      throw new Error('无法建立图片预览')
    }
    context.drawImage(bitmap, 0, 0)
    return await surface.convertToBlob({ type: 'image/webp', quality: 0.88 })
  } finally {
    bitmap.close()
  }
}

interface PreviewEntry {
  asset: CanvasGalleryAsset
  users: number
  preview: CanvasPreview
  pending?: Promise<void>
  signature?: string
  checkedAt: number
}

// Map insertion order keeps the least recently acquired entries first.
const lru = shallowReactive(new Map<string, PreviewEntry>())
let reading = 0

function removeEntry(key: string, entry: PreviewEntry) {
  if (entry.preview.state === 'ready') {
    URL.revokeObjectURL(entry.preview.url)
  }
  lru.delete(key)
}

function acquire(key: string, asset: CanvasGalleryAsset) {
  let entry = lru.get(key)
  if (entry) {
    lru.delete(key)
    if (!entry.users && entry.preview.state === 'failed') {
      entry.preview = { state: 'loading' }
    }
  } else {
    if (lru.size >= PREVIEW_LIMIT) {
      const idle = Array.from(lru).find(([, candidate]) => !candidate.users && !candidate.pending)
      if (!idle) {
        // All slots are on screen or decoding. Let this consumer use the versioned image URL.
        return false
      }
      removeEntry(...idle)
    }
    entry = shallowReactive<PreviewEntry>({
      asset: { ...asset },
      users: 0,
      checkedAt: 0,
      preview: { state: 'loading' },
    })
  }
  entry.users++
  lru.set(key, entry)
  return true
}

async function loadPreview(entry: PreviewEntry, changed?: () => void) {
  const wanted = () => entry.users > 0
  try {
    const bytes = await window.canvasApi.naiReadImage(entry.asset.name)
    if (!wanted()) {
      return
    }
    const png = Uint8Array.from(bytes)
    const digest = await crypto.subtle.digest('SHA-256', png)
    const signature = new Uint8Array(digest).join('.')
    if (!wanted()) {
      return
    }
    if (entry.preview.state === 'ready' && signature === entry.signature) {
      return
    }
    const blob = await compressPreview(png, wanted)
    if (blob && wanted()) {
      const previous = entry.preview
      entry.preview = { state: 'ready', url: URL.createObjectURL(blob) }
      if (previous.state === 'ready') {
        URL.revokeObjectURL(previous.url)
      }
      entry.signature = signature
      changed?.()
    }
  } catch {
    if (wanted()) {
      if (entry.preview.state === 'ready') {
        URL.revokeObjectURL(entry.preview.url)
        changed?.()
      }
      entry.preview = { state: 'failed' }
    }
  } finally {
    entry.checkedAt = Date.now()
    entry.pending = undefined
    reading--
    scheduleReads()
  }
}

function scheduleReads() {
  for (const entry of lru.values()) {
    if (reading >= READ_CONCURRENCY) {
      break
    }
    if (entry.users && entry.preview.state === 'loading' && !entry.pending) {
      reading++
      entry.pending = loadPreview(entry)
    }
  }
}

export function useCanvasPreviews(
  getAssets: () => readonly CanvasGalleryAsset[],
  onExternalChange: () => void,
) {
  let timer: ReturnType<typeof setInterval> | undefined
  let held = new Set<string>()
  const overflow = shallowRef(new Set<string>())

  function release(key: string) {
    const entry = lru.get(key)
    if (entry) {
      entry.users--
    }
  }

  watch(
    () => new Map(getAssets().map((asset) => [assetKey(asset), asset])),
    (wanted) => {
      for (const key of held) {
        if (!wanted.has(key)) {
          release(key)
        }
      }
      const next = new Set<string>()
      const uncached = new Set<string>()
      for (const [key, asset] of wanted) {
        if (held.has(key) || acquire(key, asset)) {
          next.add(key)
        } else {
          uncached.add(key)
        }
      }
      if (!held.size && next.size) {
        timer = setInterval(() => verifyOldest(VERIFY_MAX_AGE_MS), VERIFY_INTERVAL_MS)
      } else if (!next.size) {
        clearInterval(timer)
      }
      held = next
      overflow.value = uncached
      scheduleReads()
    },
    { immediate: true },
  )

  // External editors do not emit gallery:changed. Check one displayed PNG at a time
  // using the existing preload. Unchanged bytes never trigger compression or a list read.
  function verifyOldest(minimumAge: number) {
    if (document.hidden || !document.hasFocus() || reading) {
      return
    }
    let oldest: PreviewEntry | undefined
    for (const key of held) {
      const entry = lru.get(key)
      if (entry && (!oldest || entry.checkedAt < oldest.checkedAt)) {
        oldest = entry
      }
    }
    if (oldest && Date.now() - oldest.checkedAt >= minimumAge) {
      reading++
      oldest.pending = loadPreview(oldest, onExternalChange)
    }
  }
  const onFocus = () => verifyOldest(VERIFY_INTERVAL_MS)
  onMounted(() => window.addEventListener('focus', onFocus))
  onBeforeUnmount(() => {
    clearInterval(timer)
    window.removeEventListener('focus', onFocus)
    for (const key of held) {
      release(key)
    }
  })

  function previewFor(asset: CanvasGalleryAsset): CanvasPreview | undefined {
    const key = assetKey(asset)
    if (overflow.value.has(key)) {
      return { state: 'ready', url: canvasImageUrl(asset) }
    }
    return lru.get(key)?.preview
  }

  return { previewFor }
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    for (const [key, entry] of lru) {
      entry.users = 0
      removeEntry(key, entry)
    }
  })
}
