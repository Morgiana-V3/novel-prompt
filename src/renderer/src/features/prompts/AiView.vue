<script setup lang="ts">
import { reportError } from '../../shared/lib/notifications'
import { promptState } from './state'
import { addFragmentLock, fragmentLabel, requireFragments } from '@shared/prompts/fragment-locks'
import { fragmentIssues, updateFragmentLocks, previewFragment } from './fragment-locks'
import { draftConflictWarnings } from '@shared/prompts/preset-warnings'
import { reviewArtistGroups } from '@shared/prompts/artist-protection'
import { settingsState } from '../settings/state'
import { usePagePresentation } from '../../shared/lib/page-presentation'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { AiCharacter, AiOptimizeResult, AiPreviousRound } from '@shared/prompts/types'
import { copy, toast } from '../../shared/lib/notifications'
import { sectionText, current } from './actions'
import { cleanErr } from '../../shared/lib/format'
import { vAutosize, resizeWithin } from '../../shared/lib/autosize'
import { type ReviewGroup, type ReviewField } from './prompt-review'
import Icon from '../../shared/ui/Icon.vue'
import RunButton from '../../shared/ui/RunButton.vue'
import Mascot from '../../shared/ui/Mascot.vue'
import EvidenceNote from './components/EvidenceNote.vue'
import AiFieldAdoption from './components/AiFieldAdoption.vue'
import AiScopedReview from './components/AiScopedReview.vue'
import AiReviewOverview from './components/AiReviewOverview.vue'
import AiModelPicker from '../settings/AiModelPicker.vue'
import ActiveSkillSummary from '../skills/public/ActiveSkillSummary.vue'
import { usePartialAdoption } from './use-partial-adoption'
import { changePreview } from './partial-adoption'
import { imageState } from '../generation/public'
import { activeTask, cancelTask } from '../../shared/state/tasks'
import { usePageShortcuts } from '../../shared/lib/shortcuts'
import {
  creationAiRequest as request,
  lockTabs,
  submittedAiRequest as sentInstruction,
  tabRef,
} from '../creation/public/session'
import { creationTabs } from '../creation/public/navigation'
import type { DesktopState, FrontendContext, FrontendRequest } from '@shared/contracts/desktop'

const { navigate, isActive, editor } = usePagePresentation()

/**
 * 一个输入框，按当前提示词自动决定做什么：
 * - 当前提示词为空：把描述生成整套提示词（semantic）
 * - 已有提示词：在它的基础上按要求修改（optimize，要求可留空 = 只做规范化检查）
 * - 已有提示词但想推倒重来：勾选「按描述重新生成」，不带当前提示词（semantic）
 * 以前的两个模式本质是同一流程，「描述转提示词」也会带上当前提示词，和「优化 + 额外要求」几乎重合。
 */
