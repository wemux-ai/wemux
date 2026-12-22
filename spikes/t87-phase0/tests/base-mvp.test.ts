// T-87 base MVP: formal routes, CSV append import/export, grid query, agent delete confirmation, MCP.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx --test --test-force-exit spikes/t87-phase0/tests/base-mvp.test.ts
import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { Hono } from 'hono'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { BASE_MIME_TYPE } from '@shared/types'
import { closePostgres } from '../../../apps/server/src/storage/postgres/db'
import { BaseServiceError, type BaseActorContext } from '../../../apps/server/src/services/base-service'
import { createDriveFolder } from '../../../apps/server/src/repositories/drive-store'
import {
  createBase,
  createBaseRecord,
  decideBaseConfirmation,
  deleteBase,
  deleteBaseRecord,
  describeBase,
  exportBaseCsv,
  importBaseCsv,
  listPendingBaseConfirmations,
  moveBase,
  queryBaseRecords,
  renameBase,
} from '../../../apps/server/src/services/base-service'
import { registerBaseMvpRoutes } from '../../../apps/server/src/routes/base-mvp-routes'
import { createWemuxMcpServer } from '../../../apps/server/src/integrations/mcp/wemux-mcp-server'
import { addTestWorkspaceMember, createTestUser, createTestWorkspace, grantTestDrivePermission, newId } from './fixtures'

after(async () => {
  await closePostgres()
})

const expectErr = async (fn: () => Promise<unknown>, code: string, status?: number) => {
  await assert.rejects(fn, (error: unknown) => {
    assert.ok(error instanceof BaseServiceError, `expected BaseServiceError, got ${String(error)}`)
    assert.equal(error.code, code)
    if (status !== undefined) assert.equal(error.status, status)
    return true
  })
}

const parseTool = (result: { content?: Array<{ text?: string }> }) => JSON.parse(String(result.content?.[0]?.text ?? '{}'))

