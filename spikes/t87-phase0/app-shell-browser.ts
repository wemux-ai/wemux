// Formal apps/web smoke: doc, sheet and base pages inside the real shell.
// Starts createApp on 127.0.0.1 only. Does not call startServerBackgroundServices
// (no Feishu, WeChat, Discord, Slack, DingTalk, EasyTier, or the usage reporter)
// and does not listen on 8989.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx spikes/t87-phase0/app-shell-browser.ts
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { createServer as createViteServer } from 'vite'
import { chromium, type Page } from 'playwright-core'
import { closePostgres } from '../../apps/server/src/storage/postgres/db'
import { createApp } from '../../apps/server/src/app'
import { createBase, createBaseRecord, deleteBaseRecord } from '../../apps/server/src/services/base-service'
import { createDoc } from '../../apps/server/src/services/doc-service'
import { createSheet } from '../../apps/server/src/services/sheet-service'
import { createTestUser, createTestWorkspace, newId } from './tests/fixtures'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')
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
const withTimeout = <T>(work: Promise<T>, ms: number, label: string) => new Promise<T>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms)
  work.then((value) => {
    clearTimeout(timer)
    resolve(value)
  }, (error) => {
    clearTimeout(timer)
    reject(error)
  })
})
const waitFor = async <T>(label: string, fn: () => T | Promise<T>, isDone: (value: T) => boolean, timeoutMs = 90_000): Promise<T> => {
  const start = Date.now()
  let last: T | undefined
  while (Date.now() - start < timeoutMs) {
    last = await withTimeout(Promise.resolve(fn()), 8_000, label)
    if (isDone(last)) return last
    await sleep(250)
  }
  throw new Error(`Timed out waiting for: ${label}; last=${JSON.stringify(last)}`)
}
const CHROME_PATH = process.env.T87_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'

