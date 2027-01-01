// [INPUT]: Expo Linking/Notifications, react-native-webview, src/app-url, src/auth-handoff, src/deep-link-delivery, src/injected-bridge, src/native-bridge, src/push-notifications, src/system-auth
// [OUTPUT]: Android/iOS WebView shell with injected window.__WEMUX_MOBILE__ bridge, single-delivery deep links, push permission/token registration, notification-click routing, system-browser auth return and update events
// [POS]: Mobile native entry shell; owns the WebView container and bridge wiring, not product UI or control-plane state
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import * as Linking from 'expo-linking'
import * as Notifications from 'expo-notifications'
import { StatusBar } from 'expo-status-bar'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview'
import { resolveMobileAppUrl } from './src/app-url'
import { isMobileAuthCallbackUrl } from './src/auth-handoff'
import { createDeepLinkDelivery } from './src/deep-link-delivery'
import { buildInjectedNativeBridge } from './src/injected-bridge'
import { handleMobileBridgeRequest, type MobileBridgeRequest } from './src/native-bridge'
import {
  createMobilePushController,
  isMobilePushBridgeCommand,
  MOBILE_PUSH_CHANNEL_ID,
  toMobilePushDeepLink,
  type MobilePushController,
} from './src/push-notifications'
import {
  createSystemBrowserAuth,
  type MobileAuthSession,
} from './src/system-auth'

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
})

const appUrl = resolveMobileAppUrl({
  platform: Platform.OS,
  dev: __DEV__,
  configuredUrl: process.env.EXPO_PUBLIC_WEMUX_APP_URL,
})

const serializeInjectedEvent = (eventName: string, detail: unknown) => `
window.dispatchEvent(new CustomEvent(${JSON.stringify(eventName)}, { detail: ${JSON.stringify(detail)} }));
true;
`

