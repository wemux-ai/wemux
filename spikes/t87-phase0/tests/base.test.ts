// T-87 phase 0 verification: lightweight Postgres/Drizzle base + Drive ACL + workspace isolation + audit + agent confirmation + MCP tools.
// Run: node spikes/t87-phase0/with-test-env.mjs node node_modules/tsx/dist/cli.mjs --test spikes/t87-phase0/tests/base.test.ts
import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { closePostgres } from '../../../apps/server/src/storage/postgres/db'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import {
  BaseServiceError,
  BASE_MIME_TYPE,
  addBaseField,
  createBase,
  createBaseRecord,
  createBaseView,
  decideBaseConfirmation,
  deleteBaseRecord,
  describeBase,
  listBaseAuditEvents,
  listBases,
  queryBaseRecords,
  replaceBaseRecord,
  updateBaseRecord,
  type BaseActorContext,
} from '../../../apps/server/src/services/base-service'
import { createWemuxMcpServer } from '../../../apps/server/src/integrations/mcp/wemux-mcp-server'
import { getDrizzleDb } from '../../../apps/server/src/storage/postgres/drizzle-db'
import { bases, driveFiles } from '../../../apps/server/src/storage/postgres/schema-core'
import { eq } from 'drizzle-orm'
import { addTestWorkspaceMember, createTestUser, createTestWorkspace, grantTestDrivePermission, newId } from './fixtures'

after(async () => {
  await closePostgres()
})

const expectBaseError = async (fn: () => Promise<unknown>, code: string, status?: number) => {
  await assert.rejects(fn, (error: unknown) => {
    assert.ok(error instanceof BaseServiceError, `expected BaseServiceError, got ${String(error)}`)
    assert.equal(error.code, code)
    if (status !== undefined) assert.equal(error.status, status)
    return true
  })
}

const parseToolResult = (result: any) => {
  const text = result?.content?.[0]?.text
  assert.equal(typeof text, 'string', 'tool result has text content')
  return JSON.parse(text)
}

