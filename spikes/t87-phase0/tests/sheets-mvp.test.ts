// T-87 sheet MVP: service + import/export + versions + ACL + agent confirmation + MCP sheet.* + HTTP routes.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx --test --test-force-exit spikes/t87-phase0/tests/sheets-mvp.test.ts
import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { Hono } from 'hono'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { closePostgres } from '../../../apps/server/src/storage/postgres/db'
import { BaseServiceError, type BaseActorContext } from '../../../apps/server/src/services/base-service'
import { getDriveFileById, createDriveFolder } from '../../../apps/server/src/repositories/drive-store'
import {
  createSheet,
  decideSheetConfirmation,
  deleteSheet,
  exportSheet,
  importSheetForActor,
  isSheetConfirmationResult,
  listPendingSheetConfirmations,
  listSheetAuditEvents,
  listSheetConfirmations,
  listSheetVersions,
  listSheets,
  moveSheet,
  readSheet,
  restoreSheetVersion,
  saveSheetForActor,
} from '../../../apps/server/src/services/sheet-service'
import { exportXlsxBytes, importXlsxBytes, modelsFromSnapshot, snapshotFromModels } from '../../../apps/server/src/services/sheet-io'
import { registerSheetRoutes } from '../../../apps/server/src/routes/sheet-routes'
import { createWemuxMcpServer } from '../../../apps/server/src/integrations/mcp/wemux-mcp-server'
import { SHEET_MIME_TYPE } from '@shared/types'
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

const cell = (snapshot: Record<string, unknown>, row: number, col: number) => {
  const model = modelsFromSnapshot(snapshot)[0]
  return model?.rows[row]?.[col] ?? null
}

const parseTool = (result: { content?: Array<{ text?: string }> }) => JSON.parse(String(result.content?.[0]?.text ?? '{}'))

