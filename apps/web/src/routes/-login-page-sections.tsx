// [INPUT]: Email/password form state, Turnstile token, and login page callbacks.
// [OUTPUT]: Email auth panel, Google icon, Turnstile panel, and supporting login notices.
// [POS]: Presentational login sections extracted from the login route so the page file stays focused on session bootstrap and layout.
// [PROTOCOL]: Update this header when login section contracts change, then check apps/web/AGENTS.md.

import { useState } from 'react'
import { ChevronDown, FlaskConical, LoaderCircle } from 'lucide-react'
import { TurnstileWidget } from '../components/auth/turnstile-widget'
import { Button } from '../components/ui/button'
import { api, type DevLoginAccountSummary, type GoogleBridgeResponse } from '../lib/api'
import { useTranslation } from '../lib/i18n/react'
import { resolveCurrentLoginOrigin, shouldRequireLoginTurnstileToken } from '../lib/login-turnstile'
import { isNativeClient } from '../lib/native-client'

const resolveCurrentWindowUrl = (path: string) => {
  if (typeof window === 'undefined') {
    return path
  }

  return new URL(path, window.location.origin).toString()
}

export function EmailPasswordPanel({
  tr,
  emailConfigured,
  turnstileRequired,
  turnstileToken,
  onTurnstileReset,
  onSuccess,
  onError,
}: {
  tr: (zh: string, en: string) => string
  emailConfigured: boolean
  turnstileRequired: boolean
  turnstileToken: string
  onTurnstileReset: () => void
  onSuccess: (user: NonNullable<GoogleBridgeResponse['user']>, token: string) => void
  onError: (message: string) => void
}) {
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login')
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState('')
  const [needsVerification, setNeedsVerification] = useState(false)

  const ensureEmailTurnstile = async () => {
    if (!turnstileRequired) {
      return
    }
    if (shouldRequireLoginTurnstileToken({
      turnstileEnabled: true,
      origin: resolveCurrentLoginOrigin(),
      token: turnstileToken,
    })) {
      throw new Error(tr('请先完成人机验证。', 'Please complete the human check first.'))
    }
    await api.prepareEmailLogin(turnstileToken)
  }

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setInfo('')
    onError('')
    try {
      await action()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const payload = typeof error === 'object' && error && 'payload' in error
        ? (error as { payload?: { code?: string; message?: string } }).payload
        : undefined
      if (payload?.code === 'EMAIL_NOT_VERIFIED') {
        setNeedsVerification(true)
        setInfo(tr('邮箱尚未验证，请查收验证邮件，或点击下方按钮重发。', 'Email is not verified yet. Check your inbox or resend the verification email below.'))
        return
      }
      onTurnstileReset()
      onError(message)
    } finally {
      setBusy(false)
    }
  }

  const handleLogin = () => run(async () => {
    if (!email.trim() || !password) {
      onError(tr('请输入邮箱和密码。', 'Please enter your email and password.'))
      return
    }
    await ensureEmailTurnstile()
    await api.signInWithEmailPassword({
      email: email.trim(),
      password,
      callbackURL: resolveCurrentWindowUrl('/login'),
    })
    const bridge = await api.bridgePasswordSession()
    if (!bridge.user || !bridge.token) {
      if (bridge.needsVerification) {
        setNeedsVerification(true)
        setInfo(tr('邮箱尚未验证，请查收验证邮件，或点击下方按钮重发。', 'Email is not verified yet. Check your inbox or resend the verification email below.'))
        return
      }
      throw new Error(bridge.message || tr('登录结果无效。', 'Invalid login result.'))
    }
    onSuccess(bridge.user, bridge.token)
  })

  const handleRegister = () => run(async () => {
    if (!email.trim() || !password) {
      onError(tr('请输入邮箱和密码。', 'Please enter your email and password.'))
      return
    }
    if (password.length < 8) {
      onError(tr('密码至少 8 位。', 'Password must be at least 8 characters.'))
      return
    }
    if (password !== confirmPassword) {
      onError(tr('两次输入的密码不一致。', 'Passwords do not match.'))
      return
    }
    await ensureEmailTurnstile()
    await api.signUpWithEmail({
      email: email.trim(),
      password,
      name: name.trim() || email.trim().split('@')[0] || 'User',
      callbackURL: resolveCurrentWindowUrl('/login'),
    })
    setMode('login')
    if (emailConfigured) {
      // 已配置真实邮件发送：进入验证流程
      setNeedsVerification(true)
      setInfo(tr('注册成功！验证邮件已发送到您的邮箱，请查收并点击验证链接（1 小时内有效）。', 'Registration succeeded! A verification email has been sent. Click the link in it within 1 hour to verify.'))
      return
    }
    // 未配置邮件发送：注册即成功，无需验证，直接登录
    setNeedsVerification(false)
    try {
      const bridge = await api.bridgePasswordSession()
      if (bridge.user && bridge.token) {
        onSuccess(bridge.user, bridge.token)
        return
      }
    } catch {
      // 自动登录失败时停留在登录表单，用户手动登录即可
    }
    setInfo(tr('注册成功！当前未配置邮件发送服务，无需邮箱验证，请直接登录。', 'Registration succeeded! No email service is configured, so no verification is needed — sign in below.'))
  })

  const handleForgot = () => run(async () => {
    if (!email.trim()) {
      onError(tr('请输入邮箱。', 'Please enter your email.'))
      return
    }
    await api.forgetPassword({ email: email.trim(), redirectTo: resolveCurrentWindowUrl('/login') })
    setInfo(tr('如果该邮箱已注册，重置密码邮件已发送，请查收。', 'If that email is registered, a password reset email has been sent.'))
  })

  const handleResendVerification = () => run(async () => {
    if (!email.trim()) {
      onError(tr('请输入邮箱。', 'Please enter your email.'))
      return
    }
    await api.requestEmailVerification({ email: email.trim(), callbackURL: resolveCurrentWindowUrl('/login') })
    setInfo(tr('验证邮件已重新发送，请查收。', 'Verification email has been resent. Please check your inbox.'))
  })

  return (
    <div className="space-y-3">
      {info ? (
        <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm leading-5 text-emerald-300">{info}</div>
      ) : null}

      {mode === 'login' ? (
        <>
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder={tr('邮箱', 'Email')}
            className="h-9 w-full rounded-lg border border-zinc-700 bg-zinc-900/60 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={tr('密码', 'Password')}
            className="h-9 w-full rounded-lg border border-zinc-700 bg-zinc-900/60 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <Button
            type="button"
            data-testid="email-login-button"
            variant="outline"
            className="h-9 w-full border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800 hover:text-zinc-50"
            disabled={busy}
            onClick={() => void handleLogin()}
          >
            {busy ? tr('登录中...', 'Signing in...') : tr('登录', 'Sign in')}
          </Button>
          <div className="flex items-center justify-between text-xs">
            <button type="button" className="text-emerald-400 hover:text-emerald-300" onClick={() => { setMode('register'); setInfo(''); onError('') }}>
              {tr('没有账号？注册', 'No account? Register')}
            </button>
            <button type="button" className="text-zinc-500 hover:text-zinc-300" onClick={() => { setMode('forgot'); setInfo(''); onError('') }}>
              {tr('忘记密码？', 'Forgot password?')}
            </button>
          </div>
          {needsVerification ? (
            <button type="button" className="w-full text-center text-xs text-emerald-400 hover:text-emerald-300" disabled={busy} onClick={() => void handleResendVerification()}>
              {tr('重新发送验证邮件', 'Resend verification email')}
            </button>
          ) : null}
        </>
      ) : null}

      {mode === 'register' ? (
        <>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={tr('名字（选填，默认取邮箱前缀）', 'Name (optional, defaults to email prefix)')}
            className="h-9 w-full rounded-lg border border-zinc-700 bg-zinc-900/60 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder={tr('邮箱', 'Email')}
            className="h-9 w-full rounded-lg border border-zinc-700 bg-zinc-900/60 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={tr('密码（至少 8 位）', 'Password (min 8 characters)' )}
            className="h-9 w-full rounded-lg border border-zinc-700 bg-zinc-900/60 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <input
            type="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            placeholder={tr('确认密码', 'Confirm password')}
            className="h-9 w-full rounded-lg border border-zinc-700 bg-zinc-900/60 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <Button
            type="button"
            variant="outline"
            className="h-9 w-full border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800 hover:text-zinc-50"
            disabled={busy}
            onClick={() => void handleRegister()}
          >
            {busy ? tr('注册中...', 'Registering...') : (emailConfigured ? tr('注册并发送验证邮件', 'Register and send verification email') : tr('注册', 'Register'))}
          </Button>
          <button type="button" className="w-full text-center text-xs text-zinc-500 hover:text-zinc-300" onClick={() => { setMode('login'); setInfo(''); onError('') }}>
            {tr('已有账号？去登录', 'Have an account? Sign in')}
          </button>
        </>
      ) : null}

      {mode === 'forgot' ? (
        <>
          <input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder={tr('邮箱', 'Email')}
            className="h-9 w-full rounded-lg border border-zinc-700 bg-zinc-900/60 px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <Button
            type="button"
            variant="outline"
            className="h-9 w-full border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800 hover:text-zinc-50"
            disabled={busy}
            onClick={() => void handleForgot()}
          >
            {busy ? tr('发送中...', 'Sending...') : tr('发送重置邮件', 'Send reset email')}
          </Button>
          <button type="button" className="w-full text-center text-xs text-zinc-500 hover:text-zinc-300" onClick={() => { setMode('login'); setInfo(''); onError('') }}>
            {tr('返回登录', 'Back to sign in')}
          </button>
        </>
      ) : null}
    </div>
  )
}

