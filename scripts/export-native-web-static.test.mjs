import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  assertBuiltShellHtml,
  findUnresolvedAssetReferences,
  relativeAssetsPrefix,
  rewriteNativeAssetReferences,
  rewriteNativeAssetReferencesInSource,
  rewriteRootRelativeHtmlPaths,
} from './export-native-web-static.mjs'

test('built shell validation requires the formal hashed entry and rejects dev source entries', () => {
  const built = '<!doctype html><html><head><script type="module" crossorigin src="/assets/index-NhvDE_vI.js"></script><link rel="stylesheet" href="/assets/index-CdO596nD.css"></head><body><div id="root"></div></body></html>'
  assert.doesNotThrow(() => assertBuiltShellHtml(built))
  assert.doesNotThrow(() => assertBuiltShellHtml(built.replace('/assets/', './assets/')))

  for (const invalid of [
    '',
    '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
    '<!doctype html><html><body><script type="module" src="./src/main.tsx"></script></body></html>',
    '<!doctype html><html><body><script type="module" src="/assets/app.js"></script></body></html>',
    '<!doctype html><html><body><div id="root"></div></body></html>',
  ]) {
    assert.throws(() => assertBuiltShellHtml(invalid), /native-static built index\.html/, invalid)
  }
})

test('root-relative HTML paths become relative without touching absolute URLs', () => {
  assert.equal(
    rewriteRootRelativeHtmlPaths('<link rel="icon" href="/favicon.png"><script type="module" crossorigin src="/assets/index-abc.js"></script><a href="https://wemux.ai/x"></a><img src="//cdn.example/x.png">'),
    '<link rel="icon" href="./favicon.png"><script type="module" crossorigin src="./assets/index-abc.js"></script><a href="https://wemux.ai/x"></a><img src="//cdn.example/x.png">',
  )
})

test('asset references are rewritten relative to each output file directory', () => {
  const root = path.resolve('/tmp/native-root')
  assert.equal(relativeAssetsPrefix(path.join(root, 'index.html'), root), './assets/')
  assert.equal(relativeAssetsPrefix(path.join(root, 'assets', 'index-abc.css'), root), './')
  assert.equal(relativeAssetsPrefix(path.join(root, 'nested', 'chunk.js'), root), '../assets/')

  const cssFile = path.join(root, 'assets', 'doc-abc.css')
  assert.equal(
    rewriteNativeAssetReferencesInSource('@font-face{src:url(/assets/inter.woff2)format("woff2")}', cssFile, root),
    '@font-face{src:url(./inter.woff2)format("woff2")}',
  )
  const jsFile = path.join(root, 'assets', 'index-abc.js')
  assert.equal(
    rewriteNativeAssetReferencesInSource('const a="/assets/chunk-abc.js",b="assets/chunk-abc.js",c=`/assets/x.css`', jsFile, root),
    'const a="./chunk-abc.js",b="assets/chunk-abc.js",c=`./x.css`',
  )
  const nestedFile = path.join(root, 'nested', 'chunk.js')
  assert.equal(
    rewriteNativeAssetReferencesInSource('const a="/assets/chunk-abc.js"', nestedFile, root),
    'const a="../assets/chunk-abc.js"',
  )
  const htmlFile = path.join(root, 'index.html')
  assert.equal(
    rewriteNativeAssetReferencesInSource('<script src="./assets/index-abc.js"></script>', htmlFile, root),
    '<script src="./assets/index-abc.js"></script>',
  )
})

test('rewriting output directory leaves no unresolved root-relative asset references or double assets paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wemux-native-static-test-'))
  try {
    await mkdir(path.join(root, 'assets'), { recursive: true })
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="./assets/index-abc.js"></script>', 'utf8')
    await writeFile(path.join(root, 'assets', 'index-abc.js'), 'const a="/assets/chunk-abc.js";const b="assets/relative.js";', 'utf8')
    await writeFile(path.join(root, 'assets', 'doc-abc.css'), '@font-face{src:url(/assets/inter.woff2)}', 'utf8')
    await writeFile(path.join(root, 'assets', 'chunk-abc.js'), 'export {}', 'utf8')
    await writeFile(path.join(root, 'assets', 'inter.woff2'), 'font', 'utf8')

    await rewriteNativeAssetReferences(root)
    assert.equal(await readFile(path.join(root, 'assets', 'doc-abc.css'), 'utf8'), '@font-face{src:url(./inter.woff2)}')
    assert.equal(await readFile(path.join(root, 'assets', 'index-abc.js'), 'utf8'), 'const a="./chunk-abc.js";const b="assets/relative.js";')
    assert.deepEqual(await findUnresolvedAssetReferences(root), [])
    assert.equal(/(src|href)="\/assets\//.test(await readFile(path.join(root, 'index.html'), 'utf8')), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
