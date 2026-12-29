import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ComputerApprovalRequestRecord,
  ComputerPendingApprovalListResponse,
} from '@shared/types'
import { createInMemoryComputerApprovalStore } from '../storage/postgres/computer-approval-store-memory.test-helper'
import {
  createComputerApprovalService,
  type ComputerApprovalService,
  type ComputerApprovalServiceDependencies,
} from './computer-approval-service'
import { respondToMainChatInteraction } from './main-chat-interaction-service'

let harnessSequence = 0

const createHarness = (options: {
  store?: ReturnType<typeof createInMemoryComputerApprovalStore>['store']
  clock?: { value: string }
  deps?: Partial<ComputerApprovalServiceDependencies>
} = {}) => {
  const memory = createInMemoryComputerApprovalStore()
  const store = options.store ?? memory.store
  const clock = options.clock ?? { value: '2026-12-28T00:00:00.000Z' }
  const harnessId = ++harnessSequence
  let sequence = 0
  const notified: ComputerApprovalRequestRecord[] = []
  const published: Array<{ sessionId: string; status: string; interactionId: string }> = []
  const approvalService = createComputerApprovalService({
    store,
    now: () => clock.value,
    generateId: () => `approval-${harnessId}-${++sequence}`,
    approvalTimeoutMs: 120_000,
    pollIntervalMs: 15,
    notifier: ({ record }) => {
      notified.push(record)
    },
    publishInteractionEvent: (sessionId, interaction) => {
      published.push({ sessionId, status: interaction.status, interactionId: interaction.id })
    },
    ...options.deps,
  })
  return { memory, store, clock, approvalService, notified, published }
}

const baseInput = (overrides: Partial<Parameters<ComputerApprovalService['createApproval']>[0]> = {}) => ({
  computerId: 'computer-1',
  ownerUserId: 'user-a',
  botId: 'bot-a',
  tool: 'computer.launch_app' as const,
  title: 'BOT 请求启动应用：Safari',
  prompt: '动作：computer.launch_app',
  reason: 'launch_app_requires_approval',
  argsSummary: { app: 'Safari', args: { count: 1 } },
  ...overrides,
})

test('existing interaction respond fallback resolves pending computer-tool approvals with owner check', async () => {
  const harness = createHarness()
  const created = await harness.approvalService.createApproval(baseInput({
    sessionId: 'session-1',
  }))
  assert.equal(created.ok, true)
  if (!created.ok) return

  // Wrong user cannot resolve the computer approval through the chat interaction route.
  const forbidden = await respondToMainChatInteraction({
    sessionId: 'session-1',
    interactionId: created.record.interactionId,
    decision: 'approve',
    userId: 'user-b',
    approvalService: harness.approvalService,
  })
  assert.equal(forbidden.ok, false)
  if (!forbidden.ok) assert.equal(forbidden.status, 403)

  const wait = created.wait()
  const resolved = await respondToMainChatInteraction({
    sessionId: 'session-1',
    interactionId: created.record.interactionId,
    decision: 'approve',
    userId: 'user-a',
    approvalService: harness.approvalService,
  })
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.interaction?.status, 'answered')
    assert.match(resolved.interaction?.title ?? '', /Safari/)
  }
  const waited = await wait
  assert.equal(waited.decision, 'approve')
  await harness.approvalService.clearForTests()
})

