import { effectiveNoiseSchedule } from '../../../shared/generation/types'
import { referenceCaption } from '../../../shared/generation/references'
import { UC_PRESETS, joinPrompt, withQualityTags } from '../../../shared/generation/presets'
import type {
  NaiGenRequest,
  NaiImg2ImgRequest,
  NaiInpaintRequest,
  NaiVersion,
} from '../../../shared/generation/types'
import { characterCaptions } from '../../../shared/generation/character-captions'
export { characterCaptions } from '../../../shared/generation/character-captions'

export const MODEL_ID: Record<NaiVersion, string> = {
  'v4.5': 'nai-diffusion-4-5-full',
  v5: 'nai-diffusion-5-full',
}

/* ---------- 请求体 ---------- */

export function buildBody(req: NaiGenRequest, seed: number): Record<string, unknown> {
  const parameters = req.params
  const input = parameters.qualityTags
    ? withQualityTags(req.base, req.version, parameters.qualityMode)
    : req.base.trim()
  const negative = joinPrompt(req.negative, UC_PRESETS[req.version][parameters.ucPreset])
  const chars = characterCaptions(req.characters)
  const omitBinding =
    req.version === 'v5' &&
    !!parameters.preciseReferences?.length &&
    parameters.omitReferenceBindingFields === true
  return {
    input,
    model: MODEL_ID[req.version],
    action: 'generate',
    parameters: {
      ...(parameters.preciseReferences?.length && {
        director_reference_descriptions: parameters.preciseReferences.map((reference) => {
          if (omitBinding) {
            return {
              caption: { base_caption: referenceCaption(reference, req.version) },
              legacy_uc: false,
            }
          }
          const targets = reference.targetCharacterIds
          const hasTargetList = req.version === 'v5' && targets !== undefined
          const overrides = reference.bindingOverrides
          const customTargets = overrides?.targets ?? []
          const useCoords =
            overrides?.useCoords ??
            (chars.useCoords || customTargets.some((target) => target.center !== undefined))
          return {
            caption: {
              base_caption: referenceCaption(reference, req.version),
              char_captions: hasTargetList
                ? chars.positive.flatMap((caption, index) => {
                    const id = chars.list[index].id
                    if (!id || !targets.includes(id)) {
                      return []
                    }
                    const custom = customTargets.find((target) => target.characterId === id)
                    return [
                      {
                        char_caption: custom?.description ?? caption.char_caption,
                        centers: custom?.center ? [custom.center] : caption.centers,
                      },
                    ]
                  })
                : [],
            },
            ...(hasTargetList && { use_coords: useCoords, use_order: overrides?.useOrder ?? true }),
            legacy_uc: false,
          }
        }),
      }),
      params_version: 3,
      width: parameters.width,
      height: parameters.height,
      steps: parameters.steps,
      scale: parameters.scale,
      cfg_rescale: parameters.cfgRescale,
      n_samples: 1,
      seed,
      sampler: parameters.sampler,
      noise_schedule: parameters.noiseSchedule,
      // 质量词和 UC 预设已由本工具显式拼进提示词，服务端开关保持关闭，发送的内容就是最终内容
      qualityToggle: false,
      ucPreset: 3,
      negative_prompt: negative,
      sm: false,
      sm_dyn: false,
      dynamic_thresholding: false,
      legacy: false,
      legacy_v3_extend: false,
      v4_prompt: {
        caption: { base_caption: input, char_captions: chars.positive },
        ...(!omitBinding && { use_coords: chars.useCoords, use_order: true }),
      },
      v4_negative_prompt: {
        caption: { base_caption: negative, char_captions: chars.negative },
        legacy_uc: false,
      },
    },
  }
}

export function buildInpaintBody(
  req: NaiInpaintRequest,
  seed: number,
  prepared: { imageBase64: string; maskBase64: string },
): Record<string, unknown> {
  const body = buildBody(req, seed)
  const parameters = body.parameters as Record<string, unknown>
  body.action = 'infill'
  body.model = `${MODEL_ID[req.version]}-inpainting`
  Object.assign(parameters, {
    params_version: 4,
    image: prepared.imageBase64,
    mask: prepared.maskBase64,
    add_original_image: false, // 完整分辨率的选区在本地合成，确保选区外不变
    extra_noise_seed: (seed + 4_294_967_295) >>> 0,
  })
  if (req.inpaint.strength < 1) {
    parameters.img2img = { strength: req.inpaint.strength, color_correct: true }
  }
  parameters.noise_schedule = effectiveNoiseSchedule(req.version, req.params.noiseSchedule, true)
  if (req.params.sampler === 'k_euler_ancestral') {
    parameters.deliberate_euler_ancestral_bug = false
    parameters.prefer_brownian = true
  }
  return body
}

/**
 * 图生图（官方客户端的 Enhance / Variations 都走这一动作）：
 * 原图作为起点，strength 控制改动幅度，noise 为额外噪声。模型与文生图相同，不用 inpainting 模型。
 */
export function buildImg2ImgBody(
  req: NaiImg2ImgRequest,
  seed: number,
  imageBase64: string,
): Record<string, unknown> {
  const body = buildBody(req, seed)
  const parameters = body.parameters as Record<string, unknown>
  body.action = 'img2img'
  Object.assign(parameters, {
    image: imageBase64,
    strength: req.img2img.strength,
    noise: req.img2img.noise,
    extra_noise_seed: (seed + 4_294_967_295) >>> 0,
  })
  if (req.params.sampler === 'k_euler_ancestral') {
    parameters.deliberate_euler_ancestral_bug = false
    parameters.prefer_brownian = true
  }
  return body
}

/** 放大接口（官方客户端 2026-10 起固定 2 倍，使用共享的 V5 Curated 放大模型）。 */
export const UPSCALE_MODEL = 'nai-diffusion-5-curated'

export function buildUpscaleBody(imageBase64: string): Record<string, unknown> {
  return { image: imageBase64, model: UPSCALE_MODEL, declared_blur_sigma: 0 }
}
