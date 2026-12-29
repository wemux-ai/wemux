import assert from 'node:assert/strict'
import test from 'node:test'
import { writeCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord, ExecutorRecord } from '@shared/types'
import {
  buildPrimaryBotDefaultExecutorPayload,
  ensureDesktopLocalNodeOnline,
  resolveDesktopLocalNodePairingDecision,
  shouldBindPrimaryBotDefaultExecutor,
} from './desktop-local-node'

const executor = (overrides: Partial<ExecutorRecord> = {}): ExecutorRecord => ({
  executorId: 'exec-local',
  machineId: 'machine-1',
  machineName: 'test-mac',
  name: 'test-mac',
  ownerUserId: 'user-1',
  visibility: 'private',
  status: 'online',
  workspaceRoot: '/tmp/wemux',
  maxConcurrency: 5,
  capabilities: ['code-execution'],
  labels: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
})

const agent = (defaultExecutorId = ''): AgentRecord => ({
  id: 'bot-ceo',
  name: 'CEO Bot',
  type: 'custom',
  status: 'offline',
  endpoint: null,
  ownerUserId: 'user-1',
  config: writeCustomAgentConfig({}, { role: 'CEO Bot', defaultExecutorId }),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  lastHeartbeatAt: null,
  workDir: '/tmp/wemux/bots/bot-ceo/workdir',
  workDirStatus: 'ready',
})

test('resolveDesktopLocalNodePairingDecision reports unavailable when the local worker is offline', () => {
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({ status: { running: false, reason: 'not_installed' } }),
    { action: 'unavailable', reason: 'not_installed' },
  )
})

test('resolveDesktopLocalNodePairingDecision keeps a paired visible executor online', () => {
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({
      status: { running: true, paired: true, executorId: 'exec-local' },
      visibleExecutors: [executor()],
    }),
    { action: 'online', executorId: 'exec-local' },
  )
})

test('resolveDesktopLocalNodePairingDecision pairs unpaired or other-account local workers', () => {
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({
      status: { running: true, paired: false },
      visibleExecutors: [],
    }),
    { action: 'pair' },
  )
  assert.deepEqual(
    resolveDesktopLocalNodePairingDecision({
      status: { running: true, paired: true, executorId: 'exec-other-user' },
      visibleExecutors: [executor()],
    }),
    { action: 'pair' },
  )
})

test('primary Bot default executor binding only fills empty bindings', () => {
  assert.equal(shouldBindPrimaryBotDefaultExecutor(agent('')), true)
  assert.equal(shouldBindPrimaryBotDefaultExecutor(agent('exec-existing')), false)
  assert.equal(shouldBindPrimaryBotDefaultExecutor(null), false)

  const payload = buildPrimaryBotDefaultExecutorPayload(agent(''), 'exec-local')
  assert.equal(payload.name, 'CEO Bot')
  assert.equal(payload.type, 'custom')
  const config = payload.config?.customAgent as { defaultExecutorId?: string; role?: string }
  assert.equal(config.defaultExecutorId, 'exec-local')
  assert.equal(config.role, 'CEO Bot')
})

test('mobile WebView shells never run ensure_local_worker during desktop auto-enroll', async () => {
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  let invoked = 0
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __WEMUX_MOBILE__: {
        platform: 'android',
        invoke: async () => {
          invoked += 1
          return { executorId: 'must-not-be-used' }
        },
      },
    },
  })
  try {
    assert.deepEqual(await ensureDesktopLocalNodeOnline(), { ok: false, skipped: true })
    assert.equal(invoked, 0)
  } finally {
    if (windowDescriptor) {
      Object.defineProperty(globalThis, 'window', windowDescriptor)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
  }
})
