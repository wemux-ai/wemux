// [INPUT]: Auth session (mounted inside authenticated app shell) and desktop Electron host bridge availability.
// [OUTPUT]: Renders nothing; background desktop-login loop enables hostComputer and enrolls this machine as a Computer once per signed-in user, retrying after the local worker comes online.
// [POS]: Phase 1.5 "login is a client" glue component in the authenticated app shell.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useEffect, useRef } from 'react'
import { notifyExperimentalSettingsChanged } from '../../lib/use-experimental-settings'
import { api } from '../../lib/api'
import { useAuth } from '../../lib/auth-context'
import { DESKTOP_LOCAL_NODE_ONLINE_EVENT } from '../../lib/desktop-local-node'
import { isDesktopNativeClient } from '../../lib/native-client'
import {
  ensureDesktopLocalWorker,
  readDesktopComputerHostStatus,
  registerThisComputer,
} from '../../lib/desktop-computer-host'
import { useExperimentalSettings } from '../../lib/use-experimental-settings'

const AUTO_ENROLL_SESSION_KEY = 'wemux:desktop-computer-auto-enroll:v1'
const RETRY_DELAYS_MS = [1500, 4000, 8000]

export function DesktopComputerAutoEnroll() {
  const { user } = useAuth()
  const userId = user?.id?.trim() || ''
  const settings = useExperimentalSettings()
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  useEffect(() => {
    if (typeof window === 'undefined' || !isDesktopNativeClient() || !userId) {
      return
    }
    const sessionKey = `${AUTO_ENROLL_SESSION_KEY}:${userId}`
    try {
      if (window.sessionStorage.getItem(sessionKey) === '1') {
        return
      }
    } catch {
      // sessionStorage unavailable: still attempt on this mount.
    }

    let cancelled = false
    let retryTimer: number | null = null
    let attempt = 0
    let running = false

    const markComplete = () => {
      try {
        window.sessionStorage.setItem(sessionKey, '1')
      } catch {
        // ignore
      }
    }

    const scheduleRetry = () => {
      if (cancelled || attempt >= RETRY_DELAYS_MS.length) {
        return
      }
      const delay = RETRY_DELAYS_MS[attempt]
      attempt += 1
      retryTimer = window.setTimeout(() => {
        void run()
      }, delay)
    }

    const run = async () => {
      if (cancelled || running) {
        return
      }
      running = true
      try {
        const worker = await ensureDesktopLocalWorker()
        if (cancelled) return
        if (!worker?.running) {
          scheduleRetry()
          return
        }
        let status = await readDesktopComputerHostStatus()
        if (cancelled) return
        if (status?.computerId) {
          markComplete()
          return
        }
        let currentSettings = settingsRef.current
        if (!currentSettings.hostComputer) {
          try {
            const saved = await api.saveMyExperimentalSettings({ ...currentSettings, hostComputer: true })
            currentSettings = saved.settings
            notifyExperimentalSettingsChanged()
          } catch {
            scheduleRetry()
            return
          }
        }
        const registered = await registerThisComputer({ settings: currentSettings })
        if (!registered.ok) {
          scheduleRetry()
          return
        }
        status = registered.status ?? (await readDesktopComputerHostStatus())
        if (status?.computerId) {
          markComplete()
        } else {
          scheduleRetry()
        }
      } catch {
        scheduleRetry()
      } finally {
        running = false
      }
    }

    const onLocalNodeOnline = () => {
      attempt = 0
      void run()
    }

    void run()
    window.addEventListener(DESKTOP_LOCAL_NODE_ONLINE_EVENT, onLocalNodeOnline)
    return () => {
      cancelled = true
      window.removeEventListener(DESKTOP_LOCAL_NODE_ONLINE_EVENT, onLocalNodeOnline)
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
      }
    }
  }, [userId])

  return null
}
