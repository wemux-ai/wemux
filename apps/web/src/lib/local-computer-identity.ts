// [INPUT]: Electron worker_daemon_status bridge, loopback local worker identity probe, mobile WebView shell detection, and mobile browser detection.
// [OUTPUT]: Normalized trusted local executor identities and a polling React hook for the "current computer" marker; mobile WebView shells and mobile browsers skip all loopback worker probes.
// [POS]: Web-side trusted local identity resolver; never trusts hostname/machineName for current-computer matching.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useCallback, useEffect, useState } from 'react'
import {
  normalizeTrustedLocalExecutorIdentities,
  type TrustedLocalExecutorIdentity,
} from '@shared/local-computer-identity'
import { readLocalWorkerExecutor } from './browser-local-network-access'
import { DESKTOP_LOCAL_NODE_ONLINE_EVENT } from './desktop-local-node'
import { isMobileBrowserClient } from './mobile-browser'
import { invokeNativeShell, isDesktopNativeClient, isReactNativeMobileClient } from './native-client'

export interface TrustedLocalComputerIdentityDeps {
  isDesktop?: boolean
  /** Mobile WebView shells must never probe loopback worker ports. */
  isMobileShell?: boolean
  /** Ordinary mobile browsers (phones/tablets) must never probe loopback worker ports either. */
  isMobileBrowser?: boolean
  readDesktopStatus?: () => Promise<{ executorId?: string | null } | null>
  probeLoopbackWorker?: () => Promise<{ executorId?: string } | null>
}

export const shouldProbeLocalWorkerIdentity = (
  deps: Pick<TrustedLocalComputerIdentityDeps, 'isMobileShell' | 'isMobileBrowser'> = {},
): boolean => {
  if (deps.isMobileShell ?? isReactNativeMobileClient()) {
    return false
  }
  if (deps.isMobileBrowser ?? isMobileBrowserClient()) {
    return false
  }
  return true
}

const readDesktopWorkerIdentity = async () => (
  invokeNativeShell<{ executorId?: string | null }>('worker_daemon_status')
)

const probeLoopbackWorkerIdentity = async () => (
  readLocalWorkerExecutor({ cacheTtlMs: 15_000 })
)

export const readTrustedLocalComputerIdentities = async (
  deps: TrustedLocalComputerIdentityDeps = {},
): Promise<TrustedLocalExecutorIdentity[]> => {
  if (!shouldProbeLocalWorkerIdentity(deps)) {
    return []
  }

  const identities: TrustedLocalExecutorIdentity[] = []
  const desktop = deps.isDesktop ?? isDesktopNativeClient()

  if (desktop) {
    try {
      const status = await (deps.readDesktopStatus ?? readDesktopWorkerIdentity)()
      if (status?.executorId?.trim()) {
        identities.push({ source: 'desktop_bridge', executorId: status.executorId })
      }
    } catch {
      // Desktop bridge unavailable: fall back to loopback worker identity.
    }
  }

  try {
    const probed = await (deps.probeLoopbackWorker ?? probeLoopbackWorkerIdentity)()
    if (probed?.executorId?.trim()) {
      identities.push({ source: 'loopback_worker', executorId: probed.executorId })
    }
  } catch {
    // Loopback local worker unavailable/permission denied: keep whatever trusted identity exists.
  }

  return normalizeTrustedLocalExecutorIdentities(identities)
}

export const useTrustedLocalComputerIdentities = () => {
  const [identities, setIdentities] = useState<TrustedLocalExecutorIdentity[]>([])
  const pollingEnabled = shouldProbeLocalWorkerIdentity()

  const refresh = useCallback(async () => {
    if (!pollingEnabled) {
      setIdentities([])
      return
    }
    const next = await readTrustedLocalComputerIdentities()
    setIdentities(next)
  }, [pollingEnabled])

  useEffect(() => {
    if (!pollingEnabled) {
      setIdentities([])
      return
    }

    let cancelled = false
    const run = async () => {
      const next = await readTrustedLocalComputerIdentities()
      if (!cancelled) {
        setIdentities(next)
      }
    }
    const handleLocalNodeOnline = () => {
      void run()
    }
    const handleFocus = () => {
      void run()
    }
    void run()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void run()
      }
    }, 30_000)
    window.addEventListener(DESKTOP_LOCAL_NODE_ONLINE_EVENT, handleLocalNodeOnline)
    window.addEventListener('focus', handleFocus)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener(DESKTOP_LOCAL_NODE_ONLINE_EVENT, handleLocalNodeOnline)
      window.removeEventListener('focus', handleFocus)
    }
  }, [pollingEnabled])

  return { identities, refresh }
}
