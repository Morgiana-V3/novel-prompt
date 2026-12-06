import type { VibeReference } from '../../shared/generation/vibes'
import type { ArtistCatalogPage, ArtistCatalogQuery } from '../../shared/artists/catalog'
import type { Img2ImgBase, NaiGenRequest } from '../../shared/generation/types'
import type { NaiImage, SavedRecipe } from '../../shared/images/types'
import type { ImageCollection } from '../../shared/images/collections'
import { invoke } from './bridge'

export const imagesApi = {
  scanReferenceCleanup: (live: string[]) => invoke('images:scan-reference-cleanup', live),
  recycleReferences: (live: string[], requested: string[]) =>
    invoke('images:recycle-references', live, requested),
  naiVibeStatuses: (entries: VibeReference[]) => invoke('nai:vibe-statuses', entries),
  naiVibeEncode: (entry: VibeReference) => invoke('nai:vibe-encode', entry),
  naiVibeReset: (entry: VibeReference) => invoke('nai:vibe-reset', entry),
  artistCatalog: (query: ArtistCatalogQuery): Promise<ArtistCatalogPage> =>
    invoke('artists:catalog', query),
  imagesImport: (bytes: Uint8Array, collectionId: string): Promise<NaiImage> =>
    invoke('images:import', bytes, collectionId),
  collectionsList: (): Promise<ImageCollection[]> => invoke('collections:list'),
  collectionsCreate: (name: string): Promise<ImageCollection> => invoke('collections:create', name),
  collectionsRename: (id: string, name: string): Promise<void> =>
    invoke('collections:rename', id, name),
  collectionsDelete: (id: string): Promise<void> => invoke('collections:delete', id),
  collectionsAssign: (names: string[], id: string): Promise<void> =>
    invoke('collections:assign', names, id),
  recipesExport: (id: string): Promise<boolean> => invoke('recipes:export', id),
  recipesList: (): Promise<SavedRecipe[]> => invoke('recipes:list'),
  recipesCreate: (name: string): Promise<SavedRecipe> => invoke('recipes:create', name),
  recipesCreateConfig: (request: NaiGenRequest, img2img?: Img2ImgBase): Promise<SavedRecipe> =>
    invoke('recipes:config', request, img2img),
  recipesCreateWorkspace: (id: string, versionId: string): Promise<SavedRecipe> =>
    invoke('recipes:workspace', id, versionId),
  imagesCleanupStatus: (): Promise<{ pending: number; message: string }> =>
    invoke('images:cleanup-status'),
  imagesCleanupRetry: (): Promise<{ pending: number; message: string }> =>
    invoke('images:cleanup-retry'),
  recipesUpdate: (
    id: string,
    patch: Pick<SavedRecipe, 'name' | 'note' | 'tags'>,
  ): Promise<SavedRecipe> => invoke('recipes:update', id, patch),
  recipesDelete: (id: string): Promise<void> => invoke('recipes:delete', id),
}
