import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { AppSidebarToggle } from './app-sidebar-toggle'
import { getTitlebarToggleLeftPx } from './app-titlebar-layout'
import { getSidebarRailLayout } from './app-sidebar-rail-layout'

const readSource = (relativePath: string) => readFileSync(new URL(relativePath, import.meta.url), 'utf8')

test('titlebar sidebar toggle exposes expand and collapse accessibility state', () => {
  const expanded = renderToStaticMarkup(
    <AppSidebarToggle collapsed={false} onToggle={() => {}} />,
  )
  assert.match(expanded, /data-testid="sidebar-titlebar-toggle"/)
  assert.match(expanded, /aria-expanded="true"/)
  assert.match(expanded, /aria-controls="app-sidebar"/)
  assert.match(expanded, /data-sidebar-toggle-state="expanded"/)
  assert.match(expanded, /aria-label="(折叠侧边栏|Collapse sidebar)"/)

  const collapsed = renderToStaticMarkup(
    <AppSidebarToggle collapsed onToggle={() => {}} />,
  )
  assert.match(collapsed, /aria-expanded="false"/)
  assert.match(collapsed, /data-sidebar-toggle-state="collapsed"/)
  assert.match(collapsed, /aria-label="(展开侧边栏|Expand sidebar)"/)
})

test('desktop shell keeps one fixed titlebar toggle and removes in-sidebar duplicates', () => {
  const sidebarSource = readSource('./app-sidebar.tsx')
  const railSource = readSource('./app-sidebar-rail.tsx')
  const headerSource = readSource('./site-header.tsx')
  const rootSource = readSource('../routes/__root.tsx')
  const chromeSource = readSource('./app-titlebar-chrome.tsx')

  assert.match(rootSource, /\{!isMobile \? <AppTitlebarChrome \/> : null\}/)
  assert.match(chromeSource, /data-testid="app-titlebar-chrome"/)
  assert.match(chromeSource, /\[app-region:no-drag\]|AppSidebarToggle/)
  assert.equal(sidebarSource.includes('sidebar.collapseSidebar'), false)
  assert.equal(railSource.includes('sidebar-rail-expand'), false)
  assert.match(headerSource, /toggleMobile/)
  assert.match(headerSource, /sidebar.openSidebar/)
})

test('sidebar collapse animation clips a fixed-width inner panel and honors reduced motion', () => {
  const sidebarSource = readSource('./app-sidebar.tsx')
  assert.match(sidebarSource, /overflow-hidden/)
  assert.match(sidebarSource, /duration-200 ease-\[cubic-bezier\(0\.22,1,0\.36,1\)\]/)
  assert.match(sidebarSource, /motion-reduce:transition-none/)
  assert.match(sidebarSource, /shrink-0 overflow-hidden/)
  assert.match(sidebarSource, /width: `\$\{sidebarWidth\}px`/)
  assert.match(sidebarSource, /transition-\[width,min-width,max-width\]/)
  assert.match(readSource('./app-sidebar-toggle.tsx'), /\[-webkit-app-region:no-drag\] \[app-region:no-drag\]/)
})

test('titlebar controls sit outside every drag region on the chrome, sidebar header, and site header layers', () => {
  const chromeSource = readSource('./app-titlebar-chrome.tsx')
  const historySource = readSource('./app-history-nav.tsx')
  const sidebarSource = readSource('./app-sidebar.tsx')
  const headerSource = readSource('./site-header.tsx')
  const tabsSource = readSource('./page-tabs-bar.tsx')

  // The fixed overlay paints no drag region; its cluster and buttons are explicit no-drag.
  assert.equal(chromeSource.includes('data-native-drag-region'), false)
  assert.match(chromeSource, /pointer-events-auto flex items-center gap-1 \[-webkit-app-region:no-drag\] \[app-region:no-drag\]/)
  assert.match(historySource, /const historyButtonClassName =\s*'[^']*\[-webkit-app-region:no-drag\] \[app-region:no-drag\]/)
  assert.match(historySource, /\[-webkit-app-region:no-drag\] \[app-region:no-drag\]', className\)/)

  // Neither the site header element nor its row paints drag over the chrome padding;
  // the draggable surface is PageTabsBar, whose box starts after that padding.
  assert.equal(headerSource.includes('data-native-drag-region'), false)
  assert.match(tabsSource, /data-native-drag-region=\{nativeTitlebar \? 'deep' : undefined\}/)

  // Expanded sidebar drag hotzone begins right of the fixed chrome cluster, not under it.
  assert.equal(sidebarSource.includes("data-native-drag-region={isMacNative ? 'deep' : undefined}"), false)
  assert.match(sidebarSource, /getTitlebarChromeRightPx\(true\)/)
  assert.match(sidebarSource, /data-native-drag-region=\{collapsed \? undefined : 'deep'\}/)

  // The collapsed Mac rail (52px) ends before the toggle starts (76px), so its drag
  // strip cannot overlap the titlebar buttons.
  const railWidth = getSidebarRailLayout(true).widthPx
  const toggleLeft = getTitlebarToggleLeftPx(true)
  assert.ok(railWidth < toggleLeft, `rail ${railWidth}px must end before the toggle at ${toggleLeft}px`)
})
