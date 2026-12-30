import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { checkInstallerPackageUpdate, checkNpmPackageUpdate, getInstallerServerUrl, resolveWorkerReleaseChannel } from './worker-release'

test('packaged worker channel overrides ambient shell channel', () => {
  assert.equal(resolveWorkerReleaseChannel({
    metadataChannel: 'production',
    packageName: 'vibemux-worker',
    environmentChannel: 'preview',
  }), 'production')
  assert.equal(resolveWorkerReleaseChannel({
    metadataChannel: 'preview',
    packageName: 'vibemux-worker',
    environmentChannel: 'preview',
  }), 'production')
  assert.equal(resolveWorkerReleaseChannel({
    packageName: 'vibemux-worker-preview',
    environmentChannel: 'production',
  }), 'preview')
  assert.equal(resolveWorkerReleaseChannel({
    packageName: 'vibemux',
    environmentChannel: 'preview',
  }), 'preview')
  // 兼容窗口：新包名同样识别
  assert.equal(resolveWorkerReleaseChannel({
    packageName: 'wemux-worker',
    environmentChannel: 'preview',
  }), 'production')
  assert.equal(resolveWorkerReleaseChannel({
    packageName: 'wemux-worker-preview',
    environmentChannel: 'production',
  }), 'preview')
})

test('getInstallerServerUrl prefers the paired control-plane cloudUrl over packaged preview defaults', async () => {
  const workerHome = await mkdtemp(path.join(os.tmpdir(), 'wemux-worker-update-home-'))
  const previousHome = process.env.WEMUX_WORKER_HOME
  const previousCloudUrl = process.env.WEMUX_CLOUD_URL
  const previousInstallerUrl = process.env.WEMUX_WORKER_INSTALLER_URL
  const previousInstallUrl = process.env.WEMUX_INSTALL_URL
  try {
    await mkdir(path.join(workerHome, 'node'), { recursive: true })
    await writeFile(path.join(workerHome, 'node', 'config.json'), `${JSON.stringify({
      cloudUrl: 'https://wemux.ai',
    })}\n`)
    process.env.WEMUX_WORKER_HOME = workerHome
    delete process.env.WEMUX_CLOUD_URL
    delete process.env.WEMUX_WORKER_INSTALLER_URL
    delete process.env.WEMUX_INSTALL_URL
    delete process.env.VIBEMUX_WORKER_INSTALLER_URL
    assert.equal(getInstallerServerUrl(), 'https://wemux.ai')
  } finally {
    if (previousHome === undefined) delete process.env.WEMUX_WORKER_HOME
    else process.env.WEMUX_WORKER_HOME = previousHome
    if (previousCloudUrl === undefined) delete process.env.WEMUX_CLOUD_URL
    else process.env.WEMUX_CLOUD_URL = previousCloudUrl
    if (previousInstallerUrl === undefined) delete process.env.WEMUX_WORKER_INSTALLER_URL
    else process.env.WEMUX_WORKER_INSTALLER_URL = previousInstallerUrl
    if (previousInstallUrl === undefined) delete process.env.WEMUX_INSTALL_URL
    else process.env.WEMUX_INSTALL_URL = previousInstallUrl
    await rm(workerHome, { recursive: true, force: true })
  }
})

test('checkInstallerPackageUpdate checks installer manifest for preview packages', async () => {
  const originalInstallerUrl = process.env.VIBEMUX_WORKER_INSTALLER_URL
  const originalFetch = globalThis.fetch

  try {
    process.env.VIBEMUX_WORKER_INSTALLER_URL = 'https://preview.example/install'
    globalThis.fetch = (async (input: string | URL | Request) => {
      assert.equal(String(input), 'https://preview.example/install/worker/manifest.json')
      return new Response(JSON.stringify({
        packageName: 'vibemux-worker-preview',
        packageVersion: '0.3.47-preview.new',
      }), { status: 200 })
    }) as typeof fetch

    const result = await checkInstallerPackageUpdate(
      '0.3.46-preview.old',
      'preview',
      'vibemux-worker-preview',
      'preview',
    )

    assert.equal(result.ok, true)
    assert.equal(result.available, true)
    assert.equal(result.latestVersion, '0.3.47-preview.new')
    assert.equal(result.packageUrl, 'https://preview.example/install/worker/package.tgz')
  } finally {
    if (originalInstallerUrl === undefined) {
      delete process.env.VIBEMUX_WORKER_INSTALLER_URL
    } else {
      process.env.VIBEMUX_WORKER_INSTALLER_URL = originalInstallerUrl
    }
    globalThis.fetch = originalFetch
  }
})

