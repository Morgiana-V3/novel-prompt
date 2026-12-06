import { storageRoot } from '../../infrastructure/storage-root'
import { shell } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  utimesSync,
  type Dirent,
} from 'node:fs'
import { access } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { PNG } from 'pngjs'
import { embedRecipe } from './png-record'
import {
  forgetImageMetadata,
  galleryDirectory,
  galleryDirectorySync,
  imageMetadata,
  imageMetadataAsync,
  optionalStat,
} from './library-cache'
import type { ImageRecipe, NaiImage } from '../../../shared/images/types'
import { writeFileAtomic } from '../../infrastructure/atomic-file'
import { workspaceImageNames } from '../workspace/image-references'
import { imageCollections } from './collections'
import { importImageAsPng } from './import'

type Storage = NonNullable<NaiImage['storage']>
const uuid = /^[a-f0-9-]{36}$/
const safeName = /^[\w.-]+\.png$/i
const ensure = (path: string) => {
  mkdirSync(path, { recursive: true })
  return path
}
export const legacyImageDir = () => ensure(join(storageRoot(), 'images'))
export const imageLibraryDir = () => ensure(join(storageRoot(), 'image-library'))
const root = imageLibraryDir
const temporary = () => ensure(join(root(), 'temporary'))
const saved = () => ensure(join(root(), 'saved'))
const workspaceRoot = () => ensure(join(root(), 'workspaces'))
export const imageUrl = (name: string) => `np-img://img/${encodeURIComponent(name)}`
const liveTemporaryImages = new Set<string>()
let cleanupStatus = { pending: 0, message: '' }
export const temporaryCleanupStatus = () => ({ ...cleanupStatus })

function workspacePath(name: string): string | null {
  const owner = /^ws-([a-f0-9-]{36})-/.exec(name)?.[1]
  return owner && uuid.test(owner) ? join(workspaceRoot(), owner, name) : null
}
export function libraryImagePath(name: string): string | null {
  return createImagePathResolver()(name)
}

function* imageLocations(dataRoot: string, name: string) {
  if (typeof name !== 'string' || !safeName.test(name) || name.includes('..')) {
    return
  }
  const library = join(dataRoot, 'image-library')
  if (/^ref-[a-f0-9]{64}\.png$/.test(name)) {
    yield { path: join(library, 'references', name), kind: 'saved' as const }
  }
  const owner = /^ws-([a-f0-9-]{36})-/.exec(name)?.[1]
  if (owner) {
    yield { path: join(library, 'workspaces', owner, name), kind: 'workspace' as const }
  }
  yield { path: join(library, 'saved', name), kind: 'saved' as const }
  yield { path: join(library, 'temporary', name), kind: 'temporary' as const }
  yield { path: join(dataRoot, 'images', name), kind: 'legacy' as const }
}

/** A synchronous read batch shares one resolved data root; it never creates directories. */
export function createImagePathResolver() {
  const dataRoot = storageRoot()
  return (name: string): string | null => {
    for (const location of imageLocations(dataRoot, name)) {
      if (existsSync(location.path)) {
        return location.path
      }
    }
    return null
  }
}

interface GalleryEntry {
  name: string
  path: string
  kind: Storage | 'legacy'
  createdAt: number
}

function entryStorage(entry: GalleryEntry, references: () => Set<string>): Storage {
  if (entry.kind === 'legacy') {
    return references().has(entry.name) ? 'workspace' : 'saved'
  }
  return entry.kind
}

function galleryImage(
  entry: GalleryEntry,
  storage: Storage,
  metadata: ReturnType<typeof imageMetadata>,
  collectionId = imageCollections.forImage(entry.name),
): NaiImage {
  const legacySeed = /^\d{8}-\d{6}-(\d+)/.exec(entry.name)?.[1]
  return {
    name: entry.name,
    url: imageUrl(entry.name),
    createdAt: entry.createdAt,
    seed:
      metadata.recipe?.request.params.seed ??
      (legacySeed === undefined ? undefined : Number(legacySeed)),
    width: metadata.width,
    height: metadata.height,
    storage,
    collectionId,
  }
}

function lookupEntry(dataRoot: string, name: string) {
  for (const location of imageLocations(dataRoot, name)) {
    const stats = statSync(location.path, { throwIfNoEntry: false })
    if (stats) {
      return stats.isFile() ? { ...location, name, createdAt: stats.mtimeMs } : null
    }
  }
  return null
}

