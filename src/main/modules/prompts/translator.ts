import type { TagInfo, UpdateProgress } from '../../../shared/tags/types'
import { CATEGORY_LABEL } from '../../../shared/tags/types'
import { extractJson, paidChatError } from '../../providers/chat/client'
import { tagStore } from '../tags/store'
import { chat } from './chat'

const BATCH = 150

async function translateBatch(batch: TagInfo[], signal?: AbortSignal) {
  const list = batch.map((tag) => `${tag.name}\t${CATEGORY_LABEL[tag.category]}`).join('\n')
  const msg = await chat(
    [
      {
        role: 'system',
        content:
          '你是 Danbooru 标签翻译专家。把每个 tag 翻译成简洁准确的简体中文（2~10 字），符合二次元绘画圈常用叫法。角色/作品名用中文圈通行译名，不确定时音译或保留原名。输出 JSON：{"tag名":"中文", ...}，键必须与输入完全一致。',
      },
      { role: 'user', content: list },
    ],
    { task: 'translate', json: true, temperature: 0.2, thinking: false, signal },
  )
  const map = extractJson<Record<string, string>>(msg.content ?? '')
  const valid: Record<string, string> = Object.create(null)
  for (const tag of batch) {
    if (Object.hasOwn(map, tag.name) && typeof map[tag.name] === 'string' && map[tag.name].trim()) {
      valid[tag.name] = map[tag.name].trim()
    }
  }

  return valid
}

/** 与词库批量翻译共用模型与校验，不写入空缺翻译或覆盖已有词条。 */
export async function previewTagTranslations(names: string[], signal?: AbortSignal) {
  const batch = new Map<string, TagInfo>()
  const skipped: string[] = []
  for (const name of new Set(names)) {
    const { tag, aliasOf } = tagStore.lookup(name)
    const entry = tag ?? aliasOf
    if (!entry || entry.category === 1 || !tagStore.get(entry.name)) {
      skipped.push(name)
      continue
    }
    batch.set(entry.name, entry)
  }
  const entries = [...batch.values()]
  const translated: Record<string, string> = entries.length
    ? await translateBatch(entries, signal)
    : {}
  if (entries.length && !Object.keys(translated).length) {
    throw paidChatError('AI 未返回有效的标签翻译')
  }
  return {
    items: entries.map((entry) => ({
      name: entry.name,
      category: entry.category,
      current: entry.zh ?? '',
      suggested: translated[entry.name] ?? '',
    })),
    skipped,
  }
}

export async function aiTranslate(
  minCount: number,
  onProgress: (progress: UpdateProgress) => void,
  signal?: AbortSignal,
): Promise<number> {
  const todo = tagStore.untranslated(minCount)
  let done = 0
  for (let i = 0; i < todo.length; i += BATCH) {
    if (signal?.aborted) {
      break
    }
    const batch = todo.slice(i, i + BATCH)
    onProgress({
      stage: 'ai-translate',
      message: `AI 翻译中 ${i}/${todo.length}`,
      current: i,
      total: todo.length,
    })
    const valid = await translateBatch(batch, signal)
    const count = Object.keys(valid).length
    if (!count) {
      throw paidChatError('AI 未返回本批标签的有效翻译')
    }
    tagStore.addAiTranslations(valid)
    done += count
  }
  tagStore.refreshTranslations()
  onProgress({ stage: 'done', message: `AI 翻译完成，共 ${done} 条` })
  return done
}
