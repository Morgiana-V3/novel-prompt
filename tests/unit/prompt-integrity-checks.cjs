// Pure syntax and adoption contracts. Provider/UI acceptance runs against the current dev host.
require('../support/register-typescript.cjs')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { gunzipSync } = require('node:zlib')
const { normalizeTag } = require('../../src/main/modules/tags/store.ts')
const { effectiveNoiseSchedule } = require('../../src/shared/generation/types.ts')
const { parsePrompt } = require('../../src/shared/prompts/parser.ts')
const { promptStructure } = require('../../src/shared/prompts/structure.ts')
const { formatPromptSpacing } = require('../../src/shared/prompts/format.ts')
const {
  describedArtistMix,
  inspectPromptArtists,
  reviewArtistGroups,
} = require('../../src/shared/prompts/artist-protection.ts')
const { recordedArtistMix, withArtistMix } = require('../../src/shared/reverse/artist-source.ts')
const { adoptionPlan } = require('../../src/renderer/src/features/prompts/partial-adoption.ts')
const {
  reviewInpaintEdits,
  assertProposalWeights,
} = require('../../src/main/modules/prompts/prompt-integrity.ts')
const { interactionIssues } = require('../../src/shared/prompts/interactions.ts')
const { parseCanvasProposalEdit } = require('../../src/shared/canvas-ai-proposal.ts')
const {
  canvasRequestedArtists,
  reviewCanvasPrompts,
} = require('../../src/main/modules/prompts/canvas-prompt-review.ts')
const {
  parsePromptVariant,
  promptVariantEdit,
} = require('../../src/main/modules/prompts/canvas-prompt-variant.ts')
const {
  captureModelInput,
  parseModelReply,
} = require('../../src/main/modules/prompts/agent-model-payload.ts')
const { optimizationGuard } = require('../../src/main/modules/prompts/optimization-review.ts')
const { stabilizeResult, reviewKey } = require('../../src/main/modules/prompts/convergence.ts')

const bundle = (name) =>
  JSON.parse(
    gunzipSync(readFileSync(join(__dirname, '../../resources/default-data', name + '.json.gz'))),
  )
const tags = new Map(bundle('tags').tags)
const aliases = new Map(bundle('aliases'))
const categoryOf = (core) => {
  const name = normalizeTag(core)
  return tags.get(name) ?? tags.get(aliases.get(name))
}
const pair = '0.7::artist:wool bl::, 0.8::artist:saeki shun::'
const mix =
  '1.2::artist:bindonkan ::, 0.95::artist:shigatsu shizuki ::, 0.9::artist:anderson m0311 ::'
const draft = (base, negative = '', characters = []) => ({ base, negative, characters })
const review = (base) => reviewArtistGroups(draft(base), categoryOf)

