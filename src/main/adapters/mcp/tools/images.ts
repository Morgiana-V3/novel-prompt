import { checkVibes, VIBE_SCHEMA } from '../../../../shared/generation/vibes'
import { checkReferences, REFERENCE_SCHEMA } from '../../../../shared/generation/references'
import { NAI_SAMPLERS, NAI_NOISE_SCHEDULES } from '../../../../shared/generation/types'
import { readImageFile } from '../file-access'
import type {
  Img2ImgBase,
  NaiGenParams,
  NaiGenRequest,
  NaiNoiseSchedule,
  NaiSampler,
} from '../../../../shared/generation/types'
import { FREE_MAX_PIXELS, FREE_MAX_STEPS, freeCheck } from '../../../modules/generation/costs'
import { importReferenceImage } from '../../../modules/generation/references'
import { generateImages } from '../../../modules/generation/service'
import { readAccount } from '../../../modules/generation/account-observation'
import { imagePath, listImagesPage } from '../../../modules/images/access'
import { imageCollections } from '../../../modules/images/collections'
import { reviewPromptSource } from '../../../modules/prompts/prompt-integrity'
import { readPngPrompt, recordedSampling } from '../../../modules/prompts/png-import'
import { getSettings } from '../../../modules/settings/service'
import {
  bool,
  characters,
  json,
  num,
  PARAM_PROPS,
  PROMPT_PROPS,
  READ_ONLY,
  str,
  ucPreset,
  version,
} from '../tool-input'
import type { McpTool } from '../types'

export function createNaiSubscriptionTool(): McpTool {
  return {
    name: 'nai_subscription',
    title: 'NovelAI 余额',
    description:
      '查询 NovelAI 会员、Anlas 余额与 V5 免费额度，以及默认参数（832×1216、23 步）是否满足免费生成条件。已打开的主窗口和画布同步读数。observedAt 为查询完成时间（毫秒），queryId 为本次启动内的查询序号。余额变化不能单独归因于某个任务。不会生成图片。',
    inputSchema: { type: 'object', properties: { version: PROMPT_PROPS.version } },
    annotations: { readOnlyHint: true, openWorldHint: true },
    gate: () =>
      getSettings().naiToken.trim() ? null : '需要先在 NovelPrompt 设置里填写 NovelAI Token',
    run: async (argumentsRecord, signal) => {
      const { observedAt, queryId, ...sub } = await readAccount(signal)
      return json({
        observedAt,
        queryId,
        subscription: sub,
        freeCheckForDefaults: freeCheck(
          { width: 832, height: 1216, steps: 23 },
          version(argumentsRecord.version),
          sub,
        ),
      })
    },
  }
}

/** 校验图集 id：省略时为默认图集，不存在时报错而不是悄悄改存到默认图集 */
function collection(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined
  }
  const id = String(value)
  if (!imageCollections.list().some((item) => item.id === id)) {
    throw new Error('图集不存在，请用 list_images 返回的 collections[].id')
  }
  return id
}

