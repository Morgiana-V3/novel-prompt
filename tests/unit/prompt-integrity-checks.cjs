// Pure syntax and adoption contracts. Provider/UI acceptance runs against the current dev host.
require('../support/register-typescript.cjs')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { gunzipSync } = require('node:zlib')
const { normalizeTag } = require('../../src/main/modules/tags/store.ts')
const { effectiveNoiseSchedule } = require('../../src/shared/generation/types.ts')
const { parsePrompt, possibleSentenceBreak } = require('../../src/shared/prompts/parser.ts')
const { promptStructure } = require('../../src/shared/prompts/structure.ts')
const { needsMangaText } = require('../../src/main/modules/skills/manga-focus.ts')
const { explainedSentenceEdit } = require('../../src/main/modules/prompts/prompt-omissions.ts')
const {
  draftConflictWarnings,
  presetWarnings,
} = require('../../src/shared/prompts/preset-warnings.ts')
const { changedPromptFields } = require('../../src/shared/prompts/output-draft.ts')
const { formatPromptSpacing } = require('../../src/shared/prompts/format.ts')
const {
  describedArtistMix,
  inspectPromptArtists,
  reviewArtistGroups,
} = require('../../src/shared/prompts/artist-protection.ts')
const { recordedArtistMix, withArtistMix } = require('../../src/shared/reverse/artist-source.ts')
const {
  adoptionPlan,
  changePreview,
} = require('../../src/renderer/src/features/prompts/partial-adoption.ts')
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
const {
  addFragmentLock,
  fragmentConflicts,
  fragmentStart,
  requireFragments,
} = require('../../src/shared/prompts/fragment-locks.ts')
const { diffSkillFile } = require('../../src/main/modules/skills/diff.ts')
const {
  mergeSkillFile,
  selectedSkillHunks,
  skillMergeSegments,
} = require('../../src/shared/skills/merge.ts')