for (const name of ['wool bl', 'shigatsu_shizuki', 'anderson m0311', 'waochi.', 'majin go!']) {
  assert.equal(categoryOf(name), 1, name)
  assert.equal(inspectPromptArtists(name, categoryOf).roles.get(0), 'catalog')
}
for (const text of [
  'artist:rain',
  'Artist ： Unlisted.Name!',
  'artist:未收录_873',
  'artist:majin go!',
]) {
  assert.equal(inspectPromptArtists(text, categoryOf).roles.get(0), 'explicit')
}
for (const text of ['@unlisted_x789', 'unlisted369', 'by unknownname789', '0.8::unlistednom ::']) {
  assert.deepEqual([...inspectPromptArtists(text, categoryOf).roles.values()], ['possible'])
}
for (const text of [
  'rain, sky',
  '"artist:rain, 123::"',
  'Text: artist:rain, 12::sky::',
  'source#rain',
]) {
  assert.deepEqual(review(text).locks, [], text)
}
// Real spelling and shared whitespace, including an alias ending with punctuation.
const suppliedMix = '1.15::waochi., shigatsu_shizuki ::, 0.9::anderson m0311 ::, wool bl'
const suppliedNames = ['waochi.', 'shigatsu_shizuki', 'anderson m0311', 'wool bl']
for (const instruction of [
  '雨夜双人。继续用以下画师串，不变动内部任何字符。' + suppliedMix,
  '画师串：' + suppliedMix + '\n左侧女仆握住伞柄。',
  'Artists: ' + suppliedMix,
  '保留画师串 ' + suppliedMix,
  '画师串：' + suppliedMix + '，不要添加其他人',
  'two women\n' + suppliedMix,
]) {
  assert.deepEqual(describedArtistMix(instruction, categoryOf), {
    base: suppliedMix,
    names: suppliedNames,
  })
}
for (const instruction of [
  '不要使用画师串：' + suppliedMix,
  '负面：\n' + suppliedMix,
  '不要使用以下画师串：\n' + suppliedMix,
  '示例：\n' + suppliedMix,
  'Text: artist:someone',
  '2girls, shared umbrella',
  'avoid artist:waochi.',
  '雨夜两人共伞。',
  '画师不变，调整右边的人物姿势。',
]) {
  assert.equal(describedArtistMix(instruction, categoryOf).base, '', instruction)
}
assert.equal(describedArtistMix('画师串：unlistednameqz', categoryOf).base, 'unlistednameqz')
const wrappedMix = suppliedMix.replace('waochi., ', 'waochi.,\n  ').replace('::, 0.9', '::,\r\n0.9')
assert.deepEqual(describedArtistMix('画师串：' + wrappedMix + '\n伞面向右。', categoryOf), {
  base: wrappedMix,
  names: suppliedNames,
})
const declared = reviewArtistGroups(draft('unlistednameqz'), categoryOf, ['unlistednameqz'])
assert.equal(declared.locks[0].original, 'unlistednameqz')
assert.deepEqual(declared.compare(draft('2girls, unlistednameqz, rain')), [])
assert.equal(declared.compare(draft('2girls, rain'))[0].kind, 'artist')
const fromBlank = adoptionPlan(
  draft(''),
  draft('2girls, ' + suppliedMix + ', rain'),
  suppliedNames,
  true,
)
const acceptSet = new Set(fromBlank.changes.map((c) => c.id))
const acceptedMix = fromBlank.transition(draft(''), new Set(), acceptSet)
assert.equal(acceptedMix.draft.base, '2girls, ' + suppliedMix + ', rain')
assert.equal(fromBlank.transition(acceptedMix.draft, acceptSet, new Set()).draft.base, '')
const twoPeople = withArtistMix('2girls, rain, Text: Umbrella', suppliedMix)
assert.equal(twoPeople, '2girls, ' + suppliedMix + ', rain, Text: Umbrella')
assert.equal(
  withArtistMix('fur dataset, 1boy, 1girl, sky', suppliedMix),
  'fur dataset, 1boy, 1girl, ' + suppliedMix + ', sky',
)
assert.equal(withArtistMix('   2girls, rain.  ', ''), '   2girls, rain.  ')
function readSourceMix(base) {
  const parsed = parsePrompt(base)
  const { roles, warnings } = inspectPromptArtists(base, categoryOf, parsed)
  return recordedArtistMix(base, {
    tokens: parsed.map((t) => ({ ...t, artistRole: roles.get(t.start) })),
    weightWarnings: warnings,
  })
}
assert.deepEqual(readSourceMix(twoPeople), { recorded: suppliedMix, automatic: true, warning: '' })
for (const base of [
  '2girls, rain',
  '2girls | artist:waochi.',
  '2girls, artist:waochi., sky, artist:bindonkan',
  '2girls, 1.0::artist:waochi.',
  'Text: artist:waochi.',
]) {
  assert.equal(readSourceMix(base).recorded, '')
}
assert.equal(readSourceMix('1.2::artist:bindonkan, sky ::').automatic, false)
const shared = '0.75::{artist:wool bl}, [sky], artist:saeki shun ::'
const sharedTokens = parsePrompt(shared)
const sharedRoles = inspectPromptArtists(shared, categoryOf, sharedTokens).roles
assert.deepEqual(
  sharedTokens.map((token) => sharedRoles.get(token.start)),
  ['explicit', 'shared', 'explicit'],
)
for (const group of [
  pair,
  mix,
  shared,
  '[waochi.]',
  'wlop, unlistednom, artist:bindonkan',
  'artist:rain, artist:rain',
  '-1::artist:majin go! ::',
]) {
  const source = review('sky, ' + group + ', rain')
  assert.deepEqual(source.locks, [{ field: '主提示词', section: 1, original: group }], group)
  assert.deepEqual(source.compare(draft('sky, ' + group + ', snow')), [], group)
  for (const target of [
    'sky, rain',
    'sky, rain, ' + group,
    'sky | ' + group + ', rain',
    'sky, ' + group + ', ' + group + ', rain',
  ]) {
    assert.ok(
      source.compare(draft(target)).some((issue) => issue.kind === 'artist'),
      target,
    )
  }
}
const compiled = review(mix)
for (const changed of [
  mix.replace('1.2', '1.25'),
  mix.replace(' ::', '::'),
  mix.replace('artist:', ''),
  mix.replace(', ', ', sky, '),
  mix.split(', ').reverse().join(', '),
]) {
  assert.equal(compiled.compare(draft(changed))[0]?.kind, 'artist', changed)
  assert.deepEqual(compiled.compare(draft(changed), true), [], changed)
}
assert.equal(review('rain').compare(draft('rain, wlop'))[0].kind, 'artist')
assert.equal(review(shared).compare(draft(shared.replace('sky', 'snow')))[0].kind, 'artist')
assert.equal(review('artist:missing_name').compare(draft('sky', 'missing name')).length, 2)
assert.equal(review('artist:rain').compare(draft('rain'))[0].kind, 'artist')
assert.equal(
  review('0.9::artist:wlop::').compare(draft('0.9::artist:wlop::, artist:saeki shun'))[0].kind,
  'artist',
)

