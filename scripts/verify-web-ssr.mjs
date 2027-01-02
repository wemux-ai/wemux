import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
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
      'Wemux vs Grok Build (formerly Cursor)',
      'href="/compare/wemux-vs-grok-bot"',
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

const downloadsManifest = JSON.parse(
  readFileSync(path.resolve(process.cwd(), 'apps/web/src/data/desktop-downloads.json'), 'utf8'),
)
const downloadResponse = await handler.fetch(new Request('https://wemux.ai/download'))
const downloadHtml = (await downloadResponse.text()).replace(/<!-- -->/g, '')
assert.equal(downloadResponse.status, 200, `/download returned ${downloadResponse.status}`)
assert.ok(
  downloadHtml.includes(`v${downloadsManifest.version}`),
  `/download SSR HTML is missing the v${downloadsManifest.version} label`,
)
const installerFiles = downloadsManifest.files.filter((file) => (
  file.name.endsWith('-arm64.dmg') || file.name.endsWith('-x64.dmg') || file.name.endsWith('.exe')
))
assert.equal(installerFiles.length, 3, `/download manifest should expose three architecture installers, got ${installerFiles.length}`)
for (const file of installerFiles) {
  assert.ok(
    downloadHtml.includes(`href="https://downloads.wemux.ai/desktop/${file.name}"`),
    `/download SSR HTML is missing the download link for ${file.name}`,
  )
  assert.ok(downloadHtml.includes(file.sha512), `/download SSR HTML is missing the SHA-512 for ${file.name}`)
}
const renderedVersions = new Set(
  [...downloadHtml.matchAll(/https:\/\/downloads\.wemux\.ai\/desktop\/Wemux-([0-9.]+)-/g)].map((match) => match[1]),
)
assert.deepEqual([...renderedVersions], [downloadsManifest.version], `/download rendered stale versions: ${[...renderedVersions].join(', ')}`)

console.log(`Marketing SSR verification passed (${cases.length} routes + /download rendered with real content).`)
