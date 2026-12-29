import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { getSidebarRailLayout } from './app-sidebar-rail-layout'

const readSource = (relativePath: string) => readFileSync(new URL(relativePath, import.meta.url), 'utf8')

test('collapsed Mac rail is 52px wide with 36px targets on a 40px rhythm and 20px/1.75 icons; web desktop stays 64px', () => {
  const mac = getSidebarRailLayout(true)
  assert.equal(mac.widthPx, 52)
  assert.equal(mac.targetPx, 36)
  assert.equal(mac.gapPx, 4)
  assert.equal(mac.rhythmPx, 40)
  assert.equal(mac.asideClassName, 'w-[52px] min-w-[52px] max-w-[52px]')
  assert.equal(mac.panelClassName, 'pb-2')
  assert.equal(mac.targetSizeClassName, 'h-9 w-9')
  assert.equal(mac.clusterClassName, 'gap-1')
  assert.equal(mac.scrollListClassName, 'gap-1 pb-2 pt-3')
  assert.equal(mac.footerClassName, 'gap-0.5')
  assert.equal(mac.iconSize, 20)
  assert.equal(mac.iconStrokeWidth, 1.75)
  assert.equal(mac.iconClassName, 'size-5')
  assert.equal(mac.botIconSize, 22)
  assert.equal(mac.botIconClassName, 'size-[22px]')

  const web = getSidebarRailLayout(false)
  assert.equal(web.widthPx, 64)
  assert.equal(web.targetPx, 40)
  assert.equal(web.rhythmPx, 48)
  assert.equal(web.asideClassName, 'w-16 min-w-16 max-w-16')
  assert.equal(web.targetSizeClassName, 'h-10 w-10')
  assert.equal(web.iconSize, 20)
  assert.equal(web.iconStrokeWidth, 1.75)
})

test('rail column: Bot entry first, then workspace identity tile, then scrollable new-task/nav/More, then grouped tools dock with the avatar last', () => {
  const railSource = readSource('./app-sidebar-rail.tsx')
  const botIndex = railSource.indexOf('data-testid="sidebar-rail-bot-entry"')
  const workspaceIndex = railSource.indexOf('<AppSidebarWorkspaceSwitcher')
  const scrollIndex = railSource.indexOf('<ScrollArea')
  const newTaskIndex = railSource.indexOf('testId="sidebar-rail-new-task"')
  const workItemsIndex = railSource.indexOf('{workItems.map((item) => (')
  const moreIndex = railSource.indexOf('<SidebarRailMoreMenu')
  const footerIndex = railSource.indexOf('data-testid="sidebar-rail-footer"')
  const searchIndex = railSource.indexOf('testId="sidebar-rail-search"')
  const expandIndex = railSource.indexOf('testId="sidebar-rail-expand"')
  const helpIndex = railSource.indexOf('<SidebarHelpMenu')
  const userIndex = railSource.indexOf('<UserMenuPopover')

  assert.ok(botIndex > 0)
  assert.ok(botIndex < workspaceIndex)
  assert.ok(workspaceIndex < scrollIndex)
  assert.ok(scrollIndex < newTaskIndex)
  assert.ok(newTaskIndex < workItemsIndex)
  assert.ok(workItemsIndex < moreIndex)
  assert.ok(moreIndex < footerIndex)
  assert.ok(footerIndex < searchIndex)
  assert.ok(searchIndex < expandIndex)
  assert.ok(expandIndex < helpIndex)
  assert.ok(helpIndex < userIndex)
  assert.match(railSource, /to=\{"\/agents" as never\}/)
  assert.match(railSource, /<ScrollArea className="w-full min-h-0 flex-1" data-testid="sidebar-rail-scroll">/)
  assert.match(railSource, /railCompact=\{isMacNative\}/)
  assert.match(railSource, /role="group"[\s\S]{0,220}data-testid="sidebar-rail-footer"/)
  assert.equal((railSource.match(/data-testid="sidebar-rail-account-divider"/g) ?? []).length, 1)
})

test('rail removes the chopped separators: no bare Separator/border lines between identity, actions and footer', () => {
  const railSource = readSource('./app-sidebar-rail.tsx')
  assert.equal(railSource.includes('<Separator'), false)
  assert.equal(railSource.includes('border-b border-white'), false)
  assert.equal(railSource.includes('border-t border-zinc-900'), false)
  assert.equal(railSource.includes('bg-zinc-900" />'), false)
  // The single divider left is the tiny in-dock hairline between tools and the account avatar.
  const dividerCount = (railSource.match(/<div aria-hidden="true"/g) ?? []).length
  assert.equal(dividerCount >= 1, true)
})