for (const text of [
  mix,
  pair,
  shared,
  '0::sky::',
  '-6::sky ::',
  '{sky::',
  String.raw`\{sky\}`,
  'Text: [x] :: 20::',
  '"20::"',
]) {
  assert.deepEqual(promptStructure(text).warnings, [], text)
}
for (const text of [
  '0.7::sky',
  'sky ::',
  '[rain',
  'rain}',
  '1::2::rain::',
  '1::::',
  '1::year 2024::',
  '0.9::artist:anderson m0311::',
  '0311::sky ::',
]) {
  const warnings = promptStructure(text).warnings
  assert.ok(warnings.length, text)
  assert.equal(compiled.compare(draft(text), true)[0].kind, 'weight', text)
  assert.deepEqual(
    review(text).compare(draft(text, 'rain')),
    [],
    'existing issue does not block a separate field',
  )
}
const original = draft('rain, ' + pair + ', sky', 'lowres', [
  { prompt: '', negative: 'artist:majin go!' },
  { prompt: mix, negative: '-1::artist:rain ::', position: 'B2' },
])
const protection = reviewArtistGroups(original, categoryOf)
assert.equal(protection.locks.length, 4)
assert.ok(
  protection
    .compare({ ...original, characters: original.characters.slice(1) })
    .every((item) => item.bucket === 'characters'),
)
const candidate = { ...original, base: 'snow, ' + pair + ', clouds', negative: 'blurry' }
const plan = adoptionPlan(original, candidate, protection.names)
const none = new Set()
const all = new Set(plan.changes.map((change) => change.id))
assert.ok(all.size >= 2)
for (const selected of [all, ...plan.changes.map((change) => new Set([change.id]))]) {
  const adopted = plan.transition(original, none, selected)
  assert.equal(adopted.error, undefined)
  assert.ok(adopted.draft.base.includes(pair))
  assert.deepEqual(protection.compare(adopted.draft), [])
  assert.equal(plan.transition(adopted.draft, selected, none).draft.base, original.base)
}
const rejected = adoptionPlan(original, { ...original, base: 'sky' }, protection.names)
assert.match(
  rejected.transition(original, none, new Set(rejected.changes.map((change) => change.id))).error,
  /画师/,
)
const input =
  ' sky,   0.7::artist:wool  bl::,  ' +
  '0.8::artist:saeki shun::,\n  blue   sky, Text: artist:rain  123::'
const tokens = parsePrompt(input)
const { roles } = inspectPromptArtists(input, categoryOf, tokens)
const lettering = 'Text: 温热的茶\t  \n第二行   \n'
assert.equal(formatPromptSpacing('  ' + lettering, []), lettering)
assert.equal(
  formatPromptSpacing('blue   sky, ' + lettering, parsePrompt('blue   sky, ' + lettering)),
  'blue sky, ' + lettering,
)
const formatted = formatPromptSpacing(
  input,
  tokens.map((token) => ({ ...token, artistRole: roles.get(token.start) })),
)
assert.equal(
  formatted,
  'sky, 0.7::artist:wool  bl::,  0.8::artist:saeki shun::, blue sky, Text: artist:rain  123::',
)

