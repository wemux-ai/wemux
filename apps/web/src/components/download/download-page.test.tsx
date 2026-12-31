import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { changeLanguage } from '../../lib/i18n'
import { Route } from '../../routes/download'
import { DownloadPage } from './download-page'
import {
  DOWNLOAD_MANIFEST_URL,
  buildDownloadUrl,
  detectArch,
  isUsableDownloadsManifest,
  loadLiveDownloadsManifest,
  parsePlatforms,
  resolveDownloadsManifest,
  resolveMacArch,
  resolvePrimaryDownload,
  type DesktopDownloadsManifest,
  type R2DownloadsManifest,
} from './download-manifest'

const fallbackManifest = JSON.parse(
  readFileSync(new URL('../../data/desktop-downloads.json', import.meta.url), 'utf8'),
) as DesktopDownloadsManifest

const publishedV0136Manifest: DesktopDownloadsManifest = {
  version: '0.3.136',
  generatedAt: '2026-12-30T14:52:57.997Z',
  files: [
    {
      name: 'Wemux-0.3.136-arm64-mac.zip',
      size: 169106117,
      sha512: 'LLtW6IY6Y5ScOTRR2PN+ObtHW3hVICczXY9F5DnNyrvGs9Ww7/Y5fXT09OluNYK0eXmzjRN1NxND0IfPKdMJAg==',
    },
    {
      name: 'Wemux-0.3.136-arm64.dmg',
      size: 172237108,
      sha512: 'yAV4puwf8uz6HzvVl5Y8yGJLDjUPRzwCcjStj4gNlsZQjd2aBN184+rczgtO75hmg3dBimsmuu8Irfn/15RnTg==',
    },
    {
      name: 'Wemux-0.3.136-mac.zip',
      size: 174807271,
      sha512: 'WWqWWY12Y8IVJOMxChXSPSRt1CbxjpA8UIznFmGLLonVFdxwtD6H8davpPHrQteeA9+cwl6iOVx+jz1cvq/ZaA==',
    },
    {
      name: 'Wemux-0.3.136-x64-setup.exe',
      size: 147748435,
      sha512: 'ls9qGbassLwSpkScoeHrZc6oW7WrC2MlLKGdfBVFgF/W+Yz0DhrEQu7mRCbjeChtIXbfyrAyxazYLzf7FKWChA==',
    },
    {
      name: 'Wemux-0.3.136-x64.dmg',
      size: 178235186,
      sha512: 'x+9cMJGGDSlXbUd6Do7VUUHKwQf7QKltVholxJpReQCt5HDu1TqjdQXSWw8rola4RaPQUTB4wdxZMmSBupt74A==',
    },
  ],
}

const frozenIntelMacUA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const jsonResponse = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })

test('fallback manifest matches the published v0.3.136 release with all five files', () => {
  assert.deepEqual(fallbackManifest, publishedV0136Manifest)
  assert.equal(fallbackManifest.version, '0.3.136')
  assert.equal(fallbackManifest.files.length, 5)
  assert.equal(isUsableDownloadsManifest(fallbackManifest), true)
})

test('three architecture installers resolve to downloads.wemux.ai URLs for v0.3.136', () => {
  const platforms = parsePlatforms(fallbackManifest, null, 'other')
  assert.deepEqual(platforms.map((platform) => platform.id), ['macos-arm64', 'macos-x64', 'windows-x64'])
  assert.deepEqual(platforms.map((platform) => platform.url), [
    'https://downloads.wemux.ai/desktop/Wemux-0.3.136-arm64.dmg',
    'https://downloads.wemux.ai/desktop/Wemux-0.3.136-x64.dmg',
    'https://downloads.wemux.ai/desktop/Wemux-0.3.136-x64-setup.exe',
  ])
  for (const platform of platforms) {
    assert.equal(platform.url, buildDownloadUrl(platform.file.name))
    assert.equal(platform.file.name.includes('0.3.136'), true)
    assert.equal(platform.recommended, false)
  }

  assert.equal(parsePlatforms(fallbackManifest, 'arm64', 'macos')[0]?.recommended, true)
  assert.equal(parsePlatforms(fallbackManifest, 'x64', 'macos')[1]?.recommended, true)
  assert.equal(parsePlatforms(fallbackManifest, null, 'macos')[0]?.recommended, true)
  assert.equal(parsePlatforms(fallbackManifest, null, 'windows')[2]?.recommended, true)
})

