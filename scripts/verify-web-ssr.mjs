import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ssrEntry = path.resolve(process.cwd(), 'apps/web/.output/server/_ssr/ssr.mjs')

if (!existsSync(ssrEntry)) {
  throw new Error('apps/web/.output/server/_ssr/ssr.mjs not found; run `pnpm build:client` first')
}

const mod = await import(pathToFileURL(ssrEntry).href)
const handler = mod.default
if (typeof handler?.fetch !== 'function') {
  throw new Error('SSR server entry did not export a fetch handler')
}

const cases = [
  {
    path: '/blog',
    includes: [
      'href="/blog/what-is-an-ai-native-organization-os"',
      'Why AI coding needs real workstations',
    ],
  },
  {
    path: '/compare',
    includes: [
      'href="/compare/wemux-vs-cursor"',
      'wemux vs Cursor',
    ],
  },
  {
    path: '/use-cases',
    includes: [
      'href="/use-cases/ai-coding-delivery"',
      'AI coding delivery',
    ],
  },
  {
    path: '/topics',
    includes: [
      'href="/topics/ai-native-organization-os"',
      'AI-Native Organization OS',
    ],
  },
  {
    path: '/blog/what-is-an-ai-native-organization-os',
    includes: [
      'What is an AI-native organization operating system?',
      'A short definition',
    ],
  },
  {
    path: '/use-cases/ai-native-organization-os',
    includes: [
      'Who this use case is for',
      'AI-native organization OS',
    ],
  },
  {
    path: '/topics/ai-native-organization-os',
    includes: [
      'What this topic covers',
      'AI-Native Organization OS',
    ],
  },
]

for (const testCase of cases) {
  const response = await handler.fetch(new Request(`https://wemux.ai${testCase.path}`))
  const html = await response.text()
  assert.equal(response.status, 200, `${testCase.path} returned ${response.status}`)
  for (const needle of testCase.includes) {
    assert.ok(html.includes(needle), `${testCase.path} SSR HTML is missing: ${needle}`)
  }
}

console.log(`Marketing SSR verification passed (${cases.length} routes rendered with real content).`)