const request = {
  mode: 'optimize',
  version: 'v5',
  instruction: '',
  prompt: pair,
  negative: 'lowres',
  characters: original.characters,
}
const change = {
  positive: 'rain',
  negative: 'blurry',
  characters: [],
  changes: [{ scope: 'positive' }, { scope: 'negative' }, { scope: 'character' }],
}
const guard = optimizationGuard(request)
assert.ok(guard.check(change).length >= 2)
assert.equal(change.positive, request.prompt)
assert.equal(change.negative, 'blurry')
assert.deepEqual(change.characters, original.characters)
assert.deepEqual(
  change.changes.map((item) => item.scope),
  ['negative'],
)
const unlocked = { ...request, allowArtistChanges: true }
assert.notEqual(reviewKey(request, change, ''), reviewKey(unlocked, change, ''))
const next = { ...change, positive: 'artist:bindonkan' }
assert.deepEqual(optimizationGuard(unlocked).check(next), [])
next.positive = '1.2::artist:bindonkan'
assert.ok(optimizationGuard(unlocked).check(next).length)
assert.equal(next.positive, pair)
assert.deepEqual(
  stabilizeResult(request, { ...change, negative: request.negative }).characters,
  original.characters,
)
const identified = [
  { id: 'left', prompt: 'red cup', position: 'A3' },
  { prompt: '', negative: 'yellow' },
  { id: 'center', prompt: 'blue cup', position: 'C3' },
  { id: 'right', prompt: 'yellow cup', position: 'E3' },
]
const withIds = optimizationGuard({ ...request, characters: identified })
const revised = identified.map(({ prompt, position, negative }) => ({ prompt, position, negative }))
revised[2].prompt += ', tea'
const cupResult = { ...change, characters: revised }
assert.deepEqual(withIds.check(cupResult), [])
assert.deepEqual(
  cupResult.characters.map((entry) => entry.id),
  ['left', undefined, 'center', 'right'],
)
assert.equal(cupResult.characters[2].prompt, 'blue cup, tea')
assert.equal(revised[2].id, undefined)
const withInsertion = {
  ...change,
  characters: [identified[0], identified[1], { prompt: 'lemon' }, ...identified.slice(2)],
}
assert.deepEqual(withIds.check(withInsertion), [])
assert.equal(withInsertion.characters[3].id, 'center')
for (const ambiguous of [
  revised.filter((character) => character.prompt),
  [identified[3], ...identified.slice(1, 3), identified[0]],
  revised.map((item, i) => (i === 2 ? { ...item, position: 'A3' } : item)),
  revised.slice(0, 3),
]) {
  const candidate = { ...change, characters: ambiguous }
  assert.ok(withIds.check(candidate).some((warning) => warning.includes('角色标识')))
  assert.deepEqual(candidate.characters, identified)
}
const localPlan = {
  warning: '',
  changes: [
    { field: 'base', before: pair, after: 'sky' },
    { field: 'negative', before: 'lowres', after: 'blurry' },
    { field: 'character', characterIndex: 0, before: 'cat', after: '2::cat' },
    { field: 'characterNegative', characterIndex: 0, before: 'artist:rain', after: 'rain' },
  ],
}
reviewInpaintEdits(draft(pair, 'lowres', [{ prompt: 'cat', negative: 'artist:rain' }]), localPlan)
assert.match(localPlan.warning, /异常/)
const targeted = {
  warning: '',
  changes: [
    { field: 'character', characterIndex: 0, before: 'red cup', after: 'white cup' },
    { field: 'character', characterIndex: 2, before: 'blue cup', after: 'blue cup, tea' },
    { field: 'negative', before: 'lowres', after: 'blurry' },
  ],
}
reviewInpaintEdits(draft('', 'lowres', identified), targeted, undefined, 2)
assert.match(targeted.warning, /其他角色/)
assert.deepEqual(
  targeted.changes.map((entry) => entry.after),
  ['blue cup, tea', 'blurry'],
)
assert.deepEqual(
  localPlan.changes.map((change) => [change.field, !!change.requiresArtistReview]),
  [
    ['base', true],
    ['negative', false],
    ['characterNegative', true],
  ],
)
assert.throws(() => assertProposalWeights(review('sky').compare(draft('2::sky'))), /异常权重/)
assert.equal(effectiveNoiseSchedule('v5', 'native', false), 'native')
assert.equal(effectiveNoiseSchedule('v5', 'exponential', true), 'karras')
assert.equal(effectiveNoiseSchedule('v4.5', 'native', true), 'karras')
assert.equal(effectiveNoiseSchedule('v4.5', 'exponential', true), 'exponential')
const interactions = (...prompts) =>
  interactionIssues(
    '',
    prompts.map((prompt) => ({ prompt })),
  )
