import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { getSidebarRailLayout } from './app-sidebar-rail-layout'

const readSource = (relativePath: string) => readFileSync(new URL(relativePath, import.meta.url), 'utf8')

test('collapsed Mac rail is 52px wide with 36px targets on a 40px rhythm; web desktop stays 64px', () => {
  const mac = getSidebarRailLayout(true)
  assert.equal(mac.widthPx, 52)
  assert.equal(mac.targetPx, 36)
  assert.equal(mac.gapPx, 4)
  assert.equal(mac.rhythmPx, 40)
  assert.equal(mac.asideClassName, 'w-[52px] min-w-[52px] max-w-[52px]')
  assert.equal(mac.targetSizeClassName, 'h-9 w-9')
  assert.equal(mac.topGroupClassName, 'gap-1 pt-1')

  const web = getSidebarRailLayout(false)
  assert.equal(web.widthPx, 64)
  assert.equal(web.targetPx, 40)
  assert.equal(web.rhythmPx, 48)
  assert.equal(web.asideClassName, 'w-16 min-w-16 max-w-16')
})

test('collapsed rail puts the Bot icon entry first, keeps workspace/expand/new-task, and keeps the scroll region', () => {
  const railSource = readSource('./app-sidebar-rail.tsx')
  const botIndex = railSource.indexOf('data-testid="sidebar-rail-bot-entry"')
  const workspaceIndex = railSource.indexOf('<AppSidebarWorkspaceSwitcher')
  const expandIndex = railSource.indexOf('testId="sidebar-rail-expand"')
  const scrollIndex = railSource.indexOf('<ScrollArea')
  const newTaskIndex = railSource.indexOf('testId="sidebar-rail-new-task"')

  assert.ok(botIndex > 0)
  assert.ok(botIndex < workspaceIndex)
  assert.ok(workspaceIndex < expandIndex)
  assert.ok(expandIndex < scrollIndex)
  assert.ok(scrollIndex < newTaskIndex)
  assert.match(railSource, /to=\{"\/agents" as never\}/)
  assert.match(railSource, /<ScrollArea className="w-full min-h-0 flex-1">/)
  assert.match(railSource, /railCompact=\{isMacNative\}/)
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
