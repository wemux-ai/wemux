// [INPUT]: User-entered server URL, persisted runtime-config custom server helpers, native desktop bridge, and shell-agnostic i18n copy.
// [OUTPUT]: Self-hosted server selector for native shells (desktop and mobile WebView) with responsive mobile layout.
// [POS]: Login page server selector component; keeps URL validation and session clearing behavior intact without shell-specific wording, and delegates Electron reconnects to the main process.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useEffect, useState } from 'react'
import { useTranslation } from '../../lib/i18n/react'
import {
  connectDesktopToServer,
  getDesktopServerUrlNative,
  isElectronDesktopClient,
} from '../../lib/native-client'
import { clearCustomServerUrl, DEFAULT_SERVER_URL, getCustomServerUrl, setCustomServerUrl } from '../../lib/runtime-config'

const normalizeServerSelectorUrl = (input: string): string => input.trim().replace(/\/+$/, '')

export const validateServerSelectorUrl = (input: string): { ok: true; url: string } | { ok: false } => {
  const normalized = normalizeServerSelectorUrl(input)
  if (normalized && !/^https?:\/\//i.test(normalized)) {
    return { ok: false }
  }
  return { ok: true, url: normalized }
}

export const persistServerSelectorUrl = (url: string): void => {
  try {
    window.localStorage.removeItem('auth_token')
    window.localStorage.removeItem('user')
  } catch {
    // 忽略存储异常
  }
  if (url) {
    setCustomServerUrl(url)
  } else {
    clearCustomServerUrl()
  }
}

export function ServerSelector() {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string>(() => getCustomServerUrl() ?? '')
  const [message, setMessage] = useState<string>('')

  useEffect(() => {
    if (!isElectronDesktopClient()) return
    let cancelled = false
    void getDesktopServerUrlNative().then((serverUrl) => {
      if (cancelled || !serverUrl) return
      // Preserve a legacy localStorage-only server selection until the user reconnects.
      if (serverUrl === DEFAULT_SERVER_URL && getCustomServerUrl()) return
      setUrl(serverUrl === DEFAULT_SERVER_URL ? '' : serverUrl)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const handleSave = async () => {
    const validated = validateServerSelectorUrl(url)
    if (!validated.ok) {
      setMessage(t('login.serverSelector.invalidUrl'))
      return
    }
    persistServerSelectorUrl(validated.url)
    setMessage(t('login.serverSelector.savedReconnecting'))
    if (isElectronDesktopClient()) {
      const connectedServerUrl = await connectDesktopToServer(validated.url || DEFAULT_SERVER_URL)
      if (!connectedServerUrl) {
        setMessage(t('login.serverSelector.connectFailed'))
      }
      return
    }
    window.setTimeout(() => window.location.reload(), 300)
  }

  return (
    <div
      className="rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-3 text-left"
      data-testid="login-server-selector"
    >
      <label htmlFor="login-server-url" className="text-xs font-medium text-zinc-300">
        {t('login.serverSelector.title')}
      </label>
      <p className="mt-1 text-[11px] leading-4 text-zinc-500">
        {t('login.serverSelector.description')}
      </p>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <input
          id="login-server-url"
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          aria-label={t('login.serverSelector.inputLabel')}
          value={url}
          placeholder={DEFAULT_SERVER_URL}
          onChange={(event) => setUrl(event.target.value)}
          className="h-9 w-full min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 text-base text-zinc-200 placeholder-zinc-600 focus:border-emerald-400/50 focus:outline-none sm:h-8 sm:flex-1 sm:text-xs"
          spellCheck={false}
        />
        <button
          type="button"
          onClick={() => void handleSave()}
          className="h-9 w-full shrink-0 rounded-lg bg-zinc-100 px-3 text-sm font-medium text-zinc-950 transition hover:bg-zinc-200 sm:h-8 sm:w-auto sm:text-xs"
        >
          {t('login.serverSelector.save')}
        </button>
      </div>
      <p className="mt-1.5 text-[11px] leading-4 text-zinc-600">
        {t('login.serverSelector.switchHint')}
      </p>
      {message ? (
        <p role="status" className="mt-1.5 text-[11px] text-emerald-400">{message}</p>
      ) : null}
    </div>
  )
}
