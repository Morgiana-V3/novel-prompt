import { lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, utimesSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dataDir } from '../../infrastructure/paths'
import { checkDirectory, readImageFile } from './file-access'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const files = new Set(['mask.png', 'preview.png'])
const maxAge = 24 * 60 * 60 * 1000
export const previewRoot = () => join(dataDir(), 'inpaint-previews')
export function createPreviewDirectory() {
  const root = previewRoot()
  checkDirectory(dirname(root))
  mkdirSync(root, { recursive: true })
  checkDirectory(root)
  const dir = join(root, randomUUID())
  mkdirSync(dir)
  cleanInpaintPreviews()
  return dir
}

export function readPreview(path: string) {
  const root = previewRoot()
  const parts = relative(root, path).split(sep)
  if (parts.length !== 2 || !uuid.test(parts[0]) || !files.has(parts[1])) {
    throw new Error('请选择 prepare_inpaint 返回的预览或遮罩')
  }
  const bytes = readImageFile(path, 'png', root)
  try {
    const now = new Date()
    utimesSync(dirname(path), now, now)
  } catch {
    // A read-only preview is still viewable.
  }
  return bytes
}

async function sweep() {
  const root = previewRoot()
  checkDirectory(root)
  const candidates = []
  for (const item of await readdir(root, { withFileTypes: true })) {
    if (item.isDirectory() && uuid.test(item.name)) {
      const path = join(root, item.name)
      const stat = await lstat(path).catch(() => undefined)
      if (stat?.isDirectory()) {
        candidates.push({ path, stat })
      }
    }
  }
  candidates.sort(
    (a, b) => b.stat.mtimeMs - a.stat.mtimeMs || b.stat.birthtimeMs - a.stat.birthtimeMs,
  )
  for (const [index, { path, stat }] of candidates.entries()) {
    if (index < 30 && Date.now() - stat.mtimeMs <= maxAge) {
      continue
    }
    try {
      checkDirectory(path)
      const current = lstatSync(path)
      if (current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs) {
        continue
      }
      const entries = readdirSync(path, { withFileTypes: true })
      if (entries.every((file) => files.has(file.name) && file.isFile())) {
        for (const file of entries) {
          unlinkSync(join(path, file.name))
        }
        rmdirSync(path)
      }
    } catch {
      // Busy, replaced and unrecognized directories are left for a later sweep.
    }
  }
}

let sweeping = false
let requested = false
export function cleanInpaintPreviews() {
  requested = true
  if (sweeping) {
    return
  }
  sweeping = true
  async function drain() {
    try {
      do {
        requested = false
        await sweep().catch(() => {})
      } while (requested)
    } finally {
      sweeping = false
    }
  }
  drain().catch(() => {})
}
