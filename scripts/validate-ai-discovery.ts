import { readFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'

import { listMarketingContentEntries } from '../packages/shared/src/marketing-content'
import { marketingFaqItems } from '../packages/shared/src/marketing-faq'
import {
  buildMarketingDiscoveryHeadLinkTags,
  marketingLlmsDescribeLinkTag,
} from '../packages/shared/src/marketing-head-links'
import {
  buildMarketingLlmsFullTxt,
  buildMarketingLlmsTxt,
  marketingLlmsTxtMaxBytes,
} from '../packages/shared/src/marketing-llms'
import {
  buildMarketingMarkdownAlternateLink,
  listMarketingMarkdownPages,
} from '../packages/shared/src/marketing-markdown'
import {
  buildMarketingFaqStructuredData,
  buildMarketingHomeStructuredData,
} from '../packages/shared/src/marketing-structured-data'
import {
  buildIndexedMarketingSitemapXml,
  buildMarketingRobotsTxt,
  buildMarketingRobotsTxtForHost,
  isMarketingRobotsIndexableHost,
  marketingRobotsAiCrawlers,
  marketingRobotsContentSignal,
  marketingRobotsExplicitPaths,
} from '../packages/shared/src/site-seo'
import {
  buildMarketingDocsSnapshot,
  defaultDocsContentDir,
  serializeMarketingDocsSnapshot,
} from './lib/marketing-docs-snapshot'

type CheckResult = {
  detail?: string
  name: string
  passed: boolean
  warning?: boolean
}

const args = process.argv.slice(2)
const readArgValue = (flag: string) => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

const baseUrl = (readArgValue('--base-url') ?? process.env.SEO_BASE_URL ?? '').replace(/\/+$/, '')
const robotsHostOverride = readArgValue('--robots-host') ?? process.env.SEO_ROBOTS_HOST
const requireMarkdownRoutes = !args.includes('--no-markdown-routes')
const expectNoIndexRobots = args.includes('--expect-noindex-robots')

const results: CheckResult[] = []

const record = (name: string, passed: boolean, detail?: string, warning = false) => {
  results.push({ detail, name, passed, warning })
}

const verify = (name: string, condition: boolean, detail?: string, warning = false) => {
  record(name, condition, condition ? undefined : detail, warning)
}

const hasHtmlFallback = (body: string) => /^\s*<!doctype|<html[\s>]|<head[\s>]|<body[\s>]/i.test(body)

const flattenJsonLdNodes = (value: unknown, nodes: Record<string, unknown>[] = []) => {
  if (Array.isArray(value)) {
    for (const item of value) {
      flattenJsonLdNodes(item, nodes)
    }
    return nodes
  }

  if (!value || typeof value !== 'object') {
    return nodes
  }

  const recordValue = value as Record<string, unknown>
  if (typeof recordValue['@type'] === 'string' || Array.isArray(recordValue['@type'])) {
    nodes.push(recordValue)
  }
  for (const key of ['@graph', 'mainEntity', 'itemListElement', 'offers', 'itemOffered', 'publisher', 'author']) {
    if (recordValue[key]) {
      flattenJsonLdNodes(recordValue[key], nodes)
    }
  }
  return nodes
}

const extractJsonLdNodes = (html: string) => {
  const nodes: Record<string, unknown>[] = []
  const pattern = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(html)) !== null) {
    try {
      flattenJsonLdNodes(JSON.parse(match[1]), nodes)
    } catch {
      // The caller reports malformed JSON-LD via the page-specific assertions.
    }
  }
  return nodes
}

const getTypes = (nodes: Record<string, unknown>[]) => {
  const types = new Set<string>()
  for (const node of nodes) {
    const value = node['@type']
    if (typeof value === 'string') {
      types.add(value)
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') {
          types.add(item)
        }
      }
    }
  }
  return types
}

