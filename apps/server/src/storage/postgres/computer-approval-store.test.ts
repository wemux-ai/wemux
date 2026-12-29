// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: A Postgres connection string with core migrations available plus isolated temp records.
// [OUTPUT]: Verifies A4 approval persistence, unique-pending guard, atomic resolution, restart recovery, and redaction against Postgres.
// [POS]: Postgres integration regression guard for A4; skips cleanly when Postgres is unavailable.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after } from 'node:test'

import { Pool } from 'pg'

import {
  createPostgresComputerApprovalStore,
  postgresComputerApprovalStore,
} from './computer-approval-store'
import {
  closePostgres,
  ensurePostgresReady,
  getActiveConnectionString,
  getPool,
  switchDatabaseConnection,
} from './db'
import { createComputerApprovalService } from '../../services/computer-approval-service'

const resolveDbUrl = () => (
  process.env.DATABASE_URL?.trim()
  || process.env.POSTGRES_URL?.trim()
  || 'postgres://vibemux:vibemux@127.0.0.1:5434/vibemux'
)

const isDbAvailable = async (connectionString: string) => {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 2500 })
  try {
    await pool.query('SELECT 1')
    return true
  } catch {
    return false
  } finally {
    await pool.end().catch(() => undefined)
  }
}

const testBotId = (suffix: string) => `a4-test-${suffix}-${randomUUID()}`

const cleanupTestRows = async () => {
  try {
    await getPool().query(`DELETE FROM computer_approval_requests WHERE bot_id LIKE 'a4-test-%'`)
  } catch {
    // Postgres may be unavailable; tests skip in that case.
  }
}

after(async () => {
  await cleanupTestRows()
  await closePostgres().catch(() => undefined)
})

const setupDatabase = async (t: { skip: (message?: string) => void }) => {
  const connectionString = resolveDbUrl()
  if (!(await isDbAvailable(connectionString))) {
    t.skip('Postgres unavailable')
    return null
  }
  if (getActiveConnectionString() !== connectionString) {
    const switched = await switchDatabaseConnection(connectionString)
    if (!switched.ok) {
      t.skip(`Postgres unavailable: ${switched.message}`)
      return null
    }
  }
  await ensurePostgresReady()
  await cleanupTestRows()
  return connectionString
}

test('Postgres approval store persists pending/resolved records and enforces cross-instance unique pending per BOT', async (t) => {
  if (!(await setupDatabase(t))) return
  const storeA = createPostgresComputerApprovalStore()
  const storeB = createPostgresComputerApprovalStore()
  const botId = testBotId('store')
  const createdAt = '2026-12-28T00:00:00.000Z'
  const expiresAt = '2026-12-28T00:02:00.000Z'
  const base = {
    ownerUserId: 'user-a',
    botId,
    computerId: 'computer-store-1',
    tool: 'computer.launch_app' as const,
    title: 'BOT 请求启动应用：Safari',
    prompt: '动作：computer.launch_app',
    reason: 'launch_app_requires_approval',
    argsSummary: { app: 'Safari' },
    expiresAt,
    createdAt,
    updatedAt: createdAt,
  }

  const created = await storeA.createPendingApproval({
    ...base,
    approvalId: `a4-approval-${randomUUID()}`,
    interactionId: `computer-approval:${randomUUID()}`,
    sessionId: 'session-1',
    workspaceId: 'ws-1',
    promptRequestId: 'prompt-1',
  })
  assert.equal(created.ok, true)
  if (!created.ok) return
  assert.equal(created.record.status, 'pending')
  assert.equal(created.record.version, 1)
  assert.equal(created.record.sessionId, 'session-1')
  assert.equal(created.record.promptRequestId, 'prompt-1')

  const duplicate = await storeB.createPendingApproval({
    ...base,
    approvalId: `a4-approval-${randomUUID()}`,
    interactionId: `computer-approval:${randomUUID()}`,
  })
  assert.equal(duplicate.ok, false)
  if (!duplicate.ok) assert.equal(duplicate.reason, 'duplicate_pending')

  assert.equal(await storeA.hasPendingApprovalForBot(botId), true)
  const listed = await storeB.listPendingApprovals({ ownerUserId: 'user-a', botId })
  assert.equal(listed.length, 1)
  assert.equal(listed[0]?.approvalId, created.record.approvalId)
  const byInteraction = await storeA.getApprovalByInteractionId(created.record.interactionId)
  assert.equal(byInteraction?.approvalId, created.record.approvalId)

  const forbiddenOwner = await storeA.transitionPendingApproval({
    approvalId: created.record.approvalId,
    to: 'approved',
    resolvedAt: '2026-12-28T00:00:10.000Z',
    resolvedBy: 'user-b',
    expectedOwnerUserId: 'user-b',
  })
  assert.equal(forbiddenOwner, null)
  const forbiddenBot = await storeA.transitionPendingApproval({
    approvalId: created.record.approvalId,
    to: 'approved',
    resolvedAt: '2026-12-28T00:00:10.000Z',
    resolvedBy: 'user-a',
    expectedBotId: 'bot-other',
  })
  assert.equal(forbiddenBot, null)

  const resolved = await storeA.transitionPendingApproval({
    approvalId: created.record.approvalId,
    to: 'approved',
    resolvedAt: '2026-12-28T00:00:10.000Z',
    resolvedBy: 'user-a',
    expectedOwnerUserId: 'user-a',
    expectedBotId: botId,
    result: { decision: 'approve' },
  })
  assert.ok(resolved)
  assert.equal(resolved?.status, 'approved')
  assert.equal(resolved?.version, 2)
  assert.equal(resolved?.resolvedBy, 'user-a')
  assert.deepEqual(resolved?.result, { decision: 'approve' })

  const secondTransition = await storeB.transitionPendingApproval({
    approvalId: created.record.approvalId,
    to: 'rejected',
    resolvedAt: '2026-12-28T00:00:11.000Z',
    resolvedBy: 'user-a',
  })
  assert.equal(secondTransition, null)
  const stored = await storeB.getApproval(created.record.approvalId)
  assert.equal(stored?.status, 'approved')
  assert.equal(stored?.version, 2)
  assert.equal(await storeB.hasPendingApprovalForBot(botId), false)

  // A resolved approval frees the BOT for a new pending request, and overdue cleanup transitions pending rows.
  const nextBot = testBotId('expire')
  const expiring = await postgresComputerApprovalStore.createPendingApproval({
    ...base,
    botId: nextBot,
    approvalId: `a4-approval-${randomUUID()}`,
    interactionId: `computer-approval:${randomUUID()}`,
  })
  assert.equal(expiring.ok, true)
  const expired = await postgresComputerApprovalStore.expireOverduePending('2026-12-28T00:02:01.000Z')
  assert.ok(expired.some((record) => record.botId === nextBot && record.status === 'expired'))
  if (expiring.ok) {
    const afterExpiry = await postgresComputerApprovalStore.getApproval(expiring.record.approvalId)
    assert.equal(afterExpiry?.status, 'expired')
    assert.equal(afterExpiry?.resolvedBy, 'system')
  }
  assert.equal(await postgresComputerApprovalStore.hasPendingApprovalForBot(nextBot), false)
})