export function imageInfo(name: string, references?: Set<string>): NaiImage | null {
  const entry = lookupEntry(storageRoot(), name)
  return entry
    ? galleryImage(
        entry,
        entryStorage(entry, () => references ?? workspaceImageNames()),
        imageMetadata(entry.path),
      )
    : null
}

export function readImageRecipe(name: string): ImageRecipe | null {
  const path = libraryImagePath(name)
  if (!path) {
    return null
  }
  return readImageRecipeAtPath(path)
}

export function readImageRecipeAtPath(path: string): ImageRecipe | null {
  const metadata = imageMetadata(path)
  if (metadata.recipeError) {
    throw metadata.recipeError
  }
  return structuredClone(metadata.recipe)
}

/** Copies/exports of v0.8 images carry their sidecar record inside the new PNG. */
export function imageBytesWithRecipe(name: string): Buffer {
  const path = libraryImagePath(name)
  if (!path) {
    throw new Error('图片不存在或已被删除')
  }
  const bytes = readFileSync(path)
  if (!existsSync(`${path}.json`)) {
    return bytes
  }
  const recipe = readImageRecipe(name)
  return recipe ? embedRecipe(bytes, recipe) : bytes
}

function writeGalleryFile(path: string, bytes: Buffer) {
  writeFileAtomic(path, bytes)
  forgetImageMetadata(path)
}

export function storeGeneratedImage(
  bytes: Buffer,
  recipe: ImageRecipe,
  storage: Storage,
  owner?: string,
  collectionId?: string,
): NaiImage {
  if (storage === 'workspace' && (!owner || !uuid.test(owner))) {
    throw new Error('工作台标识无效')
  }
  const resolveDir = () => {
    if (storage === 'workspace') {
      return ensure(join(workspaceRoot(), owner!))
    }
    if (storage === 'saved') {
      return saved()
    }
    return temporary()
  }
  const dir = resolveDir()
  const name = `${storage === 'workspace' ? `ws-${owner}-` : ''}${randomUUID()}.png`
  const dest = join(dir, name)
  if (storage === 'temporary') {
    liveTemporaryImages.add(name)
  }
  const png = embedRecipe(bytes, recipe)
  writeGalleryFile(dest, png)
  try {
    imageCollections.assign([name], imageCollections.resolve(collectionId))
  } catch (error) {
    // The PNG and its recipe are already durable, possibly after a paid request.
    // Grouping is secondary: return the saved image even if its index cannot be updated.
    console.warn('[images] 图片已保存，但无法写入图集，已归入默认图集', error)
  }
  return { ...imageInfo(name)!, contentHash: createHash('sha256').update(png).digest('hex') }
}
export async function importGalleryImage(
  bytes: Uint8Array,
  collectionId: string,
): Promise<NaiImage> {
  const png = await importImageAsPng(bytes)
  if (typeof collectionId !== 'string' || imageCollections.resolve(collectionId) !== collectionId) {
    throw new Error('图集不存在，请重新选择')
  }
  const checksum = createHash('sha256').update(collectionId).update('\0').update(png).digest('hex')
  const directory = saved()
  const prefix = 'import-' + checksum
  const canonicalName = prefix + '.png'
  for (const { name } of galleryDirectorySync(directory)) {
    if (name !== canonicalName && !(name.startsWith(prefix + '-') && name.endsWith('.png'))) {
      continue
    }
    const existing = imageInfo(name)
    if (existing?.collectionId === collectionId) {
      return existing
    }
  }
  // Preserve copies whose collection changed since the original import.
  const name = existsSync(join(directory, canonicalName))
    ? prefix + '-' + randomUUID() + '.png'
    : canonicalName
  const destination = join(directory, name)
  writeGalleryFile(destination, png)
  try {
    imageCollections.assign([name], collectionId)
  } catch (error) {
    unlinkSync(destination)
    throw error
  }
  return imageInfo(name)!
}

function referenceHasBytes(path: string, png: Buffer) {
  if (statSync(path).size !== png.length) {
    return false
  }
  const file = openSync(path, 'r')
  const chunk = Buffer.allocUnsafe(64 * 1024)
  try {
    let offset = 0
    while (offset < png.length) {
      const read = readSync(file, chunk, 0, Math.min(chunk.length, png.length - offset), offset)
      if (!read || !chunk.subarray(0, read).equals(png.subarray(offset, offset + read))) {
        return false
      }
      offset += read
    }
    return true
  } finally {
    closeSync(file)
  }
}

