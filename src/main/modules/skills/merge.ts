import { createHash } from 'node:crypto'
import { existsSync, readFileSync, lstatSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  mergeSkillFile,
  selectedSkillHunks,
  type SkillComparison,
  type SkillMergeRequest,
} from '../../../shared/skills/merge'
import { missingSkillLinks } from '../../../shared/skills/references'
import { BUILTINS, BUNDLED_USER_SKILLS } from './catalog'
import { diffSkillFile } from './diff'
import { parseFrontmatter, asScope } from './metadata'
import { readPackage } from './package-files'
import { bundledUserSkillPath } from './paths'
import { builtinDoc, packageRoot, userDoc, userFile, writeUserEntry } from './repository'

function comparisonSources() {
  const builtins = BUILTINS.map((spec) => builtinDoc(spec))
  const templates = BUNDLED_USER_SKILLS.flatMap((key) => {
    const path = bundledUserSkillPath(key)
    if (!existsSync(path)) {
      return []
    }
    const bundle = readPackage(dirname(path))
    const { meta, body } = parseFrontmatter(bundle.entry)
    return [
      {
        id: 'template:' + key,
        name: '随包模板 · ' + (meta.name || key),
        scope: asScope(meta.scope, 'all'),
        format: 'directory' as const,
        content: body,
        resources: bundle.resources,
      },
    ]
  })
  return [...builtins, ...templates]
}

function snapshot(personalId: string, builtinId?: string) {
  const doc = userDoc(personalId)
  if (!doc) {
    throw new Error('请选择仍然存在的用户 Skill，内置规则只读')
  }
  const file = userFile(personalId)
  if (lstatSync(file).isSymbolicLink()) {
    throw new Error('不支持链接文件，请先导入独立副本')
  }
  const raw = readFileSync(file, 'utf8')
  if (parseFrontmatter(raw).body !== doc.content) {
    throw new Error('读取期间文件发生变化，请重新对照')
  }
  const sources = comparisonSources()
  const builtin = builtinId
    ? sources.find((source) => source.id === builtinId)
    : (sources.find(
        (source) =>
          source.id === 'template:' + doc.id ||
          doc.name.startsWith(source.name.replace(/^.*? · /, '')),
      ) ??
      sources.find((source) => source.scope === doc.scope && source.id.startsWith('builtin:')) ??
      sources[0])
  if (!builtin?.content.trim()) {
    throw new Error('内置版本不存在或正文为空，请重选对照来源')
  }
  const files = [diffSkillFile(0, 'SKILL.md', doc.content, builtin.content)]
  const retained = new Map(
    (doc.resources ?? []).map((resource) => [resource.path.toLowerCase(), resource]),
  )
  for (const resource of builtin.resources ?? []) {
    if (resource.kind !== 'markdown') {
      continue
    }
    const key = resource.path.toLowerCase()
    const personal = retained.get(key)
    files.push(
      diffSkillFile(
        files.length,
        personal?.path ?? resource.path,
        personal?.content,
        resource.content,
      ),
    )
    retained.delete(key)
  }
  // 包含用户未选文件和元数据。保存时从磁盘复算，不信任前台传回的正文或行号。
  const revision = createHash('sha256')
    .update(
      JSON.stringify([
        personalId,
        doc.format,
        raw,
        doc.resources,
        builtin.id,
        builtin.content,
        builtin.resources,
      ]),
    )
    .digest('hex')
  const meta = ({ id, name, scope, format }: SkillComparison['personal']) => ({
    id,
    name,
    scope,
    format,
  })
  const comparison: SkillComparison = {
    personal: meta(doc),
    builtin: meta(builtin),
    sources: sources.map(meta),
    revision,
    files,
    retainedPaths: [...retained.values()].map((resource) => resource.path),
  }
  return { doc, raw, comparison }
}

export function compareSkill(personalId: string, builtinId?: string) {
  return snapshot(personalId, builtinId).comparison
}

function replaceBody(raw: string, body: string, merged: string) {
  if (!merged.trim()) {
    throw new Error('合并后正文为空，未写入')
  }
  if (body === merged.trim()) {
    return raw
  }
  const normalized = raw.replace(/\r\n/g, '\n')
  const start = normalized.lastIndexOf(body)
  if (start < 0 || !body) {
    throw new Error('个人文件的正文已变化，请重新对照')
  }
  const result = normalized.slice(0, start) + merged.trim() + normalized.slice(start + body.length)
  if (parseFrontmatter(result).body !== merged.trim()) {
    throw new Error('合并影响了文件头，请重新选择差异')
  }
  return raw.includes('\r\n') ? result.replace(/\n/g, '\r\n') : result
}

export function mergeSkill(request: SkillMergeRequest) {
  const { personalId, builtinId, revision, hunkIds } = request
  const { doc, raw, comparison } = snapshot(personalId, builtinId)
  if (!builtinId || revision !== comparison.revision) {
    throw new Error('对照期间文件已变化，未覆盖新内容。请重新对照后再合并')
  }
  const selected = selectedSkillHunks(comparison, hunkIds)
  if (!selected.size) {
    throw new Error('请先选择要合并的差异')
  }
  const entry = replaceBody(raw, doc.content, mergeSkillFile(comparison.files[0], selected))
  const resources = (doc.resources ?? []).map((resource) => ({ ...resource }))
  for (const file of comparison.files.slice(1)) {
    if (!file.hunks.some((hunk) => selected.has(hunk.id))) {
      continue
    }
    const content = mergeSkillFile(file, selected)
    const existing = resources.find((resource) => resource.path === file.path)
    if (existing) {
      existing.content = existing.content.includes('\r\n')
        ? content.replace(/\n/g, '\r\n')
        : content
    } else {
      resources.push({ kind: 'markdown', path: file.path, content })
    }
  }
  const known = new Set(missingSkillLinks(doc.content, doc.resources ?? []))
  const missing = missingSkillLinks(parseFrontmatter(entry).body, resources).filter(
    (issue) => !known.has(issue),
  )
  if (missing.length) {
    throw new Error('该改动依赖尚未加入的参考文件，请一并勾选。' + missing[0])
  }
  if (doc.format === 'directory') {
    const { warnings } = readPackage(packageRoot(personalId))
    if (warnings.length) {
      throw new Error('目录含无法安全保留的文件，已停止合并。' + warnings[0])
    }
  } else if (resources.length && existsSync(packageRoot(personalId))) {
    throw new Error('同名文件夹已存在，不能添加参考文件')
  }
  return writeUserEntry(personalId, entry, resources, doc.format)
}
