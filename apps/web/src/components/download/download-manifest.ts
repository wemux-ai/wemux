// [INPUT]: R2 桌面端 downloads.json 与构建时 fallback manifest
// [OUTPUT]: 清单校验、实时清单加载与回退、平台解析、macOS 架构探测与下载地址
// [POS]: 下载页纯逻辑（供 DownloadPage 与 node:test 共用）
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const DOWNLOAD_MANIFEST_URL = 'https://downloads.wemux.ai/desktop/downloads.json'
export const DOWNLOAD_BASE_URL = 'https://downloads.wemux.ai/desktop'

export type R2DownloadFile = {
  name: string
  size: number
  sha512: string
}

export type R2DownloadsManifest = {
  version: string
  generatedAt: string
  files: R2DownloadFile[]
}

export type DesktopDownloadsManifest = R2DownloadsManifest

export type DetectedOS = 'macos' | 'windows' | 'other'
export type DetectedArch = 'arm64' | 'x64'

export type PlatformInfo = {
  id: string
  os: 'macos' | 'windows' | 'linux'
  label: string
  labelEn: string
  arch: 'arm64' | 'x64'
  file: R2DownloadFile
  url: string
  recommended: boolean
  kind: 'dmg' | 'exe' | 'appimage'
}

export type MacArchSignals = {
  userAgent?: string
  architectureHint?: string | null
  webglRenderer?: string | null
}

export type ArchDetectionEnv = {
  userAgent?: string
  getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>
  readWebGLRenderer?: () => string | null
}

const RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/
const APPLE_SILICON_UA_PATTERN = /(?:^|[^\w])(?:arm64|aarch64|armv8)(?:$|[^\w])/i
const APPLE_SILICON_RENDERER_PATTERN = /apple\s*(?:m\d|gpu)/i
const INTEL_MAC_RENDERER_PATTERN = /intel|amd|radeon|nvidia|geforce/i

export const buildDownloadUrl = (fileName: string) => `${DOWNLOAD_BASE_URL}/${encodeURIComponent(fileName)}`

export function isUsableDownloadsManifest(value: unknown): value is R2DownloadsManifest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Partial<R2DownloadsManifest>
  if (typeof candidate.version !== 'string' || !RELEASE_VERSION_PATTERN.test(candidate.version)) return false
  if (!Array.isArray(candidate.files) || candidate.files.length === 0) return false
  return candidate.files.every((file) => (
    Boolean(file)
    && typeof file === 'object'
    && typeof file.name === 'string'
    && file.name.length > 0
    && !/[\\/]/.test(file.name)
    && file.name !== '.'
    && file.name !== '..'
    && typeof file.size === 'number'
    && Number.isFinite(file.size)
    && file.size > 0
    && typeof file.sha512 === 'string'
    && file.sha512.trim().length > 0
  ))
}

export async function loadLiveDownloadsManifest(
  fetchImpl: typeof fetch = fetch,
): Promise<R2DownloadsManifest | null> {
  try {
    const response = await fetchImpl(DOWNLOAD_MANIFEST_URL, { cache: 'no-store' })
    if (!response.ok) return null
    const payload: unknown = await response.json()
    return isUsableDownloadsManifest(payload) ? payload : null
  } catch {
    return null
  }
}

export function resolveDownloadsManifest(
  fallback: DesktopDownloadsManifest,
  live: R2DownloadsManifest | null,
): { manifest: R2DownloadsManifest; live: boolean } {
  return live ? { manifest: live, live: true } : { manifest: fallback, live: false }
}

export const detectOS = (userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): DetectedOS => {
  const normalized = userAgent.toLowerCase()
  if (normalized.includes('mac')) return 'macos'
  if (normalized.includes('win')) return 'windows'
  return 'other'
}

export function isAppleSiliconRenderer(renderer: string | null | undefined): boolean {
  return Boolean(renderer && APPLE_SILICON_RENDERER_PATTERN.test(renderer))
}

export function isIntelMacRenderer(renderer: string | null | undefined): boolean {
  if (!renderer || isAppleSiliconRenderer(renderer)) return false
  return INTEL_MAC_RENDERER_PATTERN.test(renderer)
}

// Chromium freezes desktop Mac UAs to "Intel Mac OS X", so that token is never
// treated as proof of Intel hardware. Apple Silicon is the default unless a
// high-entropy architecture hint or GPU renderer conclusively shows x86.
export function resolveMacArch(signals: MacArchSignals = {}): DetectedArch {
  const userAgent = signals.userAgent ?? ''
  const architectureHint = signals.architectureHint?.toLowerCase() ?? ''
  const webglRenderer = signals.webglRenderer ?? ''

  if (APPLE_SILICON_UA_PATTERN.test(userAgent)) return 'arm64'
  if (architectureHint.includes('arm')) return 'arm64'
  if (isAppleSiliconRenderer(webglRenderer)) return 'arm64'
  if (architectureHint.includes('x86')) return 'x64'
  if (isIntelMacRenderer(webglRenderer)) return 'x64'
  return 'arm64'
}

