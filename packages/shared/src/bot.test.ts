import assert from 'node:assert/strict'
import test from 'node:test'

import { writeCustomAgentConfig } from './custom-agent'
import { projectBotDto, summarizeBotChannels } from './bot'
import { normalizeCustomAgentConfig } from './custom-agent'
import type { AgentRecord } from './types'

const createAgent = (): AgentRecord => ({
  id: 'bot-1',
  name: '狸猫',
  type: 'custom',
  status: 'online',
  endpoint: null,
  config: writeCustomAgentConfig({}, {
    role: 'Coordinator',
    summary: '协调项目',
    avatarUrl: '/agents/avatars/agent-01.png',
    preferredRuntime: 'Pi',
    preferredModel: 'gpt-test',
    isPrimary: true,
    channels: {
      telegram: { enabled: true },
      feishu: { enabled: false },
    },
  }),
  ownerUserId: 'user-a',
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
  lastHeartbeatAt: null,
  workDir: '',
  workDirStatus: 'missing',
})

test('BotDto projects botId=agentId, config summary, channels, and effective default target', () => {
  const agent = createAgent()
  const bot = projectBotDto({
    agent,
    effectiveDefault: {
      target: { kind: 'cloud-headless' },
      source: 'system-default',
      allowAgentChoice: false,
    },
    boundComputer: {
      computerId: 'computer-1',
      name: 'Studio Mac',
      online: true,
      approvalStatus: 'approved',
      allowAgentControl: true,
    },
  })

  assert.equal(bot.botId, agent.id)
  assert.equal(bot.name, '狸猫')
  assert.equal(bot.role, 'Coordinator')
  assert.equal(bot.summary, '协调项目')
  assert.equal(bot.enabled, true)
  assert.equal(bot.archived, false)
  assert.equal(bot.isPrimary, true)
  assert.equal(bot.preferredRuntime, 'Pi')
  assert.equal(bot.preferredModel, 'gpt-test')
  assert.deepEqual(bot.channelsSummary.enabled, ['telegram'])
  assert.equal(bot.channelsSummary.total, 8)
  assert.deepEqual(bot.defaultTargetSummary, {
    kind: 'cloud-headless',
    source: 'system-default',
    allowAgentChoice: false,
  })
  assert.equal(bot.boundComputer?.computerId, 'computer-1')
})

test('summarizeBotChannels reports all configured channels', () => {
  const channels = normalizeCustomAgentConfig({}).channels
  const summary = summarizeBotChannels(channels)
  assert.equal(summary.total, 8)
  assert.deepEqual(summary.enabled, [])
  assert.equal(summary.channels.every((item) => item.enabled === false), true)
})
