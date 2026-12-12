import {
  encodeReferenceVibe,
  resetUncertainVibe,
  vibeStatuses,
} from '../../modules/generation/vibes'
import {
  recycleUnusedReferences,
  scanRecyclableReferences,
} from '../../modules/images/reference-cleanup'
import { taskIsActive } from '../../../shared/tasks/model'
import { queryArtistCatalog } from '../../modules/artists/catalog'
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, shell } from 'electron'
import { copyFileSync, mkdirSync, lstatSync, realpathSync, unlinkSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFileAtomic } from '../../infrastructure/atomic-file'
import type { NaiGenParams, NaiSubscription, NaiVersion } from '../../../shared/generation/types'
import { importReferenceImage } from '../../modules/generation/references'
import { freeCheck } from '../../modules/generation/costs'
import { readAccount } from '../../modules/generation/account-observation'
import { imagePath, listImagesPage } from '../../modules/images/access'
import {
  clearTemporaryImages,
  imageLibraryDir,
  importGalleryImage,
  imageBytesWithRecipe,
  readImageRecipe,
  retainImage,
  temporaryCleanupStatus,
} from '../../modules/images/library'
import {
  favoriteImagePath,
  createConfigRecipe,
  createRecipe,
  createWorkspaceRecipe,
  deleteRecipe,
  listRecipes,
  updateRecipe,
} from '../../modules/images/recipes'
import { deleteUnreferencedImage } from '../../modules/workspace/image-cleanup'
import type { IpcContext } from './context'
import { handle } from './handle'
import { imageCollections } from '../../modules/images/collections'

let copyingSnapshots = 0
let snapshotRevision = 0
const snapshotName = /^[a-f0-9]{64}\.png$/
const snapshotTTL = 24 * 60 * 60 * 1000
const snapshotLimit = 64 * 1024 * 1024

function clipboardDirectory(create = false) {
  const path = join(realpathSync.native(app.getPath('temp')), 'NovelPrompt-clipboard')
  if (create) {
    mkdirSync(path, { recursive: true })
  }
  if (!lstatSync(path).isDirectory() || relative(path, realpathSync.native(path)) !== '') {
    throw new Error('剪贴板快照目录不能经过链接')
  }
  return path
}

export function cleanClipboardSnapshots(current?: string) {
  sweepClipboardSnapshots(current).catch(() => {})
}

async function sweepClipboardSnapshots(current?: string) {
  const revision = ++snapshotRevision
  if (copyingSnapshots) {
    return
  }
  const root = clipboardDirectory()
  const entries = []
  for (const name of await readdir(root)) {
    if (!snapshotName.test(name)) {
      continue
    }
    const path = join(root, name)
    const stat = await lstat(path).catch(() => undefined)
    if (stat?.isFile()) {
      entries.push({ path, stat })
    }
  }
  const active = new Set([current])
  // At startup the OS clipboard may still reference yesterday's snapshot.
  if (!current && entries.length) {
    for (const item of await clipboard.read()) {
      if (item.types.includes('text/uri-list')) {
        const urls = (await (await item.getType('text/uri-list')).text()).split(/\r?\n/)
        for (const entry of entries) {
          if (urls.includes(pathToFileURL(entry.path).href)) {
            active.add(entry.path)
          }
        }
      }
    }
  }
  entries.sort(
    (a, b) =>
      Number(active.has(b.path)) - Number(active.has(a.path)) || b.stat.mtimeMs - a.stat.mtimeMs,
  )
  let size = 0
  let count = 0
  for (const { path, stat } of entries) {
    if (
      active.has(path) ||
      (Date.now() - stat.mtimeMs <= snapshotTTL && count < 20 && size + stat.size <= snapshotLimit)
    ) {
      count++
      size += stat.size
      continue
    }
    try {
      if (revision !== snapshotRevision || copyingSnapshots) {
        return
      }
      clipboardDirectory()
      const latest = lstatSync(path)
      if (latest.isFile() && latest.ino === stat.ino && latest.mtimeMs === stat.mtimeMs) {
        unlinkSync(path)
      }
    } catch {
      // Another copy or a file-aware clipboard receiver may still hold this file.
    }
  }
}

