// [INPUT]: Authenticated desktop app shell, signed-in user identity, and Electron native bridge availability.
// [OUTPUT]: Renders nothing; automatically brings the local worker node online (progress is published to the shared status store) and binds the primary Bot to it.
// [POS]: "Login is a local node" bootstrap mounted in the authenticated desktop shell.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useEffect, useRef } from 'react'
import { ensureDesktopLocalNodeOnline, isDesktopLocalNodeErrorRetryable } from '../../lib/desktop-local-node'
import { useAuth } from '../../lib/auth-context'
import { isDesktopNativeClient } from '../../lib/native-client'

const RETRY_DELAYS_MS = [1500, 4000, 8000]

export function DesktopLocalNodeAutoEnroll() {
  const { user } = useAuth()
  const userId = user?.id?.trim() || ''
  const runningRef = useRef(false)

  useEffect(() => {
    if (typeof window === 'undefined' || !isDesktopNativeClient() || !userId) {
      return
    }
    let cancelled = false
    let retryTimer: number | null = null
    let attempt = 0

    const run = async () => {
      if (cancelled || runningRef.current) {
        return
      }
      runningRef.current = true
      let result: Awaited<ReturnType<typeof ensureDesktopLocalNodeOnline>> = { ok: false }
      try {
        result = await ensureDesktopLocalNodeOnline()
      } catch {
        result = { ok: false, error: 'local node bootstrap failed' }
      } finally {
        runningRef.current = false
      }
      if (cancelled || result.ok || !isDesktopLocalNodeErrorRetryable(result.error) || attempt >= RETRY_DELAYS_MS.length) {
        return
      }
      const delay = RETRY_DELAYS_MS[attempt]
      attempt += 1
      retryTimer = window.setTimeout(() => {
        void run()
      }, delay)
    }

    void run()
    return () => {
      cancelled = true
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
      }
    }
  }, [userId])

  return null
}
