import { createHash } from 'node:crypto'
import { previewTagTranslations } from '../../../modules/prompts/translator'
import { optimizePrompt } from '../../../modules/prompts/optimizer'
import { previewPrompt, reviewPrompt } from '../../../modules/prompts/previewer'
import { composeSkills, getConfig } from '../../../modules/skills/service'
import {
  PARAM_PROPS,
  PROMPT_PROPS,
  READ_ONLY,
  aiGate,
  bool,
  characters,
  json,
  num,
  sizeNotes,
  str,
  ucPreset,
  version,
} from '../tool-input'
import type { McpTool } from '../types'
import { AGENT_GUIDE } from './guides'

export function createPromptGuideTool(): McpTool {
  return {
    name: 'prompt_guide',
    title: '提示词规范',
    description:
      '返回工具使用说明（工作流、交付格式、参数要点），以及用户在软件里启用的 NovelAI 提示词 Skill（按优先级排列，附优先级取舍总则）。写提示词前先读一遍。',
    inputSchema: {
      type: 'object',
      properties: {
        version: PROMPT_PROPS.version,
        detail: {
          type: 'string',
          enum: ['full', 'summary'],
          description:
            '默认 full。仅探索工具时可用 summary 获取规则目录与指纹；实际写提示词前仍需读取相关完整规则。',
        },
      },
    },
    annotations: READ_ONLY,
    run: async (argumentsRecord) => {
      const composed = composeSkills('optimize', version(argumentsRecord.version))
      const text = AGENT_GUIDE + composed.text
      return argumentsRecord.detail === 'summary'
        ? json({
            fingerprint: createHash('sha256')
              .update(text + composed.snapshot.digest)
              .digest('hex'),
            version: version(argumentsRecord.version),
            guide:
              '先读 core 与下列启用规则，再查词、编排、analyze_prompt 复核；生成必须获得用户授权。用 get_skill 读取正文，或 prompt_guide(detail:full)。',
            skills: getConfig()
              .filter(
                (skill) =>
                  skill.enabled &&
                  ['optimize', 'all'].includes(skill.scope) &&
                  (skill.model === 'all' || skill.model === version(argumentsRecord.version)),
              )
              .map((skill) => ({ id: skill.id, name: skill.name, chars: skill.chars })),
          })
        : text
    },
  }
}