test('idle rail controls are transparent; only the current destination gets the selected surface', () => {
  const railSource = readSource('./app-sidebar-rail.tsx')
  const idleMatch = railSource.match(/const railIdleClassName = '([^']+)'/)
  assert.ok(idleMatch)
  const idle = idleMatch[1]
  assert.match(idle, /^text-zinc-400 /)
  assert.equal(/(^|\s)bg-white\//.test(idle), false, 'idle controls must not carry a permanent background')
  assert.equal(/(^|\s)border-white/.test(idle), false, 'idle controls must not carry a white border')
  assert.match(idle, /hover:bg-white\/\[0\.07\]/)
  assert.match(idle, /hover:text-zinc-100/)

  const activeMatch = railSource.match(/const railActiveClassName = '([^']+)'/)
  assert.ok(activeMatch)
  assert.match(activeMatch[1], /bg-white\/\[0\.1\]/)
  assert.match(activeMatch[1], /text-zinc-50/)

  // Bot entry mirrors the ordinary nav states instead of a permanently lit tile.
  const botBlock = railSource.slice(railSource.indexOf('data-testid="sidebar-rail-bot-entry"'), railSource.indexOf('<AppSidebarWorkspaceSwitcher'))
  assert.match(botBlock, /botEntryActive \? railActiveClassName : railIdleClassName/)
  assert.equal(botBlock.includes('bg-white/[0.06]'), false)
  assert.equal(botBlock.includes('border border-white'), false)
  assert.match(railSource, /isActive \? railActiveClassName : railIdleClassName/)
  assert.match(railSource, /hasActiveItem \? railActiveClassName : railIdleClassName/)
  assert.match(railSource, /aria-current=\{isActive \? 'page' : undefined\}/)
  assert.match(railSource, /aria-current=\{botEntryActive \? 'page' : undefined\}/)
})

test('rail route helpers keep Dashboard on "/" and scope Bot entry to the Bots hub and Bot chat', async () => {
  const { isSidebarRailBotEntryActive, isSidebarRailRouteActive } = await import('./app-sidebar-rail-route')
  assert.equal(isSidebarRailRouteActive('/', '/dashboard'), true)
  assert.equal(isSidebarRailRouteActive('/dashboard', '/dashboard'), true)
  assert.equal(isSidebarRailRouteActive('/dashboards', '/dashboard'), false)
  assert.equal(isSidebarRailBotEntryActive('/agents'), true)
  assert.equal(isSidebarRailBotEntryActive('/agents/agent-1'), true)
  assert.equal(isSidebarRailBotEntryActive('/chat'), true)
  assert.equal(isSidebarRailBotEntryActive('/dashboard'), false)
})

