// [INPUT]: Expo app config and generated android/app/build.gradle plus WEMUX_ANDROID_* release signing environment variables
// [OUTPUT]: Release signingConfig in build.gradle that uses the local/CI release keystore when configured and falls back to debug otherwise
// [POS]: Expo config plugin for Firebase-free Android release signing; reads secrets from the environment only and never writes them into generated files
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

const { withAppBuildGradle } = require('expo/config-plugins')

const RELEASE_SIGNING_ENV_NAMES = [
  'WEMUX_ANDROID_KEYSTORE_PATH',
  'WEMUX_ANDROID_KEYSTORE_PASSWORD',
  'WEMUX_ANDROID_KEY_ALIAS',
  'WEMUX_ANDROID_KEY_PASSWORD',
]

const BEGIN_MARKER = '// >>> wemux-release-signing'
const END_MARKER = '// <<< wemux-release-signing'

const SIGNING_CONFIGS_TEMPLATE = /^(\s*)signingConfigs \{\n([\s\S]*?)\n\1\}$/m
const RELEASE_BUILD_TYPE_TEMPLATE = /^(\s*)release \{\n([ \t]*\/\/ Caution! In production, you need to generate your own keystore file\.\n[ \t]*\/\/ see https:\/\/reactnative\.dev\/docs\/signed-apk-android\.\n)?([ \t]*)signingConfig signingConfigs\.debug\n/m

const buildEnvBlock = () => [
  `    ${BEGIN_MARKER}`,
  '    def wemuxReleaseEnv = [',
  ...RELEASE_SIGNING_ENV_NAMES.map((name, index) => {
    const key = name.replace('WEMUX_ANDROID_', '').toLowerCase().replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())
    const trimmed = name === 'WEMUX_ANDROID_KEY_ALIAS' || name === 'WEMUX_ANDROID_KEYSTORE_PATH' ? '?.trim()' : ''
    return `        ${key}: System.getenv('${name}')${trimmed},`
  }),
  '    ]',
  '    def wemuxMissingReleaseEnv = wemuxReleaseEnv.findAll { key, value -> value == null || value.toString().trim().isEmpty() }.keySet().sort()',
  '    if (wemuxMissingReleaseEnv.size() > 0 && wemuxMissingReleaseEnv.size() < wemuxReleaseEnv.size()) {',
  '        throw new GradleException("Incomplete Wemux Android release signing configuration; set or unset all WEMUX_ANDROID_* signing variables (missing: ${wemuxMissingReleaseEnv.join(\', \')})")',
  '    }',
  '    def wemuxHasReleaseSigning = wemuxMissingReleaseEnv.isEmpty()',
  `    ${END_MARKER}`,
].join('\n')

/**
 * Injects a release signingConfig into the generated Expo Android app/build.gradle.
 * Secrets are only read from environment variables at Gradle configuration time.
 */
const applyAndroidReleaseSigning = (contents) => {
  if (contents.includes(BEGIN_MARKER)) return contents

  const signingMatch = contents.match(SIGNING_CONFIGS_TEMPLATE)
  if (!signingMatch) {
    throw new Error('with-android-release-signing: signingConfigs template not found in android/app/build.gradle')
  }
  const releaseMatch = contents.match(RELEASE_BUILD_TYPE_TEMPLATE)
  if (!releaseMatch) {
    throw new Error('with-android-release-signing: release buildType signingConfig template not found in android/app/build.gradle')
  }

  let next = contents
  const [signingBlock, indent, signingBody] = signingMatch
  const signingReplacement = [
    buildEnvBlock(),
    `${indent}signingConfigs {`,
    signingBody,
    `    ${BEGIN_MARKER}`,
    '    if (wemuxHasReleaseSigning) {',
    '        wemuxRelease {',
    '            storeFile file(wemuxReleaseEnv.keystorePath)',
    '            storePassword wemuxReleaseEnv.keystorePassword',
    '            keyAlias wemuxReleaseEnv.keyAlias',
    '            keyPassword wemuxReleaseEnv.keyPassword',
    '        }',
    '    }',
    `    ${END_MARKER}`,
    `${indent}}`,
  ].join('\n')
  next = next.replace(signingBlock, signingReplacement)

  next = next.replace(
    RELEASE_BUILD_TYPE_TEMPLATE,
    (match, _releaseIndent, cautionComment = '', configIndent = '') => `${_releaseIndent}release {\n${cautionComment}${configIndent}signingConfig wemuxHasReleaseSigning ? signingConfigs.wemuxRelease : signingConfigs.debug\n`,
  )
  return next
}

module.exports = (config) => withAppBuildGradle(config, (nextConfig) => {
  nextConfig.modResults.contents = applyAndroidReleaseSigning(nextConfig.modResults.contents)
  return nextConfig
})

module.exports.applyAndroidReleaseSigning = applyAndroidReleaseSigning
module.exports.RELEASE_SIGNING_ENV_NAMES = RELEASE_SIGNING_ENV_NAMES
