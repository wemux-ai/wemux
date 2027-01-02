import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { collectDocsModel } from '@shared/docs-fs'
import { listDocsTranslationPairs, type DocsSeoModelSet } from '@shared/docs-seo'
import { applyShellDocumentLang } from './web-shell'

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const docsContentDir = path.join(repoRoot, 'apps/web/src/content/docs')
const shellHtml = '<!doctype html><html lang="en"><head><!-- wemux-seo:start --><title>x</title><!-- wemux-seo:end --></head><body></body></html>'

test('shell document lang follows every one of the 20 real en/zh docs pairs', async () => {
  const models: DocsSeoModelSet = {
    en: await collectDocsModel(docsContentDir, 'en'),
    zh: await collectDocsModel(docsContentDir, 'zh'),
  }
  const pairs = listDocsTranslationPairs(models)
  assert.equal(pairs.length, 20)

  for (const pair of pairs) {
    assert.match(applyShellDocumentLang(shellHtml, pair.zh), /^<!doctype html><html lang="zh-CN">/, `expected zh-CN shell lang for ${pair.zh}`)
    assert.match(applyShellDocumentLang(shellHtml, pair.en), /^<!doctype html><html lang="en">/, `expected en shell lang for ${pair.en}`)
  }
})

test('shell document lang stays en for marketing pages and non-docs paths', () => {
  for (const pathname of [
    '/',
    '/docs',
    '/docs/en',
    '/docs/zhfoo',
    '/build',
    '/use-cases/local-node',
    '/blog/connect-local-node-verify-first-bot-task',
  ]) {
    assert.match(applyShellDocumentLang(shellHtml, pathname), /^<!doctype html><html lang="en">/, `expected en shell lang for ${pathname}`)
  }
})
