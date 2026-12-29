import assert from 'node:assert/strict'
import test from 'node:test'
import {
  RUNTIME_ENVIRONMENT_IDS,
  UPGRADABLE_RUNTIME_ENVIRONMENT_IDS,
  getRuntimeEnvironmentLabel,
  isRuntimeEnvironmentId,
  isRuntimeEnvironmentUpgradeAllowed,
} from './executor-runtime-environments'

test('runtime environment ids and labels cover the agent runtimes exposed in node details', () => {
  assert.deepEqual([...RUNTIME_ENVIRONMENT_IDS], ['opencode', 'codex', 'claude-code', 'pi'])
  assert.equal(getRuntimeEnvironmentLabel('opencode'), 'OpenCode')
  assert.equal(getRuntimeEnvironmentLabel('codex'), 'Codex')
  assert.equal(getRuntimeEnvironmentLabel('claude-code'), 'Claude Code')
  assert.equal(getRuntimeEnvironmentLabel('pi'), 'Pi')
  assert.equal(isRuntimeEnvironmentId('opencode'), true)
  assert.equal(isRuntimeEnvironmentId('shell'), false)
  assert.equal(isRuntimeEnvironmentId(null), false)
})

test('upgrade allowlist includes only independently upgradable runtimes and excludes bundled Pi', () => {
  assert.deepEqual([...UPGRADABLE_RUNTIME_ENVIRONMENT_IDS], ['opencode', 'codex', 'claude-code'])
  assert.equal(isRuntimeEnvironmentUpgradeAllowed('opencode'), true)
  assert.equal(isRuntimeEnvironmentUpgradeAllowed('codex'), true)
  assert.equal(isRuntimeEnvironmentUpgradeAllowed('claude-code'), true)
  assert.equal(isRuntimeEnvironmentUpgradeAllowed('pi'), false)
  assert.equal(isRuntimeEnvironmentUpgradeAllowed('bash'), false)
  assert.equal(isRuntimeEnvironmentUpgradeAllowed(undefined), false)
})
