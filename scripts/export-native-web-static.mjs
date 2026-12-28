// Export static web bundle for the Electron desktop shell:
//   apps/web/native-static/ <- apps/web/.output/public assets + formal built index.html + version.json
// The formal SPA entry emitted by `vite build` is reused directly (never the
// server renderer-template dev HTML), with root-relative paths made relative.
// Nitro can move the built client index from .output/public/index.html to its
// build dir (node_modules/.nitro/vite/index.html) after the client build, so
// resolution prefers the public copy and falls back to the Nitro build copy.
// Usage: pnpm build:client, then node scripts/export-native-web-static.mjs
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const textAssetExtensions = new Set(['.css', '.html', '.js', '.json', '.mjs'])

export const resolveNativeStaticPaths = (repoRoot = process.cwd()) => {
  const resolvedRoot = path.resolve(repoRoot)
  return {
    repoRoot: resolvedRoot,
    webPublicDir: path.resolve(resolvedRoot, 'apps/web/.output/public'),
    outputDir: path.resolve(resolvedRoot, 'apps/web/native-static'),
  }
}

export const getBuiltShellIndexCandidates = (repoRoot = process.cwd()) => {
  const resolvedRoot = path.resolve(repoRoot)
  return [
    {
      source: 'public',
      filePath: path.resolve(resolvedRoot, 'apps/web/.output/public/index.html'),
    },
    {
      source: 'nitro-build',
      filePath: path.resolve(resolvedRoot, 'apps/web/node_modules/.nitro/vite/index.html'),
    },
    {
      source: 'nitro-root-build',
      filePath: path.resolve(resolvedRoot, 'apps/web/.nitro/vite/index.html'),
    },
  ]
}

export const resolveBuiltShellIndexPath = ({ repoRoot = process.cwd(), exists = existsSync } = {}) => {
  for (const candidate of getBuiltShellIndexCandidates(repoRoot)) {
    if (exists(candidate.filePath)) return candidate
  }
  return null
}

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

const defaultPaths = resolveNativeStaticPaths()

export const relativeAssetsPrefix = (filePath, rootDir = defaultPaths.outputDir) => {
  const fileRelative = path.relative(rootDir, filePath).split(path.sep).join('/')
  const fileDir = path.posix.dirname(fileRelative)
  const relative = path.posix.relative(fileDir, 'assets')
  if (!relative || relative === '.') return './'
  return relative.startsWith('.') ? `${relative}/` : `./${relative}/`
}

export const rewriteNativeAssetReferencesInSource = (source, filePath, rootDir = defaultPaths.outputDir) => {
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

export const exportNativeWebStatic = async ({
  repoRoot = process.cwd(),
  exists = existsSync,
  logger = console,
} = {}) => {
  const paths = resolveNativeStaticPaths(repoRoot)
  const resolvedIndex = resolveBuiltShellIndexPath({ repoRoot: paths.repoRoot, exists })
  if (!resolvedIndex) {
    const candidates = getBuiltShellIndexCandidates(paths.repoRoot).map((candidate) => candidate.filePath).join(', ')
    throw new Error(`native-static built index.html not found; expected one of: ${candidates}`)
  }
  const shellSource = await readFile(resolvedIndex.filePath, 'utf8')
  assertBuiltShellHtml(shellSource)
  const shellHtml = rewriteRootRelativeHtmlPaths(shellSource)

  await rm(paths.outputDir, { recursive: true, force: true })
  await mkdir(paths.outputDir, { recursive: true })
  await cp(paths.webPublicDir, paths.outputDir, { recursive: true })
  await writeFile(path.resolve(paths.outputDir, 'index.html'), shellHtml, 'utf8')
  await rewriteNativeAssetReferences(paths.outputDir)

  const unresolvedAssetReferences = await findUnresolvedAssetReferences(paths.outputDir)
  if (unresolvedAssetReferences.length > 0) {
    throw new Error(`native-static contains root-relative asset references: ${unresolvedAssetReferences.join(', ')}`)
  }

  const { version } = JSON.parse(await readFile(path.resolve(paths.repoRoot, 'package.json'), 'utf8'))
  await writeFile(path.resolve(paths.outputDir, 'version.json'), JSON.stringify({ version, buildId: version }, null, 2), 'utf8')

  logger.log(`[native-static] output: ${paths.outputDir} (source: ${resolvedIndex.source} ${resolvedIndex.filePath}; index.html + ${shellHtml.length} bytes formal SPA shell)`)
  return {
    outputDir: paths.outputDir,
    indexSource: resolvedIndex.source,
    indexSourcePath: resolvedIndex.filePath,
    shellBytes: shellHtml.length,
  }
}

export const main = async () => exportNativeWebStatic()

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
