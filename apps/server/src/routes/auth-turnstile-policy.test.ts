import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const authRoutesSource = readFileSync(path.join(process.cwd(), 'apps/server/src/routes/auth-routes.ts'), 'utf8')

const sliceRoute = (marker: string, nextMarker: string) => {
  const start = authRoutesSource.indexOf(marker)
  const end = authRoutesSource.indexOf(nextMarker, start + marker.length)
  assert.ok(start >= 0, `missing ${marker}`)
  assert.ok(end > start, `missing ${nextMarker} after ${marker}`)
  return authRoutesSource.slice(start, end)
}

test('Google bridge no longer requires a Turnstile cookie', () => {
  const googleBridge = sliceRoute("app.post('/api/auth/google/bridge'", "app.post('/api/auth/mobile/handoff/init'")
  assert.doesNotMatch(googleBridge, /hasValidTurnstileLoginCookie|verifyTurnstileLoginCookie|shouldEnforceTurnstileForRequest/)
})

test('email password bridge still enforces Turnstile on supported web origins', () => {
  const passwordBridge = sliceRoute("app.post('/api/auth/password/bridge'", "app.post('/api/auth/logout'")
  assert.match(passwordBridge, /verifyTurnstileLoginCookie/)
})

test('email prepare verifies Turnstile through the shared origin policy', () => {
  assert.match(authRoutesSource, /app.post\('\/api\/auth\/email\/prepare', prepareTurnstileLogin\)/)
  assert.match(authRoutesSource, /shouldEnforceTurnstileForRequest/)
})

test('mobile Google handoff no longer requires a Turnstile token', () => {
  const mobileInit = sliceRoute("app.post('/api/auth/mobile/handoff/init'", "app.get('/api/auth/mobile/handoff/authorize'")
  assert.match(mobileInit, /turnstileVerified = true/)
  assert.doesNotMatch(mobileInit, /请先完成人机验证/)
})
