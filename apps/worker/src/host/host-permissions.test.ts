import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildHostPermissionGuidance,
  isPermissionSettingsTargetSupported,
  normalizeHostPermissionSnapshot,
  summarizeHostPermissions,
} from './host-permissions'

test('permission summary lists missing macOS permissions and normalizes unknown values', () => {
  const summary = summarizeHostPermissions({
    screenRecording: 'denied',
    accessibility: 'granted',
  })
  assert.equal(summary.allGranted, false)
  assert.deepEqual(summary.missing, ['screenRecording'])
  assert.equal(summary.accessibilityGranted, true)

  assert.deepEqual(
    normalizeHostPermissionSnapshot({ screenRecording: 'bogus' as never, accessibility: undefined }),
    { screenRecording: 'unknown', accessibility: 'unknown' },
  )
  assert.equal(summarizeHostPermissions({ screenRecording: 'granted', accessibility: 'granted' }).allGranted, true)
})

test('permission guidance maps settings deep-link support per platform', () => {
  assert.equal(isPermissionSettingsTargetSupported('screenRecording', 'darwin'), true)
  assert.equal(isPermissionSettingsTargetSupported('accessibility', 'darwin'), true)
  assert.equal(isPermissionSettingsTargetSupported('screenRecording', 'win32'), true)
  assert.equal(isPermissionSettingsTargetSupported('accessibility', 'win32'), false)
  assert.equal(isPermissionSettingsTargetSupported('screenRecording', 'linux'), false)

  const guidance = buildHostPermissionGuidance({
    permissions: { screenRecording: 'denied', accessibility: 'granted' },
    platform: 'darwin',
  })
  assert.equal(guidance.length, 2)
  assert.equal(guidance[0]?.permission, 'screenRecording')
  assert.equal(guidance[0]?.settingsSupported, true)
  assert.match(guidance[0]?.message ?? '', /Grant Screen Recording/)
  assert.match(guidance[1]?.message ?? '', /granted/)
})
