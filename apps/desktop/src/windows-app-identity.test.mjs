import assert from 'node:assert/strict'
import test from 'node:test'
import {
  WEMUX_WINDOWS_APP_USER_MODEL_ID,
  applyWindowsAppUserModelId,
  resolveWindowsAppUserModelId,
} from './windows-app-identity.mjs'

test('resolveWindowsAppUserModelId ignores non-Windows platforms', () => {
  assert.equal(resolveWindowsAppUserModelId({
    platform: 'darwin',
    isPackaged: true,
    execPath: '/Applications/Wemux.app/Contents/MacOS/Wemux',
  }), null)
  assert.equal(resolveWindowsAppUserModelId({
    platform: 'linux',
    isPackaged: false,
    execPath: '/usr/bin/electron',
  }), null)
})

test('resolveWindowsAppUserModelId uses the builder appId when packaged and execPath in development', () => {
  assert.equal(resolveWindowsAppUserModelId({
    platform: 'win32',
    isPackaged: true,
    execPath: 'C:\\Program Files\\Wemux\\wemux-desktop.exe',
  }), WEMUX_WINDOWS_APP_USER_MODEL_ID)
  assert.equal(resolveWindowsAppUserModelId({
    platform: 'win32',
    isPackaged: false,
    execPath: 'C:\\repo\\node_modules\\electron\\dist\\electron.exe',
  }), 'C:\\repo\\node_modules\\electron\\dist\\electron.exe')
})

test('applyWindowsAppUserModelId only calls Electron on Windows', () => {
  const calls = []
  const app = {
    isPackaged: true,
    setAppUserModelId: (value) => calls.push(value),
  }

  assert.equal(
    applyWindowsAppUserModelId({ app, platform: 'win32', execPath: 'C:\\Windows\\electron.exe' }),
    WEMUX_WINDOWS_APP_USER_MODEL_ID,
  )
  assert.deepEqual(calls, [WEMUX_WINDOWS_APP_USER_MODEL_ID])

  app.isPackaged = false
  assert.equal(
    applyWindowsAppUserModelId({ app, platform: 'win32', execPath: 'C:\\Windows\\electron.exe' }),
    'C:\\Windows\\electron.exe',
  )
  assert.deepEqual(calls, [WEMUX_WINDOWS_APP_USER_MODEL_ID, 'C:\\Windows\\electron.exe'])

  assert.equal(
    applyWindowsAppUserModelId({ app, platform: 'darwin', execPath: '/Applications/Electron.app/Contents/MacOS/Electron' }),
    null,
  )
  assert.equal(calls.length, 2)
})