test('T-87 sheet MVP: snapshot, import/export, versions, ACL, agent confirmation, MCP and HTTP', async (t) => {
  const owner = await createTestUser('sheetmvp_owner')
  const member = await createTestUser('sheetmvp_member')
  const readOnly = await createTestUser('sheetmvp_readonly')
  const outsider = await createTestUser('sheetmvp_outsider')
  const wsA = await createTestWorkspace('sheetmvp_wsA', owner.id)
  const wsB = await createTestWorkspace('sheetmvp_wsB', owner.id)
  await addTestWorkspaceMember(wsA, member.id, 'member')
  await addTestWorkspaceMember(wsA, readOnly.id, 'member')
  const agentId = newId('sheetmvp_agent')
  const agentOther = newId('sheetmvp_agent2')
  const ownerA: BaseActorContext = { userId: owner.id, scopeWorkspaceId: wsA }
  const agentA: BaseActorContext = { userId: owner.id, agentId, scopeWorkspaceId: wsA }
  const agentOtherA: BaseActorContext = { userId: owner.id, agentId: agentOther, scopeWorkspaceId: wsA }
  const ownerB: BaseActorContext = { userId: owner.id, scopeWorkspaceId: wsB }
  const readA: BaseActorContext = { userId: readOnly.id, scopeWorkspaceId: wsA }
  const outsiderA: BaseActorContext = { userId: outsider.id, scopeWorkspaceId: wsA }

  const created = await createSheet(agentA, {
    title: '预算表',
    models: [{ name: '预算', rows: [['项目', '金额'], ['设计', 1200], ['备注', '你好 😀']] }],
  })
  const fileId = created.file.id
  assert.equal(created.file.mimeType, SHEET_MIME_TYPE)
  assert.equal(created.snapshot.version, 1)
  assert.equal(cell(created.snapshot.snapshotJson, 0, 0), '项目')
  assert.equal(cell(created.snapshot.snapshotJson, 1, 1), 1200)
  assert.equal(cell(created.snapshot.snapshotJson, 2, 1), '你好 😀')
  const stored = await getDriveFileById(fileId)
  assert.ok(stored?.searchText?.includes('你好 😀'))
  const createdAudit = await listSheetAuditEvents(ownerA, fileId)
  assert.equal(createdAudit[0]?.action, 'sheet.created')
  assert.equal(createdAudit[0]?.actorType, 'agent')
  t.diagnostic('✓ agent create writes the initial snapshot without a second confirmation')

  const listed = await listSheets(ownerA)
  assert.ok(listed.some((sheet) => sheet.id === fileId))
  assert.equal((await listSheets(ownerB)).some((sheet) => sheet.id === fileId), false)
  await expectErr(() => readSheet(ownerB, fileId), 'SHEET_NOT_FOUND', 404)
  await expectErr(() => readSheet(outsiderA, fileId), 'SHEET_FORBIDDEN', 403)

  const folderA = await createDriveFolder(owner.id, { workspaceId: wsA, name: '表格目录' })
  const folderB = await createDriveFolder(owner.id, { workspaceId: wsB, name: 'B 目录' })
  const moved = await moveSheet(ownerA, fileId, folderA.id)
  assert.equal(moved.parentId, folderA.id)
  await expectErr(() => moveSheet(ownerA, fileId, folderB.id), 'INVALID_PARENT', 400)

  const next = snapshotFromModels([{ name: '预算', rows: [['项目', '金额'], ['开发', 8800]] }], '预算表')
  const humanSaved = await saveSheetForActor(ownerA, fileId, next, { expectedVersion: 1 })
  assert.equal(isSheetConfirmationResult(humanSaved), false)
  if (isSheetConfirmationResult(humanSaved)) return
  assert.equal(humanSaved.version, 2)
  assert.equal(cell(humanSaved.snapshotJson, 1, 0), '开发')
  const versions = await listSheetVersions(ownerA, fileId)
  assert.deepEqual(versions.map((item) => item.version).sort((a, b) => a - b), [1, 2])
  await expectErr(() => saveSheetForActor(ownerA, fileId, next, { expectedVersion: 1 }), 'VERSION_CONFLICT', 409)
  t.diagnostic('✓ human save appends a version and rejects a stale expectedVersion')

  const agentSnap = snapshotFromModels([{ name: '预算', rows: [['项目', '金额'], ['测试', 450]] }], '预算表')
  const confirm = await saveSheetForActor(agentA, fileId, agentSnap)
  assert.equal(isSheetConfirmationResult(confirm), true)
  if (!isSheetConfirmationResult(confirm)) return
  assert.equal(confirm.action, 'overwrite_sheet')
  const unchanged = await readSheet(ownerA, fileId)
  assert.equal(cell(unchanged.snapshot!.snapshotJson, 1, 0), '开发')
  await decideSheetConfirmation(ownerA, confirm.confirmationId, 'approve')
  const still = await readSheet(ownerA, fileId)
  assert.equal(cell(still.snapshot!.snapshotJson, 1, 0), '开发')
  assert.equal(still.snapshot!.version, 2)
  await expectErr(() => saveSheetForActor(agentOtherA, fileId, agentSnap, { confirmationId: confirm.confirmationId }), 'CONFIRMATION_MISMATCH', 403)
  const applied = await saveSheetForActor(agentA, fileId, agentSnap, { confirmationId: confirm.confirmationId })
  assert.equal(isSheetConfirmationResult(applied), false)
  if (isSheetConfirmationResult(applied)) return
  assert.equal(applied.version, 3)
  assert.equal(cell(applied.snapshotJson, 1, 0), '测试')
  await expectErr(() => saveSheetForActor(agentA, fileId, agentSnap, { confirmationId: confirm.confirmationId }), 'CONFIRMATION_NOT_APPROVED', 409)
  t.diagnostic('✓ agent overwrite waits for the same agent to resubmit the approved snapshot')

  await grantTestDrivePermission(fileId, 'user', readOnly.id, 'read')
  await expectErr(() => saveSheetForActor(readA, fileId, agentSnap), 'SHEET_FORBIDDEN', 403)
  await expectErr(() => listSheetConfirmations(readA, fileId), 'SHEET_FORBIDDEN', 403)
  const pendingForOwner = await listPendingSheetConfirmations(ownerA)
  assert.equal(pendingForOwner.some((item) => item.confirmation.fileId === fileId && item.confirmation.status === 'pending'), false)

  const csv = Buffer.from('名称,数量\n甲,1\n乙,2\n', 'utf8').toString('base64')
  const importReq = await importSheetForActor(agentA, fileId, { format: 'csv', contentBase64: csv })
  assert.equal(isSheetConfirmationResult(importReq), true)
  if (!isSheetConfirmationResult(importReq)) return
  assert.equal(importReq.action, 'import_sheet')
  assert.equal(cell((await readSheet(ownerA, fileId)).snapshot!.snapshotJson, 1, 0), '测试')
  await decideSheetConfirmation(ownerA, importReq.confirmationId, 'reject')
  await expectErr(() => importSheetForActor(agentA, fileId, { format: 'csv', contentBase64: csv, confirmationId: importReq.confirmationId }), 'CONFIRMATION_NOT_APPROVED', 409)

  const humanImport = await importSheetForActor(ownerA, fileId, { format: 'csv', contentBase64: csv, expectedVersion: 3 })
  assert.equal(isSheetConfirmationResult(humanImport), false)
  if (isSheetConfirmationResult(humanImport)) return
  assert.equal(cell(humanImport.snapshotJson, 0, 0), '名称')
  assert.equal(cell(humanImport.snapshotJson, 1, 1), 1)
  const exportedCsv = await exportSheet({ userId: member.id, scopeWorkspaceId: wsA }, fileId, 'csv')
  assert.match(Buffer.from(exportedCsv.bytes).toString('utf8'), /名称,数量/)
  assert.match(Buffer.from(exportedCsv.bytes).toString('utf8'), /甲,1/)

  const xlsxModels = [{ name: '表', rows: [['名称', '开关', '数量'], ['渠道', true, 7], ['表情', '🚀', null]] as const }]
  const xlsxBytes = await exportXlsxBytes(xlsxModels.map((model) => ({ name: model.name, rows: model.rows.map((row) => [...row]) })))
  const xlsxImport = await importSheetForActor(ownerA, fileId, { format: 'xlsx', contentBase64: Buffer.from(xlsxBytes).toString('base64') })
  assert.equal(isSheetConfirmationResult(xlsxImport), false)
  if (isSheetConfirmationResult(xlsxImport)) return
  assert.equal(cell(xlsxImport.snapshotJson, 1, 0), '渠道')
  assert.equal(cell(xlsxImport.snapshotJson, 1, 1), true)
  assert.equal(cell(xlsxImport.snapshotJson, 1, 2), 7)
  assert.equal(cell(xlsxImport.snapshotJson, 2, 1), '🚀')
  const exportedXlsx = await exportSheet(ownerA, fileId, 'xlsx')
  const round = await importXlsxBytes(exportedXlsx.bytes)
  assert.equal(round[0]?.rows[1]?.[0], '渠道')
  assert.equal(round[0]?.rows[2]?.[1], '🚀')
  t.diagnostic('✓ csv and xlsx round-trip through the server adapters')

  const restored = await restoreSheetVersion(ownerA, fileId, 1)
  assert.equal(isSheetConfirmationResult(restored), false)
  if (isSheetConfirmationResult(restored)) return
  assert.equal(cell(restored.snapshotJson, 2, 1), '你好 😀')
  const restoreAudit = await listSheetAuditEvents(ownerA, fileId)
  assert.ok(restoreAudit.some((event) => event.action === 'sheet.version_restored'))

  const del = await deleteSheet(agentA, fileId)
  assert.equal(del.status, 'confirmation_required')
  if (del.status !== 'confirmation_required') return
  const visible = await listPendingSheetConfirmations(ownerA)
  assert.ok(visible.some((item) => item.confirmation.id === del.confirmationId && item.fileName === '预算表'))
  const hidden = await listPendingSheetConfirmations(readA)
  assert.equal(hidden.some((item) => item.confirmation.id === del.confirmationId), false)
  await decideSheetConfirmation(ownerA, del.confirmationId, 'approve')
  assert.equal((await readSheet(ownerA, fileId)).file.deletedAt, null)
  const deleted = await deleteSheet(agentA, fileId, { confirmationId: del.confirmationId })
  assert.equal(deleted.status, 'deleted')
  await expectErr(() => readSheet(ownerA, fileId), 'SHEET_NOT_FOUND', 404)
  t.diagnostic('✓ agent delete stays until the same agent resubmits after approval')

  const server = createWemuxMcpServer({
    userId: owner.id,
    runtimeAgentId: agentId,
    getState: () => ({ projects: [], tasks: [], mainChatSessions: [] }) as never,
  })
  const client = new Client({ name: 't87-sheet-mcp-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  const scope = { personal: false, workspaceId: wsA }
  try {
    const mcpCreated = parseTool(await client.callTool({
      name: 'sheet.create',
      arguments: { scope, title: 'MCP 表', models: [{ name: 'S', rows: [['甲', 1]] }] },
    }))
    const mcpId = mcpCreated.file.id as string
    assert.equal(mcpCreated.snapshot.version, 1)
    const mcpRead = parseTool(await client.callTool({ name: 'sheet.read', arguments: { scope, fileId: mcpId } }))
    assert.equal(cell(mcpRead.snapshot.snapshotJson, 0, 0), '甲')
    const mcpList = parseTool(await client.callTool({ name: 'sheet.list', arguments: { scope } }))
    assert.ok(mcpList.sheets.some((sheet: { id: string }) => sheet.id === mcpId))
    const overwrite = snapshotFromModels([{ name: 'S', rows: [['乙', 2]] }], 'MCP 表')
    const mcpSave = parseTool(await client.callTool({
      name: 'sheet.save_snapshot',
      arguments: { scope, fileId: mcpId, snapshot: overwrite },
    }))
    assert.equal(mcpSave.result.status, 'confirmation_required')
    assert.equal(cell((await readSheet(ownerA, mcpId)).snapshot!.snapshotJson, 0, 0), '甲')
    const exported = parseTool(await client.callTool({ name: 'sheet.export', arguments: { scope, fileId: mcpId, format: 'csv' } }))
    assert.match(Buffer.from(exported.contentBase64, 'base64').toString('utf8'), /甲,1/)
    const versionsMcp = parseTool(await client.callTool({ name: 'sheet.versions_list', arguments: { scope, fileId: mcpId } }))
    assert.ok(versionsMcp.versions.some((item: { version: number }) => item.version === 1))
    const auditMcp = parseTool(await client.callTool({ name: 'sheet.audit_list', arguments: { scope, fileId: mcpId } }))
    assert.ok(auditMcp.events.some((event: { action: string }) => event.action === 'sheet.overwrite_requested'))
    await decideSheetConfirmation(ownerA, mcpSave.result.confirmationId, 'approve')
    const mcpApplied = parseTool(await client.callTool({
      name: 'sheet.save_snapshot',
      arguments: { scope, fileId: mcpId, snapshot: overwrite, confirmationId: mcpSave.result.confirmationId },
    }))
    assert.equal(mcpApplied.result.version, 2)
    const mcpDel = parseTool(await client.callTool({ name: 'sheet.delete', arguments: { scope, fileId: mcpId } }))
    assert.equal(mcpDel.result.status, 'confirmation_required')
    t.diagnostic('✓ MCP sheet.* list/read/create/save/export/versions/audit/delete')
  } finally {
    await client.close().catch(() => {})
    await server.close().catch(() => {})
  }

  const app = new Hono()
  registerSheetRoutes(app, async (_c, next) => { await next() })
  const auth = (userToken: string) => ({ Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' })
  const unauth = await app.request(`/api/collab/workspaces/${wsA}/drive/sheets`)
  assert.equal(unauth.status, 401)
  const createHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/sheets`, {
    method: 'POST',
    headers: auth(owner.token),
    body: JSON.stringify({ title: 'HTTP 表', models: [{ name: 'S', rows: [['HTTP', '正文']] }] }),
  })
  assert.equal(createHttp.status, 201)
  const httpCreated = await createHttp.json() as { file: { id: string }; snapshot: { snapshotJson: Record<string, unknown> } }
  const httpId = httpCreated.file.id
  assert.equal(cell(httpCreated.snapshot.snapshotJson, 0, 1), '正文')
  const readHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/sheets/${httpId}`, { headers: auth(member.token) })
  assert.equal(readHttp.status, 200)
  const wrongScope = await app.request(`/api/collab/workspaces/${wsB}/drive/sheets/${httpId}`, { headers: auth(owner.token) })
  assert.equal(wrongScope.status, 404)
  const exportHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/sheets/${httpId}/export?format=csv`, { headers: auth(owner.token) })
  assert.equal(exportHttp.status, 200)
  assert.match(await exportHttp.text(), /HTTP,正文/)
  const renamed = await app.request(`/api/collab/workspaces/${wsA}/drive/sheets/${httpId}/rename`, {
    method: 'PUT',
    headers: auth(owner.token),
    body: JSON.stringify({ name: 'HTTP 重命名' }),
  })
  assert.equal(renamed.status, 200)
  assert.equal(((await renamed.json()) as { file: { name: string } }).file.name, 'HTTP 重命名')
  const savedHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/sheets/${httpId}/snapshot`, {
    method: 'PUT',
    headers: auth(owner.token),
    body: JSON.stringify({ snapshot: snapshotFromModels([{ name: 'S', rows: [['已保存', 9]] }], 'HTTP 重命名'), expectedVersion: 1 }),
  })
  assert.equal(savedHttp.status, 200)
  assert.equal(((await savedHttp.json()) as { snapshot: { version: number } }).snapshot.version, 2)
  const versionsHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/sheets/${httpId}/versions`, { headers: auth(owner.token) })
  assert.equal(versionsHttp.status, 200)
  const restoreHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/sheets/${httpId}/versions/1/restore`, {
    method: 'POST',
    headers: auth(owner.token),
    body: '{}',
  })
  assert.equal(restoreHttp.status, 200)
  const restoreJson = await restoreHttp.json() as { snapshot: { snapshotJson: Record<string, unknown> }; restoredFrom: number }
  assert.equal(restoreJson.restoredFrom, 1)
  assert.equal(cell(restoreJson.snapshot.snapshotJson, 0, 1), '正文')
  t.diagnostic('✓ HTTP create/read/export/rename/save/restore on the workspace sheet routes')
})
