import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const marketingContentDirRelative = 'apps/web/src/content'
export const marketingContentManifestRelative = 'apps/web/src/lib/marketing-content.generated.json'
export const docsContentDirRelative = 'apps/web/src/content/docs'
export const docsContentManifestRelative = 'apps/web/src/lib/docs/docs-content.generated.json'

const normalizeNewlines = (text) => text.replace(/\r\n/g, '\n')

const readText = (filePath) => normalizeNewlines(readFileSync(filePath, 'utf8'))

const toPosixPath = (filePath) => filePath.split(path.sep).join('/')

const sortRecord = (record) => Object.fromEntries(
  Object.entries(record).sort(([left], [right]) => left.localeCompare(right)),
)

const writeIfChanged = (filePath, content) => {
  if (existsSync(filePath) && normalizeNewlines(readFileSync(filePath, 'utf8')) === content) {
    return false
  }

  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
  return true
}

/**
 * Scans `apps/web/src/content/<collection>/*.md` (one directory deep, same scope
 * as the old Vite `import.meta.glob('../content/*\/*.md')`) and builds a static
 * manifest that works in both Vite and plain Node.js server bundles.
 */
export function buildMarketingContentManifest(contentDir = path.resolve(process.cwd(), marketingContentDirRelative)) {
  const documents = {}
  const topics = {}

  if (!existsSync(contentDir)) {
    throw new Error(`Marketing content directory not found: ${contentDir}`)
  }

  const collectionDirs = readdirSync(contentDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

  for (const collection of collectionDirs) {
    const collectionDir = path.join(contentDir, collection)
    const markdownFiles = readdirSync(collectionDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => entry.name)
      .sort()

    for (const fileName of markdownFiles) {
      const slug = fileName.slice(0, -'.md'.length)
      const markdown = readText(path.join(collectionDir, fileName))
      documents[`/${collection}/${slug}`] = markdown

      if (collection === 'topics') {
        topics[slug] = markdown
      }
    }
  }

  return {
    documents: sortRecord(documents),
    topics: sortRecord(topics),
  }
}

export function serializeMarketingContentManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

const walkFiles = (dir, files = []) => {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkFiles(fullPath, files)
      continue
    }
    if (entry.isFile()) {
      files.push(fullPath)
    }
  }
  return files
}

/**
 * Replaces the two Vite `import.meta.glob` calls in docs-source.ts with a
 * static manifest keyed by docs-root-relative POSIX paths.
 */
export function buildDocsContentManifest(docsDir = path.resolve(process.cwd(), docsContentDirRelative)) {
  if (!existsSync(docsDir)) {
    throw new Error(`Docs content directory not found: ${docsDir}`)
  }

  const markdown = {}
  const meta = {}

  for (const filePath of walkFiles(docsDir)) {
    const relativePath = toPosixPath(path.relative(docsDir, filePath))
    if (relativePath.endsWith('.mdx')) {
      markdown[relativePath] = readText(filePath)
      continue
    }

    const fileName = path.posix.basename(relativePath)
    if (/^meta.*\.json$/.test(fileName)) {
      try {
        meta[relativePath] = JSON.parse(readText(filePath))
      } catch (error) {
        throw new Error(`Failed to parse docs meta JSON at ${filePath}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  return {
    markdown: sortRecord(markdown),
    meta: sortRecord(meta),
  }
}

export function serializeDocsContentManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

/**
 * Synchronizes both generated web content manifests on disk. Writes only when
 * content changed so dev watchers/build hooks stay idempotent.
 */
export function syncWebContentManifests(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? process.cwd())
  const marketingManifest = buildMarketingContentManifest(path.join(rootDir, marketingContentDirRelative))
  const docsManifest = buildDocsContentManifest(path.join(rootDir, docsContentDirRelative))

  const marketingChanged = writeIfChanged(
    path.join(rootDir, marketingContentManifestRelative),
    serializeMarketingContentManifest(marketingManifest),
  )
  const docsChanged = writeIfChanged(
    path.join(rootDir, docsContentManifestRelative),
    serializeDocsContentManifest(docsManifest),
  )

  return {
    changed: marketingChanged || docsChanged,
    docsChanged,
    docsFileCount: Object.keys(docsManifest.markdown).length,
    marketingChanged,
    marketingDocumentCount: Object.keys(marketingManifest.documents).length,
    marketingTopicCount: Object.keys(marketingManifest.topics).length,
  }
}
