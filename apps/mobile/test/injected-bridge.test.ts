import assert from 'node:assert/strict'
import test from 'node:test'
import { buildInjectedNativeBridge } from '../src/injected-bridge.ts'

const runBridge = (platform: string) => {
  const classes: string[] = []
  const appended: Array<{ tag: string; id: string; textContent: string }> = []
  const window: Record<string, unknown> = {
    addEventListener: () => {},
  }
  const document = {
    documentElement: {
      classList: {
        add: (name: string) => {
          classes.push(name)
        },
      },
      appendChild: (node: { tag: string; id: string; textContent: string }) => {
        appended.push(node)
      },
    },
    getElementById: () => null,
    createElement: (tag: string) => ({ tag, id: '', textContent: '' }),
  }
  new Function('window', 'document', buildInjectedNativeBridge(platform))(window, document)
  return { window, classes, appended }
}

test('iOS bridge injects the CJK font fallback style and keeps the mobile contract', () => {
  const result = runBridge('ios')
  assert.deepEqual(result.classes, ['wemux-react-native-window'])
  assert.equal(result.appended.length, 1)
  assert.equal(result.appended[0]!.tag, 'style')
  assert.equal(result.appended[0]!.id, 'wemux-ios-cjk-font-fallback')
  const css = result.appended[0]!.textContent
  assert.match(css, /html\.wemux-react-native-window body/)
  assert.match(css, /"Inter Variable", "PingFang SC", "PingFang TC", "PingFangUI"/)
  assert.match(css, /html\.wemux-react-native-window \.font-sans/)
  assert.match(css, /"Hiragino Sans GB", "Heiti SC"/)
  assert.equal(css.includes('.font-mono'), false)
  const bridge = result.window.__WEMUX_MOBILE__ as { platform: string; onDeepLink: unknown }
  assert.equal(bridge.platform, 'ios')
  assert.equal(typeof bridge.onDeepLink, 'function')
})

test('Android bridge never injects the iOS CJK font fallback style', () => {
  const result = runBridge('android')
  assert.deepEqual(result.classes, ['wemux-react-native-window'])
  assert.deepEqual(result.appended, [])
  const script = buildInjectedNativeBridge('android')
  assert.match(script, /platform: "android"/)
  assert.match(script, /window\.__WEMUX_MOBILE__ = Object\.freeze/)
  assert.doesNotThrow(() => new Function(script))
  assert.doesNotThrow(() => {
    if (script.includes('PingFang') || script.includes('wemux-ios-cjk-font-fallback')) throw new Error('iOS font CSS leaked into Android bridge')
  })
})

test('non-iOS platforms never receive the iOS CJK font fallback style', () => {
  for (const platform of ['android', 'web', 'darwin', 'windows']) {
    const result = runBridge(platform)
    assert.deepEqual(result.appended, [])
  }
})
