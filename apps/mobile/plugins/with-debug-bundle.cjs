// [INPUT]: Expo app config and generated android/app/build.gradle
// [OUTPUT]: Debug variant config that embeds the JS bundle when WEMUX_MOBILE_EMBED_DEBUG_BUNDLE=1
// [POS]: Opt-in config plugin for CI/internal standalone debug APKs; normal expo run:android dev flow stays untouched
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

const { withAppBuildGradle } = require('expo/config-plugins')

const DEBUGGABLE_VARIANTS_COMMENT = /^(\s*)\/\/\s*debuggableVariants = \["liteDebug", "prodDebug"\]\s*$/m

// Makes assembleDebug embed the JS bundle so internal test APKs launch without Metro.
module.exports = (config) => {
  return withAppBuildGradle(config, (nextConfig) => {
    const contents = nextConfig.modResults.contents
    if (/^\s*debuggableVariants = \[\]\s*$/m.test(contents)) return nextConfig
    if (!DEBUGGABLE_VARIANTS_COMMENT.test(contents)) {
      throw new Error('with-debug-bundle: debuggableVariants template comment not found in android/app/build.gradle')
    }
    nextConfig.modResults.contents = contents.replace(
      DEBUGGABLE_VARIANTS_COMMENT,
      '$1debuggableVariants = []',
    )
    return nextConfig
  })
}
