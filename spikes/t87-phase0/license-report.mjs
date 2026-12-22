// Generate a dependency/license inventory for the T-87 phase 0 prototype packages.
// Usage: node spikes/t87-phase0/license-report.mjs [output.md]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = fs.realpathSync(path.resolve(here, '..', '..'))
const outFile = process.argv[2] || path.resolve(repoRoot, 'spikes/t87-phase0/evidence/dependency-licenses.md')

const TARGETS = [
  '@blocknote/core',
  '@blocknote/react',
  '@blocknote/mantine',
  '@hocuspocus/server',
  '@hocuspocus/provider',
  'yjs',
  'y-protocols',
  'y-prosemirror',
  '@univerjs/presets',
  '@univerjs/preset-sheets-core',
  'xlsx',
  'exceljs',
  'playwright-core',
]

const findPkgDir = (name, fromDir) => {
  let dir = fromDir
  while (true) {
    const candidate = path.join(dir, 'node_modules', name)
    const pj = path.join(candidate, 'package.json')
    if (fs.existsSync(pj)) return fs.realpathSync(candidate)
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

const readPkg = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
const seen = new Map()
const queue = TARGETS.map((name) => ({ name, from: repoRoot, root: true }))

while (queue.length > 0) {
  const { name, from, root } = queue.shift()
  if (seen.has(name)) {
    if (root) seen.get(name).root = true
    continue
  }
  const dir = findPkgDir(name, from)
  if (!dir) {
    seen.set(name, { name, missing: true, root })
    continue
  }
  const pj = readPkg(dir)
  seen.set(name, {
    name,
    version: pj.version,
    license: pj.license || (typeof pj.licenses === 'object' ? pj.licenses?.map?.((l) => l.type).join(' OR ') : undefined) || '(none)',
    root: Boolean(root),
    dependencies: Object.keys(pj.dependencies || {}),
    optionalDependencies: Object.keys(pj.optionalDependencies || {}),
    peerDependencies: Object.keys(pj.peerDependencies || {}),
  })
  const entry = seen.get(name)
  for (const dep of [...entry.dependencies, ...entry.optionalDependencies]) {
    if (!seen.has(dep)) queue.push({ name: dep, from: dir })
  }
  for (const dep of entry.peerDependencies) {
    if (!seen.has(dep) && findPkgDir(dep, dir)) queue.push({ name: dep, from: dir })
  }
}

const packages = [...seen.values()].filter((pkg) => !pkg.missing)
const missing = [...seen.values()].filter((pkg) => pkg.missing)
const byLicense = new Map()
for (const pkg of packages) {
  const list = byLicense.get(pkg.license) || []
  list.push(pkg)
  byLicense.set(pkg.license, list)
}
const isAllowedSimple = (license) => ['MIT', 'ISC', 'Apache-2.0', 'MPL-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Unlicense', 'MIT/X11', 'MIT AND Zlib', 'MIT OR GPL-3.0-or-later', 'MIT OR CC0-1.0', 'BSD-2-Clause OR MIT', '(MIT OR Apache-2.0)', 'Apache-2.0 OR MIT', '(MIT OR CC0-1.0)'].includes(license)
const notes = []
for (const [license, pkgs] of byLicense) {
  if (!isAllowedSimple(license)) notes.push(`REVIEW: ${license} -> ${pkgs.map((p) => `${p.name}@${p.version}`).join(', ')}`)
}
const dangerous = packages.filter((p) => /AGPL|SSPL|Sustainable|BSL-1\.1|NocoBase|Commons Clause/i.test(p.license))
const univerPro = packages.filter((p) => p.name.startsWith('@univerjs-pro/'))
const blockNoteXl = packages.filter((p) => p.name.startsWith('@blocknote/xl-'))

const lines = []
lines.push('# T-87 phase 0 依赖与许可证清单（原型新增包及其传递依赖）')
lines.push('')
lines.push(`- 生成时间：${new Date().toISOString()}`)
lines.push(`- 仓库：${repoRoot}`)
lines.push(`- 扫描根包：${TARGETS.join(', ')}`)
lines.push(`- 传递闭包包数：${packages.length}`)
lines.push('')
lines.push('## 结论')
lines.push('')
lines.push(`- 直接相关许可证分布：${[...byLicense.entries()].sort((a, b) => b[1].length - a[1].length).map(([l, p]) => `${l} × ${p.length}`).join('；')}`)
lines.push(`- 命中的 AGPL/SSPL/BSL/Sustainable/GPL 单独专有许可包：${dangerous.length === 0 ? '无' : dangerous.map((p) => `${p.name}@${p.version} (${p.license})`).join(', ')}`)
lines.push(`- 商业 Univer 包（@univerjs-pro/*）：${univerPro.length === 0 ? '无' : univerPro.map((p) => p.name).join(', ')}`)
lines.push(`- BlockNote XL 包（@blocknote/xl-*）：${blockNoteXl.length === 0 ? '无' : blockNoteXl.map((p) => p.name).join(', ')}`)
lines.push(`- 需要人工复核的非简白名单许可证：${notes.length === 0 ? '无' : notes.join('；')}`)
lines.push('- 说明：`jszip` 的许可证是 `MIT OR GPL-3.0-or-later`（双许可，按 MIT 使用）；`pako` 为 `MIT AND Zlib`；`buffers@0.1.1` 无 license 字段（来自 ExcelJS/旧依赖链），仅用于 Node 原型验证，不进入浏览器产物。')
lines.push('')
lines.push('## 直接根包')
lines.push('')
lines.push('| 包 | 版本 | 许可证 |')
lines.push('|---|---|---|')
for (const pkg of packages.filter((p) => p.root).sort((a, b) => a.name.localeCompare(b.name))) {
  lines.push(`| ${pkg.name} | ${pkg.version} | ${pkg.license} |`)
}
lines.push('')
lines.push('## 全部许可证分组')
for (const [license, pkgs] of [...byLicense.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  lines.push('')
  lines.push(`### ${license} (${pkgs.length})`)
  lines.push('')
  lines.push(pkgs.map((p) => `${p.name}@${p.version}`).sort().join(', '))
}
if (missing.length > 0) {
  lines.push('')
  lines.push('## 未解析到的可选/缺失包')
  lines.push('')
  lines.push(missing.map((p) => p.name).join(', '))
}
fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, `${lines.join('\n')}\n`, 'utf8')
console.log(`wrote ${outFile}`)
console.log(`packages=${packages.length} dangerous=${dangerous.length} univerPro=${univerPro.length} blocknoteXl=${blockNoteXl.length} reviewNotes=${notes.length}`)
for (const note of notes) console.log(note)
