// [INPUT]: OpenCode 运行时输入
// [OUTPUT]: 就绪检测
// [POS]: OpenCode 运行时
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getWorkerAppRoot, getWorkerNpmInstallPrefix } from './app-root'
import { resolveExecutable, runCommand } from './command-utils'

const opencodeMajorVersionCache = new Map<string, number | null>()

const getOpencodeBinaryName = () => {
  return process.platform === 'win32' ? 'opencode.exe' : 'opencode'
}

const pushUnique = (items: string[], item: string) => {
  if (!items.includes(item)) {
    items.push(item)
  }
}

const addNodeModuleCandidates = (candidates: string[], root: string) => {
  if (!root) {
    return
  }

  pushUnique(candidates, path.join(root, 'node_modules', '.bin', 'opencode'))
  pushUnique(candidates, path.join(root, 'node_modules', 'opencode-ai', 'bin', getOpencodeBinaryName()))
}

export const buildPackagedOpencodeCandidates = (workspaceRoot: string) => {
  const candidates: string[] = []
  const workerAppRoot = getWorkerAppRoot()
  const workerNpmPrefix = getWorkerNpmInstallPrefix()

  addNodeModuleCandidates(candidates, workspaceRoot)
  addNodeModuleCandidates(candidates, workerAppRoot)
  addNodeModuleCandidates(candidates, workerNpmPrefix)

  return candidates
}

export const resolvePackagedOpencodeExecutable = (workspaceRoot: string) => {
  return buildPackagedOpencodeCandidates(workspaceRoot)
    .map((candidate) => resolveExecutable(candidate))
    .find(Boolean) || null
}

export const resolveOpencodeExecutable = (workspaceRoot = process.cwd()) => {
  return resolveExecutable('opencode') || resolvePackagedOpencodeExecutable(workspaceRoot)
}

/**
 * Windows npm `.cmd` shims may expand `%USERPROFILE%` before Node overrides it
 * with an isolated runtime HOME, so resolve the wrapped executable first.
 */
export const resolveSpawnableOpencodeExecutable = (workspaceRoot = process.cwd()) => {
  const resolved = resolveOpencodeExecutable(workspaceRoot)
  if (!resolved || process.platform !== 'win32' || !/\.(?:cmd|bat)$/i.test(resolved)) {
    return resolved
  }

  try {
    const content = readFileSync(resolved, 'utf8')
    const mentions = content.match(/(?:"[^"\r\n]+\.exe"|[^\s"]+\.exe)/gi) ?? []
    const realUserProfile = process.env.USERPROFILE?.trim() || os.homedir()
    for (const mention of mentions) {
      const expanded = mention
        .replace(/^"|"$/g, '')
        .replace(/%USERPROFILE%/gi, realUserProfile)
        .replace(/%~dp0/gi, `${path.dirname(resolved)}\\`)
      const candidate = path.resolve(expanded)
      if (existsSync(candidate)) {
        return candidate
      }
    }
  } catch {
    // Fall back to the original command when the wrapper cannot be inspected.
  }

  return resolved
}

export const resolveOpencodeMajorVersion = (executable: string | null | undefined): number | null => {
  const normalized = executable?.trim()
  if (!normalized) {
    return null
  }

  const cached = opencodeMajorVersionCache.get(normalized)
  if (cached !== undefined) {
    return cached
  }

  const result = runCommand(normalized, ['--version'], { timeout: 10_000 })
  const match = `${result.stdout}\n${result.stderr}`.match(/(\d+)\.(\d+)\.(\d+)/)
  const major = result.ok && match ? Number(match[1]) : null
  opencodeMajorVersionCache.set(normalized, major)
  return major
}

export const isOpencodeV2Executable = (executable: string | null = resolveOpencodeExecutable()) => {
  return (resolveOpencodeMajorVersion(executable) ?? 0) >= 2
}
