// UI polish browser verification for T-87 docs/sheets/base (formal apps/web shell, isolated wemux_t87).
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx spikes/t87-phase0/ui-polish-browser.ts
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
const waitFor = async <T>(label: string, fn: () => T | Promise<T>, isDone: (value: T) => boolean, timeoutMs = 60_000): Promise<T> => {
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
  const owner = await createTestUser('polish_owner')
  const wsA = await createTestWorkspace('polish_ws', owner.id)
  const ownerA = { userId: owner.id, scopeWorkspaceId: wsA }
  const agentA = { userId: owner.id, agentId: newId('polish_agent'), scopeWorkspaceId: wsA }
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
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: apiPort })
  webSocket.injectWebSocket(server)
  if (!server.listening) {
    await new Promise<void>((resolve, reject) => {
      server.once('listening', () => resolve())
      server.once('error', reject)
    })
  }
  const apiOrigin = `http://127.0.0.1:${apiPort}`
  log(`api ${apiOrigin} (no background integrations)`)

  const webPort = await getFreePort()
  const webOrigin = `http://127.0.0.1:${webPort}`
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
  const storedUser = {
    id: owner.id,
    email: `${owner.id}@t87.test`,
    name: 'T87 Polish Owner',
    status: 'active',
    onboardingCompletedAt: '2026-12-22T00:00:00.000Z',
  }
  const pageErrors: string[] = []
  const openPage = async (label: string, urlPath: string, viewport = { width: 1440, height: 1000 }) => {
    const page = await browser.newPage({ viewport })
    page.setDefaultTimeout(60_000)
    page.on('pageerror', (error) => {
      pageErrors.push(`${label}: ${error.message}`)
      log(`[page:${label}] ${error.message.slice(0, 240)}`)
    })
    await page.addInitScript((user) => {
      localStorage.setItem('auth_token', user.token)
      localStorage.setItem('user', JSON.stringify(user.profile))
      localStorage.setItem('vibemux.collaboration-workspace-id', user.workspaceId)
    }, { token: owner.token, profile: storedUser, workspaceId: wsA })
    await page.goto(`${webOrigin}${urlPath}`, { waitUntil: 'domcontentloaded', timeout: 120_000 })
    return page
  }
  const snap = async (page: Page, name: string) => {
    await page.screenshot({ path: path.join(shotsDir, name) })
    log(`screenshot ${name}`)
  }
  const bodyText = (page: Page) => page.evaluate(() => document.body?.innerText ?? '')

  try {
    // ---------- Drive: 1440, 1280, 1920 layout ----------
    const drivePage = await openPage('drive', '/drive')
    await waitFor('drive home', () => bodyText(drivePage), (text) => text.includes('正式壳周报') && text.includes('正式壳预算表') && text.includes('正式壳任务表'))
    await sleep(400)
    const driveText = await bodyText(drivePage)
    assert.ok(driveText.includes('文档') && driveText.includes('表格') && driveText.includes('多维表格'), 'drive rows show object type labels')
    assert.ok(!driveText.includes('Driver 云盘'))
    const measureDriveHeader = async (page: Page) => page.evaluate(() => {
      const header = document.querySelector('[data-testid="drive-new"]')?.closest('div.flex')?.parentElement as HTMLElement | null
      const newButton = document.querySelector('[data-testid="drive-new"]') as HTMLElement | null
      const rect = newButton?.getBoundingClientRect()
      return {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        newRight: rect?.right ?? 0,
        newHeight: rect?.height ?? 0,
        headerHeight: header?.getBoundingClientRect().height ?? 0,
      }
    })
    for (const width of [1440, 1280, 1920]) {
      await drivePage.setViewportSize({ width, height: 1000 })
      await sleep(250)
      const layout = await measureDriveHeader(drivePage)
      log(`drive layout @${width}: ${JSON.stringify(layout)}`)
      assert.ok(layout.scrollWidth <= layout.innerWidth + 1, `drive ${width}: no horizontal overflow`)
      assert.ok(layout.newRight <= layout.innerWidth && layout.newRight > 0, `drive ${width}: new button visible`)
      assert.ok(layout.newHeight <= 36, `drive ${width}: new button is single-line`)
      assert.ok(layout.headerHeight <= 56, `drive ${width}: header is single row`)
    }
    await drivePage.setViewportSize({ width: 1440, height: 1000 })
    await sleep(300)
    await snap(drivePage, 'polish-drive.png')
    await drivePage.locator('[data-testid="drive-new"]').click()
    await waitFor('drive new menu', () => bodyText(drivePage), (text) => text.includes('新建文档') && text.includes('新建表格') && text.includes('新建多维表格'))
    await snap(drivePage, 'polish-drive-new-menu.png')
    await drivePage.keyboard.press('Escape')

    // unified approval center (aggregates doc/sheet/base pending confirmations)
    assert.ok(await drivePage.locator('[data-testid="drive-approvals"]').count() === 1, 'drive has approval center entry')
    const approvalBadgeText = await drivePage.locator('[data-testid="drive-approvals"]').innerText()
    assert.ok(approvalBadgeText.includes('待确认') && approvalBadgeText.includes('1'), 'approval center shows pending count')
    await drivePage.locator('[data-testid="drive-approvals"]').click()
    await waitFor('approval center dialog', () => bodyText(drivePage), (text) => text.includes('集中处理文档') && text.includes('正式壳任务表') && text.includes('删除记录'))
    await snap(drivePage, 'polish-approval-center.png')
    await drivePage.keyboard.press('Escape')
    await sleep(250)
    await drivePage.close()

    // new document from template
    const templatePage = await openPage('template', '/drive')
    await waitFor('template drive', () => bodyText(templatePage), (text) => text.includes('正式壳周报'))
    await templatePage.locator('[data-testid="drive-new"]').click()
    await templatePage.locator('[role="menuitem"]', { hasText: '新建文档' }).click()
    await templatePage.locator('input[placeholder="文档标题"]').fill('模板周报')
    await templatePage.locator('[data-testid="doc-template-weekly"]').click()
    await templatePage.locator('button', { hasText: '创建并打开' }).click()
    await waitFor('template doc created', () => bodyText(templatePage), (text) => text.includes('模板周报') && text.includes('本周进展') && text.includes('下周计划') && text.includes('风险与需要支持'))
    await snap(templatePage, 'polish-doc-template.png')
    await templatePage.close()

    // ---------- Doc ----------
    const docPage = await openPage('doc', `/doc/${doc.file.id}?workspaceId=${encodeURIComponent(wsA)}`)
    await waitFor('doc loaded', () => bodyText(docPage), (text) => text.includes('正式壳周报') && text.includes('项目周报') && text.includes('已保存'))
    const docLayout = await docPage.evaluate(() => {
      const topbar = document.querySelector('[data-testid="editor-topbar"]') as HTMLElement | null
      const canvas = document.querySelector('.bn-container')?.closest('div.overflow-auto') as HTMLElement | null
      const rect = canvas?.getBoundingClientRect()
      return { topbarHeight: topbar?.getBoundingClientRect().height ?? 0, canvasHeight: rect?.height ?? 0, canvasWidth: rect?.width ?? 0, innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, innerHeight: window.innerHeight }
    })
    log(`doc layout: ${JSON.stringify(docLayout)}`)
    assert.ok(docLayout.topbarHeight > 0 && docLayout.topbarHeight <= 52, 'doc topbar height')
    assert.ok(docLayout.canvasHeight >= 700, `doc canvas fills viewport height (got ${docLayout.canvasHeight})`)
    assert.ok(docLayout.scrollWidth <= docLayout.innerWidth + 1, 'doc no horizontal overflow')
    const docText = await bodyText(docPage)
    assert.ok(!docText.includes('seq'), 'doc does not expose raw seq')
    assert.ok(docText.includes('云盘') && !docText.includes('← Drive'), 'doc uses unified cloud label')

    // inline rename
    await docPage.locator('[data-testid="editor-title"]').click()
    const titleInput = docPage.locator('input[data-testid="editor-title"]')
    await titleInput.waitFor({ state: 'visible' })
    await titleInput.fill('正式壳周报（改）')
    await titleInput.press('Enter')
    await waitFor('doc renamed', () => bodyText(docPage), (text) => text.includes('正式壳周报（改）'))
    await docPage.reload({ waitUntil: 'domcontentloaded' })
    await waitFor('doc rename persisted', () => bodyText(docPage), (text) => text.includes('正式壳周报（改）') && text.includes('项目周报'))

    // version panel + save current version
    await docPage.locator('button', { hasText: '版本' }).first().click()
    await docPage.locator('[data-testid="doc-versions-panel"]').waitFor({ state: 'visible' })
    await docPage.locator('button', { hasText: '保存当前版本' }).click()
    await waitFor('doc version saved', () => bodyText(docPage), (text) => text.includes('已保存版本 v'))
    await snap(docPage, 'polish-doc-versions.png')
    // version preview before restore
    await docPage.locator('[data-testid="doc-versions-panel"] button', { hasText: '预览' }).first().click()
    await waitFor('doc version preview', () => bodyText(docPage), (text) => text.includes('版本 v1 预览') && text.includes('项目周报') && text.includes('正式壳里的正文'))
    await snap(docPage, 'polish-doc-version-preview.png')
    await docPage.locator('[data-testid="doc-versions-panel"] button', { hasText: '返回版本列表' }).click()
    // outline + word count
    await docPage.locator('button', { hasText: '大纲' }).first().click()
    await docPage.locator('[data-testid="doc-outline-panel"]').waitFor({ state: 'visible' })
    const outlineText = await docPage.locator('[data-testid="doc-outline-panel"]').innerText()
    assert.ok(outlineText.includes('项目周报') && /全文约\s*\d+\s*字/.test(outlineText), 'outline panel lists headings and word count')
    await snap(docPage, 'polish-doc-outline.png')
    // audit panel
    await docPage.locator('button', { hasText: '活动' }).first().click()
    await docPage.locator('[data-testid="doc-audit-panel"]').waitFor({ state: 'visible' })
    const docAuditText = await docPage.locator('[data-testid="doc-audit-panel"]').innerText()
    assert.ok(docAuditText.includes('创建文档'), 'doc audit uses Chinese labels')
    assert.ok(!docAuditText.includes('doc.created'), 'doc audit hides raw action codes')
    await snap(docPage, 'polish-doc-activity.png')
    // share dialog
    await docPage.locator('[data-testid="editor-share"]').click()
    await waitFor('doc permission dialog', () => bodyText(docPage), (text) => text.includes('权限设置'))
    await snap(docPage, 'polish-doc-share.png')
    await docPage.keyboard.press('Escape')
    await sleep(300)
    await docPage.close()

    // ---------- Sheet ----------
    const sheetPage = await openPage('sheet', `/sheet/${sheet.file.id}?workspaceId=${encodeURIComponent(wsA)}`)
    await waitFor('sheet loaded', () => bodyText(sheetPage), (text) => text.includes('正式壳预算表') && text.includes('已保存 · v1'))
    const sheetTextBefore = await bodyText(sheetPage)
    assert.ok(!sheetTextBefore.includes('编辑器已就绪'), 'sheet removes dev status copy')
    assert.ok(!sheetTextBefore.includes('Start') && !sheetTextBefore.includes('Formulas'), 'sheet UI is localized (no Start/Formulas in chrome)')
    const sheetLayout = await sheetPage.evaluate(() => {
      const topbar = document.querySelector('[data-testid="editor-topbar"]') as HTMLElement | null
      const container = document.querySelector('[data-testid="sheet-univer"]') as HTMLElement | null
      const rect = container?.getBoundingClientRect()
      return { topbarHeight: topbar?.getBoundingClientRect().height ?? 0, containerHeight: rect?.height ?? 0, containerWidth: rect?.width ?? 0, innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, innerHeight: window.innerHeight }
    })
    log(`sheet layout: ${JSON.stringify(sheetLayout)}`)
    assert.ok(sheetLayout.containerHeight >= 750, `sheet canvas fills height (got ${sheetLayout.containerHeight})`)
    assert.ok(sheetLayout.scrollWidth <= sheetLayout.innerWidth + 1, 'sheet no horizontal overflow')
    await sleep(2800)
    const sheetIdleText = await bodyText(sheetPage)
    assert.ok(sheetIdleText.includes('已保存 · v1'), 'merely opening / focusing the sheet does not mark it dirty or auto-save')
    await sheetPage.screenshot({ path: path.join(shotsDir, 'polish-sheet.png') })
    // version panel (no overlay over topbar)
    await sheetPage.locator('button', { hasText: '版本' }).first().click()
    await sheetPage.locator('[data-testid="sheet-versions"]').waitFor({ state: 'visible' })
    await snap(sheetPage, 'polish-sheet-versions.png')
    await sheetPage.locator('[data-testid="sheet-versions"] button', { hasText: '预览' }).first().click()
    await waitFor('sheet version preview', () => bodyText(sheetPage), (text) => text.includes('版本 v1 预览') && text.includes('项目') && text.includes('1200.5'))
    await snap(sheetPage, 'polish-sheet-version-preview.png')
    await sheetPage.locator('[data-testid="sheet-versions"] button', { hasText: '返回版本列表' }).click()
    await sheetPage.locator('[data-testid="sheet-versions"] button[aria-label^="关闭"]').click()

    // edit a cell via keyboard: click A1 then move to B2 and type, expect auto-save to v2
    const gridBox = await sheetPage.locator('[data-testid="sheet-univer"]').boundingBox()
    assert.ok(gridBox)
    await sheetPage.mouse.click(gridBox.x + 90, gridBox.y + 160)
    await sleep(250)
    await sheetPage.keyboard.press('ArrowRight')
    await sheetPage.keyboard.press('ArrowDown')
    await sheetPage.keyboard.type('777')
    await sheetPage.keyboard.press('Enter')
    let autoSaved = false
    try {
      await waitFor('sheet auto-save', () => bodyText(sheetPage), (text) => /已保存 · v[2-9]/.test(text), 20_000)
      autoSaved = true
    } catch {
      autoSaved = false
    }
    log(`sheet auto-save observed: ${autoSaved}`)
    assert.ok(autoSaved, 'sheet auto-save creates a new version after editing')
    await snap(sheetPage, 'polish-sheet-autosaved.png')
    await sheetPage.close()

    // ---------- Base ----------
    const basePage = await openPage('base', `/base/${base.file.id}?workspaceId=${encodeURIComponent(wsA)}`)
    await waitFor('base loaded', () => bodyText(basePage), (text) => text.includes('正式壳任务表') && text.includes('设计') && text.includes('待删') && text.includes('删除记录'))
    const baseInitial = await bodyText(basePage)
    assert.ok(!baseInitial.includes('字段 key'), 'base hides raw field key input')
    assert.ok(!baseInitial.includes('导入只追加记录'), 'base removes permanent rule paragraph')
    await snap(basePage, 'polish-base-initial.png')

    // approve agent delete request: row still there, neutral notice
    await basePage.locator('[data-testid="base-confirmations"] button', { hasText: '批准' }).click()
    await waitFor('base approved', () => bodyText(basePage), (text) => text.includes('尚未改变') && text.includes('待删'))
    await snap(basePage, 'polish-base-approved.png')

    // edit existing cell (设计 -> 设计改), persists across reload
    const designCell = basePage.locator('[data-testid="base-grid"] button', { hasText: /^设计$/ }).first()
    await designCell.click()
    const cellInput = basePage.locator('[data-testid="base-grid"] input[aria-label="名称"]').first()
    await cellInput.fill('设计改')
    await cellInput.press('Enter')
    await waitFor('base cell edited', () => bodyText(basePage), (text) => text.includes('设计改'))
    await basePage.reload({ waitUntil: 'domcontentloaded' })
    await waitFor('base cell persisted', () => bodyText(basePage), (text) => text.includes('设计改') && text.includes('待删'))
    log('base cell edit persisted after reload')

    // record detail panel: edit 备注, close, verify table updated
    const designRow = basePage.locator('[data-testid="base-grid"] tbody tr').filter({ hasText: '设计改' }).first()
    await designRow.hover()
    await designRow.locator('button', { hasText: '详情' }).click()
    await basePage.locator('[data-testid="base-record-detail"]').waitFor({ state: 'visible' })
    const detailNote = basePage.locator('[data-testid="base-record-detail"] input[aria-label="详情 备注"]')
    await detailNote.fill('详情修改')
    await detailNote.press('Enter')
    await waitFor('base detail saved to grid', () => basePage.locator('[data-testid="base-grid"]').innerText(), (text) => text.includes('详情修改'))
    await snap(basePage, 'polish-base-record-detail.png')
    await basePage.locator('[data-testid="base-record-detail"] button[aria-label^="关闭"]').click()
    log('base record detail edit saved')

    // add field (name only, auto key)
    await basePage.locator('button', { hasText: '添加字段' }).first().click()
    await basePage.locator('input[placeholder="字段名称"]').fill('状态')
    await basePage.locator('[data-testid="base-field-panel"] button', { hasText: /^添加$/ }).click()
    await waitFor('base field added', () => bodyText(basePage), (text) => text.includes('状态'))
    log('base field added with auto key')

    // rename field 状态 -> 进度 then delete it (confirm dialog accepted)
    await basePage.locator('[data-testid="base-grid"] thead button', { hasText: /^状态$/ }).click()
    await basePage.locator('[data-testid="base-field-panel"]')
    await basePage.locator('input[placeholder="字段名称"]').fill('进度')
    await basePage.locator('[data-testid="base-field-panel"] button', { hasText: /^保存$/ }).click()
    await waitFor('base field renamed', () => basePage.locator('[data-testid="base-grid"] thead').innerText(), (text) => text.includes('进度') && !text.includes('状态'))
    await basePage.locator('[data-testid="base-grid"] thead button', { hasText: /^进度$/ }).click()
    basePage.once('dialog', (dialog) => { void dialog.accept() })
    await basePage.locator('[data-testid="base-field-panel"] button', { hasText: '删除字段' }).click()
    await waitFor('base field deleted', () => basePage.locator('[data-testid="base-grid"] thead').innerText(), (text) => !text.includes('进度'))
    log('base field rename/delete works')

    // add record
    const addRowInputs = basePage.locator('[data-testid="base-grid"] tbody tr').first().locator('input')
    await addRowInputs.nth(0).fill('测试记录')
    await basePage.locator('button', { hasText: /^新增$/ }).click()
    await waitFor('base record added', () => bodyText(basePage), (text) => text.includes('测试记录'))
    log('base record added')

    // type-specific editor: checkbox field toggles on click
    await basePage.locator('button', { hasText: '添加字段' }).first().click()
    await basePage.locator('input[placeholder="字段名称"]').fill('完成')
    await basePage.locator('[data-testid="base-field-panel"] select').selectOption({ label: '勾选' })
    await basePage.locator('[data-testid="base-field-panel"] button', { hasText: /^添加$/ }).click()
    await waitFor('checkbox field added', () => basePage.locator('[data-testid="base-grid"] thead').innerText(), (text) => text.includes('完成'))
    const designRowForToggle = basePage.locator('[data-testid="base-grid"] tbody tr').filter({ hasText: '设计改' }).first()
    await designRowForToggle.locator('button', { hasText: /^否$/ }).click()
    await waitFor('checkbox toggled', () => designRowForToggle.innerText(), (text) => text.includes('是') && !text.includes('否'))
    log('base checkbox cell toggle works')

    // CSV import mapping wizard: map 名字 -> 名称, auto map 金额, skip 说明
    await basePage.locator('input[type="file"]').first().setInputFiles({
      name: '导入.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('名字,金额,说明\n导入一,10,来自CSV\n导入二,20,第二行\n', 'utf8'),
    })
    await waitFor('import wizard', () => bodyText(basePage), (text) => text.includes('导入 CSV') && text.includes('名字') && text.includes('导入 2 行'))
    await basePage.locator('select[aria-label="CSV 列 名字 对应字段"]').selectOption({ label: '名称（文本）' })
    await snap(basePage, 'polish-base-import-wizard.png')
    await basePage.locator('button', { hasText: '导入 2 行' }).click()
    await waitFor('csv mapped import done', () => bodyText(basePage), (text) => text.includes('导入一') && text.includes('导入二'))
    await snap(basePage, 'polish-base-imported.png')
    log('base CSV mapping wizard imported rows')

    // multi-condition filter: 名称 等于 设计改 AND 备注 包含 详情
    await basePage.locator('button', { hasText: /^筛选/ }).first().click()
    const filterPanel = basePage.locator('[data-testid="base-filter-panel"]')
    const fieldSelects = filterPanel.locator('select').filter({ has: basePage.locator('option', { hasText: /^名称$/ }) })
    await fieldSelects.first().selectOption({ label: '名称' })
    await filterPanel.locator('input[placeholder="筛选值"]').first().fill('设计改')
    await filterPanel.locator('button', { hasText: '添加条件' }).click()
    await fieldSelects.nth(1).selectOption({ label: '备注' })
    await filterPanel.locator('select').filter({ has: basePage.locator('option', { hasText: /^包含$/ }) }).nth(1).selectOption({ label: '包含' })
    await filterPanel.locator('input[placeholder="筛选值"]').nth(1).fill('详情')
    await filterPanel.locator('button', { hasText: /^应用$/ }).click()
    await waitFor('base multi-filter applied', () => basePage.locator('[data-testid="base-grid"] tbody tr').allInnerTexts(), (rows) => rows.join('\n').includes('设计改') && !rows.join('\n').includes('开发') && !rows.join('\n').includes('测试记录'))
    log('base multi-condition filter works')

    // save current filtered view
    await basePage.locator('button', { hasText: '保存为视图' }).first().click()
    const saveViewPanel = basePage.locator('[data-testid="base-save-view-panel"]')
    await saveViewPanel.locator('input[placeholder="视图名称"]').fill('仅设计')
    await saveViewPanel.locator('button', { hasText: /^保存$/ }).click()
    await waitFor('base view saved', () => bodyText(basePage), (text) => text.includes('已保存视图「仅设计」'))
    await waitFor('base view selected', () => basePage.locator('[data-testid="base-grid"] tbody tr').allInnerTexts(), (rows) => rows.join('\n').includes('设计改') && !rows.join('\n').includes('开发'))
    const viewOptions = await basePage.locator('select[title="视图"] option').allInnerTexts()
    assert.ok(viewOptions.includes('仅设计'), 'saved view appears in view dropdown')
    await snap(basePage, 'polish-base-saved-view.png')
    await basePage.locator('select[title="视图"]').selectOption({ label: '全部记录' })
    await waitFor('base view reset', () => bodyText(basePage), (text) => text.includes('开发') && text.includes('测试记录'))
    log('base save view works')

    // single filter apply/clear still works
    await basePage.locator('button', { hasText: /^筛选/ }).first().click()
    await basePage.locator('[data-testid="base-filter-panel"] select').filter({ has: basePage.locator('option', { hasText: /^名称$/ }) }).first().selectOption({ label: '名称' })
    await basePage.locator('[data-testid="base-filter-panel"] input[placeholder="筛选值"]').first().fill('设计改')
    await basePage.locator('[data-testid="base-filter-panel"] button', { hasText: /^应用$/ }).click()
    await waitFor('base filtered', () => basePage.locator('[data-testid="base-grid"] tbody tr').allInnerTexts(), (rows) => rows.join('\n').includes('设计改') && !rows.join('\n').includes('开发'))
    await basePage.locator('button[aria-label="清除筛选"]').click()
    await waitFor('base filter cleared', () => bodyText(basePage), (text) => text.includes('开发') && text.includes('测试记录'))
    log('base filter apply/clear works')

    // audit panel in Chinese
    await basePage.locator('button', { hasText: '活动' }).first().click()
    await basePage.locator('[data-testid="base-audit-panel"]').waitFor({ state: 'visible' })
    const baseAuditText = await basePage.locator('[data-testid="base-audit-panel"]').innerText()
    assert.ok(baseAuditText.includes('修改记录') && baseAuditText.includes('新增记录') && baseAuditText.includes('修改字段') && baseAuditText.includes('删除字段') && baseAuditText.includes('创建视图'), 'base audit uses Chinese labels')
    assert.ok(!baseAuditText.includes('record.updated') && !baseAuditText.includes('field.updated'), 'base audit hides raw action codes')
    await snap(basePage, 'polish-base-activity.png')
    await basePage.close()

    fs.writeFileSync(path.join(evidenceDir, 'ui-polish-browser.log'), `${logLines.join('\n')}\n`, 'utf8')
    log(`APP UI POLISH CHECKS PASSED (pageErrors=${pageErrors.length})`)
  } catch (error) {
    try { fs.writeFileSync(path.join(evidenceDir, 'ui-polish-browser-failed.log'), `${logLines.join('\n')}\n${error instanceof Error ? error.stack : String(error)}\n`, 'utf8') } catch { /* ignore */ }
    throw error
  } finally {
    await Promise.race([browser.close().catch(() => {}), sleep(5_000)])
    await Promise.race([vite.close().catch(() => {}), sleep(5_000)])
    ;(server as { closeAllConnections?: () => void }).closeAllConnections?.()
    await Promise.race([new Promise<void>((resolve) => server.close(() => resolve())), sleep(3_000)])
    await Promise.race([closePostgres().catch(() => {}), sleep(3_000)])
  }
}

main().then(() => process.exit(0)).catch((error) => {
  log(`FAILED: ${error instanceof Error ? error.stack || error.message : String(error)}`)
  process.exit(1)
})
