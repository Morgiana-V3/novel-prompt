import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, stat, unlink } from 'node:fs/promises'
import { extname, isAbsolute, join } from 'node:path'
import type {
  CanvasRecoveryResult,
  CanvasRecoverySession,
  CanvasRecoveryTab,
} from '../../../shared/contracts/canvas-recovery'
import { writeFileAtomicAsync } from '../../infrastructure/atomic-file'
import { dataDir } from '../../infrastructure/paths'
import {
  canvasImageSlots,
  readCanvasFile,
  saveCanvasFile,
  validateCanvasSession,
} from './canvas-project'
import { imageBytesWithRecipe, libraryImagePath } from './library'

export interface CanvasProjectBinding {
  path: string
  modified: number
}
interface RecoverySource {
  name: string
  stamp: string
  copy: string
}
interface StoredTab extends CanvasRecoveryTab {
  binding?: CanvasProjectBinding
  bundle?: string
  sources: RecoverySource[]
}
interface SessionIndex {
  version: 1
  activeId: string
  tabs: StoredTab[]
}

const maxIndexBytes = 64 * 1024 * 1024
const maxBundleBytes = 2 * 1024 * 1024 * 1024
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i
const reference = /^ref-[a-f\d]{64}\.png$/
const bundleFile = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}\.npcanvas$/i
const directory = () => join(dataDir(), 'canvas-recovery')
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

async function fileStats(path: string) {
  try {
    return await stat(path)
  } catch (error) {
    if (missing(error)) {
      return undefined
    }
    throw error
  }
}

function validateRecovery(session: CanvasRecoverySession) {
  if (
    !session ||
    !Array.isArray(session.tabs) ||
    session.tabs.length > 256 ||
    typeof session.activeId !== 'string'
  ) {
    throw new Error('画布会话索引无效或超出可恢复数量')
  }
  const ids = new Set<string>()
  for (const tab of session.tabs) {
    if (
      !tab ||
      !uuid.test(tab.id) ||
      ids.has(tab.id) ||
      typeof tab.name !== 'string' ||
      !tab.name.trim() ||
      typeof tab.chat !== 'string' ||
      ![tab.revision, tab.contentRevision, tab.saved].every(
        (value) => Number.isSafeInteger(value) && value >= 0,
      ) ||
      tab.saved > tab.contentRevision
    ) {
      throw new Error('画布恢复标签的信息不完整')
    }
    ids.add(tab.id)
    validateCanvasSession(tab.session)
    if (tab.chat) {
      JSON.parse(tab.chat)
    }
  }
  if (ids.size && !ids.has(session.activeId)) {
    throw new Error('活动画布标签已不存在')
  }
}

async function readIndex(root: string): Promise<SessionIndex> {
  const path = join(root, 'session.json')
  const info = await fileStats(path)
  if (!info) {
    return { version: 1, activeId: '', tabs: [] }
  }
  if (info.size > maxIndexBytes) {
    throw new Error('画布恢复索引超出大小限制，原记录已保留')
  }
  const index: SessionIndex = JSON.parse(await readFile(path, 'utf8'))
  if (index.version !== 1) {
    throw new Error('无法识别画布恢复记录的版本')
  }
  validateRecovery(index)
  for (const tab of index.tabs) {
    if (
      (tab.binding &&
        (!isAbsolute(tab.binding.path) ||
          extname(tab.binding.path).toLowerCase() !== '.npcanvas' ||
          !Number.isFinite(tab.binding.modified))) ||
      (tab.bundle !== undefined && !bundleFile.test(tab.bundle)) ||
      !Array.isArray(tab.sources) ||
      tab.sources.some(
        (asset) =>
          typeof asset.name !== 'string' ||
          typeof asset.stamp !== 'string' ||
          !reference.test(asset.copy),
      )
    ) {
      throw new Error('画布恢复资源清单已损坏，原记录已保留')
    }
  }
  return index
}

// The sidecar is part of a portable PNG's generation recipe.
async function sourceStamp(name: string) {
  const path = libraryImagePath(name)
  if (!path) {
    return ''
  }
  const image = await fileStats(path)
  if (!image) {
    return ''
  }
  const sidecar = await fileStats(path + '.json')
  return [
    image.size,
    image.mtimeMs,
    image.ctimeMs,
    sidecar?.size,
    sidecar?.mtimeMs,
    sidecar?.ctimeMs,
  ].join(':')
}

function canonicalName(name: string) {
  return 'ref-' + createHash('sha256').update(imageBytesWithRecipe(name)).digest('hex') + '.png'
}

function tabData(tab: CanvasRecoveryTab): CanvasRecoveryTab {
  const { id, name, revision, contentRevision, saved, session, chat } = tab
  return { id, name, revision, contentRevision, saved, session, chat }
}