const fresh = tabRef('ai.fresh', () => false)
const lockCount = computed(() => promptState.fragmentLocks.length)
watch(lockCount, (count) => {
  if (count) {
    fresh.value = false
  }
})
const lockWarning = computed(() => {
  const issue = fragmentIssues.value[0]
  if (issue) {
    return issue.label + '中的' + issue.reason + '，请恢复原文或解锁后再优化。'
  }
  return fresh.value && lockCount.value ? '按描述重新生成前，请先解锁已有片段。' : ''
})
const allowArtistChanges = tabRef('ai.allowArtistChanges', () => false)
const requestExpanded = tabRef('ai.requestExpanded', () => false)
function toggleRequest(event: Event) {
  if (mode.value === 'optimize') {
    requestExpanded.value = (event.target as HTMLDetailsElement).open
  }
  nextTick(resizeAll).catch(reportError)
}
const hasPrompt = computed(
  () =>
    !!promptState.prompt.trim() ||
    !!promptState.negative.trim() ||
    promptState.characters.some(
      (character) => character.prompt.trim() || character.negative.trim(),
    ),
)
const mode = computed<'optimize' | 'semantic'>(() =>
  hasPrompt.value && !fresh.value ? 'optimize' : 'semantic',
)
const runLabel = computed(() => (mode.value === 'optimize' ? '优化提示词' : '生成提示词'))
const running = ref(false)
const steps = tabRef<string[]>('ai.steps', () => [])
const result = tabRef<AiOptimizeResult | null>('ai.result', () => null)
const artistGroups = computed(() => {
  const proposal = result.value
  if (!proposal?.protectedArtists?.length) {
    return []
  }
  return reviewArtistGroups(
    { base: proposal.positive, negative: proposal.negative, characters: proposal.characters },
    proposal.protectedArtists,
  ).locks
})
const resultSource = tabRef<'internal' | 'external'>('ai.resultSource', () => 'internal')
const error = tabRef('ai.error', () => '')
watch(lockWarning, (_next, previous) => {
  if (previous && error.value === previous) {
    error.value = ''
  }
})
const reviewNotes = computed(() => [
  ...new Set([...(result.value?.stabilized ?? []), ...(result.value?.warnings ?? [])]),
])
const task = computed(() => activeTask('optimize'))
function cancelRun() {
  if (task.value) {
    cancelTask(task.value.id).catch(reportError)
  }
}
let offStep: (() => void) | undefined
/** 发起请求时的提示词，用于对比改动 */
const sent = tabRef<{ base: string; negative: string; characters: AiCharacter[] } | null>(
  'ai.sent',
  () => null,
)
const partial = usePartialAdoption('ai')
const isAdopted = computed(() => partial.all.value)
const partialWarnings = computed(() => {
  const version = settingsState.settings?.naiVersion
  if (!version || !partial.selected.value.size || isAdopted.value) {
    return []
  }
  return draftConflictWarnings(
    {
      base: promptState.prompt,
      negative: promptState.negative,
      characters: promptState.characters,
    },
    version,
    promptState.params,
  )
})
/** 已达标：AI 判定且程序确认无需修改 */
const converged = computed(() => result.value?.verdict === 'converged')
/** 「按描述重新生成」不带当前提示词，也不带上一轮 */
const scratchless = () => !(fresh.value && hasPrompt.value)
/** 上一轮的输出与修改依据：只有优化模式且有结果时才带上 */
function previousRound(): AiPreviousRound | undefined {
  if (!result.value || !sent.value || mode.value !== 'optimize' || presetsChanged.value) {
    return undefined
  }
  const adoption = (): AiPreviousRound['adoption'] => {
    if (partial.stale.value) {
      return 'edited'
    }
    if (!partial.changes.value.length) {
      return 'unchanged'
    }
    if (isAdopted.value) {
      return 'all'
    }
    return partial.selected.value.size ? 'partial' : 'none'
  }
  return JSON.parse(
    JSON.stringify({
      adoption: adoption(),
      positive: result.value.positive,
      negative: result.value.negative,
      characters: result.value.characters,
      instruction: sentInstruction.value,
      changes: result.value.changes.map(({ scope, text, basis }) => ({ scope, text, basis })),
      verdict: result.value.verdict,
      reviewKey: result.value.reviewKey,
    }),
  )
}
const presetKey = () =>
  JSON.stringify([
    settingsState.settings?.naiVersion,
    promptState.params.qualityTags,
    promptState.params.qualityMode,
    promptState.params.ucPreset,
  ])
const sentPresetKey = tabRef('ai.sentPresetKey', () => '')
const presetsChanged = computed(() => !!result.value && sentPresetKey.value !== presetKey())
const stale = computed(() => partial.stale.value)

watch(mode, () => {
  if (mode.value === 'semantic') {
    allowArtistChanges.value = false
    requestExpanded.value = true
  }
  if (!running.value) {
    error.value = ''
  }
})
// 提示词被清空后「重新生成」没有意义，复位，避免下次有了内容时意外不带当前提示词
watch(hasPrompt, (value) => {
  if (!value) {
    fresh.value = false
  }
})

const leftPane = ref<HTMLElement>()
const resizeAll = () => resizeWithin(leftPane.value)

onMounted(() => {
  offStep = window.api.onAiStep('optimize', (text) => {
    if (running.value) {
      steps.value.push(text)
    }
  })
  window.addEventListener('resize', resizeAll)
})
const unlockTabs = lockTabs(() => running.value && '智能优化进行中')
onBeforeUnmount(() => {
  offStep?.()
  unlockTabs()
  window.removeEventListener('resize', resizeAll)
})

// 视图常驻但可能是隐藏状态（v-show），隐藏时量不出内容高度，切回来时重算一次
watch(
  () => isActive('ai'),
  async (active) => {
    if (!active) {
      return
    }
    await nextTick()
    resizeAll()
  },
)
// 当前提示词被其他页面整体替换时（导入、恢复历史），文本框高度要重算
watch(
  () => promptState.characters.length,
  () => nextTick(resizeAll),
)

