import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  assertBuiltShellHtml,
  exportNativeWebStatic,
  findUnresolvedAssetReferences,
  getBuiltShellIndexCandidates,
  relativeAssetsPrefix,
  resolveBuiltShellIndexPath,
  rewriteNativeAssetReferences,
  rewriteNativeAssetReferencesInSource,
  rewriteRootRelativeHtmlPaths,
} from './export-native-web-static.mjs'

const builtShellHtml = (title = 'wemux') => `<!doctype html>
<html lang="en"><head><title>${title}</title>
<script type="module" crossorigin src="/assets/index-abc123.js"></script>
<link rel="stylesheet" crossorigin href="/assets/doc-abc123.css">
<link rel="icon" href="/favicon.png">
</head><body><div id="root"></div></body></html>`

const createFixtureRepo = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wemux-native-static-repo-'))
  await mkdir(path.join(root, 'apps/web/.output/public/assets'), { recursive: true })
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '9.9.9' }), 'utf8')
  await writeFile(path.join(root, 'apps/web/.output/public/favicon.png'), 'png', 'utf8')
  await writeFile(path.join(root, 'apps/web/.output/public/assets/index-abc123.js'), 'const a="/assets/chunk-abc.js";const b="assets/relative.js";', 'utf8')
  await writeFile(path.join(root, 'apps/web/.output/public/assets/doc-abc123.css'), '@font-face{src:url(/assets/inter.woff2)}', 'utf8')
  await writeFile(path.join(root, 'apps/web/.output/public/assets/chunk-abc.js'), 'export {}', 'utf8')
  await writeFile(path.join(root, 'apps/web/.output/public/assets/inter.woff2'), 'font', 'utf8')
  return root
}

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

