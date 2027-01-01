import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildDocsContentManifest,
  serializeDocsContentManifest,
} from '../../../../../scripts/lib/web-content-manifests.mjs'
import {
  getDocsIndex,
  getDocsModel,
  getDocsPageBySlugs,
  getDocsSearchEntries,
} from './docs-source'

const repoRoot = path.resolve(fileURLToPath(new URL('../../../../../', import.meta.url)))
const docsDir = path.join(repoRoot, 'apps/web/src/content/docs')
const committedManifestPath = path.join(repoRoot, 'apps/web/src/lib/docs/docs-content.generated.json')

test('docs source loads real en/zh pages and search entries without runtime globbing', () => {
  for (const locale of ['en', 'zh'] as const) {
    const model = getDocsModel(locale)
    assert.ok(model.pages.length > 0, `expected docs pages for ${locale}`)
    assert.ok(model.pages.every((page) => page.markdown.trim().length > 0))
    assert.ok(getDocsIndex(locale))
    assert.ok(getDocsSearchEntries(locale).length > 0)
  }

  const page = getDocsPageBySlugs('en', ['getting-started', 'installation'])
  assert.ok(page)
  assert.ok(page.markdown.includes('wemux'))
})

test('docs content manifest automatically includes newly added mdx and meta files', () => {
  const fixtureRoot = mkdtempSync(path.join(os.tmpdir(), 'wemux-docs-content-'))
  try {
    mkdirSync(path.join(fixtureRoot, 'guides'), { recursive: true })
    writeFileSync(path.join(fixtureRoot, 'guides/new-page.en.mdx'), '# New page\n', 'utf8')
    writeFileSync(path.join(fixtureRoot, 'guides/meta.json'), JSON.stringify({ title: 'Guides', pages: ['new-page'] }), 'utf8')

    const manifest = buildDocsContentManifest(fixtureRoot)
    assert.deepEqual(Object.keys(manifest.markdown), ['guides/new-page.en.mdx'])
    assert.deepEqual(manifest.meta, {
      'guides/meta.json': { title: 'Guides', pages: ['new-page'] },
    })
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
})

test('committed docs content manifest is up to date with content/docs', () => {
  const expected = serializeDocsContentManifest(buildDocsContentManifest(docsDir))
  const actual = readFileSync(committedManifestPath, 'utf8').replace(/\r\n/g, '\n')

  assert.equal(
    actual,
    expected,
    'stale apps/web/src/lib/docs/docs-content.generated.json; run `pnpm content:sync`',
  )
})
