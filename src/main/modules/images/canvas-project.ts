import { createHash } from 'node:crypto'
import { open, readFile, stat, type FileHandle } from 'node:fs/promises'
import { writeFileAtomicAsync } from '../../infrastructure/atomic-file'
import {
  CANVAS_TOOLS,
  MIN_CANVAS_ZOOM,
  normalizeStoredCanvasCamera,
  MAX_CANVAS_ZOOM,
  type CanvasSession,
  type CanvasBox,
} from '../../../shared/canvas-project'
import { imageBytesWithRecipe, libraryImagePath, storeReferenceImage } from './library'
import { favoriteImagePath } from './recipes'
import { pngSize } from '../../providers/novelai/png-response'

const magic = Buffer.from('NPCANVAS1\n')
const maxImageBytes = 256 * 1024 * 1024
const maxManifest = 24 * 1024 * 1024
type Entry = { name: string; size: number }

function validBox(box: CanvasBox) {
  return (
    box &&
    Number.isSafeInteger(box.id) &&
    box.id > 0 &&
    [box.x, box.y, box.width, box.height].every(Number.isFinite) &&
    box.width > 0 &&
    box.height > 0
  )
}

export function validateCanvasSession(session: CanvasSession) {
  const camera = session?.camera
  if (
    !camera ||
    ![camera.x, camera.y, camera.zoom].every(Number.isFinite) ||
    camera.zoom < MIN_CANVAS_ZOOM ||
    camera.zoom > MAX_CANVAS_ZOOM ||
    !Array.isArray(session.images) ||
    !Array.isArray(session.operations)
  ) {
    throw new Error('画布视口或元素列表损坏')
  }
  const elements = [...session.images, ...session.operations]
  if (
    elements.length > 10000 ||
    !elements.every(validBox) ||
    new Set(elements.map((box) => box.id)).size !== elements.length
  ) {
    throw new Error('画布元素编号或尺寸无效')
  }
  for (const node of session.operations) {
    if (
      !Object.hasOwn(CANVAS_TOOLS, node.kind) ||
      typeof node.request?.base !== 'string' ||
      typeof node.request.negative !== 'string' ||
      !Array.isArray(node.request.characters) ||
      !node.request.params ||
      !node.margins ||
      !Array.isArray(node.strokes) ||
      !node.strokes.every(
        (stroke) =>
          Number.isFinite(stroke.radius) &&
          Array.isArray(stroke.points) &&
          stroke.points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y)),
      )
    ) {
      throw new Error('操作卡片数据损坏')
    }
  }
  const nextAvailable = Math.max(0, ...elements.map((box) => box.id)) + 1
  if (!Number.isSafeInteger(session.nextImageId) || session.nextImageId < nextAvailable) {
    session.nextImageId = nextAvailable
  }
}

export function canvasImageSlots(session: CanvasSession) {
  const slots = []
  const imageIds = new Set<number>()
  for (const image of session.images) {
    if (image.asset?.kind !== 'gallery' || typeof image.asset.name !== 'string') {
      throw new Error('画布图片来源无效')
    }
    imageIds.add(image.id)
    const asset = image.asset
    slots.push({
      name: asset.name,
      replace: (name: string) => {
        asset.name = name
      },
    })
  }
  for (const node of session.operations) {
    for (const output of node.outputs ?? []) {
      if (output?.asset?.kind === 'gallery' && typeof output.asset.name === 'string') {
        const asset = output.asset
        slots.push({
          name: asset.name,
          replace: (name: string) => {
            asset.name = name
          },
        })
      }
    }
    const precise = node.request.params.preciseReferences ?? []
    const vibe = node.request.params.vibeReferences ?? []
    for (const ref of [...precise, ...vibe]) {
      slots.push({
        name: ref.imageName,
        replace: (name: string) => {
          ref.imageName = name
        },
      })
    }
    if (node.referenceBindings) {
      if (!Array.isArray(node.referenceBindings)) {
        throw new Error('画布参考连线数据损坏')
      }
      node.referenceBindings = node.referenceBindings.filter((binding) => {
        if (
          !binding ||
          !Number.isSafeInteger(binding.imageId) ||
          typeof binding.imageName !== 'string'
        ) {
          return false
        }
        const references = binding.role === 'precise' ? precise : vibe
        return (
          (binding.role === 'precise' || binding.role === 'vibe') &&
          imageIds.has(binding.imageId) &&
          references.some((ref) => ref.imageName === binding.imageName)
        )
      })
      for (const binding of node.referenceBindings) {
        slots.push({
          name: binding.imageName,
          replace: (name: string) => {
            binding.imageName = name
          },
        })
      }
    }
  }
  return slots
}

