import { reactive, ref, shallowRef, watch } from 'vue'
import { cleanErr } from '../../shared/lib/format'
import { reportError } from '../../shared/lib/notifications'
import type { CanvasSession } from './session'

export const GALLERY_BATCH = 24
export const FAVORITES_BATCH = 20
export type MaterialSource = 'gallery' | 'favorites'

function newViewState() {
  return reactive({
    source: 'gallery' as MaterialSource,
    opened: false,
    visited: { gallery: false, favorites: false },
    scroll: { gallery: 0, favorites: 0 },
    collection: '',
    galleryCount: GALLERY_BATCH,
    favoriteId: '',
    favoriteCount: FAVORITES_BATCH,
  })
}

// The tab owns its browsing position even when CanvasWindow remounts its view.
const views = new WeakMap<CanvasSession, ReturnType<typeof newViewState>>()
export function materialViewFor(session: CanvasSession) {
  const existing = views.get(session)
  if (existing) {
    return existing
  }
  const view = newViewState()
  views.set(session, view)
  return view
}

export function createMaterialCache<T>(
  read: () => Promise<T>,
  subscribe: (changed: () => void) => () => void,
) {
  const snapshot = shallowRef<T>()
  const loading = ref(false)
  const error = ref('')
  const revision = ref(0)
  let loadedRevision = -1
  let unsubscribe: (() => void) | undefined

  function invalidate() {
    revision.value++
  }

  // Only one read at a time. A notification during the read supersedes its result.
  // Toggling loading back to false wakes any consumers waiting for the new revision.
  async function load() {
    const version = revision.value
    if (loading.value || loadedRevision === version) {
      return
    }
    loading.value = true
    error.value = ''
    try {
      const result = await read()
      if (revision.value === version) {
        snapshot.value = result
      }
    } catch (reason) {
      if (revision.value === version) {
        error.value = cleanErr(reason)
      }
    } finally {
      loadedRevision = version
      loading.value = false
    }
  }

  function observe(needed: () => boolean) {
    unsubscribe ??= subscribe(invalidate)
    watch(
      [needed, revision, loading],
      ([visible]) => {
        if (visible) {
          load().catch(reportError)
        }
      },
      { immediate: true },
    )
  }

  // Keep listening across the gap between keyed tab views, including while both drawers are shut.
  function dispose() {
    unsubscribe?.()
    unsubscribe = undefined
  }
  return { snapshot, loading, error, observe, invalidate, revision, dispose }
}