/** Google 官方四色 G 图标（品牌图标，lucide 不提供）。 */
export function GoogleGIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  )
}

export function LoadingNotice() {
  const { language } = useTranslation()
  return (
    <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/40 px-4 py-3 text-sm text-zinc-400">
      <LoaderCircle className="h-4 w-4 animate-spin" />
      {language === 'zh' ? '正在检查登录状态...' : 'Checking sign-in status...'}
    </div>
  )
}

export function ErrorMessage({ message }: { message: string }) {
  if (!message) return null

  return (
    <div className="rounded-lg border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
      {message}
    </div>
  )
}

export function TurnstilePanel({
  message,
  resetKey,
  siteKey,
  token,
  onError,
  onTokenChange,
}: {
  message: string
  resetKey: number
  siteKey: string
  token: string
  onError: (message: string) => void
  onTokenChange: (token: string) => void
}) {
  const { language } = useTranslation()

  const statusText = message || (token
    ? (language === 'zh' ? '验证成功，可以继续邮箱登录。' : 'Verification succeeded. You can continue with email.')
    : (language === 'zh' ? '邮箱登录前请完成人机验证。' : 'Complete the human check before email sign-in.'))

  return (
    <div className="min-w-0 space-y-2 rounded-lg border border-zinc-700 bg-zinc-900/60 p-2 sm:p-3">
      <TurnstileWidget
        expiredMessage={language === 'zh' ? '人机验证已过期，请重新勾选后再试。' : 'The human check expired. Please verify again.'}
        resetKey={resetKey}
        siteKey={siteKey}
        scriptErrorMessage={language === 'zh' ? '人机验证脚本加载失败，请刷新页面后重试。' : 'The human check script failed to load. Refresh the page and try again.'}
        widgetErrorMessage={language === 'zh' ? '人机验证加载失败，请刷新页面后重试。' : 'The human check failed to load. Refresh the page and try again.'}
        onError={onError}
        onTokenChange={onTokenChange}
      />
      <p className="text-xs leading-5 text-zinc-500">
        {statusText}
      </p>
    </div>
  )
}