/** Immutable reference copies survive gallery cleanup and workspace edits. */
export function storeReferenceImage(png: Buffer, options?: { repairDamagedCopy: true }): string {
  const name = 'ref-' + createHash('sha256').update(png).digest('hex') + '.png'
  const path = join(ensure(join(root(), 'references')), name)
  if (!existsSync(path)) {
    writeGalleryFile(path, png)
  } else if (options?.repairDamagedCopy && !referenceHasBytes(path, png)) {
    // Preserve any externally changed bytes before restoring the original content-addressed copy.
    copyFileSync(path, path + '.damaged-' + randomUUID())
    writeGalleryFile(path, png)
  } else {
    touchReferenceImage(path)
  }
  return name
}

export function touchReferenceImage(path: string) {
  const now = new Date()
  utimesSync(path, now, now)
}

export function retainImage(name: string): NaiImage {
  const image = imageInfo(name)
  const src = libraryImagePath(name)
  if (!image || !src) {
    throw new Error('图片已不存在')
  }
  if (image.storage !== 'temporary') {
    return image
  }
  const dest = join(saved(), name)
  writeGalleryFile(dest, imageBytesWithRecipe(name))
  // A cleanup failure must not report a successfully retained image as unsaved.
  try {
    unlinkSync(src)
    forgetImageMetadata(src)
    if (existsSync(`${src}.json`)) {
      unlinkSync(`${src}.json`)
    }
  } catch {
    /* Saved copy is authoritative. */
  }
  return imageInfo(name)!
}
export function ownWorkspaceImage(name: string, owner: string): NaiImage {
  if (!uuid.test(owner)) {
    throw new Error('工作台标识无效')
  }
  const src = libraryImagePath(name)
  if (!src) {
    throw new Error('图片不存在，无法建立存档')
  }
  if (name.startsWith(`ws-${owner}-`)) {
    return imageInfo(name)!
  }
  const newName = `ws-${owner}-${randomUUID()}.png`
  const dest = join(ensure(join(workspaceRoot(), owner)), newName)
  writeGalleryFile(dest, imageBytesWithRecipe(name))
  return {
    ...imageInfo(newName)!,
    contentHash: createHash('sha256').update(readFileSync(dest)).digest('hex'),
  }
}
function newestFirst(first: GalleryEntry, second: GalleryEntry) {
  return second.createdAt - first.createdAt
}

function batchReferences() {
  let names: Set<string> | undefined
  return () => (names ??= workspaceImageNames())
}

function galleryLayout(dataRoot: string) {
  const library = join(dataRoot, 'image-library')
  const workspaces = join(library, 'workspaces')
  // Discovery order breaks mtime ties. Resolution order handles duplicate names separately.
  function directories(owners: Dirent[]) {
    return [
      join(dataRoot, 'images'),
      join(library, 'temporary'),
      join(library, 'saved'),
      ...owners
        .filter((entry) => entry.isDirectory() && uuid.test(entry.name))
        .map((entry) => join(workspaces, entry.name)),
    ]
  }
  return { workspaces, directories }
}

export function listLibraryImages(limit = 120): NaiImage[] {
  const dataRoot = storageRoot()
  const layout = galleryLayout(dataRoot)
  const dirs = layout.directories(galleryDirectorySync(layout.workspaces))
  const names = new Set(dirs.flatMap((dir) => galleryDirectorySync(dir).map(({ name }) => name)))
  const references = batchReferences()
  const collectionOf = imageCollections.membership()
  const entries: GalleryEntry[] = []
  for (const name of names) {
    try {
      const entry = lookupEntry(dataRoot, name)
      if (entry) {
        entries.push(entry)
      }
    } catch {
      /* An unreadable entry does not hide the rest of the gallery. */
    }
  }
  const images: NaiImage[] = []
  for (const entry of entries.sort(newestFirst)) {
    if (limit >= 0 && images.length >= limit) {
      break
    }
    try {
      images.push(
        galleryImage(
          entry,
          entryStorage(entry, references),
          imageMetadata(entry.path),
          collectionOf(entry.name),
        ),
      )
    } catch {
      /* The image may have disappeared since enumeration. */
    }
  }
  return images.slice(0, limit)
}

