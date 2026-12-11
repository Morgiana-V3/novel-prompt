import { promptFromImageTexts } from '../../../shared/prompts/import'

export async function readCommunityPost(response: Response) {
  if (!response.ok || !response.body) {
    throw new Error('无法读取官方作品记录，请确认作品仍公开后重试')
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      size += value.length
      if (size > 4 * 1024 * 1024) {
        throw new Error('官方作品记录过大')
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel()
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function communityPostPrompt(text: string, id: string) {
  const post = JSON.parse(text)
  if (post?.id !== id || post.deleted !== false || post.moderation_status !== 1) {
    throw new Error('无法导入此作品的公开记录')
  }
  const metadata = post.image?.nai_metadata
  const tags = typeof metadata === 'string' ? JSON.parse(metadata) : metadata
  if (typeof tags?.Comment !== 'string' && typeof tags?.Description !== 'string') {
    throw new Error('这件作品没有公开的生成记录')
  }
  const prompt = promptFromImageTexts({
    Comment: typeof tags.Comment === 'string' ? tags.Comment : '',
    Source: typeof tags.Source === 'string' ? tags.Source : '',
    Description: typeof tags.Description === 'string' ? tags.Description : '',
  })
  if (!prompt.base && !prompt.negative && !prompt.characters.some((c) => c.prompt || c.negative)) {
    throw new Error('作品记录中没有可导入的提示词')
  }
  return prompt
}
