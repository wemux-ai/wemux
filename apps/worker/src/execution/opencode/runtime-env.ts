// [INPUT]: Worker runtime root and the user's local OpenCode auth file.
// [OUTPUT]: Isolated OpenCode HOME/XDG environment with local auth synced in (cleared on sign-out) and an auth revision for runtime pooling.
// [POS]: OpenCode runtime-home isolation shared by sessions and model listing.
// [PROTOCOL]: 变更时更新此头部，然后检查同目录 AGENTS.md

import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getWorkerNodeDir } from '../../core/config'

export const OPENCODE_AUTH_REVISION_ENV = 'WEMUX_OPENCODE_AUTH_REVISION'
const NO_AUTH_REVISION = 'none'

export const buildWindowsRuntimeHomeEnv = (runtimeRoot: string, platform = process.platform): Record<string, string> => {
  if (platform !== 'win32') {
    return {}
  }

  return {
    USERPROFILE: runtimeRoot,
    APPDATA: path.join(runtimeRoot, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(runtimeRoot, 'AppData', 'Local'),
  }
}

const ensureWindowsRuntimeHomeDirs = (runtimeRoot: string): Record<string, string> => {
  const env = buildWindowsRuntimeHomeEnv(runtimeRoot)
  for (const directory of Object.values(env)) {
    mkdirSync(directory, { recursive: true })
  }
  return env
}

const resolveLocalOpencodeAuthCandidates = () => {
  const candidates: string[] = []
  const xdgDataHome = process.env.XDG_DATA_HOME?.trim()
  if (xdgDataHome) {
    candidates.push(path.join(xdgDataHome, 'opencode', 'auth.json'))
  }
  candidates.push(path.join(os.homedir(), '.local', 'share', 'opencode', 'auth.json'))
  if (process.platform === 'darwin') {
    candidates.push(path.join(os.homedir(), 'Library', 'Application Support', 'opencode', 'auth.json'))
  }
  return candidates
}

const resolveLocalOpencodeAuthPath = () => {
  return resolveLocalOpencodeAuthCandidates().find((candidate) => existsSync(candidate)) || null
}

const authRevisionOf = (content: Buffer) => (
  createHash('sha256').update(content).digest('hex')
)

const syncLocalOpencodeAuth = (runtimeRoot: string, sourceAuthPath?: string) => {
  const targetPath = path.join(runtimeRoot, '.local', 'share', 'opencode', 'auth.json')
  const sourcePath = sourceAuthPath?.trim() || resolveLocalOpencodeAuthPath()
  if (!sourcePath) {
    rmSync(targetPath, { force: true })
    return NO_AUTH_REVISION
  }

  let content: Buffer
  try {
    content = readFileSync(sourcePath)
  } catch {
    // Signing out of the local OpenCode CLI removes auth.json. Drop any
    // previously copied credentials so the isolated runtime signs out too.
    rmSync(targetPath, { force: true })
    return NO_AUTH_REVISION
  }

  const revision = authRevisionOf(content)
  if (path.resolve(sourcePath) === path.resolve(targetPath)) {
    return revision
  }

  mkdirSync(path.dirname(targetPath), { recursive: true })
  writeFileSync(targetPath, content, { mode: 0o600 })
  try {
    chmodSync(targetPath, 0o600)
  } catch {
    // Best effort on filesystems without POSIX permissions.
  }
  return revision
}

export const buildOpencodeRuntimeEnv = (
  runtimeRoot: string,
  options?: { sourceAuthPath?: string },
): Record<string, string> => {
  const xdgRoot = path.join(runtimeRoot, '.local')

  mkdirSync(path.join(runtimeRoot, '.config'), { recursive: true })
  mkdirSync(path.join(xdgRoot, 'share', 'opencode'), { recursive: true })
  mkdirSync(path.join(xdgRoot, 'state'), { recursive: true })
  mkdirSync(path.join(xdgRoot, 'cache'), { recursive: true })
  const authRevision = syncLocalOpencodeAuth(runtimeRoot, options?.sourceAuthPath)

  return {
    HOME: runtimeRoot,
    ...ensureWindowsRuntimeHomeDirs(runtimeRoot),
    XDG_CONFIG_HOME: path.join(runtimeRoot, '.config'),
    XDG_DATA_HOME: path.join(xdgRoot, 'share'),
    XDG_STATE_HOME: path.join(xdgRoot, 'state'),
    XDG_CACHE_HOME: path.join(xdgRoot, 'cache'),
    // Pooled OpenCode servers include runtimeEnv in their cache key, so a
    // logout or account switch starts a fresh server instead of reusing old
    // in-memory credentials.
    [OPENCODE_AUTH_REVISION_ENV]: authRevision,
  }
}

export const buildOpencodeModelListRuntimeEnv = () => {
  const runtimeRoot = path.join(getWorkerNodeDir(), 'runtime', 'opencode-models')
  return buildOpencodeRuntimeEnv(runtimeRoot)
}
