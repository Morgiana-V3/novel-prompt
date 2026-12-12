import type { CanvasAiMessage } from '../../../shared/canvas-ai'
import { chat } from './chat'

import { transcriptBatches } from './canvas-transcript'

async function summarizeBatch(
  previousSummary: string | undefined,
  transcript: string,
  canvasTitle: string | undefined,
  signal?: AbortSignal,
): Promise<string> {
  const prompt = [
    previousSummary?.trim() ? `【已有早期上下文摘要】\n${previousSummary.trim()}` : '',
    `【需要新并入摘要的对话片段】\n${transcript}`,
  ]
    .filter(Boolean)
    .join('\n\n')
  const reply = await chat(
    [
      {
        role: 'system',
        content:
          '你是对话上下文压缩器。请把较早的 NovelPrompt 画布协作对话压缩成简洁、高信息密度的结构化记忆，供后续轮次继续无缝协作。\n' +
          '要求：\n' +
          '1. 保留：用户的总体创作目标、画风/画幅/模型偏好、角色外貌与服装设定、已确认或被否决的关键提示词/参数、关键画布节点 ID / 附图文件名（ref-*.png）及未完成需求。\n' +
          '2. 去除寒暄、重复解释和已过时的中间试错。\n' +
          '3. 画师串含裸名、别名、权重和分组。若需记录，逐字保留；过长时仅记录源卡编号并要求后续重新读取，禁止改写、猜补或用省略号拼出提示词。区分动作意图、成图观察与未执行的建议。摘要和历史授权都不能作为新操作授权。\n' +
          '4. 使用分点 Markdown，优先保留所有仍有效的要求和禁止项，保留条件与例外。没有冲突的早期要求逐批累积，最后只输出摘要正文。' +
          (canvasTitle ? `\n当前画布标题：${canvasTitle}` : ''),
      },
      { role: 'user', content: prompt },
    ],
    {
      task: 'summary',
      thinking: false,
      temperature: 0.2,
      allowSkillReads: false,
      signal,
    },
  )
  const text = (reply.content ?? '').trim()
  if (!text) {
    throw new Error('上下文压缩返回了空摘要')
  }
  return text
}

export async function summarizeMessagesForCompaction(
  previousSummary: string | undefined,
  messages: CanvasAiMessage[],
  canvasTitle: string | undefined,
  signal?: AbortSignal,
) {
  let summary = previousSummary
  for (const batch of transcriptBatches(messages)) {
    signal?.throwIfAborted()
    summary = await summarizeBatch(summary, batch, canvasTitle, signal)
  }
  if (!summary) {
    throw new Error('没有可压缩的历史消息')
  }
  return summary
}