test('low-frequency destinations move into a keyboard-ready More menu, while new-task/expand/search/help stay direct controls with tooltips', () => {
  const railSource = readSource('./app-sidebar-rail.tsx')
  assert.match(railSource, /function SidebarRailMoreMenu/)
  assert.match(railSource, /data-testid="sidebar-rail-more"/)
  assert.match(railSource, /aria-label=\{label\}/)
  assert.match(railSource, /title=\{label\}/)
  assert.match(railSource, /<DropdownMenuContent[\s\S]{0,160}side="right"/)
  assert.match(railSource, /items\.map\(\(item\) => \{/)
  assert.match(railSource, /key=\{`rail-more:\$\{item\.path\}`\}/)
  assert.match(railSource, /data-testid=\{`sidebar-rail-more-link-\$\{item\.path\}`\}/)
  assert.match(railSource, /<Ellipsis[\s\S]{0,180}aria-hidden="true"/)
  assert.match(railSource, /aria-current=\{active \? 'page' : undefined\}/)
  assert.match(railSource, /<Check size=\{14\}/)
  assert.match(railSource, /data-active=\{hasActiveItem \? 'true' : 'false'\}/)

  // Every direct control carries both a native tooltip (title) and an accessible name.
  for (const testId of ['sidebar-rail-bot-entry', 'sidebar-rail-more', 'sidebar-rail-help']) {
    const start = railSource.indexOf(`data-testid="${testId}"`)
    assert.ok(start > 0, `missing ${testId}`)
    const block = railSource.slice(Math.max(0, start - 600), start + 700)
    assert.match(block, /title=/)
    assert.match(block, /aria-label=|sr-only/)
  }
  // Action buttons (search/expand) share one component that wires title, aria-label and onClick.
  const actionStart = railSource.indexOf('function SidebarRailActionButton(')
  const actionBlock = railSource.slice(actionStart, railSource.indexOf('/** Low-frequency system destinations', actionStart))
  assert.match(actionBlock, /title=\{label\}/)
  assert.match(actionBlock, /aria-label=\{label\}/)
  assert.match(actionBlock, /data-testid=\{testId\}/)
  assert.match(actionBlock, /onClick=\{onClick\}/)
  assert.match(actionBlock, /<span className="sr-only">\{label\}<\/span>/)
  assert.ok(railSource.includes('testId="sidebar-rail-search"'))
  assert.ok(railSource.includes('testId="sidebar-rail-expand"'))
  assert.ok(railSource.includes('testId="sidebar-rail-new-task"'))
})

test('low-frequency system pages are not rendered as bare rail icons; Dashboard and Workspaces use clearly different glyphs', () => {
  const sidebarSource = readSource('./app-sidebar.tsx')
  assert.match(sidebarSource, /icon: Gauge, path: "\/dashboard"/)
  assert.match(sidebarSource, /icon: Layers, path: "\/workspaces"/)
  assert.equal(sidebarSource.includes('LayoutDashboard'), false)
  assert.equal(sidebarSource.includes('LayoutGrid'), false)
  // systemItems are only passed into the rail to feed the More menu.
  assert.match(sidebarSource, /systemItems=\{systemItems\}/)
  const railSource = readSource('./app-sidebar-rail.tsx')
  assert.equal((railSource.match(/items=\{systemItems\}/g) ?? []).length, 1)
  assert.match(railSource, /<SidebarRailMoreMenu[\s\S]{0,140}items=\{systemItems\}/)
})

test('workspace switcher uses a recognizable colored identity tile in the rail', () => {
  const switcherSource = readSource('./app-sidebar-workspace-switcher.tsx')
  assert.match(switcherSource, /import \{ getWorkspaceTileTheme \} from '\.\.\/lib\/workspace-tile-theme'/)
  assert.match(switcherSource, /const isRailTile = railCompact && collapsed && !compact/)
  assert.match(switcherSource, /const usesColorIdentityTile = railCompact && !compact/)
  assert.match(switcherSource, /bg-gradient-to-br text-\[11px\] font-bold/)
  assert.match(switcherSource, /getWorkspaceTileTheme\(title\)/)
  assert.match(switcherSource, /getWorkspaceTileTheme\(workspace\.name\)/)
  assert.match(switcherSource, /rounded-\[9px\]/)
  assert.match(switcherSource, /data-active-tile=\{isRailTile \? 'true' : 'false'\}/)
  assert.match(switcherSource, /aria-label=\{collapsed \? `切换组织：\$\{title\}` : undefined\}/)
  // Rail trigger is transparent at rest; only hover/open gets the existing subtle surface.
  assert.match(switcherSource, /h-9 w-9 justify-center rounded-xl border-0 px-0 text-zinc-400 hover:bg-white\/\[0\.07\]/)
})

test('top strip aligns with the Mac window controls: full-width 40px drag region, traffic lights centered on the titlebar row', () => {
  const layout = getSidebarRailLayout(true)
  assert.equal(layout.panelClassName.includes('px-'), false, 'horizontal padding must not shrink the drag strip; content is centered by the flex column')
  const railSource = readSource('./app-sidebar-rail.tsx')
  const dragIndex = railSource.indexOf('data-native-drag-region="deep"')
  assert.ok(dragIndex > 0)
  const dragBlock = railSource.slice(dragIndex, dragIndex + 320)
  assert.match(dragBlock, /h-10 w-full shrink-0/)
  assert.match(dragBlock, /data-testid="sidebar-rail-drag-strip"/)
  // The drag strip is the first thing inside the rail, before the Bot/workspace cluster.
  assert.ok(dragIndex < railSource.indexOf('data-testid="sidebar-rail-bot-entry"'))

  const mainSource = readSource('../../../../apps/desktop/src/main.mjs')
  assert.match(mainSource, /titleBarStyle: isMac \? 'hiddenInset' : 'default'/)
  assert.match(mainSource, /trafficLightPosition: isMac \? \{ x: 16, y: 12 \} : undefined/)
  const landingSource = readSource('./marketing/landing-real-product-shell.tsx')
  // The marketing mock keeps the same 40px centred row (13.5px top + 13px dot = 20px centre).
  assert.match(landingSource, /absolute left-4 top-\[13\.5px\] z-50 flex items-center gap-\[9px\]/)
  assert.match(landingSource, /trafficLightPosition x=16 y=12/)
})

test('Mac titlebar places history nav right of traffic lights in both expanded and collapsed sidebar states without covering tabs', () => {
  const sidebarSource = readSource('./app-sidebar.tsx')
  const headerSource = readSource('./site-header.tsx')

  assert.match(sidebarSource, /"h-10 bg-transparent pl-\[76px\] pr-2"/)
  assert.match(sidebarSource, /<AppHistoryNav \/>/)
  assert.match(headerSource, /isMacNative && collapsed \? <AppHistoryNav className="pr-1" \/> : null/)
  assert.match(headerSource, /isMacNative && collapsed \? "pl-6 pr-2" : "px-2"/)
  assert.match(headerSource, /isMobile\s*\?\s*"flex h-12 items-center gap-2 px-3 sm:px-4"/)
  assert.match(headerSource, /<PageTabsBar title=\{title\} nativeTitlebar=\{isMacNative\} \/>/)
  assert.match(readSource('./app-history-nav.tsx'), /const tracker = getInAppHistoryTracker\(router\.history\)/)
  assert.match(readSource('../lib/in-app-history.ts'), /const trackers = new WeakMap<object, InAppHistoryTracker>\(\)/)
  assert.equal(sidebarSource.includes('const { collapsed, setCollapsed, isMobile, mobileOpen, setMobileOpen } = useSidebar()'), true)
})
