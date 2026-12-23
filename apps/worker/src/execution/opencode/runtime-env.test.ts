// [INPUT]: Isolated runtime roots and local OpenCode auth files.
// [OUTPUT]: Assertions for OpenCode HOME/XDG isolation and auth provisioning.
// [POS]: OpenCode runtime-home unit coverage.
// [PROTOCOL]: 变更时更新此头部，然后检查同目录 AGENTS.md

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildOpencodeRuntimeEnv } from './runtime-env'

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

test('buildOpencodeRuntimeEnv refreshes copied auth and tolerates missing auth', () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vibemux-opencode-runtime-env-'))
  try {
    const runtimeRoot = path.join(tempDir, 'runtime-home')
    const sourceAuthPath = path.join(tempDir, 'local-auth.json')
    writeFileSync(sourceAuthPath, '{"codexzh":{"type":"api","key":"first"}}')
    buildOpencodeRuntimeEnv(runtimeRoot, { sourceAuthPath })
    writeFileSync(sourceAuthPath, '{"codexzh":{"type":"api","key":"second"}}')
    buildOpencodeRuntimeEnv(runtimeRoot, { sourceAuthPath })
    assert.equal(
      readFileSync(path.join(runtimeRoot, '.local', 'share', 'opencode', 'auth.json'), 'utf8'),
      '{"codexzh":{"type":"api","key":"second"}}',
    )

    const emptyRuntimeRoot = path.join(tempDir, 'empty-home')
    const missingAuthPath = path.join(tempDir, 'missing-auth.json')
    buildOpencodeRuntimeEnv(emptyRuntimeRoot, { sourceAuthPath: missingAuthPath })
    mkdirSync(emptyRuntimeRoot, { recursive: true })
    assert.equal(existsSync(path.join(emptyRuntimeRoot, '.local', 'share', 'opencode', 'auth.json')), false)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})