export function createGenerateImageTool(): McpTool {
  return {
    name: 'generate_image',
    title: 'NovelAI 生图',
    description: `用 NovelAI 文生图或图生图并保存到本机图库，返回图片文件路径。base 可明确传空字符串。传 img2img 使用指定底图；质量词和 UC 预设仍按请求设置追加。默认只允许免费操作；付费或费用未知时需要用户授权：生成前检查 Opus 会员、免费额度、总像素 ≤ ${FREE_MAX_PIXELS}、步数 ≤ ${FREE_MAX_STEPS}，不满足时须由用户授权后提交；每张生成后核对 Anlas，原预计免费但发现扣除时立即停止。confirm 仅表示执行意图，不代表付费授权。必须传 confirm: true。每次最多 4 张，逐张生成。`,
    inputSchema: {
      type: 'object',
      properties: {
        ...PROMPT_PROPS,
        ...PARAM_PROPS,
        base: {
          type: 'string',
          description: '主提示词。允许明确传空字符串，关闭 quality_tags 可保留空的主提示词',
        },
        steps: { type: 'integer', description: `步数，默认 23，免费上限 ${FREE_MAX_STEPS}` },
        scale: { type: 'number', description: 'Prompt Guidance，默认 5' },
        cfg_rescale: { type: 'number', description: 'Guidance Rescale 0~1，默认 0' },
        sampler: {
          type: 'string',
          enum: NAI_SAMPLERS,
        },
        noise_schedule: {
          type: 'string',
          enum: NAI_NOISE_SCHEDULES,
        },
        seed: { type: 'integer', description: '种子，不填随机；多张时依次 +1' },
        count: { type: 'integer', description: '张数 1~4，默认 1' },
        precise_references: REFERENCE_SCHEMA,
        vibe_references: VIBE_SCHEMA,
        img2img: {
          type: 'object',
          additionalProperties: false,
          description: '以本机图库或参考素材为底图重绘',
          properties: {
            image_name: { type: 'string', minLength: 1, description: '本机图库或参考素材文件名' },
            strength: { type: 'number', minimum: 0.01, maximum: 0.99 },
            noise: { type: 'number', minimum: 0, maximum: 0.99 },
          },
          required: ['image_name', 'strength', 'noise'],
        },
        collection_id: {
          type: 'string',
          description: '保存到哪个图集（list_images 返回的 collections[].id），省略时为默认图集',
        },
        confirm: { type: 'boolean', description: '必须为 true 才会真正提交生成' },
      },
      required: ['base', 'confirm'],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    gate: () => {
      const settings = getSettings()
      if (!settings.mcpAllowGenerate) {
        return '需要在 NovelPrompt「设置 → AI 服务 → Agent」中开启「允许生图」'
      }
      if (!settings.naiToken.trim()) {
        return '需要先在 NovelPrompt 设置里填写 NovelAI Token'
      }
      return null
    },
    run: async (argumentsRecord, signal, progress) => {
      if (argumentsRecord.confirm !== true) {
        throw new Error('需要传 confirm: true 才会生成图片')
      }
      const collectionId = collection(argumentsRecord.collection_id)
      const params: NaiGenParams = {
        width: Math.round(num(argumentsRecord.width, 832, 64, 2048) / 64) * 64,
        height: Math.round(num(argumentsRecord.height, 1216, 64, 2048) / 64) * 64,
        steps: Math.round(num(argumentsRecord.steps, 23, 1, 50)),
        scale: num(argumentsRecord.scale, 5, 0, 10),
        cfgRescale: num(argumentsRecord.cfg_rescale, 0, 0, 1),
        sampler: (str(argumentsRecord.sampler) || 'k_euler_ancestral') as NaiSampler,
        noiseSchedule: (str(argumentsRecord.noise_schedule) || 'native') as NaiNoiseSchedule,
        seed:
          argumentsRecord.seed === undefined ||
          argumentsRecord.seed === null ||
          argumentsRecord.seed === ''
            ? null
            : Math.round(num(argumentsRecord.seed, 0, 0, 4_294_967_295)),
        count: Math.round(num(argumentsRecord.count, 1, 1, 4)),
        qualityTags: bool(argumentsRecord.quality_tags, true),
        qualityMode: argumentsRecord.quality_mode === 'light' ? 'light' : 'standard',
        ucPreset: ucPreset(argumentsRecord.uc_preset),
      }
      if (argumentsRecord.precise_references !== undefined) {
        checkReferences(argumentsRecord.precise_references, version(argumentsRecord.version))
        params.preciseReferences = argumentsRecord.precise_references
      }
      if (argumentsRecord.vibe_references !== undefined) {
        checkVibes(
          argumentsRecord.vibe_references,
          version(argumentsRecord.version),
          !!params.preciseReferences?.length,
        )
        params.vibeReferences = argumentsRecord.vibe_references
      }
      const request: NaiGenRequest = {
        base: str(argumentsRecord.base),
        negative: str(argumentsRecord.negative),
        characters: characters(argumentsRecord.characters),
        params,
        version: version(argumentsRecord.version),
        collectionId,
      }
      const img2imgInput = argumentsRecord.img2img as
        { image_name: string; strength: number; noise: number } | undefined
      let img2img: Img2ImgBase | undefined
      if (img2imgInput) {
        img2img = {
          imageName: await importReferenceImage(img2imgInput.image_name),
          strength: img2imgInput.strength,
          noise: img2imgInput.noise,
        }
      }
      const generationResult = await generateImages(
        img2img ? { ...request, img2img } : request,
        progress ?? (() => {}),
        () => signal.aborted,
        {},
      )
      if (signal.aborted) {
        generationResult.stopped ??= '已停止，已完成的图片已保留'
      }
      return json({
        images: generationResult.images.map((img) => ({
          path: imagePath(img.name),
          name: img.name,
          collectionId: img.collectionId ?? collectionId,
          storage: img.storage,
          seed: img.seed,
          width: img.width,
          height: img.height,
        })),
        anlasChange: generationResult.anlasDelta ?? '未知',
        stopped: generationResult.stopped ?? null,
      })
    },
  }
}

export function createListImagesTool(): McpTool {
  return {
    name: 'list_images',
    title: '本机图库',
    description:
      '按时间从新到旧列出图库。支持 storage 分类、collection_id 图集筛选、query 文件名检索和 before_name 游标翻页。返回 items、collections（全部图集）、hasMore、nextBeforeName。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, description: '默认 20' },
        storage: { type: 'string', enum: ['temporary', 'saved', 'workspace'] },
        collection_id: { type: 'string', description: '只看某个图集；省略时为全部' },
        query: { type: 'string', maxLength: 200 },
        before_name: { type: 'string' },
      },
    },
    annotations: READ_ONLY,
    run: async (argumentsRecord) => {
      const filterCollection =
        argumentsRecord.collection_id === undefined ? '' : collection(argumentsRecord.collection_id)
      const { items, total, hasMore } = await listImagesPage({
        collectionId: filterCollection,
        storage: str(argumentsRecord.storage),
        query: str(argumentsRecord.query),
        beforeName:
          argumentsRecord.before_name === undefined ? undefined : str(argumentsRecord.before_name),
        limit: num(argumentsRecord.limit, 20, 1, 100),
      })
      return json({
        items: items.map(({ image: img, path }) => ({
          path,
          name: img.name,
          collectionId: img.collectionId,
          storage: img.storage,
          seed: img.seed,
          width: img.width,
          height: img.height,
          createdAt: new Date(img.createdAt).toISOString(),
        })),
        collections: imageCollections.list().map(({ id, name }) => ({ id, name })),
        total,
        hasMore,
        nextBeforeName: hasMore ? items.at(-1)!.image.name : null,
      })
    },
  }
}

