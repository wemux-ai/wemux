const path = require('node:path')
const { readFileSync } = require('node:fs')

const productPackage = JSON.parse(readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'))
const embedDebugBundle = process.env.WEMUX_MOBILE_EMBED_DEBUG_BUNDLE === '1'
// Optional, gitignored Firebase config (google-services.json / GoogleService-Info.plist) supplied by release credentials.
const googleServicesFile = process.env.WEMUX_MOBILE_GOOGLE_SERVICES_FILE?.trim() || ''

module.exports = {
  expo: {
    name: 'Wemux',
    slug: 'wemux',
    version: productPackage.version,
    platforms: ['ios', 'android'],
    orientation: 'default',
    scheme: 'wemux',
    userInterfaceStyle: 'dark',
    icon: './assets/icon.png',
    ios: {
      supportsTablet: true,
      bundleIdentifier: 'com.wemux.app',
      ...(googleServicesFile ? { googleServicesFile } : {}),
      infoPlist: {
        NSMicrophoneUsageDescription: 'Wemux uses the microphone when you start meeting recording.',
        NSCameraUsageDescription: 'Wemux uses the camera when you take a photo to upload in chat or tasks.',
        NSPhotoLibraryUsageDescription: 'Wemux lets you choose photos from your library to upload in chat or tasks.',
      },
    },
    android: {
      package: 'com.wemux.app',
      ...(googleServicesFile ? { googleServicesFile } : {}),
      adaptiveIcon: {
        foregroundImage: './assets/icon.png',
        backgroundColor: '#09090b',
      },
      // CAMERA is intentionally not declared: react-native-webview launches the system camera app for image capture
      // without needing the permission, and declaring it without a runtime grant would hide the camera chooser.
      permissions: [
        'android.permission.POST_NOTIFICATIONS',
        'android.permission.RECORD_AUDIO',
      ],
      intentFilters: [
        {
          action: 'VIEW',
          autoVerify: false,
          data: [{ scheme: 'wemux' }],
          category: ['BROWSABLE', 'DEFAULT'],
        },
      ],
    },
    plugins: [
      ['expo-notifications', { defaultChannel: 'wemux_events', color: '#34d399' }],
      './plugins/with-meeting-listening.cjs',
      './plugins/with-mobile-capture.cjs',
      ...(embedDebugBundle ? ['./plugins/with-debug-bundle.cjs'] : []),
    ],
  },
}
