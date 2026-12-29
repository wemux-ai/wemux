// Sheet MVP browser check: a service-created Univer snapshot opens in the spike SheetsView.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx spikes/t87-phase0/sheets-mvp-browser.ts
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createViteServer } from 'vite'
import { chromium } from 'playwright-core'
import { closePostgres } from '../../apps/server/src/storage/postgres/db'
import { createSheet, readSheet } from '../../apps/server/src/services/sheet-service'
import { startProtoServer } from './proto-server'
import { createTestUser, createTestWorkspace, newId } from './tests/fixtures'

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
const waitFor = async <T>(label: string, fn: () => T | Promise<T>, isDone: (value: T) => boolean, timeoutMs = 90_000): Promise<T> => {
  const start = Date.now()
  let last: T | undefined
  while (Date.now() - start < timeoutMs) {
    last = await fn()
    if (isDone(last)) return last
    await sleep(200)
  }
  throw new Error(`Timed out waiting for: ${label}; last=${JSON.stringify(last)}`)
}
const CHROME_PATH = process.env.T87_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

async function main() {
  const owner = await createTestUser('sheetmvp_browser_owner')
  const wsA = await createTestWorkspace('sheetmvp_browser_ws', owner.id)
  const agentId = newId('sheetmvp_browser_agent')
  const ownerA = { userId: owner.id, scopeWorkspaceId: wsA }
  const agentA = { userId: owner.id, agentId, scopeWorkspaceId: wsA }
  const created = await createSheet(agentA, {
    title: '浏览器预算表',
    models: [{ name: '预算', rows: [['项目', '金额'], ['设计', 1200.5], ['备注', '你好 😀']] }],
  })
  const fileId = created.file.id
  log(`sheet MVP fixture: fileId=${fileId} version=${created.snapshot.version}`)

  const proto = await startProtoServer({ compactEvery: 20 })
  const webPort = await getFreePort()
  process.env.T87_PROTO_URL = proto.url
  const vite = await createViteServer({
    configFile: path.join(here, 'vite.config.ts'),
    logLevel: 'warn',
    server: { port: webPort, strictPort: true, host: '127.0.0.1' },
  })
  await vite.listen()
  const webUrl = vite.resolvedUrls?.local?.[0] || `http://127.0.0.1:${webPort}/`
  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true, args: ['--no-sandbox'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
    page.setDefaultTimeout(60_000)
    page.on('pageerror', (error) => log(`[page] error: ${error.message}`))
    const target = `${webUrl}?view=sheets&fileId=${fileId}&workspaceId=${wsA}&token=${encodeURIComponent(owner.token)}&user=Owner`
    await page.goto(target)
    const status = await waitFor(
      'univer ready',
      () => page.evaluate(() => ({
        ready: Boolean((window as unknown as { __t87Sheets?: { ready?: boolean } }).__t87Sheets?.ready),
        text: document.querySelector('[data-testid="sheets-status"]')?.textContent ?? '',
      })),
      (value) => value.ready,
    )
    log(`sheet MVP: univer status ${status.text}`)
    const cells = await page.evaluate(() => {
      const api = (window as unknown as { __t87Sheets: { getCell: (a1: string) => unknown } }).__t87Sheets
      return { a1: api.getCell('A1'), b1: api.getCell('B1'), a2: api.getCell('A2'), b2: api.getCell('B2'), a3: api.getCell('A3'), b3: api.getCell('B3') }
    })
    log(`sheet MVP: cells ${JSON.stringify(cells)}`)
    assert.equal(cells.a1, '项目')
    assert.equal(cells.b1, '金额')
    assert.equal(cells.a2, '设计')
    assert.equal(cells.b2, 1200.5)
    assert.equal(cells.a3, '备注')
    assert.equal(cells.b3, '你好 😀')
    await page.screenshot({ path: path.join(shotsDir, 'sheets-mvp-univer.png'), fullPage: true })
    await page.close()

    const persisted = await readSheet(ownerA, fileId)
    assert.equal(persisted.snapshot?.version, 1)
    log('SHEETS MVP BROWSER CHECKS PASSED')
    fs.writeFileSync(path.join(evidenceDir, 'sheets-mvp-browser.log'), `${logLines.join('\n')}\n`, 'utf8')
  } finally {
    await browser.close().catch(() => {})
    await vite.close().catch(() => {})
    await Promise.race([proto.hocuspocus.destroy().catch(() => {}), sleep(1000)])
    ;(proto.server as { closeAllConnections?: () => void }).closeAllConnections?.()
    await new Promise<void>((resolve) => proto.server.close(() => resolve()))
    await closePostgres()
  }
}

main().then(() => process.exit(0)).catch((error) => {
  log(`FAILED: ${error instanceof Error ? error.stack || error.message : String(error)}`)
  try { fs.writeFileSync(path.join(evidenceDir, 'sheets-mvp-browser.log'), `${logLines.join('\n')}\n`, 'utf8') } catch { /* ignore */ }
  process.exit(1)
})
