// [INPUT]: R2 桌面端 downloads.json 与构建时 fallback manifest
// [OUTPUT]: 清单校验、实时清单加载与回退、三架构平台解析与下载地址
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

const RELEASE_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/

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

export const detectOS = (): DetectedOS => {
  const userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent.toLowerCase()
  if (userAgent.includes('mac')) return 'macos'
  if (userAgent.includes('win')) return 'windows'
  return 'other'
}

// Browser user agents intentionally hide Apple Silicon details in most cases.
// Keep the recommendation conservative so Intel users are never sent to an
// incompatible build; both Mac variants remain explicit download choices.
export const detectArch = async (): Promise<DetectedArch | null> => {
  if (typeof navigator === 'undefined') return null
  const userAgent = navigator.userAgent.toLowerCase()
  if (userAgent.includes('arm') || userAgent.includes('aarch64')) return 'arm64'
  if (userAgent.includes('intel') || userAgent.includes('x86_64')) return 'x64'
  try {
    const userAgentData = (navigator as Navigator & {
      userAgentData?: { getHighEntropyValues: (hints: string[]) => Promise<{ architecture?: string }> }
    }).userAgentData
    const platform = userAgentData?.getHighEntropyValues
      ? await userAgentData.getHighEntropyValues(['architecture'])
      : null
    if (platform?.architecture?.toLowerCase().includes('arm')) return 'arm64'
    if (platform?.architecture?.toLowerCase().includes('86')) return 'x64'
  } catch {
    // Some browsers reject high entropy hints; leave the recommendation unset.
  }
  return null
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

  return [
    arm64Dmg && {
      id: 'macos-arm64', os: 'macos' as const, label: 'macOS · Apple Silicon', labelEn: 'macOS · Apple Silicon', arch: 'arm64' as const, file: arm64Dmg, url: buildDownloadUrl(arm64Dmg.name), recommended: currentOS === 'macos' && currentArch === 'arm64', kind: 'dmg' as const,
    },
    x64Dmg && {
      id: 'macos-x64', os: 'macos' as const, label: 'macOS · Intel', labelEn: 'macOS · Intel', arch: 'x64' as const, file: x64Dmg, url: buildDownloadUrl(x64Dmg.name), recommended: currentOS === 'macos' && currentArch === 'x64', kind: 'dmg' as const,
    },
    windows && {
      id: 'windows-x64', os: 'windows' as const, label: 'Windows · x64', labelEn: 'Windows · x64', arch: 'x64' as const, file: windows, url: buildDownloadUrl(windows.name), recommended: currentOS === 'windows', kind: 'exe' as const,
    },
    linux && {
      id: 'linux-x64', os: 'linux' as const, label: 'Linux · AppImage', labelEn: 'Linux · AppImage', arch: 'x64' as const, file: linux, url: buildDownloadUrl(linux.name), recommended: false, kind: 'appimage' as const,
    },
  ].filter(Boolean) as PlatformInfo[]
}
