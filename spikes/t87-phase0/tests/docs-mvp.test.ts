// T-87 Phase 1 docs MVP verification: doc service + HTTP routes + MCP doc.* tools + versions/export/searchText/audit/agent delete confirmation.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx --test --test-force-exit spikes/t87-phase0/tests/docs-mvp.test.ts
import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { Hono } from 'hono'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { eq } from 'drizzle-orm'
import { closePostgres } from '../../../apps/server/src/storage/postgres/db'
import { getDrizzleDb } from '../../../apps/server/src/storage/postgres/drizzle-db'
import { driveFiles } from '../../../apps/server/src/storage/postgres/schema-core'
import { BaseServiceError, type BaseActorContext } from '../../../apps/server/src/services/base-service'
import {
  appendDocBlocks,
  createDoc,
  decideDocConfirmation,
  deleteDoc,
  exportDoc,
  listDocAuditEvents,
  listDocConfirmations,
  listDocVersions,
  listDocs,
  listPendingDocConfirmations,
  moveDoc,
  readDoc,
  renameDoc,
  replaceDocBlocks,
  restoreDocVersion,
  saveDocVersion,
} from '../../../apps/server/src/services/doc-service'
import { createDriveFolder, getDriveFileById } from '../../../apps/server/src/repositories/drive-store'
import { readPersistedCollabDocText } from '../../../apps/server/src/services/collab-doc-service'
import { registerDocRoutes } from '../../../apps/server/src/routes/doc-routes'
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

const parseTool = (result: any) => JSON.parse(result.content[0].text)

