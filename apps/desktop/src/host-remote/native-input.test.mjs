import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { NativeInputController } from './native-input.mjs'

test('native input helper rejects unsupported platforms clearly', async () => {
  const controller = new NativeInputController({
    cacheDir: os.tmpdir(),
    platform: 'win32',
  })
  assert.equal(controller.supported, false)
  await assert.rejects(controller.start(), /unavailable on this platform/)
})

const canRunMacNativeTest = process.platform === 'darwin' && process.env.WEMUX_HOST_REMOTE_SKIP_NATIVE_TEST !== '1'

test(
  'macOS Swift CGEvent helper compiles and reports permission shape',
  { skip: canRunMacNativeTest ? false : 'macOS Swift helper test only runs with swiftc on darwin' },
  async () => {
    const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'wemux-host-input-'))
    const controller = new NativeInputController({ cacheDir })
    try {
      await controller.start()
      assert.ok(controller.binaryPath)
      assert.equal(existsSync(controller.binaryPath), true)
      const permissions = await controller.getPermissions()
      assert.equal(typeof permissions.accessibility, 'boolean')
      assert.equal(typeof permissions.screenRecordingHelper, 'boolean')
    } finally {
      controller.stop()
      rmSync(cacheDir, { recursive: true, force: true })
    }
  },
)
