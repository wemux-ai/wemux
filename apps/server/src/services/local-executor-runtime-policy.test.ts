import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_AGENT_SETTINGS } from '@shared/agent-config'
import { applyLocalExecutorRuntimeEnv, applyLocalExecutorRuntimePolicy, resolveLocalExecutorRuntimeOverrides } from './local-executor-runtime-policy'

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

// 工作区会话执行与 Bot 私聊共用同一入口：先按执行节点归属判定 isLocal，再同时套用两条策略。
const resolveOverridesForExecutor = (params: {
  executor?: { executorSource?: string | null; managedBy?: string | null; runtimeClass?: string | null } | null
  agentType: 'Codex' | 'ClaudeCode' | 'Pi'
  settings?: ReturnType<typeof applyLocalExecutorRuntimePolicy>
  runtimeEnv?: Record<string, string>
}) => resolveLocalExecutorRuntimeOverrides({
  ...params,
  // 模拟 gate：只把这个特定节点视为托管云（真实实现见 managed-cloud-gate）。
  isManagedExecutor: (executor) => executor?.managedBy === 'managed-gate',
})

test('workspace local executor upgrades Codex approval=never to on-request', () => {
  const result = resolveOverridesForExecutor({
    executor: { managedBy: 'self' },
    agentType: 'Codex',
    settings: { ...DEFAULT_AGENT_SETTINGS.Codex, approval: 'never' },
  })

  assert.equal(result.isLocalExecutor, true)
  assert.equal(result.settings && 'approval' in result.settings ? result.settings.approval : undefined, 'on-request')
})

test('workspace local executor switches Claude bypassPermissions to default outside plan mode', () => {
  const result = resolveOverridesForExecutor({
    executor: { managedBy: 'self' },
    agentType: 'ClaudeCode',
    settings: { ...DEFAULT_AGENT_SETTINGS.ClaudeCode, permissionMode: 'bypassPermissions', planMode: false },
  })

  assert.equal(result.isLocalExecutor, true)
  assert.equal(result.settings && 'permissionMode' in result.settings ? result.settings.permissionMode : undefined, 'default')
})

test('workspace local executor injects the Pi tool approval gate', () => {
  const result = resolveOverridesForExecutor({
    executor: { managedBy: 'self' },
    agentType: 'Pi',
    runtimeEnv: { KEEP_ME: '1' },
  })

  assert.equal(result.isLocalExecutor, true)
  assert.deepEqual(result.runtimeEnv, {
    KEEP_ME: '1',
    WEMUX_LOCAL_TOOL_APPROVAL: '1',
  })
})

test('workspace gate-managed executor keeps Codex/Claude/Pi settings untouched', () => {
  const codex = resolveOverridesForExecutor({
    executor: { managedBy: 'managed-gate' },
    agentType: 'Codex',
    settings: { ...DEFAULT_AGENT_SETTINGS.Codex, approval: 'never' },
  })
  const claude = resolveOverridesForExecutor({
    executor: { managedBy: 'managed-gate' },
    agentType: 'ClaudeCode',
    settings: { ...DEFAULT_AGENT_SETTINGS.ClaudeCode, permissionMode: 'bypassPermissions' },
  })
  const pi = resolveOverridesForExecutor({
    executor: { managedBy: 'managed-gate' },
    agentType: 'Pi',
    runtimeEnv: { KEEP_ME: '1' },
  })

  assert.equal(codex.isLocalExecutor, false)
  assert.equal(codex.settings && 'approval' in codex.settings ? codex.settings.approval : undefined, 'never')
  assert.equal(claude.isLocalExecutor, false)
  assert.equal(claude.settings && 'permissionMode' in claude.settings ? claude.settings.permissionMode : undefined, 'bypassPermissions')
  assert.deepEqual(pi.runtimeEnv, { KEEP_ME: '1' })
})

test('workspace executor with managed-cloud source is not treated as local even when the gate says no', () => {
  const result = resolveOverridesForExecutor({
    executor: { executorSource: 'managed-cloud', managedBy: null },
    agentType: 'Codex',
    settings: { ...DEFAULT_AGENT_SETTINGS.Codex, approval: 'never' },
  })

  assert.equal(result.isLocalExecutor, false)
  assert.equal(result.settings && 'approval' in result.settings ? result.settings.approval : undefined, 'never')
})
