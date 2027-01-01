// [INPUT]: Expo app config and generated AndroidManifest.xml
// [OUTPUT]: Android <queries> entries for camera capture and document picker used by react-native-webview file inputs
// [POS]: Expo config plugin for mobile upload/camera capture; intentionally does NOT declare CAMERA permission because
//        react-native-webview hides the camera chooser when CAMERA is declared but not runtime-granted, while delegating
//        to the system camera app works without the permission.
const { withAndroidManifest } = require('expo/config-plugins')

const QUERY_ACTIONS = [
  'android.media.action.IMAGE_CAPTURE',
  'android.intent.action.GET_CONTENT',
]

const applyMobileCaptureManifest = (androidManifest) => {
  const manifest = androidManifest.manifest
  const queries = manifest.queries ?? (manifest.queries = [])
  const query = queries.find((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    ?? (queries[0] = {})
  const intents = query.intent ?? (query.intent = [])
  for (const action of QUERY_ACTIONS) {
    const exists = intents.some((intent) => (intent.action ?? []).some((entry) => entry.$?.['android:name'] === action))
    if (!exists) {
      intents.push({ action: [{ $: { 'android:name': action } }] })
    }
  }
  return androidManifest
}

module.exports = (config) => withAndroidManifest(config, (nextConfig) => {
  nextConfig.modResults = applyMobileCaptureManifest(nextConfig.modResults)
  return nextConfig
})

module.exports.applyMobileCaptureManifest = applyMobileCaptureManifest
module.exports.QUERY_ACTIONS = QUERY_ACTIONS
