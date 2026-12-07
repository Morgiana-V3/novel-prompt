import { computed, readonly, shallowRef } from 'vue'
import { pageCurrent, type PageWorkspace } from '@shared/workspace/model'
import { shellState } from '../../shared/state/shell'

export function workspaceSummary(project: PageWorkspace) {
  const { editor } = pageCurrent(project)
  return {
    id: project.id,
    title: project.title,
    revision: project.revision,
    model: editor.model ?? project.model,
    draft: {
      base: editor.draft.base,
      negative: editor.draft.negative,
      characters: editor.draft.characters.map((character) => ({ ...character })),
    },
  }
}
export type WorkspaceSummary = ReturnType<typeof workspaceSummary>
interface WorkspaceSource {
  currentId: () => string | undefined
  projects: () => readonly WorkspaceSummary[]
  open: (id: string) => Promise<boolean>
}
const source = shallowRef<WorkspaceSource>()
export function registerWorkspaceSource(value: WorkspaceSource) {
  source.value = value
  return () => {
    if (source.value === value) {
      source.value = undefined
    }
  }
}
export const currentWorkspaceId = computed(() => source.value?.currentId())
export const openWorkspaces = computed(() => readonly(source.value?.projects() ?? []))
export async function goToWorkspace(id: string) {
  if (source.value && openWorkspaces.value.some((project) => project.id === id)) {
    shellState.tab = 'workspace'
    await source.value.open(id)
  }
}
