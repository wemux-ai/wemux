// [INPUT]: Login requests, Turnstile widget state, the current window origin, and desktop system-browser Google handoff callbacks.
// [OUTPUT]: Login page with Google as the primary action and email as the secondary path.
// [POS]: Login page. Google OAuth stays available even when Turnstile is loading; the widget is skipped only on wemux-app://local. Bundled Electron Google login uses the OS browser handoff.
// [PROTOCOL]: Update this header when login layout or Turnstile gating changes, then check apps/web/AGENTS.md. Desktop non-mac login uses a compact card so the default Electron window does not look sparse.

import { useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { ArrowRight, CheckCircle2 } from 'lucide-react'
import { ServerSelector } from '../components/auth/server-selector'
import { CommunityLinkList } from '../components/community-join-dialog'
import { Button } from '../components/ui/button'
import { api, consumeAuthNotice, consumeAuthRedirectLoopGuard, markAuthBridgeSucceeded, type DevLoginAccountSummary, type GoogleBridgeResponse } from '../lib/api'
import { isCommunityEdition, useAppBrand } from '../lib/app-brand'
import { useAuth } from '../lib/auth-context'
import { useTranslation } from '../lib/i18n/react'
import {
  isGoogleLoginButtonDisabled,
  resolveCurrentLoginOrigin,
  shouldEnforceLoginTurnstile,
  shouldRenderLoginTurnstile,
} from '../lib/login-turnstile'
import {
  DevAccountsPanel,
  EmailPasswordPanel,
  ErrorMessage,
  GoogleGIcon,
  LoadingNotice,
  TurnstilePanel,
} from './-login-page-sections'
import { buildNoIndexHead } from '../lib/marketing-site'
import {
  completeDesktopSystemGoogleLogin,
  DESKTOP_AUTH_CALLBACK_EVENT,
  startDesktopSystemGoogleLogin,
} from '../lib/desktop-system-auth'
import {
  consumePendingDesktopAuthCallbackUrl,
  invokeNativeShellOrThrow,
  isCompactDesktopLoginClient,
  isElectronDesktopClient,
  isMacNativeClient,
  isNativeClient,
  isReactNativeMobileClient,
} from '../lib/native-client'
import { isDesktopServerLocked, resolveAbsoluteApiUrl, resolveCanonicalLoopbackUrl } from '../lib/runtime-config'
import { cn } from '../lib/utils'

export const Route = createFileRoute('/login')({
  head: () => buildNoIndexHead({
    title: 'Log In to Wemux',
    description: 'Sign in to the Wemux control plane to manage AI coding delivery, workers, and review flows.',
  }),
  component: LoginPage,
})

const getErrorMessage = (error: unknown, fallback: string) => {
  if (error instanceof Error) {
    return error.message
  }

  return fallback
}

const getOAuthErrorCode = () => {
  if (typeof window === 'undefined') {
    return ''
  }

  return new URLSearchParams(window.location.search).get('error') ?? ''
}

const clearOAuthErrorCode = () => {
  if (typeof window === 'undefined') {
    return
  }

  const url = new URL(window.location.href)
  url.searchParams.delete('error')
  window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`)
}

const resolveCurrentWindowUrl = (path: string) => {
  if (typeof window === 'undefined') {
    return path
  }

  return new URL(path, window.location.origin).toString()
}

export function LoginPage() {
  const { language, t } = useTranslation()
  const tr = (zh: string, en: string) => language === 'zh' ? zh : en
  const { login: authLogin } = useAuth()
  const [loading, setLoading] = useState(false)
  const [checkingSession, setCheckingSession] = useState(true)
  const [error, setError] = useState('')
  const [hasOAuthError, setHasOAuthError] = useState(() => Boolean(getOAuthErrorCode()))
  const [devAccountsLoading, setDevAccountsLoading] = useState(true)
  const [devAccounts, setDevAccounts] = useState<DevLoginAccountSummary[]>([])
  const [emailConfigured, setEmailConfigured] = useState(true)
  const [googleConfigured, setGoogleConfigured] = useState(false)
  const [turnstileSiteKey, setTurnstileSiteKey] = useState('')
  const [turnstileToken, setTurnstileToken] = useState('')
  const [turnstileMessage, setTurnstileMessage] = useState('')
  const [turnstileResetKey, setTurnstileResetKey] = useState(0)
  const loginOrigin = resolveCurrentLoginOrigin()
  const isTurnstileEnabled = Boolean(turnstileSiteKey)
  const isTurnstileVisible = shouldRenderLoginTurnstile({
    turnstileEnabled: isTurnstileEnabled,
    origin: loginOrigin,
  })
  const isTurnstileRequired = shouldEnforceLoginTurnstile({
    turnstileEnabled: isTurnstileEnabled,
    origin: loginOrigin,
  })
  const isMacNative = isMacNativeClient()
  const isNativeShell = isNativeClient()
  const isReactNativeMobile = isReactNativeMobileClient()
  const isElectronDesktop = isElectronDesktopClient()
  const isCompactDesktopLogin = isCompactDesktopLoginClient()

  const redirectAfterLogin = (response: NonNullable<GoogleBridgeResponse['user']>) => {
    window.location.href = response.onboardingCompletedAt || response.onboardingDismissedAt ? '/dashboard' : '/onboarding'
  }

  const tryBridgeSession = async () => {
    setLoading(true)
    try {
      const response = await api.bridgeGoogleSession()
      if (!response.user || !response.token) {
        throw new Error(response.message || tr('登录结果无效。', 'Invalid login result.'))
      }

      markAuthBridgeSucceeded()
      authLogin(response.user, response.token)
      redirectAfterLogin(response.user)
    } catch (error) {
      const status = typeof error === 'object' && error && 'status' in error ? (error as { status?: number }).status : undefined
      const payload = typeof error === 'object' && error && 'payload' in error ? (error as { payload?: GoogleBridgeResponse }).payload : undefined

      if (status === 401 || payload?.needsLogin) {
        if (!hasOAuthError) {
          setError('')
        }
        return
      }

      setError(getErrorMessage(error, tr('登录失败，请稍后再试。', 'Login failed. Please try again later.')))
    } finally {
      setLoading(false)
      setCheckingSession(false)
    }
  }

  useEffect(() => {
    let cancelled = false

    void api.listDevLoginAccounts()
      .then((response) => {
        if (!cancelled) {
          setDevAccounts(response.enabled ? response.accounts : [])
          setTurnstileSiteKey(response.turnstile?.enabled ? response.turnstile.siteKey : '')
          if (response.email) {
            setEmailConfigured(response.email.configured)
          }
          if (response.google) {
            setGoogleConfigured(response.google.configured)
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDevAccounts([])
          setTurnstileSiteKey('')
        }
      })
      .finally(() => {
        if (!cancelled) {
          setDevAccountsLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const canonicalUrl = resolveCanonicalLoopbackUrl()
    if (canonicalUrl) {
      window.location.replace(canonicalUrl)
    }
  }, [])

  useEffect(() => {
    const oauthError = getOAuthErrorCode()
    if (oauthError === 'state_mismatch') {
      setError(tr(
        'Google 登录状态已丢失。请从当前 hybrid 默认地址重新发起登录，不要在 localhost、127.0.0.1 和局域网 IP 之间来回切换。',
        'Google sign-in state was lost. Restart sign-in from the current hybrid default origin and avoid switching between localhost, 127.0.0.1, and LAN IPs.',
      ))
      if (isTurnstileVisible) {
        setTurnstileToken('')
        setTurnstileResetKey((current) => current + 1)
      }
      clearOAuthErrorCode()
      return
    }

    if (oauthError === 'please_restart_the_process') {
      setError(tr(
        '登录流程已过期，请重新点击 Google 登录。',
        'The sign-in flow expired. Please click Google sign-in again.',
      ))
      if (isTurnstileVisible) {
        setTurnstileToken('')
        setTurnstileResetKey((current) => current + 1)
      }
      clearOAuthErrorCode()
      return
    }

    const notice = consumeAuthNotice()
    if (notice) {
      setError(notice)
    }
  }, [isTurnstileVisible, language])

  useEffect(() => {
    if (resolveCanonicalLoopbackUrl()) {
      return
    }

    // 防 401 强制登出 ↔ 自动 bridge 的无限循环：上一次被 401 踢到登录页后，
    // 自动恢复登录成功，但又被同一接口 401 踢回，说明不是单纯 token 过期。
    // 此时熔断自动恢复，停在登录表单由用户手动操作。
    if (consumeAuthRedirectLoopGuard()) {
      setCheckingSession(false)
      return
    }

    void tryBridgeSession()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!isReactNativeMobile || typeof window === 'undefined') {
      return
    }
    const onMobileAuth = (event: Event) => {
      const detail = (event as CustomEvent<{ status?: string; reason?: string }>).detail
      if (detail?.status !== 'failed') {
        return
      }
      setLoading(false)
      setHasOAuthError(true)
      setError(language === 'zh' ? '系统浏览器登录未完成，请重试。' : 'System browser sign-in did not finish. Please try again.')
    }
    window.addEventListener('wemux-mobile-auth', onMobileAuth)
    return () => window.removeEventListener('wemux-mobile-auth', onMobileAuth)
  }, [isReactNativeMobile, language])

  useEffect(() => {
    if (!isElectronDesktop || typeof window === 'undefined') {
      return
    }

    const finishDesktopGoogleLogin = (rawUrl: string) => {
      setLoading(true)
      void completeDesktopSystemGoogleLogin(rawUrl)
        .then((response) => {
          if (!response.user || !response.token) {
            throw new Error(response.message || tr('登录结果无效。', 'Invalid login result.'))
          }
          markAuthBridgeSucceeded()
          authLogin(response.user, response.token)
          redirectAfterLogin(response.user)
        })
        .catch((error) => {
          setHasOAuthError(true)
          setError(getErrorMessage(error, tr('系统浏览器登录未完成，请重试。', 'System browser sign-in did not finish. Please try again.')))
          setLoading(false)
        })
    }

    const onDesktopAuth = (event: Event) => {
      const rawUrl = (event as CustomEvent<{ url?: string }>).detail?.url
      consumePendingDesktopAuthCallbackUrl()
      if (!rawUrl) return
      finishDesktopGoogleLogin(rawUrl)
    }

    window.addEventListener(DESKTOP_AUTH_CALLBACK_EVENT, onDesktopAuth)
    const pendingUrl = consumePendingDesktopAuthCallbackUrl()
    if (pendingUrl) finishDesktopGoogleLogin(pendingUrl)
    return () => window.removeEventListener(DESKTOP_AUTH_CALLBACK_EVENT, onDesktopAuth)
    // The login helpers close over the current language and auth handlers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isElectronDesktop, language])

  const handleGoogleLogin = async () => {
    const canonicalUrl = resolveCanonicalLoopbackUrl()
    if (canonicalUrl) {
      window.location.replace(canonicalUrl)
      return
    }

    setHasOAuthError(false)
    setError('')
    setTurnstileMessage('')
    setLoading(true)
    if (isReactNativeMobile) {
      try {
        const started = await invokeNativeShellOrThrow<{ opened?: boolean }>('start_system_auth', {
          apiBaseUrl: resolveAbsoluteApiUrl(''),
        })
        if (!started?.opened) {
          throw new Error(tr('无法打开系统浏览器登录，请稍后再试。', 'Unable to open system browser sign-in. Please try again later.'))
        }
      } catch (error) {
        setError(getErrorMessage(error, tr('无法打开系统浏览器登录，请稍后再试。', 'Unable to open system browser sign-in. Please try again later.')))
      } finally {
        setLoading(false)
      }
      return
    }
    if (isElectronDesktop) {
      try {
        await startDesktopSystemGoogleLogin()
      } catch (error) {
        setError(getErrorMessage(error, tr('无法打开系统浏览器登录，请稍后再试。', 'Unable to open system browser sign-in. Please try again later.')))
      } finally {
        setLoading(false)
      }
      return
    }
    try {
      const redirectUrl = await api.startGoogleSocialLogin({
        callbackURL: resolveCurrentWindowUrl('/login'),
        errorCallbackURL: resolveCurrentWindowUrl('/login'),
      })

      window.location.assign(redirectUrl)
    } catch (error) {
      setError(getErrorMessage(error, tr('登录失败，请稍后再试。', 'Login failed. Please try again later.')))
      setLoading(false)
    }
  }

  const handleDevLogin = async (accountId: string) => {
    setHasOAuthError(false)
    setError('')
    setLoading(true)
    try {
      const response = await api.loginWithDevAccount(accountId)
      authLogin(response.user, response.token)
      redirectAfterLogin(response.user)
    } catch (error) {
      setError(getErrorMessage(error, tr('测试账号登录失败，请稍后再试。', 'Dev account sign-in failed. Please try again later.')))
      setLoading(false)
    }
  }

  const loginBrand = useAppBrand()
  const communityLogin = isCommunityEdition(loginBrand)
  const title = communityLogin
    ? tr('登录 Wemux 社区版', 'Sign in to Wemux Community')
    : tr('登录 Wemux', 'Sign in to Wemux')
  const subtitle = tr('使用 Google 或邮箱继续。', 'Continue with Google or email.')
  const googleLoginDisabled = isGoogleLoginButtonDisabled({ loading, googleConfigured })

  const handlePasswordLoginSuccess = (user: NonNullable<GoogleBridgeResponse['user']>, token: string) => {
    markAuthBridgeSucceeded()
    authLogin(user, token)
    redirectAfterLogin(user)
  }

  const resetTurnstile = () => {
    if (!isTurnstileVisible) {
      return
    }
    setTurnstileToken('')
    setTurnstileResetKey((current) => current + 1)
  }

  return (
    <div className={cn(
      'min-h-[100dvh] text-zinc-100',
      isMacNative
        ? 'relative bg-transparent md:grid md:grid-cols-[minmax(0,1fr)_minmax(400px,0.72fr)]'
        : isCompactDesktopLogin
          ? 'flex items-center justify-center overflow-y-auto bg-zinc-950 px-3 py-4'
          : 'flex items-center justify-center overflow-y-auto bg-zinc-950 px-4 py-8',
    )}>
      {isMacNative ? <div data-native-drag-region="deep" className="fixed inset-x-0 top-0 z-50 h-11" /> : null}

      {isMacNative ? (
        <section
          data-native-drag-region="deep"
          className="relative hidden min-h-screen overflow-hidden border-r border-white/[0.055] px-12 pb-10 pt-20 md:flex md:flex-col lg:px-16"
        >
          <div className="max-w-xl">
            <div className="flex items-center gap-3">
              <img src="/logo.svg" alt="" className="h-9 w-9 rounded-lg" />
              <span className="text-lg font-semibold text-zinc-100">Wemux</span>
            </div>
            <p className="mt-10 max-w-lg text-3xl font-semibold leading-tight text-zinc-50 lg:text-4xl">
              {tr('让任务、Bot 与工作区在同一个交付界面协作。', 'Bring tasks, bots, and workspaces into one delivery surface.')}
            </p>
            <p className="mt-4 max-w-lg text-sm leading-6 text-zinc-400">
              {tr('从需求分派到代码、日志和评审，桌面端持续连接你的执行环境。', 'From dispatch to code, logs, and review, the desktop app stays connected to your execution environment.')}
            </p>
            <div className="mt-8 space-y-3 text-sm text-zinc-300">
              {[
                tr('统一查看任务与工作区状态', 'See task and workspace status together'),
                tr('实时跟踪 Bot 执行过程', 'Track bot execution in real time'),
                tr('集中审阅代码与交付结果', 'Review code and delivery results in one place'),
              ].map((item) => (
                <div key={item} className="flex items-center gap-2.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>{item}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      <main className={cn(
        'flex items-center justify-center',
        isMacNative ? 'min-h-screen overflow-y-auto bg-[#09090b] px-8 py-16 md:px-10' : 'w-full',
      )}>
      <div
        data-testid={isCompactDesktopLogin ? 'desktop-login-card' : undefined}
        className={cn(
          'w-full',
          isCompactDesktopLogin
            ? 'max-w-[20.5rem] space-y-3 rounded-lg border border-zinc-800/80 bg-zinc-950/80 px-4 py-4'
            : cn('space-y-5', isMacNative || isNativeShell ? 'max-w-sm' : 'max-w-xs'),
        )}
      >
        <header className={cn('text-center', isCompactDesktopLogin ? 'space-y-1' : 'space-y-1.5')}>
          <p className="text-xs font-medium text-emerald-300">
            {communityLogin
              ? tr('Wemux 社区版 · 开源自托管', 'Wemux Community · Open-source self-hosted')
              : t('login.workspaceBadge')}
          </p>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-50">{title}</h1>
          <p className="text-xs leading-5 text-zinc-500">{subtitle}</p>
        </header>

        {/* 原生客户端（桌面端 / 移动端）：服务器地址选择（自托管用户连自己的实例；商业锁定构建与浏览器网页不显示） */}
        {isNativeShell && !isDesktopServerLocked() ? <ServerSelector /> : null}

        {checkingSession ? <LoadingNotice /> : null}
        {!checkingSession ? (
          <div className={isCompactDesktopLogin ? 'space-y-3' : 'space-y-4'}>
            <ErrorMessage message={error} />
            {isMacNative && (devAccountsLoading || devAccounts.length > 0) ? (
              <DevAccountsPanel
                accounts={devAccounts}
                loading={devAccountsLoading}
                disabled={loading}
                onSelect={(accountId) => void handleDevLogin(accountId)}
              />
            ) : null}
            <div className="space-y-2">
              <Button
                type="button"
                data-testid="google-login-button"
                className="h-9 w-full bg-zinc-100 text-zinc-950 hover:bg-zinc-200 disabled:cursor-not-allowed disabled:bg-zinc-800/60 disabled:text-zinc-500"
                disabled={googleLoginDisabled}
                onClick={() => void handleGoogleLogin()}
              >
                <GoogleGIcon className="h-4 w-4" />
                {loading
                  ? tr('正在跳转...', 'Redirecting...')
                  : tr('使用 Google 登录', 'Sign in with Google')}
                {!googleConfigured ? null : <ArrowRight className="h-4 w-4" />}
              </Button>
              {!googleConfigured ? (
                <p className="text-center text-xs text-zinc-600">
                  {tr('未配置 Google 登录（需 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET）。', 'Google sign-in is not configured (requires GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).')}
                </p>
              ) : null}
            </div>
            <div
              data-testid="login-method-divider"
              role="separator"
              className="h-px bg-zinc-800"
            />
            {isTurnstileVisible ? (
              <TurnstilePanel
                message={turnstileMessage}
                resetKey={turnstileResetKey}
                siteKey={turnstileSiteKey}
                token={turnstileToken}
                onError={(message) => {
                  setTurnstileToken('')
                  setTurnstileMessage(message)
                }}
                onTokenChange={(token) => {
                  setTurnstileToken(token)
                  if (token) {
                    setTurnstileMessage('')
                  }
                }}
              />
            ) : null}
            <EmailPasswordPanel
              tr={tr}
              emailConfigured={emailConfigured}
              turnstileRequired={isTurnstileRequired}
              turnstileToken={turnstileToken}
              onTurnstileReset={resetTurnstile}
              onSuccess={handlePasswordLoginSuccess}
              onError={setError}
            />
            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-zinc-500">
              <CommunityLinkList language={language} className="text-emerald-400 transition hover:text-emerald-300" />
            </div>
            {!isMacNative && (devAccountsLoading || devAccounts.length > 0) ? (
              <DevAccountsPanel
                accounts={devAccounts}
                loading={devAccountsLoading}
                disabled={loading}
                onSelect={(accountId) => void handleDevLogin(accountId)}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      </main>
    </div>
  )
}
