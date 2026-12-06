import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { checkDirectory, readBoundedFile } from './file-access'
import type { McpLogEntry } from '../../../shared/contracts/mcp'
import { dataFile } from '../../infrastructure/paths'

/* ---------- 调用日志（设置页展示） ---------- */

export const LOG_FILE = 'mcp-log.jsonl'

export const LOG_KEEP = 300

export function appendLog(entry: McpLogEntry): void {
  try {
    const file = dataFile(LOG_FILE)
    checkDirectory(dirname(file))
    const existing = lstatSync(file, { throwIfNoEntry: false })
    if (existing && (!existing.isFile() || existing.size > 2 * 1024 * 1024)) {
      return
    }
    const fd = openSync(
      file,
      constants.O_RDWR |
        constants.O_CREAT |
        constants.O_APPEND |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    )
    try {
      const opened = fstatSync(fd)
      if (
        !opened.isFile() ||
        opened.nlink !== 1 ||
        (existing && (opened.ino !== existing.ino || opened.dev !== existing.dev))
      ) {
        return
      }
      writeFileSync(fd, JSON.stringify(entry) + '\n')
      if (fstatSync(fd).size > 200_000) {
        const lines = readBoundedFile(file, 2 * 1024 * 1024, dirname(file))
          .toString('utf8')
          .trim()
          .split('\n')
        ftruncateSync(fd)
        writeFileSync(fd, lines.slice(-LOG_KEEP).join('\n') + '\n')
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    /* 日志失败不影响调用 */
  }
}

export function readLog(limit = 30): McpLogEntry[] {
  const file = dataFile(LOG_FILE)
  try {
    return readBoundedFile(file, 2 * 1024 * 1024, dirname(file))
      .toString('utf8')
      .trim()
      .split('\n')
      .slice(-limit)
      .reverse()
      .map((text) => JSON.parse(text) as McpLogEntry)
  } catch {
    return []
  }
}