async function mapLimited<T, R>(items: T[], concurrency: number, read: (item: T) => Promise<R>) {
  const results = new Array<R>(items.length)
  let next = 0
  async function worker() {
    while (next < items.length) {
      const index = next++
      results[index] = await read(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, worker))
  return results
}

async function lookupEntryAsync(dataRoot: string, name: string) {
  for (const location of imageLocations(dataRoot, name)) {
    const stats = await optionalStat(location.path)
    if (stats) {
      if (!stats.isFile()) {
        return null
      }
      // Unreadable files never contributed to the legacy count or cursor positions.
      await access(location.path, constants.R_OK)
      return { ...location, name, createdAt: stats.mtimeMs }
    }
  }
  return null
}

async function readGalleryEntry(entry: GalleryEntry, storage: Storage, collectionId: string) {
  const { metadata, createdAt } = await imageMetadataAsync(entry.path)
  return galleryImage({ ...entry, createdAt }, storage, metadata, collectionId)
}

export async function findImageByName(name: string) {
  const entry = await lookupEntryAsync(storageRoot(), name)
  return entry
    ? readGalleryEntry(
        entry,
        entryStorage(entry, workspaceImageNames),
        imageCollections.forImage(name),
      )
    : null
}

interface GalleryQuery {
  limit: number
  beforeName?: string
  query?: string
  storage?: string
  collectionId?: string
}

async function galleryPage(
  query: GalleryQuery,
  retryChanged: boolean,
): Promise<{
  items: { path: string; image: NaiImage }[]
  total: number
  hasMore: boolean
}> {
  const dataRoot = storageRoot()
  const layout = galleryLayout(dataRoot)
  const dirs = layout.directories(await galleryDirectory(layout.workspaces))
  const listings = await mapLimited(dirs, 16, galleryDirectory)
  const names = new Set<string>()
  const collectionOf = imageCollections.membership()
  const search = query.query?.toLowerCase()
  for (const listing of listings) {
    for (const { name } of listing) {
      if (
        safeName.test(name) &&
        (!search || name.toLowerCase().includes(search)) &&
        (!query.collectionId || collectionOf(name) === query.collectionId)
      ) {
        names.add(name)
      }
    }
  }
  const candidates = await mapLimited([...names], 32, async (name) => {
    try {
      return await lookupEntryAsync(dataRoot, name)
    } catch {
      return null
    }
  })
  const references = batchReferences()
  const entries = candidates
    .filter((entry) => entry !== null)
    .filter((entry) => !query.storage || entryStorage(entry, references) === query.storage)
    .sort(newestFirst)
  const cursor =
    query.beforeName === undefined
      ? -1
      : entries.findIndex((entry) => entry.name === query.beforeName)
  if (query.beforeName !== undefined && cursor < 0) {
    throw new Error('图库游标不存在或筛选已改变，请重新读取')
  }
  const items: { path: string; image: NaiImage }[] = []
  let offset = cursor + 1
  let total = entries.length
  let changedOrder = false
  while (items.length < query.limit && offset < entries.length) {
    const page = entries.slice(offset, offset + query.limit - items.length)
    if (!page.length) {
      break
    }
    offset += page.length
    const hydrated = await mapLimited(page, 8, async (entry) => {
      try {
        const image = await readGalleryEntry(
          entry,
          entryStorage(entry, references),
          collectionOf(entry.name),
        )
        if (image.createdAt !== entry.createdAt) {
          changedOrder = true
        }
        return { path: entry.path, image }
      } catch {
        return null
      }
    })
    for (const item of hydrated) {
      if (item) {
        items.push(item)
      } else {
        total--
      }
    }
  }
  if (changedOrder) {
    // A file was replaced between sorting and hydration. Rebuild the cursor against its new rank.
    if (retryChanged) {
      return galleryPage(query, false)
    }
    throw new Error('图库排序正在变化，请重新读取')
  }
  return { items, total, hasMore: offset < entries.length }
}

export function listImagesPage(query: GalleryQuery) {
  return galleryPage(query, true)
}
/** Called only by the primary host, before accepting work and after all work ends. */
export function clearTemporaryImages(
  includeCurrentSession = true,
): ReturnType<typeof temporaryCleanupStatus> {
  cleanupStatus = { pending: 0, message: '' }
  try {
    const dir = temporary()
    const parent = root()
    const resolved = realpathSync(dir)
    const expected = resolve(parent, 'temporary')
    if (resolved !== expected || !resolved.startsWith(realpathSync(parent) + sep)) {
      throw new Error('临时目录位置异常，已停止自动清理')
    }
    const entries = readdirSync(dir, { withFileTypes: true }).sort(
      (entry, entry2) =>
        Number(entry.name.endsWith('.json')) - Number(entry2.name.endsWith('.json')),
    )
    for (const entry of entries) {
      // Retry only previous sessions: newly generated images must remain available.
      if (
        !entry.isFile() ||
        !/^[a-f0-9-]{36}\.png(?:\.json)?$/.test(entry.name) ||
        (!includeCurrentSession && liveTemporaryImages.has(entry.name.replace(/\.json$/, '')))
      ) {
        continue
      }
      // A locked PNG still needs its recipe if the user chooses to retain it.
      if (entry.name.endsWith('.json') && existsSync(join(dir, entry.name.slice(0, -5)))) {
        continue
      }
      try {
        rmSync(join(dir, entry.name))
        forgetImageMetadata(join(dir, entry.name.replace(/\.json$/, '')))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          cleanupStatus.pending++
        }
      }
    }
    if (cleanupStatus.pending) {
      cleanupStatus.message = `有 ${cleanupStatus.pending} 个上次运行的临时文件未能清理。请释放文件占用或检查目录权限后重试。`
    }
  } catch {
    cleanupStatus.message = '临时目录无法安全清理。请检查目录位置、权限或文件占用后重试。'
  }
  return temporaryCleanupStatus()
}
export function restoreImageFile(name: string, bytes: Buffer): NaiImage {
  if (!safeName.test(name) || name.includes('..')) {
    throw new Error('图片标识无效')
  }
  PNG.sync.read(bytes)
  const dest = workspacePath(name) ?? join(legacyImageDir(), name)
  ensure(resolve(dest, '..'))
  writeGalleryFile(dest, bytes)
  return imageInfo(name)!
}

