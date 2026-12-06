import { computed, watch, type Ref } from 'vue'
import type { ReverseModel, ReverseStatus } from '@shared/reverse/types'
import { taskIsActive } from '@shared/tasks/model'
import { cleanErr } from '../../shared/lib/format'
import { reportError } from '../../shared/lib/notifications'
import { shellState } from '../../shared/state/shell'
import { taskState } from '../../shared/state/tasks'
interface ModelManagerHost {
  status: Ref<ReverseStatus | undefined>
  selection: Ref<ReverseModel[]>
  error: Ref<string>
  actionBusy: Ref<boolean>
  cancelRequested: Ref<boolean>
  modelsOpen: Ref<boolean>
  shouldPoll: () => boolean
}
export function useModelManager(host: ModelManagerHost) {
  const { status, selection, error, actionBusy, cancelRequested, modelsOpen } = host
  let polling = false
  let request = 0
  async function refresh() {
    const current = ++request
    polling = true
    try {
      const result = await window.api.reverseStatus([...selection.value])
      if (request === current) {
        status.value = result
      }
    } catch (e) {
      if (request === current) {
        error.value = cleanErr(e)
      }
    } finally {
      if (request === current) {
        polling = false
      }
    }
  }
  async function manage(action: 'install' | 'import' | 'cancel' | 'remove') {
    error.value = ''
    actionBusy.value = true
    if (action !== 'cancel') {
      cancelRequested.value = false
    }
    try {
      if (action === 'install') {
        status.value = await window.api.reverseInstall([...selection.value])
      } else if (action === 'import') {
        status.value = await window.api.reverseImport([...selection.value])
      } else if (action === 'cancel') {
        cancelRequested.value = true
        await window.api.reverseCancel()
      } else {
        await window.api.reverseRemove([...selection.value])
        modelsOpen.value = false
      }
      await refresh()
    } catch (e) {
      error.value = cleanErr(e)
    } finally {
      actionBusy.value = false
    }
  }

  const visible = computed(() => shellState.tab === 'reverse' && host.shouldPoll())
  const hasReverseTask = computed(() =>
    taskState.tasks.some((task) => task.kind.startsWith('reverse-') && taskIsActive(task)),
  )
  watch(
    [visible, hasReverseTask],
    ([active, working], [, wasWorking], onCleanup) => {
      // A task can finish after leaving the page. Clear its busy state from that event.
      if (active || (wasWorking && !working)) {
        void refresh().catch(reportError)
      }
      if (active && working) {
        const timer = setInterval(() => {
          if (!polling) {
            void refresh().catch(reportError)
          }
        }, 900)
        onCleanup(() => clearInterval(timer))
      }
    },
    { immediate: true, flush: 'sync' },
  )
  return { refresh, manage }
}