async function backupTab(
  root: string,
  tab: CanvasRecoveryTab,
  previousTabs: StoredTab[],
  binding: CanvasProjectBinding | undefined,
): Promise<StoredTab> {
  const names = [...new Set(canvasImageSlots(tab.session).map((slot) => slot.name))].sort()
  const previous =
    previousTabs.find((entry) => entry.id === tab.id) ??
    previousTabs.find(
      (entry) =>
        entry.sources.length === names.length &&
        entry.sources.every((source, index) => source.name === names[index]),
    )
  const oldSources = new Map(previous?.sources.map((source) => [source.name, source]))
  const sources: RecoverySource[] = []
  const missingNames = new Set<string>()
  let unchanged = names.length === oldSources.size
  for (const name of names) {
    const previousSource = oldSources.get(name)
    let stamp = await sourceStamp(name)
    if (!stamp) {
      if (!previousSource) {
        throw new Error('画布引用的原图缺失：' + name)
      }
      missingNames.add(name)
      stamp = previousSource.stamp
    }
    if (
      !previousSource ||
      (previousSource.stamp !== stamp && canonicalName(name) !== previousSource.copy)
    ) {
      unchanged = false
    }
    sources.push({ name, stamp, copy: previousSource?.copy ?? '' })
  }
  const result: StoredTab = { ...tabData(tab), binding, sources }
  if (!sources.length) {
    return result
  }
  if (unchanged && previous?.bundle && (await fileStats(join(root, previous.bundle)))) {
    result.bundle = previous.bundle
    return result
  }
  const copy = structuredClone(tab.session)
  const slots = canvasImageSlots(copy)
  // A removed library image can still participate in a later checkpoint with newly added images.
  if (missingNames.size && previous?.bundle) {
    await readCanvasFile(join(root, previous.bundle))
    for (const slot of slots) {
      if (missingNames.has(slot.name)) {
        slot.replace(oldSources.get(slot.name)!.copy)
      }
    }
  }
  result.bundle = randomUUID() + '.npcanvas'
  await saveCanvasFile(join(root, result.bundle), copy)
  const canonical = canvasImageSlots(copy)
  const copies = new Map(slots.map((slot, i) => [slot.name, canonical[i].name]))
  for (const source of sources) {
    source.copy = copies.get(source.name)!
  }
  return result
}

async function removeUnused(root: string, tabs: StoredTab[]) {
  const keep = new Set(tabs.map((tab) => tab.bundle))
  for (const file of await readdir(root, { withFileTypes: true })) {
    if (file.isFile() && bundleFile.test(file.name) && !keep.has(file.name)) {
      await unlink(join(root, file.name)).catch(() => {})
    }
  }
}

export async function saveCanvasRecovery(
  session: CanvasRecoverySession,
  bindings: ReadonlyMap<string, CanvasProjectBinding>,
) {
  validateRecovery(session)
  const root = directory()
  await mkdir(root, { recursive: true })
  const previous = await readIndex(root)
  const tabs: StoredTab[] = []
  const counted = new Set<string>()
  try {
    let totalBytes = 0
    for (const tab of session.tabs) {
      const saved = await backupTab(root, tab, [...tabs, ...previous.tabs], bindings.get(tab.id))
      if (saved.bundle && !counted.has(saved.bundle)) {
        counted.add(saved.bundle)
        totalBytes += (await stat(join(root, saved.bundle))).size
        if (totalBytes > maxBundleBytes) {
          throw new Error('画布恢复图片总量超过 2 GB，请先将部分标签保存为项目并关闭')
        }
      }
      tabs.push(saved)
    }
    const json = JSON.stringify({ version: 1, activeId: session.activeId, tabs })
    if (Buffer.byteLength(json) > maxIndexBytes) {
      throw new Error('画布恢复记录超过 64 MB，请先保存并关闭部分标签')
    }
    await writeFileAtomicAsync(join(root, 'session.json'), json)
  } catch (error) {
    await removeUnused(root, previous.tabs).catch(() => {})
    throw error
  }
  await removeUnused(root, tabs).catch(() => {})
}

async function restoreTab(
  root: string,
  stored: StoredTab,
  warnings: string[],
  bindings: Map<string, CanvasProjectBinding>,
) {
  const tab = tabData(stored)
  if (stored.binding) {
    bindings.set(tab.id, stored.binding)
    const current = await fileStats(stored.binding.path).catch(() => undefined)
    if (current?.mtimeMs !== stored.binding.modified) {
      warnings.push(
        `「${tab.name}」的原项目已变动或移走，已保留上次画布，请另存为或重新打开磁盘项目。`,
      )
    }
  }
  const replacements = new Map<string, string>()
  for (const source of stored.sources) {
    const stamp = await sourceStamp(source.name)
    if (stamp === source.stamp) {
      continue
    }
    if (stamp) {
      if (source.copy === canonicalName(source.name)) {
        continue
      }
    }
    replacements.set(source.name, source.copy)
  }
  if (replacements.size && stored.bundle) {
    const needsPixels = [...new Set(replacements.values())].filter(
      (name) => !libraryImagePath(name) || canonicalName(name) !== name,
    )
    if (needsPixels.length) {
      try {
        await readCanvasFile(join(root, stored.bundle))
      } catch (error) {
        if (
          !stored.binding ||
          (await fileStats(stored.binding.path))?.mtimeMs !== stored.binding.modified
        ) {
          throw error
        }
        await readCanvasFile(stored.binding.path)
      }
      if (needsPixels.some((name) => !libraryImagePath(name) || canonicalName(name) !== name)) {
        throw new Error('无法还原画布上次使用的图片')
      }
    }
    for (const slot of canvasImageSlots(tab.session)) {
      const name = replacements.get(slot.name)
      if (name) {
        slot.replace(name)
      }
    }
    tab.assetRenames = Object.fromEntries(replacements)
  }
  return tab
}

export async function restoreCanvasRecovery(
  bindings: Map<string, CanvasProjectBinding>,
): Promise<CanvasRecoveryResult> {
  const root = directory()
  const index = await readIndex(root)
  const warnings: string[] = []
  const tabs: CanvasRecoveryTab[] = []
  for (const stored of index.tabs) {
    try {
      tabs.push(await restoreTab(root, stored, warnings, bindings))
    } catch (error) {
      // Don't omit an affected label and let the next autosave drop its original backup.
      throw new Error(
        `恢复「${stored.name}」失败，已保留上次会话：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return { tabs, activeId: index.activeId, warnings }
}