test('persisted pending approval survives service restart and can be listed, waited on, and resolved by a new instance', async () => {
  const clock = { value: '2026-12-28T00:00:00.000Z' }
  const shared = createInMemoryComputerApprovalStore()
  const instanceA = createHarness({ store: shared.store, clock })
  const created = await instanceA.approvalService.createApproval(baseInput({
    sessionId: 'session-restart',
    workspaceId: 'ws-1',
    workspaceSessionId: 'workspace-session-1',
    promptRequestId: 'prompt-1',
  }))
  assert.equal(created.ok, true)
  if (!created.ok) return
  // Discard instance A's in-memory state: only the shared persistent store remains.
  const instanceB = createHarness({ store: shared.store, clock })
  const pending = await instanceB.approvalService.listPendingForBotOwner('user-a', 'bot-a')
  assert.equal(pending.approvals.length, 1)
  assert.equal(pending.approvals[0]?.approvalId, created.record.approvalId)
  assert.equal(pending.approvals[0]?.status, 'pending')
  const byComputer = await instanceB.approvalService.listPendingForComputer('computer-1')
  assert.equal(byComputer.approvals.length, 1)
  const fetched = await instanceB.approvalService.getApproval(created.record.approvalId)
  assert.equal(fetched?.status, 'pending')

  const waitB = instanceB.approvalService.waitForApproval(created.record.approvalId)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const resolved = await instanceB.approvalService.resolveApproval({
    approvalId: created.record.approvalId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.record.status, 'approved')
    assert.equal(resolved.record.resolvedBy, 'user-a')
  }
  const waited = await waitB
  assert.equal(waited?.decision, 'approve')
  assert.equal(waited?.record.status, 'approved')
  const after = await instanceB.approvalService.listPendingForBotOwner('user-a', 'bot-a')
  assert.equal(after.approvals.length, 0)
  const all = await instanceB.approvalService.listApprovalsForBotOwner('user-a', 'bot-a')
  assert.equal(all.length, 1)
  assert.equal(all[0]?.status, 'approved')
  assert.equal(all[0]?.resolvedBy, 'user-a')
  await instanceA.approvalService.clearForTests()
  await instanceB.approvalService.clearForTests()
})

test('waiter on the originating instance wakes from a decision resolved by another instance', async () => {
  const shared = createInMemoryComputerApprovalStore()
  const clock = { value: '2026-12-28T00:00:00.000Z' }
  const instanceA = createHarness({ store: shared.store, clock })
  const instanceB = createHarness({ store: shared.store, clock })
  const created = await instanceA.approvalService.createApproval(baseInput({ botId: 'bot-cross-wait' }))
  assert.equal(created.ok, true)
  if (!created.ok) return
  const waitA = created.wait()
  const resolvedByB = await instanceB.approvalService.resolveApproval({
    approvalId: created.record.approvalId,
    decision: 'reject',
    userId: 'user-a',
  })
  assert.equal(resolvedByB.ok, true)
  const waited = await waitA
  assert.equal(waited.decision, 'reject')
  assert.equal(waited.record.status, 'rejected')
  await instanceA.approvalService.clearForTests()
  await instanceB.approvalService.clearForTests()
})

test('two instances resolving the same approval concurrently have exactly one atomic winner and idempotent duplicates', async () => {
  const shared = createInMemoryComputerApprovalStore()
  const clock = { value: '2026-12-28T00:00:00.000Z' }
  const instanceA = createHarness({ store: shared.store, clock })
  const instanceB = createHarness({ store: shared.store, clock })
  const created = await instanceA.approvalService.createApproval(baseInput({ botId: 'bot-race-same' }))
  assert.equal(created.ok, true)
  if (!created.ok) return
  const approvalId = created.record.approvalId

  const results = await Promise.all([
    instanceA.approvalService.resolveApproval({ approvalId, decision: 'approve', userId: 'user-a' }),
    instanceB.approvalService.resolveApproval({ approvalId, decision: 'approve', userId: 'user-a' }),
  ])
  assert.equal(results.every((result) => result.ok), true)
  const nonIdempotent = results.filter((result) => result.ok && !result.idempotent)
  const idempotent = results.filter((result) => result.ok && result.idempotent)
  assert.equal(nonIdempotent.length, 1)
  assert.equal(idempotent.length, 1)
  assert.equal(shared.state.transitionCalls, 1)
  const stored = await instanceA.approvalService.getApproval(approvalId)
  assert.equal(stored?.status, 'approved')
  assert.equal(stored?.resolvedBy, 'user-a')

  const duplicate = await instanceA.approvalService.resolveApproval({ approvalId, decision: 'approve', userId: 'user-a' })
  assert.equal(duplicate.ok, true)
  if (duplicate.ok) assert.equal(duplicate.idempotent, true)
  const conflictingDuplicate = await instanceB.approvalService.resolveApproval({ approvalId, decision: 'reject', userId: 'user-a' })
  assert.equal(conflictingDuplicate.ok, false)
  if (!conflictingDuplicate.ok) {
    assert.equal(conflictingDuplicate.reason, 'already_resolved')
    assert.equal(conflictingDuplicate.existingDecision, 'approve')
  }
  assert.equal(shared.state.transitionCalls, 1)

  const second = await instanceA.approvalService.createApproval(baseInput({ botId: 'bot-race-conflict' }))
  assert.equal(second.ok, true)
  if (!second.ok) return
  const conflicting = await Promise.all([
    instanceA.approvalService.resolveApproval({ approvalId: second.record.approvalId, decision: 'approve', userId: 'user-a' }),
    instanceB.approvalService.resolveApproval({ approvalId: second.record.approvalId, decision: 'reject', userId: 'user-a' }),
  ])
  assert.equal(conflicting.filter((result) => result.ok).length, 1)
  assert.equal(conflicting.filter((result) => !result.ok && result.reason === 'already_resolved').length, 1)
  const winner = conflicting.find((result) => result.ok)
  assert.ok(winner && winner.ok)
  const persisted = await instanceA.approvalService.getApproval(second.record.approvalId)
  assert.equal(persisted?.status, winner.ok ? (winner.decision === 'approve' ? 'approved' : 'rejected') : '')
  await instanceA.approvalService.clearForTests()
  await instanceB.approvalService.clearForTests()
})

