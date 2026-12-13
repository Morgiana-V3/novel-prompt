import sharp from 'sharp'
import { IMAGE_IMPORT_LIMIT } from '../../../shared/images/import'

async function openStaticImage(bytes: Uint8Array, maxPixels: number) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > IMAGE_IMPORT_LIMIT) {
    throw new Error('请选择不超过 40 MB 的 PNG、JPEG 或 WebP 图片')
  }
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const image = sharp(source, { limitInputPixels: maxPixels })
  const metadata = await image.metadata()
  if (
    !metadata.width ||
    !metadata.height ||
    !['png', 'jpeg', 'webp'].includes(metadata.format ?? '')
  ) {
    throw new Error('请选择有效的 PNG、JPEG 或 WebP 图片')
  }
  if ((metadata.pages ?? 1) > 1) {
    throw new Error('请选择静态图片')
  }
  return { source, image, format: metadata.format }
}

/** 反推只预检解码，不转码；保留 PNG 生成记录及 JPEG 的方向信息。 */
export async function inspectReferenceType(bytes: Uint8Array) {
  const { image, format } = await openStaticImage(bytes, 24_000_000)
  await image.stats()
  if (format === 'jpeg') {
    return 'image/jpeg' as const
  }
  return format === 'webp' ? ('image/webp' as const) : ('image/png' as const)
}

/** Keep original PNG bytes so embedded generation metadata remains available. */
export async function importImageAsPng(bytes: Uint8Array, maxPixels = 24_000_000): Promise<Buffer> {
  const { source, image, format } = await openStaticImage(bytes, maxPixels)
  if (format === 'png') {
    await image.stats()
    return source
  }
  return image.autoOrient().png().toBuffer()
}
