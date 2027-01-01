import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { applyMobileCaptureManifest, QUERY_ACTIONS } = require('../plugins/with-mobile-capture.cjs') as {
  applyMobileCaptureManifest: (manifest: Record<string, unknown>) => { manifest: Record<string, unknown> }
  QUERY_ACTIONS: string[]
}
const appConfig = require('../app.config.cjs') as { expo: Record<string, any> }

test('mobile capture plugin adds Android package-visibility queries idempotently without CAMERA permission', () => {
  const manifest: Record<string, any> = { manifest: {} }
  applyMobileCaptureManifest(manifest)
  applyMobileCaptureManifest(manifest)
  const queries = manifest.manifest.queries
  assert.ok(Array.isArray(queries) && queries.length >= 1)
  const actions = queries[0].intent.flatMap((intent: { action?: Array<{ $?: Record<string, string> }> }) => (intent.action ?? []).map((entry) => entry.$?.['android:name']))
  assert.deepEqual(actions, QUERY_ACTIONS)
  assert.ok(actions.includes('android.media.action.IMAGE_CAPTURE'))
  assert.ok(actions.includes('android.intent.action.GET_CONTENT'))
  assert.equal(actions.filter((action: string) => action === 'android.media.action.IMAGE_CAPTURE').length, 1)
  assert.equal(JSON.stringify(manifest).includes('android.permission.CAMERA'), false)
})

test('mobile capture plugin preserves existing query entries from other libraries', () => {
  const manifest: Record<string, any> = {
    manifest: {
      queries: [{ intent: [{ action: [{ $: { 'android:name': 'android.media.action.IMAGE_CAPTURE' } }] }] }],
    },
  }
  applyMobileCaptureManifest(manifest)
  const intents = manifest.manifest.queries[0].intent
  assert.equal(intents.length, 2)
  assert.deepEqual(
    intents.map((intent: { action?: Array<{ $?: Record<string, string> }> }) => intent.action?.[0]?.$?.['android:name']).sort(),
    [...QUERY_ACTIONS].sort(),
  )
})

test('app config declares photo/camera usage strings and the push channel without requesting Android CAMERA', () => {
  const { expo } = appConfig
  assert.equal(expo.ios.infoPlist.NSMicrophoneUsageDescription?.length > 0, true)
  assert.match(expo.ios.infoPlist.NSCameraUsageDescription, /camera/i)
  assert.match(expo.ios.infoPlist.NSPhotoLibraryUsageDescription, /photo/i)
  assert.ok(expo.android.permissions.includes('android.permission.POST_NOTIFICATIONS'))
  assert.equal(expo.android.permissions.includes('android.permission.CAMERA'), false)

  const notificationsPlugin = expo.plugins.find((plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-notifications')
  assert.ok(Array.isArray(notificationsPlugin))
  assert.equal(notificationsPlugin[1].defaultChannel, 'wemux_events')
  assert.ok(expo.plugins.includes('./plugins/with-mobile-capture.cjs'))
})

test('meeting listening plugin keeps allowBackup disabled', () => {
  const source = readFileSync(path.join(projectRoot, 'plugins/with-meeting-listening.cjs'), 'utf8')
  assert.match(source, /allowBackup'\] = 'false'/)
})