export async function snapshotFavorite(id: string) {
  const path = favoriteImagePath(id)
  if (!path) {
    throw new Error('收藏的原图已缺失')
  }
  const bytes = await readFile(path)
  const size = pngSize(bytes)
  if (!size) {
    throw new Error('收藏的原图无效')
  }
  return { kind: 'gallery' as const, name: storeReferenceImage(bytes), ...size }
}

function canonicalPngName(bytes: Buffer) {
  return 'ref-' + createHash('sha256').update(bytes).digest('hex') + '.png'
}

async function portablePng(name: string) {
  const path = libraryImagePath(name)
  if (!path) {
    throw new Error('画布引用的图片缺失：' + name)
  }
  if ((await stat(path)).size > maxImageBytes) {
    throw new Error('单张画布图片超过 256 MiB：' + name)
  }
  const bytes = imageBytesWithRecipe(name)
  if (bytes.length > maxImageBytes) {
    throw new Error('单张画布图片连同配方超过 256 MiB：' + name)
  }
  return bytes
}

export async function saveCanvasFile(path: string, session: CanvasSession) {
  validateCanvasSession(session)
  const assets = new Map<string, { source: string; size: number }>()
  const originals = new Map<string, string>()
  for (const slot of canvasImageSlots(session)) {
    let name = originals.get(slot.name)
    if (!name) {
      const bytes = await portablePng(slot.name)
      name = canonicalPngName(bytes)
      if (!assets.has(name)) {
        assets.set(name, { source: slot.name, size: bytes.length })
      }
      originals.set(slot.name, name)
    }
    slot.replace(name)
  }
  const entries = Array.from(assets, ([name, asset]) => ({ name, size: asset.size }))
  const manifest = Buffer.from(JSON.stringify({ version: 1, session, entries }))
  if (manifest.length > maxManifest) {
    throw new Error('画布项目的节点与配置目录超过 24 MiB')
  }
  const length = Buffer.alloc(4)
  length.writeUInt32LE(manifest.length)
  async function* chunks() {
    yield magic
    yield length
    yield manifest
    for (const [name, asset] of assets) {
      const bytes = await portablePng(asset.source)
      if (bytes.length !== asset.size || canonicalPngName(bytes) !== name) {
        throw new Error('图片在保存期间发生变化，请重新保存画布')
      }
      yield bytes
    }
  }
  await writeFileAtomicAsync(path, chunks())
}

async function readBytes(handle: FileHandle, position: number, length: number) {
  const bytes = Buffer.allocUnsafe(length)
  let offset = 0
  while (offset < length) {
    const read = await handle.read(bytes, offset, length - offset, position + offset)
    if (read.bytesRead === 0) {
      throw new Error('画布项目数据不完整')
    }
    offset += read.bytesRead
  }
  return bytes
}

export async function readCanvasFile(path: string): Promise<CanvasSession> {
  const handle = await open(path, 'r')
  try {
    const fileSize = (await handle.stat()).size
    const header = await readBytes(handle, 0, magic.length + 4)
    if (!header.subarray(0, magic.length).equals(magic)) {
      throw new Error('无法识别此画布项目版本')
    }
    const length = header.readUInt32LE(magic.length)
    let offset = header.length + length
    if (length > maxManifest || offset > fileSize) {
      throw new Error('画布项目文件不完整或已损坏，请重新选择文件或使用备份。')
    }
    const manifest = await readBytes(handle, header.length, length)
    const parsed = JSON.parse(manifest.toString('utf8')) as {
      version: number
      session: CanvasSession
      entries: Entry[]
    }
    if (parsed.version !== 1 || !Array.isArray(parsed.entries)) {
      throw new Error('画布格式无效')
    }
    normalizeStoredCanvasCamera(parsed.session?.camera)
    validateCanvasSession(parsed.session)
    const referenced = new Set(canvasImageSlots(parsed.session).map((slot) => slot.name))
    const unique = new Set<string>()
    const entries = []
    for (const entry of parsed.entries) {
      if (
        !entry ||
        !Number.isSafeInteger(entry.size) ||
        entry.size < 24 ||
        entry.size > maxImageBytes ||
        offset + entry.size > fileSize ||
        !referenced.has(entry.name) ||
        unique.has(entry.name)
      ) {
        throw new Error('画布资源目录不完整')
      }
      unique.add(entry.name)
      entries.push({ ...entry, offset })
      offset += entry.size
    }
    if (offset !== fileSize || referenced.size !== entries.length) {
      throw new Error('画布资源目录不完整')
    }
    // Verify the entire archive before importing any of its images into the shared library.
    for (const importing of [false, true]) {
      for (const entry of entries) {
        const png = await readBytes(handle, entry.offset, entry.size)
        if (canonicalPngName(png) !== entry.name || !pngSize(png)) {
          throw new Error('画布图片校验失败')
        }
        if (importing) {
          storeReferenceImage(png, { repairDamagedCopy: true })
        }
      }
    }
    return parsed.session
  } finally {
    await handle.close()
  }
}
