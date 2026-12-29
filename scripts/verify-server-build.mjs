import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const outdir = path.resolve(process.cwd(), 'dist-server')

const walk = (dir, files = []) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(fullPath, files)
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(fullPath)
    }
  }
  return files
}

if (!existsSync(outdir)) {
  throw new Error('dist-server not found; run `pnpm build:server` first')
}

const runtimeChecks = [
  {
    label: 'runtime import.meta.glob',
    pattern: /\bimport\.meta\.glob\b/,
  },
  {
    label: 'runtime import.meta.hot',
    pattern: /\bimport\.meta\.hot\b/,
  },
  {
    label: 'unresolved ?raw/?url import',
    pattern: /(?:from\s+|import\s*\(\s*)["'][^"']+\?(?:raw|url)["']/,
  },
  {
    label: 'unguarded import.meta.env.DEV',
    pattern: /\bimport\.meta\.env\.DEV\b/,
  },
]

const jsFiles = walk(outdir).sort()
const issues = []

for (const filePath of jsFiles) {
  const content = readFileSync(filePath, 'utf8')
  for (const check of runtimeChecks) {
    if (check.pattern.test(content)) {
      issues.push(`${path.relative(process.cwd(), filePath)} contains ${check.label}`)
    }
  }
}

const requiredEntries = [
  'apps/server/src/control-plane-entry.js',
  'apps/worker/src/index.js',
]
for (const relativePath of requiredEntries) {
  const filePath = path.join(outdir, relativePath)
  if (!existsSync(filePath)) {
    issues.push(`missing built server entry: ${relativePath}`)
    continue
  }
  execFileSync(process.execPath, ['--check', filePath], { stdio: 'inherit' })
  if (existsSync(`${filePath}.map`)) {
    JSON.parse(readFileSync(`${filePath}.map`, 'utf8'))
  }
}

if (issues.length > 0) {
  console.error('Server build artifact verification failed:')
  for (const issue of issues) {
    console.error(`- ${issue}`)
  }
  process.exit(1)
}

console.log(`Server build artifact verification passed (${jsFiles.length} JS files checked).`)