export function createAnalyzePromptTool(): McpTool {
  return {
    name: 'analyze_prompt',
    title: '检查整套提示词',
    description:
      '不调用 AI。逐段核对本地收录、分类、别名、画师串、权重及闭合风险，检查正负面和预设冲突、冗余与模型适配，并联网查询角色、画师和作品统计。未收录不代表无效。',
    inputSchema: {
      type: 'object',
      properties: { ...PROMPT_PROPS, ...PARAM_PROPS },
      required: ['base'],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async (argumentsRecord, signal) => {
      const report = await reviewPrompt(
        {
          base: str(argumentsRecord.base),
          negative: str(argumentsRecord.negative),
          characters: characters(argumentsRecord.characters, { preserveSlots: true }),
          params: {
            width: num(argumentsRecord.width, 832, 64, 4096),
            height: num(argumentsRecord.height, 1216, 64, 4096),
            qualityTags: bool(argumentsRecord.quality_tags, true),
            qualityMode: argumentsRecord.quality_mode === 'light' ? 'light' : 'standard',
            ucPreset: ucPreset(argumentsRecord.uc_preset),
          },
          expectation: '',
          version: version(argumentsRecord.version),
        },
        signal,
      )
      const notes = sizeNotes(argumentsRecord)
      return notes.length
        ? `## 参数调整\n${notes.map((text) => `- ${text}`).join('\n')}\n\n${report}`
        : report
    },
  }
}

export function createOptimizePromptTool(): McpTool {
  return {
    name: 'optimize_prompt',
    title: '智能优化（内置 AI）',
    description:
      '调用内置 AI 优化已有提示词，默认保护画师串，保留可匹配的角色 id 与空位。用 mode=semantic 将描述转成整套提示词。结果含 protected_artists、warnings、stabilized 及各字段改动和依据。未接管时会消耗配置接口额度。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['optimize', 'semantic'],
          description: 'optimize = 优化现有提示词；semantic = 描述转提示词',
        },
        instruction: {
          type: 'string',
          description: 'optimize 时为额外要求；semantic 时为画面描述',
        },
        allow_artist_changes: {
          type: 'boolean',
          description:
            '已有稿默认保留画师和疑似画师的完整权重组，仅在用户明确要求改画师时本轮传 true。',
        },
        ...PROMPT_PROPS,
        quality_mode: PARAM_PROPS.quality_mode,
        quality_tags: {
          ...PARAM_PROPS.quality_tags,
          description: '当前质量词开关；需与 uc_preset 一同提供，未提供完整设置时不假定预设状态',
        },
        uc_preset: {
          ...PARAM_PROPS.uc_preset,
          description: '当前 UC 预设；需与 quality_tags 一同提供，未提供完整设置时不假定预设状态',
        },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    gate: aiGate,
    run: async (argumentsRecord, signal, progress) => {
      const optimization = await optimizePrompt(
        {
          mode: argumentsRecord.mode === 'semantic' ? 'semantic' : 'optimize',
          allowArtistChanges: argumentsRecord.allow_artist_changes === true,
          prompt: str(argumentsRecord.base),
          negative: str(argumentsRecord.negative),
          characters: characters(argumentsRecord.characters, { preserveSlots: true }),
          instruction: str(argumentsRecord.instruction),
          version: version(argumentsRecord.version),
          ...(typeof argumentsRecord.quality_tags === 'boolean' &&
          typeof argumentsRecord.uc_preset === 'string'
            ? {
                promptPresets: {
                  qualityTags: argumentsRecord.quality_tags,
                  qualityMode: argumentsRecord.quality_mode === 'light' ? 'light' : 'standard',
                  ucPreset: ucPreset(argumentsRecord.uc_preset),
                },
              }
            : {}),
        },
        progress ?? (() => {}),
        signal,
      )
      const semantic = argumentsRecord.mode === 'semantic'
      return json({
        positive: optimization.positive,
        negative: optimization.negative,
        characters: optimization.characters,
        assessment: optimization.notes,
        changes: optimization.changes,
        invalid: optimization.invalid,
        dropped: optimization.dropped,
        fidelity: optimization.fidelity,
        verdict: optimization.verdict ?? 'changes',
        verdict_reason: optimization.verdictReason ?? '',
        stabilized: optimization.stabilized ?? [],
        protected_artists: optimization.protectedArtists ?? [],
        warnings: optimization.warnings ?? [],
        ...(semantic
          ? {
              note: '语义转换没有原提示词可比对，dropped 为 null 不代表无遗漏；请对照描述逐项核对年龄、数量、左右、归属、画面文字等要求是否写进了实际提示词',
            }
          : {}),
      })
    },
  }
}

export function createTranslationPreviewTool(): McpTool {
  return {
    name: 'preview_tag_translations',
    title: '预览标签翻译',
    description:
      '在本机词库核对 1 到 24 个标签，逐项传普通英文 tag。跳过画师及未收录项，别名按本机索引查询。调用与词库相同的 AI 翻译流程，只给出译名候选，不更新词库。未接管时会消耗配置接口的额度。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tags: {
          type: 'array',
          minItems: 1,
          maxItems: 24,
          items: { type: 'string', minLength: 1, maxLength: 256 },
        },
      },
      required: ['tags'],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    gate: aiGate,
    run: async (args, signal) => json(await previewTagTranslations(args.tags as string[], signal)),
  }
}

export function createPreviewPromptTool(): McpTool {
  return {
    name: 'preview_prompt',
    title: '画面推测（内置 AI）',
    description:
      '调用应用当前 AI 推测这套提示词会画出什么，并给出风险和建议（带依据）。expectation 填想要的效果时会对比差距。未接管时会消耗配置接口额度。',
    inputSchema: {
      type: 'object',
      properties: {
        ...PROMPT_PROPS,
        ...PARAM_PROPS,
        expectation: { type: 'string', description: '想要的效果（可空）' },
      },
      required: ['base'],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    gate: aiGate,
    run: async (argumentsRecord, signal, progress) => {
      const notes = sizeNotes(argumentsRecord)
      const preview = await previewPrompt(
        {
          base: str(argumentsRecord.base),
          negative: str(argumentsRecord.negative),
          characters: characters(argumentsRecord.characters, { preserveSlots: true }),
          params: {
            width: num(argumentsRecord.width, 832, 64, 4096),
            height: num(argumentsRecord.height, 1216, 64, 4096),
            qualityTags: bool(argumentsRecord.quality_tags, true),
            qualityMode: argumentsRecord.quality_mode === 'light' ? 'light' : 'standard',
            ucPreset: ucPreset(argumentsRecord.uc_preset),
          },
          expectation: str(argumentsRecord.expectation),
          version: version(argumentsRecord.version),
        },
        progress ?? (() => {}),
        signal,
      )
      return json(notes.length ? { paramNotes: notes, ...preview } : preview)
    },
  }
}
