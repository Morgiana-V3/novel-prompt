import { computed, toRef, watch } from 'vue'
import { DEFAULT_COLLECTION } from '@shared/images/collections'
import { createMaterialCache, GALLERY_BATCH, materialViewFor } from './canvas-material-cache'
import type { CanvasGalleryAsset, CanvasSession } from './session'

const gallery = createMaterialCache(
  async () => {
    const [library, collections] = await Promise.all([
      window.canvasApi.naiList(),
      window.canvasApi.collectionsList(),
    ])
    const images = library.filter((image) => !image.missing)
    return { images, collections, byName: new Map(images.map((image) => [image.name, image])) }
  },
  (changed) => window.canvasApi.onGalleryChanged(changed),
)

import.meta.hot?.dispose(gallery.dispose)

export function useCanvasGallery(getSession: () => CanvasSession, isBrowsing: () => boolean) {
  const view = materialViewFor(getSession())
  const collection = toRef(view, 'collection')
  const collectionOptions = computed(() => [
    { value: '', label: '全部图集' },
    ...(gallery.snapshot.value?.collections ?? []).map(({ id, name }) => ({
      value: id,
      label: name,
    })),
  ])
  const filteredImages = computed(() => {
    const images = gallery.snapshot.value?.images ?? []
    return collection.value
      ? images.filter((image) => (image.collectionId ?? DEFAULT_COLLECTION) === collection.value)
      : images
  })
  const totalCount = computed(() => filteredImages.value.length)
  const hasMore = computed(() => view.galleryCount < totalCount.value)
  const displayedAssets = computed(() =>
    filteredImages.value.slice(0, view.galleryCount).map((image): CanvasGalleryAsset => ({
      kind: 'gallery',
      name: image.name,
      modifiedAt: image.createdAt,
      width: image.width,
      height: image.height,
    })),
  )

  function versionedAsset(asset: CanvasGalleryAsset) {
    const modifiedAt = gallery.snapshot.value?.byName.get(asset.name)?.createdAt
    if (modifiedAt !== undefined && modifiedAt !== asset.modifiedAt) {
      return { ...asset, modifiedAt }
    }
    return asset
  }

  function selectCollection(id: string) {
    collection.value = id
    view.galleryCount = GALLERY_BATCH
    view.scroll.gallery = 0
  }

  function loadMore() {
    if (hasMore.value) {
      view.galleryCount += GALLERY_BATCH
    }
  }

  gallery.observe(isBrowsing)
  watch(
    gallery.snapshot,
    (snapshot) => {
      if (!snapshot) {
        return
      }
      if (collection.value && !snapshot.collections.some(({ id }) => id === collection.value)) {
        selectCollection('')
      }
      const session = getSession()
      const assets = [
        ...session.images.map((image) => image.asset),
        ...session.operations.flatMap((node) => (node.outputs ?? []).map((output) => output.asset)),
      ]
      for (const asset of assets) {
        if (asset.kind === 'gallery') {
          const record = snapshot.byName.get(asset.name)
          if (record) {
            asset.modifiedAt = record.createdAt
            if (record.width && record.height) {
              asset.width = record.width
              asset.height = record.height
            }
          }
        }
      }
    },
    { immediate: true },
  )

  return {
    loading: gallery.loading,
    error: gallery.error,
    refreshGallery: gallery.invalidate,
    versionedAsset,
    galleryRevision: gallery.revision,
    displayedAssets,
    hasMore,
    totalCount,
    loadMore,
    collection,
    collectionOptions,
    selectCollection,
  }
}
