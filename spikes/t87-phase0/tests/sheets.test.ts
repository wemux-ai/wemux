// T-87 phase 0 verification: sheet snapshot persistence + Drive ACL + workspace isolation; SheetJS CE + ExcelJS xlsx/csv round trips.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx --test --test-force-exit spikes/t87-phase0/tests/sheets.test.ts
import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { closePostgres } from '../../../apps/server/src/storage/postgres/db'
import {
  BaseServiceError,
  type BaseActorContext,
} from '../../../apps/server/src/services/base-service'
import {
  createSheetFile,
  loadSheetSnapshot,
  saveSheetSnapshot,
} from '../../../apps/server/src/services/sheet-service'
import {
  exportCsvWithSheetJs,
  exportXlsxWithExcelJs,
  exportXlsxWithSheetJs,
  importCsvWithSheetJs,
  importXlsxWithExcelJs,
  importXlsxWithSheetJs,
  type SheetModel,
} from '../shared/sheet-io'
import { addTestWorkspaceMember, createTestUser, createTestWorkspace, grantTestDrivePermission } from './fixtures'

after(async () => {
  await closePostgres()
})

const expectSheetError = async (fn: () => Promise<unknown>, code: string, status?: number) => {
  await assert.rejects(fn, (error: unknown) => {
    assert.ok(error instanceof BaseServiceError, `expected BaseServiceError, got ${String(error)}`)
    assert.equal(error.code, code)
    if (status !== undefined) assert.equal(error.status, status)
    return true
  })
}

const sampleSheets: SheetModel[] = [
  {
    name: '预算表',
    rows: [
      ['项目', '金额', '已完成', '备注'],
      ['设计', 1200.5, true, '含中文与 emoji ✅'],
      ['开发', 8800, false, null],
      ['测试', 0, false, ''],
    ],
  },
  {
    name: 'Sheet2',
    rows: [['A', 'B'], [1, 2], [3, 4]],
  },
]