assert.equal(interactions('mutual#eye contact, mutual#eye_contact', 'holding book').length, 1)
assert.deepEqual(interactions('mutual#eye contact', 'MUTUAL#eye_contact'), [])
assert.equal(interactions('source#giving, target#giving').length, 2)
assert.equal(interactions('source#giving', '-1::target#giving ::').length, 1)
assert.equal(interactions('mutual#eye contact', '0::mutual#eye contact ::').length, 1)
assert.deepEqual(interactions('source#giving', 'target#giving'), [])
assert.deepEqual(interactions('holding lantern', 'Text: mutual#eye contact'), [])
assert.equal(interactionIssues('source#giving', [])[0].where, '主提示词')
const ref = {
  imageId: 1,
  mode: 'character&style',
  targetCharacterIds: ['vendor'],
  preferSameOutfit: false,
}
const bound = {
  kind: 'generate',
  version: 'v5',
  characters: [{ id: 'vendor', prompt: 'girl, holding lantern' }],
  preciseReferences: [ref],
}
assert.equal(
  parseCanvasProposalEdit({ createOperations: [bound] }).createOperations[0].preciseReferences[0]
    .preferSameOutfit,
  false,
)
assert.throws(
  () => parseCanvasProposalEdit({ createOperations: [{ ...bound, characters: [] }] }),
  /关联角色/,
)
assert.throws(
  () => parseCanvasProposalEdit({ createOperations: [{ ...bound, version: 'v4.5' }] }),
  /V5/,
)
assert.throws(
  () => parseCanvasProposalEdit({ connectWires: [{ ...ref, role: 'vibe', operationId: 3 }] }),
  /精确参考/,
)
assert.throws(
  () =>
    parseCanvasProposalEdit({
      connectWires: [{ ...ref, role: 'precise', operationId: 3, mode: 'style' }],
    }),
  /精确参考/,
)
const projected = captureModelInput(
  [{ role: 'user', content: '2girls, library', unrelated: 'unused' }],
  { json: true, provider: { model: 'unused' } },
)
assert.equal(projected.json.includes('unused'), false)
assert.equal(projected.expectsJson, true)
assert.throws(() => parseModelReply({ content: 'no JSON' }, [], true), /JSON/)
assert.throws(
  () => parseModelReply({ tool_calls: [{ name: 'run_operation', arguments: {} }] }, [], false),
  /清单/,
)
assert.throws(() => parseModelReply({ content: '  ' }, [], false), /非空/)
const settings = { id: 2, cfgRescale: 0.24, noiseSchedule: 'karras' }
assert.deepEqual(
  parseCanvasProposalEdit({ updateOperations: [settings] }).updateOperations[0],
  settings,
)
assert.throws(() =>
  parseCanvasProposalEdit({ updateOperations: [{ ...settings, cfgRescale: 1.01 }] }),
)
assert.throws(() =>
  parseCanvasProposalEdit({ updateOperations: [{ ...settings, noiseSchedule: 'unknown' }] }),
)
const pasted = pair.replace(', ', ',\n  ')
const requested = canvasRequestedArtists('按原样保留。画师串：' + pasted)
assert.equal(requested.locks[0].original, pasted)
const newCard = (base) => ({ kind: 'generate', base })
const checkNew = (base) => reviewCanvasPrompts({ createOperations: [newCard(base)] }, [], requested)
assert.equal(checkNew('2girls, ' + pasted + ', rain'), '')
for (const changed of ['2girls', pair, pasted.replace('0.7', '1.2'), pasted + ', ' + pasted]) {
  assert.match(checkNew(changed), /画师/)
}
assert.equal(
  reviewCanvasPrompts({ createOperations: [newCard(mix), newCard(pair)] }, [], requested),
  '',
)
assert.match(
  reviewCanvasPrompts(
    { updateOperations: [{ id: 1, base: 'rain' }] },
    [{ id: 1, ...draft('') }],
    requested,
  ),
  /画师/,
)
const card = { id: 2, ...draft(pair, 'lowres') }
const update = (...patches) =>
  reviewCanvasPrompts({ updateOperations: patches.map((patch) => ({ id: 2, ...patch })) }, [card])
