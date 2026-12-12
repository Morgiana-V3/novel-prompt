import type { NaiGenRequest } from '../../../shared/generation/types'
import { promisify } from 'node:util'
import { inflate } from 'node:zlib'
import { parsePngPrompt } from '../../../shared/prompts/import'

const inflateText = promisify(inflate)
export function readPngPrompt(bytes: Uint8Array) {
  return parsePngPrompt(bytes, inflateText)
}

/** 只公布生成记录中的实际采样字段。成品词里已包含预设，无法凭此还原当时的界面开关。 */
export function recordedSampling({ version, params }: NaiGenRequest) {
  return {
    version,
    seed: params.seed,
    width: params.width,
    height: params.height,
    steps: params.steps,
    sampler: params.sampler,
    noiseSchedule: params.noiseSchedule,
    guidance: params.scale,
    cfgRescale: params.cfgRescale,
  }
}