const review = computed(() => {
  if (!sent.value || !result.value) {
    return []
  }
  return partial.review.value
})
function fieldChanges(group: ReviewGroup, field?: ReviewField) {
  return partial.changes.value.filter((change) => {
    if (!field) {
      return change.kind !== 'text' && change.pairKey === group.key
    }
    if (change.kind !== 'text') {
      return false
    }
    return group.key === 'global'
      ? change.bucket === field.key
      : change.pairKey === group.key && change.field === field.key
  })
}
/** 生图创作里的修改对比：逐段采纳，并带上前后所有角色位置用于位置对比图 */
const scopedProps = computed(() => {
  const roles = (characters: { position?: string }[] = []) =>
    characters.map((character, index) => ({
      label: `角色 ${index + 1}`,
      position: character.position ?? '',
    }))
  return {
    changes: result.value?.changes ?? [],
    changesFor: fieldChanges,
    selected: partial.selected.value,
    positions: { before: roles(sent.value?.characters), after: roles(result.value?.characters) },
    canvas: { width: promptState.params.width, height: promptState.params.height },
    // 与角色位置编辑器相同：用当前预览图做参考底图
    reference:
      imageState.currentImage?.url && imageState.positionReference.visible
        ? { url: imageState.currentImage.url, opacity: imageState.positionReference.opacity }
        : null,
  }
})

async function run() {
  await runOptimization()
}
async function runOptimization(front?: FrontendRequest) {
  if (running.value) {
    return
  }
  if (lockWarning.value) {
    error.value = lockWarning.value
    return
  }
  if (
    !settingsState.settings ||
    (!settingsState.settings.apiKey && settingsState.modelSession.mode === 'off')
  ) {
    error.value = '请先在「设置」中填写 AI 服务的 API Key'
    return
  }
  if (mode.value === 'semantic' && !request.value.trim()) {
    error.value = hasPrompt.value
      ? '重新生成需要画面描述，请在上方写下想要的画面'
      : '请先描述想要的画面，或在下方粘贴已有的提示词'
    return
  }
  const adoptionBase = current('智能优化前')
  const previous = scratchless() ? previousRound() : undefined
  running.value = true
  error.value = ''
  steps.value = []
  // 「按描述重新生成」时不带当前提示词，避免 AI 把旧内容当作要保留的部分
  const scratch = fresh.value && hasPrompt.value
  const fromDescription = mode.value === 'semantic'
  const editArtists =
    mode.value === 'optimize' &&
    (front ? front.allow_artist_changes === true : allowArtistChanges.value)
  allowArtistChanges.value = false
  const characters = scratch
    ? []
    : promptState.characters.map((character) => ({
        ...(character.id && { id: character.id }),
        prompt: character.prompt,
        negative: character.negative,
        position: character.position,
      }))
  const base = scratch ? '' : promptState.prompt
  const negative = scratch ? '' : promptState.negative
  const instruction = request.value
  const presets = presetKey()
  try {
    const next = await window.api.optimize(
      {
        mode: mode.value,
        allowArtistChanges: editArtists,
        fragmentLocks: promptState.fragmentLocks.map((lock) => ({ ...lock })),
        prompt: base,
        negative,
        characters,
        instruction,
        ...(previous ? { previous } : {}),
        version: settingsState.settings.naiVersion,
        promptPresets: {
          qualityTags: promptState.params.qualityTags,
          qualityMode: promptState.params.qualityMode,
          ucPreset: promptState.params.ucPreset,
        },
      },
      front?.actionId,
    )
    // 等待时新增的锁也立即生效，不允许旧建议覆盖新约束。
    requireFragments(promptState.fragmentLocks, current(''))
    requireFragments(
      promptState.fragmentLocks,
      { base: next.positive, negative: next.negative, characters: next.characters },
      adoptionBase,
    )
    // 新一轮成功后再替换审阅记录。中途取消或服务报错不丢失上一版及其撤销点。
    partial.reset(
      adoptionBase,
      {
        base: next.positive,
        negative: next.negative,
        characters: next.characters,
      },
      next.protectedArtists,
      fromDescription,
    )
    sent.value = { base, negative, characters }
    sentPresetKey.value = presets
    sentInstruction.value = instruction
    result.value = next
    resultSource.value = 'internal'
  } catch (error2) {
    error.value = cleanErr(error2)
  } finally {
    running.value = false
  }
}

/** 采用结果：写入当前提示词（写入前自动存历史），可选跳到下一步 */
function toggleChange(id: string) {
  if (partial.toggle(id)) {
    fresh.value = false
  }
}
function toggleChanges(ids: string[]) {
  if (partial.toggleMany(ids)) {
    fresh.value = false
  }
}

