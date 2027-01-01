// [INPUT]: Active native shell detection (React Native WebView bridge) and the signed-in auth token from AuthProvider.
// [OUTPUT]: Registers/unregisters the device push token through the mobile shell bridge without handling raw push tokens in web code.
// [POS]: Web-side trigger for mobile push registration; no-op in browsers and the Electron desktop shell.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { invokeNativeShell, isReactNativeMobileClient } from './native-client'

export type MobilePushRegisterResult = {
  registered?: boolean
  reason?: string
  id?: string
} | null

/** Ask the mobile shell to request permission, fetch the APNs/FCM token, and bind it to the current account. */
export const syncMobilePushRegistration = async (token: string | null): Promise<MobilePushRegisterResult> => {
  if (!isReactNativeMobileClient() || typeof window === 'undefined') {
    return null
  }
  try {
    const accessToken = token?.trim() ?? ''
    if (!accessToken) {
      await invokeNativeShell('push_unregister')
      return null
    }
    return await invokeNativeShell<MobilePushRegisterResult>('push_register', {
      apiBaseUrl: window.location.origin,
      accessToken,
    })
  } catch {
    return null
  }
}

/** Best-effort unbind on logout; the shell falls back to its cached registration. */
export const unregisterMobilePush = async (): Promise<void> => {
  if (!isReactNativeMobileClient() || typeof window === 'undefined') {
    return
  }
  try {
    await invokeNativeShell('push_unregister')
  } catch {
    // Push unbind must never block logout.
  }
}
