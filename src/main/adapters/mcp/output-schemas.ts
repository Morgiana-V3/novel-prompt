import { MIN_CANVAS_ZOOM, MAX_CANVAS_ZOOM } from '../../../shared/canvas-project'
import { LOCK_FIELDS } from '../../../shared/prompts/fragment-locks'
import { CANVAS_VISIBILITY } from '../../../shared/contracts/canvas-context'
import { GUIDE_TOPICS, SETTINGS_SECTIONS } from '../../../shared/contracts/desktop'
import { RESULT_SCHEMA } from './contract'
import type { Schema } from './schema'
import { pageExecutionObservationSchema, pageMessageEventSchema } from './workspace-event-schema'

const str = { type: 'string' }
const num = { type: 'number' }
const int = { type: 'integer' }
const bool = { type: 'boolean' }
const visibility = { type: 'string', enum: [...CANVAS_VISIBILITY] }
const objectSchema = { type: 'object' }
const nullable = (schema: Schema) => ({ anyOf: [schema, { type: 'null' }] })
const array = (items: Schema = objectSchema) => ({ type: 'array', items })
const shape = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema & { properties: Record<string, Schema>; required: string[] } => ({
  type: 'object',
  properties,
  required,
  additionalProperties: true,
})
const strings = array(str)
const draft = shape({
  base: str,
  negative: str,
  characters: array(shape({ prompt: str, negative: str, position: str }, ['prompt'])),
})
const image = shape({ name: str, url: str, width: num, height: num, storage: str }, ['name'])
const img2imgConfig = shape({ imageName: str, strength: num, noise: num })
const region = shape({ id: str, label: str, instruction: str, target: nullable(int) })
const page = shape(
  {
    total: int,
    matching: int,
    limit: int,
    revision: int,
    included: bool,
    hasMore: bool,
    nextBeforeVersionId: nullable(str),
    nextBeforeMessageId: nullable(str),
  },
  ['total', 'matching', 'revision', 'included', 'hasMore'],
)
const version = shape(
  {
    id: str,
    label: str,
    image: nullable(image),
    editor: shape({ draft, params: objectSchema, strength: num, regions: array(region) }),
    regionCount: int,
    detailDigest: str,
  },
  ['id', 'label'],
)
const message = shape(
  {
    id: str,
    role: str,
    text: str,
    textTruncated: bool,
    inputContext: objectSchema,
    event: pageMessageEventSchema,
    versionId: str,
    proposal: objectSchema,
    detailDigest: str,
  },
  ['id', 'role', 'text'],
)
const desktopWorkspace = shape(
  {
    id: str,
    revision: int,
    title: str,
    versionId: str,
    regionId: nullable(str),
    regionIds: strings,
    pane: str,
    editing: bool,
    composer: str,
    viewedVersionId: str,
    adoptedVersionId: str,
    regions: array(region),
    config: objectSchema,
    pendingRequestId: nullable(str),
    latestExecution: nullable(pageExecutionObservationSchema),
  },
  ['id', 'revision', 'title', 'versionId', 'regionId', 'pane', 'editing', 'composer'],
)
const desktop = shape({
  token: str,
  tab: str,
  draft,
  settingsPage: shape(
    {
      section: { type: 'string', enum: [...SETTINGS_SECTIONS] },
      guideTopic: { type: 'string', enum: [...GUIDE_TOPICS] },
    },
    ['section'],
  ),
  creationTabs: array(shape({ id: str, title: str, active: bool, empty: bool })),
  skillComparison: shape({
    personalId: str,
    builtinId: str,
    revision: str,
    selectedIds: strings,
    preview: bool,
    previewHunkId: nullable(str),
    busy: bool,
    agentOwned: bool,
    sources: array(shape({ id: str, name: str })),
    hunks: array(
      shape({
        id: str,
        path: str,
        section: str,
        personalLine: int,
        builtinLine: int,
        personalCount: int,
        builtinCount: int,
      }),
    ),
  }),
  creationAi: shape(
    {
      resultInstruction: str,
      fragmentLocks: array(
        shape(
          {
            field: { type: 'string', enum: [...LOCK_FIELDS] },
            character: int,
            text: str,
            occurrence: int,
            count: int,
            left: str,
            right: str,
            characterId: str,
          },
          ['field', 'text', 'count', 'occurrence', 'left', 'right'],
        ),
      ),
      fragmentIssues: array(shape({ index: int, label: str, reason: str })),
      partialWarnings: strings,
      protectedArtistGroups: array(shape({ field: str, section: int, original: str })),
      changes: array(
        shape(
          {
            id: str,
            selected: bool,
            bucket: { type: 'string', enum: ['base', 'negative', 'characters'] },
            group: str,
            label: str,
            kind: { type: 'string', enum: ['text', 'add', 'remove', 'structure'] },
            field: str,
            index: int,
            beforePreview: str,
            afterPreview: str,
          },
          ['id', 'selected', 'bucket', 'group', 'label', 'kind', 'beforePreview', 'afterPreview'],
        ),
      ),
    },
    ['partialWarnings', 'protectedArtistGroups', 'changes'],
  ),
  creationConfig: shape({ params: objectSchema, img2img: nullable(img2imgConfig) }),
  model: str,
  image: nullable(image),
  workspaceCreation: shape(
    {
      title: str,
      source: { type: 'string', enum: ['blank', 'current', 'image'] },
      imageName: str,
      busy: bool,
      canResume: bool,
      error: str,
    },
    ['title', 'source', 'busy', 'canResume'],
  ),
  workspace: nullable(desktopWorkspace),
  blockers: strings,
  frontend: nullable(objectSchema),
})
// frontend is optional before the first visible action; creationTabs is absent on older hosts.
desktop.required = desktop.required.filter(
  (text: string) =>
    ![
      'frontend',
      'creationTabs',
      'creationAi',
      'creationConfig',
      'workspaceCreation',
      'skillComparison',
      'settingsPage',
    ].includes(text),
)
const workspace = shape(
  {
    id: str,
    revision: int,
    title: str,
    currentVersionId: str,
    latestExecution: nullable(pageExecutionObservationSchema),
    detail: { type: 'string', enum: ['summary', 'full'] },
    delta: bool,
    notModified: bool,
    resetRequired: bool,
    partial: bool,
    sinceRevision: int,
    removedMessageIds: strings,
    removedVersionIds: strings,
    versions: array(version),
    messages: array(message),
    versionsPage: page,
    history: page,
    addedRegionId: str,
    regionId: str,
    outcome: str,
    deletedVersionId: str,
  },
  ['id', 'revision', 'detail'],
)
workspace.anyOf = [
  { required: ['notModified'], properties: { notModified: { enum: [true] } } },
  { required: ['delta', 'versions', 'messages', 'versionsPage', 'history'] },
]
const rules = nullable(
  shape({
    digest: str,
    task: str,
    selectedChars: int,
    sentChars: int,
    reusedChars: int,
    missingSelectedChars: int,
    charUnit: str,
    retentionSource: { type: 'string', enum: ['explicit-digests', 'delivery-cache'] },
    retentionNote: str,
    segmented: bool,
    manifestChanged: bool,
    removedIds: strings,
    manifest: array(
      shape({
        id: str,
        name: str,
        digest: str,
        scope: str,
        priority: int,
        textLength: int,
        selected: bool,
        required: bool,
        selectionReasons: strings,
        retainedBeforeRequest: bool,
      }),
    ),
    sections: array(shape({ id: str, digest: str, text: str })),
    selectedIds: strings,
    requiredIds: strings,
    missingRequiredIds: strings,
    bodiesNotModified: bool,
    selectionComplete: bool,
    nextAction: str,
  }),
)
const context = shape(
  {
    id: str,
    revision: int,
    model: str,
    skills: rules,
    inputContext: nullable(
      shape({
        requestId: str,
        capturedAt: num,
        revision: int,
        detailAvailable: bool,
        read: nullable(objectSchema),
      }),
    ),
    materials: objectSchema,
    requestId: nullable(str),
    request: nullable(objectSchema),
    draft,
    params: objectSchema,
    image: nullable(image),
    discussion: objectSchema,
    currentVersionId: str,
    adoptedVersionId: str,
    latestExecution: nullable(pageExecutionObservationSchema),
    candidates: array(
      shape({ id: str, groupId: str, label: str, adopted: bool, image: nullable(image) }),
    ),
    candidatesPage: page,
    groups: array(objectSchema),
    regions: array(region),
    processing: shape({
      state: str,
      activity: nullable(objectSchema),
      canAutoWakeAgent: bool,
      nextAction: str,
    }),
    instructions: str,
  },
  ['id', 'revision', 'model', 'skills'],
)
context.anyOf = [
  { required: ['requestId'] },
  {
    required: [
      'request',
      'draft',
      'params',
      'currentVersionId',
      'discussion',
      'candidates',
      'candidatesPage',
      'processing',
    ],
  },
]
const task = shape({ id: str, kind: str, status: str }, ['id', 'kind', 'status'])
const tasks = shape({ tasks: array(task) })
const report = shape({ text: str })
const guide = shape({ topic: str, content: str, fingerprint: str }, [
  'topic',
  'content',
  'fingerprint',
])
const dimensions = shape({ width: num, height: num })
const generation = shape({
  images: array(image),
  stopped: nullable(str),
  anlasChange: { type: ['number', 'string'] },
})
const favoriteFields = {
  id: str,
  name: str,
  note: str,
  tags: strings,
  createdAt: str,
  version: str,
  size: str,
  seed: nullable(int),
  base: str,
  characters: int,
  hasImage: bool,
}
const favoriteSummary = shape(favoriteFields, ['id', 'name'])
const snippet = shape({ id: str, name: str, text: str, category: str, updatedAt: int })
const canvasAttachments = array(
  shape({ kind: str, label: str, imageName: str, textLength: int, text: str }, ['kind', 'label']),
)
const scoredTag = shape({ name: str, score: num })
const modelState = shape({
  mode: { enum: ['off', 'active', 'paused'] },
  revision: int,
  pending: int,
})
const round = shape({
  requestId: str,
  traceId: str,
  taskId: nullable(str),
  task: str,
  format: { enum: ['text', 'json_object'] },
  createdAt: int,
  messageCount: int,
  round: int,
  images: int,
  length: int,
  deadline: int,
  tools: strings,
})
const namedSchemas: Record<string, Schema> = {
  set_ai_session: shape({ state: modelState }),
  read_ai_request: {
    anyOf: [
      shape({ state: modelState, requests: array(round), history: array(round) }),
      shape({ request: round, data: str, offset: int, nextOffset: nullable(int) }),
      shape({ request: round, imageIndex: int }),
    ],
  },
  answer_ai_request: shape({ requestId: str, traceId: str, round: int, delivered: bool }),
  get_workspace: workspace,
  get_workspace_context: context,
  ui_infinite_canvas: shape(
    {
      tabId: str,
      revision: int,
      selectedId: nullable(int),
      messageId: str,
      proposalId: str,
      nodeId: int,
      outputId: str,
      workspaceId: str,
      versionId: str,
      imageName: str,
      message: str,
      aiOpen: bool,
      outputs: array(
        shape({ outputId: str, versionId: str, imageName: str }, ['outputId', 'imageName']),
      ),
      latestExecution: nullable(pageExecutionObservationSchema),
    },
    ['tabId', 'revision', 'selectedId'],
  ),
  get_infinite_canvas_context: shape({
    open: bool,
    visibility,
    activeTabId: nullable(str),
    tabs: array(
      shape({ id: str, title: str, revision: int, dirty: bool, selectedId: nullable(int) }),
    ),
    document: nullable(
      shape(
        {
          tabId: str,
          revision: int,
          selectedId: nullable(int),
          camera: shape({
            x: num,
            y: num,
            zoom: { type: 'number', minimum: MIN_CANVAS_ZOOM, maximum: MAX_CANVAS_ZOOM },
          }),
          canUndo: bool,
          canRedo: bool,
          totalNodes: int,
          nextOffset: nullable(int),
          nextOutputOffset: nullable(int),
          images: array(),
          operations: array(),
          connections: array(shape({ from: int, to: int, role: str })),
          chat: shape(
            {
              open: bool,
              hasDraft: bool,
              threadId: str,
              compactedCount: int,
              uncompactedCount: int,
              draftReferences: array(shape({ id: int, outputId: str, sourceId: int }, ['id'])),
              draftAttachments: canvasAttachments,
              latestUserMessageId: str,
              pending: bool,
              message: shape(
                {
                  id: str,
                  role: str,
                  text: str,
                  proposalId: str,
                  proposalStatus: {
                    type: 'string',
                    enum: ['pending', 'unchanged', 'stale', 'unavailable', 'applied'],
                  },
                  references: array(shape({ id: int, outputId: str, sourceId: int }, ['id'])),
                  edit: objectSchema,
                  differences: array(
                    shape(
                      {
                        nodeId: int,
                        fields: array(shape({ label: str, before: str, after: str }, ['label'])),
                        anlasEstimate: str,
                        presetWarnings: array(str),
                      },
                      ['nodeId', 'fields'],
                    ),
                  ),
                  proposalIssue: str,
                  targetIds: array(int),
                  attachments: canvasAttachments,
                },
                ['id', 'role', 'text'],
              ),
            },
            ['open', 'hasDraft', 'threadId', 'pending', 'compactedCount', 'uncompactedCount'],
          ),
        },
        [
          'tabId',
          'revision',
          'selectedId',
          'camera',
          'canUndo',
          'canRedo',
          'totalNodes',
          'nextOffset',
          'images',
          'operations',
          'connections',
        ],
      ),
    ),
  }),
  get_app_state: shape(
    {
      desktop: nullable(desktop),
      tasks,
      connection: shape({
        sessionId: nullable(str),
        connected: bool,
        workspace: nullable(objectSchema),
        nextActions: array(objectSchema),
        recovery: str,
      }),
      capabilities: shape({
        ai: shape({
          enabled: bool,
          configured: bool,
          providerProtocol: { type: 'string', enum: ['responses', 'chat/completions'] },
          session: objectSchema,
        }),
        generation: objectSchema,
        canAutoWakeAgent: bool,
      }),
      visible: bool,
      infiniteCanvasOpen: bool,
      infiniteCanvasVisibility: visibility,
      version: str,
      hostPid: int,
      runtime: objectSchema,
    },
    ['desktop', 'tasks', 'capabilities', 'connection'],
  ),
  list_workspaces: shape({
    items: array(
      shape({
        id: str,
        title: str,
        updatedAt: num,
        image: nullable(image),
        versions: int,
        messages: int,
      }),
    ),
  }),
  list_workspace_requests: shape({
    items: array(shape({ id: str, requestId: str }, ['id', 'requestId'])),
  }),
  report_workspace_progress: shape({
    id: str,
    requestId: str,
    phase: { enum: ['processing', 'waiting'] },
    activity: nullable(objectSchema),
    canAutoWakeAgent: bool,
  }),
  delete_workspace: shape({
    id: str,
    outcome: { enum: ['deleted'] },
    records: str,
    images: str,
    sharedImages: str,
  }),
  delete_image: shape({ name: str, outcome: { enum: ['deleted', 'not_found'] } }),
  compare_workspace_versions: shape({ id: str, revision: int, adoptedVersionId: str }, [
    'id',
    'revision',
    'adoptedVersionId',
  ]),
  generate_workspace: shape(
    {
      workspace,
      image: nullable(image),
      adoptedVersionId: str,
      generatedVersionId: str,
      stopped: nullable(str),
    },
    ['workspace', 'adoptedVersionId'],
  ),
  run_workspace_image_tool: shape(
    {
      workspace,
      image: nullable(image),
      adoptedVersionId: str,
      generatedVersionId: str,
      stopped: nullable(str),
    },
    ['workspace', 'adoptedVersionId'],
  ),
  list_tasks: tasks,
  cancel_task: shape({
    tasks: array(task),
    id: str,
    cancellation: { enum: ['accepted', 'already_stopping', 'already_finished', 'not_found'] },
  }),
  navigate_app: desktop,
  apply_app_prompt: desktop,
  ui_capture_infinite_canvas: shape({
    tabId: str,
    revision: int,
    selectedId: nullable(int),
    capturedAt: str,
    original: dimensions,
    displayed: dimensions,
  }),
  ui_capture_app: shape(
    {
      capturedAt: str,
      original: dimensions,
      displayed: dimensions,
      desktop,
      beforeToken: str,
      stateChangedDuringCapture: bool,
    },
    ['original', 'displayed', 'desktop', 'stateChangedDuringCapture'],
  ),
  read_image: shape({ original: dimensions, displayed: dimensions }),
  read_image_prompt: shape(
    {
      ...draft.properties,
      width: num,
      height: num,
      sourceKind: nullable(str),
      artistGroups: array(shape({ field: str, section: int, original: str })),
      weightWarnings: strings,
      sampling: nullable(
        shape({
          version: str,
          seed: nullable(int),
          width: int,
          height: int,
          steps: int,
          sampler: str,
          noiseSchedule: str,
          guidance: num,
          cfgRescale: num,
        }),
      ),
    },
    [...draft.required, 'artistGroups', 'weightWarnings', 'sampling'],
  ),
  list_favorites: shape({ items: array(favoriteSummary), total: int, tags: strings }),
  get_favorite: shape(
    {
      ...favoriteFields,
      sourceKind: str,
      img2img: nullable(img2imgConfig),
      request: objectSchema,
      baseRequest: nullable(objectSchema),
      imagePath: nullable(str),
      sourceImage: nullable(str),
    },
    ['id', 'name', 'request'],
  ),
  save_favorite: shape({ outcome: { enum: ['saved'] }, favorite: favoriteSummary }),
  update_favorite: shape({ outcome: { enum: ['updated'] }, favorite: favoriteSummary }),
  delete_favorite: shape({ outcome: { enum: ['deleted'] }, id: str, name: str }),
  list_snippets: shape({ items: array(snippet), categories: strings }),
  save_snippet: shape({ outcome: { enum: ['created', 'updated'] }, snippet }),
  delete_snippet: shape({ outcome: { enum: ['deleted'] }, id: str, name: str }),
  reverse_image: shape(
    {
      tags: array(scoredTag),
      characters: array(scoredTag),
      characterModel: nullable(str),
      artists: array(shape({ model: str, tags: array(scoredTag) })),
      seconds: num,
      warnings: strings,
    },
    ['tags', 'characters', 'artists'],
  ),
  list_images: shape({
    items: array(image),
    total: int,
    hasMore: bool,
    nextBeforeName: nullable(str),
  }),
  generate_image: generation,
  inpaint_image: generation,
  ui_inpaint_creation_image: shape({
    token: str,
    sourceImageName: str,
    image,
    billing: shape({
      status: { enum: ['known', 'unknown'] },
      anlasDelta: nullable(num),
      usageDelta: nullable(num),
    }),
    stopped: nullable(str),
  }),
  prepare_inpaint: shape({
    image_name: str,
    width: num,
    height: num,
    mask_path: str,
    preview_path: str,
    selected_pixels: int,
    coverage: num,
    bounds: objectSchema,
  }),
  nai_subscription: shape({
    subscription: objectSchema,
    freeCheckForDefaults: objectSchema,
    observedAt: int,
    queryId: int,
  }),
  agent_guide: guide,
  inpaint_guide: report,
  prompt_guide: {
    anyOf: [
      report,
      shape({
        fingerprint: str,
        version: str,
        guide: str,
        skills: array(shape({ id: str, name: str, chars: int })),
      }),
    ],
  },
  analyze_prompt: report,
  search_tags: report,
  validate_tags: report,
  related_tags: report,
  tag_wiki: report,
  optimize_prompt: shape(
    {
      positive: str,
      negative: str,
      characters: draft.properties.characters,
      assessment: str,
      changes: array(objectSchema),
      invalid: strings,
      dropped: nullable(strings),
      fidelity: strings,
      verdict: { type: 'string', enum: ['converged', 'changes'] },
      verdict_reason: str,
      stabilized: strings,
      protected_artists: strings,
      warnings: strings,
    },
    [
      'positive',
      'negative',
      'characters',
      'assessment',
      'changes',
      'invalid',
      'dropped',
      'fidelity',
    ],
  ),
  preview_tag_translations: shape({
    items: array(shape({ name: str, category: int, current: str, suggested: str })),
    skipped: strings,
  }),
  preview_prompt: shape({
    summary: str,
    confidence: str,
    style: objectSchema,
    composition: objectSchema,
    scene: objectSchema,
    lighting: objectSchema,
    characters: array(objectSchema),
    emphasis: array(objectSchema),
    suppressed: array(objectSchema),
    risks: array(objectSchema),
    gap: str,
    suggestions: array(objectSchema),
    issues: array(objectSchema),
    tagCount: int,
    evidence: objectSchema,
  }),
  plan_inpaint: shape({
    plans: array(shape({ id: str, summary: str, warning: str, changes: array(objectSchema) })),
    mode: { enum: ['vision', 'text'] },
    skills: strings,
    original: draft,
  }),
  configure_tools: shape({
    activeGroups: strings,
    exposedToolCount: int,
    groups: array(shape({ id: str, description: str, tools: strings })),
  }),
  get_operation: {
    anyOf: [
      shape({ operation: nullable(objectSchema), result: objectSchema, nextAction: str }, [
        'operation',
      ]),
      shape({ items: array(objectSchema), retentionDays: int }),
    ],
  },
  list_skills: shape({
    items: array(
      shape({ id: str, name: str, enabled: bool, priority: int }, ['id', 'name', 'enabled']),
    ),
  }),
  get_skill: {
    anyOf: [
      report,
      shape({ id: str, name: str, content: str }),
      shape({ id: str, path: str, content: str }),
    ],
  },
  create_skill: shape({
    id: str,
    name: str,
    outcome: { enum: ['created'] },
    items: array(objectSchema),
  }),
  update_skill: shape({ id: str, name: str, chars: int, outcome: { enum: ['updated'] } }),
  delete_skill: shape({ id: str, outcome: { enum: ['deleted'] }, items: array(objectSchema) }),
  set_skill_config: shape({ items: array(objectSchema), outcome: str }, ['items']),
}
const workspaceWrites = [
  'create_workspace',
  'set_workspace_agent',
  'submit_workspace_request',
  'reply_workspace_request',
  'cancel_workspace_request',
  'propose_workspace_edit',
  'apply_workspace_action',
  'add_workspace_region',
  'update_workspace',
  'update_workspace_region',
  'delete_workspace_image',
]
for (const name of workspaceWrites) {
  namedSchemas[name] = workspace
}

/** Errors and operation-only recovery receipts are explicit alternatives, not
 * permissive success objects. Unknown extension tools keep their own schema. */
export function toolOutputSchema(name: string): Schema | undefined {
  const success = namedSchemas[name] ?? (name.startsWith('ui_') ? desktop : undefined)
  if (!success) {
    return undefined
  }
  return {
    title: `${name}.result`,
    type: 'object',
    properties: {
      error: RESULT_SCHEMA.properties.error,
      operation: RESULT_SCHEMA.properties.operation,
    },
    anyOf: [success, { required: ['error'] }, { required: ['operation'], maxProperties: 1 }],
    additionalProperties: true,
  }
}
