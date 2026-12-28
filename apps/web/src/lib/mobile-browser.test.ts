import assert from 'node:assert/strict'
import test from 'node:test'
import { isMobileBrowserProbe } from './mobile-browser'

test('mobile browser detection matches phones and tablets but not desktop browsers', () => {
  const mobileUserAgents = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Linux; Android 14; SM-X910) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  ]
  for (const userAgent of mobileUserAgents) {
    assert.equal(isMobileBrowserProbe({ userAgent }), true, userAgent)
  }

  const desktopUserAgents = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  ]
  for (const userAgent of desktopUserAgents) {
    assert.equal(isMobileBrowserProbe({ userAgent, maxTouchPoints: 0 }), false, userAgent)
  }
  // Touch-enabled Windows laptops keep desktop behavior.
  assert.equal(isMobileBrowserProbe({ userAgent: desktopUserAgents[0], maxTouchPoints: 10 }), false)

  assert.equal(isMobileBrowserProbe(), false)
  assert.equal(isMobileBrowserProbe({ userAgent: '' }), false)
  assert.equal(isMobileBrowserProbe({ userAgent: desktopUserAgents[0], userAgentDataMobile: true }), true)
})

test('iPadOS desktop-mode Safari is treated as a tablet via multi-touch', () => {
  const iPadDesktopModeUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
  assert.equal(isMobileBrowserProbe({ userAgent: iPadDesktopModeUa, maxTouchPoints: 5 }), true)
  assert.equal(isMobileBrowserProbe({ userAgent: iPadDesktopModeUa, maxTouchPoints: 0 }), false)
})
