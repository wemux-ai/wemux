// [INPUT]: Platform name, __DEV__ flag, optional EXPO_PUBLIC_WEMUX_APP_URL override
// [OUTPUT]: WebView entry URL for the mobile shell
// [POS]: Pure URL resolution shared by App.tsx and mobile unit tests; no native or network side effects
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const PRODUCTION_MOBILE_APP_URL = 'https://wemux.ai/chat'
export const ANDROID_EMULATOR_DEV_APP_URL = 'http://10.0.2.2:15173/chat'
export const IOS_SIMULATOR_DEV_APP_URL = 'http://127.0.0.1:15173/chat'

type ResolveMobileAppUrlOptions = {
  platform: string
  dev: boolean
  configuredUrl?: string
}

/** Resolve the WebView entry URL from the Expo public env override or platform defaults. */
export const resolveMobileAppUrl = (options: ResolveMobileAppUrlOptions): string => {
  const configuredUrl = options.configuredUrl?.trim()
  if (configuredUrl) return configuredUrl
  if (!options.dev) return PRODUCTION_MOBILE_APP_URL
  return options.platform === 'android' ? ANDROID_EMULATOR_DEV_APP_URL : IOS_SIMULATOR_DEV_APP_URL
}