function adopt() {
  if (!result.value || !partial.adoptAll()) {
    return
  }
  fresh.value = false
  toast('已采纳全部修改，可逐项取消')
}

function undoAdopt() {
  partial.undoAll()
}

const cheerTitle = computed(() => {
  if (partialWarnings.value.length) {
    return '已部分采纳，请核对当前稿'
  }
  if (partial.selected.value.size && !isAdopted.value) {
    return `已采纳 ${partial.selected.value.size} / ${partial.changes.value.length} 项`
  }
  if (isAdopted.value) {
    return '已采用到当前提示词'
  }
  if (result.value?.warnings?.length) {
    return '有内容需要核对'
  }
  if (converged.value && !review.value.length) {
    return '本轮无需修改'
  }
  if (result.value?.invalid.length) {
    return `有 ${result.value.invalid.length} 个词条待确认`
  }
  if (result.value?.dropped?.length || result.value?.fidelity?.length) {
    return '请核对原文变化'
  }
  if (error.value || request.value !== sentInstruction.value) {
    return '上次的优化建议'
  }
  return resultSource.value === 'external' ? '外部 Agent 的建议' : '优化建议已就绪'
})
const fullText = (optimization: AiOptimizeResult) =>
  sectionText({
    base: optimization.positive,
    negative: optimization.negative,
    characters: optimization.characters,
  })

usePageShortcuts(() => isActive('ai'), {
  run,
  cancel: () => task.value && cancelTask(task.value.id),
  canCancel: () => running.value && !!task.value,
})

