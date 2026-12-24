import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { resolveOpencodeExecutable, resolveSpawnableOpencodeExecutable } from './opencode-runtime'

test('resolveSpawnableOpencodeExecutable unwraps a Windows cmd shim to the real executable', { skip: process.platform !== 'win32' }, () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vibemux-opencode-wrapper-'))
  const binDir = path.join(tempDir, 'bin')
  const realExecutable = path.join(tempDir, 'pkg', 'opencode.exe')
  const wrapperPath = path.join(binDir, 'opencode.cmd')
  const previousPath = process.env.PATH

  try {
    mkdirSync(binDir, { recursive: true })
    mkdirSync(path.dirname(realExecutable), { recursive: true })
    writeFileSync(realExecutable, '')
    writeFileSync(wrapperPath, '@ECHO off\r\n"%~dp0\\..\\pkg\\opencode.exe" %*\r\n')
    process.env.PATH = binDir

    assert.equal(resolveSpawnableOpencodeExecutable(tempDir), realExecutable)
  } finally {
    if (previousPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = previousPath
    }
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('resolveOpencodeExecutable finds Windows npm prefix opencode binary', () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vibemux-opencode-runtime-'))
  const previousPath = process.env.PATH
  const previousPrefix = process.env.VIBEMUX_WORKER_INSTALL_PREFIX
  const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')

  try {
    const executablePath = path.join(tempDir, 'node_modules', 'opencode-ai', 'bin', 'opencode.exe')
    mkdirSync(path.dirname(executablePath), { recursive: true })
    writeFileSync(executablePath, '')

    Object.defineProperty(process, 'platform', { value: 'win32' })
    process.env.PATH = ''
    process.env.VIBEMUX_WORKER_INSTALL_PREFIX = tempDir

    assert.equal(resolveOpencodeExecutable(tempDir), executablePath)
  } finally {
    if (originalPlatformDescriptor) {
      Object.defineProperty(process, 'platform', originalPlatformDescriptor)
    }
    if (previousPath === undefined) {
      delete process.env.PATH
    } else {
      process.env.PATH = previousPath
    }
    if (previousPrefix === undefined) {
      delete process.env.VIBEMUX_WORKER_INSTALL_PREFIX
    } else {
      process.env.VIBEMUX_WORKER_INSTALL_PREFIX = previousPrefix
    }
    rmSync(tempDir, { recursive: true, force: true })
  }
})
