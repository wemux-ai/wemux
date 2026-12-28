import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { handlePageRequest, isConsoleSpaPath, isShellEligiblePath } from './page-fallback'
import {
  applyRequestAnalyticsToShellHtml,
  buildNotFoundShellHtml,
  resolveGoogleAnalyticsMeasurementId,
} from './web-shell'

const indexHtml = readFileSync(path.resolve(process.cwd(), 'apps/web/index.html'), 'utf8')
const oldFallbackTitle = 'wemux | AI Coding Delivery for Real Repositories and Workers'
const oldFallbackDescription = 'wemux orchestrates AI coding work across real repositories, workers, branches, logs, and review flows.'

const shellResponse = () => new Response(indexHtml, {
  headers: { 'Content-Type': 'text/html; charset=utf-8' },
  status: 200,
})

const notFoundResponse = () => new Response(buildNotFoundShellHtml(indexHtml), {
  headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'X-Robots-Tag': 'noindex, nofollow',
  },
  status: 404,
  statusText: 'Not Found',
})

const createDeps = (overrides: Partial<Parameters<typeof handlePageRequest>[1]> = {}) => ({
  landingEntries: [],
  renderNotFoundShellPage: async () => notFoundResponse(),
  renderShellPage: async () => shellResponse(),
  servePublicFile: async () => null,
  ...overrides,
})

test('default web shell marks itself noindex and drops the old fallback title/description', () => {
  assert.match(indexHtml, /<meta name="robots" content="noindex, nofollow" \/>/)
  assert.match(indexHtml, /<meta name="googlebot" content="noindex, nofollow" \/>/)
  assert.equal(indexHtml.includes(oldFallbackTitle), false)
  assert.equal(indexHtml.includes(oldFallbackDescription), false)
})

test('not-found shell injects robots/googlebot noindex,nofollow and removes the old fallback claim', () => {
  const html = buildNotFoundShellHtml(indexHtml)

  assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/)
  assert.match(html, /<meta name="googlebot" content="noindex, nofollow" \/>/)
  assert.equal(html.includes(oldFallbackTitle), false)
  assert.equal(html.includes(oldFallbackDescription), false)
})

