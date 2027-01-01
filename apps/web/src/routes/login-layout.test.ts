import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const loginSource = [
  readFileSync(path.join(process.cwd(), 'apps/web/src/routes/login.tsx'), 'utf8'),
  readFileSync(path.join(process.cwd(), 'apps/web/src/routes/-login-page-sections.tsx'), 'utf8'),
].join('\n')

test('login page puts Google first, then a textless divider, then the email form', () => {
  const googleIndex = loginSource.indexOf('data-testid="google-login-button"')
  const dividerIndex = loginSource.indexOf('data-testid="login-method-divider"')
  const emailIndex = loginSource.indexOf('data-testid="email-login-button"')

  assert.ok(googleIndex >= 0, 'Google login button is missing')
  assert.ok(dividerIndex > googleIndex, 'login method divider should follow the Google button')
  assert.ok(emailIndex > dividerIndex, 'email form should follow the divider')
  assert.doesNotMatch(loginSource, /或使用邮箱登录/)
  assert.doesNotMatch(loginSource, /or continue with email/)
  assert.match(loginSource, /data-testid="login-method-divider"[\s\S]*className="h-px bg-zinc-800"/)
})

test('Google login is not disabled by Turnstile token state', () => {
  assert.match(loginSource, /isGoogleLoginButtonDisabled\(\{ loading, googleConfigured \}\)/)
  assert.doesNotMatch(loginSource, /googleLoginDisabled = .*turnstileToken/)
  assert.doesNotMatch(loginSource, /isTurnstileEnabled && !turnstileToken/)
})

test('repeated Google and email helper copy is removed from the login page', () => {
  assert.doesNotMatch(loginSource, /也可使用 Google 账号继续/)
  assert.doesNotMatch(loginSource, /邮箱注册无需邮件验证，Google 登录同样直接可用/)
  assert.doesNotMatch(loginSource, /Google 登录后直接进入系统/)
  assert.match(loginSource, /使用 Google 或邮箱继续。/)
})

test('desktop non-mac login tightens card padding without changing the web login shell', () => {
  assert.match(loginSource, /isCompactDesktopLoginClient\(\)/)
  assert.match(loginSource, /data-testid=\{isCompactDesktopLogin \? 'desktop-login-card' : undefined\}/)
  assert.match(loginSource, /max-w-\[20\.5rem\] space-y-3 rounded-lg border border-zinc-800\/80 bg-zinc-950\/80 px-4 py-4/)
  assert.match(loginSource, /px-3 py-4/)
  assert.match(loginSource, /px-4 py-8/)
  assert.match(loginSource, /max-w-xs/)
})