function desktopState(): NonNullable<DesktopState['creationAi']> {
  return JSON.parse(
    JSON.stringify({
      source: resultSource.value,
      instruction: request.value,
      resultInstruction: result.value ? sentInstruction.value : undefined,
      fresh: fresh.value,
      allowArtistChanges: allowArtistChanges.value,
      fragmentLocks: promptState.fragmentLocks,
      fragmentIssues: fragmentIssues.value,
      running: running.value,
      error: error.value,
      result: result.value,
      sent: sent.value,
      adopted: isAdopted.value,
      stale: stale.value,
      presetsChanged: presetsChanged.value,
      partialWarnings: partialWarnings.value,
      protectedArtistGroups: artistGroups.value,
      changes: partial.changes.value.map((change) => ({
        id: change.id,
        selected: partial.selected.value.has(change.id),
        bucket: change.bucket,
        group: change.group,
        label: change.label,
        kind: change.kind,
        field: change.field,
        index: change.index,
        beforePreview: changePreview(change.before, change.after),
        afterPreview: changePreview(change.after, change.before),
      })),
    }),
  )
}
async function frontendAction(input: FrontendRequest, context: FrontendContext) {
  if (running.value) {
    throw new Error('智能优化仍在运行，请等待完成或取消任务')
  }
  const identity = () =>
    JSON.stringify([
      creationTabs.activeId,
      promptState.prompt,
      promptState.negative,
      promptState.characters,
      promptState.fragmentLocks,
      presetKey(),
      request.value,
      fresh.value,
      allowArtistChanges.value,
    ])
  if (input.action === 'creation-ai-config') {
    if (input.fresh && (input.lock_fragments || input.unlock_fragments || lockCount.value)) {
      throw new Error('按描述重新生成前，请先明确解锁全部片段')
    }
    if (input.lock_fragments || input.unlock_fragments) {
      const first = input.lock_fragments?.[0]
      if (first) {
        const before = identity()
        const [lock] = addFragmentLock(current(''), [], first)
        const selected = await previewFragment(editor(), lock, () =>
          context.step(
            '正在核对' + fragmentLabel(lock) + '选区，共 ' + input.lock_fragments!.length + ' 处',
          ),
        )
        if (
          identity() !== before ||
          running.value ||
          !selected ||
          selected.text !== first.text ||
          selected.field !== first.field ||
          selected.character !== first.character ||
          (first.start !== undefined && selected.start !== first.start)
        ) {
          throw new Error('草稿或选区已变化，本次未修改片段锁')
        }
      }
      updateFragmentLocks(input.lock_fragments, input.unlock_fragments)
      if (lockCount.value) {
        fresh.value = false
      }
    }
    if (input.instruction !== undefined) {
      request.value = input.instruction
    }
    if (input.fresh !== undefined) {
      fresh.value = input.fresh
    }
    requestExpanded.value = true
    await context.step(
      lockCount.value
        ? '已锁定 ' + lockCount.value + ' 个片段，尚未调用 AI'
        : '已设置智能优化要求，尚未调用 AI',
    )
  } else if (input.action === 'creation-ai-run') {
    if (activeTask('optimize')) {
      throw new Error('请先完成当前优化或反推')
    }
    if (input.allow_artist_changes && mode.value !== 'optimize') {
      throw new Error('按描述生成时无法放开旧稿的画师保护')
    }
    if (allowArtistChanges.value && !input.allow_artist_changes) {
      throw new Error('页面已选择本次允许改画师，本轮未获授权，未执行')
    }
    const before = identity()
    const label = mode.value === 'optimize' ? '保留画师串，正在优化已有稿' : '正在按描述生成提示词'
    await context.step(input.allow_artist_changes ? '本次允许修改画师，正在运行智能优化' : label)
    if (identity() !== before || running.value || activeTask('optimize')) {
      throw new Error('要求或当前草稿已变化，本次未执行')
    }
    await runOptimization(input)
    if (error.value || !result.value) {
      throw new Error(error.value || '智能优化没有返回可审阅的结果')
    }
    await context.step('优化结果已展示，等待审阅，尚未采纳')
  } else if (input.action === 'creation-ai-propose') {
    const proposal = input.creation_proposal
    if (!proposal) {
      throw new Error('缺少外部 Agent 建议')
    }
    const prior = identity()
    await context.step('正在展示外部 Agent 建议，尚未采纳')
    if (identity() !== prior || running.value) {
      throw new Error('原稿、片段锁或要求已变化，请重新核对建议')
    }
    const before = current('外部 Agent 建议前')
    requireFragments(promptState.fragmentLocks, before)
    requireFragments(promptState.fragmentLocks, proposal.draft, before)
    const snapshot = {
      base: before.base,
      negative: before.negative,
      characters: before.characters.map(({ prompt, negative, position }) => ({
        prompt,
        negative,
        position,
      })),
    }
    const same = (['base', 'negative', 'characters'] as const).every(
      (key) => JSON.stringify(snapshot[key]) === JSON.stringify(proposal.draft[key]),
    )
    sent.value = snapshot
    sentInstruction.value = request.value
    sentPresetKey.value = presetKey()
    resultSource.value = 'external'
    error.value = ''
    steps.value = []
    result.value = {
      positive: proposal.draft.base,
      negative: proposal.draft.negative,
      characters: proposal.draft.characters,
      notes: proposal.summary,
      protectedArtists: input.protectedArtists,
      warnings: settingsState.settings
        ? draftConflictWarnings(
            proposal.draft,
            settingsState.settings.naiVersion,
            promptState.params,
          )
        : [],
      changes: proposal.changes,
      invalid: [],
      dropped: null,
      fidelity: [],
      evidence: { related: [], wiki: [], failed: [], implications: false },
      verdict: same ? 'converged' : 'changes',
      verdictReason: same ? '外部 Agent 本轮未提出提示词修改。' : undefined,
    }
    partial.reset(before, proposal.draft, input.protectedArtists, mode.value === 'semantic')
  } else if (input.action === 'creation-ai-review') {
    if (!result.value) {
      throw new Error('当前标签没有智能优化结果')
    }
    if (presetsChanged.value) {
      throw new Error('模型或预设已变化，请重新优化')
    }
    const ids = input.change_ids
    if (ids?.some((id) => !partial.changes.value.some((change) => change.id === id))) {
      throw new Error('修改项已变化，请重新读取当前结果')
    }
    const prior = identity()
    const proposal = result.value
    await context.step(
      input.decision === 'undo' ? '正在撤销已采用的 AI 修改' : '正在展示并采用 AI 修改',
    )
    if (identity() !== prior || result.value !== proposal || running.value) {
      throw new Error('建议或片段锁已变化，请重新核对本轮修改')
    }
    let ok: boolean
    if (ids) {
      ok = partial.toggleMany(
        ids.filter((id) => partial.selected.value.has(id) === (input.decision === 'undo')),
      )
    } else {
      ok = input.decision === 'undo' ? partial.undoAll() : partial.adoptAll()
    }
    if (!ok) {
      throw new Error(partial.lastError() || '当前内容与建议冲突，未覆盖手动修改，请重新优化')
    }
    if (input.decision !== 'undo') {
      fresh.value = false
    }
  }
}
defineExpose({ desktopState, frontendAction })
</script>