export function createReadImagePromptTool(): McpTool {
  return {
    name: 'read_image_prompt',
    title: '读取图片里的提示词',
    description:
      '读取 PNG 里保存的提示词、角色位置和尺寸，返回原文画师组 artistGroups 与权重提醒 weightWarnings。有完整记录时 sampling 是实际采样参数，sourceKind 为来源。传图库里的 name 或 PNG 的绝对路径 path。图生图和局部重绘记录本次处理使用的提示词。',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, path: { type: 'string' } },
    },
    annotations: READ_ONLY,
    run: async (argumentsRecord) => {
      const path = str(argumentsRecord.name)
        ? imagePath(str(argumentsRecord.name))
        : str(argumentsRecord.path)
      if (!path) {
        throw new Error('找不到这张 PNG 图片')
      }
      const importedPrompt = await readPngPrompt(readImageFile(path, 'png'))
      const { locks, warnings } = reviewPromptSource(importedPrompt)
      return json({
        sampling: importedPrompt.request ? recordedSampling(importedPrompt.request) : null,
        artistGroups: locks,
        weightWarnings: warnings,
        base: importedPrompt.base,
        characters: importedPrompt.characters,
        negative: importedPrompt.negative,
        width: importedPrompt.width,
        height: importedPrompt.height,
        sourceKind: importedPrompt.imageSourceKind ?? null,
      })
    },
  }
}
