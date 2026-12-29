// [INPUT]: Current window origin, Turnstile enablement, token, and Google login availability.
// [OUTPUT]: Whether the login page should render Turnstile, whether email auth must wait for a token, and whether the Google button is disabled.
// [POS]: Login-page Turnstile policy for the web renderer, including bundled desktop custom-protocol degradation.
// [PROTOCOL]: Update this header when login Turnstile policy changes, then check apps/web/AGENTS.md.

import { isTurnstileSupportedOrigin } from '@shared/turnstile-origin'

export const isGoogleLoginButtonDisabled = (params: {
  loading: boolean
  googleConfigured: boolean
}) => params.loading || !params.googleConfigured

export const shouldRenderLoginTurnstile = (params: {
  turnstileEnabled: boolean
  origin?: string | null
}) => params.turnstileEnabled && isTurnstileSupportedOrigin(params.origin)

export const shouldRequireLoginTurnstileToken = (params: {
  turnstileEnabled: boolean
  origin?: string | null
  token?: string | null
}) => shouldRenderLoginTurnstile(params) && !params.token?.trim()

export const resolveCurrentLoginOrigin = () => {
  if (typeof window === 'undefined') {
    return ''
  }

  return window.location.origin
}
