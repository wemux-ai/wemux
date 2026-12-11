import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_AGENT_SETTINGS } from '@shared/agent-config'
import { applyLocalExecutorRuntimeEnv, applyLocalExecutorRuntimePolicy } from './local-executor-runtime-policy'

test('local Codex execution upgrades approval=never to on-request', () => {
  const result = applyLocalExecutorRuntimePolicy({
    isLocalExecutor: true,
    agentType: 'Codex',
    settings: {
      ...DEFAULT_AGENT_SETTINGS.Codex,
      approval: 'never',
    },
  })

  assert.equal(result && 'approval' in result ? result.approval : undefined, 'on-request')
})

test('local Codex execution keeps stricter approval policies', () => {
  const result = applyLocalExecutorRuntimePolicy({
    isLocalExecutor: true,
    agentType: 'Codex',
    settings: {
      ...DEFAULT_AGENT_SETTINGS.Codex,
      approval: 'untrusted',
    },
  })

  assert.equal(result && 'approval' in result ? result.approval : undefined, 'untrusted')
})

test('managed cloud Codex execution keeps its configured approval policy', () => {
  const result = applyLocalExecutorRuntimePolicy({
    isLocalExecutor: false,
    agentType: 'Codex',
    settings: {
      ...DEFAULT_AGENT_SETTINGS.Codex,
      approval: 'never',
    },
  })

  assert.equal(result && 'approval' in result ? result.approval : undefined, 'never')
})

test('local Claude execution switches bypassPermissions to default', () => {
  const result = applyLocalExecutorRuntimePolicy({
    isLocalExecutor: true,
    agentType: 'ClaudeCode',
    settings: {
      ...DEFAULT_AGENT_SETTINGS.ClaudeCode,
      permissionMode: 'bypassPermissions',
    },
  })

  assert.equal(result && 'permissionMode' in result ? result.permissionMode : undefined, 'default')
})

test('local Claude plan mode keeps plan mode instead of forcing default', () => {
  const result = applyLocalExecutorRuntimePolicy({
    isLocalExecutor: true,
    agentType: 'ClaudeCode',
    settings: {
      ...DEFAULT_AGENT_SETTINGS.ClaudeCode,
      permissionMode: 'default',
      planMode: true,
    },
  })

  assert.equal(result && 'planMode' in result ? result.planMode : undefined, true)
})

test('local Pi execution enables the tool approval gate', () => {
  const runtimeEnv = applyLocalExecutorRuntimeEnv({
    isLocalExecutor: true,
    agentType: 'Pi',
    runtimeEnv: { KEEP_ME: '1' },
  })

  assert.deepEqual(runtimeEnv, {
    KEEP_ME: '1',
    WEMUX_LOCAL_TOOL_APPROVAL: '1',
  })
})

test('managed cloud Pi execution never receives the local approval gate', () => {
  const runtimeEnv = applyLocalExecutorRuntimeEnv({
    isLocalExecutor: false,
    agentType: 'Pi',
    runtimeEnv: { KEEP_ME: '1' },
  })

  assert.deepEqual(runtimeEnv, { KEEP_ME: '1' })
})

test('managed cloud Claude execution keeps bypassPermissions', () => {
  const result = applyLocalExecutorRuntimePolicy({
    isLocalExecutor: false,
    agentType: 'ClaudeCode',
    settings: {
      ...DEFAULT_AGENT_SETTINGS.ClaudeCode,
      permissionMode: 'bypassPermissions',
    },
  })

  assert.equal(result && 'permissionMode' in result ? result.permissionMode : undefined, 'bypassPermissions')
})