export function readWebGLRenderer(): string | null {
  if (typeof document === 'undefined') return null
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl')
    if (!gl) return null
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = debugInfo
      ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER)
    return typeof renderer === 'string' && renderer.trim() ? renderer : null
  } catch {
    return null
  }
}

function readBrowserArchEnv(): ArchDetectionEnv {
  if (typeof navigator === 'undefined') return {}
  const nav = navigator as Navigator & {
    userAgentData?: { getHighEntropyValues: (hints: string[]) => Promise<{ architecture?: string }> }
  }
  return {
    userAgent: nav.userAgent,
    getHighEntropyValues: nav.userAgentData?.getHighEntropyValues
      ? (hints) => nav.userAgentData!.getHighEntropyValues(hints)
      : undefined,
    readWebGLRenderer,
  }
}

export function detectMacArchSync(env: ArchDetectionEnv = readBrowserArchEnv()): DetectedArch {
  return resolveMacArch({
    userAgent: env.userAgent,
    webglRenderer: env.readWebGLRenderer?.() ?? null,
  })
}

export const detectArch = async (env: ArchDetectionEnv = readBrowserArchEnv()): Promise<DetectedArch | null> => {
  const userAgent = env.userAgent ?? ''
  if (!userAgent && typeof navigator === 'undefined' && !env.getHighEntropyValues && !env.readWebGLRenderer) {
    return null
  }

  const os = detectOS(userAgent || (typeof navigator === 'undefined' ? '' : navigator.userAgent))
  if (os === 'windows') return 'x64'
  if (os !== 'macos') return null

  const webglRenderer = env.readWebGLRenderer?.() ?? null
  let architectureHint: string | null = null
  try {
    const platform = env.getHighEntropyValues
      ? await env.getHighEntropyValues(['architecture'])
      : null
    architectureHint = platform?.architecture ?? null
  } catch {
    architectureHint = null
  }

  return resolveMacArch({
    userAgent: userAgent || (typeof navigator === 'undefined' ? '' : navigator.userAgent),
    architectureHint,
    webglRenderer,
  })
}

export function parsePlatforms(
  manifest: R2DownloadsManifest,
  currentArch: DetectedArch | null,
  currentOS: DetectedOS = detectOS(),
): PlatformInfo[] {
  const arm64Dmg = manifest.files.find((file) => file.name.endsWith('-arm64.dmg'))
  const x64Dmg = manifest.files.find((file) => file.name.endsWith('-x64.dmg'))
  const windows = manifest.files.find((file) => file.name.endsWith('.exe'))
  const linux = manifest.files.find((file) => file.name.endsWith('.AppImage'))
  const macArch = currentOS === 'macos' ? (currentArch ?? 'arm64') : currentArch

  return [
    arm64Dmg && {
      id: 'macos-arm64', os: 'macos' as const, label: 'macOS · Apple Silicon', labelEn: 'macOS · Apple Silicon', arch: 'arm64' as const, file: arm64Dmg, url: buildDownloadUrl(arm64Dmg.name), recommended: currentOS === 'macos' && macArch === 'arm64', kind: 'dmg' as const,
    },
    x64Dmg && {
      id: 'macos-x64', os: 'macos' as const, label: 'macOS · Intel', labelEn: 'macOS · Intel', arch: 'x64' as const, file: x64Dmg, url: buildDownloadUrl(x64Dmg.name), recommended: currentOS === 'macos' && macArch === 'x64', kind: 'dmg' as const,
    },
    windows && {
      id: 'windows-x64', os: 'windows' as const, label: 'Windows · x64', labelEn: 'Windows · x64', arch: 'x64' as const, file: windows, url: buildDownloadUrl(windows.name), recommended: currentOS === 'windows', kind: 'exe' as const,
    },
    linux && {
      id: 'linux-x64', os: 'linux' as const, label: 'Linux · AppImage', labelEn: 'Linux · AppImage', arch: 'x64' as const, file: linux, url: buildDownloadUrl(linux.name), recommended: false, kind: 'appimage' as const,
    },
  ].filter(Boolean) as PlatformInfo[]
}

export function resolvePrimaryDownload(
  platforms: PlatformInfo[],
  currentOS: DetectedOS,
  currentArch: DetectedArch | null,
): PlatformInfo | null {
  if (currentOS === 'windows') {
    return platforms.find((platform) => platform.id === 'windows-x64') ?? null
  }
  if (currentOS === 'macos' && currentArch === 'x64') {
    return platforms.find((platform) => platform.id === 'macos-x64')
      ?? platforms.find((platform) => platform.id === 'macos-arm64')
      ?? null
  }
  return platforms.find((platform) => platform.id === 'macos-arm64')
    ?? platforms.find((platform) => platform.os === 'macos')
    ?? platforms[0]
    ?? null
}
