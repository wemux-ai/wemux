import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  getCollapsedTitlebarHeaderPaddingLeftPx,
  getExpandedSidebarHeaderPaddingLeftPx,
  getTitlebarChromeRightPx,
  getTitlebarToggleLeftPx,
  HISTORY_BUTTON_SIZE_PX,
  HISTORY_NAV_WIDTH_PX,
  MAC_TRAFFIC_LIGHT_INSET_PX,
  SIDEBAR_TOGGLE_EASING,
  SIDEBAR_TOGGLE_MOTION_MS,
  TITLEBAR_HEIGHT_PX,
  TITLEBAR_TOGGLE_SIZE_PX,
  WEB_TITLEBAR_TOGGLE_LEFT_PX,
} from './app-titlebar-layout'
import { getSidebarRailLayout } from './app-sidebar-rail-layout'

const readSource = (relativePath: string) => readFileSync(new URL(relativePath, import.meta.url), 'utf8')

test('titlebar is a compact 34px row with 26px controls and traffic lights centred on it', () => {
  assert.equal(TITLEBAR_HEIGHT_PX, 34)
  assert.equal(TITLEBAR_TOGGLE_SIZE_PX, 26)
  assert.equal(HISTORY_BUTTON_SIZE_PX, 26)
  assert.equal(HISTORY_NAV_WIDTH_PX, 54)
  // 12px traffic lights centred on 34px -> native top y=9 (controls render at y+2..y+14).
  const mainSource = readSource('../../../../apps/desktop/src/main.mjs')
  assert.match(mainSource, /trafficLightPosition: isMac \? \{ x: 16, y: 9 \} : undefined/)
  assert.match(mainSource, /titleBarStyle: isMac \? 'hiddenInset' : 'default'/)
})

test('titlebar chrome, header row, sidebar header and rail drag strip all use the shared 34px height', () => {
  const heightClass = `h-[${TITLEBAR_HEIGHT_PX}px]`
  const chromeSource = readSource('./app-titlebar-chrome.tsx')
  const headerSource = readSource('./site-header.tsx')
  const sidebarSource = readSource('./app-sidebar.tsx')
  const railSource = readSource('./app-sidebar-rail.tsx')
  assert.ok(chromeSource.includes(`flex ${heightClass} items-center`))
  assert.ok(headerSource.includes(`"flex ${heightClass} items-center gap-2"`))
  assert.ok(sidebarSource.includes(`"${heightClass} bg-transparent pr-2"`))
  assert.ok(sidebarSource.includes(`className="${heightClass} shrink-0"`))
  assert.ok(sidebarSource.includes(`className="${heightClass} min-w-0 flex-1"`))
  assert.ok(railSource.includes(`className="${heightClass} w-full shrink-0"`))
})

test('sidebar toggle stays immediately right of the Mac traffic-light inset and at the web titlebar left edge', () => {
  assert.equal(getTitlebarToggleLeftPx(true), MAC_TRAFFIC_LIGHT_INSET_PX)
  assert.equal(getTitlebarToggleLeftPx(true), 72)
  assert.equal(getTitlebarToggleLeftPx(false), WEB_TITLEBAR_TOGGLE_LEFT_PX)
  assert.equal(getTitlebarToggleLeftPx(false), 8)
  assert.ok(getTitlebarToggleLeftPx(true) > 68, 'toggle must clear the traffic lights ending near x=68')
  assert.equal(getTitlebarChromeRightPx(true), 156)
  assert.equal(getTitlebarChromeRightPx(false), 38)
})

test('collapsed header padding keeps tabs clear of the fixed titlebar chrome', () => {
  const macRail = getSidebarRailLayout(true).widthPx
  const webRail = getSidebarRailLayout(false).widthPx
  assert.equal(macRail, 44)
  assert.equal(webRail, 56)
  assert.equal(
    getCollapsedTitlebarHeaderPaddingLeftPx(true, macRail),
    getTitlebarChromeRightPx(true) - macRail,
  )
  assert.equal(getCollapsedTitlebarHeaderPaddingLeftPx(true, macRail), 112)
  assert.equal(getCollapsedTitlebarHeaderPaddingLeftPx(false, webRail), 8)
  assert.equal(getExpandedSidebarHeaderPaddingLeftPx(true), 72)
  assert.equal(getExpandedSidebarHeaderPaddingLeftPx(false), 38)
  assert.ok(getExpandedSidebarHeaderPaddingLeftPx(false) > WEB_TITLEBAR_TOGGLE_LEFT_PX)
})

test('sidebar width motion stays in the 180-220ms cubic-bezier window', () => {
  assert.equal(SIDEBAR_TOGGLE_MOTION_MS, 200)
  assert.equal(SIDEBAR_TOGGLE_EASING, 'cubic-bezier(0.22, 1, 0.36, 1)')
})
