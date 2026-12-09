import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { CanvasCloseRequest } from '@shared/contracts/api'
import type { CanvasRecoveryTab } from '@shared/contracts/canvas-recovery'
import { useCanvasSessionMemory, restoreCanvasChat } from './use-canvas-session-memory'
import { createCanvasSession, type CanvasSession } from './session'
import {
  conversationBusy,
  hasCanvasChatDraft,
  createCanvasAiChat,
  type CanvasAiChatState,
} from './canvas-ai-chat'
import { canvasHistory } from './canvas-history'
import { runningCards } from './operations'
import { reportError, toast } from '../../shared/lib/notifications'

export interface CanvasProjectTab {
  id: string
  name: string
  session: CanvasSession
  chat: CanvasAiChatState
  revision: number
  contentRevision: number
  saved: number
  saving: boolean
}

export function isCanvasProjectDirty(tab: CanvasProjectTab) {
  return tab.contentRevision !== tab.saved
}

type CloseDecision = 'save' | 'discard' | 'cancel'
interface ClosePrompt {
  tabId: string
  title: string
  message: string
  dirty: boolean
  keepForNextOpen: boolean
}

const pendingInsertions = new WeakMap<CanvasSession, number>()

export async function trackCanvasInsertion(session: CanvasSession, insert: () => Promise<void>) {
  pendingInsertions.set(session, (pendingInsertions.get(session) ?? 0) + 1)
  try {
    await insert()
  } finally {
    const remaining = (pendingInsertions.get(session) ?? 1) - 1
    if (remaining) {
      pendingInsertions.set(session, remaining)
    } else {
      pendingInsertions.delete(session)
    }
  }
}

// Only used when closing. Camera and document edits are covered by the tab revision.
function chatCloseState(tab: CanvasProjectTab) {
  const contents = tab.chat.conversations.filter(
    (thread) => thread.messages.length || hasCanvasChatDraft(thread),
  )
  if (!contents.length) {
    return ''
  }
  return JSON.stringify(
    contents.map((thread) => [
      thread.id,
      thread.draft,
      thread.attachments,
      thread.explicitRefs,
      thread.selectedSkillIds,
      thread.contextSummary?.updatedAt ?? 0,
      thread.messages.map((message) => [message.id, !!message.proposal]),
    ]),
  )
}

