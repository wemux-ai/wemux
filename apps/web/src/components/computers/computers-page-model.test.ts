import assert from 'node:assert/strict'
import test from 'node:test'
import type { ComputerDto } from '@shared/types'
import {
  canSubmitApprovalCode,
  formatComputerPlatform,
  formatComputerPlatformDetail,
  getComputerApprovalLabelKey,
  getComputerApprovalTone,
  getComputerAvailabilitySummary,
  getComputerRowActions,
  hasPermissionWarning,
  normalizeApprovalCodeInput,
  partitionComputers,
} from './computers-page-model'

const createComputer = (overrides: Partial<ComputerDto> = {}): ComputerDto => ({
  id: 'computer-1',
  ownerUserId: 'owner-1',
  name: 'Mac Mini',
  platform: 'macos',
  os: 'macos',
  osVersion: '15.1',
  arch: 'arm64',
  approvalStatus: 'approved',
  accessPolicy: { allowRemoteDesktop: true, allowAgentControl: false },
  capabilities: {
    host: {
      protocolVersion: 'computer-desktop.v1',
      os: { family: 'macos', version: '15.1', arch: 'arm64' },
      screen: { available: true, permission: 'granted', displays: [], encoders: ['h264', 'jpeg'], maxFps: 30 },
      input: { available: true, permission: 'granted', methods: ['pointer', 'keyboard', 'text'] },
      hostVersion: '0.1.0',
    },
    task: [],
  },
  online: true,
  controllable: true,
  boundBots: [],
  createdAt: '2026-12-18T00:00:00.000Z',
  updatedAt: '2026-12-18T00:00:00.000Z',
  ...overrides,
})

test('approval code input normalizes case, punctuation, and length', () => {
  assert.equal(normalizeApprovalCodeInput(' abcd-2345 '), 'ABCD2345')
  assert.equal(normalizeApprovalCodeInput('wrong234'), 'WRONG234')
  assert.equal(normalizeApprovalCodeInput('a'.repeat(60)).length, 32)
  assert.equal(canSubmitApprovalCode('abcd2345'), true)
  assert.equal(canSubmitApprovalCode('  -  '), false)
  assert.equal(canSubmitApprovalCode('ABCD2345', true), false)
})

test('owner actions gate approve/reject/console/revoke by approval state and ownership', () => {
  const pending = createComputer({ approvalStatus: 'pending_approval', controllable: false, accessPolicy: { allowRemoteDesktop: false } })
  const pendingActions = getComputerRowActions(pending, 'owner-1')
  assert.equal(pendingActions.isOwner, true)
  assert.equal(pendingActions.canApprove, true)
  assert.equal(pendingActions.canReject, true)
  assert.equal(pendingActions.canOpenConsole, false)
  assert.equal(pendingActions.canToggleRemoteDesktop, false)

  const approved = createComputer()
  const approvedActions = getComputerRowActions(approved, 'owner-1')
  assert.equal(approvedActions.canApprove, false)
  assert.equal(approvedActions.canOpenConsole, true)
  assert.equal(approvedActions.canToggleRemoteDesktop, true)
  assert.equal(approvedActions.canRevoke, true)

  const otherOwner = getComputerRowActions(approved, 'user-2')
  assert.equal(otherOwner.isOwner, false)
  assert.equal(otherOwner.canOpenConsole, false)
  assert.equal(otherOwner.canToggleRemoteDesktop, false)
  assert.equal(otherOwner.canRevoke, false)
  assert.equal(getComputerRowActions(approved, null).isOwner, false)

  const revoked = createComputer({ approvalStatus: 'revoked', controllable: false })
  assert.equal(getComputerRowActions(revoked, 'owner-1').canRevoke, false)
  assert.equal(getComputerRowActions(revoked, 'owner-1').canOpenConsole, false)
})

test('partitions computers pending/active/inactive with online-first active ordering', () => {
  const offline = createComputer({ id: 'offline', online: false, updatedAt: '2026-12-18T03:00:00.000Z' })
  const online = createComputer({ id: 'online', online: true, updatedAt: '2026-12-18T02:00:00.000Z' })
  const pending = createComputer({ id: 'pending', approvalStatus: 'pending_approval', updatedAt: '2026-12-18T01:00:00.000Z' })
  const revoked = createComputer({ id: 'revoked', approvalStatus: 'revoked', updatedAt: '2026-12-18T04:00:00.000Z' })

  const partitioned = partitionComputers([offline, online, pending, revoked])
  assert.deepEqual(partitioned.pending.map((computer) => computer.id), ['pending'])
  assert.deepEqual(partitioned.active.map((computer) => computer.id), ['online', 'offline'])
  assert.deepEqual(partitioned.inactive.map((computer) => computer.id), ['revoked'])
})

test('platform labels, availability summaries, and status badges are stable', () => {
  assert.equal(formatComputerPlatform(createComputer({ platform: 'darwin' })), 'macOS')
  assert.equal(formatComputerPlatform(createComputer({ platform: 'windows' })), 'Windows')
  assert.equal(formatComputerPlatform(createComputer({ platform: 'freebsd' })), 'freebsd')
  assert.equal(formatComputerPlatformDetail(createComputer()), 'macOS · 15.1 · arm64')

  assert.equal(getComputerAvailabilitySummary(createComputer()), 'online')
  assert.equal(getComputerAvailabilitySummary(createComputer({ online: false })), 'offline')
  assert.equal(getComputerAvailabilitySummary(createComputer({ accessPolicy: { allowRemoteDesktop: false } })), 'remoteDesktopDisabled')
  assert.equal(getComputerAvailabilitySummary(createComputer({ approvalStatus: 'pending_approval' })), 'notApproved')

  assert.equal(getComputerApprovalLabelKey('pending_approval'), 'computers.status.pending')
  assert.equal(getComputerApprovalTone('approved'), 'success')
  assert.equal(getComputerApprovalTone('pending_approval'), 'warning')
  assert.equal(getComputerApprovalTone('revoked'), 'neutral')
})

test('permission warning appears only when host capabilities report missing permissions', () => {
  assert.equal(hasPermissionWarning(createComputer()), false)
  const denied = createComputer()
  denied.capabilities.host = {
    ...denied.capabilities.host!,
    screen: { ...denied.capabilities.host!.screen, available: false, permission: 'denied' },
  }
  assert.equal(hasPermissionWarning(denied), true)
})
