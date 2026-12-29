// [INPUT]: Platform metadata, worker version, and optional fake-driver test mode.
// [OUTPUT]: ComputerHostCapabilities snapshot for P1.0/P1.1 registry heartbeat reporting.
// [POS]: Worker host capability probe boundary (real native drivers arrive in P1.3/P1.4).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import os from 'node:os'
import type { ComputerHostCapabilities } from '@shared/types'
import { COMPUTER_DESKTOP_PROTOCOL_VERSION } from '@shared/types'
import { getEnv } from '@shared/env'

export interface BuildHostCapabilitiesParams {
  platform?: NodeJS.Platform
  arch?: string
  osVersion?: string
  hostVersion: string
  driver?: string
}

const resolveOsFamily = (platform: NodeJS.Platform) => {
  if (platform === 'darwin') {
    return 'macos'
  }
  if (platform === 'win32') {
    return 'windows'
  }
  return platform
}

export const buildHostCapabilities = (params: BuildHostCapabilitiesParams): ComputerHostCapabilities => {
  const platform = params.platform ?? process.platform
  const family = resolveOsFamily(platform)
  const driver = (params.driver ?? getEnv('WEMUX_HOST_DRIVER') ?? '').trim().toLowerCase()
  const fake = driver === 'fake'
  const interactiveDesktopSupported = family === 'macos' || family === 'windows'

  return {
    protocolVersion: COMPUTER_DESKTOP_PROTOCOL_VERSION,
    os: {
      family,
      version: params.osVersion ?? os.release(),
      arch: params.arch ?? process.arch,
    },
    screen: {
      available: fake ? true : false,
      permission: fake ? 'granted' : (interactiveDesktopSupported ? 'unknown' : 'not_applicable'),
      displays: fake
        ? [{
            id: 'fake-display-1',
            width: 1920,
            height: 1080,
            scale: 1,
            primary: true,
          }]
        : [],
      encoders: fake ? ['h264', 'jpeg'] : [],
      maxFps: fake ? 30 : 15,
    },
    input: {
      available: fake,
      permission: fake ? 'granted' : (interactiveDesktopSupported ? 'unknown' : 'not_applicable'),
      methods: fake ? ['pointer', 'keyboard', 'text'] : [],
      secureDesktopUnsupported: family === 'windows',
    },
    hostVersion: params.hostVersion,
  }
}
