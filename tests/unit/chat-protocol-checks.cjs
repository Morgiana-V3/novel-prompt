// Pure request contracts only. Real GPT responses must be verified in the running application.
require('../support/register-typescript.cjs')
const assert = require('node:assert/strict')
const {
  chatProtocol,
  modelReasoningCapability,
} = require('../../src/shared/settings/ai-capabilities.ts')
const { prepareChatRequest } = require('../../src/main/providers/chat/request.ts')

const baseUrl = 'https://api.openai.com/v1'
const messages = [{ role: 'user', content: '换成厚涂风格' }]
const tools = [
  {
    type: 'function',
    function: {
      name: 'validate_tags',
      description: '校验标签',
      parameters: {
        type: 'object',
        properties: { tags: { type: 'array', items: { type: 'string' } } },
      },
    },
  },
]

for (const model of [
  'gpt-6-astra',
  'gpt-6.2-astra',
  'gpt-6.3-astra',
  'models/gpt-6.3-astra',
  ' openai/GPT-6.3-ASTRA ',
  'gpt-6.3-astra-2026-12-12',
  'gpt-6.1-sol',
  'gpt-6.2-sol',
]) {
  assert.equal(chatProtocol(model), 'responses', model)
  const capability = modelReasoningCapability(baseUrl, model)
  assert.equal(capability.options.includes('off'), false, model)
  const request = prepareChatRequest(
    messages,
    { baseUrl: baseUrl + '/chat/completions/', model, reasoningEffort: 'high' },
    { tools, json: true, temperature: 0.6 },
  )
  assert.equal(request.url, baseUrl + '/responses')
  assert.equal(request.body.model, model.trim().replace(/^models\//i, ''))
  assert.equal(request.body.store, false)
  assert.deepEqual(request.body.reasoning, { effort: 'high' })
  assert.deepEqual(request.body.input, messages)
  assert.deepEqual(request.body.text, { format: { type: 'json_object' } })
  assert.deepEqual(request.body.tools, [{ type: 'function', ...tools[0].function, strict: false }])
  for (const key of [
    'messages',
    'reasoning_effort',
    'response_format',
    'stream_options',
    'temperature',
  ]) {
    assert.equal(key in request.body, false, key)
  }
  const low = prepareChatRequest(messages, { baseUrl, model, reasoningEffort: 'off' }, {})
  assert.equal(low.body.reasoning.effort, 'low')
}

const canvas = prepareChatRequest(
  messages,
  { baseUrl: baseUrl + '/responses', model: 'gpt-6.3-astra', reasoningEffort: 'high' },
  { tools, onTextDelta: String },
)
assert.equal(canvas.url, baseUrl + '/responses')
assert.equal(canvas.body.stream, true)
assert.equal('stream_options' in canvas.body, false)
assert.equal(canvas.body.tools[0].name, 'validate_tags')
assert.equal(canvas.body.reasoning.effort, 'high')

const terra = prepareChatRequest(
  messages,
  { baseUrl, model: 'gpt-6.1-terra', reasoningEffort: 'off' },
  { tools },
)
assert.equal(terra.protocol, 'responses')
assert.equal(terra.body.reasoning.effort, 'none')
assert.ok(modelReasoningCapability(baseUrl, terra.body.model).options.includes('off'))

for (const model of ['gpt-6-sol', 'gpt-6-luna', 'gpt-5.4', 'gpt-6.3-astral', 'custom-astra']) {
  const request = prepareChatRequest(
    messages,
    { baseUrl, model, reasoningEffort: 'high' },
    { tools, json: true },
  )
  assert.equal(request.url, baseUrl + '/chat/completions', model)
  assert.deepEqual(request.body.messages, messages)
  assert.deepEqual(request.body.tools, tools)
  assert.deepEqual(request.body.response_format, { type: 'json_object' })
  if (model === 'gpt-6-sol' || model === 'gpt-6-luna') {
    assert.equal(request.body.reasoning_effort, 'none')
  } else if (model === 'gpt-5.4') {
    assert.equal(request.body.reasoning_effort, 'high')
  }
}

console.log('Chat / Responses request contracts passed')