test('checkInstallerPackageUpdate allows vibemux legacy package against wemux manifest in same channel', async () => {
  const originalInstallerUrl = process.env.VIBEMUX_WORKER_INSTALLER_URL
  const originalFetch = globalThis.fetch

  try {
    process.env.VIBEMUX_WORKER_INSTALLER_URL = 'https://preview.example/install'
    globalThis.fetch = (async (input: string | URL | Request) => {
      assert.equal(String(input), 'https://preview.example/install/worker/manifest.json')
      return new Response(JSON.stringify({
        packageName: 'wemux-worker-preview',
        packageVersion: '0.3.114-preview.new',
      }), { status: 200 })
    }) as typeof fetch

    const result = await checkInstallerPackageUpdate(
      '0.3.112-preview.old',
      'preview',
      'vibemux-worker-preview',
      'preview',
    )

    assert.equal(result.ok, true)
    assert.equal(result.available, true)
    assert.equal(result.latestVersion, '0.3.114-preview.new')
    assert.equal(result.packageUrl, 'https://preview.example/install/worker/package.tgz')
  } finally {
    if (originalInstallerUrl === undefined) {
      delete process.env.VIBEMUX_WORKER_INSTALLER_URL
    } else {
      process.env.VIBEMUX_WORKER_INSTALLER_URL = originalInstallerUrl
    }
    globalThis.fetch = originalFetch
  }
})

test('checkInstallerPackageUpdate rejects cross-channel manifest package name', async () => {
  const originalInstallerUrl = process.env.VIBEMUX_WORKER_INSTALLER_URL
  const originalFetch = globalThis.fetch

  try {
    process.env.VIBEMUX_WORKER_INSTALLER_URL = 'https://preview.example/install'
    globalThis.fetch = (async () => {
      return new Response(JSON.stringify({
        packageName: 'wemux-worker',
        packageVersion: '0.3.114',
      }), { status: 200 })
    }) as typeof fetch

    const result = await checkInstallerPackageUpdate(
      '0.3.112-preview.old',
      'preview',
      'vibemux-worker-preview',
      'preview',
    )

    assert.equal(result.ok, false)
    assert.equal(result.available, false)
    assert.match(result.message, /通道不匹配/)
  } finally {
    if (originalInstallerUrl === undefined) {
      delete process.env.VIBEMUX_WORKER_INSTALLER_URL
    } else {
      process.env.VIBEMUX_WORKER_INSTALLER_URL = originalInstallerUrl
    }
    globalThis.fetch = originalFetch
  }
})

test('checkNpmPackageUpdate falls back to installer manifest when npm metadata fails', async () => {
  const result = await checkNpmPackageUpdate(
    '0.3.83-preview.old',
    'preview',
    'vibemux-worker-preview',
    'preview',
    {
      loadPackageMetadata: async () => {
        throw new Error('registry unavailable')
      },
      checkInstallerFallback: async () => ({
        ok: true,
        currentVersion: '0.3.83-preview.old',
        latestVersion: '0.3.86-preview.new',
        channel: 'preview',
        available: true,
        packageName: 'vibemux-worker-preview',
        packageTag: 'preview',
        packageUrl: 'https://preview.example/install/worker/package.tgz',
        message: '检测到 installer 新版本 0.3.86-preview.new。',
      }),
    },
  )

  assert.equal(result.ok, true)
  assert.equal(result.available, true)
  assert.equal(result.latestVersion, '0.3.86-preview.new')
  assert.equal(result.packageUrl, 'https://preview.example/install/worker/package.tgz')
})

test('checkNpmPackageUpdate falls back when npm dist-tag is missing', async () => {
  const result = await checkNpmPackageUpdate(
    '0.3.83-preview.old',
    'preview',
    'vibemux-worker-preview',
    'preview',
    {
      loadPackageMetadata: async () => ({ 'dist-tags': {} }),
      checkInstallerFallback: async () => ({
        ok: true,
        currentVersion: '0.3.83-preview.old',
        latestVersion: '0.3.86-preview.new',
        channel: 'preview',
        available: true,
        packageName: 'vibemux-worker-preview',
        packageTag: 'preview',
        packageUrl: 'https://preview.example/install/worker/package.tgz',
        message: '检测到 installer 新版本 0.3.86-preview.new。',
      }),
    },
  )

  assert.equal(result.ok, true)
  assert.equal(result.available, true)
  assert.equal(result.latestVersion, '0.3.86-preview.new')
})