test('max one pending approval per BOT is enforced across concurrent instances; other BOTs remain free', async () => {
  const shared = createInMemoryComputerApprovalStore()
  const clock = { value: '2026-12-28T00:00:00.000Z' }
  const instanceA = createHarness({ store: shared.store, clock })
  const instanceB = createHarness({ store: shared.store, clock })
  const [first, second] = await Promise.all([
    instanceA.approvalService.createApproval(baseInput({ botId: 'bot-concurrent-limit' })),
    instanceB.approvalService.createApproval(baseInput({ botId: 'bot-concurrent-limit' })),
  ])
  assert.equal([first, second].filter((result) => result.ok).length, 1)
  const rejected = [first, second].find((result) => !result.ok)
  assert.ok(rejected && !rejected.ok)
  if (rejected && !rejected.ok) {
    assert.equal(rejected.code, 'rate_limited')
    assert.ok(rejected.retryAfterMs > 0)
  }
  assert.equal(await instanceB.approvalService.hasPendingApprovalForBot('bot-concurrent-limit'), true)

  const otherBot = await instanceB.approvalService.createApproval(baseInput({
    botId: 'bot-other-allowed',
    computerId: 'computer-2',
  }))
  assert.equal(otherBot.ok, true)

  const pending = await instanceA.approvalService.listPendingForBotOwner('user-a', 'bot-concurrent-limit')
  assert.equal(pending.approvals.length, 1)
  if (pending.approvals[0]) {
    const resolved = await instanceA.approvalService.resolveApproval({
      approvalId: pending.approvals[0].approvalId,
      decision: 'approve',
      userId: 'user-a',
    })
    assert.equal(resolved.ok, true, JSON.stringify(resolved))
  }
  const retry = await instanceA.approvalService.createApproval(baseInput({ botId: 'bot-concurrent-limit' }))
  assert.equal(retry.ok, true, JSON.stringify(retry))
  await instanceA.approvalService.clearForTests()
  await instanceB.approvalService.clearForTests()
})