assert.equal(update({ negative: 'blurry' }, { base: pair + ', sky' }), '')
assert.match(update({ base: 'artist:wool bl' }), /画师/)
assert.match(update({ base: pair + ', sky' }, { negative: '0.9::rain' }), /权重/)
assert.equal(reviewCanvasPrompts({ createOperations: [draft(mix)] }, []), '')
assert.match(reviewCanvasPrompts({ createOperations: [draft('0.9::artist:a1::')] }, []), /权重/)
assert.deepEqual(
  stabilizeResult(request, {
    ...change,
    changes: [{ scope: 'positive' }, { scope: 'negative' }, { scope: 'character' }],
  }).changes,
  [{ scope: 'negative' }],
)
const variantSource = {
  ...card,
  kind: 'generate',
  version: 'v5',
  sourceId: null,
  preciseReferences: [],
  vibeReferences: [],
  base: pair + ', sky, blue sky, A river winds past the village., A stone bridge.',
  characters: [{ prompt: 'calico cat', negative: 'silver bell', position: 'C3' }],
  params: {
    seed: 0,
    count: 3,
    qualityTags: true,
    qualityMode: 'light',
    omitReferenceBindingFields: undefined,
    noiseSchedule: 'native',
    cfgRescale: 0.15,
  },
}
const changeOne = (overrides, source = variantSource) =>
  promptVariantEdit(
    source,
    parsePromptVariant({
      nodeId: 2,
      field: 'base',
      before: 'A river winds past the village.',
      after: 'Water costs $&.',
      ...overrides,
    }),
  ).edit.createOperations[0]
const vendorCard = {
  ...variantSource,
  version: 'v5',
  characters: bound.characters,
  preciseReferences: [
    { ...ref, imageName: 'reference.png', strength: 1, fidelity: 1, bindingOverrides: undefined },
  ],
}
const localNegative = changeOne(
  { field: 'characterNegative', before: '', after: 'blue hair', characterIndex: 0 },
  vendorCard,
)
assert.deepEqual(localNegative.characters, [{ ...bound.characters[0], negative: 'blue hair' }])
assert.deepEqual(localNegative.preciseReferences, [{ ...ref, strength: 1, fidelity: 1 }])
assert.equal(vendorCard.characters[0].negative, undefined)
assert.equal(localNegative.base, variantSource.base)
assert.throws(
  () =>
    changeOne({ field: 'characterNegative', before: '', after: 'blue hair', characterIndex: 0 }),
  /空白/,
)
assert.throws(() => changeOne({ field: 'base', before: '', after: 'blue hair' }))
assert.throws(
  () =>
    changeOne(
      {},
      {
        ...vendorCard,
        preciseReferences: [{ ...vendorCard.preciseReferences[0], imageId: undefined }],
      },
    ),
  /固定种子/,
)
const control = changeOne({})
assert.equal(control.base, pair + ', sky, blue sky, Water costs $&., A stone bridge.')
assert.deepEqual(control.characters, variantSource.characters)
assert.equal(control.seed, 0)
assert.equal(control.count, 1)
assert.equal(control.cfgRescale, 0.15)
assert.equal(control.qualityMode, 'light')
assert.equal('omitReferenceBindingFields' in control, false)
assert.equal(
  changeOne(
    {},
    { ...variantSource, params: { ...variantSource.params, omitReferenceBindingFields: false } },
  ).omitReferenceBindingFields,
  false,
)
const otherRole = changeOne({
  field: 'characterNegative',
  characterIndex: 0,
  before: 'silver',
  after: 'golden',
})
assert.deepEqual(otherRole.characters[0], {
  ...variantSource.characters[0],
  negative: 'golden bell',
})
assert.equal(variantSource.characters[0].negative, 'silver bell')
assert.equal(otherRole.base, variantSource.base)
assert.equal(changeOne({ field: 'negative', before: 'lowres', after: '' }).negative, '')
for (const invalid of [
  { before: 'sky' },
  { before: 'missing' },
  { before: ' ' },
  { before: 'sky', after: 'sky' },
  { field: 'character' },
  { field: 'character', characterIndex: 1 },
  { characterIndex: 0 },
  { nodeId: 1 },
  { before: 'wool bl' },
  { after: '0.9::water' },
  { after: 'river', count: 3 },
]) {
  assert.throws(() => changeOne(invalid))
}
for (const invalid of [
  { kind: 'inpaint' },
  { sourceId: 1 },
  { params: { seed: null } },
  { preciseReferences: [{ imageId: 1 }] },
  { vibeReferences: [{ imageId: 1 }] },
]) {
  assert.throws(() => changeOne({}, { ...variantSource, ...invalid }), /固定种子/)
}
console.log(
  'PASS prompt integrity · artist ranges, weight syntax, field rollback and partial adoption',
)