test('T-87 docs MVP: service + versions/export/searchText/ACL/audit/confirmation + MCP doc.* + HTTP routes', async (t) => {
  const owner = await createTestUser('docmvp_owner')
  const member = await createTestUser('docmvp_member')
  const readOnly = await createTestUser('docmvp_readonly')
  const outsider = await createTestUser('docmvp_outsider')
  const wsA = await createTestWorkspace('docmvp_wsA', owner.id)
  const wsB = await createTestWorkspace('docmvp_wsB', owner.id)
  await addTestWorkspaceMember(wsA, member.id, 'member')
  await addTestWorkspaceMember(wsA, readOnly.id, 'member')
  const agentId = newId('docmvp_agent')
  const agentOther = newId('docmvp_agent2')
  const agentReadOnly = newId('docmvp_agent_ro')

  const ownerA: BaseActorContext = { userId: owner.id, scopeWorkspaceId: wsA }
  const agentA: BaseActorContext = { userId: owner.id, agentId, scopeWorkspaceId: wsA }
  const ownerB: BaseActorContext = { userId: owner.id, scopeWorkspaceId: wsB }

  // ----- service: create / content extraction / searchText -----
  const created = await createDoc(ownerA, {
    title: '项目周报',
    blocks: [
      { type: 'heading_1', text: '项目周报' },
      { type: 'paragraph', text: '本周完成阶段 0 验证。' },
      { type: 'bullet_list_item', text: '文档协同' },
    ],
  })
  const docId = created.file.id
  assert.equal(created.file.mimeType, 'application/vnd.wemux.doc+json')
  assert.equal(created.content.blocks.length, 3)
  assert.equal(created.content.blocks[0]!.type, 'heading_1')
  assert.ok(created.content.markdown.startsWith('# 项目周报'))
  assert.ok(created.content.markdown.includes('- 文档协同'))
  const xml = await readPersistedCollabDocText(docId)
  assert.ok(xml.includes('blockcontainer') && xml.includes('项目周报'))
  const fileAfterCreate = await getDriveFileById(docId)
  assert.ok(fileAfterCreate!.searchText?.includes('本周完成阶段 0 验证'))
  const auditAfterCreate = await listDocAuditEvents(ownerA, docId)
  assert.equal(auditAfterCreate[0]!.action, 'doc.created')
  assert.equal(auditAfterCreate[0]!.actorType, 'user')
  t.diagnostic('✓ createDoc blocks → BlockNote XML + markdown + Drive searchText + doc.created audit')

  const rich = await createDoc(ownerA, {
    title: '富文本',
    blocks: [
      { type: 'heading_4', text: '四级标题' },
      { type: 'check_list_item', text: '已完成', checked: true },
      { type: 'check_list_item', text: '未完成', checked: false },
      { type: 'numbered_list_item', text: '第一步' },
      { type: 'numbered_list_item', text: '第二步' },
      { type: 'code', text: 'const n = 1', language: 'ts' },
      { type: 'divider', text: '' },
      { type: 'image', text: '示意图', url: 'https://example.com/a.png' },
      { type: 'table', text: '', rows: [['名称', '状态'], ['文档', '通过']] },
      { type: 'toggle_list_item', text: '折叠项' },
    ],
  })
  assert.match(rich.content.markdown, /#### 四级标题/)
  assert.match(rich.content.markdown, /- \[x\] 已完成/)
  assert.match(rich.content.markdown, /- \[ \] 未完成/)
  assert.match(rich.content.markdown, /1\. 第一步/)
  assert.match(rich.content.markdown, /2\. 第二步/)
  assert.match(rich.content.markdown, /```ts\nconst n = 1\n```/)
  assert.ok(rich.content.markdown.split('\n').includes('---'))
  assert.ok(rich.content.markdown.includes('![示意图](https://example.com/a.png)'))
  assert.ok(rich.content.markdown.includes('| 名称 | 状态 |'))
  assert.ok(rich.content.markdown.includes('| 文档 | 通过 |'))
  assert.ok(rich.content.markdown.includes('- 折叠项'))
  assert.equal(rich.content.blocks.find((block) => block.type === 'check_list_item' && block.text === '已完成')?.checked, true)
  assert.equal(rich.content.blocks.find((block) => block.type === 'image')?.url, 'https://example.com/a.png')
  await expectErr(
    () => createDoc(ownerA, { title: '坏图片', blocks: [{ type: 'image', text: 'x', url: 'javascript:alert(1)' }] }),
    'INVALID_BLOCKS',
    400,
  )
  t.diagnostic('✓ checklist/headings/code language/divider/image/table/toggle markdown round-trip; javascript image URL rejected')

  // ----- agent append / replace (writes audited, searchText refreshed) -----
  const appended = await appendDocBlocks(agentA, docId, [
    { type: 'paragraph', text: 'Agent 追加段落' },
    { type: 'code', text: 'npm test' },
  ])
  assert.equal(appended.blocks.length, 5)
  assert.ok(appended.markdown.includes('Agent 追加段落'))
  assert.ok(appended.markdown.includes('```\nnpm test\n```'))
  assert.ok((await getDriveFileById(docId))!.searchText?.includes('Agent 追加段落'))
  const afterAppendAudit = await listDocAuditEvents(ownerA, docId)
  assert.ok(afterAppendAudit.some((event) => event.action === 'doc.blocks_appended' && event.actorType === 'agent' && event.actorId === agentId))

  const replaced = await replaceDocBlocks(agentA, docId, [
    { type: 'paragraph', text: '新正文 A' },
    { type: 'numbered_list_item', text: '步骤一' },
  ])
  assert.equal(replaced.blocks.length, 2)
  assert.ok(replaced.plainText.includes('新正文 A'))
  assert.ok(!replaced.plainText.includes('本周完成'))
  const searchAfterReplace = (await getDriveFileById(docId))!.searchText ?? ''
  assert.ok(searchAfterReplace.includes('新正文 A') && !searchAfterReplace.includes('本周完成'))
  assert.ok((await listDocAuditEvents(ownerA, docId)).some((event) => event.action === 'doc.blocks_replaced' && event.actorId === agentId))
  t.diagnostic('✓ append_blocks / replace_blocks (agent) audited; Drive searchText updated from persisted Yjs state')

  // ----- rename / move -----
  const renamed = await renameDoc(agentA, docId, '项目周报（2026-12-22）')
  assert.equal(renamed.name, '项目周报（2026-12-22）')
  const folderA = await createDriveFolder(owner.id, { workspaceId: wsA, name: '周报目录' })
  const folderB = await createDriveFolder(owner.id, { workspaceId: wsB, name: 'B 目录' })
  const moved = await moveDoc(agentA, docId, folderA.id)
  assert.equal(moved.parentId, folderA.id)
  await expectErr(() => moveDoc(agentA, docId, folderB.id), 'INVALID_PARENT', 400)
  await expectErr(() => moveDoc(agentA, docId, 'not-a-folder'), 'INVALID_PARENT', 400)
  const auditAfterMove = await listDocAuditEvents(ownerA, docId)
  assert.ok(auditAfterMove.some((event) => event.action === 'doc.renamed'))
  assert.ok(auditAfterMove.some((event) => event.action === 'doc.moved' && (event.summary as any).toParentId === folderA.id))
  t.diagnostic('✓ rename + move within scope; cross-workspace / invalid parent rejected')

  // ----- versions / export / restore -----
  const v1 = await saveDocVersion(ownerA, docId)
  assert.equal(v1.version, 1)
  await appendDocBlocks(agentA, docId, [{ type: 'paragraph', text: '第二版新增内容' }])
  const v2 = await saveDocVersion(ownerA, docId)
  assert.equal(v2.version, 2)
  const versions = await listDocVersions(ownerA, docId)
  assert.deepEqual(versions.map((item) => item.version), [2, 1])
  const exportCurrent = await exportDoc(ownerA, docId, 'md')
  assert.ok(exportCurrent.content.includes('第二版新增内容'))
  assert.ok(exportCurrent.filename.endsWith('.md'))
  const exportV1 = await exportDoc(ownerA, docId, 'md', 1)
  assert.ok(!exportV1.content.includes('第二版新增内容'))
  assert.ok(exportV1.content.includes('新正文 A'))
  const restored = await restoreDocVersion(ownerA, docId, 1)
  assert.equal(restored.restoredFrom, 1)
  assert.equal(restored.version, 3)
  const afterRestore = await readDoc(ownerA, docId)
  assert.ok(afterRestore.content.plainText.includes('新正文 A'))
  assert.ok(!afterRestore.content.plainText.includes('第二版新增内容'))
  assert.ok((await getDriveFileById(docId))!.searchText?.includes('新正文 A'))
  const auditAfterRestore = await listDocAuditEvents(ownerA, docId)
  assert.ok(auditAfterRestore.some((event) => event.action === 'doc.version_saved'))
  assert.ok(auditAfterRestore.some((event) => event.action === 'doc.version_restored' && (event.summary as any).restoredFrom === 1))
  await expectErr(() => restoreDocVersion(ownerA, docId, 999), 'DOC_VERSION_NOT_FOUND', 404)
  t.diagnostic('✓ versions: save v1/v2, export current vs v1, restore v1 → new snapshot v3, content + searchText restored')

  // ----- ACL + workspace isolation -----
  assert.ok((await listDocs(ownerA)).some((doc) => doc.id === docId))
  await grantTestDrivePermission(docId, 'user', readOnly.id, 'read')
  const readActor: BaseActorContext = { userId: readOnly.id, scopeWorkspaceId: wsA }
  assert.ok((await readDoc(readActor, docId)).content.plainText.includes('新正文 A'))
  await expectErr(() => appendDocBlocks(readActor, docId, [{ type: 'paragraph', text: 'nope' }]), 'DOC_FORBIDDEN', 403)
  await expectErr(() => saveDocVersion(readActor, docId), 'DOC_FORBIDDEN', 403)
  await expectErr(() => listDocAuditEvents(readActor, docId), 'DOC_FORBIDDEN', 403)
  await expectErr(() => readDoc({ userId: outsider.id, scopeWorkspaceId: wsA }, docId), 'DOC_FORBIDDEN', 403)
  await expectErr(() => readDoc(ownerB, docId), 'DOC_NOT_FOUND', 404)
  assert.ok(!(await listDocs(ownerB)).some((doc) => doc.id === docId))
  await grantTestDrivePermission(docId, 'agent', agentReadOnly, 'read')
  await expectErr(() => appendDocBlocks({ ...agentA, agentId: agentReadOnly }, docId, [{ type: 'paragraph', text: 'x' }]), 'DOC_FORBIDDEN', 403)

  const personal = await createDoc({ userId: owner.id, scopeWorkspaceId: null }, { title: '个人文档', blocks: [{ type: 'paragraph', text: '私人内容' }] })
  assert.equal(personal.file.workspaceId, null)
  assert.ok((await listDocs({ userId: owner.id, scopeWorkspaceId: null })).some((doc) => doc.id === personal.file.id))
  assert.ok(!(await listDocs(ownerA)).some((doc) => doc.id === personal.file.id))
  await expectErr(() => readDoc(ownerA, personal.file.id), 'DOC_NOT_FOUND', 404)
  await expectErr(() => readDoc({ userId: outsider.id, scopeWorkspaceId: null }, personal.file.id), 'DOC_FORBIDDEN', 403)
  const auditAfterDenied = await listDocAuditEvents(ownerA, docId)
  assert.ok(auditAfterDenied.some((event) => event.action === 'access.denied' && (event.summary as any).reason === 'scope_mismatch'))
  assert.ok(auditAfterDenied.some((event) => event.action === 'access.denied' && event.actorId === readOnly.id && (event.summary as any).reason === 'insufficient_drive_role'))
  t.diagnostic('✓ Drive ACL + workspace/personal scope isolation + access.denied audits')

  // ----- agent delete confirmation -----
  const delReq = await deleteDoc(agentA, docId)
  assert.equal(delReq.status, 'confirmation_required')
  const confirmationId = (delReq as any).confirmationId as string
  assert.equal((await getDriveFileById(docId))?.deletedAt, null, 'document remains active before approval')
  const pendingForFile = await listDocConfirmations(ownerA, docId)
  assert.ok(pendingForFile.some((item) => item.id === confirmationId))
  await expectErr(() => listDocConfirmations(readActor, docId), 'DOC_FORBIDDEN', 403)
  const pendingForScope = await listPendingDocConfirmations(ownerA)
  assert.ok(pendingForScope.some((item) => item.confirmation.id === confirmationId && item.fileName.includes('项目周报')))
  const hiddenFromReader = await listPendingDocConfirmations(readActor)
  assert.ok(!hiddenFromReader.some((item) => item.confirmation.id === confirmationId))
  await expectErr(() => decideDocConfirmation(agentA, confirmationId, 'approve'), 'DOC_FORBIDDEN', 403)
  await expectErr(() => deleteDoc({ ...agentA, agentId: agentOther }, docId, { confirmationId }), 'CONFIRMATION_MISMATCH', 403)
  await expectErr(() => deleteDoc(agentA, docId, { confirmationId }), 'CONFIRMATION_NOT_APPROVED', 409)
  const approved = await decideDocConfirmation({ userId: member.id, scopeWorkspaceId: wsA }, confirmationId, 'approve')
  assert.equal(approved.status, 'approved')
  const deleted = await deleteDoc(agentA, docId, { confirmationId })
  assert.equal(deleted.status, 'deleted')
  assert.ok((await getDriveFileById(docId))?.deletedAt, 'document soft-deleted (recycle bin)')
  await expectErr(() => readDoc(ownerA, docId), 'DOC_NOT_FOUND', 404)
  // audit rows remain queryable in the DB after soft delete (HTTP/MCP audit endpoints require an active doc)
  const { docAuditEvents } = await import('../../../apps/server/src/storage/postgres/schema-core')
  const deleteAudit = await getDrizzleDb().select().from(docAuditEvents).where(eq(docAuditEvents.fileId, docId))
  assert.ok(deleteAudit.some((event) => event.action === 'doc.delete_requested'))
  assert.ok(deleteAudit.some((event) => event.action === 'confirmation.approved' && event.actorId === member.id))
  assert.ok(deleteAudit.some((event) => event.action === 'doc.deleted' && event.actorId === agentId && (event.summary as any).confirmationId === confirmationId))
  t.diagnostic('✓ Agent delete: confirmation_required → human approve → consumed confirmation → soft delete + audit')

  // ----- MCP doc.* tools over real MCP Client/Server -----
  const server = createWemuxMcpServer({
    userId: owner.id,
    runtimeAgentId: agentId,
    getState: () => ({ projects: [], tasks: [], mainChatSessions: [] }) as any,
  })
  const client = new Client({ name: 't87-doc-mcp-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    const { tools } = await client.listTools()
    const names = tools.map((tool) => tool.name)
    for (const expected of ['doc.list', 'doc.read', 'doc.create', 'doc.append_blocks', 'doc.replace_blocks', 'doc.rename', 'doc.move', 'doc.delete', 'doc.versions_list', 'doc.audit_list']) {
      assert.ok(names.includes(expected), `missing MCP tool ${expected}`)
    }
    assert.equal(tools.find((tool) => tool.name === 'doc.read')?.annotations?.readOnlyHint, true)
    assert.notEqual(tools.find((tool) => tool.name === 'doc.delete')?.annotations?.readOnlyHint, true)

    const scope = { personal: false, workspaceId: wsA }
    const mcpCreated = parseTool(await client.callTool({
      name: 'doc.create',
      arguments: { scope, title: 'MCP 创建文档', blocks: [{ type: 'heading_2', text: 'MCP 标题' }, { type: 'paragraph', text: '初始内容' }] },
    }))
    const mcpId = mcpCreated.file.id as string
    assert.ok(mcpCreated.content.markdown.includes('## MCP 标题'))

    const read = parseTool(await client.callTool({ name: 'doc.read', arguments: { scope, fileId: mcpId } }))
    assert.ok(read.content.plainText.includes('初始内容'))
    assert.equal(read.role, 'owner')

    const appendedMcp = parseTool(await client.callTool({ name: 'doc.append_blocks', arguments: { scope, fileId: mcpId, blocks: [{ type: 'quote', text: '引用内容' }] } }))
    assert.ok(appendedMcp.content.markdown.includes('> 引用内容'))
    const replacedMcp = parseTool(await client.callTool({ name: 'doc.replace_blocks', arguments: { scope, fileId: mcpId, blocks: [{ type: 'paragraph', text: 'MCP 替换后的正文' }] } }))
    assert.equal(replacedMcp.content.blocks.length, 1)
    const checkMcp = parseTool(await client.callTool({
      name: 'doc.append_blocks',
      arguments: { scope, fileId: mcpId, blocks: [{ type: 'check_list_item', text: 'MCP 清单', checked: true }] },
    }))
    assert.ok(checkMcp.content.markdown.includes('- [x] MCP 清单'))
    const renamedMcp = parseTool(await client.callTool({ name: 'doc.rename', arguments: { scope, fileId: mcpId, name: 'MCP 重命名' } }))
    assert.equal(renamedMcp.file.name, 'MCP 重命名')
    const movedMcp = parseTool(await client.callTool({ name: 'doc.move', arguments: { scope, fileId: mcpId, parentId: folderA.id } }))
    assert.equal(movedMcp.file.parentId, folderA.id)

    const versionsMcp = parseTool(await client.callTool({ name: 'doc.versions_list', arguments: { scope, fileId: mcpId } }))
    assert.ok(Array.isArray(versionsMcp.versions))
    const auditMcp = parseTool(await client.callTool({ name: 'doc.audit_list', arguments: { scope, fileId: mcpId } }))
    assert.ok(auditMcp.events.some((event: any) => event.action === 'doc.blocks_replaced' && event.actorId === agentId))

    const listMcp = parseTool(await client.callTool({ name: 'doc.list', arguments: { scope } }))
    assert.ok(listMcp.docs.some((doc: any) => doc.id === mcpId))

    const delReqMcp = parseTool(await client.callTool({ name: 'doc.delete', arguments: { scope, fileId: mcpId } }))
    assert.equal(delReqMcp.result.status, 'confirmation_required')
    await decideDocConfirmation({ userId: owner.id, scopeWorkspaceId: wsA }, delReqMcp.result.confirmationId, 'approve')
    const deletedMcp = parseTool(await client.callTool({ name: 'doc.delete', arguments: { scope, fileId: mcpId, confirmationId: delReqMcp.result.confirmationId } }))
    assert.equal(deletedMcp.result.status, 'deleted')

    const invalid = await client.callTool({ name: 'doc.create', arguments: { scope, title: 'Invalid', blocks: [{ type: 'paragraph', text: 'ok' }] } })
    assert.equal((invalid as any).isError, undefined)
    const badBlock = await client.callTool({ name: 'doc.append_blocks', arguments: { scope, fileId: 'missing', blocks: [{ type: 'paragraph', text: 'x' }] } })
    assert.equal((badBlock as any).isError, true)
    t.diagnostic('✓ MCP doc.* tools: list/read/create/append/replace/rename/move/delete confirm/versions/audit over real MCP transport')
  } finally {
    await client.close().catch(() => {})
    await server.close().catch(() => {})
  }

  // ----- HTTP routes -----
  const app = new Hono()
  registerDocRoutes(app, async (_c, next) => { await next() })
  const auth = (userToken: string) => ({ Authorization: `Bearer ${userToken}`, 'Content-Type': 'application/json' })

  const unauth = await app.request(`/api/collab/workspaces/${wsA}/drive/docs`)
  assert.equal(unauth.status, 401)
  const createHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs`, {
    method: 'POST',
    headers: auth(owner.token),
    body: JSON.stringify({ title: 'HTTP 文档', blocks: [{ type: 'paragraph', text: 'HTTP 正文' }] }),
  })
  assert.equal(createHttp.status, 201)
  const httpCreated = await createHttp.json() as any
  const httpDocId = httpCreated.file.id as string
  assert.ok(httpCreated.content.plainText.includes('HTTP 正文'))

  const listHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs`, { headers: auth(member.token) })
  assert.equal(listHttp.status, 200)
  assert.ok(((await listHttp.json()) as any).docs.some((doc: any) => doc.id === httpDocId))

  const readHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}`, { headers: auth(owner.token) })
  assert.equal(readHttp.status, 200)
  assert.ok(((await readHttp.json()) as any).content.markdown.includes('HTTP 正文'))

  const forbiddenHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}`, { headers: auth(outsider.token) })
  assert.equal(forbiddenHttp.status, 403)
  const wrongScopeHttp = await app.request(`/api/collab/workspaces/${wsB}/drive/docs/${httpDocId}`, { headers: auth(owner.token) })
  assert.equal(wrongScopeHttp.status, 404)

  const exportHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/export?format=md`, { headers: auth(owner.token) })
  assert.equal(exportHttp.status, 200)
  assert.ok(exportHttp.headers.get('content-type')?.includes('text/markdown'))
  assert.ok((await exportHttp.text()).includes('HTTP 正文'))

  const renameHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/rename`, {
    method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ name: 'HTTP 重命名' }),
  })
  assert.equal(renameHttp.status, 200)
  assert.equal(((await renameHttp.json()) as any).file.name, 'HTTP 重命名')

  const moveHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/move`, {
    method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ parentId: folderA.id }),
  })
  assert.equal(moveHttp.status, 200)
  assert.equal(((await moveHttp.json()) as any).file.parentId, folderA.id)

  const saveVerHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/versions`, { method: 'POST', headers: auth(owner.token) })
  assert.equal(saveVerHttp.status, 201)
  const savedVer = (await saveVerHttp.json()) as any
  assert.equal(savedVer.version.version, 1)
  const versionsHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/versions`, { headers: auth(owner.token) })
  assert.equal(versionsHttp.status, 200)
  assert.ok(((await versionsHttp.json()) as any).versions.some((v: any) => v.version === 1))
  const restoreHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/versions/1/restore`, { method: 'POST', headers: auth(owner.token) })
  assert.equal(restoreHttp.status, 200)
  const restoreJson = (await restoreHttp.json()) as any
  assert.equal(restoreJson.restoredFrom, 1)

  const agentDelHttp = await deleteDoc(agentA, httpDocId)
  assert.equal(agentDelHttp.status, 'confirmation_required')
  const httpConfirmationId = (agentDelHttp as { confirmationId: string }).confirmationId
  const fileConfirmHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/confirmations`, { headers: auth(owner.token) })
  assert.equal(fileConfirmHttp.status, 200)
  assert.ok(((await fileConfirmHttp.json()) as any).confirmations.some((item: any) => item.id === httpConfirmationId))
  const scopeConfirmHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/confirmations`, { headers: auth(owner.token) })
  assert.equal(scopeConfirmHttp.status, 200)
  assert.ok(((await scopeConfirmHttp.json()) as any).confirmations.some((item: any) => item.confirmation.id === httpConfirmationId && item.fileName === 'HTTP 重命名'))
  await grantTestDrivePermission(httpDocId, 'user', readOnly.id, 'read')
  const readOnlyConfirmHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/confirmations`, { headers: auth(readOnly.token) })
  assert.equal(readOnlyConfirmHttp.status, 403)
  const rejectHttp = await app.request(`/api/doc-confirmations/${httpConfirmationId}/decide`, {
    method: 'POST',
    headers: auth(owner.token),
    body: JSON.stringify({ decision: 'reject' }),
  })
  assert.equal(rejectHttp.status, 200)
  const afterRejectHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/confirmations`, { headers: auth(owner.token) })
  assert.ok(!((await afterRejectHttp.json()) as any).confirmations.some((item: any) => item.id === httpConfirmationId))

  const auditHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}/audit`, { headers: auth(owner.token) })
  assert.equal(auditHttp.status, 200)
  assert.ok(((await auditHttp.json()) as any).events.some((event: any) => event.action === 'doc.version_restored'))

  const personalHttp = await app.request('/api/my/drive/docs', {
    method: 'POST', headers: auth(owner.token), body: JSON.stringify({ title: '个人 HTTP 文档', blocks: [{ type: 'paragraph', text: '个人内容' }] }),
  })
  assert.equal(personalHttp.status, 201)
  const personalDocId = ((await personalHttp.json()) as any).file.id as string
  const personalReadWrongScope = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${personalDocId}`, { headers: auth(owner.token) })
  assert.equal(personalReadWrongScope.status, 404)

  const deleteHttp = await app.request(`/api/collab/workspaces/${wsA}/drive/docs/${httpDocId}`, { method: 'DELETE', headers: auth(owner.token) })
  assert.equal(deleteHttp.status, 200)
  assert.equal(((await deleteHttp.json()) as any).status, 'deleted')
  t.diagnostic('✓ HTTP routes: auth 401, create/list/read/export/rename/move/versions/restore/audit/delete + ACL/scope 403/404')

  // Reference driveFiles import to keep schema typing check meaningful (ensures soft-deleted row visible).
  const deletedRow = (await getDrizzleDb().select().from(driveFiles).where(eq(driveFiles.id, httpDocId)))[0]
  assert.ok(deletedRow!.deletedAt)
})