export default function App() {
  const webViewRef = useRef<WebView>(null)
  const webReadyRef = useRef(false)
  const pendingAuthSession = useRef<MobileAuthSession | null>(null)
  const pendingAuthFailure = useRef<string | null>(null)
  const pushControllerRef = useRef<MobilePushController | null>(null)
  const [canGoBack, setCanGoBack] = useState(false)
  const [loadError, setLoadError] = useState('')
  const injectedBridge = useMemo(
    () => buildInjectedNativeBridge(Platform.OS),
    [],
  )
  const systemAuth = useMemo(() => createSystemBrowserAuth({
    fetch: (...args) => fetch(...args),
    openUrl: (url) => Linking.openURL(url),
  }), [])

  const injectAuthSession = (session: MobileAuthSession) => {
    if (!webReadyRef.current || !webViewRef.current) {
      pendingAuthSession.current = session
      return
    }
    pendingAuthSession.current = null
    pendingAuthFailure.current = null
    const redirectPath = session.user.onboardingCompletedAt || session.user.onboardingDismissedAt
      ? '/dashboard'
      : '/onboarding'
    const userJson = JSON.stringify(session.user)
    webViewRef.current.injectJavaScript(`
try {
  localStorage.setItem('auth_token', ${JSON.stringify(session.token)});
  localStorage.setItem('user', ${JSON.stringify(userJson)});
  window.location.replace(${JSON.stringify(redirectPath)});
} catch (error) {}
true;
`)
  }

  const injectAuthFailure = (reason: string) => {
    if (!webReadyRef.current || !webViewRef.current) {
      pendingAuthFailure.current = reason
      return
    }
    pendingAuthFailure.current = null
    webViewRef.current.injectJavaScript(serializeInjectedEvent('wemux-mobile-auth', {
      status: 'failed',
      reason,
    }))
  }

  const flushPendingAuth = () => {
    if (pendingAuthSession.current) {
      injectAuthSession(pendingAuthSession.current)
      return
    }
    if (pendingAuthFailure.current) {
      injectAuthFailure(pendingAuthFailure.current)
    }
  }

  const handleAuthCallback = (url: string) => {
    void systemAuth.completeSystemBrowserAuth(url).then((result) => {
      if (result.status === 'completed') {
        injectAuthSession(result.session)
        return
      }
      if (result.status === 'ignored') {
        return
      }
      injectAuthFailure(result.status === 'failed' ? result.reason : result.status)
    }).catch(() => {
      injectAuthFailure('auth_failed')
    })
  }

  const [deepLinkDelivery] = useState(() =>
    createDeepLinkDelivery({
      getInitialURL: async () => {
        const url = await Linking.getInitialURL()
        if (url && isMobileAuthCallbackUrl(url)) {
          handleAuthCallback(url)
          return null
        }
        return url
      },
      addUrlListener: (listener) => {
        const subscription = Linking.addEventListener('url', ({ url }) => {
          if (isMobileAuthCallbackUrl(url)) {
            handleAuthCallback(url)
            return
          }
          listener(url)
        })
        return () => subscription.remove()
      },
      inject: (urls) => {
        webViewRef.current?.injectJavaScript(`
window.__WEMUX_MOBILE_DISPATCH_DEEP_LINK__?.(${JSON.stringify(urls)});
true;
`)
      },
    }),
  )

  useEffect(() => {
    deepLinkDelivery.start()
    return () => deepLinkDelivery.stop()
  }, [deepLinkDelivery])

  useEffect(() => {
    const controller = createMobilePushController({
      platform: Platform.OS,
      getPermissionsAsync: () => Notifications.getPermissionsAsync(),
      requestPermissionsAsync: () => Notifications.requestPermissionsAsync(),
      getDevicePushTokenAsync: () => Notifications.getDevicePushTokenAsync(),
      ensureAndroidChannel: async () => {
        if (Platform.OS !== 'android') return
        await Notifications.setNotificationChannelAsync(MOBILE_PUSH_CHANNEL_ID, {
          name: 'Wemux 通知',
          importance: Notifications.AndroidImportance.HIGH,
          vibrationPattern: [0, 250, 250, 250],
          lightColor: '#34d399',
        })
      },
      fetch: (url, init) => fetch(url, init as RequestInit),
      deliverRoute: (route) => {
        const deepLink = toMobilePushDeepLink(route) ?? 'wemux:///chat'
        deepLinkDelivery.receive(deepLink)
      },
    })
    pushControllerRef.current = controller
    void controller.initialize()
    const responseSubscription = Notifications.addNotificationResponseReceivedListener((response) => {
      controller.handleNotificationResponse(response)
    })
    // Cold start from a notification click: queue the route until the WebView is ready.
    void Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (response) controller.handleNotificationResponse(response)
      })
      .catch(() => undefined)
    const tokenSubscription = Notifications.addPushTokenListener((token) => {
      void controller.refreshRegistration(token?.data)
    })
    return () => {
      responseSubscription.remove()
      tokenSubscription.remove()
      pushControllerRef.current = null
    }
  }, [deepLinkDelivery])

  useEffect(() => {
    if (Platform.OS !== 'android') return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!canGoBack) return false
      webViewRef.current?.goBack()
      return true
    })
    return () => subscription.remove()
  }, [canGoBack])

  const handleBridgeMessage = async (event: WebViewMessageEvent) => {
    let request: MobileBridgeRequest
    try {
      request = JSON.parse(event.nativeEvent.data) as MobileBridgeRequest
      if (request.type !== 'invoke' || typeof request.id !== 'string' || typeof request.command !== 'string') {
        return
      }
    } catch {
      return
    }

    const response = request.command === 'start_system_auth'
      ? await (async () => {
          try {
            const args = request.args ?? {}
            const result = await systemAuth.startSystemBrowserAuth({
              apiBaseUrl: typeof args.apiBaseUrl === 'string' ? args.apiBaseUrl : '',
              turnstileToken: typeof args.turnstileToken === 'string' && args.turnstileToken.trim()
                ? args.turnstileToken.trim()
                : undefined,
              dev: __DEV__,
              appUrl,
            })
            return { id: request.id, result }
          } catch (error) {
            return { id: request.id, error: error instanceof Error ? error.message : String(error) }
          }
        })()
      : isMobilePushBridgeCommand(request.command)
        ? await (async () => {
            try {
              const controller = pushControllerRef.current
              if (!controller) throw new Error('push controller unavailable')
              const result = await controller.handleBridgeCommand(request.command, request.args ?? {})
              return { id: request.id, result }
            } catch (error) {
              return { id: request.id, error: error instanceof Error ? error.message : String(error) }
            }
          })()
        : await handleMobileBridgeRequest(
            request,
            () => deepLinkDelivery.takePending(),
          )
    webViewRef.current?.injectJavaScript(serializeInjectedEvent('wemux-mobile-response', response))
    if (request.command === 'install_update' && !response.error) {
      webViewRef.current?.injectJavaScript(`
window.__WEMUX_MOBILE_DISPATCH_UPDATE__?.({ type: 'installed' });
true;
`)
    }
  }

  const handleNavigationChange = (navigation: WebViewNavigation) => {
    setCanGoBack(navigation.canGoBack)
  }

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      <WebView
        ref={webViewRef}
        source={{ uri: appUrl }}
        style={styles.webView}
        containerStyle={styles.webViewContainer}
        injectedJavaScriptBeforeContentLoaded={injectedBridge}
        onMessage={(event) => void handleBridgeMessage(event)}
        onNavigationStateChange={handleNavigationChange}
        onLoadStart={() => {
          setLoadError('')
          webReadyRef.current = false
          deepLinkDelivery.setWebReady(false)
        }}
        onLoadEnd={() => {
          webReadyRef.current = true
          deepLinkDelivery.setWebReady(true)
          flushPendingAuth()
        }}
        onError={(event) => setLoadError(event.nativeEvent.description || 'Unable to load Wemux')}
        onHttpError={(event) => setLoadError(`HTTP ${event.nativeEvent.statusCode}`)}
        onContentProcessDidTerminate={() => webViewRef.current?.reload()}
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        originWhitelist={['http://*', 'https://*', 'wemux://*']}
        startInLoadingState
        renderLoading={() => (
          <View style={styles.centered}>
            <ActivityIndicator color="#34d399" />
          </View>
        )}
      />
      {loadError ? (
        <View style={styles.errorOverlay}>
          <Text style={styles.errorTitle}>无法连接 Wemux</Text>
          <Text style={styles.errorMessage}>{loadError}</Text>
          <Text style={styles.errorUrl}>{appUrl}</Text>
          <Pressable style={styles.retryButton} onPress={() => webViewRef.current?.reload()}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#09090b',
  },
  webViewContainer: {
    flex: 1,
    backgroundColor: '#09090b',
  },
  webView: {
    flex: 1,
    backgroundColor: '#09090b',
  },
  centered: {
    position: 'absolute',
    inset: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#09090b',
  },
  errorOverlay: {
    position: 'absolute',
    inset: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    backgroundColor: '#09090b',
  },
  errorTitle: {
    color: '#fafafa',
    fontSize: 18,
    fontWeight: '600',
  },
  errorMessage: {
    marginTop: 10,
    color: '#a1a1aa',
    fontSize: 14,
    textAlign: 'center',
  },
  errorUrl: {
    marginTop: 8,
    color: '#52525b',
    fontSize: 11,
    textAlign: 'center',
  },
  retryButton: {
    marginTop: 20,
    borderRadius: 6,
    backgroundColor: '#f4f4f5',
    paddingHorizontal: 18,
    paddingVertical: 9,
  },
  retryText: {
    color: '#18181b',
    fontSize: 14,
    fontWeight: '600',
  },
})
