// [INPUT]: Auth session (mounted inside authenticated app shell) and desktop Electron host bridge availability.
// [OUTPUT]: Renders nothing; background desktop-login loop enables hostComputer and enrolls this machine as a Computer once per session.
// [POS]: Phase 1.5 "login is a client" glue component in the authenticated app shell.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useEffect, useRef } from 'react'
import { notifyExperimentalSettingsChanged } from '../../lib/use-experimental-settings'
import { api } from '../../lib/api'
import { isDesktopNativeClient } from '../../lib/native-client'
import {
  ensureDesktopLocalWorker,
  readDesktopComputerHostStatus,
  registerThisComputer,
} from '../../lib/desktop-computer-host'
import { useExperimentalSettings } from '../../lib/use-experimental-settings'

const AUTO_ENROLL_SESSION_KEY = 'wemux:desktop-computer-auto-enroll:v1'

export function DesktopComputerAutoEnroll() {
  const settings = useExperimentalSettings()
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const attemptedRef = useRef(false)

  useEffect(() => {
    if (typeof window === 'undefined' || !isDesktopNativeClient()) {
      return
    }
    if (attemptedRef.current) {
      return
    }
    try {
      if (window.sessionStorage.getItem(AUTO_ENROLL_SESSION_KEY) === '1') {
        return
      }
    } catch {
      // sessionStorage unavailable: still attempt once per mount with ref guard.
    }
    attemptedRef.current = true

    let cancelled = false
    const run = async () => {
      try {
        await ensureDesktopLocalWorker()
        let status = await readDesktopComputerHostStatus()
        if (cancelled) return
        if (status?.computerId) {
          // Already registered (pending approval is kept explicit for the owner).
          return
        }
        let currentSettings = settingsRef.current
        if (!currentSettings.hostComputer) {
          try {
            const saved = await api.saveMyExperimentalSettings({ ...currentSettings, hostComputer: true })
            currentSettings = saved.settings
            notifyExperimentalSettingsChanged()
          } catch {
            return
          }
        }
        const registered = await registerThisComputer({ settings: currentSettings })
        if (!registered.ok) {
          // Worker unavailable or host flag not synced yet: settings panel keeps the explicit retry entry.
          return
        }
        status = registered.status ?? (await readDesktopComputerHostStatus())
        if (status?.computerId) {
          try {
            window.sessionStorage.setItem(AUTO_ENROLL_SESSION_KEY, '1')
          } catch {
            // ignore
          }
        }
      } catch {
        // Never block app startup on desktop enrollment.
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [])

  return null
}
