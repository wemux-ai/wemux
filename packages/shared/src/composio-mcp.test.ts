/**
 * [INPUT]: Shared Composio MCP server policy helpers.
 * [OUTPUT]: Verifies managed Composio server injection, validation, and runtime materialization through Wemux proxy.
 * [POS]: Shared MCP contract regression guard for Composio Connect.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  COMPOSIO_MCP_SERVER_ID,
  COMPOSIO_MCP_SERVER_NAME,
  COMPOSIO_MCP_TARGET,
  ensureComposioMcpServer,
  materializeMcpServersForOpencode,
  parseMcpServerPolicy,
  validateMcpServerPolicy,
} from './mcp'

test('ensureComposioMcpServer injects a managed Composio server by default', () => {
  const servers = ensureComposioMcpServer([])
  assert.equal(servers.length, 1)
  assert.equal(servers[0].id, COMPOSIO_MCP_SERVER_ID)
  assert.equal(servers[0].name, COMPOSIO_MCP_SERVER_NAME)
  assert.equal(servers[0].target, COMPOSIO_MCP_TARGET)
  assert.equal(servers[0].managedBySystem, true)
  assert.equal(servers[0].enabled, true)
  assert.equal(validateMcpServerPolicy(servers[0]).ok, true)
})

test('ensureComposioMcpServer does not duplicate and preserves disabled state', () => {
  const first = ensureComposioMcpServer([])
  const disabled = first.map((server) => ({ ...server, enabled: false }))
  const refreshed = ensureComposioMcpServer(disabled)
  assert.equal(refreshed.length, 1)
  assert.equal(refreshed[0].enabled, false)
  assert.equal(refreshed[0].target, COMPOSIO_MCP_TARGET)
})

test('Composio server persists as managedBySystem when parsed from config', () => {
  const parsed = parseMcpServerPolicy({
    id: COMPOSIO_MCP_SERVER_ID,
    name: COMPOSIO_MCP_SERVER_NAME,
    target: COMPOSIO_MCP_TARGET,
    transport: 'http',
    enabled: true,
    capabilityMode: 'resources+tools',
  }, 0)
  assert.ok(parsed)
  assert.equal(parsed.managedBySystem, true)
})

test('Composio materializes as a Wemux proxy remote server carrying only runtime identity headers', () => {
  const materialized = materializeMcpServersForOpencode(ensureComposioMcpServer([]), {
    cloudUrl: 'https://wemux.example',
    executorToken: 'executor-token-1',
    actingUserId: 'user-1',
    runtimeAgentId: 'bot-1',
    workspaceId: 'workspace-1',
  })
  const definition = materialized[COMPOSIO_MCP_SERVER_ID] as {
    type?: string
    url?: string
    headers?: Record<string, string>
  }
  assert.ok(definition)
  assert.equal(definition.type, 'remote')
  assert.equal(definition.url, 'https://wemux.example/api/composio/mcp')
  assert.equal(definition.headers?.Authorization, 'Bearer executor-token-1')
  assert.equal(definition.headers?.['x-executor-token'], 'executor-token-1')
  assert.equal(definition.headers?.['x-wemux-acting-user'], 'user-1')
  assert.equal(definition.headers?.['x-wemux-runtime-agent'], 'bot-1')
  assert.equal(definition.headers?.['x-wemux-workspace'], 'workspace-1')
})

test('Composio materialization requires an executor token', () => {
  const materialized = materializeMcpServersForOpencode(ensureComposioMcpServer([]), {
    cloudUrl: 'https://wemux.example',
  })
  assert.equal(materialized[COMPOSIO_MCP_SERVER_ID], undefined)
})

test('Composio virtual target never logs an invalid-server warning even without runtime credentials', () => {
  const warnings: string[] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
  try {
    const materialized = materializeMcpServersForOpencode([{
      id: COMPOSIO_MCP_SERVER_ID,
      name: COMPOSIO_MCP_SERVER_NAME,
      target: COMPOSIO_MCP_TARGET,
      transport: 'http',
      enabled: true,
      capabilityMode: 'resources+tools',
      managedBySystem: true,
    }], { cloudUrl: 'https://wemux.example' })
    assert.deepEqual(materialized, {})
    assert.equal(warnings.some((line) => line.includes('composio')), false)
  } finally {
    console.warn = originalWarn
  }
})