test('frozen Intel Mac OS X user agents default to Apple Silicon unless x86 is proven', async () => {
  assert.equal(resolveMacArch({ userAgent: frozenIntelMacUA }), 'arm64')
  assert.equal(resolveMacArch({
    userAgent: frozenIntelMacUA,
    webglRenderer: 'Apple M2',
  }), 'arm64')
  assert.equal(resolveMacArch({
    userAgent: frozenIntelMacUA,
    webglRenderer: 'Apple GPU',
  }), 'arm64')
  assert.equal(resolveMacArch({
    userAgent: frozenIntelMacUA,
    architectureHint: 'arm',
  }), 'arm64')
  assert.equal(resolveMacArch({
    userAgent: frozenIntelMacUA,
    architectureHint: 'x86',
  }), 'x64')
  assert.equal(resolveMacArch({
    userAgent: frozenIntelMacUA,
    webglRenderer: 'Intel Iris OpenGL Engine',
  }), 'x64')

  assert.equal(await detectArch({
    userAgent: frozenIntelMacUA,
    readWebGLRenderer: () => null,
  }), 'arm64')
  assert.equal(await detectArch({
    userAgent: frozenIntelMacUA,
    getHighEntropyValues: async () => ({ architecture: 'arm' }),
    readWebGLRenderer: () => 'Apple GPU',
  }), 'arm64')
  assert.equal(await detectArch({
    userAgent: frozenIntelMacUA,
    getHighEntropyValues: async () => ({ architecture: 'x86' }),
    readWebGLRenderer: () => null,
  }), 'x64')
  assert.equal(await detectArch({
    userAgent: frozenIntelMacUA,
    getHighEntropyValues: async () => ({ architecture: 'x86' }),
    readWebGLRenderer: () => 'Apple M1',
  }), 'arm64')

  const platforms = parsePlatforms(fallbackManifest, await detectArch({
    userAgent: frozenIntelMacUA,
    readWebGLRenderer: () => null,
  }), 'macos')
  assert.equal(platforms[0]?.recommended, true)
  assert.equal(platforms[1]?.recommended, false)
  assert.equal(resolvePrimaryDownload(platforms, 'macos', 'arm64')?.id, 'macos-arm64')
})

test('download page renders a single hero CTA, platform cards, and a collapsed checksum drawer', async () => {
  await changeLanguage('en')
  const html = renderToStaticMarkup(<DownloadPage manifest={fallbackManifest} />)

  assert.match(html, /Download Wemux/)
  assert.match(html, /Download for macOS/)
  assert.match(html, /Open Web App/)
  assert.match(html, /Download for Apple Silicon \(M1–M4\)/)
  assert.match(html, /Intel Mac \(x64\)/)
  assert.match(html, /Download for Windows/)
  assert.match(html, /Requires macOS 13\+/)
  assert.match(html, /Windows 10\/11 \(64-bit\)/)
  assert.match(html, /No install needed — start right in your browser/)
  assert.match(html, /View all installers &amp; SHA-512 checksums/)
  assert.equal(html.includes('OPEN SOURCE'), false)
  assert.equal(html.includes('SHA-512 VERIFIED'), false)
  assert.equal(html.includes('LIVE R2 MANIFEST'), false)
  assert.equal(html.includes('macOS · Intel'), false)
  assert.match(html, /<details(?![^>]*\sopen)/)
  assert.equal(html.includes('<details open'), false)
  assert.equal(html.includes('<img'), false)
  assert.match(html, /<svg[^>]*viewBox="0 0 512 512"/)
  assert.match(html, /id="wemux-language-switcher"/)
  assert.equal(html.includes('radix-'), false)
  assert.match(html, /Download for macOS/)
  assert.equal(html.includes('Your device'), false)

  for (const file of fallbackManifest.files) {
    assert.ok(html.includes(file.name), `missing file name ${file.name}`)
    assert.ok(html.includes(file.sha512), `missing checksum for ${file.name}`)
  }
  for (const platform of parsePlatforms(fallbackManifest, null, 'other')) {
    assert.ok(html.includes(`href="${platform.url}"`), `missing download link ${platform.url}`)
  }
  assert.equal(html.includes('0.3.135'), false)
  assert.equal(html.includes('Wemux-0.3.135'), false)
})

test('download page Chinese copy covers the hero CTA, platform cards, and checksum drawer', async () => {
  await changeLanguage('zh')
  const html = renderToStaticMarkup(<DownloadPage manifest={fallbackManifest} />)
  assert.match(html, /下载 Wemux/)
  assert.match(html, /下载 macOS 版/)
  assert.match(html, /直接打开网页版/)
  assert.match(html, /下载 Apple Silicon 版 \(M1–M4\)/)
  assert.match(html, /Intel Mac 版本（x64）/)
  assert.match(html, /下载 Windows 安装包/)
  assert.match(html, /支持 macOS 13\+/)
  assert.match(html, /网页版/)
  assert.match(html, /查看所有安装包与 SHA-512 校验信息/)
  await changeLanguage('en')
})

