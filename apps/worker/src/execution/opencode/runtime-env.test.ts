// [INPUT]: Isolated runtime roots and local OpenCode auth files.
// [OUTPUT]: Assertions for OpenCode HOME/XDG isolation and auth provisioning.
// [POS]: OpenCode runtime-home unit coverage.
// [PROTOCOL]: 变更时更新此头部，然后检查同目录 AGENTS.md

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildOpencodeServerCacheKey } from './client'
import { buildOpencodeRuntimeEnv, OPENCODE_AUTH_REVISION_ENV } from './runtime-env'

test('buildOpencodeRuntimeEnv isolates OpenCode data and copies local auth', () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vibemux-opencode-runtime-env-'))
  try {
    const runtimeRoot = path.join(tempDir, 'runtime-home')
    const sourceAuthPath = path.join(tempDir, 'local-auth.json')
    writeFileSync(sourceAuthPath, '{"codexzh":{"type":"api","key":"test-auth"}}')

    const env = buildOpencodeRuntimeEnv(runtimeRoot, { sourceAuthPath })
    const authTargetPath = path.join(runtimeRoot, '.local', 'share', 'opencode', 'auth.json')

    assert.equal(env.HOME, runtimeRoot)
    assert.equal(env.XDG_DATA_HOME, path.join(runtimeRoot, '.local', 'share'))
    assert.equal(env.XDG_CONFIG_HOME, path.join(runtimeRoot, '.config'))
    assert.equal(env.XDG_STATE_HOME, path.join(runtimeRoot, '.local', 'state'))
    assert.equal(env.XDG_CACHE_HOME, path.join(runtimeRoot, '.local', 'cache'))
    assert.equal(readFileSync(authTargetPath, 'utf8'), readFileSync(sourceAuthPath, 'utf8'))

    if (process.platform === 'win32') {
      assert.equal(env.USERPROFILE, runtimeRoot)
      assert.equal(env.APPDATA, path.join(runtimeRoot, 'AppData', 'Roaming'))
      assert.equal(env.LOCALAPPDATA, path.join(runtimeRoot, 'AppData', 'Local'))
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('buildOpencodeRuntimeEnv refreshes copied auth and clears it on sign-out and account switch', () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vibemux-opencode-runtime-env-'))
  try {
    const runtimeRoot = path.join(tempDir, 'runtime-home')
    const sourceAuthPath = path.join(tempDir, 'local-auth.json')
    const authTargetPath = path.join(runtimeRoot, '.local', 'share', 'opencode', 'auth.json')
    const configContent = JSON.stringify({ model: 'opencode/test' })

    writeFileSync(sourceAuthPath, '{"codexzh":{"type":"api","key":"first"}}')
    const firstEnv = buildOpencodeRuntimeEnv(runtimeRoot, { sourceAuthPath })
    assert.equal(readFileSync(authTargetPath, 'utf8'), '{"codexzh":{"type":"api","key":"first"}}')

    writeFileSync(sourceAuthPath, '{"codexzh":{"type":"api","key":"second"}}')
    const switchedEnv = buildOpencodeRuntimeEnv(runtimeRoot, { sourceAuthPath })
    assert.equal(readFileSync(authTargetPath, 'utf8'), '{"codexzh":{"type":"api","key":"second"}}')
    assert.notEqual(switchedEnv[OPENCODE_AUTH_REVISION_ENV], firstEnv[OPENCODE_AUTH_REVISION_ENV])
    assert.notEqual(
      buildOpencodeServerCacheKey(configContent, switchedEnv),
      buildOpencodeServerCacheKey(configContent, firstEnv),
    )

    rmSync(sourceAuthPath)
    const signedOutEnv = buildOpencodeRuntimeEnv(runtimeRoot, { sourceAuthPath })
    assert.equal(existsSync(authTargetPath), false)
    assert.notEqual(signedOutEnv[OPENCODE_AUTH_REVISION_ENV], switchedEnv[OPENCODE_AUTH_REVISION_ENV])
    assert.notEqual(
      buildOpencodeServerCacheKey(configContent, signedOutEnv),
      buildOpencodeServerCacheKey(configContent, switchedEnv),
    )

    writeFileSync(sourceAuthPath, '{"codexzh":{"type":"api","key":"third"}}')
    buildOpencodeRuntimeEnv(runtimeRoot, { sourceAuthPath })
    assert.equal(readFileSync(authTargetPath, 'utf8'), '{"codexzh":{"type":"api","key":"third"}}')

    const emptyRuntimeRoot = path.join(tempDir, 'empty-home')
    const missingAuthPath = path.join(tempDir, 'missing-auth.json')
    const missingEnv = buildOpencodeRuntimeEnv(emptyRuntimeRoot, { sourceAuthPath: missingAuthPath })
    mkdirSync(emptyRuntimeRoot, { recursive: true })
    assert.equal(existsSync(path.join(emptyRuntimeRoot, '.local', 'share', 'opencode', 'auth.json')), false)
    assert.equal(missingEnv[OPENCODE_AUTH_REVISION_ENV], 'none')
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('buildOpencodeRuntimeEnv keeps separate runtime homes for different acting users', () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vibemux-opencode-runtime-users-'))
  try {
    const sourceAuthPath = path.join(tempDir, 'local-auth.json')
    writeFileSync(sourceAuthPath, '{"codexzh":{"type":"api","key":"shared-local"}}')
    const userA = path.join(tempDir, 'users', 'user-a', 'runtime', 'opencode-home')
    const userB = path.join(tempDir, 'users', 'user-b', 'runtime', 'opencode-home')
    const envA = buildOpencodeRuntimeEnv(userA, { sourceAuthPath })
    const envB = buildOpencodeRuntimeEnv(userB, { sourceAuthPath })
    assert.notEqual(envA.HOME, envB.HOME)
    assert.notEqual(envA.XDG_DATA_HOME, envB.XDG_DATA_HOME)
    assert.equal(readFileSync(path.join(userA, '.local', 'share', 'opencode', 'auth.json'), 'utf8'), readFileSync(sourceAuthPath, 'utf8'))
    assert.equal(readFileSync(path.join(userB, '.local', 'share', 'opencode', 'auth.json'), 'utf8'), readFileSync(sourceAuthPath, 'utf8'))

    rmSync(sourceAuthPath)
    buildOpencodeRuntimeEnv(userA, { sourceAuthPath })
    assert.equal(existsSync(path.join(userA, '.local', 'share', 'opencode', 'auth.json')), false)
    assert.equal(existsSync(path.join(userB, '.local', 'share', 'opencode', 'auth.json')), true)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})
