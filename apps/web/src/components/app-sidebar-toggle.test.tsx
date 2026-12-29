import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { AppSidebarToggle } from './app-sidebar-toggle'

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
