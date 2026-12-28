import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { Route } from '../../routes/download'
import { DownloadPage } from './download-page'
import {
  DOWNLOAD_MANIFEST_URL,
  buildDownloadUrl,
  isUsableDownloadsManifest,
  loadLiveDownloadsManifest,
  parsePlatforms,
  resolveDownloadsManifest,
  type DesktopDownloadsManifest,
  type R2DownloadsManifest,
} from './download-manifest'

const fallbackManifest = JSON.parse(
  readFileSync(new URL('../../data/desktop-downloads.json', import.meta.url), 'utf8'),
) as DesktopDownloadsManifest

const publishedV0133Manifest: DesktopDownloadsManifest = {
  version: '0.3.133',
  generatedAt: '2026-12-28T13:03:59.041Z',
  files: [
    {
      name: 'Wemux-0.3.133-arm64-mac.zip',
      size: 167597023,
      sha512: 'SP9M+7WOK1Jpt1I7ngaFlrNm9SVbdTqJwhwXw21z08ikOtdTC9jQ1dm0sNcPr9Wwls5x4jHl3Q/pSNmhyyTJZg==',
    },
    {
      name: 'Wemux-0.3.133-arm64.dmg',
      size: 169075151,
      sha512: 'rKQrXP4VB4lRRJuV3jQ1zDSm3IhXYjW3YJqGTskF926TyC1dP9KnDU6zfidAg/z9vs4Gr5j63zX3Rh4t03UPPw==',
    },
    {
      name: 'Wemux-0.3.133-mac.zip',
      size: 174561483,
      sha512: 'BgH/50wbrfqUrG7/GzXuIPKxKB9YbYYNq02Rx7j5SFEdzaoAEIJtpBI7eYYWaXqaH+z0vKqVFSrsSa2ABSjskw==',
    },
    {
      name: 'Wemux-0.3.133-x64-setup.exe',
      size: 147605828,
      sha512: '92udRenMlarxwZ1BUdrbwQMmqdjJ5KyHp6Bz1r/1oDE+UmHVEWuyefKt5aAH8sjJV79mMXO9HpSCc3Cbug5wZg==',
    },
    {
      name: 'Wemux-0.3.133-x64.dmg',
      size: 176075600,
      sha512: 'STK/U1kHLT6y9xL0rEweSKYoOHj2RtdY/l9xgNwwoOTt18NITVzVhFeEfVbE9YqhaFhohukHk5FcK4RUILxq6A==',
    },
  ],
}

const jsonResponse = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })

test('fallback manifest matches the published v0.3.133 release with all five files', () => {
  assert.deepEqual(fallbackManifest, publishedV0133Manifest)
  assert.equal(fallbackManifest.version, '0.3.133')
  assert.equal(fallbackManifest.files.length, 5)
  assert.equal(isUsableDownloadsManifest(fallbackManifest), true)
})

test('three architecture installers resolve to downloads.wemux.ai URLs for v0.3.133', () => {
  const platforms = parsePlatforms(fallbackManifest, null, 'other')
  assert.deepEqual(platforms.map((platform) => platform.id), ['macos-arm64', 'macos-x64', 'windows-x64'])
  assert.deepEqual(platforms.map((platform) => platform.url), [
    'https://downloads.wemux.ai/desktop/Wemux-0.3.133-arm64.dmg',
    'https://downloads.wemux.ai/desktop/Wemux-0.3.133-x64.dmg',
    'https://downloads.wemux.ai/desktop/Wemux-0.3.133-x64-setup.exe',
  ])
  for (const platform of platforms) {
    assert.equal(platform.url, buildDownloadUrl(platform.file.name))
    assert.equal(platform.file.name.includes('0.3.133'), true)
    assert.equal(platform.recommended, false)
  }

  assert.equal(parsePlatforms(fallbackManifest, 'arm64', 'macos')[0]?.recommended, true)
  assert.equal(parsePlatforms(fallbackManifest, 'x64', 'macos')[1]?.recommended, true)
  assert.equal(parsePlatforms(fallbackManifest, null, 'windows')[2]?.recommended, true)
})

test('initial SSR HTML (scripts disabled) renders v0.3.133 installers and checksums from the fallback manifest', () => {
  const html = renderToStaticMarkup(<DownloadPage manifest={fallbackManifest} />)
  assert.match(html, /v0\.3\.133 · macOS/)
  for (const platform of parsePlatforms(fallbackManifest, null, 'other')) {
    assert.ok(html.includes(`href="${platform.url}"`), `missing download link ${platform.url}`)
    assert.ok(html.includes(platform.file.name), `missing file name ${platform.file.name}`)
    assert.ok(html.includes(platform.file.sha512), `missing checksum for ${platform.file.name}`)
  }
  assert.equal(html.includes('0.3.132'), false)
  assert.equal(html.includes('Wemux-0.3.132'), false)
  const anchorCount = html.match(/<a [^>]*href="https:\/\/downloads\.wemux\.ai\/desktop\/Wemux-0\.3\.133-[^"]+"/g)?.length ?? 0
  assert.equal(anchorCount, 3)
})

