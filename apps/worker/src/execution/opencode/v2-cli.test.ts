// [INPUT]: OpenCode v2 CLI model output samples.
// [OUTPUT]: Model option normalization assertions.
// [POS]: OpenCode v2 CLI adapter unit coverage.
// [PROTOCOL]: 变更时更新此头部，然后检查同目录 AGENTS.md

import assert from 'node:assert/strict'
import test from 'node:test'
import { parseOpencodeV2ModelOutput } from './v2-cli'

test('parseOpencodeV2ModelOutput normalizes models, ignores noise, and keeps a valid configured default', () => {
  const parsed = parseOpencodeV2ModelOutput([
    'warning: something',
    'opencode/deepseek-v4.1-flash-free',
    'codexzh/gpt-5.4',
    'opencode/deepseek-v4.1-flash-free',
    'not a model',
  ].join('\r\n'), 'codexzh/gpt-5.4')

  assert.deepEqual(parsed.models.map((model) => model.id), [
    'opencode/deepseek-v4.1-flash-free',
    'codexzh/gpt-5.4',
  ])
  assert.equal(parsed.defaultModel, 'codexzh/gpt-5.4')
  assert.equal(parsed.models.find((model) => model.id === 'codexzh/gpt-5.4')?.isDefault, true)
  assert.equal(parsed.models.find((model) => model.id === 'codexzh/gpt-5.4')?.providerId, 'codexzh')
  assert.equal(parsed.models.find((model) => model.id === 'codexzh/gpt-5.4')?.modelId, 'gpt-5.4')
})

test('parseOpencodeV2ModelOutput falls back to the first listed model when the configured default is unavailable', () => {
  const parsed = parseOpencodeV2ModelOutput(
    'opencode/big-pickle\nopencode/mimo-v2.6-flash-free\n',
    'opencode-go/missing-model',
  )

  assert.equal(parsed.defaultModel, 'opencode/big-pickle')
  assert.equal(parsed.models[0]?.isDefault, true)
  assert.equal(parsed.models[1]?.isDefault, false)
})

test('parseOpencodeV2ModelOutput handles empty and noise-only output', () => {
  const parsed = parseOpencodeV2ModelOutput('warning: unavailable\n', 'codexzh/gpt-5.4')
  assert.deepEqual(parsed.models, [])
  assert.equal(parsed.defaultModel, 'codexzh/gpt-5.4')
})
