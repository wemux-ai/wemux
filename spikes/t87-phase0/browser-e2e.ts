// T-87 phase 0 browser verification: BlockNote+Yjs/Hocuspocus two-client collab; Univer OSS snapshot + SheetJS import/export; base grid CRUD + Agent confirmation approval.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx spikes/t87-phase0/browser-e2e.ts
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createViteServer } from 'vite'
import { chromium } from 'playwright-core'
import { closePostgres } from '../../apps/server/src/storage/postgres/db'
import { createCollabDocFile } from '../../apps/server/src/services/collab-doc-service'
import { createSheetFile, loadSheetSnapshot } from '../../apps/server/src/services/sheet-service'
import { createBase, createBaseRecord, listBaseAuditEvents } from '../../apps/server/src/services/base-service'
import { startProtoServer } from './proto-server'
import { addTestWorkspaceMember, createTestUser, createTestWorkspace, newId } from './tests/fixtures'
import { exportXlsxWithSheetJs, importXlsxWithSheetJs } from './shared/sheet-io'

const here = path.dirname(fileURLToPath(import.meta.url))
const evidenceDir = process.env.T87_EVIDENCE_DIR || path.resolve(here, 'evidence')
const shotsDir = path.join(evidenceDir, 'screenshots')
fs.mkdirSync(shotsDir, { recursive: true })
const logLines: string[] = []
const log = (line: string) => {
  const stamped = `[${new Date().toISOString()}] ${line}`
  logLines.push(stamped)
  console.log(stamped)
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const getFreePort = () => new Promise<number>((resolve, reject) => {
  const srv = net.createServer()
  srv.once('error', reject)
  srv.listen(0, '127.0.0.1', () => {
    const port = (srv.address() as net.AddressInfo).port
    srv.close(() => resolve(port))
  })
})

const waitFor = async <T>(label: string, fn: () => T | Promise<T>, isDone: (value: T) => boolean, timeoutMs = 45_000): Promise<T> => {
  const start = Date.now()
  let last: T
  while (Date.now() - start < timeoutMs) {
    last = await fn()
    if (isDone(last)) return last
    await sleep(150)
  }
  throw new Error(`Timed out waiting for: ${label}; last=${JSON.stringify(last!)}`)
}

const CHROME_PATH = process.env.T87_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

async function main() {
  // ----- fixtures (isolated test DB wemux_t87, unique run ids) -----
  const owner = await createTestUser('e2e_owner')
  const member = await createTestUser('e2e_member')
  const wsA = await createTestWorkspace('e2e_ws', owner.id)
  await addTestWorkspaceMember(wsA, member.id, 'member')
  const agentId = newId('e2e_agent')

  const docFile = await createCollabDocFile({ userId: owner.id, workspaceId: wsA, name: 'T87 浏览器协作文档' })
  const sheetFile = await createSheetFile({ userId: owner.id, workspaceId: wsA, name: 'T87 浏览器表格' })
  const baseCtxOwner = { userId: owner.id, scopeWorkspaceId: wsA }
  const baseCtxAgent = { userId: owner.id, agentId, scopeWorkspaceId: wsA }
  const createdBase = await createBase(baseCtxOwner, {
    title: 'T87 浏览器多维表格',
    fields: [
      { key: 'name', name: '名称', type: 'text', required: true },
      { key: 'status', name: '状态', type: 'select', required: true, options: [{ label: '待办', value: 'Todo' }, { label: '进行中', value: 'Doing' }, { label: '完成', value: 'Done' }] },
      { key: 'score', name: '分数', type: 'number' },
    ],
  })
  const baseId = createdBase.base.id
  await createBaseRecord(baseCtxOwner, baseId, { name: '初始记录', status: 'Todo', score: 10 })

  const proto = await startProtoServer({ compactEvery: 5 })
  log(`proto server: ${proto.url}`)

  const webPort = await getFreePort()
  process.env.T87_PROTO_URL = proto.url
  process.env.T87_WEB_PORT = String(webPort)
  const vite = await createViteServer({
    configFile: path.join(here, 'vite.config.ts'),
    logLevel: 'warn',
    server: { port: webPort, strictPort: true, host: '127.0.0.1' },
  })
  await vite.listen()
  const webUrl = vite.resolvedUrls?.local?.[0] || `http://127.0.0.1:${webPort}/`
  log(`vite dev server: ${webUrl}`)

  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true, args: ['--no-sandbox'] })
  const newPage = async (label: string) => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
    page.setDefaultTimeout(45_000)
    page.on('pageerror', (error) => log(`[page:${label}] error: ${error.message}`))
    page.on('console', (msg) => { if (msg.type() === 'error') log(`[page:${label}] console.error: ${msg.text().slice(0, 400)}`) })
    return page
  }

  try {
    // ================= DOCS (BlockNote core + Yjs + Hocuspocus) =================
    const docsUrl = (token: string, user: string) => `${webUrl}?view=docs&fileId=${docFile.id}&workspaceId=${wsA}&token=${encodeURIComponent(token)}&user=${encodeURIComponent(user)}`
    const pageA = await newPage('docA')
    await pageA.goto(docsUrl(owner.token, 'Owner'))
    await waitFor('docs client A synced', () => pageA.evaluate(() => Boolean((window as any).__t87Docs?.synced)), Boolean)
    const pageB = await newPage('docB')
    await pageB.goto(docsUrl(member.token, 'Member'))
    await waitFor('docs client B synced', () => pageB.evaluate(() => Boolean((window as any).__t87Docs?.synced)), Boolean)

    await pageA.evaluate(() => (window as any).__t87Docs.typeText('Hello from BlockNote client A'))
    await waitFor('client B receives A block', () => pageB.evaluate(() => (window as any).__t87Docs?.getPlainText?.() ?? ''), (text) => text.includes('Hello from BlockNote client A'), 15000)
    await pageB.evaluate(() => (window as any).__t87Docs.typeText('Reply from BlockNote client B'))
    const textA = await waitFor('client A receives B block', () => pageA.evaluate(() => (window as any).__t87Docs?.getPlainText?.() ?? ''), (text) => text.includes('Reply from BlockNote client B'))
    const textB = await pageB.evaluate(() => (window as any).__t87Docs.getPlainText())
    assert.ok(textA.includes('Hello from BlockNote client A') && textA.includes('Reply from BlockNote client B'))
    assert.equal(textA, textB)
    const docBlocks = await pageA.evaluate(() => (window as any).__t87Docs.getBlockCount())
    assert.ok(docBlocks >= 2)
    await pageA.screenshot({ path: path.join(shotsDir, 'docs-collab-client-a.png'), fullPage: true })
    await pageA.close()
    await pageB.close()
    log(`docs: two BlockNote clients converged over Hocuspocus/Hono WS; blocks=${docBlocks}`)

    // fresh client after both disconnected -> content loaded from Postgres
    const pageC = await newPage('docC')
    await pageC.goto(docsUrl(owner.token, 'Owner'))
    await waitFor('docs fresh client synced', () => pageC.evaluate(() => Boolean((window as any).__t87Docs?.synced)), Boolean)
    const textC = await waitFor('fresh client loads persisted content', () => pageC.evaluate(() => (window as any).__t87Docs?.getPlainText?.() ?? ''), (text) => text.includes('Hello from BlockNote client A') && text.includes('Reply from BlockNote client B'))
    assert.ok(textC.includes('Hello from BlockNote client A'))
    await pageC.screenshot({ path: path.join(shotsDir, 'docs-reopen-from-postgres.png'), fullPage: true })
    await pageC.close()
    // wait for debounced store to flush
    await waitFor('persisted doc in postgres', async () => {
      const stats = await import('../../apps/server/src/services/collab-doc-service').then((m) => m.getCollabDocPersistenceStats(docFile.id))
      return stats.snapshots + stats.updates > 0
    }, Boolean)
    log('docs: reloaded in fresh browser page after full disconnect (persisted in Postgres)')

    // ================= SHEETS (Univer OSS core + SheetJS CE) =================
    const sheetsUrl = `${webUrl}?view=sheets&fileId=${sheetFile.id}&workspaceId=${wsA}&token=${encodeURIComponent(owner.token)}&user=Owner`
    const pageS = await newPage('sheets')
    await pageS.goto(sheetsUrl)
    await waitFor('univer ready', () => pageS.evaluate(() => Boolean((window as any).__t87Sheets?.ready)), Boolean, 90_000)
    await pageS.evaluate(() => {
      const s = (window as any).__t87Sheets
      s.setCell('A1', '项目')
      s.setCell('B1', '金额')
      s.setCell('A2', '设计')
      s.setCell('B2', 1200.5)
      s.setCell('A3', '开发')
      s.setCell('B3', 8800)
    })
    const version1 = await pageS.evaluate(() => (window as any).__t87Sheets.saveSnapshot())
    assert.equal(version1, 1)
    await sleep(700)
    await pageS.screenshot({ path: path.join(shotsDir, 'sheets-univer-edited.png'), fullPage: true })
    await pageS.reload()
    await waitFor('univer ready after reload', () => pageS.evaluate(() => Boolean((window as any).__t87Sheets?.ready)), Boolean, 90_000)
    const reloadedCell = await pageS.evaluate(() => ({ a2: (window as any).__t87Sheets.getCell('A2'), b2: (window as any).__t87Sheets.getCell('B2'), a3: (window as any).__t87Sheets.getCell('A3') }))
    assert.equal(reloadedCell.a2, '设计')
    assert.equal(reloadedCell.b2, 1200.5)
    assert.equal(reloadedCell.a3, '开发')
    log('sheets: Univer OSS workbook edited, snapshot v1 saved, reloaded from Postgres with values intact')

    // export xlsx from browser (SheetJS CE), verify in Node, round-trip modified xlsx back into Univer
    const b64 = await pageS.evaluate(() => (window as any).__t87Sheets.exportXlsxBase64())
    const exported = importXlsxWithSheetJs(new Uint8Array(Buffer.from(b64, 'base64')))
    assert.equal(exported[0]!.rows[0]![0], '项目')
    assert.equal(exported[0]!.rows[1]![1], 1200.5)
    exported[0]!.rows.push(['测试', 450])
    const modifiedB64 = Buffer.from(exportXlsxWithSheetJs(exported)).toString('base64')
    await pageS.evaluate((data) => (window as any).__t87Sheets.importXlsxBase64(data), modifiedB64)
    const importedCell = await pageS.evaluate(() => ({ a4: (window as any).__t87Sheets.getCell('A4'), b4: (window as any).__t87Sheets.getCell('B4') }))
    assert.equal(importedCell.a4, '测试')
    assert.equal(importedCell.b4, 450)
    const csvOut = await pageS.evaluate(() => (window as any).__t87Sheets.exportCsv())
    assert.ok(csvOut.includes('测试,450'))
    await pageS.evaluate(() => (window as any).__t87Sheets.importCsv('名称,数量\n甲,1\n乙,2'))
    const csvImported = await pageS.evaluate(() => ({ a2: (window as any).__t87Sheets.getCell('A2'), b2: (window as any).__t87Sheets.getCell('B2'), a3: (window as any).__t87Sheets.getCell('A3'), b3: (window as any).__t87Sheets.getCell('B3') }))
    assert.equal(csvImported.a2, '甲')
    assert.equal(csvImported.b2, 1)
    assert.equal(csvImported.a3, '乙')
    assert.equal(csvImported.b3, 2)
    const version2 = await pageS.evaluate(() => (window as any).__t87Sheets.saveSnapshot())
    assert.equal(version2, 2)
    const persistedSnapshot = await loadSheetSnapshot(baseCtxOwner, sheetFile.id)
    assert.equal(persistedSnapshot!.version, 2)
    await pageS.screenshot({ path: path.join(shotsDir, 'sheets-csv-imported.png'), fullPage: true })
    await pageS.close()
    log('sheets: SheetJS CE xlsx export/import + csv export/import round trips verified in browser and persisted (v2)')

    // ================= BASE (UI CRUD + Agent confirmation approval) =================
    const baseUrl = `${webUrl}?view=base&baseId=${baseId}&workspaceId=${wsA}&token=${encodeURIComponent(owner.token)}&agentId=${encodeURIComponent(agentId)}&user=Owner`
    const pageBase = await newPage('base')
    await pageBase.goto(baseUrl)
    await waitFor('base loaded', () => pageBase.locator('[data-testid="base-title"]').count(), (n) => n === 1)
    assert.equal(await pageBase.locator('[data-testid="base-title"]').innerText(), 'T87 浏览器多维表格')
    assert.equal(await pageBase.locator('[data-testid^="record-"]').count(), 1)
    await pageBase.fill('input[name="new-name"]', '界面新增')
    await pageBase.selectOption('select[name="new-status"]', 'Todo')
    await pageBase.fill('input[name="new-score"]', '33')
    await pageBase.click('[data-testid="add-record-btn"]')
    await waitFor('new record row rendered', () => pageBase.evaluate(() => Array.from(document.querySelectorAll('input[name^="row-"][name$="-name"]')).filter((el) => (el as HTMLInputElement).value === '界面新增').length), (n) => n === 1)
    assert.equal(await pageBase.locator('[data-testid^="record-"]').count(), 2)

    // edit score field in UI and save (Agent patch write -> audited, no confirmation)
    await pageBase.evaluate(() => {
      const input = Array.from(document.querySelectorAll('input[name^="row-"][name$="-name"]')).find((el) => (el as HTMLInputElement).value === '界面新增')!
      const row = input.closest('tr')!
      const score = row.querySelector('input[name$="-score"]') as HTMLInputElement
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      nativeSetter.call(score, '45')
      score.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await pageBase.evaluate(() => {
      const input = Array.from(document.querySelectorAll('input[name^="row-"][name$="-name"]')).find((el) => (el as HTMLInputElement).value === '界面新增')!
      ;(input.closest('tr')!.querySelector('button[data-action="save"]') as HTMLButtonElement).click()
    })
    await waitFor('record updated audit row', () => pageBase.locator('[data-testid="audit-list"]').innerText(), (text) => text.includes('record.updated') && text.includes(`agent:${agentId}`))

    // delete as Agent -> confirmation required -> human approves -> retried delete succeeds
    await pageBase.evaluate(() => {
      const input = Array.from(document.querySelectorAll('input[name^="row-"][name$="-name"]')).find((el) => (el as HTMLInputElement).value === '界面新增')!
      ;(input.closest('tr')!.querySelector('button[data-action="delete"]') as HTMLButtonElement).click()
    })
    await waitFor('confirmation box shown', () => pageBase.locator('[data-testid="confirm-box"]').count(), (n) => n === 1)
    assert.equal(await pageBase.locator('[data-testid^="record-"]').count(), 2, 'record must remain before approval')
    await pageBase.screenshot({ path: path.join(shotsDir, 'base-agent-delete-confirmation.png'), fullPage: true })
    await pageBase.click('[data-testid="confirm-approve"]')
    await waitFor('record deleted after approval', () => pageBase.locator('[data-testid="audit-list"]').innerText(), (text) => text.includes('confirmation.approved') && text.includes('record.deleted') && text.includes(`agent:${agentId}`))
    assert.equal(await pageBase.locator('[data-testid^="record-"]').count(), 1)
    await pageBase.screenshot({ path: path.join(shotsDir, 'base-after-approved-delete.png'), fullPage: true })
    await pageBase.close()

    const finalAudit = await listBaseAuditEvents(baseCtxOwner, baseId, 50)
    const actions = finalAudit.map((event) => `${event.actorType}:${event.action}`)
    for (const required of ['agent:record.created', 'agent:record.updated', 'agent:record.delete_requested', 'user:confirmation.approved', 'agent:record.deleted']) {
      assert.ok(actions.includes(required), `audit missing ${required}; got ${actions.join(',')}`)
    }
    log(`base: UI create/update/delete with Agent confirmation approval verified; audit actions = ${actions.slice(-6).reverse().join(', ')}`)

    log('ALL BROWSER E2E CHECKS PASSED')
    fs.writeFileSync(path.join(evidenceDir, 'browser-e2e.log'), `${logLines.join('\n')}\n`, 'utf8')
  } finally {
    await browser.close().catch(() => {})
    await vite.close().catch(() => {})
    await Promise.race([proto.hocuspocus.destroy().catch(() => {}), sleep(1000)])
    ;(proto.server as any).closeAllConnections?.()
    await new Promise<void>((resolve) => proto.server.close(() => resolve()))
    await closePostgres()
  }
}

main().then(() => process.exit(0)).catch((error) => {
  log(`FAILED: ${error instanceof Error ? error.stack || error.message : String(error)}`)
  try { fs.writeFileSync(path.join(evidenceDir, 'browser-e2e.log'), `${logLines.join('\n')}\n`, 'utf8') } catch { /* ignore */ }
  process.exit(1)
})