test('T-87 base MVP: csv, formal routes, agent confirmation and MCP', async (t) => {
  const owner = await createTestUser('basemvp_owner')
  const member = await createTestUser('basemvp_member')
  const readOnly = await createTestUser('basemvp_readonly')
  const outsider = await createTestUser('basemvp_outsider')
  const wsA = await createTestWorkspace('basemvp_wsA', owner.id)
  const wsB = await createTestWorkspace('basemvp_wsB', owner.id)
  await addTestWorkspaceMember(wsA, member.id, 'member')
  await addTestWorkspaceMember(wsA, readOnly.id, 'member')
  const agentId = newId('basemvp_agent')
  const agentOther = newId('basemvp_agent2')
  const ownerA: BaseActorContext = { userId: owner.id, scopeWorkspaceId: wsA }
  const agentA: BaseActorContext = { userId: owner.id, agentId, scopeWorkspaceId: wsA }
  const agentOtherA: BaseActorContext = { userId: owner.id, agentId: agentOther, scopeWorkspaceId: wsA }
  const ownerB: BaseActorContext = { userId: owner.id, scopeWorkspaceId: wsB }
  const readA: BaseActorContext = { userId: readOnly.id, scopeWorkspaceId: wsA }
  const outsiderA: BaseActorContext = { userId: outsider.id, scopeWorkspaceId: wsA }

  const created = await createBase(ownerA, {
    title: '任务表',
    fields: [
      { key: 'name', name: '名称', type: 'text', required: true },
      { key: 'amount', name: '金额', type: 'number' },
      { key: 'done', name: '完成', type: 'checkbox' },
    ],
  })
  const baseId = created.base.id
  const fileId = created.file.id
  assert.equal(created.file.mimeType, BASE_MIME_TYPE)
  assert.equal(created.base.driveFileId, fileId)
  const record = await createBaseRecord(ownerA, baseId, { name: '设计', amount: 1200, done: false })
  const csv = 'name,amount,done\n开发,8800,true\n备注,1,false\n你好 😀,2,true\n'
  const imported = await importBaseCsv(agentA, baseId, csv)
  assert.equal(imported.created, 3)
  assert.equal(imported.records[2]?.values.name, '你好 😀')
  const exported = await exportBaseCsv(ownerA, baseId)
  assert.match(exported.csv, /你好 😀,2,true/)
  assert.match(exported.filename, /任务表\.csv/)
  const filtered = await queryBaseRecords(ownerA, baseId, {
    filter: { conjunction: 'and', conditions: [{ fieldKey: 'amount', operator: 'gt', value: 1000 }] },
    sort: [{ fieldKey: 'amount', direction: 'desc' }],
  })
  assert.deepEqual(filtered.records.map((item) => item.values.name), ['开发', '设计'])
  await expectErr(() => importBaseCsv(ownerA, baseId, 'nope,1\n'), 'UNKNOWN_FIELD', 400)
  t.diagnostic('✓ csv appends rows, export round-trips, and filter/sort stays on the server')

  await grantTestDrivePermission(fileId, 'user', readOnly.id, 'read')
  await expectErr(() => importBaseCsv(readA, baseId, csv), 'BASE_FORBIDDEN', 403)
  await expectErr(() => describeBase(ownerB, baseId), 'BASE_NOT_FOUND', 404)
  await expectErr(() => describeBase(outsiderA, baseId), 'BASE_FORBIDDEN', 403)

  const removal = await deleteBaseRecord(agentA, baseId, record.id)
  assert.equal(removal.status, 'confirmation_required')
  if (removal.status !== 'confirmation_required') return
  const still = await queryBaseRecords(ownerA, baseId, { pageSize: 100 })
  assert.ok(still.records.some((item) => item.id === record.id))
  await decideBaseConfirmation({ userId: member.id, scopeWorkspaceId: null }, removal.confirmationId, 'approve')
  const afterApprove = await queryBaseRecords(ownerA, baseId, { pageSize: 100 })
  assert.ok(afterApprove.records.some((item) => item.id === record.id))
  await expectErr(() => deleteBaseRecord(agentOtherA, baseId, record.id, { confirmationId: removal.confirmationId }), 'CONFIRMATION_MISMATCH', 403)
  const deletedRow = await deleteBaseRecord(agentA, baseId, record.id, { confirmationId: removal.confirmationId })
  assert.equal(deletedRow.status, 'deleted')
  t.diagnostic('✓ agent record delete waits for the same agent to resubmit after approval')

  const folder = await createDriveFolder(owner.id, { workspaceId: wsA, name: '多维表格目录' })
  const otherFolder = await createDriveFolder(owner.id, { workspaceId: wsB, name: 'B 目录' })
  const renamed = await renameBase(ownerA, baseId, '任务表改名')
  assert.equal(renamed.name, '任务表改名')
  assert.equal((await describeBase(ownerA, baseId)).base.title, '任务表改名')
  const moved = await moveBase(ownerA, baseId, folder.id)
  assert.equal(moved.parentId, folder.id)
  await expectErr(() => moveBase(ownerA, baseId, otherFolder.id), 'INVALID_PARENT', 400)

  const baseDelete = await deleteBase(agentA, baseId)
  assert.equal(baseDelete.status, 'confirmation_required')
  if (baseDelete.status !== 'confirmation_required') return
  const pending = await listPendingBaseConfirmations(ownerA)
  assert.ok(pending.some((item) => item.confirmation.id === baseDelete.confirmationId && item.fileName === '任务表改名' && item.driveFileId === fileId))
  const hidden = await listPendingBaseConfirmations(readA)
  assert.equal(hidden.some((item) => item.confirmation.id === baseDelete.confirmationId), false)
  await decideBaseConfirmation(ownerA, baseDelete.confirmationId, 'approve')
  assert.equal((await describeBase(ownerA, baseId)).base.id, baseId)
  const removed = await deleteBase(agentA, baseId, { confirmationId: baseDelete.confirmationId })
  assert.equal(removed.status, 'deleted')
  await expectErr(() => describeBase(ownerA, baseId), 'BASE_NOT_FOUND', 404)
  t.diagnostic('✓ agent base delete soft-deletes the drive file only after the same agent resubmits')

  const server = createWemuxMcpServer({
    userId: owner.id,
    runtimeAgentId: agentId,
    getState: () => ({ projects: [], tasks: [], mainChatSessions: [] }) as never,
  })
  const client = new Client({ name: 't87-base-mcp-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  const scope = { personal: false, workspaceId: wsA }
  try {
    const mcpCreated = parseTool(await client.callTool({
      name: 'base.create',
      arguments: { scope, title: 'MCP 表', fields: [{ key: 'name', name: '名称', type: 'text', required: true }] },
    }))
    const mcpId = mcpCreated.base.id as string
    const importedMcp = parseTool(await client.callTool({
      name: 'base.import_csv',
      arguments: { scope, baseId: mcpId, contentBase64: Buffer.from('name\n甲\n', 'utf8').toString('base64') },
    }))
    assert.equal(importedMcp.created, 1)
    const exportedMcp = parseTool(await client.callTool({ name: 'base.export_csv', arguments: { scope, baseId: mcpId } }))
    assert.match(Buffer.from(exportedMcp.contentBase64, 'base64').toString('utf8'), /甲/)
    const mcpDel = parseTool(await client.callTool({ name: 'base.delete', arguments: { scope, baseId: mcpId } }))
    assert.equal(mcpDel.result.status, 'confirmation_required')
    assert.equal((await describeBase(ownerA, mcpId)).base.title, 'MCP 表')
    t.diagnostic('✓ MCP base.create/import_csv/export_csv/delete')
  } finally {
    await client.close().catch(() => {})
    await server.close().catch(() => {})
  }

  const app = new Hono()
  registerBaseMvpRoutes(app, async (_c, next) => { await next() })
  const auth = (userToken: string) => ({ Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' })
  const unauth = await app.request(`/api/collab/workspaces/${wsA}/drive/bases`)
  assert.equal(unauth.status, 401)
  const createHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/bases`, {
    method: 'POST',
    headers: auth(owner.token),
    body: JSON.stringify({
      title: 'HTTP 表',
      fields: [
        { key: 'name', name: '名称', type: 'text', required: true },
        { key: 'amount', name: '金额', type: 'number' },
      ],
    }),
  })
  assert.equal(createHttp.status, 201)
  const httpCreated = await createHttp.json() as { file: { id: string }; base: { id: string } }
  const httpId = httpCreated.file.id
  const readHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/bases/${httpId}`, { headers: auth(member.token) })
  assert.equal(readHttp.status, 200)
  const wrongScope = await app.request(`/api/collab/workspaces/${wsB}/drive/bases/${httpId}`, { headers: auth(owner.token) })
  assert.equal(wrongScope.status, 404)
  const added = await app.request(`/api/collab/workspaces/${wsA}/drive/bases/${httpId}/records`, {
    method: 'POST',
    headers: { ...auth(owner.token), 'x-wemux-runtime-agent': agentId },
    body: JSON.stringify({ values: { name: '人工', amount: 3 } }),
  })
  assert.equal(added.status, 201)
  const addedJson = await added.json() as { record: { id: string } }
  const removedHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/bases/${httpId}/records/${addedJson.record.id}/delete`, {
    method: 'POST',
    headers: { ...auth(owner.token), 'x-wemux-runtime-agent': agentId },
    body: '{}',
  })
  assert.equal(removedHttp.status, 200)
  assert.equal(((await removedHttp.json()) as { status: string }).status, 'deleted')
  const importHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/bases/${httpId}/import`, {
    method: 'POST',
    headers: auth(owner.token),
    body: JSON.stringify({ contentBase64: Buffer.from('name,amount\n乙,9\n', 'utf8').toString('base64') }),
  })
  assert.equal(importHttp.status, 200)
  assert.equal(((await importHttp.json()) as { created: number }).created, 1)
  const exportHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/bases/${httpId}/export`, { headers: auth(owner.token) })
  assert.equal(exportHttp.status, 200)
  assert.match(await exportHttp.text(), /乙,9/)
  const queryHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/bases/${httpId}/records/query`, {
    method: 'POST',
    headers: auth(owner.token),
    body: JSON.stringify({ filter: { conjunction: 'and', conditions: [{ fieldKey: 'name', operator: 'eq', value: '乙' }] } }),
  })
  assert.equal(queryHttp.status, 200)
  assert.equal(((await queryHttp.json()) as { total: number }).total, 1)
  const renamedHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/bases/${httpId}/rename`, {
    method: 'PUT',
    headers: auth(owner.token),
    body: JSON.stringify({ name: 'HTTP 改名' }),
  })
  assert.equal(renamedHttp.status, 200)
  await grantTestDrivePermission(httpId, 'user', readOnly.id, 'read')
  const readOnlyImport = await app.request(`/api/collab/workspaces/${wsA}/drive/bases/${httpId}/import`, {
    method: 'POST',
    headers: auth(readOnly.token),
    body: JSON.stringify({ contentBase64: Buffer.from('name,amount\n丙,1\n', 'utf8').toString('base64') }),
  })
  assert.equal(readOnlyImport.status, 403)
  const personal = await app.request('/api/my/drive/bases', {
    method: 'POST',
    headers: auth(owner.token),
    body: JSON.stringify({ title: '个人表', fields: [{ key: 'name', name: '名称', type: 'text' }] }),
  })
  assert.equal(personal.status, 201)
  t.diagnostic('✓ HTTP create/read/import/export/query/rename, agent header ignored, personal scope')
})