export function registerImagesIpc(context: IpcContext): void {
  const { send, notifyAppChanged } = context
  function chooseSavePath(event: Electron.IpcMainInvokeEvent, options: Electron.SaveDialogOptions) {
    const owner = BrowserWindow.fromWebContents(event.sender) ?? context.getWindow()
    if (owner && !owner.isDestroyed()) {
      return dialog.showSaveDialog(owner, options)
    }
    return dialog.showSaveDialog(options)
  }
  handle('artists:catalog', (_event, query) => queryArtistCatalog(query))
  const collectionsChanged = () => {
    send('gallery:changed', null)
    notifyAppChanged()
  }
  const favoritesChanged = () => {
    send('favorites:changed', null)
    notifyAppChanged()
  }
  handle('images:import', async (_event, bytes, collectionId) => {
    const image = await importGalleryImage(bytes, collectionId)
    collectionsChanged()
    return image
  })
  handle('collections:list', () => imageCollections.list())
  handle('collections:create', (_e, name) => {
    const item = imageCollections.create(name)
    collectionsChanged()
    return item
  })
  handle('collections:rename', (_e, id, name) => {
    imageCollections.rename(id, name)
    collectionsChanged()
  })
  handle('collections:delete', (_e, id) => {
    imageCollections.remove(id)
    collectionsChanged()
  })
  handle('collections:assign', (_e, names, id) => {
    if (!Array.isArray(names) || names.some((name) => !imagePath(name))) {
      throw new Error('部分图片已不存在，请刷新图库')
    }
    imageCollections.assign(names, id)
    collectionsChanged()
  })

  /* ---------- NovelAI 生图 ---------- */
  handle('nai:subscription', () => {
    return readAccount()
  })

  handle(
    'nai:freeCheck',
    (_e, params: NaiGenParams, version: NaiVersion, sub?: NaiSubscription) => {
      return freeCheck(params, version, sub)
    },
  )

  handle('nai:import-reference', (_event, source) => importReferenceImage(source))
  handle('nai:vibe-statuses', (_event, entries) => vibeStatuses(entries))
  handle('nai:vibe-encode', (_event, entry) => encodeReferenceVibe(entry))
  handle('nai:vibe-reset', (_event, entry) => resetUncertainVibe(entry))
  handle('images:scan-reference-cleanup', (_event, live) => scanRecyclableReferences(live))
  handle('images:recycle-references', (_event, live, requested) => {
    if (context.tasks.snapshot().tasks.some(taskIsActive)) {
      throw new Error('请等待当前任务完成后再回收参考素材')
    }
    return recycleUnusedReferences(live, requested)
  })
  handle('nai:list', async () => {
    const page = await listImagesPage({ limit: 10000 })
    return page.items.map(({ image }) => image)
  })

  handle('nai:retain', (_e, name: string) => {
    try {
      return retainImage(name)
    } finally {
      // 留存状态变了：图集管理的「临时 / 已留存」筛选需要刷新
      send('gallery:changed', null)
      notifyAppChanged()
    }
  })

  handle('nai:recipe', (_e, name: string) => {
    return readImageRecipe(name)
  })

  handle('recipes:list', () => {
    return listRecipes()
  })
  handle('recipes:export', async (event, id) => {
    const src = favoriteImagePath(id)
    if (!src) {
      throw new Error('收藏原图不存在')
    }
    const result = await chooseSavePath(event, {
      defaultPath: `favorite-${id}.png`,
      filters: [{ name: 'PNG 图片（含生成记录）', extensions: ['png'] }],
    })
    if (result.canceled || !result.filePath) {
      return false
    }
    copyFileSync(src, result.filePath)
    return true
  })

  handle('recipes:create', (_e, name: string) => {
    const recipe = createRecipe(name)
    favoritesChanged()
    return recipe
  })

  handle('recipes:config', async (_e, request, img2img) => {
    const recipe = await createConfigRecipe(request, img2img)
    favoritesChanged()
    return recipe
  })

  handle('recipes:workspace', (_e, id: string, versionId: string) => {
    const recipe = createWorkspaceRecipe(id, versionId)
    favoritesChanged()
    return recipe
  })

  handle('images:cleanup-status', () => {
    return temporaryCleanupStatus()
  })

  handle('images:cleanup-retry', () => {
    const status = clearTemporaryImages(false)
    send('gallery:changed', null)
    return status
  })

  handle('recipes:update', (_e, id, patch) => {
    const recipe = updateRecipe(id, patch)
    favoritesChanged()
    return recipe
  })

  handle('recipes:delete', (_e, id: string) => {
    deleteRecipe(id)
    favoritesChanged()
  })

  // 读回图片原始字节（用于解析图里的提示词）。不走 fetch(np-img://)，避免跨源被拦
  handle('nai:readImage', (_e, name: string) => {
    const src = imagePath(name)
    if (!src) {
      throw new Error('图片不存在或已被删除')
    }
    return new Uint8Array(imageBytesWithRecipe(name))
  })

  handle('nai:saveAs', async (event, name: string) => {
    const src = imagePath(name)
    if (!src) {
      return false
    }
    const saveDialogResult = await chooseSavePath(event, {
      defaultPath: name,
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    })
    if (saveDialogResult.canceled || !saveDialogResult.filePath) {
      return false
    }
    // Historical workspace recovery verifies the exact original file hash.
    copyFileSync(src, saveDialogResult.filePath)
    return true
  })

  handle('nai:copyImage', async (_e, name: string) => {
    const src = imagePath(name)
    if (!src) {
      return false
    }
    const bytes = imageBytesWithRecipe(name)
    const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' })
    // A clipboard file snapshot survives deletion/temporary-library cleanup after copying.
    const directory = clipboardDirectory(true)
    const original = join(directory, `${createHash('sha256').update(bytes).digest('hex')}.png`)
    const previous = lstatSync(original, { throwIfNoEntry: false })
    if (previous && !previous.isFile()) {
      throw new Error('快照路径不是常规文件')
    }
    writeFileAtomic(original, bytes)
    // Image-only receivers get a compatible bitmap; file-aware receivers get the exact
    // encoded PNG, including text chunks, generation recipe and alpha-channel metadata.
    copyingSnapshots++
    snapshotRevision++
    let copied = false
    try {
      await clipboard.write([
        new ClipboardItem({
          'image/png': blob,
          'text/uri-list': new Blob([pathToFileURL(original).href + '\r\n']),
        }),
      ])
      copied = true
    } finally {
      copyingSnapshots--
      cleanClipboardSnapshots(copied ? original : undefined)
    }
    return true
  })

  handle('nai:reveal', (_e, name?: string) => {
    const src = name ? imagePath(name) : null
    if (src) {
      shell.showItemInFolder(src)
    } else {
      shell.openPath(imageLibraryDir()).catch((error) => console.error(error))
    }
  })

  handle('nai:delete', async (_e, name: string) => {
    try {
      return await deleteUnreferencedImage(name)
    } finally {
      send('gallery:changed', null)
      notifyAppChanged()
    }
  })
}
