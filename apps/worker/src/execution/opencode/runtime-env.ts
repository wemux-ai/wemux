// [INPUT]: Worker runtime root and the user's local OpenCode auth file.
// [OUTPUT]: Isolated OpenCode HOME/XDG environment with local auth copied in.
// [POS]: OpenCode runtime-home isolation shared by sessions and model listing.
// [PROTOCOL]: 变更时更新此头部，然后检查同目录 AGENTS.md

import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getWorkerNodeDir } from '../../core/config'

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

const copyLocalOpencodeAuth = (runtimeRoot: string, sourceAuthPath?: string) => {
  const sourcePath = sourceAuthPath?.trim() || resolveLocalOpencodeAuthPath()
  if (!sourcePath || !existsSync(sourcePath)) {
    return false
  }

  const targetPath = path.join(runtimeRoot, '.local', 'share', 'opencode', 'auth.json')
  if (path.resolve(sourcePath) === path.resolve(targetPath)) {
    return existsSync(targetPath)
  }

  mkdirSync(path.dirname(targetPath), { recursive: true })
  copyFileSync(sourcePath, targetPath)
  try {
    chmodSync(targetPath, 0o600)
  } catch {
    // Best effort on filesystems without POSIX permissions.
  }
  return true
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
  copyLocalOpencodeAuth(runtimeRoot, options?.sourceAuthPath)

  return {
    HOME: runtimeRoot,
    ...ensureWindowsRuntimeHomeDirs(runtimeRoot),
    XDG_CONFIG_HOME: path.join(runtimeRoot, '.config'),
    XDG_DATA_HOME: path.join(xdgRoot, 'share'),
    XDG_STATE_HOME: path.join(xdgRoot, 'state'),
    XDG_CACHE_HOME: path.join(xdgRoot, 'cache'),
  }
}

export const buildOpencodeModelListRuntimeEnv = () => {
  const runtimeRoot = path.join(getWorkerNodeDir(), 'runtime', 'opencode-models')
  return buildOpencodeRuntimeEnv(runtimeRoot)
}
