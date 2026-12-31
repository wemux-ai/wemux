import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildHostPermissionOnboarding,
  isMacHostComputerStatus,
} from './computer-host-permission-guide'

test('detects macOS host status from driver or os family', () => {
  assert.equal(isMacHostComputerStatus({ driver: 'darwin-sidecar' }), true)
  assert.equal(isMacHostComputerStatus({ driver: 'darwin' }), true)
  assert.equal(isMacHostComputerStatus({ osFamily: 'macos' }), true)
  assert.equal(isMacHostComputerStatus({ driver: 'fake', osFamily: 'macos' }), true)
  assert.equal(isMacHostComputerStatus({ driver: 'win32', osFamily: 'windows' }), false)
})

test('builds ordered screen recording then accessibility onboarding steps', () => {
  const onboarding = buildHostPermissionOnboarding({
    driver: 'darwin-sidecar',
    screenRecording: 'denied',
    accessibility: 'granted',
  })
  assert.equal(onboarding.applicable, true)
  assert.equal(onboarding.allGranted, false)
  assert.deepEqual(onboarding.missing, ['screenRecording'])
  assert.deepEqual(onboarding.steps.map((step) => [step.permission, step.state, step.completed]), [
    ['screenRecording', 'denied', false],
    ['accessibility', 'granted', true],
  ])
  assert.equal(onboarding.steps[0]?.canRequestAuthorization, true)
  assert.equal(onboarding.steps[0]?.canOpenSettings, true)
  assert.equal(onboarding.showsRestartHint, true)
  assert.equal(onboarding.showsReauthorizationNotice, true)
})

test('normalizes unknown states and recognizes all-granted onboarding', () => {
  const onboarding = buildHostPermissionOnboarding({
    driver: 'darwin-sidecar',
    screenRecording: 'bogus',
    accessibility: 'granted',
  })
  assert.equal(onboarding.steps[0]?.state, 'unknown')
  assert.deepEqual(onboarding.missing, ['screenRecording'])

  const done = buildHostPermissionOnboarding({
    driver: 'darwin-sidecar',
    screenRecording: 'granted',
    accessibility: 'granted',
  })
  assert.equal(done.allGranted, true)
  assert.equal(done.showsRestartHint, false)
  assert.equal(done.showsReauthorizationNotice, true)

  const nonMac = buildHostPermissionOnboarding({
    driver: 'win32',
    screenRecording: 'denied',
    accessibility: 'denied',
  })
  assert.equal(nonMac.applicable, false)
  assert.equal(nonMac.showsReauthorizationNotice, false)
  assert.equal(nonMac.steps[0]?.canRequestAuthorization, false)
})
