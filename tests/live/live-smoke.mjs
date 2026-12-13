// 当前开发实例的真实 MCP 验收：不启动宿主、不改设置、不复制密钥、不清理用户数据。
// 会消耗模型接口额度和 NovelAI Anlas，只在发版前手动运行：npm run live:smoke
import { randomUUID } from 'node:crypto'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { checkInpaintPreservation, imageEvidence } from './support.mjs'
import {
  assertCurrentDevState,
  auditDirectory,
  connectCurrentDev,
  redact,
} from './current-dev-client.mjs'
import { assertMcpCatalog, assertMcpGuideGroups } from '../../scripts/contract-catalog.mjs'

// Optimization, prediction and generation must agree about presets appended by the provider.
const promptContext = {
  version: 'v5',
  quality_tags: true,
  quality_mode: 'standard',
  uc_preset: 'heavy',
}
const readOnly = process.argv.includes('--read-only')
const artifacts = auditDirectory()
const testLabel = `[真实灰度 ${new Date().toISOString()}]`
console.log(`Artifacts: ${artifacts}`)
let client
const request = (...args) => client.request(...args)

// Probe the real handshake. Post-connect configure_tools cannot catch an incorrect default.
async function checkInitialCatalogs(groups) {
  for (const toolGroups of [undefined, 'core', 'frontend,images,skills,tags,ai']) {
    const peer = await connectCurrentDev({ toolGroups })
    try {
      const init = await peer.request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'catalog-scope-check', version: '1' },
      })
      assert.ok(!init.error, 'MCP scope check initialization')
      peer.notify('notifications/initialized')
      const selected = new Set(['core', ...(toolGroups ?? 'tags').split(',')])
      const expected = groups
        .filter((group) => selected.has(group.id))
        .flatMap((group) => group.tools)
      const tools = (await peer.request('tools/list')).result.tools
      assert.deepEqual(
        tools.map((tool) => tool.name).sort(),
        expected.sort(),
        toolGroups ?? 'default',
      )
    } finally {
      peer.close()
    }
  }
}

const steps = []
const images = []
const balances = []
const inputContexts = []
const executionReceipts = []
let catalog = []
let failure
let preservation
let hostPid
const startedAt = new Date().toISOString()
function checkpoint(status = 'running') {
  const before = balances[0]?.total ?? null
  const finalBalance = balances.at(-1)
  const after = ['after', 'after-failure'].includes(finalBalance?.stage) ? finalBalance.total : null
  const report = {
    status,
    mode: readOnly ? 'current-development-read-only' : 'current-development-live',
    hostPid,
    profile: client?.profile,
    dataRoot: client?.dataRoot,
    buildModifiedAt: client?.buildModifiedAt,
    loadedRuntime: client?.loadedRuntime,
    testLabel,
    startedAt,
    updatedAt: new Date().toISOString(),
    ...(status === 'running' ? {} : { finishedAt: new Date().toISOString() }),
    failure,
    anlasBefore: before,
    anlasAfter: after,
    spent: before !== null && after !== null ? before - after : null,
    balances,
    images,
    preservation,
    inputContexts,
    executionReceipts,
    exposedToolCount: catalog.length,
    steps,
    credentialsCopied: false,
    existingHostStopped: false,
    artifactsRetained: true,
    interruptedOperationPolicy:
      'running/unknown 操作可能已执行或收费；先查询记录、图库和余额，禁止自动重放。',
  }
  const path = join(artifacts, 'report.json')
  writeFileSync(path + '.tmp', JSON.stringify(report, null, 2))
  renameSync(path + '.tmp', path)
}
async function call(name, args = {}, timeoutMs) {
  const started = Date.now()
  const schema = catalog.find((tool) => tool.name === name)?.inputSchema
  const argumentsRecord = schema?.properties?.operation_id
    ? { operation_id: randomUUID(), ...args }
    : args
  const step = {
    tool: name,
    operationId: argumentsRecord.operation_id,
    workspaceId: argumentsRecord.id,
    status: 'running',
  }
  steps.push(step)
  // Persist the operation identifier before dispatch: Windows may terminate Node without signals.
  checkpoint()
  let message
  try {
    message = await request('tools/call', { name, arguments: argumentsRecord }, timeoutMs)
  } catch (error) {
    step.status = 'unknown'
    step.ms = Date.now() - started
    checkpoint()
    throw error
  }
  step.ms = Date.now() - started
  if (message.error || message.result?.isError) {
    step.status = 'failed'
    checkpoint()
    throw new Error(redact(`${name}: ${message.error?.message || message.result.content[0].text}`))
  }
  const data = message.result.structuredContent ?? JSON.parse(message.result.content[0].text)
  step.status = 'succeeded'
  if (['create_workspace', 'ui_create_workspace'].includes(name)) {
    step.workspaceId = data.workspace?.id ?? data.id
  }
  checkpoint()
  const generationTools = [
    'generate_image',
    'inpaint_image',
    'ui_inpaint_creation_image',
    'generate_workspace',
    'run_workspace_image_tool',
    'ui_generate_workspace',
  ]
  if (
    generationTools.includes(name) &&
    (data.anlasChange === '未知' ||
      data.billing?.status === 'unknown' ||
      data.workspace?.latestExecution?.event.billing.status === 'unknown')
  ) {
    step.status = 'billing-unknown'
    // A fresh balance cannot retroactively prove this individual request's charge.
    step.reconciliation = {}
    checkpoint()
    const checks = [
      ['operation', () => call('get_operation', { operation_id: argumentsRecord.operation_id })],
      ['images', () => call('list_images', { limit: 10 })],
      ['balance', () => balance('billing-unknown')],
    ]
    for (const [check, read] of checks) {
      try {
        step.reconciliation[check] = { status: 'succeeded', result: await read() }
      } catch (error) {
        step.reconciliation[check] = {
          status: 'failed',
          error: redact(error.stack || String(error)),
        }
      }
      checkpoint()
    }
    const incomplete = Object.values(step.reconciliation).some(
      (result) => result.status === 'failed',
    )
    const reconciliation = incomplete
      ? '已尝试查询操作、图库和余额，部分查询失败，核对尚未完成'
      : '已完成操作、图库和余额查询，单次费用仍未知'
    throw new Error(`${name}: 单次费用未知；${reconciliation}，停止后续付费步骤。`)
  }
  return data
}
const token = async () => (await call('get_app_state')).desktop.token
const anlas = (result) => {
  const subscription = result?.subscription
  return Number.isFinite(subscription?.anlasFixed) && Number.isFinite(subscription?.anlasPurchased)
    ? subscription.anlasFixed + subscription.anlasPurchased
    : null
}
const pass = (text) => console.log(`PASS ${text}`)
const balance = async (stage) => {
  const result = await call('nai_subscription', {}, 30_000)
  const subscription = result.subscription
  assert.ok(Number.isSafeInteger(result.queryId) && result.queryId > 0)
  assert.ok(Number.isSafeInteger(result.observedAt) && result.observedAt > 0)
  balances.push({
    observedAt: result.observedAt,
    queryId: result.queryId,
    stage,
    total: anlas(result),
    fixed: subscription.anlasFixed,
    purchased: subscription.anlasPurchased,
    usagePercent: subscription.usagePercent,
    usageNegative: subscription.usageNegative,
  })
  checkpoint()
  return result
}
async function verifyImage(name, stage) {
  const listed = await call('list_images', { query: name, limit: 1 })
  assert.equal(listed.items[0]?.name, name, `${stage} persisted in the gallery`)
  const evidence = imageEvidence(client.dataRoot, listed.items[0])
  assert.ok(!images.some((image) => image.name === name), `${stage} produced a new image`)
  images.push({ stage, ...evidence })
  checkpoint()
  // A named favorite makes every new audit image visibly distinguishable in the real library.
  await call('save_favorite', {
    image_name: name,
    name: `${testLabel} ${stage}`,
    tags: ['真实灰度测试'],
    note: '本次真实 MCP 验收新生成的图片，未修改原有作品。',
  })
  return evidence
}