test('web shell injects production GA4 only for indexable hosts', () => {
  assert.equal(indexHtml.includes('G-KHSGWBC0DV'), false)
  assert.match(indexHtml, /<!-- wemux-google-analytics -->/)

  const previousPreviewId = process.env.WEMUX_GA_PREVIEW_MEASUREMENT_ID
  delete process.env.WEMUX_GA_PREVIEW_MEASUREMENT_ID
  try {
    assert.equal(resolveGoogleAnalyticsMeasurementId('wemux.ai'), 'G-KHSGWBC0DV')
    assert.equal(resolveGoogleAnalyticsMeasurementId('www.wemux.ai:443'), 'G-KHSGWBC0DV')
    assert.equal(resolveGoogleAnalyticsMeasurementId('wemux.xyz'), '')
    assert.equal(resolveGoogleAnalyticsMeasurementId('pr-1.wemux.xyz'), '')

    const productionHtml = applyRequestAnalyticsToShellHtml(indexHtml, new Request('https://wemux.ai/'))
    assert.match(productionHtml, /googletagmanager\.com\/gtag\/js\?id=G-KHSGWBC0DV/)
    assert.match(productionHtml, /gtag\('config', 'G-KHSGWBC0DV'/)

    for (const url of ['https://wemux.xyz/', 'https://pr-1.wemux.xyz/', 'https://wemux.ai.evil.test/']) {
      const previewHtml = applyRequestAnalyticsToShellHtml(indexHtml, new Request(url))
      assert.equal(previewHtml.includes('G-KHSGWBC0DV'), false, `unexpected production GA4 on ${url}`)
      assert.equal(previewHtml.includes('googletagmanager.com'), false, `unexpected gtag script on ${url}`)
    }

    process.env.WEMUX_GA_PREVIEW_MEASUREMENT_ID = 'G-PREVIEW123'
    assert.equal(resolveGoogleAnalyticsMeasurementId('wemux.xyz'), 'G-PREVIEW123')
    assert.equal(resolveGoogleAnalyticsMeasurementId('wemux.ai'), 'G-KHSGWBC0DV')
    process.env.WEMUX_GA_PREVIEW_MEASUREMENT_ID = 'G-KHSGWBC0DV'
    assert.equal(resolveGoogleAnalyticsMeasurementId('wemux.xyz'), '')
  } finally {
    if (previousPreviewId === undefined) {
      delete process.env.WEMUX_GA_PREVIEW_MEASUREMENT_ID
    } else {
      process.env.WEMUX_GA_PREVIEW_MEASUREMENT_ID = previousPreviewId
    }
  }
})

test('classifies console SPA routes and rejects unrelated paths', () => {
  const validConsolePaths = [
    '/login',
    '/invite/token-123',
    '/lab',
    '/projects',
    '/projects/123',
    '/workspaces',
    '/tasks/42',
    '/agents/developer',
    '/chat',
    '/computers/machine-1',
    '/execution',
    '/settings',
    '/admin',
    '/admin/users',
    '/enterprise',
    '/enterprise/billing',
    '/feedback',
    '/skills',
    '/mcp',
    '/actions',
    '/workspace',
    '/shared/token-123',
    '/profile/user-1',
  ]
  const invalidConsolePaths = [
    '/does-not-exist',
    '/projects-extra',
    '/login-not-real',
    '/agents-and-more',
    '/random/path',
  ]

  for (const pathname of validConsolePaths) {
    assert.equal(isConsoleSpaPath(pathname), true, `expected console path ${pathname}`)
  }
  for (const pathname of invalidConsolePaths) {
    assert.equal(isConsoleSpaPath(pathname), false, `expected non-console path ${pathname}`)
  }
})

test('shell-eligible paths include console, docs, and indexed marketing pages', () => {
  const validPaths = [
    '/login',
    '/admin/users',
    '/docs',
    '/docs/en/docs',
    '/',
    '/pricing',
    '/blog',
    '/compare',
    '/use-cases',
    '/topics',
    '/download',
    '/docs/worker-install',
    '/blog/what-is-an-ai-native-organization-os',
    '/use-cases/ai-native-organization-os',
    '/topics/ai-native-organization-os',
  ]
  const invalidPaths = [
    '/definitely-not-a-real-page',
    '/blog/not-a-real-post',
    '/compare/not-a-real-comparison',
    '/use-cases/not-a-real-use-case',
    '/topics/not-a-real-topic',
    '/foo/bar',
  ]

  for (const pathname of validPaths) {
    assert.equal(isShellEligiblePath(pathname), true, `expected eligible path ${pathname}`)
  }
  for (const pathname of invalidPaths) {
    assert.equal(isShellEligiblePath(pathname), false, `expected ineligible path ${pathname}`)
  }
})

test('unknown paths return real 404 HTML with noindex,nofollow', async () => {
  let shellCalls = 0
  let notFoundCalls = 0
  const response = await handlePageRequest(new Request('https://wemux.ai/not-a-real-page'), createDeps({
    renderNotFoundShellPage: async () => {
      notFoundCalls += 1
      return notFoundResponse()
    },
    renderShellPage: async () => {
      shellCalls += 1
      return shellResponse()
    },
  }))

  assert.equal(response.status, 404)
  assert.equal(shellCalls, 0)
  assert.equal(notFoundCalls, 1)
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow')
  const html = await response.text()
  assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/)
  assert.match(html, /<meta name="googlebot" content="noindex, nofollow" \/>/)
  assert.equal(html.includes(oldFallbackTitle), false)
})

test('valid console routes return the 200 SPA shell with noindex,nofollow', async () => {
  for (const pathname of ['/login', '/admin/users', '/lab', '/projects/123', '/workspaces', '/tasks/7']) {
    const response = await handlePageRequest(new Request(`https://wemux.ai${pathname}`), createDeps())
    assert.equal(response.status, 200, `expected 200 for ${pathname}`)
    const html = await response.text()
    assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/, `missing robots meta for ${pathname}`)
    assert.match(html, /<meta name="googlebot" content="noindex, nofollow" \/>/, `missing googlebot meta for ${pathname}`)
  }
})

