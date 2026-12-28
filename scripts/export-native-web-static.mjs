// Export static web bundle for the Electron desktop shell:
//   apps/web/native-static/ <- apps/web/.output/public assets + formal built index.html + version.json
// The formal SPA entry emitted by `vite build` is reused directly (never the
// server renderer-template dev HTML), with root-relative paths made relative.
// Usage: pnpm build:client, then node scripts/export-native-web-static.mjs
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = process.cwd()
const webPublicDir = path.resolve(repoRoot, 'apps/web/.output/public')
const outputDir = path.resolve(repoRoot, 'apps/web/native-static')

export const textAssetExtensions = new Set(['.css', '.html', '.js', '.json', '.mjs'])

export const assertBuiltShellHtml = (shellHtml) => {
  if (typeof shellHtml !== 'string' || !shellHtml.trim()) {
    throw new Error('native-static built index.html is empty')
  }
  if (/\/src\/main\.tsx|src=["'](?:\.\/|\/)?src\/[^"']+\.tsx?["']/.test(shellHtml)) {
    throw new Error('native-static built index.html references a dev source entry instead of built assets')
  }
  const hasHashedEntry = /<script\b[^>]*\bsrc=["']\/assets\/index-[^"']+\.js["'][^>]*>/.test(shellHtml)
    || /<script\b[^>]*\bsrc=["']\.\/assets\/index-[^"']+\.js["'][^>]*>/.test(shellHtml)
  if (!hasHashedEntry) {
    throw new Error('native-static built index.html does not reference a hashed built client entry')
  }
}

export const rewriteRootRelativeHtmlPaths = (shellHtml) => (
  shellHtml.replace(/(src|href)="\/(?!\/)/g, '$1="./')
)

export const relativeAssetsPrefix = (filePath, rootDir = outputDir) => {
  const fileRelative = path.relative(rootDir, filePath).split(path.sep).join('/')
  const fileDir = path.posix.dirname(fileRelative)
  const relative = path.posix.relative(fileDir, 'assets')
  if (!relative || relative === '.') return './'
  return relative.startsWith('.') ? `${relative}/` : `./${relative}/`
}

export const rewriteNativeAssetReferencesInSource = (source, filePath, rootDir = outputDir) => {
  const prefix = relativeAssetsPrefix(filePath, rootDir)
  return source.replace(/(["'`(=])\/assets\//g, `$1${prefix}`)
}

export const rewriteNativeAssetReferences = async (directory, rootDir = directory) => {
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const filePath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      await rewriteNativeAssetReferences(filePath, rootDir)
      continue
    }
    if (!textAssetExtensions.has(path.extname(entry.name))) continue
    const source = await readFile(filePath, 'utf8')
    const rewritten = rewriteNativeAssetReferencesInSource(source, filePath, rootDir)
    if (rewritten !== source) await writeFile(filePath, rewritten, 'utf8')
  }
}

export const findUnresolvedAssetReferences = async (directory) => {
  const unresolved = []
  const inspectFiles = async (current) => {
    const entries = await readdir(current, { withFileTypes: true })
    for (const entry of entries) {
      const filePath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        await inspectFiles(filePath)
        continue
      }
      if (!textAssetExtensions.has(path.extname(entry.name)) || entry.name === 'sw.js') continue
      const source = await readFile(filePath, 'utf8')
      if (/(^["'`(=]|[^.A-Za-z0-9_-])\/assets\//m.test(source)) {
        unresolved.push(path.relative(directory, filePath).split(path.sep).join('/'))
      }
    }
  }
  await inspectFiles(directory)
  return unresolved
}

export const main = async () => {
  const builtIndexPath = path.resolve(webPublicDir, 'index.html')
  const shellSource = await readFile(builtIndexPath, 'utf8')
  assertBuiltShellHtml(shellSource)
  const shellHtml = rewriteRootRelativeHtmlPaths(shellSource)

  await rm(outputDir, { recursive: true, force: true })
  await mkdir(outputDir, { recursive: true })
  await cp(webPublicDir, outputDir, { recursive: true })
  await writeFile(path.resolve(outputDir, 'index.html'), shellHtml, 'utf8')
  await rewriteNativeAssetReferences(outputDir)

  const unresolvedAssetReferences = await findUnresolvedAssetReferences(outputDir)
  if (unresolvedAssetReferences.length > 0) {
    throw new Error(`native-static contains root-relative asset references: ${unresolvedAssetReferences.join(', ')}`)
  }

  const { version } = JSON.parse(await readFile(path.resolve(repoRoot, 'package.json'), 'utf8'))
  await writeFile(path.resolve(outputDir, 'version.json'), JSON.stringify({ version, buildId: version }, null, 2), 'utf8')

  console.log(`[native-static] output: ${outputDir} (index.html + ${shellHtml.length} bytes formal SPA shell)`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
