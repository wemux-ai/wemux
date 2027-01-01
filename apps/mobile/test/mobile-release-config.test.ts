import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const appConfig = require('../app.config.cjs') as { expo: Record<string, any> }
const releaseSigning = require('../plugins/with-android-release-signing.cjs') as {
  applyAndroidReleaseSigning: (contents: string) => string
  RELEASE_SIGNING_ENV_NAMES: string[]
}

const BUILD_GRADLE_SAMPLE = `apply plugin: "com.android.application"

android {
    namespace 'ai.wemux.app'
    defaultConfig {
        applicationId 'ai.wemux.app'
    }
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            // Caution! In production, you need to generate your own keystore file.
            // see https://reactnative.dev/docs/signed-apk-android.
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}
`

test('mobile app config uses ai.wemux.app for iOS and Android without Firebase config files', () => {
  const { expo } = appConfig
  assert.equal(expo.ios.bundleIdentifier, 'ai.wemux.app')
  assert.equal(expo.android.package, 'ai.wemux.app')
  assert.equal('googleServicesFile' in expo.ios, false)
  assert.equal('googleServicesFile' in expo.android, false)
  assert.ok(expo.plugins.includes('./plugins/with-android-release-signing.cjs'))
  assert.equal(expo.plugins.some((plugin: unknown) => (
    (Array.isArray(plugin) ? plugin[0] : plugin) === 'expo-build-properties'
    || String(plugin).includes('google-services')
  )), false)

  const configSource = readFileSync(path.join(projectRoot, 'app.config.cjs'), 'utf8')
  assert.equal(configSource.includes('googleServicesFile'), false)
  assert.equal(configSource.includes('WEMUX_MOBILE_GOOGLE_SERVICES_FILE'), false)
  assert.equal(configSource.includes('GoogleService'), false)
})

test('release signing plugin injects env-gated release signing and falls back to debug when unset', () => {
  const transformed = releaseSigning.applyAndroidReleaseSigning(BUILD_GRADLE_SAMPLE)
  for (const envName of releaseSigning.RELEASE_SIGNING_ENV_NAMES) {
    assert.ok(transformed.includes(envName), `expected ${envName} to be referenced`)
  }
  assert.match(transformed, /if \(wemuxHasReleaseSigning\) \{\n\s+wemuxRelease \{/)
  assert.match(transformed, /storeFile file\(wemuxReleaseEnv\.keystorePath\)/)
  assert.match(transformed, /storePassword wemuxReleaseEnv\.keystorePassword/)
  assert.match(transformed, /keyAlias wemuxReleaseEnv\.keyAlias/)
  assert.match(transformed, /keyPassword wemuxReleaseEnv\.keyPassword/)
  assert.match(transformed, /signingConfig wemuxHasReleaseSigning \? signingConfigs\.wemuxRelease : signingConfigs\.debug/)
  assert.match(transformed, /throw new GradleException\("Incomplete Wemux Android release signing configuration/)
  // Existing debug signing and release build settings stay intact.
  assert.match(transformed, /storeFile file\('debug\.keystore'\)/)
  assert.match(transformed, /minifyEnabled false/)
  // No secret values or paths are baked into the generated template.
  assert.equal(transformed.includes('/Users/'), false)
  assert.equal(transformed.includes('.secrets'), false)
})

test('release signing plugin is idempotent and rejects an unknown Gradle template', () => {
  const once = releaseSigning.applyAndroidReleaseSigning(BUILD_GRADLE_SAMPLE)
  const twice = releaseSigning.applyAndroidReleaseSigning(once)
  assert.equal(twice, once)
  assert.equal((twice.match(/wemux-release-signing/g) ?? []).length, 4)
  let error: unknown
  try {
    releaseSigning.applyAndroidReleaseSigning('android { namespace \'ai.wemux.app\' }\n')
  } catch (caught) {
    error = caught
  }
  assert.match(String(error instanceof Error ? error.message : error), /signingConfigs template not found/)
})

test('mobile release docs reference ai.wemux.app and the local signing variables', () => {
  const checklist = readFileSync(path.join(projectRoot, 'RELEASE-AND-PUSH-CHECKLIST.md'), 'utf8')
  assert.match(checklist, /ai\.wemux\.app/)
  assert.equal(checklist.includes('com.wemux.app'), false)
  for (const envName of releaseSigning.RELEASE_SIGNING_ENV_NAMES) {
    assert.ok(checklist.includes(envName), `expected checklist to document ${envName}`)
  }
  assert.match(checklist, /WEMUX_MOBILE_GOOGLE_SERVICES_FILE/)
  assert.match(checklist, /not required/i)
})