test('valid marketing routes return 200 from the landing entry, with a 200 shell fallback in OSS', async () => {
  const landingRequests: string[] = []
  const response = await handlePageRequest(new Request('https://wemux.ai/blog/what-is-an-ai-native-organization-os'), createDeps({
    landingEntries: [{
      handlePageRequest: async ({ req }) => {
        landingRequests.push(new URL(req.url).pathname)
        return new Response('<html><head><meta name="robots" content="index, follow" /></head><body>SSR</body></html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
          status: 200,
        })
      },
    }],
  }))

  assert.equal(response.status, 200)
  assert.deepEqual(landingRequests, ['/blog/what-is-an-ai-native-organization-os'])

  const fallbackResponse = await handlePageRequest(new Request('https://wemux.ai/blog'), createDeps())
  assert.equal(fallbackResponse.status, 200)
})

test('known marketing routes that the landing entry declines still return the 200 shell, while unknown routes do not', async () => {
  const landingEntries = [{
    handlePageRequest: async () => null,
  }]

  const marketingResponse = await handlePageRequest(new Request('https://wemux.ai/use-cases/ai-native-organization-os'), createDeps({ landingEntries }))
  assert.equal(marketingResponse.status, 200)

  const unknownResponse = await handlePageRequest(new Request('https://wemux.ai/use-cases/not-real'), createDeps({ landingEntries }))
  assert.equal(unknownResponse.status, 404)
})

test('GET/HEAD canonical redirects are single-hop 301 with noindex and never render HTML', async () => {
  const cases: Array<[string, string]> = [
    ['/docs', '/docs/en/docs'],
    ['/docs/', '/docs/en/docs'],
    ['/computers', '/execution'],
    ['/computers/', '/execution'],
  ]

  for (const method of ['GET', 'HEAD'] as const) {
    for (const [pathname, expectedLocation] of cases) {
      let landingCalls = 0
      let shellCalls = 0
      let notFoundCalls = 0
      const response = await handlePageRequest(new Request(`https://wemux.ai${pathname}`, { method }), createDeps({
        landingEntries: [{
          handlePageRequest: async () => {
            landingCalls += 1
            return null
          },
        }],
        renderNotFoundShellPage: async () => {
          notFoundCalls += 1
          return notFoundResponse()
        },
        renderShellPage: async () => {
          shellCalls += 1
          return shellResponse()
        },
      }))

      assert.equal(response.status, 301, `${method} ${pathname} status`)
      assert.equal(response.headers.get('Location'), expectedLocation, `${method} ${pathname} location`)
      assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow', `${method} ${pathname} robots header`)
      const body = await response.text()
      assert.equal(body, '', `${method} ${pathname} should not return an HTML wrapper`)
      assert.equal(landingCalls, 0)
      assert.equal(shellCalls, 0)
      assert.equal(notFoundCalls, 0)
    }
  }
})

test('canonical redirects preserve query strings and do not catch subpaths', async () => {
  const docsWithQuery = await handlePageRequest(new Request('https://wemux.ai/docs/?ref=nav'), createDeps())
  assert.equal(docsWithQuery.status, 301)
  assert.equal(docsWithQuery.headers.get('Location'), '/docs/en/docs?ref=nav')

  const computersSubpath = await handlePageRequest(new Request('https://wemux.ai/computers/machine-1'), createDeps())
  assert.equal(computersSubpath.status, 200)
  assert.equal(computersSubpath.headers.get('Location'), null)

  const docsHome = await handlePageRequest(new Request('https://wemux.ai/docs/en/docs'), createDeps())
  assert.equal(docsHome.status, 200)
  assert.equal(docsHome.headers.get('Location'), null)

  const legacyDocs = await handlePageRequest(new Request('https://wemux.ai/docs/getting-started/installation'), createDeps())
  assert.equal(legacyDocs.status, 200)
  assert.equal(legacyDocs.headers.get('Location'), null)
})
