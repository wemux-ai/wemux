const path = require('node:path')
const { readFileSync } = require('node:fs')
const {
  HOST_NATIVE_SIGN_PATH,
  MAC_MINIMUM_SYSTEM_VERSION,
  MEETING_RUNTIME_SIGN_PATH,
  createMacPackagingHooks,
  shouldSignMac,
} = require('./mac-packaging.cjs')
const {
  DMG_BACKGROUND_FILE,
  DMG_CONTENTS,
  DMG_ICON_SIZE,
  DMG_ICON_TEXT_SIZE,
  DMG_VOLUME_NAME,
  DMG_WINDOW,
  LINUX_EXECUTABLE_NAME,
  MAC_APP_NAME,
  WINDOWS_EXECUTABLE_NAME,
} = require('./dmg-layout.cjs')

const repoRoot = path.resolve(__dirname, '../..')
const productPackage = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
const runtimeBinary = process.platform === 'win32'
  ? path.join(repoRoot, 'apps/meeting-runtime/native/build/Release/wemux-meeting-runtime.exe')
  : path.join(repoRoot, 'apps/meeting-runtime/native/build/wemux-meeting-runtime')
const shouldNotarize = Boolean(
  (process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID) ||
    (process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER),
)
// Community builds run unsigned when no certificate secret is provided.
// Signing is enabled per-platform by CSC_* secrets or a keychain identity
// selected via CSC_NAME in the building workflow.
const macSigningEnabled = shouldSignMac(process.env)
const macPackagingHooks = createMacPackagingHooks({ repoRoot })

// Update-feed target: set WEMUX_DESKTOP_PUBLISH_URL (generic provider, e.g. a
// self-hosted R2 download base) to emit latest*.yml pointing there; default is
// the public GitHub Releases channel.
const publishTargets = process.env.WEMUX_DESKTOP_PUBLISH_URL?.trim()
  ? [{ provider: 'generic', url: process.env.WEMUX_DESKTOP_PUBLISH_URL.trim().replace(/\/+$/, '') }]
  : [{ provider: 'github', owner: 'wemux-ai', repo: 'wemux' }]

module.exports = {
  appId: 'com.wemux.app',
  productName: 'Wemux',
  // 包名是 scoped（@wemux/desktop），electron-builder 会拿它当可执行文件名，
  // '@' 和 '/' 在 AppImage 路径里不合法 —— 显式指定安全名称。
  // Linux keeps `wemux-desktop` so AppImage paths stay compatible. Windows
  // overrides this to `Wemux` (`Wemux.exe` under Programs\Wemux); NSIS
  // include migrates 0.3.136 `wemux-desktop` installs. macOS overrides this
  // to `Wemux` so the bundle is `Wemux.app` with CFBundleExecutable=Wemux.
  executableName: LINUX_EXECUTABLE_NAME,
  extraMetadata: {
    version: productPackage.version,
    description: 'Wemux desktop client',
  },
  directories: {
    output: 'dist',
    buildResources: 'assets/icons',
  },
  files: [
    'src/main.mjs',
    'src/app-protocol.mjs',
    'src/desktop-server-url.mjs',
    'src/agent-cursor/**',
    'src/desktop-web-target.mjs',
    'src/desktop-updater.mjs',
    'src/desktop-app-behavior.mjs',
    'src/desktop-quit-guard.mjs',
    'src/local-node-control.mjs',
    'src/local-worker.mjs',
    'src/computer-host.mjs',
    'src/computer-host-shortcuts.mjs',
    'src/computer-host-control-indicator.mjs',
    'src/overlays/**',
    'src/windows-app-identity.mjs',
    'src/windows-window-chrome.mjs',
    'src/preload.cjs',
    'package.json',
  ],
  extraResources: [
    {
      from: '../web/native-static',
      to: 'web',
    },
    {
      from: 'assets/icons/icon.png',
      to: 'icon.png',
    },
    {
      from: runtimeBinary,
      to: `meeting-runtime/${path.basename(runtimeBinary)}`,
    },
  ],
  protocols: [
    {
      name: 'Wemux deep link',
      schemes: ['wemux'],
    },
  ],
  asar: true,
  npmRebuild: false,
  publish: publishTargets,
  beforePack: macPackagingHooks.beforePack,
  afterPack: macPackagingHooks.afterPack,
  afterSign: macPackagingHooks.afterSign,
  mac: {
    executableName: MAC_APP_NAME,
    category: 'public.app-category.productivity',
    icon: 'assets/icons/icon.icns',
    identity: macSigningEnabled ? undefined : null,
    hardenedRuntime: macSigningEnabled,
    gatekeeperAssess: false,
    entitlements: 'assets/macos/entitlements.mac.plist',
    entitlementsInherit: 'assets/macos/entitlements.mac.inherit.plist',
    binaries: [
      HOST_NATIVE_SIGN_PATH,
      MEETING_RUNTIME_SIGN_PATH,
    ],
    minimumSystemVersion: MAC_MINIMUM_SYSTEM_VERSION,
    extendInfo: {
      CFBundleName: MAC_APP_NAME,
      CFBundleDisplayName: MAC_APP_NAME,
      NSMicrophoneUsageDescription: 'Wemux uses the microphone for local meeting transcription.',
      NSScreenCaptureUsageDescription: 'Wemux captures this Mac display only after you enable Computer Use and grant Screen Recording.',
    },
    notarize: shouldNotarize,
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ],
  },
  dmg: {
    title: DMG_VOLUME_NAME,
    artifactName: '${productName}-${version}-${arch}.${ext}',
    background: DMG_BACKGROUND_FILE,
    iconSize: DMG_ICON_SIZE,
    iconTextSize: DMG_ICON_TEXT_SIZE,
    window: DMG_WINDOW,
    contents: DMG_CONTENTS,
    format: 'UDZO',
  },
  win: {
    executableName: WINDOWS_EXECUTABLE_NAME,
    icon: 'assets/icons/icon.ico',
    target: [{ target: 'nsis', arch: ['x64'] }],
    artifactName: '${productName}-${version}-${arch}-setup.${ext}',
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    include: 'nsis/installer.nsh',
    shortcutName: 'Wemux',
  },
  linux: {
    executableName: LINUX_EXECUTABLE_NAME,
    icon: 'assets/icons/icon.png',
    category: 'Development',
    target: [{ target: 'AppImage', arch: ['x64'] }],
    artifactName: '${productName}-${version}-${arch}.${ext}',
  },
}