async function verifyExecution(id, kind, expectedCount, sourceVersionId) {
  const workspace = await call('get_workspace', { id, detail: 'full', message_limit: 100 })
  const receipts = workspace.messages.filter((message) => message.event?.type === 'execution')
  assert.equal(receipts.length, expectedCount, 'one persistent receipt per real execution')
  const message = receipts.at(-1)
  const event = message.event
  assert.equal(event.kind, kind)
  assert.equal(event.status, 'complete')
  // These live cases expect an uninterrupted success; complete images may otherwise
  // legitimately coexist with a stop reason or a billing warning in the domain model.
  assert.equal(event.severity, 'info', 'this live case completes without warnings')
  assert.equal(event.stopped, null, 'this live case expects no stop condition')
  assert.equal(event.error, undefined)
  assert.equal(
    event.billing.status,
    'known',
    'billing is verified independently from image success',
  )
  assert.ok(Number.isFinite(event.billing.anlasDelta), 'known billing has a finite observed delta')
  for (const key of ['usageDelta', 'remainingAnlas']) {
    if (event.billing[key] !== undefined) {
      assert.ok(Number.isFinite(event.billing[key]), `${key} is a finite observation when present`)
    }
  }
  assert.equal(
    event.sourceVersionId,
    sourceVersionId,
    'receipt retains the actual execution source',
  )
  assert.ok(workspace.versions.some((version) => version.id === sourceVersionId))
  assert.equal(event.requestedCount, event.versionIds.length)
  assert.equal(new Set(event.versionIds).size, event.versionIds.length, 'candidate IDs are unique')
  assert.ok(event.versionIds.includes(workspace.latestGeneratedVersionId))
  assert.equal(event.adoptedVersionId, workspace.currentVersionId)
  for (const versionId of event.versionIds) {
    const version = workspace.versions.find((version) => version.id === versionId)
    assert.ok(version, 'every generated candidate exists')
    assert.notEqual(version.id, sourceVersionId, 'generation creates a new candidate')
    assert.equal(version.parentId, sourceVersionId)
    assert.equal(version.generated?.sourceVersionId, sourceVersionId)
    assert.equal(version.generated?.tool?.kind ?? version.generated?.execution.kind, kind)
  }
  assert.ok(
    !workspace.messages.some(
      (message) => message.role === 'event' && /^(余额|Anlas 变化)/.test(message.text),
    ),
  )
  assert.deepEqual(workspace.latestExecution, {
    messageId: message.id,
    observedAt: message.createdAt,
    event,
  })
  const compact = await call('get_workspace', { id, message_ids: [message.id] })
  assert.deepEqual(
    compact.messages[0].event,
    event,
    'compact MCP reads preserve the structured receipt',
  )
  executionReceipts.push({ workspaceId: id, ...workspace.latestExecution })
  checkpoint()
}

