/**
 * [INPUT]: Prepared Codex runtime for a managed Composio MCP server policy.
 * [OUTPUT]: Verifies Codex uses the generic mcp-stdio bridge pointed at /api/composio/mcp with runtime identity only.
 * [POS]: Worker runtime-context regression guard for Composio Connect proxy bridging.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { normalizeAgentSettings } from '@shared/agent-config'
import {
  COMPOSIO_MCP_SERVER_ID,
  COMPOSIO_MCP_SERVER_NAME,
  COMPOSIO_MCP_TARGET,
} from '@shared/mcp'
import type { WorkerConfig } from '@shared/types'
import { prepareWorkerAgentRuntime } from './runtime-context'

const createWorkerConfig = (workspaceRoot: string): WorkerConfig => ({
  cloudUrl: 'http://127.0.0.1:8989',
  machineId: 'test-machine',
  machineName: 'Test Machine',
  agentSettings: normalizeAgentSettings(),
  workspaceRoot,
  maxConcurrency: 1,
  labels: [],
  capabilities: ['code-execution'],
  localServerPort: 48100,
  mcpServers: [],
  opencodeConfigContent: '',
  codexConfigContent: '',
  codexAuthContent: '',
  claudeCodeConfigContent: '',
  piAgentDir: path.join(workspaceRoot, '.pi-agent'),
  defaultModel: '',
  projectBindings: [],
})

test('Codex uses the mcp-stdio bridge for Composio with /api/composio/mcp endpoint path', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'wemux-runtime-codex-composio-'))
  const previousWorkerHome = process.env.VIBEMUX_WORKER_HOME
  try {
    const cwd = path.join(tempRoot, 'cwd')
    await mkdir(cwd, { recursive: true })
    process.env.VIBEMUX_WORKER_HOME = path.join(tempRoot, 'worker-home')

    const runtime = prepareWorkerAgentRuntime({
      agentType: 'Codex',
      cwd,
      actingUserId: 'user-a',
      runtimeAgentId: 'bot-a',
      workspaceId: 'exec-ws-1',
      workerConfig: {
        ...createWorkerConfig(path.join(tempRoot, 'workspace')),
        executorToken: 'executor-token-1',
        codexConfigContent: [
          '[mcp_servers."mcp_composio"]',
          'url = "http://127.0.0.1:8989/api/composio/mcp"',
          '',
        ].join('\n'),
        mcpServers: [{
          id: COMPOSIO_MCP_SERVER_ID,
          name: COMPOSIO_MCP_SERVER_NAME,
          target: COMPOSIO_MCP_TARGET,
          transport: 'http',
          enabled: true,
          capabilityMode: 'resources+tools',
          managedBySystem: true,
        }],
      },
    })

    try {
      const codexHome = runtime.runtimeEnv.CODEX_HOME
      assert.ok(codexHome)
      const configContent = await readFile(path.join(codexHome, 'config.toml'), 'utf8')
      assert.match(configContent, /\[mcp_servers\."mcp_composio"\]/)
      assert.doesNotMatch(configContent, /url = "http:\/\/127\.0\.0\.1:8989\/api\/composio\/mcp"/)
      assert.match(configContent, /args = \[.*"mcp-stdio".*\]/)
      assert.match(configContent, /VIBEMUX_MCP_ENDPOINT_PATH = "\/api\/composio\/mcp"/)
      assert.match(configContent, /VIBEMUX_MCP_EXECUTOR_TOKEN = "executor-token-1"/)
      assert.match(configContent, /VIBEMUX_MCP_ACTING_USER = "user-a"/)
      assert.match(configContent, /VIBEMUX_MCP_RUNTIME_AGENT = "bot-a"/)
      assert.equal(runtime.runtimeEnv.VIBEMUX_MCP_ENDPOINT_PATH, '/api/composio/mcp')
    } finally {
      runtime.cleanup()
    }
  } finally {
    if (previousWorkerHome === undefined) {
      delete process.env.VIBEMUX_WORKER_HOME
    } else {
      process.env.VIBEMUX_WORKER_HOME = previousWorkerHome
    }
    await rm(tempRoot, { recursive: true, force: true })
  }
})