/** Include recipe-only leftovers so an interrupted cleanup can be retried. */
export function ownedWorkspaceImages(owner?: string): string[] {
  if (owner && !uuid.test(owner)) {
    throw new Error('工作台标识无效')
  }
  const owners = owner
    ? [owner]
    : readdirSync(workspaceRoot(), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && uuid.test(entry.name))
        .map((entry) => entry.name)
  return owners.flatMap((id) => {
    const dir = join(workspaceRoot(), id)
    if (!existsSync(dir)) {
      return []
    }
    return [
      ...new Set(
        readdirSync(dir)
          .map((imageName) => imageName.replace(/\.json$/, ''))
          .filter((imageName) => safeName.test(imageName) && imageName.startsWith(`ws-${id}-`)),
      ),
    ]
  })
}

/** Remove only empty, directly owned folders. Never recurse or follow directory links. */
export function pruneWorkspaceImageDirectories(
  options: { owner?: string; keep?: ReadonlySet<string> } = {},
): number {
  if (options.owner && !uuid.test(options.owner)) {
    throw new Error('工作台标识无效')
  }
  const root = join(imageLibraryDir(), 'workspaces')
  if (
    !existsSync(root) ||
    lstatSync(root).isSymbolicLink() ||
    realpathSync(root) !== resolve(root)
  ) {
    return 0
  }
  const owners = options.owner ? [options.owner] : readdirSync(root)
  let removed = 0
  for (const owner of owners) {
    if (!uuid.test(owner) || options.keep?.has(owner)) {
      continue
    }
    const dir = join(root, owner)
    try {
      const stat = lstatSync(dir)
      if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(dir) !== resolve(dir)) {
        continue
      }
      if (readdirSync(dir).length) {
        continue
      }
      // rmdir itself refuses a folder populated after the emptiness check.
      rmdirSync(dir)
      removed++
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTEMPTY') {
        throw new Error(`空目录 ${owner} 清理失败，请释放占用或检查权限后重试。`)
      }
    }
  }
  return removed
}

/** Move both the PNG and its generation recipe to the system recycle bin. */
export async function trashLibraryImage(name: string): Promise<boolean> {
  if (typeof name !== 'string' || !safeName.test(name) || name.includes('..')) {
    throw new Error('图片标识无效')
  }
  let removed = false
  for (const path of [
    workspacePath(name),
    join(saved(), name),
    join(temporary(), name),
    join(legacyImageDir(), name),
  ]) {
    if (!path) {
      continue
    }
    for (const target of [path, `${path}.json`]) {
      if (existsSync(target)) {
        await shell.trashItem(target)
        forgetImageMetadata(path)
        removed = true
      }
    }
  }
  const owner = /^ws-([a-f0-9-]{36})-/.exec(name)?.[1]
  if (owner) {
    pruneWorkspaceImageDirectories({ owner })
  }
  return removed
}

/** A transient import is owned by the caller until its workspace copy is saved. */
export function stageImportedImage(bytes: Buffer): { name: string; dispose: () => void } {
  const name = 'page-import-' + randomUUID() + '.png'
  const path = join(legacyImageDir(), name)
  writeGalleryFile(path, bytes)
  return {
    name,
    dispose: () => {
      unlinkSync(path)
      forgetImageMetadata(path)
    },
  }
}