test('approval expires via timeout timer or clock-driven cleanup and frees the BOT', async () => {
  const clock = { value: '2026-12-28T00:00:00.000Z' }
  const harness = createHarness({ clock })
  const created = await harness.approvalService.createApproval(baseInput({
    botId: 'bot-expire-clock',
    timeoutMs: 1_000,
  }))
  assert.equal(created.ok, true)
  if (!created.ok) return
  const wait = created.wait()
  await new Promise((resolve) => setTimeout(resolve, 0))
  clock.value = '2026-12-28T00:00:01.001Z'
  const pending = await harness.approvalService.listPendingForBotOwner('user-a', 'bot-expire-clock')
  assert.equal(pending.approvals.length, 0)
  const result = await wait
  assert.equal(result.decision, 'timeout')
  assert.equal(result.record.status, 'expired')
  assert.equal((await harness.approvalService.getApproval(created.record.approvalId))?.status, 'expired')
  const lateResolve = await harness.approvalService.resolveApproval({
    approvalId: created.record.approvalId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(lateResolve.ok, false)
  if (!lateResolve.ok) assert.equal(lateResolve.reason, 'expired')
  const next = await harness.approvalService.createApproval(baseInput({ botId: 'bot-expire-clock' }))
  assert.equal(next.ok, true)

  const realTimerHarness = createHarness({
    deps: { approvalTimeoutMs: 100 },
  })
  const timed = await realTimerHarness.approvalService.createApproval(baseInput({ botId: 'bot-expire-timer' }))
  assert.equal(timed.ok, true)
  if (!timed.ok) return
  const timedResult = await timed.wait()
  assert.equal(timedResult.decision, 'timeout')
  assert.equal(timedResult.record.status, 'expired')
  assert.equal(await realTimerHarness.approvalService.hasPendingApprovalForBot('bot-expire-timer'), false)
  await harness.approvalService.clearForTests()
  await realTimerHarness.approvalService.clearForTests()
})

test('owner isolation rejects cross-owner decisions and listing without mutating the pending record', async () => {
  const harness = createHarness()
  const created = await harness.approvalService.createApproval(baseInput({
    ownerUserId: 'user-a',
    botId: 'bot-owner-isolation',
  }))
  assert.equal(created.ok, true)
  if (!created.ok) return
  const forbidden = await harness.approvalService.resolveApproval({
    approvalId: created.record.approvalId,
    decision: 'approve',
    userId: 'user-b',
  })
  assert.equal(forbidden.ok, false)
  if (!forbidden.ok) assert.equal(forbidden.reason, 'forbidden')
  const wrongBot = await harness.approvalService.resolveApproval({
    approvalId: created.record.approvalId,
    decision: 'approve',
    userId: 'user-a',
    botId: 'bot-other',
  })
  assert.equal(wrongBot.ok, false)
  if (!wrongBot.ok) assert.equal(wrongBot.reason, 'forbidden')
  const crossList: ComputerPendingApprovalListResponse = await harness.approvalService.listPendingForBotOwner('user-b', 'bot-owner-isolation')
  assert.equal(crossList.approvals.length, 0)
  assert.equal((await harness.approvalService.getApproval(created.record.approvalId))?.status, 'pending')
  const ownerResolved = await harness.approvalService.resolveApproval({
    approvalId: created.record.approvalId,
    decision: 'reject',
    userId: 'user-a',
    botId: 'bot-owner-isolation',
  })
  assert.equal(ownerResolved.ok, true)
  await harness.approvalService.clearForTests()
})

test('approved, rejected, canceled, expired transitions and duplicate decisions are consistent', async () => {
  const clock = { value: '2026-12-28T00:00:00.000Z' }
  const harness = createHarness({ clock })
  const create = async (botId: string, timeoutMs?: number) => {
    const created = await harness.approvalService.createApproval(baseInput({ botId, timeoutMs }))
    assert.equal(created.ok, true)
    if (!created.ok) throw new Error('create failed')
    return created.record
  }

  const approved = await create('bot-transition-approved')
  const approveResult = await harness.approvalService.resolveApproval({
    approvalId: approved.approvalId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(approveResult.ok, true)
  const approveAgain = await harness.approvalService.resolveApproval({
    approvalId: approved.approvalId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(approveAgain.ok, true)
  if (approveAgain.ok) assert.equal(approveAgain.idempotent, true)
  const rejectAfterApprove = await harness.approvalService.resolveApproval({
    approvalId: approved.approvalId,
    decision: 'reject',
    userId: 'user-a',
  })
  assert.equal(rejectAfterApprove.ok, false)
  if (!rejectAfterApprove.ok) assert.equal(rejectAfterApprove.reason, 'already_resolved')

  const rejected = await create('bot-transition-rejected')
  const rejectResult = await harness.approvalService.resolveApproval({
    approvalId: rejected.approvalId,
    decision: 'reject',
    userId: 'user-a',
  })
  assert.equal(rejectResult.ok, true)
  if (rejectResult.ok) assert.equal(rejectResult.record.status, 'rejected')

  const canceled = await create('bot-transition-canceled')
  const cancelWait = (await harness.approvalService.createApproval(baseInput({ botId: 'bot-transition-canceled-wait' })))
  assert.equal(cancelWait.ok, true)
  const cancelWaitResult = cancelWait.ok ? cancelWait.wait() : null
  const cancelResult = await harness.approvalService.cancelApproval(canceled.approvalId)
  assert.equal(cancelResult?.decision, 'cancelled')
  assert.equal(cancelResult?.record.status, 'canceled')
  assert.equal((await harness.approvalService.cancelApproval(canceled.approvalId)), null)
  const resolveCanceled = await harness.approvalService.resolveApproval({
    approvalId: canceled.approvalId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(resolveCanceled.ok, false)
  if (!resolveCanceled.ok) assert.equal(resolveCanceled.reason, 'already_resolved')

  const expiring = await create('bot-transition-expired', 500)
  clock.value = '2026-12-28T00:00:00.600Z'
  const expired = await harness.approvalService.getApproval(expiring.approvalId)
  assert.equal(expired?.status, 'expired')
  const resolveExpired = await harness.approvalService.resolveApproval({
    approvalId: expiring.approvalId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(resolveExpired.ok, false)
  if (!resolveExpired.ok) assert.equal(resolveExpired.reason, 'expired')

  const cancelBatch = await harness.approvalService.createApproval(baseInput({ botId: 'bot-transition-cancel-batch' }))
  assert.equal(cancelBatch.ok, true)
  if (cancelBatch.ok) {
    const batchWait = cancelBatch.wait()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const canceledRecords = await harness.approvalService.cancelPendingForBot('bot-transition-cancel-batch')
    assert.equal(canceledRecords.length, 1)
    assert.equal(canceledRecords[0]?.status, 'canceled')
    assert.equal((await batchWait).decision, 'cancelled')
  }
  if (cancelWaitResult) {
    const canceledWait = await harness.approvalService.cancelApproval(cancelWait.ok ? cancelWait.record.approvalId : '')
    assert.equal(canceledWait?.decision, 'cancelled')
    assert.equal((await cancelWaitResult).decision, 'cancelled')
  }
  await harness.approvalService.clearForTests()
})

test('sensitive typed text and token-like summary fields are redacted before persistence', async () => {
  const harness = createHarness()
  const secretText = 'hunter2-approval-secret-密码'
  const created = await harness.approvalService.createApproval(baseInput({
    botId: 'bot-redaction',
    tool: 'computer.type',
    title: 'BOT 请求输入敏感内容（内容已隐藏）',
    prompt: '动作：computer.type\n原因：secret_text_requires_approval',
    reason: 'secret_text_requires_approval',
    argsSummary: { text: secretText, secret: true, submit: true },
  }))
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.deepEqual(created.record.argsSummary, { length: secretText.length, secret: true, submit: true })
  assert.equal(JSON.stringify(created.record).includes(secretText), false)
  const refreshed = await harness.approvalService.getApproval(created.record.approvalId)
  assert.deepEqual(refreshed?.argsSummary, { length: secretText.length, secret: true, submit: true })

  const launched = await harness.approvalService.createApproval(baseInput({
    botId: 'bot-redaction-keys',
    argsSummary: {
      app: 'Safari',
      password: 'p@ssw0rd',
      nested: { token: 'tok_123', text: 'raw-secret', ok: true },
      list: [{ credential: 'cred-1', count: 2 }],
    },
  }))
  assert.equal(launched.ok, true)
  if (!launched.ok) return
  const serialized = JSON.stringify(harness.memory.state.approvals)
  for (const secret of [secretText, 'p@ssw0rd', 'tok_123', 'raw-secret', 'cred-1']) {
    assert.equal(serialized.includes(secret), false, `${secret} must not be persisted`)
  }
  assert.equal(launched.record.argsSummary.app, 'Safari')
  assert.equal((launched.record.argsSummary.password as string), '[redacted]')
  await harness.approvalService.clearForTests()
})