const buildLocalChecks = async () => {
  const llmsTxt = buildMarketingLlmsTxt()
  const llmsBytes = Buffer.byteLength(llmsTxt, 'utf8')
  verify('llms.txt starts with # Wemux', llmsTxt.startsWith('# Wemux\n'))
  verify('llms.txt has blockquote positioning', /^> .+/m.test(llmsTxt))
  verify('llms.txt declares Base URL', llmsTxt.includes('Base URL: https://wemux.ai/'))
  verify('llms.txt contains required core sections', [
    '## Product positioning',
    '## Core capabilities',
    '## Documentation',
    '## Download and install',
    '## Pricing',
    '## Open source and cloud',
    '## FAQ',
    '## Comparison pages',
    '## Use cases',
    '## Founder and product thinking',
    '## Topics',
  ].every((section) => llmsTxt.includes(section)))
  verify(
    `llms.txt is below 25 KB (${llmsBytes} bytes)`,
    llmsBytes < marketingLlmsTxtMaxBytes,
    `llms.txt is ${llmsBytes} bytes, limit ${marketingLlmsTxtMaxBytes}`,
  )
  verify('llms.txt is pure markdown (no HTML fallback)', !hasHtmlFallback(llmsTxt) && !/<(?:html|head|body|script)\b/i.test(llmsTxt))

  const llmsFullTxt = buildMarketingLlmsFullTxt()
  verify('llms-full.txt starts with #', /^# /.test(llmsFullTxt))
  verify('llms-full.txt merges product overview, FAQ, and docs', [
    '## Product overview',
    '## FAQ',
    '## Documentation',
    'Welcome to Wemux',
    'Execution Flow',
  ].every((marker) => llmsFullTxt.includes(marker)))
  verify('llms-full.txt is pure markdown (no HTML fallback)', !hasHtmlFallback(llmsFullTxt) && !/<(?:html|head|body|script)\b/i.test(llmsFullTxt))

  const robots = buildMarketingRobotsTxt()
  verify('robots.txt includes Content-Signal', robots.includes(marketingRobotsContentSignal))
  verify('robots.txt includes Sitemap URL', robots.includes('Sitemap: https://wemux.ai/sitemap.xml'))
  for (const crawler of marketingRobotsAiCrawlers) {
    const groups = robots.split('\n\n')
    const group = groups.find((candidate) => candidate.startsWith(`User-agent: ${crawler}\n`))
    verify(
      `robots.txt has dedicated group for ${crawler}`,
      Boolean(group) && /^Allow: \/$/m.test(group ?? ''),
      `missing dedicated ${crawler} group with Allow: /`,
    )
    for (const explicitPath of marketingRobotsExplicitPaths) {
      verify(
        `robots.txt ${crawler} group allows ${explicitPath}`,
        Boolean(group?.includes(`Allow: ${explicitPath}`)),
        `missing Allow: ${explicitPath} under ${crawler}`,
      )
    }
  }
  verify(
    'robots.txt non-index host returns Disallow: /',
    buildMarketingRobotsTxtForHost('preview.wemux.ai') === 'User-agent: *\nDisallow: /\n',
  )
  verify(
    'robots.txt production host wemux.ai returns crawler rules',
    isMarketingRobotsIndexableHost('wemux.ai') && buildMarketingRobotsTxtForHost('wemux.ai').includes('OAI-SearchBot'),
  )

  verify(
    'describedby link helper renders expected tag',
    marketingLlmsDescribeLinkTag === '<link rel="describedby" href="/llms.txt" type="text/markdown" />',
  )
  verify(
    'homepage head helper includes describedby and alternate markdown link',
    buildMarketingDiscoveryHeadLinkTags('/').includes('rel="describedby"')
      && buildMarketingDiscoveryHeadLinkTags('/').includes('rel="alternate"')
      && buildMarketingMarkdownAlternateLink('/')?.href === '/index.md',
  )

  const homeData = buildMarketingHomeStructuredData('validation homepage')
  const homeTypes = getTypes(flattenJsonLdNodes(homeData))
  verify('home structured data includes Organization', homeTypes.has('Organization'))
  verify('home structured data includes SoftwareApplication', homeTypes.has('SoftwareApplication'))

  const faqData = buildMarketingFaqStructuredData()
  const faqNode = flattenJsonLdNodes(faqData).find((node) => node['@type'] === 'FAQPage')
  const mainEntity = (faqNode?.mainEntity as Array<Record<string, unknown>> | undefined) ?? []
  const faqMatches = mainEntity.length === marketingFaqItems.length
    && mainEntity.every((item, index) => {
      const answer = item.acceptedAnswer as { text?: string } | undefined
      return item.name === marketingFaqItems[index].question && answer?.text === marketingFaqItems[index].answer
    })
  verify('FAQPage JSON-LD matches visible shared FAQ content exactly', Boolean(faqNode) && faqMatches)

  const sitemapXml = buildIndexedMarketingSitemapXml()
  const requiredSitemapPaths = ['/', '/pricing', '/faq', '/download', '/blog', '/compare', '/use-cases', '/topics', '/docs/worker-install']
  verify(
    'sitemap.xml includes core pages',
    requiredSitemapPaths.every((pagePath) => sitemapXml.includes(`<loc>https://wemux.ai${pagePath === '/' ? '/' : pagePath}</loc>`)),
  )

  const pages = listMarketingMarkdownPages()
  verify('core markdown pages generated as pure markdown', pages.length >= 8 && pages.every((page) => (
    page.markdown.startsWith('# ')
    && !hasHtmlFallback(page.markdown)
    && page.contentType === 'text/markdown; charset=utf-8'
  )))

  const expectedSnapshot = serializeMarketingDocsSnapshot(await buildMarketingDocsSnapshot(defaultDocsContentDir))
  const snapshotPath = path.resolve(process.cwd(), 'packages/shared/src/marketing-docs-content.json')
  const actualSnapshot = await readFile(snapshotPath, 'utf8')
  verify(
    'marketing docs snapshot matches apps/web/src/content/docs',
    actualSnapshot === expectedSnapshot,
    'stale packages/shared/src/marketing-docs-content.json; run pnpm seo:llms:sync',
  )

  // Keep content list read in the validation path so empty/corrupt content fails loudly.
  verify('marketing content entries are loadable', listMarketingContentEntries().length > 0)
}

type SimpleHttpResponse = {
  body: string
  headers: Record<string, string | string[] | undefined>
  status: number
}

const requestUrl = (rawUrl: string, headers: Record<string, string> = {}) => new Promise<SimpleHttpResponse>((resolve, reject) => {
  const url = new URL(rawUrl)
  const client = url.protocol === 'https:' ? https : http
  const req = client.request(url, { headers, method: 'GET' }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    res.on('end', () => {
      resolve({
        body: Buffer.concat(chunks).toString('utf8'),
        headers: res.headers,
        status: res.statusCode ?? 0,
      })
    })
  })
  req.setTimeout(15_000, () => {
    req.destroy(new Error(`Request timeout: ${rawUrl}`))
  })
  req.on('error', reject)
  req.end()
})

