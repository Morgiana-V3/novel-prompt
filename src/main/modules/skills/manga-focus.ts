// “网点”“气泡”“黑白”“panel”单独出现可能是版画、饮料、摄影或物体。弱线索保留入口，按需补读。
export function needsMangaText(text: string) {
  const intent = text
    .replace(/"(?:negative|negative_prompt|undesired_content|uc)"\s*:\s*"(?:\\.|[^"\\])*"/gi, '')
    .replace(
      /^[ \t]*(?:negative(?: prompt)?|undesired content|uc|负面(?:提示词)?|反向提示词)[ \t]*[:：].*$/gim,
      '',
    )
    .replaceAll('_', ' ')
    .replace(
      /(?:不要|不用|不做|别画|不想要|不是|避免|排除|去掉|禁止|非)\s*(?:画成|使用|做成|用)?\s*(?:黑白|日式|日系|彩色|日本){0,3}(?:漫画|分镜|条漫|漫格|多格|对白框|对话气泡|网点纸|manga|comics?|screentone)/gu,
      '',
    )
    .replace(
      /\b(?:no|not|without|avoid)\s+(?:a\s+)?(?:manga|comics?|screentone|speech bubbles?)\b/gi,
      '',
    )
  return /漫画|分镜|条漫|漫格|漫页|连环画|对白框|对话气泡|气泡对白|网点纸|マンガ|まんが|(?:双|两|多|[一二三四五六七八九十\d]+)格(?:画面|故事|连画|叙事|无字|漫|画|$|[，。、；！？\s])|\b(?:manga|comics?|screentone|yonkoma|4koma)\b|\b(?:speech|thought)[ -]bubbles?\b|\b(?:multi|two|three|four|[2-9])[ -]?panels?\b/iu.test(
    intent,
  )
}