test('built shell index resolution prefers public output and falls back to Nitro build output', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wemux-native-static-resolve-'))
  try {
    const publicIndex = path.join(root, 'apps/web/.output/public/index.html')
    const nitroIndex = path.join(root, 'apps/web/node_modules/.nitro/vite/index.html')
    const nitroRootIndex = path.join(root, 'apps/web/.nitro/vite/index.html')
    assert.equal(resolveBuiltShellIndexPath({ repoRoot: root }), null)
    assert.deepEqual(
      getBuiltShellIndexCandidates(root).map((candidate) => candidate.source),
      ['public', 'nitro-build', 'nitro-root-build'],
    )

    await mkdir(path.dirname(nitroIndex), { recursive: true })
    await writeFile(nitroIndex, builtShellHtml('nitro'), 'utf8')
    assert.deepEqual(resolveBuiltShellIndexPath({ repoRoot: root }), { source: 'nitro-build', filePath: nitroIndex })

    await mkdir(path.dirname(publicIndex), { recursive: true })
    await writeFile(publicIndex, builtShellHtml('public'), 'utf8')
    assert.deepEqual(resolveBuiltShellIndexPath({ repoRoot: root }), { source: 'public', filePath: publicIndex })

    await rm(publicIndex)
    await rm(nitroIndex)
    await mkdir(path.dirname(nitroRootIndex), { recursive: true })
    await writeFile(nitroRootIndex, builtShellHtml('nitro-root'), 'utf8')
    assert.deepEqual(resolveBuiltShellIndexPath({ repoRoot: root }), { source: 'nitro-root-build', filePath: nitroRootIndex })

    // Custom exists implementations are honored without touching real files.
    const virtualNitroIndex = getBuiltShellIndexCandidates('/virtual/repo').find((candidate) => candidate.source === 'nitro-build').filePath
    assert.equal(resolveBuiltShellIndexPath({ repoRoot: '/virtual/repo', exists: () => false }), null)
    assert.equal(
      resolveBuiltShellIndexPath({ repoRoot: '/virtual/repo', exists: (filePath) => filePath === virtualNitroIndex })?.source,
      'nitro-build',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('export uses Nitro-built formal index when .output/public/index.html was moved away', async () => {
  const root = await createFixtureRepo()
  try {
    const nitroIndex = path.join(root, 'apps/web/node_modules/.nitro/vite/index.html')
    await mkdir(path.dirname(nitroIndex), { recursive: true })
    await writeFile(nitroIndex, builtShellHtml('nitro-formal'), 'utf8')
    assert.equal(await readFile(path.join(root, 'apps/web/.output/public/assets/index-abc123.js'), 'utf8').then((text) => text.includes('/assets/')), true)

    const logs = []
    const result = await exportNativeWebStatic({ repoRoot: root, logger: { log: (line) => logs.push(line) } })
    const outputDir = path.join(root, 'apps/web/native-static')
    assert.equal(result.indexSource, 'nitro-build')
    assert.equal(result.indexSourcePath, nitroIndex)
    assert.equal(result.outputDir, outputDir)
    assert.equal(logs.length, 1)
    assert.match(logs[0], /source: nitro-build/)

    const exportedIndex = await readFile(path.join(outputDir, 'index.html'), 'utf8')
    assert.match(exportedIndex, /<title>nitro-formal<\/title>/)
    assert.match(exportedIndex, /src="\.\/assets\/index-abc123\.js"/)
    assert.match(exportedIndex, /href="\.\/assets\/doc-abc123\.css"/)
    assert.match(exportedIndex, /href="\.\/favicon\.png"/)
    assert.equal(exportedIndex.includes('/src/main.tsx'), false)
    assert.equal(await readFile(path.join(outputDir, 'assets/doc-abc123.css'), 'utf8'), '@font-face{src:url(./inter.woff2)}')
    assert.equal(await readFile(path.join(outputDir, 'assets/index-abc123.js'), 'utf8'), 'const a="./chunk-abc.js";const b="assets/relative.js";')
    assert.equal(await readFile(path.join(outputDir, 'favicon.png'), 'utf8'), 'png')
    assert.deepEqual(JSON.parse(await readFile(path.join(outputDir, 'version.json'), 'utf8')), { version: '9.9.9', buildId: '9.9.9' })
    assert.deepEqual(await findUnresolvedAssetReferences(outputDir), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('export prefers .output/public/index.html when both layouts exist and rejects dev HTML', async () => {
  const root = await createFixtureRepo()
  try {
    const publicIndex = path.join(root, 'apps/web/.output/public/index.html')
    const nitroIndex = path.join(root, 'apps/web/node_modules/.nitro/vite/index.html')
    await writeFile(publicIndex, builtShellHtml('public-formal'), 'utf8')
    await mkdir(path.dirname(nitroIndex), { recursive: true })
    await writeFile(nitroIndex, builtShellHtml('nitro-formal'), 'utf8')
    const result = await exportNativeWebStatic({ repoRoot: root, logger: { log: () => {} } })
    assert.equal(result.indexSource, 'public')
    assert.match(await readFile(path.join(root, 'apps/web/native-static/index.html'), 'utf8'), /<title>public-formal<\/title>/)

    // A dev renderer-template index must never be accepted or silently replaced.
    await writeFile(publicIndex, '<!doctype html><html><body><script type="module" src="/src/main.tsx"></script></body></html>', 'utf8')
    await assert.rejects(
      () => exportNativeWebStatic({ repoRoot: root, logger: { log: () => {} } }),
      /references a dev source entry/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('export fails clearly when no formal built index exists', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wemux-native-static-missing-'))
  try {
    await mkdir(path.join(root, 'apps/web/.output/public/assets'), { recursive: true })
    await writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '9.9.9' }), 'utf8')
    await assert.rejects(
      () => exportNativeWebStatic({ repoRoot: root, logger: { log: () => {} } }),
      /native-static built index\.html not found; expected one of: .*\.output[\\/]public[\\/]index\.html.*node_modules[\\/]\.nitro[\\/]vite[\\/]index\.html/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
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
