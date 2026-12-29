import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getCollapsedTitlebarHeaderPaddingLeftPx,
  getExpandedSidebarHeaderPaddingLeftPx,
  getTitlebarChromeRightPx,
  getTitlebarToggleLeftPx,
  MAC_TRAFFIC_LIGHT_INSET_PX,
  SIDEBAR_TOGGLE_EASING,
  SIDEBAR_TOGGLE_MOTION_MS,
  WEB_TITLEBAR_TOGGLE_LEFT_PX,
} from './app-titlebar-layout'
import { getSidebarRailLayout } from './app-sidebar-rail-layout'

test('sidebar toggle stays immediately right of the Mac traffic-light inset and at the web titlebar left edge', () => {
  assert.equal(getTitlebarToggleLeftPx(true), MAC_TRAFFIC_LIGHT_INSET_PX)
  assert.equal(getTitlebarToggleLeftPx(true), 76)
  assert.equal(getTitlebarToggleLeftPx(false), WEB_TITLEBAR_TOGGLE_LEFT_PX)
  assert.equal(getTitlebarToggleLeftPx(false), 8)
  assert.ok(getTitlebarToggleLeftPx(true) > 68, 'toggle must clear the traffic lights ending near x=68')
})

test('collapsed header padding keeps tabs clear of the fixed titlebar chrome', () => {
  const macRail = getSidebarRailLayout(true).widthPx
  const webRail = getSidebarRailLayout(false).widthPx
  assert.equal(
    getCollapsedTitlebarHeaderPaddingLeftPx(true, macRail),
    getTitlebarChromeRightPx(true) - macRail,
  )
  assert.equal(getCollapsedTitlebarHeaderPaddingLeftPx(false, webRail), 8)
  assert.equal(getExpandedSidebarHeaderPaddingLeftPx(true), 76)
  assert.ok(getExpandedSidebarHeaderPaddingLeftPx(false) > WEB_TITLEBAR_TOGGLE_LEFT_PX)
})

test('sidebar width motion stays in the 180-220ms cubic-bezier window', () => {
  assert.equal(SIDEBAR_TOGGLE_MOTION_MS, 200)
  assert.equal(SIDEBAR_TOGGLE_EASING, 'cubic-bezier(0.22, 1, 0.36, 1)')
})