test('T-87 sheets: snapshot persistence with Drive ACL + workspace scope; SheetJS CE & ExcelJS xlsx/csv round trip', async (t) => {
  const owner = await createTestUser('sheet_owner')
  const member = await createTestUser('sheet_member')
  const readOnly = await createTestUser('sheet_readonly')
  const wsA = await createTestWorkspace('sheet_ws_A', owner.id)
  const wsB = await createTestWorkspace('sheet_ws_B', owner.id)
  await addTestWorkspaceMember(wsA, member.id, 'member')
  await addTestWorkspaceMember(wsA, readOnly.id, 'member')

  const sheetFile = await createSheetFile({ userId: owner.id, workspaceId: wsA, name: 'T87 表格' })
  const ownerA: BaseActorContext = { userId: owner.id, scopeWorkspaceId: wsA }
  const ownerAasAgent: BaseActorContext = { userId: owner.id, agentId: 't87-sheet-agent', scopeWorkspaceId: wsA }

  // --- In-memory xlsx/csv round trips (same adapter the browser prototype uses) ---
  const sheetJsXlsx = exportXlsxWithSheetJs(sampleSheets)
  const parsedSheetJs = importXlsxWithSheetJs(sheetJsXlsx)
  assert.equal(parsedSheetJs.length, 2)
  assert.equal(parsedSheetJs[0]!.name, '预算表')
  assert.deepEqual(parsedSheetJs[0]!.rows[1], ['设计', 1200.5, true, '含中文与 emoji ✅'])
  assert.equal(parsedSheetJs[1]!.rows[2]![0], 3)
  t.diagnostic(`✓ SheetJS CE xlsx round trip (${sheetJsXlsx.length} bytes)`)

  const csv = exportCsvWithSheetJs(sampleSheets[0]!)
  assert.ok(csv.includes('项目,金额,已完成,备注'))
  assert.ok(csv.includes('设计,1200.5,TRUE'))
  const parsedCsv = importCsvWithSheetJs(csv)
  assert.equal(parsedCsv.rows[1]![0], '设计')
  assert.equal(parsedCsv.rows[1]![1], 1200.5)
  t.diagnostic('✓ SheetJS CE csv export/import round trip')

  const excelJsXlsx = await exportXlsxWithExcelJs(sampleSheets)
  const parsedExcelJs = await importXlsxWithExcelJs(excelJsXlsx)
  assert.equal(parsedExcelJs.length, 2)
  assert.equal(parsedExcelJs[0]!.name, '预算表')
  assert.deepEqual(parsedExcelJs[0]!.rows[0], ['项目', '金额', '已完成', '备注'])
  assert.equal(parsedExcelJs[0]!.rows[1]![0], '设计')
  assert.equal(parsedExcelJs[0]!.rows[1]![1], 1200.5)
  assert.equal(parsedExcelJs[0]!.rows[1]![2], true)
  // cross-read: SheetJS file opened by ExcelJS and vice-versa
  const crossExcel = await importXlsxWithExcelJs(sheetJsXlsx)
  assert.equal(crossExcel[1]!.name, 'Sheet2')
  const crossSheetJs = importXlsxWithSheetJs(excelJsXlsx)
  assert.equal(crossSheetJs[0]!.rows[1]![1], 1200.5)
  t.diagnostic(`✓ ExcelJS xlsx round trip + cross-read (${excelJsXlsx.length} bytes)`)

  // --- Sheet snapshot persistence (Univer snapshot JSON shape simulated) ---
  const snapshot = { id: 't87-workbook', sheets: { 'sheet-1': { name: '预算表', cellData: { 0: { 0: { v: '项目' } } } } }, testMeta: { run: 'T87' } }
  assert.equal(await loadSheetSnapshot(ownerA, sheetFile.id), null)

  const saved1 = await saveSheetSnapshot(ownerAasAgent, sheetFile.id, snapshot)
  assert.equal(saved1.version, 1)
  assert.equal(saved1.updatedBy, 't87-sheet-agent')
  assert.deepEqual(saved1.snapshotJson, snapshot)
  const loaded = await loadSheetSnapshot(ownerA, sheetFile.id)
  assert.equal(loaded!.version, 1)
  assert.deepEqual(loaded!.snapshotJson, snapshot)

  const saved2 = await saveSheetSnapshot(ownerA, sheetFile.id, { ...snapshot, testMeta: { run: 'T87', rev: 2 } }, { expectedVersion: 1 })
  assert.equal(saved2.version, 2)
  await expectSheetError(() => saveSheetSnapshot(ownerA, sheetFile.id, snapshot, { expectedVersion: 1 }), 'VERSION_CONFLICT', 409)
  await expectSheetError(() => saveSheetSnapshot({ userId: member.id, scopeWorkspaceId: wsB }, sheetFile.id, snapshot), 'SHEET_NOT_FOUND', 404)
  t.diagnostic('✓ sheet snapshot save/load + optimistic version + workspace isolation')

  // --- Drive ACL: explicit read-only user can load but not save ---
  await grantTestDrivePermission(sheetFile.id, 'user', readOnly.id, 'read')
  const readActor: BaseActorContext = { userId: readOnly.id, scopeWorkspaceId: wsA }
  const readLoaded = await loadSheetSnapshot(readActor, sheetFile.id)
  assert.equal(readLoaded!.version, 2)
  await expectSheetError(() => saveSheetSnapshot(readActor, sheetFile.id, snapshot), 'SHEET_FORBIDDEN', 403)
  await expectSheetError(() => saveSheetSnapshot({ userId: owner.id, scopeWorkspaceId: wsB }, sheetFile.id, snapshot), 'SHEET_NOT_FOUND', 404)
  await expectSheetError(() => loadSheetSnapshot({ userId: owner.id, scopeWorkspaceId: null }, sheetFile.id), 'SHEET_NOT_FOUND', 404)
  t.diagnostic('✓ Drive ACL read-only cannot save; cross-workspace/personal scope blocked')
})
