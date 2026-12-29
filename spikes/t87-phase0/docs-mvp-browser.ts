// Docs MVP browser check: server/Agent-created BlockNote blocks render & live-update in a real BlockNote editor, and browser edits persist.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx spikes/t87-phase0/docs-mvp-browser.ts
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createViteServer } from 'vite'
import { chromium } from 'playwright-core'
import { closePostgres } from '../../apps/server/src/storage/postgres/db'
import { appendDocBlocks, createDoc, exportDoc, readDoc } from '../../apps/server/src/services/doc-service'
import { setSharedCollabDocHocuspocus } from '../../apps/server/src/services/collab-doc-service'
import { startProtoServer } from './proto-server'
import { addTestWorkspaceMember, createTestUser, createTestWorkspace, newId } from './tests/fixtures'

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
  const owner = await createTestUser('docmvp_browser_owner')
  const member = await createTestUser('docmvp_browser_member')
  const wsA = await createTestWorkspace('docmvp_browser_ws', owner.id)
  await addTestWorkspaceMember(wsA, member.id, 'member')
  const agentId = newId('docmvp_browser_agent')
  const ownerA = { userId: owner.id, scopeWorkspaceId: wsA }
  const agentA = { userId: owner.id, agentId, scopeWorkspaceId: wsA }

  // Created via the same service used by MCP doc.create (Agent-authored structured blocks).
  const created = await createDoc(agentA, {
    title: 'Agent 创建的周报',
    blocks: [
      { type: 'heading_1', text: '项目周报' },
      { type: 'paragraph', text: 'Agent 写入的正文段落' },
      { type: 'bullet_list_item', text: '要点一' },
      { type: 'heading_4', text: '四级标题' },
      { type: 'check_list_item', text: '已完成事项', checked: true },
      { type: 'image', text: '示意图', url: 'https://example.com/diagram.png' },
      { type: 'table', text: '', rows: [['名称', '状态'], ['文档', '通过']] },
    ],
  })
  const fileId = created.file.id
  log(`docs MVP fixture: fileId=${fileId}`)

  const proto = await startProtoServer({ compactEvery: 20 })
  setSharedCollabDocHocuspocus(proto.hocuspocus)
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
  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true, args: ['--no-sandbox'] })
  const openPage = async (label: string, userToken: string, user: string) => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
    page.setDefaultTimeout(45_000)
    page.on('pageerror', (error) => log(`[page:${label}] error: ${error.message}`))
    await page.goto(`${webUrl}?view=docs&fileId=${fileId}&workspaceId=${wsA}&token=${encodeURIComponent(userToken)}&user=${encodeURIComponent(user)}`)
    await waitFor(`${label} synced`, () => page.evaluate(() => Boolean((window as any).__t87Docs?.synced)), Boolean)
    return page
  }

  try {
    const page = await openPage('owner', owner.token, 'Owner')
    const initialText = await waitFor(
      'BlockNote renders service-created blocks',
      () => page.evaluate(() => (window as any).__t87Docs?.getPlainText?.() ?? ''),
      (text) => text.includes('项目周报') && text.includes('Agent 写入的正文段落') && text.includes('要点一'),
    )
    log(`docs MVP: BlockNote rendered Agent-created blocks: ${JSON.stringify(initialText)}`)
    const documentJson = await page.evaluate(() => (window as any).__t87Docs?.getDocumentJson?.() ?? '')
    assert.ok(documentJson.includes('"type":"checkListItem"') || documentJson.includes('"type": "checkListItem"'), documentJson.slice(0, 500))
    assert.ok(documentJson.includes('已完成事项'))
    assert.ok(documentJson.includes('"checked":true') || documentJson.includes('"checked": true'))
    assert.ok(documentJson.includes('https://example.com/diagram.png'))
    assert.ok(documentJson.includes('四级标题'))
    assert.ok(documentJson.includes('通过'))
    log('docs MVP: BlockNote kept checklist, heading 4, image and table from server blocks')
    await page.evaluate(() => (window as any).__t87Docs.typeText('Browser 编辑补充'))
    await waitFor('browser edit visible locally', () => page.evaluate(() => (window as any).__t87Docs?.getPlainText?.() ?? ''), (text) => text.includes('Browser 编辑补充'))

    // Agent appends blocks through the same path as MCP while the editor is connected → live update over Hocuspocus.
    const appended = await appendDocBlocks(agentA, fileId, [{ type: 'paragraph', text: 'Agent 实时追加' }])
    assert.ok(appended.plainText.includes('Agent 实时追加'))
    await waitFor('live agent append reaches browser editor', () => page.evaluate(() => (window as any).__t87Docs?.getPlainText?.() ?? ''), (text) => text.includes('Agent 实时追加'))
    await sleep(500)
    await page.screenshot({ path: path.join(shotsDir, 'docs-mvp-blocknote.png'), fullPage: true })
    await page.close()
    log('docs MVP: Agent append_blocks pushed live into connected BlockNote editor')

    // Fresh page reload sees all persisted content.
    const page2 = await openPage('owner-reload', owner.token, 'Owner')
    const reloaded = await waitFor(
      'reloaded editor has all content',
      () => page2.evaluate(() => (window as any).__t87Docs?.getPlainText?.() ?? ''),
      (text) => text.includes('项目周报') && text.includes('Browser 编辑补充') && text.includes('Agent 实时追加'),
    )
    await page2.close()
    log(`docs MVP: reload shows persisted content: ${JSON.stringify(reloaded)}`)

    const finalRead = await readDoc(ownerA, fileId)
    assert.ok(finalRead.content.plainText.includes('Browser 编辑补充'))
    assert.ok(finalRead.content.plainText.includes('Agent 实时追加'))
    const md = await exportDoc(ownerA, fileId, 'md')
    assert.ok(md.content.startsWith('# 项目周报'))
    assert.ok(md.content.includes('- 要点一'))
    assert.ok(md.content.includes('Agent 实时追加'))
    log(`docs MVP: export markdown:\n${md.content}`)
    log('DOCS MVP BROWSER CHECKS PASSED')
    fs.writeFileSync(path.join(evidenceDir, 'docs-mvp-browser.log'), `${logLines.join('\n')}\n`, 'utf8')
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
  try { fs.writeFileSync(path.join(evidenceDir, 'docs-mvp-browser.log'), `${logLines.join('\n')}\n`, 'utf8') } catch { /* ignore */ }
  process.exit(1)
})