const assertIsolatedDatabase = () => {
  const raw = process.env.DATABASE_URL
  if (!raw) throw new Error('DATABASE_URL missing')
  const name = new URL(raw).pathname.replace(/^\//, '')
  if (name !== (process.env.WEMUX_T87_DB || 'wemux_t87')) {
    throw new Error(`Refusing to smoke against database ${name}`)
  }
  log(`database=${name}`)
}

async function main() {
  assertIsolatedDatabase()
  const owner = await createTestUser('shell_owner')
  const wsA = await createTestWorkspace('shell_ws', owner.id)
  const ownerA = { userId: owner.id, scopeWorkspaceId: wsA }
  const agentA = { userId: owner.id, agentId: newId('shell_agent'), scopeWorkspaceId: wsA }
  const doc = await createDoc(ownerA, {
    title: '正式壳周报',
    blocks: [
      { type: 'heading_1', text: '项目周报' },
      { type: 'paragraph', text: '正式壳里的正文' },
    ],
  })
  const sheet = await createSheet(ownerA, {
    title: '正式壳预算表',
    models: [{ name: '预算', rows: [['项目', '金额'], ['设计', 1200.5], ['备注', '你好 😀']] }],
  })
  const base = await createBase(ownerA, {
    title: '正式壳任务表',
    fields: [
      { key: 'name', name: '名称', type: 'text', required: true },
      { key: 'amount', name: '金额', type: 'number' },
      { key: 'note', name: '备注', type: 'text' },
    ],
  })
  await createBaseRecord(ownerA, base.base.id, { name: '设计', amount: 1200.5, note: '你好 😀' })
  await createBaseRecord(ownerA, base.base.id, { name: '开发', amount: 8800, note: '进行中' })
  const pendingRow = await createBaseRecord(ownerA, base.base.id, { name: '待删', amount: 1, note: '确认前仍在' })
  const pending = await deleteBaseRecord(agentA, base.base.id, pendingRow.id)
  assert.equal(pending.status, 'confirmation_required')
  log(`fixtures doc=${doc.file.id} sheet=${sheet.file.id} base=${base.file.id}`)

  const apiPort = await getFreePort()
  if (apiPort === 8989) throw new Error('Refusing to bind the shared control-plane port 8989')
  const { app, webSocket } = await createApp()
  const server = serve({
    fetch: app.fetch,
    hostname: '127.0.0.1',
    port: apiPort,
  })
  webSocket.injectWebSocket(server)
  if (!server.listening) {
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve())
      server.once('error', reject)
    })
  }
  const apiOrigin = `http://127.0.0.1:${apiPort}`
  log(`api ${apiOrigin} (no background integrations)`)
  const me = await fetch(`${apiOrigin}/api/auth/me`, { headers: { Authorization: `Bearer ${owner.token}` } })
  const meBody = await me.text()
  log(`auth me ${me.status} ${meBody.slice(0, 240)}`)
  assert.equal(me.status, 200, meBody.slice(0, 300))

  const webPort = await getFreePort()
  const webOrigin = `http://127.0.0.1:${webPort}`
  // The web client sends API calls to VITE_API_BASE_URL. The dev default is
  // localhost:8989, which is the shared control plane and is not running here.
  process.env.VITE_SERVER_PROXY_TARGET = apiOrigin
  process.env.VITE_API_BASE_URL = apiOrigin
  process.env.VITE_APP_BASE_URL = webOrigin
  process.env.HOST = '127.0.0.1'
  process.env.PORT = String(webPort)
  const vite = await createViteServer({
    configFile: path.join(repoRoot, 'vite.config.ts'),
    logLevel: 'warn',
    server: { port: webPort, strictPort: true, host: '127.0.0.1' },
  })
  await vite.listen()
  log(`web ${webOrigin}`)

  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true, args: ['--no-sandbox'] })
  let active: Page | null = null
  const storedUser = {
    id: owner.id,
    email: `${owner.id}@t87.test`,
    name: 'T87 shell_owner',
    status: 'active',
    onboardingCompletedAt: '2026-12-22T00:00:00.000Z',
  }
  const openPage = async (label: string, urlPath: string) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    page.setDefaultTimeout(90_000)
    let loggedErrors = 0
    page.on('pageerror', (error) => {
      if (loggedErrors < 8) log(`[page:${label}] ${error.message.slice(0, 240)}`)
      loggedErrors += 1
    })
    page.on('console', (msg) => {
      if (msg.type() === 'error' && loggedErrors < 8) log(`[console:${label}] ${msg.text().slice(0, 240)}`)
      if (msg.type() === 'error') loggedErrors += 1
    })
    await page.addInitScript((user) => {
      localStorage.setItem('auth_token', user.token)
      localStorage.setItem('user', JSON.stringify(user.profile))
    }, { token: owner.token, profile: storedUser })
    await page.goto(`${webOrigin}${urlPath}`, { waitUntil: 'domcontentloaded', timeout: 120_000 })
    active = page
    return page
  }
  const snap = async (page: Page, name: string) => {
    await page.screenshot({ path: path.join(shotsDir, name) })
    log(`screenshot ${name}`)
  }
  const bodyText = (page: Page) => page.evaluate(() => document.body?.innerText?.slice(0, 4000) ?? '')

  try {
    const docPage = await openPage('doc', `/doc/${doc.file.id}?workspaceId=${encodeURIComponent(wsA)}`)
    const docText = await waitFor('doc shell', () => bodyText(docPage), (text) => text.includes('正式壳周报') && text.includes('项目周报') && text.includes('正式壳里的正文'))
    log(`doc shell: ${JSON.stringify(docText.slice(0, 240))}`)
    await snap(docPage, 'app-shell-doc.png')
    await docPage.close()

    const sheetPage = await openPage('sheet', `/sheet/${sheet.file.id}?workspaceId=${encodeURIComponent(wsA)}`)
    const sheetText = await waitFor('sheet shell', () => bodyText(sheetPage), (text) => text.includes('正式壳预算表') && text.includes('已保存'))
    log(`sheet shell: ${JSON.stringify(sheetText.slice(0, 240))}`)
    await sleep(800)
    await snap(sheetPage, 'app-shell-sheet.png')
    await sheetPage.close()

    const basePage = await openPage('base', `/base/${base.file.id}?workspaceId=${encodeURIComponent(wsA)}`)
    const baseText = await waitFor(
      'base shell',
      () => bodyText(basePage),
      (text) => text.includes('正式壳任务表') && text.includes('设计') && text.includes('待删') && text.includes('删除记录'),
    )
    log(`base shell: ${JSON.stringify(baseText.slice(0, 240))}`)
    await basePage.locator('[data-testid="base-confirmations"] button', { hasText: '批准' }).click()
    const after = await waitFor(
      'approve keeps the row',
      () => bodyText(basePage),
      (text) => text.includes('尚未改变') && text.includes('待删'),
    )
    log(`base after approve: ${JSON.stringify(after.slice(0, 240))}`)
    await snap(basePage, 'app-shell-base.png')
    await basePage.close()
    log('APP SHELL BROWSER CHECKS PASSED')
    fs.writeFileSync(path.join(evidenceDir, 'app-shell-browser.log'), `${logLines.join('\n')}\n`, 'utf8')
  } catch (error) {
    if (active) await active.screenshot({ path: path.join(shotsDir, 'app-shell-failed.png') }).catch(() => {})
    throw error
  } finally {
    await Promise.race([browser.close().catch(() => {}), sleep(5_000)])
    await Promise.race([vite.close().catch(() => {}), sleep(5_000)])
    ;(server as { closeAllConnections?: () => void }).closeAllConnections?.()
    await Promise.race([
      new Promise<void>((resolve) => server.close(() => resolve())),
      sleep(3_000),
    ])
    await Promise.race([closePostgres().catch(() => {}), sleep(3_000)])
  }
}

main().then(() => process.exit(0)).catch((error) => {
  log(`FAILED: ${error instanceof Error ? error.stack || error.message : String(error)}`)
  try { fs.writeFileSync(path.join(evidenceDir, 'app-shell-browser.log'), `${logLines.join('\n')}\n`, 'utf8') } catch { /* ignore */ }
  process.exit(1)
})