test('download route JSON-LD reports softwareVersion 0.3.136', () => {
  const head = (Route.options as unknown as {
    head?: () => { meta?: Array<Record<string, unknown>> }
  }).head?.()
  const structuredData = head?.meta?.find((entry) => 'script:ld+json' in entry)?.['script:ld+json'] as {
    '@graph'?: Array<Record<string, unknown>>
  } | undefined
  const software = structuredData?.['@graph']?.find((node) => node['@type'] === 'SoftwareApplication')
  assert.ok(software, 'SoftwareApplication JSON-LD is missing')
  assert.equal(software.softwareVersion, '0.3.136')
  assert.equal(software.url, 'https://wemux.ai/download')
  assert.equal(software.operatingSystem, 'macOS, Windows')
})

test('live manifest success loads v0.3.136 from R2 with no-store and replaces the fallback', async () => {
  const calls: Array<{ url: string; cache?: string }> = []
  const live = structuredClone(publishedV0136Manifest)
  const result = await loadLiveDownloadsManifest(async (input, init) => {
    calls.push({ url: String(input), cache: init?.cache })
    return jsonResponse(live)
  })
  assert.deepEqual(calls, [{ url: DOWNLOAD_MANIFEST_URL, cache: 'no-store' }])
  assert.deepEqual(result, live)
  const resolved = resolveDownloadsManifest(fallbackManifest, result)
  assert.equal(resolved.live, true)
  assert.equal(resolved.manifest.version, '0.3.136')
  assert.deepEqual(parsePlatforms(resolved.manifest, null, 'other').map((platform) => platform.url), [
    'https://downloads.wemux.ai/desktop/Wemux-0.3.136-arm64.dmg',
    'https://downloads.wemux.ai/desktop/Wemux-0.3.136-x64.dmg',
    'https://downloads.wemux.ai/desktop/Wemux-0.3.136-x64-setup.exe',
  ])
})

test('live manifest failures keep the build-time v0.3.136 fallback', async () => {
  const failures: Array<() => Promise<Response>> = [
    async () => { throw new TypeError('network down') },
    async () => new Response('service unavailable', { status: 503 }),
    async () => new Response('not json', { status: 200 }),
    async () => jsonResponse({ version: '0.3.137', generatedAt: '2026-12-31T00:00:00.000Z', files: [] }),
    async () => jsonResponse({ version: 'v0.3.137', files: publishedV0136Manifest.files }),
    async () => jsonResponse({
      version: '0.3.137',
      files: [{ ...publishedV0136Manifest.files[0], sha512: '' }],
    }),
    async () => jsonResponse({
      version: '0.3.137',
      files: [{ ...publishedV0136Manifest.files[0], size: 0 }],
    }),
    async () => jsonResponse({
      version: '0.3.137',
      files: [{ ...publishedV0136Manifest.files[0], name: '../Wemux-0.3.137-arm64.dmg' }],
    }),
    async () => jsonResponse(null),
  ]

  for (const fail of failures) {
    const live = await loadLiveDownloadsManifest(fail as typeof fetch)
    assert.equal(live, null)
    const resolved = resolveDownloadsManifest(fallbackManifest, live)
    assert.equal(resolved.live, false)
    assert.equal(resolved.manifest, fallbackManifest)
    assert.equal(resolved.manifest.version, '0.3.136')
  }

  const html = renderToStaticMarkup(<DownloadPage manifest={fallbackManifest} />)
  assert.ok(html.includes('href="https://downloads.wemux.ai/desktop/Wemux-0.3.136-arm64.dmg"'))
})

test('a newer valid live manifest renders after load', async () => {
  const newer: R2DownloadsManifest = {
    version: '0.3.137',
    generatedAt: '2026-12-31T00:00:00.000Z',
    files: publishedV0136Manifest.files.map((file) => ({
      ...file,
      name: file.name.replace('0.3.136', '0.3.137'),
    })),
  }
  const live = await loadLiveDownloadsManifest(async () => jsonResponse(newer))
  const resolved = resolveDownloadsManifest(fallbackManifest, live)
  assert.equal(resolved.live, true)
  assert.equal(resolved.manifest.version, '0.3.137')
  const html = renderToStaticMarkup(<DownloadPage manifest={resolved.manifest} />)
  assert.match(html, /v0\.3\.137/)
  assert.ok(html.includes('href="https://downloads.wemux.ai/desktop/Wemux-0.3.137-x64.dmg"'))
})
