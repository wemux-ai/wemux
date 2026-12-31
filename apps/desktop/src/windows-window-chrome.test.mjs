import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  WINDOWS_EDIT_ACCELERATORS,
  applyWindowsMenuBarVisibility,
  resolveWindowsBrowserWindowChromeOptions,
  resolveWindowsMenuBarPolicy,
  shouldSuppressWindowsAltMenu,
} from './windows-window-chrome.mjs'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const readRepoFile = (relativePath) => readFileSync(`${repoRoot}${relativePath}`, 'utf8')

test('Windows hides the menu bar while keeping the application menu and edit accelerators', () => {
  const policy = resolveWindowsMenuBarPolicy('win32')
  assert.equal(policy.hideMenuBar, true)
  assert.equal(policy.autoHideMenuBar, true)
  assert.equal(policy.keepApplicationMenu, true)
  assert.equal(policy.interceptAltMenu, true)
  assert.deepEqual(policy.editAccelerators, [
    'Ctrl+C',
    'Ctrl+V',
    'Ctrl+X',
    'Ctrl+A',
    'Ctrl+Z',
    'Ctrl+Y',
    'Ctrl+Shift+Z',
  ])
  assert.deepEqual(resolveWindowsBrowserWindowChromeOptions('win32'), { autoHideMenuBar: true })
})

test('macOS and Linux keep the default menu bar chrome', () => {
  for (const platform of ['darwin', 'linux']) {
    const policy = resolveWindowsMenuBarPolicy(platform)
    assert.equal(policy.hideMenuBar, false)
    assert.equal(policy.autoHideMenuBar, false)
    assert.equal(policy.keepApplicationMenu, true)
    assert.equal(policy.interceptAltMenu, false)
    assert.deepEqual(resolveWindowsBrowserWindowChromeOptions(platform), {})
  }
})

test('applyWindowsMenuBarVisibility only mutates Windows windows', () => {
  const calls = []
  const win = {
    isDestroyed: () => false,
    setAutoHideMenuBar: (value) => calls.push(['autoHide', value]),
    setMenuBarVisibility: (value) => calls.push(['visible', value]),
  }

  assert.equal(applyWindowsMenuBarVisibility(win, 'darwin'), false)
  assert.deepEqual(calls, [])
  assert.equal(applyWindowsMenuBarVisibility(win, 'win32'), true)
  assert.deepEqual(calls, [['autoHide', true], ['visible', false]])
})

test('lone Alt key events are suppressed on Windows so the English menu stays hidden', () => {
  assert.equal(shouldSuppressWindowsAltMenu({ type: 'keyDown', key: 'Alt' }, 'win32'), true)
  assert.equal(shouldSuppressWindowsAltMenu({ type: 'keyUp', key: 'Alt' }, 'win32'), true)
  assert.equal(shouldSuppressWindowsAltMenu({ type: 'keyDown', key: 'Alt', control: true }, 'win32'), false)
  assert.equal(shouldSuppressWindowsAltMenu({ type: 'keyDown', key: 'c', control: true }, 'win32'), false)
  assert.equal(shouldSuppressWindowsAltMenu({ type: 'keyDown', key: 'Alt' }, 'darwin'), false)
})

test('main.mjs keeps the shared application menu and applies Windows menu-bar hiding', () => {
  const mainSource = readRepoFile('apps/desktop/src/main.mjs')
  assert.match(mainSource, /from '\.\/windows-window-chrome\.mjs'/)
  assert.match(mainSource, /Menu\.setApplicationMenu\(Menu\.buildFromTemplate\(\[/)
  assert.match(mainSource, /\.\.\.\(isMac \? \[\{ role: 'appMenu' \}\] : \[\]\)/)
  assert.match(mainSource, /\{ role: 'editMenu' \}/)
  assert.match(mainSource, /\{ role: 'viewMenu' \}/)
  assert.match(mainSource, /\{ role: 'windowMenu' \}/)
  assert.match(mainSource, /resolveWindowsBrowserWindowChromeOptions\(process\.platform\)/)
  assert.match(mainSource, /applyWindowsMenuBarVisibility\(window, process\.platform\)/)
  assert.match(mainSource, /shouldSuppressWindowsAltMenu\(input, process\.platform\)/)
  assert.doesNotMatch(mainSource, /removeMenu\(/)
  assert.doesNotMatch(mainSource, /Menu\.setApplicationMenu\(null\)/)
  assert.deepEqual(WINDOWS_EDIT_ACCELERATORS.includes('Ctrl+C'), true)
})