test('Postgres service restart recovery and concurrent multi-instance resolve/create races are DB-atomic', async (t) => {
  if (!(await setupDatabase(t))) return
  const clock = { value: '2026-12-28T00:00:00.000Z' }
  const makeService = () => createComputerApprovalService({
    store: createPostgresComputerApprovalStore(),
    now: () => clock.value,
    approvalTimeoutMs: 120_000,
    pollIntervalMs: 20,
    notifier: () => undefined,
    publishInteractionEvent: () => undefined,
  })
  const serviceA = makeService()
  const serviceB = makeService()
  const botRestart = testBotId('restart')
  const created = await serviceA.createApproval({
    computerId: 'computer-pg-1',
    ownerUserId: 'user-a',
    botId: botRestart,
    sessionId: 'session-pg',
    tool: 'computer.launch_app',
    title: 'BOT 请求启动应用：Safari',
    prompt: '动作：computer.launch_app',
    reason: 'launch_app_requires_approval',
    argsSummary: { app: 'Safari' },
  })
  assert.equal(created.ok, true)
  if (!created.ok) return

  // Simulate a fresh instance/process B reading the pending row written by A.
  const pendingForB = await serviceB.listPendingForBotOwner('user-a', botRestart)
  assert.equal(pendingForB.approvals.length, 1)
  assert.equal(pendingForB.approvals[0]?.approvalId, created.record.approvalId)
  const waitOnA = created.wait()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const resolvedByB = await serviceB.resolveApproval({
    approvalId: created.record.approvalId,
    decision: 'approve',
    userId: 'user-a',
  })
  assert.equal(resolvedByB.ok, true)
  const waited = await waitOnA
  assert.equal(waited.decision, 'approve')
  assert.equal(waited.record.status, 'approved')
  const resolvedList = await serviceA.listApprovalsForBotOwner('user-a', botRestart)
  assert.equal(resolvedList.length, 1)
  assert.equal(resolvedList[0]?.status, 'approved')

  const botRace = testBotId('race')
  const raceCreated = await serviceA.createApproval({
    computerId: 'computer-pg-1',
    ownerUserId: 'user-a',
    botId: botRace,
    tool: 'computer.launch_app',
    title: 'BOT 请求启动应用：Safari',
    prompt: '动作：computer.launch_app',
    reason: 'launch_app_requires_approval',
    argsSummary: { app: 'Safari' },
  })
  assert.equal(raceCreated.ok, true)
  if (!raceCreated.ok) return
  const decisions = await Promise.all([
    serviceA.resolveApproval({ approvalId: raceCreated.record.approvalId, decision: 'approve', userId: 'user-a' }),
    serviceB.resolveApproval({ approvalId: raceCreated.record.approvalId, decision: 'approve', userId: 'user-a' }),
  ])
  assert.equal(decisions.every((decision) => decision.ok), true)
  assert.equal(decisions.filter((decision) => decision.ok && !decision.idempotent).length, 1)
  assert.equal(decisions.filter((decision) => decision.ok && decision.idempotent).length, 1)
  const rawRow = await getPool().query<{ status: string; version: number }>(
    'SELECT status, version FROM computer_approval_requests WHERE approval_id = $1',
    [raceCreated.record.approvalId],
  )
  assert.equal(rawRow.rows[0]?.status, 'approved')
  assert.equal(rawRow.rows[0]?.version, 2)

  const botLimit = testBotId('limit')
  const [createA, createB] = await Promise.all([
    serviceA.createApproval({
      computerId: 'computer-pg-1',
      ownerUserId: 'user-a',
      botId: botLimit,
      tool: 'computer.launch_app',
      title: 'BOT 请求启动应用：Safari',
      prompt: '动作：computer.launch_app',
      reason: 'launch_app_requires_approval',
      argsSummary: { app: 'Safari' },
    }),
    serviceB.createApproval({
      computerId: 'computer-pg-1',
      ownerUserId: 'user-a',
      botId: botLimit,
      tool: 'computer.launch_app',
      title: 'BOT 请求启动应用：Safari',
      prompt: '动作：computer.launch_app',
      reason: 'launch_app_requires_approval',
      argsSummary: { app: 'Safari' },
    }),
  ])
  assert.equal([createA, createB].filter((result) => result.ok).length, 1)
  const loser = [createA, createB].find((result) => !result.ok)
  assert.ok(loser && !loser.ok)
  if (loser && !loser.ok) assert.equal(loser.code, 'rate_limited')
  const pendingLimit = await getPool().query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM computer_approval_requests WHERE bot_id = $1 AND status = 'pending'`,
    [botLimit],
  )
  assert.equal(pendingLimit.rows[0]?.count, '1')
  await serviceA.clearForTests()
  await serviceB.clearForTests()
})

test('Postgres timeout persistence expires the row and redacts sensitive payloads before storage', async (t) => {
  if (!(await setupDatabase(t))) return
  const service = createComputerApprovalService({
    store: postgresComputerApprovalStore,
    approvalTimeoutMs: 100,
    pollIntervalMs: 20,
    notifier: () => undefined,
    publishInteractionEvent: () => undefined,
  })
  const botTimeout = testBotId('timeout')
  const timed = await service.createApproval({
    computerId: 'computer-pg-2',
    ownerUserId: 'user-a',
    botId: botTimeout,
    tool: 'computer.launch_app',
    title: 'BOT 请求启动应用：Safari',
    prompt: '动作：computer.launch_app',
    reason: 'launch_app_requires_approval',
    argsSummary: { app: 'Safari' },
  })
  assert.equal(timed.ok, true)
  if (!timed.ok) return
  const result = await timed.wait()
  assert.equal(result.decision, 'timeout')
  assert.equal(result.record.status, 'expired')
  const stored = await service.getApproval(timed.record.approvalId)
  assert.equal(stored?.status, 'expired')
  const next = await service.createApproval({
    computerId: 'computer-pg-2',
    ownerUserId: 'user-a',
    botId: botTimeout,
    tool: 'computer.launch_app',
    title: 'BOT 请求启动应用：Safari',
    prompt: '动作：computer.launch_app',
    reason: 'launch_app_requires_approval',
    argsSummary: { app: 'Safari' },
  })
  assert.equal(next.ok, true)

  const botSecret = testBotId('secret')
  const secretText = 'pg-secret-approval-密码'
  const secret = await service.createApproval({
    computerId: 'computer-pg-2',
    ownerUserId: 'user-a',
    botId: botSecret,
    tool: 'computer.type',
    title: 'BOT 请求输入敏感内容（内容已隐藏）',
    prompt: '动作：computer.type',
    reason: 'secret_text_requires_approval',
    argsSummary: { text: secretText, secret: true, submit: false, password: 'p@ss' },
  })
  assert.equal(secret.ok, true)
  const raw = await getPool().query<{ args_summary_json: Record<string, unknown>; status: string }>(
    'SELECT args_summary_json, status FROM computer_approval_requests WHERE approval_id = $1',
    [secret.ok ? secret.record.approvalId : ''],
  )
  assert.equal(raw.rows[0]?.status, 'pending')
  const storedSummary = JSON.stringify(raw.rows[0]?.args_summary_json)
  assert.equal(storedSummary.includes(secretText), false)
  assert.equal(storedSummary.includes('p@ss'), false)
  assert.deepEqual(raw.rows[0]?.args_summary_json, {
    length: secretText.length,
    secret: true,
    submit: false,
  })
  await service.clearForTests()
})