// 原文契约覆盖整词、重复词、子串、相对次序、同名角色及其位置。这里只检查纯函数。
{
  const original = draft('hat, 1.2::brown hair, long hair ::, hat, 夜景', 'text, logo', [
    { id: 'A', prompt: 'woman, red dress', negative: 'blue dress', position: 'B2' },
    { id: 'B', prompt: 'man, blue coat', negative: 'hat', position: 'D2' },
  ])
  const range = '1.2::brown hair, long hair ::'
  const selections = [
    { field: 'base', text: '夜景' },
    { field: 'base', text: 'hat', start: 0 },
    { field: 'base', text: range },
    { field: 'character', character: 1, text: 'red dress' },
    { field: 'characterNegative', character: 1, text: 'blue dress' },
    { field: 'negative', text: 'logo' },
    { field: 'position', character: 2, text: 'D2' },
  ]
  const locks = selections.reduce((all, item) => addFragmentLock(original, all, item), [])
  const check = (patch) => fragmentConflicts(locks, { ...original, ...patch }, original)
  assert.deepEqual(check({ base: 'rain, ' + original.base }), [])
  assert.deepEqual(check({ negative: 'lettering, logo' }), [])
  assert.equal(fragmentStart(original, locks[0]), 0)
  assert.throws(() => addFragmentLock(original, [], { field: 'base', text: 'hat' }), /多次/)
  assert.throws(() => addFragmentLock(original, locks, selections[0]), /已锁定/)
  assert.throws(() => addFragmentLock(original, [], { field: 'character', text: 'woman' }))
  assert.throws(() => requireFragments(locks, draft('')), /锁定/)
  for (const base of [
    original.base.replace('hat', 'sun hat'),
    original.base.replace('hat', 'hatband'),
    original.base.replace('hat, ', ''),
    original.base.replace('1.2', '1.1'),
    original.base.replace(' ::', '::'),
    '夜景, hat, ' + range + ', hat',
    original.base + ', hat',
  ]) {
    assert.ok(check({ base }).length, base)
  }
  assert.ok(check({ negative: 'logo2' }).length)
  assert.ok(check({ characters: original.characters.slice().reverse() }).length)
  for (const [index, patch] of [
    [0, { negative: '' }],
    [0, { id: 'C' }],
    [0, { prompt: 'woman, blue dress' }],
    [1, { position: 'C3' }],
  ]) {
    const characters = structuredClone(original.characters)
    Object.assign(characters[index], patch)
    assert.ok(check({ characters }).length)
  }
  const middle = addFragmentLock(original, [], { field: 'character', character: 1, text: 'red' })
  assert.doesNotThrow(() =>
    requireFragments(middle, { ...original, characters: [{ id: 'A', prompt: 'woman, red coat' }] }),
  )
}
{
  const bundled = readFileSync(
    join(__dirname, '../../resources/skills/builtin/nai-prompt/SKILL.md'),
    'utf8',
  ).replace(/\r\n/g, '\n')
  const content = bundled.split('\n')
  const personal = [...content]
  personal[5] = '我的构图规则'
  personal[6] = '我的服装规则'
  personal.splice(37, 1)
  personal.push('保留我的自定义说明')
  const file = diffSkillFile(0, 'SKILL.md', personal.join('\r\n'), bundled)
  const comparison = { files: [file] }
  assert.equal(mergeSkillFile(file, new Set()), personal.join('\n'))
  const ids = file.hunks.map((hunk) => hunk.id)
  assert.equal(mergeSkillFile(file, selectedSkillHunks(comparison, ids)), bundled)
  const one = mergeSkillFile(file, new Set([ids[0]]))
  assert.ok(
    !one.includes('我的构图规则') &&
      one.includes('我的服装规则') &&
      one.endsWith('保留我的自定义说明'),
  )
  assert.throws(() => selectedSkillHunks(comparison, [ids[0], ids[0]]), /编号/)
  assert.throws(() => selectedSkillHunks(comparison, ['not-a-hunk']), /编号/)
  assert.deepEqual(diffSkillFile(0, 'SKILL.md', bundled, bundled).hunks, [])
  const paragraphs = diffSkillFile(0, 'SKILL.md', '原文\n保留', '原文\n## 新增\n\n甲\n\n乙\n\n保留')
  assert.equal(paragraphs.hunks.length, 2)
  assert.equal(
    mergeSkillFile(paragraphs, new Set([paragraphs.hunks[0].id])),
    '原文\n## 新增\n\n甲\n\n保留',
  )
  const removals = diffSkillFile(0, 'SKILL.md', '个人一\n原文\n个人二\n保留\n个人三', '原文\n保留')
  const removeIds = new Set(removals.hunks.map((hunk) => hunk.id))
  assert.equal(skillMergeSegments(removals, removeIds).filter((item) => item.removed).length, 3)
  assert.equal(mergeSkillFile(removals, removeIds), '原文\n保留')
  const firstLine = content.findIndex((text) => text === '## 组图、人物动作与景别')
  const lastLine = content.findIndex((text, index) => index > firstLine && /^## /u.test(text))
  assert.ok(firstLine > 0 && lastLine > firstLine)
  const prior = [...content.slice(0, firstLine), ...content.slice(lastLine)].join('\n')
  const rules = diffSkillFile(0, 'SKILL.md', prior, bundled)
  const idsByRule = rules.hunks.map((hunk) => hunk.id)
  assert.ok(idsByRule.length > 2)
  assert.equal(mergeSkillFile(rules, new Set(idsByRule)), bundled)
  assert.equal(mergeSkillFile(rules, new Set()), prior)
  const pick = mergeSkillFile(rules, new Set([idsByRule[1], idsByRule.at(-1)]))
  assert.equal(pick.split(content[firstLine]).length, 2)
  assert.ok(pick.includes(content[rules.hunks[1].builtin]))
  assert.ok(!pick.includes(content[rules.hunks[0].builtin]))
  const reference = diffSkillFile(
    1,
    'references/examples.md',
    undefined,
    content.slice(0, 15).join('\n'),
  )
  assert.equal(mergeSkillFile(reference, new Set()), '')
  assert.equal(
    mergeSkillFile(reference, new Set([reference.hunks[0].id])),
    content.slice(0, 15).join('\n'),
  )
}
const flower =
  'She has long dark brown hair that falls past her shoulders with a red flower ornament pinned high on one side of her head.'
const white = flower.replace('red flower', 'white flower')
const longLead = 'A long sentence with an unchanged first half. '.repeat(4)
assert.match(changePreview(longLead + white, longLead + flower), /white flower/)
assert.match(changePreview(longLead + flower, longLead + white), /red flower/)
assert.equal(changePreview('a'.repeat(119) + '🎨 blue'), 'a'.repeat(119) + '…')
assert.equal(changePreview('artist:rain'), 'artist:rain')
const explanation = '将 a red flower ornament 改为 a white flower ornament。'
assert.equal(explainedSentenceEdit(flower, white, explanation), true)
assert.equal(explainedSentenceEdit(flower, white, 'red → white'), true)
assert.equal(explainedSentenceEdit(flower, white, 'a red bow → a white bow'), false)
assert.equal(explainedSentenceEdit(flower, white, '保留她的花'), false)
assert.equal(explainedSentenceEdit(flower, white.replace('brown ', ''), explanation), false)
assert.equal(explainedSentenceEdit(flower, white.replace('pinned high ', ''), explanation), false)
assert.equal(explainedSentenceEdit(flower, '', explanation), false)
assert.equal(explainedSentenceEdit(flower, flower.replace('red ', ''), explanation), false)
const splitSentence = (text) => possibleSentenceBreak(text, parsePrompt(text), 0)
assert.equal(splitSentence('Thick, opaque strokes spread across the surface.'), true)
assert.equal(
  splitSentence(
    'Thick, opaque strokes of paint overlap in visible ridges, with broad brush marks shaping the light and shadow.',
  ),
  true,
)
assert.equal(splitSentence('Thick and opaque strokes of paint overlap in visible ridges.'), false)
for (const sample of [
  'Thick, opaque strokes of paint, blue sky, with broad brush marks shaping the light and shadow.',
  'Thick, opaque strokes of paint,\nwith broad brush marks shaping the light and shadow.',
  'Thick, sky, cloud',
  'Thick, A girl holds a brush.',
  'Thick,\nopaque strokes spread across the surface.',
  'artist:Thick, opaque strokes spread across the surface.',
  '1.1::Thick, opaque strokes spread across the surface. ::',
  'Thick, Text: opaque strokes spread across the surface.',
  'Thick | opaque strokes spread across the surface.',
]) {
  assert.equal(splitSentence(sample), false)
}
assert.match(
  draftConflictWarnings(draft('1.1::painterly ::', 'blurry, painterly'), 'v5')[0],
  /painterly/,
)
assert.deepEqual(
  draftConflictWarnings(
    draft('artist:sky, 0::rain ::, painterly', 'sky, rain, -1::painterly ::'),
    'v5',
  ),
  [],
)
assert.deepEqual(
  draftConflictWarnings(
    draft('2girls', '', [
      { prompt: 'girl, red hair', negative: 'black hair' },
      { prompt: 'girl, black hair', negative: 'red hair' },
    ]),
    'v5',
  ),
  [],
)
assert.equal(
  draftConflictWarnings(
    draft('1girl', 'brown_hair', [{ prompt: 'girl, brown hair, ribbon', negative: 'ribbon' }]),
    'v5',
  ).length,
  2,
)
for (const text of [
  '苏打水气泡，网点印刷，不要画成漫画',
  'monochrome, control panel',
  '黑白电影',
  'negative: screentone, manga',
  '{"negative_prompt":"manga"}',
  'without speech bubbles',
]) {
  assert.equal(needsMangaText(text), false, text)
}
for (const text of [
  '黑白漫画',
  '上下两格，无字',
  '一页四格故事',
  'speech_bubble',
  'two-panel comic strip',
  'screentone',
  '单幅，不要分镜，漫画风',
]) {
  assert.equal(needsMangaText(text), true, text)
}
const presetIssues = (
  base,
  ucPreset = 'heavy',
  qualityTags = true,
  version = 'v5',
  characters = [],
) => presetWarnings({ base, params: { ucPreset, qualityTags }, version, characters })
assert.match(presetIssues('1.1::film_grain ::, halftone')[0], /film grain、halftone/)
assert.deepEqual(presetIssues('artist:halftone, 0::film grain ::, -1::screentone ::'), [])
assert.deepEqual(presetIssues('ai-generated, halftone', 'light'), [])
assert.match(presetIssues('portrait', 'light', true, 'v5', [{ prompt: 'sepia' }])[0], /sepia/)
assert.match(presetIssues('multiple views', 'light', false, 'v4.5')[0], /multiple views/)
assert.match(presetIssues('sign, Text: STOP', 'none')[0], /no text/)
assert.deepEqual(presetIssues('sign, Text: STOP', 'none', false), [])
const oldDraft = draft('sky', '', [{ id: 'old', prompt: 'girl', position: 'A2' }])
assert.deepEqual(
  changedPromptFields(
    draft('sky', '', [{ id: 'new', prompt: 'girl', negative: '', position: 'A2' }]),
    oldDraft,
  ),
  [],
)
assert.deepEqual(
  changedPromptFields(draft('rain', 'sky', [{ prompt: 'girl', position: 'B2' }]), oldDraft),
  ['主提示词', '负面提示词', '角色'],
)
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
const positioned = (version, position) => ({
  ...newCard('1girl'),
  version,
  characters: [{ prompt: 'girl', position }],
})
assert.doesNotThrow(() =>
  parseCanvasProposalEdit({
    createOperations: [positioned('v5', '0.37,0.53'), positioned('v4.5', 'B3')],
  }),
)
assert.throws(
  () =>
    parseCanvasProposalEdit({
      createOperations: [positioned('v5', '0.37,0.53'), positioned('v4.5', '0.37,0.53')],
    }),
  /新卡 2.*角色 1.*V4\.5.*A1～E5/,
)
assert.throws(
  () =>
    parseCanvasProposalEdit({
      updateOperations: [{ id: 9, characters: [{ prompt: 'boy', position: '天上' }] }],
    }),
  /操作卡 #9.*角色 1/,
)
const checkNew = (base) => reviewCanvasPrompts({ createOperations: [newCard(base)] }, [], requested)
const sharedMix = canvasRequestedArtists('每张都原样保留以下画师串：' + pasted)
const withSecondMix = (base) =>
  reviewCanvasPrompts({ createOperations: [newCard(pasted), newCard(base)] }, [], sharedMix)
assert.equal(sharedMix.shared, true)
const lastRequest = '每张都原样保留以下画师串：' + pasted
const quote = canvasRequestedArtists('改回我刚刚贴的画师串，每张都原样保留。', lastRequest)
assert.equal(quote.fromPrevious, true)
assert.equal(quote.shared, true)
assert.equal(quote.locks[0].original, pasted)
assert.match(
  reviewCanvasPrompts({ createOperations: [newCard(pasted), newCard(pair)] }, [], quote),
  /新卡 2.*上条/,
)
assert.equal(canvasRequestedArtists('新建一张水墨。', lastRequest), undefined)
assert.equal(canvasRequestedArtists('不要沿用上一条画师串。', lastRequest), undefined)
const protectedBoth = canvasRequestedArtists(
  '两张都用刚才贴的画师串，不要改名字、顺序和权重。不要生成。',
  lastRequest,
)
assert.equal(protectedBoth?.fromPrevious, true)
assert.equal(protectedBoth?.shared, true)
assert.equal(protectedBoth?.locks[0].original, pasted)
assert.match(
  reviewCanvasPrompts({ createOperations: [newCard(pasted), newCard(pair)] }, [], protectedBoth),
  /新卡 2.*上条/,
)
assert.equal(
  canvasRequestedArtists('两幅都用以下画师串，别改权重。\n画师串：' + pasted).shared,
  true,
)
assert.equal(canvasRequestedArtists('两张都不要用刚刚的画师串。', lastRequest), undefined)
assert.equal(canvasRequestedArtists('保留上一条画师串，但是换掉名字。', lastRequest), undefined)
assert.equal(canvasRequestedArtists('两张都用刚才贴的画师串，第二张除外。', lastRequest), undefined)
const twoScenes = '一张在火车上，另一张在海边。\n画师串：' + pasted
for (const message of [
  '两张都用刚才贴的画师串，不要改名字、顺序和权重。按上面设计分别建两张 V5 独立生图卡，各出一张普通尺寸，横版 1216×832，竖版 832×1216。给我能对照的具体方案。不要额外收费或加参考图。',
  '不要新增参考图，两张都用上一条的画师串，不要修改人物。',
  '改回我刚刚贴的画师串，每张都原样保留。两幅构图不同。',
]) {
  const group = canvasRequestedArtists(message, twoScenes)
  assert.equal(group?.fromPrevious, true)
  assert.equal(group?.shared, true)
  assert.equal(group?.locks[0]?.original, pasted)
}
for (const refusal of [
  '两张都不使用上一条画师串。保留旧构图。',
  '不要加参考图。不要沿用上一条画师串，保留原来的人物。',
  '两张都用上一条的画师串，另一张用不同画师。',
  '第一张保留上一条的画师串，另一张不用。',
  '上一条贴的画师串，不沿用。保留原样的背景。',
]) {
  assert.equal(canvasRequestedArtists(refusal, twoScenes), undefined)
}
assert.equal(
  canvasRequestedArtists('原样保留上条画师串。', '画师串：' + mix + '\n画师串：' + pair),
  undefined,
)
assert.equal(
  canvasRequestedArtists('上一条画师串先不管。画师串：' + mix, lastRequest).locks[0].original,
  mix,
)
assert.equal(withSecondMix('1girl, ' + pasted + ', sky'), '')
assert.match(withSecondMix('1girl, sky'), /新卡 2.*画师/)
assert.match(withSecondMix(pair), /新卡 2.*画师/)
assert.match(withSecondMix(pasted.replace('0.7', '1.2')), /新卡 2.*画师/)
assert.equal(canvasRequestedArtists('两张不要共用画师串。画师串：' + pasted).shared, false)
assert.equal(canvasRequestedArtists('两张共用画师串：' + pasted + '\n第二张除外').shared, false)
assert.equal(
  canvasRequestedArtists('每张都保留画师串：' + pasted + '\n画师串：' + mix).shared,
  false,
)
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
