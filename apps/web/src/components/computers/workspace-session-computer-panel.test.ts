import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  BotComputerBindingSummary,
  ComputerApprovalRequestRecord,
  LeaseStateDto,
} from '@shared/types'
import { deriveWorkspaceSessionComputerPanelModel } from './workspace-session-computer-panel'

const summary = (overrides: Partial<NonNullable<BotComputerBindingSummary['computer']>> = {}): BotComputerBindingSummary => ({
  bound: true,
  binding: {
    id: 'binding-1',
    ownerUserId: 'user-a',
    botId: 'bot-a',
    computerId: 'computer-1',
    status: 'active',
    permissions: {
      enabled: true,
      screenshot: true,
      windowInfo: true,
      input: true,
      launchApps: 'ask',
      sensitiveActions: 'ask',
    },
    createdByUserId: 'user-a',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  },
  computer: {
    id: 'computer-1',
    name: 'Studio Mac',
    platform: 'macos',
    online: true,
    approvalStatus: 'approved',
    allowAgentControl: true,
    ...overrides,
  },
})

const approval = (overrides: Partial<ComputerApprovalRequestRecord> = {}): ComputerApprovalRequestRecord => ({
  approvalId: 'approval-1',
  interactionId: 'interaction-1',
  computerId: 'computer-1',
  ownerUserId: 'user-a',
  botId: 'bot-a',
  workspaceId: 'workspace-1',
  workspaceSessionId: 'session-1',
  tool: 'computer.click',
  title: 'BOT 请求执行电脑操作：click',
  reason: 'sensitive_app_requires_approval',
  argsSummary: {},
  createdAt: '2026-12-18T00:00:00.000Z',
  expiresAt: '2026-12-18T00:02:00.000Z',
  ...overrides,
})

const lease = (kind: 'agent' | 'human', name?: string): LeaseStateDto => ({
  status: 'controlled',
  surface: 'pointer',
  leaseId: 'lease-1',
  epoch: 1,
  holder: { kind, id: kind === 'agent' ? 'bot-a' : 'user-a', ...(name ? { name } : {}) },
})

test('workspace computer panel derives bound computer status and stays hidden without a bound computer', () => {
  assert.equal(deriveWorkspaceSessionComputerPanelModel({
    botId: 'bot-a',
    summary: null,
    lease: null,
  }), null)
  assert.equal(deriveWorkspaceSessionComputerPanelModel({
    botId: 'bot-a',
    summary: { bound: false },
    lease: null,
  }), null)

  const idle = deriveWorkspaceSessionComputerPanelModel({
    botId: 'bot-a',
    botName: '狸猫',
    workspaceSessionId: 'session-1',
    summary: summary(),
    lease: { status: 'free', surface: 'pointer' },
  })
  assert.ok(idle)
  assert.equal(idle.computerId, 'computer-1')
  assert.equal(idle.computerName, 'Studio Mac')
  assert.equal(idle.online, true)
  assert.equal(idle.approvalLabelKey, 'computers.status.approved')
  assert.equal(idle.boundBotLabel, '狸猫')
  assert.equal(idle.allowAgentControl, true)
  assert.equal(idle.agentStatus, 'idle')
  assert.equal(idle.canTakeover, false)

  const offline = deriveWorkspaceSessionComputerPanelModel({
    botId: 'bot-a',
    botName: '狸猫',
    sessionBusy: true,
    summary: summary({ online: false, approvalStatus: 'pending_approval', allowAgentControl: false }),
    lease: null,
  })
  assert.ok(offline)
  assert.equal(offline.approvalLabelKey, 'computers.status.approved')
  assert.equal(offline.allowAgentControl, false)
  assert.equal(offline.agentStatus, 'running')
  assert.equal(offline.canTakeover, false)
})

test('workspace computer panel derives bot lease/takeover, waiting approval scope, and human control', () => {
  const controlling = deriveWorkspaceSessionComputerPanelModel({
    botId: 'bot-a',
    botName: '狸猫',
    workspaceSessionId: 'session-1',
    summary: summary(),
    lease: lease('agent', '狸猫'),
    overlay: {
      cursor: null,
      ripples: [],
      typing: { actor: { actorType: 'bot', id: 'bot-a', name: '狸猫' }, chars: 4, updatedAt: 1 },
      state: 'acting',
      activeActor: { actorType: 'bot', id: 'bot-a', name: '狸猫' },
    },
    connected: true,
  })
  assert.ok(controlling)
  assert.equal(controlling.agentStatus, 'controlling')
  assert.equal(controlling.agentStatusHolder, '狸猫')
  assert.equal(controlling.leaseHolderKind, 'bot')
  assert.equal(controlling.canTakeover, true)
  assert.equal(controlling.overlayTyping, true)
  assert.equal(controlling.connected, true)

  const otherApproval = approval({ approvalId: 'approval-other', workspaceSessionId: 'session-other' })
  const scopedApproval = approval({ approvalId: 'approval-scoped' })
  const waiting = deriveWorkspaceSessionComputerPanelModel({
    botId: 'bot-a',
    botName: '狸猫',
    workspaceSessionId: 'session-1',
    summary: summary(),
    lease: lease('agent', '狸猫'),
    overlay: {
      cursor: null,
      ripples: [],
      typing: null,
      state: 'waiting_approval',
      activeActor: { actorType: 'bot', id: 'bot-a', name: '狸猫' },
    },
    pendingApprovals: [otherApproval, scopedApproval],
  })
  assert.ok(waiting)
  assert.equal(waiting.agentStatus, 'waiting_approval')
  assert.equal(waiting.agentStatusHolder, '狸猫')
  assert.equal(waiting.relevantApproval?.approvalId, 'approval-scoped')
  assert.equal(waiting.canTakeover, true)

  const human = deriveWorkspaceSessionComputerPanelModel({
    botId: 'bot-a',
    botName: '狸猫',
    workspaceSessionId: 'session-1',
    summary: summary(),
    lease: lease('human', 'Owner'),
    pendingApprovals: [otherApproval],
  })
  assert.ok(human)
  assert.equal(human.agentStatus, 'human_controlled')
  assert.equal(human.leaseHolderKind, 'human')
  assert.equal(human.leaseHolderName, 'Owner')
  assert.equal(human.canTakeover, false)
  assert.equal(human.relevantApproval, null)
})
