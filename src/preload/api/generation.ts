import type {
  NaiFreeCheck,
  NaiGenParams,
  NaiGenRequest,
  NaiGenResult,
  NaiImg2ImgRequest,
  NaiInpaintRequest,
  NaiSubscription,
  NaiAccountReading,
  NaiVersion,
} from '../../shared/generation/types'
import type { ImageRecipe, NaiImage } from '../../shared/images/types'
import { invoke, on } from './bridge'

export const generationApi = {
  naiImportReference: (source: Uint8Array | string): Promise<string> =>
    invoke('nai:import-reference', source),
  naiRetain: (name: string): Promise<NaiImage> => invoke('nai:retain', name),
  naiRecipe: (name: string): Promise<ImageRecipe | null> => invoke('nai:recipe', name),
  naiSubscription: (): Promise<NaiAccountReading> => invoke('nai:subscription'),
  onNaiAccountRead: (cb: (reading: NaiAccountReading) => void) => on('nai:account-read', cb),
  naiFreeCheck: (
    params: NaiGenParams,
    version: NaiVersion,
    sub?: NaiSubscription,
  ): Promise<NaiFreeCheck> => invoke('nai:freeCheck', params, version, sub),
  naiGenerate: (req: NaiGenRequest | NaiImg2ImgRequest): Promise<NaiGenResult> =>
    invoke('nai:generate', req),
  naiInpaint: (req: NaiInpaintRequest, actionId?: string): Promise<NaiGenResult> =>
    invoke('nai:inpaint', req, actionId),
  naiCancel: (): Promise<void> => invoke('nai:cancel'),
  naiList: (): Promise<NaiImage[]> => invoke('nai:list'),
  naiReadImage: (name: string): Promise<Uint8Array> => invoke('nai:readImage', name),
  naiSaveAs: (name: string): Promise<boolean> => invoke('nai:saveAs', name),
  naiCopyImage: (name: string): Promise<boolean> => invoke('nai:copyImage', name),
  naiReveal: (name?: string): Promise<void> => invoke('nai:reveal', name),
  naiDelete: (name: string): Promise<boolean> => invoke('nai:delete', name),
}