test('download route JSON-LD reports softwareVersion 0.3.133', () => {
  const head = (Route.options as unknown as {
    head?: () => { meta?: Array<Record<string, unknown>> }
  }).head?.()
  const structuredData = head?.meta?.find((entry) => 'script:ld+json' in entry)?.['script:ld+json'] as {
    '@graph'?: Array<Record<string, unknown>>
  } | undefined
  const software = structuredData?.['@graph']?.find((node) => node['@type'] === 'SoftwareApplication')
  assert.ok(software, 'SoftwareApplication JSON-LD is missing')
  assert.equal(software.softwareVersion, '0.3.133')
  assert.equal(software.url, 'https://wemux.ai/download')
  assert.equal(software.operatingSystem, 'macOS, Windows')
})

test('live manifest success loads v0.3.133 from R2 with no-store and replaces the fallback', async () => {
  const calls: Array<{ url: string; cache?: string }> = []
  const live = structuredClone(publishedV0133Manifest)
  const result = await loadLiveDownloadsManifest(async (input, init) => {
    calls.push({ url: String(input), cache: init?.cache })
    return jsonResponse(live)
  })
  assert.deepEqual(calls, [{ url: DOWNLOAD_MANIFEST_URL, cache: 'no-store' }])
  assert.deepEqual(result, live)
  const resolved = resolveDownloadsManifest(fallbackManifest, result)
  assert.equal(resolved.live, true)
  assert.equal(resolved.manifest.version, '0.3.133')
  assert.deepEqual(parsePlatforms(resolved.manifest, null, 'other').map((platform) => platform.url), [
    'https://downloads.wemux.ai/desktop/Wemux-0.3.133-arm64.dmg',
    'https://downloads.wemux.ai/desktop/Wemux-0.3.133-x64.dmg',
    'https://downloads.wemux.ai/desktop/Wemux-0.3.133-x64-setup.exe',
  ])
})

test('live manifest failures keep the build-time v0.3.133 fallback', async () => {
  const failures: Array<() => Promise<Response>> = [
    async () => { throw new TypeError('network down') },
    async () => new Response('service unavailable', { status: 503 }),
    async () => new Response('not json', { status: 200 }),
    async () => jsonResponse({ version: '0.3.134', generatedAt: '2026-12-29T00:00:00.000Z', files: [] }),
    async () => jsonResponse({ version: 'v0.3.134', files: publishedV0133Manifest.files }),
    async () => jsonResponse({
      version: '0.3.134',
      files: [{ ...publishedV0133Manifest.files[0], sha512: '' }],
    }),
    async () => jsonResponse({
      version: '0.3.134',
      files: [{ ...publishedV0133Manifest.files[0], size: 0 }],
    }),
    async () => jsonResponse({
      version: '0.3.134',
      files: [{ ...publishedV0133Manifest.files[0], name: '../Wemux-0.3.134-arm64.dmg' }],
    }),
    async () => jsonResponse(null),
  ]

  for (const fail of failures) {
    const live = await loadLiveDownloadsManifest(fail as typeof fetch)
    assert.equal(live, null)
    const resolved = resolveDownloadsManifest(fallbackManifest, live)
    assert.equal(resolved.live, false)
    assert.equal(resolved.manifest, fallbackManifest)
    assert.equal(resolved.manifest.version, '0.3.133')
  }

  const html = renderToStaticMarkup(<DownloadPage manifest={fallbackManifest} />)
  assert.ok(html.includes('href="https://downloads.wemux.ai/desktop/Wemux-0.3.133-arm64.dmg"'))
})

test('a newer valid live manifest renders after load', async () => {
  const newer: R2DownloadsManifest = {
    version: '0.3.134',
    generatedAt: '2026-12-29T00:00:00.000Z',
    files: publishedV0133Manifest.files.map((file) => ({
      ...file,
      name: file.name.replace('0.3.133', '0.3.134'),
    })),
  }
  const live = await loadLiveDownloadsManifest(async () => jsonResponse(newer))
  const resolved = resolveDownloadsManifest(fallbackManifest, live)
  assert.equal(resolved.live, true)
  assert.equal(resolved.manifest.version, '0.3.134')
  const html = renderToStaticMarkup(<DownloadPage manifest={resolved.manifest} />)
  assert.match(html, /v0\.3\.134 · macOS/)
  assert.ok(html.includes('href="https://downloads.wemux.ai/desktop/Wemux-0.3.134-x64.dmg"'))
})
