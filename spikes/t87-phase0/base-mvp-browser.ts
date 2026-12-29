// Base MVP browser check: service-created records render in the spike BaseView, including the agent delete confirmation.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx spikes/t87-phase0/base-mvp-browser.ts
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createViteServer } from 'vite'
import { chromium } from 'playwright-core'
import { closePostgres } from '../../apps/server/src/storage/postgres/db'
import { createBase, createBaseRecord, deleteBaseRecord } from '../../apps/server/src/services/base-service'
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
  const owner = await createTestUser('basemvp_browser_owner')
  const wsA = await createTestWorkspace('basemvp_browser_ws', owner.id)
  const agentId = newId('basemvp_browser_agent')
  const ownerA = { userId: owner.id, scopeWorkspaceId: wsA }
  const agentA = { userId: owner.id, agentId, scopeWorkspaceId: wsA }
  const created = await createBase(ownerA, {
    title: '浏览器任务表',
    fields: [
      { key: 'name', name: '名称', type: 'text', required: true },
      { key: 'amount', name: '金额', type: 'number' },
      { key: 'note', name: '备注', type: 'text' },
    ],
  })
  await createBaseRecord(ownerA, created.base.id, { name: '设计', amount: 1200.5, note: '你好 😀' })
  await createBaseRecord(ownerA, created.base.id, { name: '开发', amount: 8800, note: '进行中' })
  const pendingDelete = await deleteBaseRecord(agentA, created.base.id, (await createBaseRecord(ownerA, created.base.id, { name: '待删', amount: 1, note: '确认前仍在' })).id)
  assert.equal(pendingDelete.status, 'confirmation_required')
  log(`base MVP fixture: baseId=${created.base.id} fileId=${created.file.id}`)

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
    const target = `${webUrl}?view=base&baseId=${created.base.id}&workspaceId=${wsA}&token=${encodeURIComponent(owner.token)}&user=Owner`
    await page.goto(target)
    const title = await waitFor(
      'base grid',
      () => page.locator('[data-testid="base-title"]').innerText().catch(() => ''),
      (value) => value.includes('浏览器任务表'),
    )
    const cells = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="base-table"] tbody tr')]
      return rows.map((row) => [...row.querySelectorAll('input')].map((input) => (input as HTMLInputElement).value))
    })
    log(`base MVP: title=${title} cells=${JSON.stringify(cells)}`)
    const flat = cells.flat().join('\n')
    assert.match(flat, /设计/)
    assert.match(flat, /1200\.5/)
    assert.match(flat, /你好 😀/)
    assert.match(flat, /开发/)
    assert.match(flat, /8800/)
    await page.screenshot({ path: path.join(shotsDir, 'base-mvp-grid.png'), fullPage: true })

    const agentPage = await browser.newPage({ viewport: { width: 1360, height: 900 } })
    agentPage.setDefaultTimeout(60_000)
    const agentTarget = `${webUrl}?view=base&baseId=${created.base.id}&workspaceId=${wsA}&token=${encodeURIComponent(owner.token)}&agentId=${encodeURIComponent(agentId)}&user=Agent`
    await agentPage.goto(agentTarget)
    await waitFor(
      'agent grid',
      () => agentPage.evaluate(() => [...document.querySelectorAll('[data-testid="base-table"] input')].map((input) => (input as HTMLInputElement).value).join('\n')),
      (value) => value.includes('待删'),
    )
    await agentPage.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid="base-table"] tbody tr')]
      const row = rows.find((item) => [...item.querySelectorAll('input')].some((input) => (input as HTMLInputElement).value === '待删'))
      const button = row?.querySelector('button[data-action="delete"]') as HTMLButtonElement | undefined
      button?.click()
    })
    const confirmText = await waitFor(
      'confirm box',
      () => agentPage.locator('[data-testid="confirm-box"]').innerText().catch(() => ''),
      (value) => value.includes('需要确认'),
    )
    log(`base MVP: confirm ${confirmText.slice(0, 80)}`)
    await agentPage.screenshot({ path: path.join(shotsDir, 'base-mvp-confirm.png'), fullPage: false })
    await page.close()
    await agentPage.close()
    log('BASE MVP BROWSER CHECKS PASSED')
    fs.writeFileSync(path.join(evidenceDir, 'base-mvp-browser.log'), `${logLines.join('\n')}\n`, 'utf8')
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
  try { fs.writeFileSync(path.join(evidenceDir, 'base-mvp-browser.log'), `${logLines.join('\n')}\n`, 'utf8') } catch { /* ignore */ }
  process.exit(1)
})
