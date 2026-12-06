import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { IMAGE_IMPORT_LIMIT } from '../../../shared/images/import'

export function checkDirectory(path: string) {
  if (!lstatSync(path).isDirectory() || relative(path, realpathSync.native(path)) !== '') {
    throw new Error('受管目录不能经过链接')
  }
}

/** Open the checked regular file once. A growing file must never grow our allocation. */
export function readBoundedFile(path: string, limit: number, root?: string): Buffer {
  if (
    !isAbsolute(path) ||
    (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(path) || path.slice(2).includes(':')))
  ) {
    throw new Error('请提供本机文件的绝对路径')
  }
  const file = resolve(path)
  if (root) {
    const child = relative(root, file)
    if (!child || child === '..' || child.startsWith('..' + sep) || isAbsolute(child)) {
      throw new Error('文件不在允许的目录内')
    }
  }
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > limit || relative(file, realpathSync.native(file)) !== '') {
    throw new Error(`须为常规文件，路径不能经过链接，大小不能超过 ${limit} 字节`)
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (
      !opened.isFile() ||
      opened.dev !== stat.dev ||
      opened.ino !== stat.ino ||
      opened.size !== stat.size ||
      relative(file, realpathSync.native(file)) !== ''
    ) {
      throw new Error('文件在打开时发生变化')
    }
    const bytes = Buffer.allocUnsafe(opened.size)
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (!count) {
        throw new Error('读取时文件被截断')
      }
      offset += count
    }
    if (fstatSync(fd).size !== bytes.length) {
      throw new Error('读取时文件大小发生变化')
    }
    return bytes
  } finally {
    closeSync(fd)
  }
}

const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
export function readImageFile(path: string, formats: 'png' | 'any', root?: string): Buffer {
  const extension = extname(path).toLowerCase()
  if (!(formats === 'png' ? ['.png'] : ['.png', '.jpg', '.jpeg', '.webp']).includes(extension)) {
    throw new Error('图片扩展名无效')
  }
  const bytes = readBoundedFile(path, IMAGE_IMPORT_LIMIT, root)
  if (extension === '.png' && bytes.subarray(0, 8).equals(pngSignature)) {
    return bytes
  }
  if (
    extension === '.webp' &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return bytes
  }
  if (
    ['.jpg', '.jpeg'].includes(extension) &&
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes[2] === 255
  ) {
    return bytes
  }
  throw new Error('图片文件头与扩展名不匹配')
}