test('T-87 base: CRUD + validation + views + Drive ACL + workspace isolation + audit + agent confirmation + MCP', async (t) => {
  const owner = await createTestUser('owner')
  const member = await createTestUser('member')
  const readOnlyUser = await createTestUser('readonly')
  const outsider = await createTestUser('outsider')
  const wsA = await createTestWorkspace('wsA', owner.id)
  const wsB = await createTestWorkspace('wsB', owner.id)
  await addTestWorkspaceMember(wsA, member.id, 'member')
  await addTestWorkspaceMember(wsA, readOnlyUser.id, 'member')
  const agentId = newId('agent_x')
  const agentOther = newId('agent_y')
  const agentReadOnly = newId('agent_ro')

  const ownerA: BaseActorContext = { userId: owner.id, scopeWorkspaceId: wsA }
  const agentA: BaseActorContext = { userId: owner.id, agentId, scopeWorkspaceId: wsA }
  const ownerBScope: BaseActorContext = { userId: owner.id, scopeWorkspaceId: wsB }

  let baseId = ''
  let recordId = ''
  let readOnlyRecordId = ''
  let auditBeforeReads = 0

  await t.test('createBase creates a Drive file + fields + default grid view + audit', async () => {
    const created = await createBase(ownerA, {
      title: `T87 任务表 ${newId('base')}`,
      fields: [
        { key: 'name', name: '名称', type: 'text', required: true },
        { key: 'status', name: '状态', type: 'select', options: [{ label: '待办', value: 'Todo' }, { label: '进行中', value: 'Doing' }, { label: '完成', value: 'Done' }], required: true },
        { key: 'score', name: '分数', type: 'number' },
        { key: 'done', name: '完成?', type: 'checkbox' },
        { key: 'tags', name: '标签', type: 'multi_select', options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }, { label: 'C', value: 'c' }] },
        { key: 'due', name: '截止', type: 'date' },
        { key: 'owner', name: '负责人', type: 'user' },
        { key: 'effort', name: '工时', type: 'duration' },
        { key: 'link', name: '链接', type: 'url' },
      ],
    })
    baseId = created.base.id
    assert.equal(created.base.workspaceId, wsA)
    assert.equal(created.fields.length, 9)
    assert.equal(created.views.length, 1)
    assert.equal(created.views[0]!.name, 'Grid')
    const file = (await getDrizzleDb().select().from(driveFiles).where(eq(driveFiles.id, created.base.driveFileId)))[0]
    assert.ok(file, 'drive_files row exists')
    assert.equal(file!.mimeType, BASE_MIME_TYPE)
    assert.equal(file!.workspaceId, wsA)
    assert.equal(file!.contentType, 'document')
    const baseRow = (await getDrizzleDb().select().from(bases).where(eq(bases.id, baseId)))[0]
    assert.equal(baseRow!.driveFileId, file!.id)
    const audit = await listBaseAuditEvents(ownerA, baseId)
    assert.equal(audit[0]!.action, 'base.created')
    assert.equal(audit[0]!.actorType, 'user')
    assert.equal(audit[0]!.actorId, owner.id)
  })

  await t.test('agent creates a record: validated values, agent audit, read requires no confirmation', async () => {
    const record = await createBaseRecord(agentA, baseId, {
      name: 'Alpha',
      status: 'Todo',
      score: 10,
      done: false,
      tags: ['a', 'b'],
      due: '2026-12-31',
      owner: member.id,
      effort: 2.5,
      link: 'https://example.com/alpha',
    })
    recordId = record.id
    assert.equal(record.version, 1)
    assert.equal(record.createdBy, agentId)
    const audit = await listBaseAuditEvents(ownerA, baseId)
    const created = audit.find((event) => event.action === 'record.created')!
    assert.equal(created.actorType, 'agent')
    assert.equal(created.actorId, agentId)
    assert.equal((created.summary as any).values.name, 'Alpha')

    auditBeforeReads = audit.length
    const described = await describeBase(agentA, baseId)
    assert.equal(described.fields.length, 9)
    const queried = await queryBaseRecords(agentA, baseId, { page: 1, pageSize: 10 })
    assert.equal(queried.total, 1)
    assert.equal(queried.records[0]!.values.name, 'Alpha')
    const auditAfterReads = await listBaseAuditEvents(ownerA, baseId)
    assert.equal(auditAfterReads.length, auditBeforeReads, 'reads must not require confirmation or append write audit')
  })

  await t.test('more records + filter/sort/pagination + grid view creation', async () => {
    const extras = [
      { name: 'Beta', status: 'Doing', score: 20, done: true, tags: ['b'], due: '2026-11-01' },
      { name: 'Gamma', status: 'Todo', score: 30, done: false },
      { name: 'Delta', status: 'Done', score: 40, done: true },
      { name: 'Epsilon', status: 'Doing', score: 50, done: false },
    ]
    for (const values of extras) await createBaseRecord(agentA, baseId, values)

    const all = await queryBaseRecords(ownerA, baseId, { page: 1, pageSize: 100 })
    assert.equal(all.total, 5)

    const filtered = await queryBaseRecords(ownerA, baseId, {
      filter: { conjunction: 'and', conditions: [{ fieldKey: 'status', operator: 'eq', value: 'Done' }] },
    })
    assert.deepEqual(filtered.records.map((r) => r.values.name), ['Delta'])

    const sorted = await queryBaseRecords(ownerA, baseId, {
      sort: [{ fieldKey: 'score', direction: 'desc' }],
      pageSize: 2,
      page: 2,
    })
    assert.deepEqual(sorted.records.map((r) => r.values.name), ['Gamma', 'Beta'])
    assert.equal(sorted.total, 5)

    const view = await createBaseView(agentA, baseId, {
      name: 'Doing 按分数降序',
      config: {
        filter: { conjunction: 'and', conditions: [{ fieldKey: 'status', operator: 'eq', value: 'Doing' }] },
        sort: [{ fieldKey: 'score', direction: 'desc' }],
      },
    })
    const fromView = await queryBaseRecords(ownerA, baseId, { viewId: view.id })
    assert.deepEqual(fromView.records.map((r) => r.values.name), ['Epsilon', 'Beta'])
    const audit = await listBaseAuditEvents(ownerA, baseId)
    assert.ok(audit.some((event) => event.action === 'view.created' && event.actorId === agentId))
  })

  await t.test('field-type validation and duplicate field guard', async () => {
    await expectBaseError(() => createBaseRecord(agentA, baseId, { name: 'X', status: 'Todo', bonus: 1 }), 'UNKNOWN_FIELD')
    await expectBaseError(() => createBaseRecord(agentA, baseId, { status: 'Todo' }), 'REQUIRED_FIELD_MISSING')
    await expectBaseError(() => createBaseRecord(agentA, baseId, { name: 'X', status: 'Nope' }), 'INVALID_FIELD_VALUE')
    await expectBaseError(() => createBaseRecord(agentA, baseId, { name: 'X', status: 'Todo', score: 'ten' }), 'INVALID_FIELD_VALUE')
    await expectBaseError(() => createBaseRecord(agentA, baseId, { name: 'X', status: 'Todo', tags: ['a', 'z'] }), 'INVALID_FIELD_VALUE')
    await expectBaseError(() => createBaseRecord(agentA, baseId, { name: 'X', status: 'Todo', link: 'ftp://example.com' }), 'INVALID_FIELD_VALUE')
    await expectBaseError(() => addBaseField(agentA, baseId, { key: 'name', name: 'dup', type: 'text' }), 'DUPLICATE_FIELD_KEY', 409)
    const field = await addBaseField(agentA, baseId, { key: 'notes', name: '备注', type: 'text' })
    assert.equal(field.key, 'notes')
    const audit = await listBaseAuditEvents(ownerA, baseId)
    assert.ok(audit.some((event) => event.action === 'field.created' && event.actorId === agentId))
  })

  await t.test('agent patch update is audited without confirmation; optimistic concurrency works', async () => {
    const updated = await updateBaseRecord(agentA, baseId, recordId, { score: 15 }, { expectedVersion: 1 })
    assert.equal(updated.version, 2)
    assert.equal(updated.values.score, 15)
    assert.equal(updated.values.name, 'Alpha')
    const audit = await listBaseAuditEvents(ownerA, baseId)
    const event = audit.find((item) => item.action === 'record.updated')!
    assert.equal(event.actorType, 'agent')
    assert.equal(event.actorId, agentId)
    assert.deepEqual((event.summary as any).before, { score: 10 })
    assert.deepEqual((event.summary as any).after, { score: 15 })
    await expectBaseError(() => updateBaseRecord(agentA, baseId, recordId, { score: 16 }, { expectedVersion: 1 }), 'VERSION_CONFLICT', 409)
    const again = await updateBaseRecord(agentA, baseId, recordId, { score: 16 }, { expectedVersion: 2 })
    assert.equal(again.version, 3)
  })

  await t.test('agent delete requires human confirmation, is single-use, and is audited', async () => {
    const request = await deleteBaseRecord(agentA, baseId, recordId)
    assert.equal(request.status, 'confirmation_required')
    assert.ok('confirmationId' in request)
    const confirmationId = request.confirmationId
    assert.ok(await queryBaseRecords(ownerA, baseId, { pageSize: 100 }).then((r) => r.records.some((x) => x.id === recordId)), 'record still exists before approval')

    let audit = await listBaseAuditEvents(ownerA, baseId)
    assert.ok(audit.some((e) => e.action === 'record.delete_requested' && (e.summary as any).confirmationId === confirmationId))

    await expectBaseError(() => decideBaseConfirmation(agentA, confirmationId, 'approve'), 'BASE_FORBIDDEN', 403)
    await expectBaseError(
      () => deleteBaseRecord({ ...agentA, agentId: agentOther }, baseId, recordId, { confirmationId }),
      'CONFIRMATION_MISMATCH', 403,
    )
    await expectBaseError(() => deleteBaseRecord(agentA, baseId, recordId, { confirmationId }), 'CONFIRMATION_NOT_APPROVED', 409)

    const approved = await decideBaseConfirmation({ userId: member.id, scopeWorkspaceId: wsA }, confirmationId, 'approve')
    assert.equal(approved.status, 'approved')
    assert.equal(approved.decidedBy, member.id)
    await expectBaseError(() => decideBaseConfirmation({ userId: member.id, scopeWorkspaceId: wsA }, confirmationId, 'approve'), 'CONFIRMATION_NOT_PENDING', 409)

    const result = await deleteBaseRecord(agentA, baseId, recordId, { confirmationId })
    assert.equal(result.status, 'deleted')
    const remaining = await queryBaseRecords(ownerA, baseId, { pageSize: 100 })
    assert.ok(!remaining.records.some((x) => x.id === recordId))

    audit = await listBaseAuditEvents(ownerA, baseId)
    assert.ok(audit.some((e) => e.action === 'confirmation.approved' && e.actorId === member.id))
    const deleted = audit.find((e) => e.action === 'record.deleted')!
    assert.equal(deleted.actorId, agentId)
    assert.equal((deleted.summary as any).confirmationId, confirmationId)

    // confirmation ids are bound to one target/action: reuse for another record is rejected
    const otherRecord = (await queryBaseRecords(ownerA, baseId, { pageSize: 100 })).records[0]!
    await expectBaseError(() => deleteBaseRecord(agentA, baseId, otherRecord.id, { confirmationId }), 'CONFIRMATION_MISMATCH', 403)
  })

  await t.test('agent overwrite (replace) requires confirmation; payload hash prevents silent content changes', async () => {
    const rec = await createBaseRecord(agentA, baseId, { name: 'OverwriteMe', status: 'Todo', score: 1 })
    const request = await replaceBaseRecord(agentA, baseId, rec.id, { name: 'OverwriteMe', status: 'Done', score: 99 })
    assert.equal(request.status, 'confirmation_required')
    const confirmationId = (request as any).confirmationId as string
    const still = (await queryBaseRecords(ownerA, baseId, { pageSize: 100 })).records.find((r) => r.id === rec.id)!
    assert.equal(still.values.status, 'Todo')

    await decideBaseConfirmation({ userId: owner.id, scopeWorkspaceId: wsA }, confirmationId, 'approve')
    // different payload after approval -> stale confirmation rejected
    await expectBaseError(
      () => replaceBaseRecord(agentA, baseId, rec.id, { name: 'OverwriteMe', status: 'Done', score: 100 }, { confirmationId }),
      'CONFIRMATION_STALE', 409,
    )
    const replaced = await replaceBaseRecord(agentA, baseId, rec.id, { name: 'OverwriteMe', status: 'Done', score: 99 }, { confirmationId })
    assert.ok('version' in replaced)
    assert.equal((replaced as any).version, rec.version + 1)
    assert.equal((replaced as any).values.status, 'Done')
    const audit = await listBaseAuditEvents(ownerA, baseId)
    const event = audit.find((e) => e.action === 'record.replaced')!
    assert.equal((event.summary as any).before.status, 'Todo')
    assert.equal((event.summary as any).after.status, 'Done')
    assert.equal((event.summary as any).confirmationId, confirmationId)
    // single-use: a consumed confirmation cannot be replayed for the same record
    await expectBaseError(
      () => replaceBaseRecord(agentA, baseId, rec.id, { name: 'OverwriteMe', status: 'Done', score: 99 }, { confirmationId }),
      'CONFIRMATION_NOT_APPROVED', 409,
    )
  })

  await t.test('stale delete confirmation after record change is rejected; reject flow blocks mutation', async () => {
    const rec = await createBaseRecord(agentA, baseId, { name: 'StaleDelete', status: 'Todo', score: 5 })
    const request = await deleteBaseRecord(agentA, baseId, rec.id)
    const confirmationId = (request as any).confirmationId as string
    await decideBaseConfirmation({ userId: owner.id, scopeWorkspaceId: wsA }, confirmationId, 'approve')
    await updateBaseRecord(ownerA, baseId, rec.id, { score: 6 })
    await expectBaseError(() => deleteBaseRecord(agentA, baseId, rec.id, { confirmationId }), 'CONFIRMATION_STALE', 409)
    assert.ok((await queryBaseRecords(ownerA, baseId, { pageSize: 100 })).records.some((r) => r.id === rec.id))

    const rejectReq = await deleteBaseRecord(agentA, baseId, rec.id)
    const rejectId = (rejectReq as any).confirmationId as string
    const rejected = await decideBaseConfirmation({ userId: owner.id, scopeWorkspaceId: wsA }, rejectId, 'reject')
    assert.equal(rejected.status, 'rejected')
    await expectBaseError(() => deleteBaseRecord(agentA, baseId, rec.id, { confirmationId: rejectId }), 'CONFIRMATION_NOT_APPROVED', 409)
  })

  await t.test('scope isolation: current workspace and personal spaces never leak across', async () => {
    // Owner belongs to both wsA and wsB, but current scope wsB must not see a wsA base.
    await expectBaseError(() => describeBase(ownerBScope, baseId), 'BASE_NOT_FOUND', 404)
    const wsBList = await listBases(ownerBScope)
    assert.ok(!wsBList.some((b) => b.id === baseId))

    // Outsider with scope wsA is not a workspace member -> forbidden.
    await expectBaseError(() => describeBase({ userId: outsider.id, scopeWorkspaceId: wsA }, baseId), 'BASE_FORBIDDEN', 403)
    await expectBaseError(() => listBases({ userId: outsider.id, scopeWorkspaceId: wsA }), 'BASE_FORBIDDEN', 403)

    // Personal base of owner cannot be seen from wsA scope or by another user in personal scope.
    const personal = await createBase({ userId: owner.id, scopeWorkspaceId: null }, {
      title: '个人表',
      fields: [{ key: 'name', name: '名称', type: 'text', required: true }],
    })
    assert.equal(personal.base.workspaceId, null)
    assert.equal((await describeBase({ userId: owner.id, scopeWorkspaceId: null }, personal.base.id)).base.title, '个人表')
    await expectBaseError(() => describeBase(ownerA, personal.base.id), 'BASE_NOT_FOUND', 404)
    await expectBaseError(() => describeBase({ userId: outsider.id, scopeWorkspaceId: null }, personal.base.id), 'BASE_FORBIDDEN', 403)
    const personalList = await listBases({ userId: owner.id, scopeWorkspaceId: null })
    assert.ok(personalList.some((b) => b.id === personal.base.id))
    assert.ok(!personalList.some((b) => b.id === baseId))
    const wsAList = await listBases(ownerA)
    assert.ok(wsAList.some((b) => b.id === baseId))
    assert.ok(!wsAList.some((b) => b.id === personal.base.id))

    const audit = await listBaseAuditEvents(ownerA, baseId)
    assert.ok(audit.some((e) => e.action === 'access.denied' && (e.summary as any).reason === 'scope_mismatch'))
  })

  await t.test('Drive ACL: explicit read-only user/agent can read but writes are denied and audited', async () => {
    const base = await describeBase(ownerA, baseId)
    const fileId = base.base.driveFileId
    await grantTestDrivePermission(fileId, 'user', readOnlyUser.id, 'read')
    await grantTestDrivePermission(fileId, 'agent', agentReadOnly, 'read')

    const readActor: BaseActorContext = { userId: readOnlyUser.id, scopeWorkspaceId: wsA }
    const described = await describeBase(readActor, baseId)
    assert.equal(described.base.id, baseId)
    // read works; record creation is denied with 403 and audited
    await expectBaseError(() => createBaseRecord(readActor, baseId, { name: 'Nope', status: 'Todo' }), 'BASE_FORBIDDEN', 403)
    await expectBaseError(() => listBaseAuditEvents(readActor, baseId), 'BASE_FORBIDDEN', 403)

    const roAgent: BaseActorContext = { userId: owner.id, agentId: agentReadOnly, scopeWorkspaceId: wsA }
    await expectBaseError(() => createBaseRecord(roAgent, baseId, { name: 'AgentNope', status: 'Todo' }), 'BASE_FORBIDDEN', 403)
    const audit = await listBaseAuditEvents(ownerA, baseId)
    assert.ok(audit.some((e) => e.action === 'access.denied' && e.actorId === readOnlyUser.id && (e.summary as any).reason === 'insufficient_drive_role'))
    assert.ok(audit.some((e) => e.action === 'access.denied' && e.actorId === agentReadOnly && (e.summary as any).reason === 'insufficient_drive_role'))
  })

  await t.test('MCP server exposes base.* tools; Agent reads free, writes audited, delete/overwrite requires confirmation', async () => {
    const server = createWemuxMcpServer({
      userId: owner.id,
      runtimeAgentId: agentId,
      getState: () => ({ projects: [], tasks: [], mainChatSessions: [] }) as any,
    })
    const client = new Client({ name: 't87-base-test', version: '1.0.0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
      const { tools } = await client.listTools()
      const names = tools.map((tool) => tool.name)
      for (const expected of ['base.list', 'base.describe', 'base.query_records', 'base.create_record', 'base.update_record', 'base.replace_record', 'base.delete_record', 'base.create_field', 'base.create_view', 'base.audit_list']) {
        assert.ok(names.includes(expected), `missing MCP tool ${expected}`)
      }
      const readTool = tools.find((tool) => tool.name === 'base.query_records')!
      assert.equal(readTool.annotations?.readOnlyHint, true)
      const deleteTool = tools.find((tool) => tool.name === 'base.delete_record')!
      assert.notEqual(deleteTool.annotations?.readOnlyHint, true)

      const scope = { personal: false, workspaceId: wsA }
      const list = parseToolResult(await client.callTool({ name: 'base.list', arguments: { scope } }))
      assert.equal(list.ok, true)
      assert.ok(list.bases.some((b: any) => b.id === baseId))

      const created = parseToolResult(await client.callTool({
        name: 'base.create_record',
        arguments: { scope, baseId, values: { name: 'ViaMCP', status: 'Todo', score: 7 } },
      }))
      assert.equal(created.ok, true)
      const mcpRecordId = created.record.id

      const queried = parseToolResult(await client.callTool({
        name: 'base.query_records',
        arguments: { scope, baseId, filter: { conjunction: 'and', conditions: [{ fieldKey: 'name', operator: 'eq', value: 'ViaMCP' }] } },
      }))
      assert.equal(queried.total, 1)
      assert.equal(queried.records[0].id, mcpRecordId)

      const delReq = parseToolResult(await client.callTool({
        name: 'base.delete_record',
        arguments: { scope, baseId, recordId: mcpRecordId },
      }))
      assert.equal(delReq.result.status, 'confirmation_required')
      const confirmationId = delReq.result.confirmationId
      const stillThere = parseToolResult(await client.callTool({
        name: 'base.query_records',
        arguments: { scope, baseId, filter: { conjunction: 'and', conditions: [{ fieldKey: 'name', operator: 'eq', value: 'ViaMCP' }] } },
      }))
      assert.equal(stillThere.total, 1, 'MCP delete must not run before approval')

      await decideBaseConfirmation({ userId: owner.id, scopeWorkspaceId: wsA }, confirmationId, 'approve')
      const deleted = parseToolResult(await client.callTool({
        name: 'base.delete_record',
        arguments: { scope, baseId, recordId: mcpRecordId, confirmationId },
      }))
      assert.equal(deleted.result.status, 'deleted')

      const overwriteTarget = parseToolResult(await client.callTool({
        name: 'base.create_record',
        arguments: { scope, baseId, values: { name: 'OverwriteViaMCP', status: 'Todo', score: 3 } },
      })).record
      const overwriteReq = parseToolResult(await client.callTool({
        name: 'base.replace_record',
        arguments: { scope, baseId, recordId: overwriteTarget.id, values: { name: 'OverwriteViaMCP', status: 'Done', score: 88 } },
      }))
      assert.equal(overwriteReq.result.status, 'confirmation_required')
      await decideBaseConfirmation({ userId: owner.id, scopeWorkspaceId: wsA }, overwriteReq.result.confirmationId, 'approve')
      const overwritten = parseToolResult(await client.callTool({
        name: 'base.replace_record',
        arguments: {
          scope,
          baseId,
          recordId: overwriteTarget.id,
          values: { name: 'OverwriteViaMCP', status: 'Done', score: 88 },
          confirmationId: overwriteReq.result.confirmationId,
        },
      }))
      assert.equal(overwritten.result.values.status, 'Done')
      assert.equal(overwritten.result.version, overwriteTarget.version + 1)

      // validation errors surface as MCP tool errors, not silent successes
      const invalid = await client.callTool({
        name: 'base.create_record',
        arguments: { scope, baseId, values: { name: 'Bad', status: 'UnknownState' } },
      })
      assert.equal((invalid as any).isError, true)
    } finally {
      await client.close().catch(() => {})
      await server.close().catch(() => {})
    }

    const audit = await listBaseAuditEvents(ownerA, baseId)
    assert.ok(audit.some((e) => e.action === 'record.created' && e.actorId === agentId && (e.summary as any).values.name === 'ViaMCP'))
    assert.ok(audit.some((e) => e.action === 'record.deleted' && (e.summary as any).confirmationId))
  })
})