export function useCanvasProjects(interactionBlocked: () => boolean) {
  const tabs = ref<CanvasProjectTab[]>([])
  const activeId = ref('')
  const active = computed(() => tabs.value.find((tab) => tab.id === activeId.value)!)
  const watchers = new Map<string, () => void>()
  const closing = ref(false)
  const closePrompt = ref<ClosePrompt>()
  const restoring = ref(true)
  const recoveryError = ref('')
  const recoveryNotice = ref('')
  const backupError = ref('')
  const memoryPaused = ref(false)
  const blocked = computed(() => restoring.value || !!recoveryError.value || closing.value)
  function noteBackupError(error: unknown) {
    backupError.value = error instanceof Error ? error.message : '写入本机画布记忆失败'
  }
  const memory = useCanvasSessionMemory(tabs, activeId, noteBackupError, () => {
    backupError.value = ''
  })
  function continueWithProjectFiles() {
    memory.cancelTimer()
    memoryPaused.value = true
    recoveryError.value = ''
    backupError.value = ''
  }
  async function retryBackup() {
    try {
      await memory.flush()
    } catch (error) {
      noteBackupError(error)
    }
  }
  let answerPrompt: ((decision: CloseDecision) => void) | undefined
  let approvedUnload: Map<string, { revision: number; chat: string }> | undefined
  let activeCloseRequest: string | undefined
  let offCloseRequest: (() => void) | undefined
  let serial = 0
  let opening = false
  function add(
    name: string,
    session: CanvasSession,
    id: string = crypto.randomUUID(),
    restored?: { tab: CanvasRecoveryTab; chat: CanvasAiChatState },
  ) {
    const tab = reactive({
      id,
      name,
      session,
      chat: restored?.chat ?? createCanvasAiChat(),
      revision: restored?.tab.revision ?? 0,
      contentRevision: restored?.tab.contentRevision ?? 0,
      saved: restored?.tab.saved ?? 0,
      saving: false,
    })
    tabs.value.push(tab)
    activeId.value = id
    const history = canvasHistory(tab.session)
    if (tab.contentRevision === tab.saved) {
      history.markSaved(history.currentMark())
    }
    const stopContentWatch = watch(
      () => [tab.session.operations, tab.session.images],
      () => {
        tab.contentRevision++
        history.capture()
        if (history.isSaved()) {
          tab.saved = tab.contentRevision
        }
      },
      { deep: true },
    )
    const stopRevisionWatch = watch(
      () => [
        tab.contentRevision,
        tab.session.camera.x,
        tab.session.camera.y,
        tab.session.camera.zoom,
      ],
      () => {
        tab.revision++
      },
    )
    watchers.set(id, () => {
      stopContentWatch()
      stopRevisionWatch()
    })
  }
  function create(title?: string) {
    if (blocked.value) {
      throw new Error('请等待画布恢复或关闭确认完成')
    }
    add(title?.trim() || '未命名画布 ' + ++serial, createCanvasSession())
    return active.value
  }
  async function open() {
    if (opening || blocked.value) {
      return
    }
    opening = true
    try {
      const id = crypto.randomUUID()
      const result = await window.canvasApi.openProject(id)
      if (result) {
        add(result.name, result.session, id)
      }
    } catch (error) {
      reportError(error)
    } finally {
      opening = false
    }
  }
  function save(saveAs = false) {
    return blocked.value ? Promise.resolve(false) : saveTab(active.value, saveAs)
  }
  async function saveTab(tab: CanvasProjectTab, saveAs = false) {
    if (tab.saving) {
      return false
    }
    tab.saving = true
    try {
      await nextTick()
      const contentRevision = tab.contentRevision
      const history = canvasHistory(tab.session)
      const savedMark = history.currentMark()
      const name = await window.canvasApi.saveProject(
        tab.id,
        tab.name,
        JSON.parse(JSON.stringify(tab.session)),
        saveAs,
      )
      if (!name) {
        return false
      }
      history.markSaved(savedMark)
      tab.saved = history.isSaved() ? tab.contentRevision : contentRevision
      tab.name = name
      toast('已保存 ' + name)
      return true
    } catch (error) {
      reportError(error)
      return false
    } finally {
      tab.saving = false
    }
  }
  function processing(tab: CanvasProjectTab) {
    return (
      tab.saving ||
      pendingInsertions.has(tab.session) ||
      tab.chat.conversations.some(conversationBusy) ||
      tab.session.operations.some((node) => runningCards.has(node))
    )
  }
  function decideClose(decision: CloseDecision) {
    const answer = answerPrompt
    answerPrompt = undefined
    closePrompt.value = undefined
    answer?.(decision)
  }

  function askToClose(
    tab: CanvasProjectTab,
    dirty: boolean,
    hasChat: boolean,
    keepForNextOpen: boolean,
  ): Promise<CloseDecision> {
    const message = dirty
      ? ['.npcanvas 包含布局、节点配置、项目图片和历史结果。AI 对话与草稿只保存在本机。']
      : []
    if (keepForNextOpen) {
      message.push('也可以保留到下次打开，画布和 AI 对话会记在这台电脑上。')
    } else if (hasChat) {
      message.push(
        memoryPaused.value
          ? '本机记忆已暂停。关闭后，本次 AI 对话和草稿无法恢复。'
          : '关闭此标签会移除它的本地 AI 对话和草稿。关闭整个画布窗口可保留这些内容。',
      )
    }
    return new Promise((resolve) => {
      answerPrompt = resolve
      closePrompt.value = {
        tabId: tab.id,
        dirty,
        keepForNextOpen,
        title: dirty ? `关闭「${tab.name}」前保存更改？` : `关闭「${tab.name}」？`,
        message: message.join('\n'),
      }
    })
  }

  function canClose(targets: CanvasProjectTab[]) {
    if (opening || interactionBlocked() || targets.some(processing)) {
      toast('请先完成当前编辑、保存或正在执行的操作')
      return false
    }
    return true
  }

  async function confirmClose(
    targets: CanvasProjectTab[],
    keepForNextOpen = false,
    preserveAll = false,
  ) {
    await nextTick()
    if (!canClose(targets)) {
      return
    }
    const approvals = new Map<string, { revision: number; chat: string }>()
    for (const tab of targets) {
      const revision = tab.revision
      const chat = chatCloseState(tab)
      const dirty = isCanvasProjectDirty(tab)
      if (!preserveAll && (dirty || (chat && !keepForNextOpen))) {
        const answer = await askToClose(tab, dirty, !!chat, keepForNextOpen)
        if (answer === 'cancel') {
          return
        }
        if (answer === 'save' && !(await saveTab(tab))) {
          return
        }
      }
      approvals.set(tab.id, { revision, chat })
    }
    await nextTick()
    if (!canClose(targets)) {
      return
    }
    if (!targets.every((tab) => approvedTab(approvals, tab))) {
      toast('确认期间画布有了新更改，请再次关闭')
      return
    }
    return approvals
  }

  function approvedTab(approvals: typeof approvedUnload, tab: CanvasProjectTab) {
    const stamp = approvals?.get(tab.id)
    return stamp?.revision === tab.revision && stamp.chat === chatCloseState(tab)
  }

  async function close(id: string) {
    const tab = tabs.value.find((item) => item.id === id)
    if (blocked.value || !tab) {
      return
    }
    closing.value = true
    try {
      if (!(await confirmClose([tab]))) {
        return
      }
      const index = tabs.value.findIndex((item) => item.id === id)
      const remaining = tabs.value.filter((item) => item.id !== id)
      const nextActive = remaining[Math.min(index, remaining.length - 1)]?.id ?? ''
      if (!memoryPaused.value) {
        try {
          await memory.flush(remaining, activeId.value === id ? nextActive : activeId.value)
        } catch (error) {
          noteBackupError(error)
          return
        }
      }
      await window.canvasApi.closeProject(id)
      watchers.get(id)?.()
      watchers.delete(id)
      tabs.value.splice(index, 1)
      if (!tabs.value.length) {
        add('未命名画布 ' + ++serial, createCanvasSession())
      } else if (activeId.value === id) {
        activeId.value = tabs.value[Math.min(index, tabs.value.length - 1)].id
      }
    } finally {
      closing.value = false
    }
  }

  async function closeWindow(request: CanvasCloseRequest) {
    const requestId = typeof request === 'string' ? request : request.requestId
    const preserve = typeof request === 'string' ? undefined : request.preserve
    if (requestId === activeCloseRequest) {
      return
    }
    if (
      closing.value ||
      restoring.value ||
      (preserve &&
        (memoryPaused.value ||
          recoveryError.value ||
          activeId.value !== preserve.tabId ||
          active.value.revision !== preserve.revision))
    ) {
      await window.canvasApi.finishCloseRequest(requestId, false)
      return
    }
    closing.value = true
    activeCloseRequest = requestId
    approvedUnload = undefined
    try {
      try {
        const targets = [...tabs.value]
        const approvals = await confirmClose(targets, !memoryPaused.value, !!preserve)
        if (approvals) {
          if (!recoveryError.value && !memoryPaused.value) {
            try {
              await memory.flush()
            } catch (error) {
              noteBackupError(error)
              throw error
            }
          }
          await nextTick()
          if (
            (!preserve || activeId.value === preserve.tabId) &&
            targets.length === tabs.value.length &&
            canClose(targets) &&
            targets.every((tab) => approvedTab(approvals, tab))
          ) {
            approvedUnload = approvals
          }
        }
      } catch (error) {
        reportError(error)
      }
      await window.canvasApi.finishCloseRequest(requestId, !!approvedUnload)
    } catch (error) {
      approvedUnload = undefined
      throw error
    } finally {
      activeCloseRequest = undefined
      closing.value = false
    }
  }

  function unload(event: BeforeUnloadEvent) {
    const approval = approvedUnload
    approvedUnload = undefined
    if (
      opening ||
      interactionBlocked() ||
      (approval && approval.size !== tabs.value.length) ||
      tabs.value.some(
        (tab) =>
          processing(tab) ||
          ((isCanvasProjectDirty(tab) || chatCloseState(tab)) && !approvedTab(approval, tab)),
      )
    ) {
      event.preventDefault()
      event.returnValue = false
    }
  }
  function shortcut(event: KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) {
      return
    }
    const key = event.key.toLowerCase()
    if (!['s', 'o', 'n', 'w'].includes(key)) {
      return
    }
    event.preventDefault()
    if (event.repeat || blocked.value) {
      return
    }
    if (key === 's') {
      save(event.shiftKey).catch(reportError)
    }
    if (key === 'n') {
      create()
    }
    if (key === 'o') {
      open().catch(reportError)
    }
    if (key === 'w') {
      close(activeId.value).catch(reportError)
    }
  }
  // Provide a stable first render while the profile's last session is loading.
  add('未命名画布 ' + ++serial, createCanvasSession())
  let restoreTask: Promise<void> | undefined
  function restore() {
    restoreTask ??= loadSession().finally(() => {
      restoreTask = undefined
    })
    return restoreTask
  }
  async function waitUntilReady() {
    await restoreTask
    if (recoveryError.value) {
      throw new Error(recoveryError.value)
    }
  }
  async function loadSession() {
    restoring.value = true
    recoveryError.value = ''
    try {
      let result = await window.canvasApi.restoreCanvasSession()
      const notices = [...result.warnings]
      if (result.archive) {
        notices.push('原始索引和项目副本位于 ' + result.archive)
      }
      const chats = new Map<string, CanvasAiChatState>()
      const unreadable: string[] = []
      for (const tab of result.tabs) {
        try {
          chats.set(tab.id, restoreCanvasChat(tab))
        } catch {
          unreadable.push(tab.id)
        }
      }
      if (unreadable.length) {
        // Preserve the original serialized conversations before enabling the next autosave.
        result = await window.canvasApi.restoreCanvasSession(unreadable)
        notices.push(...result.warnings)
        if (result.archive) {
          notices.push('原始对话副本位于 ' + result.archive)
        }
      }
      const recovered = result.tabs.map((tab) => ({
        tab,
        chat: chats.get(tab.id) ?? restoreCanvasChat(tab),
      }))
      if (recovered.length) {
        for (const stop of watchers.values()) {
          stop()
        }
        watchers.clear()
        tabs.value = []
        for (const entry of recovered) {
          const { tab } = entry
          add(tab.name, tab.session, tab.id, entry)
          const number = /^未命名画布 (\d+)$/.exec(tab.name)
          if (number) {
            serial = Math.max(serial, Number(number[1]))
          }
        }
        activeId.value =
          tabs.value.find((tab) => tab.id === result.activeId)?.id ?? tabs.value[0].id
      }
      recoveryNotice.value = [...new Set(notices)].join('\n')
      await nextTick()
    } catch (error) {
      recoveryError.value = error instanceof Error ? error.message : '无法读取本机画布记忆'
    } finally {
      restoring.value = false
    }
  }
  watch(
    () => [
      activeId.value,
      ...tabs.value.map((tab) => [
        tab.id,
        tab.name,
        tab.revision,
        tab.saved,
        tab.session.selectedId,
        tab.chat,
      ]),
    ],
    () => {
      if (!blocked.value && !memoryPaused.value) {
        memory.schedule()
      }
    },
    { deep: true },
  )
  onMounted(() => {
    restore().catch(reportError)
    offCloseRequest = window.canvasApi.onCloseRequest?.((requestId) => {
      void closeWindow(requestId).catch(reportError)
    })
    window.addEventListener('keydown', shortcut, true)
    window.addEventListener('beforeunload', unload)
  })
  onBeforeUnmount(() => {
    memory.cancelTimer()
    decideClose('cancel')
    offCloseRequest?.()
    window.removeEventListener('keydown', shortcut, true)
    window.removeEventListener('beforeunload', unload)
    for (const stop of watchers.values()) {
      stop()
    }
  })
  return {
    tabs,
    activeId,
    active,
    create,
    open,
    save,
    close,
    closing,
    blocked,
    restoring,
    recoveryError,
    recoveryNotice,
    backupError,
    memoryPaused,
    continueWithProjectFiles,
    retryBackup,
    waitUntilReady,
    restore,
    closePrompt,
    decideClose,
  }
}