checkpoint()
try {
  client = await connectCurrentDev()
  const initialized = await request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'live-smoke', version: '1' },
  })
  assert.ok(!initialized.error, 'MCP initialize succeeded')
  client.notify('notifications/initialized')
  catalog = (await request('tools/list')).result.tools
  assertMcpCatalog(catalog)
  for (const name of ['optimize_prompt', 'ui_propose_creation_edit', 'ui_run_creation_ai']) {
    const tool = catalog.find((entry) => entry.name === name)
    assert.equal(tool.inputSchema.properties.allow_artist_changes.type, 'boolean')
    assert.ok(!tool.inputSchema.required?.includes('allow_artist_changes'))
  }
  const transfer = catalog.find((tool) => tool.name === 'ui_transfer_reverse_prompt')
  assert.deepEqual(transfer.inputSchema.properties.artist_source.enum, [
    'none',
    'recorded',
    'recommended',
  ])
  assert.equal(transfer.inputSchema.properties.title.maxLength, 40)
  const optimization = catalog.find((tool) => tool.name === 'optimize_prompt')
  const optimizedSchema = optimization.outputSchema.anyOf.find(
    (schema) => schema.properties?.positive,
  )
  for (const field of ['protected_artists', 'warnings', 'stabilized']) {
    assert.equal(optimizedSchema.properties[field].items.type, 'string')
  }
  const creationConfigTool = catalog.find((tool) => tool.name === 'ui_creation_config')
  const appResult = catalog
    .find((tool) => tool.name === 'get_app_state')
    .outputSchema.anyOf.find((schema) => schema.properties?.desktop)
  const creationAi = appResult.properties.desktop.anyOf.find((schema) => schema.type === 'object')
    .properties.creationAi.properties
  assert.equal(creationAi.partialWarnings.items.type, 'string')
  assert.equal(creationAi.resultInstruction.type, 'string')
  assert.equal(creationAi.protectedArtistGroups.items.properties.original.type, 'string')
  const lockFields = ['base', 'negative', 'character', 'characterNegative', 'position']
  const setupAi = catalog.find((tool) => tool.name === 'ui_configure_creation_ai').inputSchema
  assert.deepEqual(setupAi.properties.lock_fragments.items.properties.field.enum, lockFields)
  assert.equal(setupAi.properties.unlock_fragments.items.minimum, 0)
  assert.deepEqual(creationAi.fragmentLocks.items.properties.field.enum, lockFields)
  assert.equal(creationAi.fragmentIssues.items.properties.reason.type, 'string')
  const comparison = appResult.properties.desktop.anyOf.find((schema) => schema.type === 'object')
    .properties.skillComparison
  assert.ok(comparison.required.includes('revision'))
  assert.equal(comparison.properties.hunks.items.properties.personalLine.type, 'integer')
  const compareTool = catalog.find((tool) => tool.name === 'ui_compare_skill').inputSchema
  assert.equal(compareTool.properties.preview_hunk_id.type, 'string')
  assert.ok(comparison.required.includes('previewHunkId'))
  assert.deepEqual(compareTool.properties.compare_action.enum, [
    'open',
    'select',
    'preview',
    'save',
    'cancel',
  ])
  assert.equal(compareTool.properties.operation_id.type, 'string')
  for (const key of ['expected_token', 'skill_id', 'compare_action']) {
    assert.ok(compareTool.required.includes(key))
  }
  assert.deepEqual(creationAi.changes.items.properties.bucket.enum, [
    'base',
    'negative',
    'characters',
  ])
  for (const name of ['beforePreview', 'afterPreview', 'label', 'group']) {
    assert.equal(creationAi.changes.items.properties[name].type, 'string')
  }
  assert.ok(creationConfigTool.inputSchema.required.includes('expected_token'))
  assert.deepEqual(creationConfigTool.inputSchema.properties.creation_config_action.enum, [
    'set_img2img',
    'save',
    'load',
    'preview',
  ])
  const navigate = catalog.find((tool) => tool.name === 'navigate_app')
  const settings = appResult.properties.desktop.anyOf.find((schema) => schema.type === 'object')
    .properties.settingsPage
  const navigation = navigate.inputSchema.properties
  assert.deepEqual(settings.required, ['section'])
  assert.deepEqual(settings.properties.section.enum, navigation.settings_section.enum)
  assert.deepEqual(settings.properties.guideTopic.enum, navigation.guide_topic.enum)
  assert.deepEqual(navigation.guide_topic.enum, [
    'tags',
    'prompts',
    'canvas',
    'positions',
    'images',
    'inpaint',
    'skills',
    'agent',
    'settings',
  ])
  assert.deepEqual(navigate.inputSchema.properties.settings_section.enum, [
    'tags',
    'nai',
    'ai',
    'skills',
    'agent',
    'statistics',
    'other',
    'guide',
  ])
  const loadReverse = catalog.find((tool) => tool.name === 'ui_load_reverse_image')
  assert.equal(loadReverse.inputSchema.properties.path.type, 'string')
  assert.equal(loadReverse.inputSchema.properties.image_name.type, 'string')
  assert.deepEqual(loadReverse.inputSchema.required, ['expected_token'])
  const creationInpaint = catalog.find((tool) => tool.name === 'ui_inpaint_creation_image')
  for (const field of ['expected_token', 'image_name', 'rectangles', 'confirm']) {
    assert.ok(creationInpaint.inputSchema.required.includes(field))
  }
  assert.ok(!creationInpaint.inputSchema.required.includes('prompt'))
  assert.equal(creationInpaint.inputSchema.properties.prompt.type, 'string')
  assert.equal(creationInpaint.inputSchema.properties.operation_id.type, 'string')
  assert.equal(creationInpaint.inputSchema.properties.rectangles.maxItems, 32)
  assert.equal(creationInpaint.annotations.openWorldHint, true)
  const inpaintReceipt = creationInpaint.outputSchema.anyOf.find(
    (schema) => schema.properties?.billing,
  )
  assert.deepEqual(inpaintReceipt.required, [
    'token',
    'sourceImageName',
    'image',
    'billing',
    'stopped',
  ])
  assert.deepEqual(inpaintReceipt.properties.billing.required, [
    'status',
    'anlasDelta',
    'usageDelta',
  ])
  assert.deepEqual(inpaintReceipt.properties.billing.properties.status.enum, ['known', 'unknown'])
  const attachmentSchema = catalog.find((tool) => tool.name === 'ui_set_workspace_input')
    ?.inputSchema.properties.attachments
  assert.equal(attachmentSchema?.maxItems, 16)
  assert.deepEqual(attachmentSchema.items.properties.purpose.enum, [
    'discussion',
    'character',
    'style',
    'character&style',
    'costume',
  ])
  const precise = catalog.find((tool) => tool.name === 'generate_image').inputSchema.properties
    .precise_references
  assert.equal(precise.maxItems, 16)
  assert.equal(precise.items.properties.strength.maximum, 5)
  assert.ok(precise.items.properties.mode.enum.includes('costume'))
  assert.equal(precise.items.properties.preferSameOutfit.type, 'boolean')
  const generationInput = catalog.find((tool) => tool.name === 'generate_image').inputSchema
  assert.ok(generationInput.required.includes('base'))
  assert.equal(generationInput.properties.base.minLength ?? 0, 0)
  const img2img = generationInput.properties.img2img
  assert.deepEqual(img2img.required, ['image_name', 'strength', 'noise'])
  assert.equal(img2img.properties.strength.minimum, 0.01)
  assert.equal(img2img.properties.strength.maximum, 0.99)
  assert.equal(img2img.properties.noise.minimum, 0)
  assert.equal(img2img.properties.noise.maximum, 0.99)
  const groups = await call('configure_tools')
  assertMcpGuideGroups(groups.groups)
  assert.equal(catalog.length, groups.exposedToolCount)
  writeFileSync(
    join(artifacts, 'tool-catalog.json'),
    JSON.stringify({ ...groups, tools: catalog }, null, 2),
  )
  const state = await call('get_app_state')
  hostPid = state.hostPid
  assertCurrentDevState(client, state)
  await checkInitialCatalogs(groups.groups)
  const validation = await call('validate_tags', {
    tags: [
      '0.7::artist:wool bl::, 0.8::artist:saeki shun::',
      '0.9::artist:anderson m0311 ::',
      'artist:rain',
    ],
  })
  for (const name of ['wool bl', 'saeki shun', 'anderson m0311']) {
    assert.ok(validation.text.includes('artist:' + name), 'weighted group keeps ' + name)
  }
  assert.ok(validation.text.includes('artist:rain 本地画师词库未确认'))
  const readPrompt = catalog.find((tool) => tool.name === 'read_image_prompt')
  const promptSchema = readPrompt.outputSchema.anyOf.find(
    (schema) => schema.properties?.artistGroups,
  )
  assert.ok(promptSchema.required.includes('sampling'))
  assert.ok(promptSchema.required.includes('weightWarnings'))
  const translation = catalog.find((tool) => tool.name === 'preview_tag_translations')
  assert.equal(translation.inputSchema.properties.tags.maxItems, 24)
  assert.ok(translation.inputSchema.properties.operation_id)
  assert.equal(translation.annotations.readOnlyHint, true)
  const modelConnect = catalog.find((tool) => tool.name === 'set_ai_session')
  assert.deepEqual(modelConnect.inputSchema.properties.action.enum, ['attach', 'detach'])
  assert.ok(modelConnect.inputSchema.required.includes('confirm'))
  const modelRead = catalog.find((tool) => tool.name === 'read_ai_request')
  assert.equal(modelRead.annotations.readOnlyHint, true)
  assert.equal(modelRead.inputSchema.properties.limit.maximum, 65536)
  assert.equal(modelRead.inputSchema.properties.wait_ms.maximum, 25000)
  const inboxShape = modelRead.outputSchema.anyOf
    .flatMap((s) => s.anyOf ?? [s])
    .find((s) => s.properties?.requests)
  assert.ok(inboxShape.properties.requests.items.required.includes('taskId'))
  const modelReply = catalog.find((tool) => tool.name === 'answer_ai_request')
  assert.equal(modelReply.annotations.readOnlyHint, false)
  assert.equal(modelReply.inputSchema.properties.tool_calls.maxItems, 16)
  assert.ok(['off', 'active', 'paused'].includes(state.capabilities.ai.session.mode))
  assert.ok(['responses', 'chat/completions'].includes(state.capabilities.ai.providerProtocol))
  const accountSchema = catalog
    .find((tool) => tool.name === 'nai_subscription')
    .outputSchema.anyOf.find((s) => s.properties?.subscription)
  assert.equal(accountSchema.properties.observedAt.type, 'integer')
  assert.equal(accountSchema.properties.queryId.type, 'integer')
  const canvasTool = catalog.find((tool) => tool.name === 'get_infinite_canvas_context')
  assert.equal(canvasTool.annotations.readOnlyHint, true)
  const canvasAction = catalog.find((tool) => tool.name === 'ui_infinite_canvas')
  assert.ok(canvasAction.inputSchema.required.includes('operation_id'))
  assert.equal(canvasAction.annotations.readOnlyHint, false)
  const createWorkspace = catalog.find((tool) => tool.name === 'ui_create_workspace')
  assert.deepEqual(createWorkspace.inputSchema.properties.form_action.enum, [
    'prepare',
    'resume',
    'cancel',
  ])
  assert.equal(createWorkspace.inputSchema.properties.expected_token.type, 'string')
  assert.equal(canvasTool.inputSchema.properties.include_mask_preview.type, 'boolean')
  assert.deepEqual(canvasTool.inputSchema.properties.mask_size.enum, ['preview', 'source'])
  assert.ok(canvasAction.inputSchema.properties.action.enum.includes('compact_ai'))
  assert.ok(canvasAction.inputSchema.properties.thread_id)
  assert.ok(canvasAction.inputSchema.properties.last_message_id)
  const editFields = canvasAction.inputSchema.properties.edit.properties
  const cardLabel = editFields.createOperations.items.properties.label
  assert.equal(cardLabel.type, 'string')
  assert.equal(cardLabel.maxLength, 60)
  assert.equal(editFields.updateOperations.items.properties.label, undefined)
  const referenceFields =
    editFields.createOperations.items.properties.preciseReferences.items.properties
  for (const fields of [referenceFields, editFields.connectWires.items.properties]) {
    assert.equal(fields.preferSameOutfit.type, 'boolean')
    assert.equal(fields.targetCharacterIds.type, 'array')
    assert.equal(fields.bindingOverrides.type, 'object')
  }
  for (const operation of [editFields.createOperations, editFields.updateOperations]) {
    assert.match(
      operation.items.properties.characters.items.properties.position.description,
      /V4\.5.*A1～E5.*V5/,
    )
    assert.equal(operation.items.properties.cfgRescale.maximum, 1)
    assert.ok(operation.items.properties.noiseSchedule.enum.includes('native'))
  }
  const planInpaint = catalog.find((tool) => tool.name === 'plan_inpaint')
  assert.equal(planInpaint.inputSchema.properties.characters.maxItems, 22)
  const resultSchema = planInpaint.outputSchema.anyOf.find((entry) => entry.properties?.plans)
  assert.deepEqual(resultSchema.properties.mode.enum, ['vision', 'text'])
  const variant = canvasAction.inputSchema.properties.variant
  assert.deepEqual(variant.required, ['nodeId', 'field', 'before', 'after'])
  assert.equal(variant.additionalProperties, false)
  assert.ok(variant.properties.field.enum.includes('characterNegative'))
  const strokes = canvasAction.inputSchema.properties.strokes
  assert.equal(strokes.maxItems, 64)
  assert.equal(strokes.items.properties.points.maxItems, 256)
  assert.equal(strokes.items.properties.points.items.properties.x.maximum, 1)
  for (const action of [
    'fit_all',
    'arrange_cards',
    'set_camera',
    'undo',
    'redo',
    'add_mask_strokes',
    'propose_prompt_variant',
    'run_operation',
  ]) {
    assert.ok(canvasAction.inputSchema.properties.action.enum.includes(action))
  }
  assert.ok(canvasAction.inputSchema.properties.action.enum.includes('add_ai_reference'))
  assert.equal(canvasTool.inputSchema.properties.limit.maximum, 100)
  assert.equal(canvasTool.inputSchema.properties.include_attachment_text.type, 'boolean')
  assert.equal(typeof state.infiniteCanvasOpen, 'boolean')
  const canvasSchema = canvasTool.outputSchema.anyOf.find((schema) => schema.properties?.document)
  const viewport = canvasSchema.properties.document.anyOf.find(
    (schema) => schema.properties?.camera,
  )
  const range = viewport.properties.camera.properties.zoom
  const difference = viewport.properties.chat.properties.message.properties.differences.items
  assert.equal(difference.properties.anlasEstimate.type, 'string')
  assert.equal(difference.properties.presetWarnings.items.type, 'string')
  assert.equal(range.minimum, 0.25)
  assert.equal(range.maximum, 4)
  const viewRange = canvasAction.inputSchema.properties.camera
  assert.deepEqual(viewRange.required, ['x', 'y', 'zoom'])
  assert.equal(viewRange.properties.zoom.minimum, range.minimum)
  assert.equal(viewRange.properties.zoom.maximum, range.maximum)
  assert.equal(viewRange.additionalProperties, false)
  assert.equal(canvasAction.inputSchema.properties.message_id.type, 'string')
  const visibility = canvasSchema.properties.visibility.enum
  assert.deepEqual(visibility, ['closed', 'hidden', 'minimized', 'visible'])
  assert.ok(visibility.includes(state.infiniteCanvasVisibility))
  assert.equal(state.infiniteCanvasOpen, state.infiniteCanvasVisibility !== 'closed')
  const canvas = await call('get_infinite_canvas_context', { limit: 1 })
  assert.ok(visibility.includes(canvas.visibility))
  assert.equal(canvas.open, canvas.visibility !== 'closed')
  if (canvas.open) {
    assert.ok(canvas.tabs.some((tab) => tab.id === canvas.activeTabId))
    assert.equal(canvas.document.tabId, canvas.activeTabId)
    const { x, y, zoom } = canvas.document.camera
    assert.ok([x, y, zoom].every(Number.isFinite))
    assert.ok(zoom >= range.minimum && zoom <= range.maximum)
    assert.equal(typeof canvas.document.canUndo, 'boolean')
    assert.equal(typeof canvas.document.canRedo, 'boolean')
    assert.ok(canvas.document.images.length + canvas.document.operations.length <= 1)
  } else {
    assert.deepEqual(canvas, {
      open: false,
      visibility: 'closed',
      activeTabId: null,
      tabs: [],
      document: null,
    })
  }
  checkpoint()
  const tasks = await call('list_tasks')
  assert.ok(
    !tasks.tasks.some((task) => ['running', 'cancelling'].includes(task.status)),
    '当前实例有运行中的任务，请完成后再验收',
  )
  assert.ok(
    !state.desktop?.blockers?.length && !state.desktop?.workspace?.editing,
    '当前界面正在编辑或有阻塞弹窗，请完成后再验收',
  )
  if (readOnly) {
    const workspaces = await call('list_workspaces')
    console.log(
      `PASS 当前开发实例只读核验：${catalog.length} 个工具，${workspaces.items.length} 个已有项目`,
    )
  } else {
    assert.equal(state.capabilities.ai.configured, true)
    assert.equal(state.capabilities.generation.configured, true)
    const before = await balance('before')
    pass(`真实账户已连接，Anlas ${anlas(before) ?? '未知'}`)

    /* ---------- 后台：智能优化 → 画面推测 → 生图 ---------- */
    console.log('阶段：后台 MCP 真实调用；任务和图片会保存，但不会逐步操作当前页面。')
    const optimized = await call('optimize_prompt', {
      ...promptContext,
      mode: 'semantic',
      instruction: '一个银发少女坐在樱花树下读书，半身，柔和的午后阳光',
    })
    assert.ok(optimized.positive?.trim(), 'semantic optimize returns a prompt')
    const draft = {
      base: optimized.positive,
      negative: optimized.negative ?? '',
      characters: (optimized.characters ?? []).map((character) => ({
        prompt: character.prompt,
        negative: character.negative ?? '',
        position: character.position ?? '',
      })),
    }
    pass('智能优化把中文描述转成提示词')
    const preview = await call('preview_prompt', { ...promptContext, ...draft, expectation: '' })
    assert.ok(preview, 'preview returns a result')
    pass('画面推测完成')

    const generationArgs = {
      ...promptContext,
      ...draft,
      width: 832,
      height: 1216,
      steps: 23,
      count: 1,
      confirm: true,
      operation_id: randomUUID(),
    }
    const generated = await call('generate_image', generationArgs)
    assert.equal(generated.images.length, 1, generated.stopped ?? 'one image')
    const image = generated.images[0]
    const originalEvidence = await verifyImage(image.name, 'text-to-image')
    const imported = await call('read_image_prompt', { name: image.name })
    assert.ok(imported.base.trim(), 'generated PNG retains its prompt')
    assert.equal(imported.sampling?.seed, image.seed)
    assert.ok(Array.isArray(imported.artistGroups))
    assert.ok(Array.isArray(imported.weightWarnings))
    assert.equal(imported.width, image.width)
    assert.equal(imported.height, image.height)
    const listed = await call('list_images', { limit: 5 })
    assert.ok(listed.items.some((item) => item.name === image.name))
    assert.ok(listed.collections.length >= 1)
    const replay = await call('generate_image', generationArgs)
    assert.equal(replay.operation.replayed, true)
    assert.equal(replay.images[0].name, image.name)
    assert.equal((await call('list_images')).total, listed.total, 'replay cannot generate twice')
    await balance('after-text-to-image-and-replay')
    pass(`生图成功：${image.name}（Anlas 变化 ${generated.anlasChange}）`)

    /* ---------- 后台：AI 分析重绘批注（真实识图）→ 局部重绘 ---------- */
    const hair = [{ x: 208, y: 96, width: 416, height: 384 }]
    const plan = await call('plan_inpaint', {
      image_name: image.name,
      regions: [{ id: 'hair', label: 'HA', instruction: '把头发改成浅粉色', rectangles: hair }],
    })
    assert.equal(plan.plans.length, 1)
    assert.ok(
      !plan.plans[0].warning?.includes('没有看到图片'),
      'the configured model actually sees the image',
    )
    const patched = structuredClone(plan.original)
    for (const change of plan.plans[0].changes) {
      if (change.field === 'base') {
        patched.base = change.after
      } else if (change.field === 'negative') {
        patched.negative = change.after
      } else if (change.field === 'character') {
        patched.characters[change.characterIndex].prompt = change.after
      } else if (change.field === 'characterNegative') {
        patched.characters[change.characterIndex].negative = change.after
      }
    }
    pass(`AI 看图分析批注：${plan.plans[0].summary}`)
    const inpainted = await call('inpaint_image', {
      image_name: image.name,
      ...patched,
      rectangles: hair,
      confirm: true,
    })
    assert.ok(inpainted.image?.name ?? inpainted.images?.[0]?.name, 'inpaint returns an image')
    const inpaintEvidence = await verifyImage(inpainted.images[0].name, 'inpaint')
    preservation = checkInpaintPreservation(originalEvidence.path, inpaintEvidence.path, hair)
    await balance('after-inpaint')
    pass('局部重绘成功')

    /* ---------- 后台：图片精修会话生成与画布修图 ---------- */
    const created = await call('create_workspace', {
      draft,
      image_name: image.name,
      title: `${testLabel} 后台会话`,
      version: 'v5',
    })
    const workspaceId = created.workspace?.id ?? created.id
    let workspace = await call('get_workspace', { id: workspaceId })
    const backendGenerated = await call('generate_workspace', {
      id: workspaceId,
      revision: workspace.revision,
      confirm: true,
    })
    assert.ok(backendGenerated.generatedVersionId, 'workspace generation adds a candidate')
    assert.notEqual(backendGenerated.generatedVersionId, workspace.latestGeneratedVersionId)
    await verifyImage(backendGenerated.image.name, 'workspace-generation')
    await verifyExecution(workspaceId, 'generate', 1, workspace.currentVersionId)
    await balance('after-workspace-generation')
    workspace = await call('get_workspace', { id: workspaceId })
    const enhanced = await call('run_workspace_image_tool', {
      id: workspaceId,
      revision: workspace.revision,
      confirm: true,
      tool: 'enhance',
      scale: 1,
      strength: 0.4,
    })
    assert.ok(enhanced.image, 'enhance adds a candidate')
    assert.notEqual(enhanced.generatedVersionId, workspace.latestGeneratedVersionId)
    await verifyImage(enhanced.image.name, 'enhance')
    await verifyExecution(workspaceId, 'enhance', 2, workspace.currentVersionId)
    const beforeUpscale = await balance('before-upscale')
    workspace = await call('get_workspace', { id: workspaceId })
    const upscaled = await call('run_workspace_image_tool', {
      id: workspaceId,
      revision: workspace.revision,
      confirm: true,
      tool: 'upscale',
    })
    assert.ok(upscaled.image, 'upscale adds a candidate')
    assert.notEqual(upscaled.generatedVersionId, workspace.latestGeneratedVersionId)
    assert.equal(upscaled.image.width, image.width * 2, 'upscale doubles the width')
    assert.equal(upscaled.image.height, image.height * 2, 'upscale doubles the height')
    await verifyImage(upscaled.image.name, 'upscale')
    await verifyExecution(workspaceId, 'upscale', 3, workspace.currentVersionId)
    const afterUpscale = await balance('after-upscale')
    assert.ok(anlas(beforeUpscale) !== null && anlas(afterUpscale) !== null)
    assert.ok(anlas(beforeUpscale) > anlas(afterUpscale), 'paid upscale must really debit Anlas')
    pass('会话生成、精修与放大成功')

    /* ---------- V4.5 与扩图分支也必须返回真实 PNG ---------- */
    const legacyGenerated = await call('generate_image', {
      ...promptContext,
      ...draft,
      version: 'v4.5',
      width: 512,
      height: 768,
      steps: 23,
      count: 1,
      confirm: true,
    })
    assert.equal(legacyGenerated.images.length, 1, legacyGenerated.stopped ?? 'V4.5 image')
    const legacyImage = legacyGenerated.images[0]
    await verifyImage(legacyImage.name, 'v4.5-text-to-image')
    await balance('after-v4.5-generation')
    const outpaintWorkspace = await call('create_workspace', {
      draft,
      image_name: legacyImage.name,
      title: `${testLabel} V4.5 扩图`,
      version: 'v4.5',
    })
    const outpaintId = outpaintWorkspace.workspace?.id ?? outpaintWorkspace.id
    const beforeOutpaint = await call('get_workspace', { id: outpaintId })
    const outpainted = await call('run_workspace_image_tool', {
      id: outpaintId,
      revision: beforeOutpaint.revision,
      confirm: true,
      tool: 'outpaint',
      right: 64,
    })
    assert.notEqual(outpainted.generatedVersionId, beforeOutpaint.latestGeneratedVersionId)
    assert.equal(outpainted.image?.width, 576)
    assert.equal(outpainted.image?.height, 768)
    await verifyImage(outpainted.image.name, 'outpaint')
    await verifyExecution(outpaintId, 'outpaint', 1, beforeOutpaint.currentVersionId)
    await balance('after-outpaint')
    pass('V4.5 生图与向右扩图成功')

    /* ---------- 前台：标签页、界面上的 AI 讨论与生成 ---------- */
    console.log('阶段：前台 MCP 可见操作；本段调用内置 AI，不能替代外部 Agent 自主交互验收。')
    await call('navigate_app', { tab: 'generate' })
    const tabbed = await call('apply_app_prompt', {
      expected_token: await token(),
      draft,
      target: 'fresh_tab',
      tab_title: testLabel,
    })
    assert.equal(tabbed.creationTabs.find((tab) => tab.active)?.title, testLabel)
    pass('Agent 在新标签中写入提示词')

    const opened = await call('ui_create_workspace', {
      title: `${testLabel} 前台会话`,
      source: 'image',
      image_name: image.name,
      step_delay_ms: 2000,
    })
    const frontId = opened.workspace?.id ?? (await call('get_app_state')).desktop.workspace.id
    await call('ui_set_workspace_input', {
      id: frontId,
      expected_token: await token(),
      text: '保持人物不变，把背景改成黄昏的天空，并给出可直接生成的方案',
      attachments: [
        { imageName: inpaintEvidence.name, label: '本轮重绘参考', purpose: 'discussion' },
      ],
      step_delay_ms: 2000,
    })
    await call('ui_send_workspace_message', {
      id: frontId,
      expected_token: await token(),
      step_delay_ms: 2000,
    })
    const thread = await call('get_workspace', { id: frontId, detail: 'full', message_limit: 10 })
    const submitted = [...thread.messages].reverse().find((message) => message.role === 'user')
    const reply = [...thread.messages].reverse().find((message) => message.role === 'assistant')
    assert.ok(reply?.text?.trim(), 'built-in AI replied in the workspace')
    assert.ok(!reply.text.includes('没有看到图片'), 'the discussion model saw the image')
    const inputContext = submitted?.inputContext
    assert.ok(inputContext, 'the real submitted request retains its input context')
    assert.equal(inputContext.requestId, submitted.id)
    assert.equal(reply.requestId, submitted.id, 'the response links to its actual input')
    assert.equal(inputContext.workspaceId, frontId)
    assert.equal(inputContext.editTarget.versionId, thread.currentVersionId)
    assert.equal(inputContext.discussion.versionId, submitted.discussion.versionId)
    assert.equal(inputContext.rules.digest, submitted.skillSnapshot.digest)
    assert.ok(inputContext.rules.entries.length > 0)
    assert.equal(inputContext.images.mode, 'included', 'the request includes real image input')
    assert.equal(inputContext.images.delivery, 'responded', 'a real model response was received')
    assert.ok(inputContext.images.attempts >= 1)
    assert.ok(inputContext.images.responses >= 1)
    const imageInputs = inputContext.images.entries.filter((entry) => entry.status === 'included')
    assert.ok(imageInputs.some((entry) => entry.role === 'edit-target'))
    assert.ok(imageInputs.some((entry) => entry.role === 'discussion'))
    const attachment = imageInputs.find((entry) => entry.role === 'attachment')
    assert.ok(
      attachment && attachment.imageName === submitted.attachments?.[0]?.imageName,
      'the submitted attachment was delivered as image input',
    )
    assert.equal(
      imageInputs.filter((entry) => entry.role !== 'attachment' && !entry.sharedWith).length,
      1,
      'one source image shared by the two roles is included once',
    )
    inputContexts.push({
      requestId: submitted.id,
      workspaceId: frontId,
      rulesDigest: inputContext.rules.digest,
      imageRoles: imageInputs.length,
      uniqueImages: imageInputs.filter((entry) => !entry.sharedWith).length,
      delivery: inputContext.images.delivery,
      attempts: inputContext.images.attempts,
      responses: inputContext.images.responses,
    })
    checkpoint()
    pass('内置 AI 看图完成讨论')
    pass('真实请求输入清单、回复关联及图片去重通过')
    assert.ok(reply.proposal, 'discussion must return the requested executable proposal')
    if (reply.proposal) {
      await call('ui_review_workspace', {
        id: frontId,
        expected_token: await token(),
        decision: 'accept',
        message_id: reply.id,
        step_delay_ms: 2000,
      })
      pass('采纳 AI 方案')
    }
    // Reviewing a proposal may keep the Agent-owned config draft open. Backend reads
    // deliberately reject that state; generation saves the draft before executing.
    const frontBefore = thread
    await call('ui_generate_workspace', {
      id: frontId,
      expected_token: await token(),
      kind: 'generate',
      confirm: true,
      step_delay_ms: 2000,
    })
    const frontAfter = await call('get_workspace', { id: frontId, detail: 'full' })
    assert.ok(frontAfter.latestGeneratedVersionId, 'frontend generation creates a candidate')
    assert.notEqual(frontAfter.latestGeneratedVersionId, frontBefore.latestGeneratedVersionId)
    const frontImage = frontAfter.versions.find(
      (version) => version.id === frontAfter.latestGeneratedVersionId,
    )?.image
    await verifyImage(frontImage?.name, 'frontend-generation')
    await verifyExecution(frontId, 'generate', 1, frontBefore.currentVersionId)
    const frozenRequest = await call('get_workspace', {
      id: frontId,
      detail: 'full',
      message_ids: [submitted.id],
    })
    assert.deepEqual(
      frozenRequest.messages[0].inputContext,
      inputContext,
      'proposal adoption and generation must not rewrite the earlier input context',
    )
    pass('界面上生成新候选')

    const capture = await request('tools/call', { name: 'ui_capture_app', arguments: {} })
    const picture = capture.result?.content?.find((part) => part.type === 'image')
    assert.ok(!capture.error && !capture.result?.isError && picture, 'UI capture returns an image')
    writeFileSync(join(artifacts, 'final.png'), Buffer.from(picture.data, 'base64'))

    const after = await balance('after')
    console.log(
      `All live checks passed. Anlas ${anlas(before)} → ${anlas(after)}（消耗 ${anlas(before) - anlas(after)}）。Artifacts: ${artifacts}`,
    )
  }
} catch (error) {
  failure = redact(error.stack || String(error))
  console.error(failure)
  if (hostPid && !readOnly && balances.length) {
    await balance('after-failure').catch(() => {})
  }
  console.error(`Artifacts: ${artifacts}`)
  process.exitCode = 1
} finally {
  client?.close()
  checkpoint(failure ? 'failed' : 'passed')
}
