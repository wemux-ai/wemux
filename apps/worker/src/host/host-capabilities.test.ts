import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPUTER_DESKTOP_PROTOCOL_VERSION } from '@shared/types'
import { buildHostCapabilities } from './host-capabilities'

test('buildHostCapabilities reports fake driver capabilities in CI mode', () => {
  const capabilities = buildHostCapabilities({
    platform: 'darwin',
    arch: 'arm64',
    osVersion: '15.2',
    hostVersion: '0.3.131',
    driver: 'fake',
  })
  assert.equal(capabilities.protocolVersion, COMPUTER_DESKTOP_PROTOCOL_VERSION)
  assert.deepEqual(capabilities.os, { family: 'macos', version: '15.2', arch: 'arm64' })
  assert.equal(capabilities.screen.available, true)
  assert.equal(capabilities.screen.permission, 'granted')
  assert.equal(capabilities.screen.displays[0]?.width, 1920)
  assert.deepEqual(capabilities.screen.encoders, ['h264', 'jpeg'])
  assert.equal(capabilities.input.available, true)
  assert.deepEqual(capabilities.input.methods, ['pointer', 'keyboard', 'text'])
  assert.equal(capabilities.input.secureDesktopUnsupported, false)
})

test('buildHostCapabilities fails closed without native drivers and flags secure desktop on Windows', () => {
  const mac = buildHostCapabilities({
    platform: 'darwin',
    arch: 'x64',
    osVersion: '14.5',
    hostVersion: '0.3.131',
    driver: '',
  })
  assert.equal(mac.screen.available, false)
  assert.equal(mac.screen.permission, 'unknown')
  assert.deepEqual(mac.screen.displays, [])
  assert.deepEqual(mac.screen.encoders, [])
  assert.equal(mac.input.available, false)

  const windows = buildHostCapabilities({
    platform: 'win32',
    arch: 'x64',
    osVersion: '10.0.22631',
    hostVersion: '0.3.131',
    driver: '',
  })
  assert.equal(windows.os.family, 'windows')
  assert.equal(windows.input.secureDesktopUnsupported, true)
  assert.equal(windows.screen.permission, 'unknown')
})