export function DevAccountsPanel({
  accounts,
  loading,
  disabled,
  onSelect,
}: {
  accounts: DevLoginAccountSummary[]
  loading: boolean
  disabled: boolean
  onSelect: (accountId: string) => void
}) {
  const { language } = useTranslation()
  const [expanded, setExpanded] = useState(() => isNativeClient())

  if (!loading && accounts.length === 0) {
    return null
  }

  return (
    <div className="border-t border-zinc-900 pt-3">
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-center gap-1.5 rounded-md py-1 text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
      >
        <FlaskConical className="h-3.5 w-3.5" />
        {language === 'zh' ? '开发测试账号登录' : 'Development test account sign-in'}
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>

      {loading ? (
        <div className="mt-2 flex items-center justify-center gap-2 text-xs text-zinc-500">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
          {language === 'zh' ? '正在准备测试账号...' : 'Preparing dev accounts...'}
        </div>
      ) : null}

      {!loading && expanded ? (
        <div className="mt-2.5">
          <p className="text-center text-[10px] leading-4 text-zinc-600">
            {language === 'zh'
              ? '仅本地开发环境可见，点击即可直接登录，不走 Google OAuth。'
              : 'Visible in local development only. Click to sign in directly without Google OAuth.'}
          </p>
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            {accounts.map((account) => (
              <button
                key={account.id}
                type="button"
                onClick={() => onSelect(account.id)}
                disabled={disabled}
                title={account.description}
                className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-900/40 px-2.5 py-2 text-left transition hover:border-zinc-700 hover:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <p className="min-w-0 truncate text-xs font-medium text-zinc-100">{account.label}</p>
                  <span className="shrink-0 text-[10px] text-emerald-300">{language === 'zh' ? '一键登录' : 'One-click sign in'}</span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-zinc-500">{account.email}</p>
                <p className="mt-0.5 truncate text-[10px] leading-4 text-zinc-600">{account.description}</p>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