const headerText = (headers: SimpleHttpResponse['headers'], name: string) => {
  const value = headers[name.toLowerCase()]
  if (Array.isArray(value)) {
    return value.join(', ')
  }
  return value ?? ''
}

const buildHttpChecks = async () => {
  const base = baseUrl
  const robotsHost = robotsHostOverride ?? (() => {
    const baseHost = new URL(base).host
    return isMarketingRobotsIndexableHost(baseHost) ? baseHost : 'wemux.ai'
  })()

  const llmsResponse = await requestUrl(`${base}/llms.txt`)
  verify('GET /llms.txt returns 200', llmsResponse.status === 200, `status ${llmsResponse.status}`)
  verify('GET /llms.txt Content-Type includes text/markdown', headerText(llmsResponse.headers, 'content-type').toLowerCase().includes('text/markdown'), headerText(llmsResponse.headers, 'content-type'))
  verify('GET /llms.txt starts with # and is not HTML fallback', /^# /.test(llmsResponse.body) && !hasHtmlFallback(llmsResponse.body))
  verify(
    `GET /llms.txt is below 25 KB (${Buffer.byteLength(llmsResponse.body, 'utf8')} bytes)`,
    Buffer.byteLength(llmsResponse.body, 'utf8') < marketingLlmsTxtMaxBytes,
  )

  const llmsFullResponse = await requestUrl(`${base}/llms-full.txt`)
  verify('GET /llms-full.txt returns 200', llmsFullResponse.status === 200, `status ${llmsFullResponse.status}`)
  verify('GET /llms-full.txt Content-Type includes text/markdown', headerText(llmsFullResponse.headers, 'content-type').toLowerCase().includes('text/markdown'), headerText(llmsFullResponse.headers, 'content-type'))
  verify('GET /llms-full.txt starts with # and is not HTML fallback', /^# /.test(llmsFullResponse.body) && !hasHtmlFallback(llmsFullResponse.body))
  verify('GET /llms-full.txt contains docs and FAQ', llmsFullResponse.body.includes('## Documentation') && llmsFullResponse.body.includes('## FAQ'))

  const robotsResponse = await requestUrl(`${base}/robots.txt`, { Host: robotsHost })
  verify('GET /robots.txt returns 200', robotsResponse.status === 200, `status ${robotsResponse.status}`)
  verify('GET /robots.txt Content-Type includes text/plain', headerText(robotsResponse.headers, 'content-type').toLowerCase().includes('text/plain'))
  if (expectNoIndexRobots) {
    verify('GET /robots.txt returns Disallow: / for non-index environment', robotsResponse.body.includes('User-agent: *\nDisallow: /') && !robotsResponse.body.includes('Allow: /'))
  } else {
    verify('GET /robots.txt includes Content-Signal', robotsResponse.body.includes(marketingRobotsContentSignal))
    verify('GET /robots.txt includes Sitemap URL', robotsResponse.body.includes('Sitemap: https://wemux.ai/sitemap.xml'))
    for (const crawler of marketingRobotsAiCrawlers) {
      const group = robotsResponse.body.split('\n\n').find((candidate) => candidate.startsWith(`User-agent: ${crawler}\n`))
      verify(`GET /robots.txt has ${crawler} group with Allow: /`, Boolean(group) && /^Allow: \/$/m.test(group ?? ''))
    }
    for (const explicitPath of marketingRobotsExplicitPaths) {
      verify(`GET /robots.txt covers ${explicitPath}`, robotsResponse.body.includes(`Allow: ${explicitPath}`))
    }
  }

  const homeResponse = await requestUrl(`${base}/`)
  verify('GET / returns 200', homeResponse.status === 200, `status ${homeResponse.status}`)
  verify(
    'GET / head includes describedby llms.txt link',
    /<link[^>]*rel=["']describedby["'][^>]*href=["']\/llms\.txt["'][^>]*type=["']text\/markdown["']/i.test(homeResponse.body)
      || /<link[^>]*href=["']\/llms\.txt["'][^>]*rel=["']describedby["'][^>]*type=["']text\/markdown["']/i.test(homeResponse.body),
  )
  verify(
    'GET / head includes alternate markdown link',
    /<link[^>]*rel=["']alternate["'][^>]*href=["']\/index\.md["'][^>]*type=["']text\/markdown["']/i.test(homeResponse.body)
      || /<link[^>]*href=["']\/index\.md["'][^>]*rel=["']alternate["'][^>]*type=["']text\/markdown["']/i.test(homeResponse.body),
    'homepage missing <link rel="alternate" type="text/markdown" href="/index.md">',
  )
  const homeTypes = getTypes(extractJsonLdNodes(homeResponse.body))
  verify('GET / JSON-LD includes Organization', homeTypes.has('Organization'))
  verify('GET / JSON-LD includes SoftwareApplication', homeTypes.has('SoftwareApplication'))

  const faqResponse = await requestUrl(`${base}/faq`)
  verify('GET /faq returns 200', faqResponse.status === 200, `status ${faqResponse.status}`)
  const faqNodes = extractJsonLdNodes(faqResponse.body)
  const faqPageNode = faqNodes.find((node) => node['@type'] === 'FAQPage')
  const faqPageEntities = (faqPageNode?.mainEntity as Array<Record<string, unknown>> | undefined) ?? []
  const faqPageMatches = faqPageEntities.length === marketingFaqItems.length
    && faqPageEntities.every((item, index) => {
      const answer = item.acceptedAnswer as { text?: string } | undefined
      return item.name === marketingFaqItems[index].question && answer?.text === marketingFaqItems[index].answer
    })
  verify('GET /faq JSON-LD includes FAQPage', Boolean(faqPageNode))
  verify('GET /faq FAQPage matches visible shared FAQ content exactly', faqPageMatches)
  verify(
    'GET /faq visible HTML contains every FAQ question and answer',
    marketingFaqItems.every((item) => faqResponse.body.includes(item.question) && faqResponse.body.includes(item.answer)),
  )

  const pricingResponse = await requestUrl(`${base}/pricing`)
  if (pricingResponse.status === 200) {
    const pricingTypes = getTypes(extractJsonLdNodes(pricingResponse.body))
    verify('GET /pricing JSON-LD includes Organization and Offer', pricingTypes.has('Organization') && pricingTypes.has('Offer'))
  } else {
    record('GET /pricing JSON-LD check skipped (non-200)', true, `status ${pricingResponse.status}`, true)
  }

  const markdownPages = listMarketingMarkdownPages()
  for (const page of markdownPages) {
    const response = await requestUrl(`${base}${page.routePath}`)
    if (response.status !== 200) {
      record(
        `GET ${page.routePath} returns 200 text/markdown`,
        false,
        `status ${response.status}; private server must register listMarketingMarkdownPages() routes`,
        !requireMarkdownRoutes,
      )
      continue
    }
    verify(
      `GET ${page.routePath} returns markdown content`,
      headerText(response.headers, 'content-type').toLowerCase().includes('text/markdown')
        && response.body.startsWith('# ')
        && !hasHtmlFallback(response.body),
    )
  }

  for (const sourcePath of ['/pricing', '/faq', '/download', '/docs/worker-install']) {
    const alternate = buildMarketingMarkdownAlternateLink(sourcePath)
    if (!alternate) {
      continue
    }
    const response = await requestUrl(`${base}${sourcePath}`)
    if (response.status !== 200) {
      record(`GET ${sourcePath} alternate link check skipped`, true, `status ${response.status}`, true)
      continue
    }
    const hrefPattern = alternate.href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const hasLink = new RegExp(
      `<link[^>]*(?:rel=["']alternate["'][^>]*href=["']${hrefPattern}["'][^>]*|href=["']${hrefPattern}["'][^>]*rel=["']alternate["'])[^>]*type=["']text/markdown["']`,
      'i',
    ).test(response.body)
    verify(`GET ${sourcePath} head includes alternate ${alternate.href}`, hasLink)
  }
}

const printResults = (title: string) => {
  const failures = results.filter((result) => !result.passed && !result.warning)
  const warnings = results.filter((result) => result.warning)
  console.log(`\n${title}: ${results.length - failures.length - warnings.length} passed, ${warnings.length} warnings, ${failures.length} failed`)
  for (const result of results) {
    const prefix = result.passed ? 'PASS' : result.warning ? 'WARN' : 'FAIL'
    console.log(`${prefix} ${result.name}${result.detail ? ` — ${result.detail}` : ''}`)
  }
  return failures.length
}

const main = async () => {
  await buildLocalChecks()
  const localFailures = printResults('AI Discovery local validation')
  let httpFailures = 0

  if (baseUrl) {
    results.length = 0
    console.log(`\nAI Discovery HTTP validation against ${baseUrl}`)
    await buildHttpChecks()
    httpFailures = printResults('AI Discovery HTTP validation')
  } else {
    console.log('\nHTTP checks skipped: set SEO_BASE_URL or pass --base-url <origin> to validate a running server.')
  }

  if (localFailures + httpFailures > 0) {
    process.exitCode = 1
    return
  }

  console.log('\nAI Discovery validation passed.')
}

await main()