<template>
  <div
    id="creation-panel-ai"
    role="tabpanel"
    aria-labelledby="creation-tab-ai"
    class="view ai"
    :class="{ 'creation-awaiting': running || !result }"
  >
    <section class="pane left with-foot creation-request-pane">
      <div
        ref="leftPane"
        class="pane-body scroll compact-request"
      >
        <details
          class="field request-field"
          :open="requestExpanded || mode === 'semantic'"
          @toggle="toggleRequest"
        >
          <summary class="request-summary">
            <span>{{ mode === 'optimize' ? '修改要求（可选）' : '画面描述' }}</span>
            <span
              v-if="mode === 'optimize'"
              class="artist-mode"
              :class="{ unlocked: allowArtistChanges }"
            >
              {{ allowArtistChanges ? '本次允许改画师' : '保留画师串' }}
            </span>
          </summary>
          <div class="composer short">
            <textarea
              v-model="request"
              v-autosize
              :placeholder="
                mode === 'optimize'
                  ? '例如，只把背景换成雨夜街道，保留人物动作和构图'
                  : '例如，雨夜的花店门前，店员正把一束向日葵递给撑伞的顾客'
              "
            ></textarea>
          </div>
          <div
            v-if="hasPrompt"
            class="request-options"
          >
            <label
              v-if="mode === 'optimize'"
              class="fresh-toggle"
            >
              <input
                v-model="allowArtistChanges"
                type="checkbox"
                :disabled="running"
              />
              <span>本次允许调整画师名、顺序和权重</span>
            </label>
            <label class="fresh-toggle">
              <input
                v-model="fresh"
                type="checkbox"
                :disabled="running || !!lockCount"
              />
              <span>{{
                lockCount ? '解锁全部片段后可按描述重新生成' : '仅按描述生成，忽略当前提示词'
              }}</span>
            </label>
          </div>
        </details>
        <p
          v-if="lockWarning && error !== lockWarning"
          class="lock-warning"
          role="alert"
        >
          {{ lockWarning }}
        </p>
      </div>

      <Teleport
        defer
        to="#creation-panel-actions"
      >
        <footer
          v-show="isActive('ai')"
          class="creation-ai-actions creation-action-bar"
        >
          <div class="row run-bar">
            <AiModelPicker :disabled="running" />
            <div class="run-actions">
              <RunButton
                :label="runLabel"
                icon="sparkle"
                running-label="思考中"
                :running="running"
                :can-stop="!!task"
                :stopping="task?.status === 'cancelling'"
                stop-label="取消"
                stopping-label="正在取消"
                stop-title="取消（Esc）"
                @run="run"
                @stop="cancelRun"
              />
            </div>
          </div>
        </footer>
      </Teleport>
    </section>

    <section class="pane right scroll">
      <div
        v-if="error && error !== '已取消'"
        class="error-box"
        role="alert"
      >
        <Icon
          name="warn"
          :size="16"
        />{{ error }}
      </div>
      <p
        v-if="error === '已取消' && !result"
        class="evidence-note"
        role="status"
      >
        已取消本次优化
      </p>
      <div
        v-if="running"
        class="empty"
      >
        <Mascot
          mood="reading"
          motion="loop"
          :size="300"
        />
        <p>
          正在翻 tag 库挑词<span class="dots"><i></i><i></i><i></i></span>
        </p>
      </div>
      <div
        v-else-if="error && !result"
        class="empty"
      >
        <Mascot
          mood="shrug"
          motion="loop"
          :size="280"
        />
        <p>
          {{ error === '已取消' ? '当前稿已保留，可以修改要求后重试' : '请查看上方的错误信息' }}
        </p>
      </div>
      <div
        v-else-if="!result"
        class="empty"
      >
        <Mascot
          mood="thumbs"
          motion="loop"
          :size="280"
        />
        <strong>{{
          mode === 'semantic' ? '把画面描述写成提示词' : '先看建议，再决定改哪些'
        }}</strong>
        <p v-if="mode === 'semantic'">写下人物、动作和场景，点击「生成提示词」查看初稿。</p>
        <p v-else-if="lockCount">
          本轮会保留 {{ lockCount }} 个锁定片段，允许调整画师也不会解除锁定。
        </p>
        <p v-else-if="allowArtistChanges">本次允许修改画师串，采纳前请核对画师名、顺序和权重。</p>
        <p v-else>直接点击「优化提示词」，或展开「修改要求」指定要改的部分。</p>
        <ActiveSkillSummary feature="optimize" />
      </div>
      <template v-else>
        <p
          v-if="error || request !== sentInstruction"
          class="evidence-note previous-result"
          role="status"
        >
          {{ error === '已取消' ? '本次已取消，仍可审阅上次的建议' : '下方保留上次的建议' }}
          <span
            v-if="sentInstruction"
            :title="sentInstruction"
          >
            · {{ changePreview(sentInstruction) }}</span
          >
        </p>
        <p
          v-if="presetsChanged"
          class="evidence-note warn preset-change-note"
        >
          模型或内置预设已改变，请重新优化以更新建议。
        </p>
        <p
          v-if="stale"
          class="error-box"
        >
          部分内容已另行编辑；采纳或取消时会保留这些编辑，冲突项需重新优化。
        </p>
        <p
          v-if="partial.bulkLockConflict.value && !lockWarning"
          class="lock-warning"
          role="status"
        >
          {{ isAdopted ? '全部撤销' : '全部采纳' }}会影响锁定内容。{{
            partial.bulkLockConflict.value
          }}。仍可逐项处理其他修改。
        </p>
        <div class="cheer compact-review-heading">
          <div>
            <b>{{ cheerTitle }}</b>
          </div>
          <div
            v-if="!(converged && !review.length)"
            class="actions ml-auto"
          >
            <button
              v-if="isAdopted"
              class="btn small"
              :disabled="!!partial.bulkLockConflict.value"
              @click="undoAdopt"
            >
              <Icon
                name="undo"
                :size="13"
              />撤销采用
            </button>
            <button
              v-else
              class="btn small primary"
              :disabled="!!partial.bulkLockConflict.value"
              @click="adopt()"
            >
              <Icon
                name="check"
                :size="13"
              />全部采纳
            </button>
          </div>
        </div>
        <div
          v-if="partialWarnings.length"
          class="verdict-card"
          role="status"
        >
          <Icon
            name="warn"
            :size="15"
          />
          <div>
            <b>当前稿有用词冲突</b>
            <p
              v-for="warning in partialWarnings"
              :key="warning"
            >
              {{ warning }}
            </p>
            <p class="muted">请一起核对正向、负面和预设，再决定是否继续采纳。</p>
          </div>
        </div>
        <p
          v-if="resultSource === 'external'"
          class="muted"
        >
          来源为外部 Agent。本次已在本地核对权重，未调用内置 AI。
        </p>
        <details
          v-if="artistGroups.length"
          :open="artistGroups.length === 1 && artistGroups[0].original.length <= 180"
          class="small artist-summary"
        >
          <summary>已保留 {{ artistGroups.length }} 组画师原文和权重</summary>
          <div
            v-for="(lock, i) in artistGroups"
            :key="i"
            class="artist-lock"
          >
            <span class="muted">{{ lock.field }} · 第 {{ lock.section }} 段</span>
            <code>{{ lock.original }}</code>
          </div>
        </details>
        <p
          v-else-if="result.protectedArtists?.length"
          class="muted small artist-summary"
        >
          请核对画师原文 · {{ result.protectedArtists.join('、') }}
        </p>

        <div
          v-if="converged || result.stabilized?.length || result.warnings?.length"
          class="verdict-card"
          :class="{ converged: converged && !result.warnings?.length }"
          role="status"
        >
          <Icon
            :name="converged && !result.warnings?.length ? 'check' : 'warn'"
            :size="15"
          />
          <div>
            <b v-if="result.warnings?.length">请核对以下提示</b>
            <b v-else>{{ converged ? '本轮未发现必要修改' : '部分改写未应用' }}</b>
            <p v-if="result.verdictReason">{{ result.verdictReason }}</p>
            <p
              v-for="note in reviewNotes"
              :key="note"
              class="muted"
            >
              {{ note }}
            </p>
            <p
              v-if="converged && !result.warnings?.length"
              class="muted"
            >
              有新的画面目标或实际图片问题时再调整；无需为了继续优化而改写。
            </p>
          </div>
        </div>
        <AiReviewOverview :notes="result.notes" />
        <AiScopedReview
          id="ai-review-compare"
          role="region"
          aria-label="提示词修改对比"
          :groups="review"
          full-context
          v-bind="scopedProps"
          @toggle="toggleChange"
          @toggle-many="toggleChanges"
        >
          <template #group-adoption="{ group }">
            <AiFieldAdoption
              v-if="fieldChanges(group).length"
              :changes="fieldChanges(group)"
              :selected="partial.selected.value"
              @toggle="toggleChange"
              @toggle-many="toggleChanges"
            />
          </template>
          <template #actions="{ field }">
            <button
              v-if="field.kind === 'prompt' && field.after"
              class="icon-btn sm ml-auto"
              :title="'复制完整' + field.label"
              @click="copy(field.after)"
            >
              <Icon
                name="copy"
                :size="15"
              />
            </button>
          </template>
        </AiScopedReview>
        <p
          v-if="!review.length && !converged"
          class="muted"
        >
          提示词没有变化。
        </p>

        <div class="ai-explanations">
          <div
            v-if="result.invalid.length"
            class="result-card warn-card"
            style="--d: 200ms"
          >
            <div class="result-head">
              <span class="group-badge alias"
                ><Icon
                  name="warn"
                  :size="14"
              /></span>
              <h3>本地词库待确认</h3>
            </div>
            <div class="notes">{{ result.invalid.join(', ') }}</div>
            <p class="muted small">
              这里列出未收录的词或别名。请结合上下文判断，专名和英文描述可以保留。
            </p>
          </div>

          <div
            v-if="result.fidelity?.length"
            class="result-card warn-card"
            style="--d: 210ms"
          >
            <div class="result-head">
              <span class="group-badge alias"
                ><Icon
                  name="warn"
                  :size="14"
              /></span>
              <h3>画面文字被改写了，请手动恢复原文</h3>
            </div>
            <div class="notes">{{ result.fidelity.join('；') }}</div>
          </div>

          <div
            v-if="result.dropped?.length"
            class="result-card warn-card"
            style="--d: 220ms"
          >
            <div class="result-head">
              <span class="group-badge alias"
                ><Icon
                  name="warn"
                  :size="14"
              /></span>
              <h3>以下原文有变化，未找到对应说明</h3>
            </div>
            <div class="notes">{{ result.dropped?.join(', ') }}</div>
            <p class="muted small">请对照修改前后，核对这些细节是否遗漏或改写。</p>
          </div>

          <EvidenceNote
            v-if="resultSource === 'internal'"
            :info="result.evidence"
          />
        </div>

        <div class="row">
          <button
            class="btn"
            @click="copy(fullText(result))"
          >
            <Icon
              name="copy"
              :size="15"
            />复制全部
          </button>
          <button
            class="btn"
            @click="navigate('compare')"
          >
            <Icon
              name="compare"
              :size="15"
            />检查当前提示词
          </button>
          <button
            class="btn"
            @click="navigate('preview')"
          >
            <Icon
              name="eye"
              :size="15"
            />推测当前画面
          </button>
          <button
            class="btn accent"
            @click="navigate('generate')"
          >
            <Icon
              name="image"
              :size="15"
            />查看图片
          </button>
        </div>
      </template>
    </section>
  </div>
