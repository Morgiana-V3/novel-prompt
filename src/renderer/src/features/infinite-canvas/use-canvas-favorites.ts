import { computed, watch } from 'vue'
import type { SavedRecipe } from '@shared/images/types'
import { createMaterialCache, FAVORITES_BATCH, materialViewFor } from './canvas-material-cache'
import type { CanvasFavoriteAsset, CanvasSession } from './session'

export interface FavoriteMaterial {
  asset: CanvasFavoriteAsset
  imageUrl?: string
  thumbnail: string
  request: SavedRecipe['recipe']['request']
  prompt: string
}

function favoriteMaterial(recipe: SavedRecipe): FavoriteMaterial {
  const request = recipe.recipe.request
  return {
    asset: {
      kind: 'favorite',
      favoriteId: recipe.id,
      label: recipe.name,
      width: request?.params?.width,
      height: request?.params?.height,
    },
    request,
    imageUrl:
      recipe.imageUrl &&
      `${recipe.imageUrl}?v=${encodeURIComponent(recipe.contentHash ?? recipe.createdAt)}`,
    thumbnail: recipe.thumbnail?.startsWith('data:image/png;') ? recipe.thumbnail : '',
    prompt: request?.base ?? '',
  }
}

const favorites = createMaterialCache(
  async () => {
    const materials = (await window.canvasApi.recipesList()).map(favoriteMaterial)
    return { materials, byId: new Map(materials.map((item) => [item.asset.favoriteId, item])) }
  },
  (changed) => window.canvasApi.onFavoritesChanged(changed),
)

import.meta.hot?.dispose(favorites.dispose)

export function useCanvasFavorites(getSession: () => CanvasSession, isBrowsing: () => boolean) {
  const view = materialViewFor(getSession())
  const totalCount = computed(() => favorites.snapshot.value?.materials.length ?? 0)
  const hasMore = computed(() => view.favoriteCount < totalCount.value)
  const displayedFavorites = computed(
    () => favorites.snapshot.value?.materials.slice(0, view.favoriteCount) ?? [],
  )
  const selectedFavorite = computed(() => favorites.snapshot.value?.byId.get(view.favoriteId))

  function loadMore() {
    if (hasMore.value) {
      view.favoriteCount += FAVORITES_BATCH
    }
  }

  function selectFavorite(id: string) {
    view.favoriteId = id
  }

  function favoriteUrlFor(id: string) {
    const material = favorites.snapshot.value?.byId.get(id)
    if (material?.imageUrl && favorites.revision.value) {
      return `${material.imageUrl}&revision=${favorites.revision.value}`
    }
    return material?.imageUrl || material?.thumbnail
  }

  favorites.observe(
    () =>
      isBrowsing() ||
      (!favorites.snapshot.value &&
        getSession().images.some(({ asset }) => asset.kind === 'favorite')),
  )
  watch(
    favorites.snapshot,
    (snapshot) => {
      if (!snapshot) {
        return
      }
      for (const { asset } of getSession().images) {
        if (asset.kind === 'favorite') {
          const material = snapshot.byId.get(asset.favoriteId)
          if (material) {
            asset.label = material.asset.label
          }
        }
      }
    },
    { immediate: true },
  )

  return {
    loading: favorites.loading,
    error: favorites.error,
    refreshFavorites: favorites.invalidate,
    displayedFavorites,
    selectedFavorite,
    selectFavorite,
    favoriteUrlFor,
    hasMore,
    totalCount,
    loadMore,
  }
}