</template>

<style scoped>
.lock-warning {
  margin: 6px 0 0;
  color: var(--bad);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.artist-mode {
  margin-left: auto;
  color: var(--ok);
}

.artist-mode.unlocked {
  color: var(--alias);
}

.artist-summary {
  overflow-wrap: anywhere;
}

.previous-result {
  overflow-wrap: anywhere;
}

.artist-summary summary {
  color: var(--ok);
  cursor: pointer;
}

.artist-lock {
  margin-top: 8px;
}

.artist-lock code {
  display: block;
  margin-top: 4px;
  white-space: pre-wrap;
  user-select: text;
}

.compact-review-heading {
  padding: 0;
  border: 0;
  background: transparent;
  min-height: 0;
}

.ai-explanations {
  display: grid;
  gap: 16px;
}

.compact-request {
  padding: 8px 16px;
}

.pane.left.creation-request-pane {
  background: var(--bg);
}

.compact-request .request-field {
  gap: 0;
}

.request-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  padding-top: 10px;
}

.request-options .fresh-toggle {
  margin-top: 0;
  line-height: 1.5;
}

.request-options input {
  flex: none;
}

.request-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  cursor: pointer;
  font-size: 12px;
  color: var(--text2);
}

.request-summary::before {
  content: '›';
  font-size: 18px;
  line-height: 1;
  transition: transform var(--dur-base) var(--ease-out);
}

.request-field[open] > .request-summary::before {
  transform: rotate(90deg);
}

.request-field .composer.short textarea {
  min-height: calc(128px - 2lh);
}

.request-field[open] > .request-summary {
  margin-bottom: 4px;
}
</style>
