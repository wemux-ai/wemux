import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readRepoFile = (relativePath) => readFileSync(path.join(repoRoot, relativePath), 'utf8')
const parseCompose = (relativePath) => parse(readRepoFile(relativePath))

const COMPOSE_FILES = [
  'deploy/docker/docker-compose.infra.yml',
  'deploy/docker/docker-compose.dev-hybrid.yml',
  'deploy/docker/docker-compose.dev-full.yml',
  'deploy/docker/docker-compose.production.yml',
]

const writeStub = (dir, name, body) => {
  const filePath = path.join(dir, name)
  writeFileSync(filePath, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return filePath
}

const runQuickstart = (env) =>
  spawnSync(process.execPath, [path.join(repoRoot, 'scripts/quickstart.mjs'), '--no-dev'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env,
    timeout: 15000,
  })

test('compose files parse and keep wemux postgres init plus the control-plane Dockerfile path', () => {
  for (const relativePath of COMPOSE_FILES) {
    const parsed = parseCompose(relativePath)
    assert.equal(typeof parsed, 'object', `${relativePath} should parse as YAML`)
    const source = readRepoFile(relativePath)
    assert.doesNotMatch(source, /-U vibemux/, `${relativePath} still uses the renamed vibemux role`)
    assert.doesNotMatch(source, /datname = 'vibemux_/, `${relativePath} still creates vibemux_* databases`)
    if (source.includes('dockerfile:')) {
      assert.match(source, /dockerfile: deploy\/docker\/Dockerfile\.control-plane/)
      assert.doesNotMatch(source, /dockerfile: Dockerfile\.control-plane/)
    }
  }
})

test('dev infra pins rustfs and creates the bucket with aws-cli instead of minio/mc', () => {
  const infra = parseCompose('deploy/docker/docker-compose.infra.yml')
  assert.equal(infra.services.rustfs.image, 'rustfs/rustfs:1.0.3')
  assert.equal(infra.services['rustfs-init'].image, 'amazon/aws-cli:2.38.5')
  assert.equal(infra.services['postgres-init'].environment.POSTGRES_USER, 'wemux')
  const init = readRepoFile('deploy/docker/docker-compose.infra.yml')
  assert.match(init, /aws --endpoint-url http:\/\/rustfs:9000 s3api create-bucket --bucket wemux/)
  assert.doesNotMatch(init, /image:\s*minio\/mc/)
  assert.match(init, /psql -h postgres -U wemux -d postgres.*wemux_preview/)
})

test('hybrid and full docker stacks initialize wemux preview/production databases', () => {
  for (const relativePath of [
    'deploy/docker/docker-compose.dev-hybrid.yml',
    'deploy/docker/docker-compose.dev-full.yml',
  ]) {
    const source = readRepoFile(relativePath)
    assert.match(source, /psql -h postgres -U wemux -d postgres.*wemux_preview/)
    assert.match(source, /psql -h postgres -U wemux -d postgres.*wemux_production/)
  }
})

test('production compose passes object-storage credentials into object-storage-init', () => {
  const production = parseCompose('deploy/docker/docker-compose.production.yml')
  assert.equal(
    production.services['object-storage-init'].environment.AWS_ACCESS_KEY_ID,
    '${OBJECT_STORAGE_ACCESS_KEY_ID:-wemux}',
  )
  assert.equal(
    production.services['object-storage-init'].environment.AWS_SECRET_ACCESS_KEY,
    '${OBJECT_STORAGE_SECRET_ACCESS_KEY:?set OBJECT_STORAGE_SECRET_ACCESS_KEY in .env.production}',
  )
  assert.equal(production.services['object-storage-init'].environment.BUCKET, '${OBJECT_STORAGE_BUCKET:-wemux}')
  assert.equal(production.services['object-storage'].image, 'rustfs/rustfs:1.0.3')
  assert.equal(
    production.services.server.build.dockerfile,
    'deploy/docker/Dockerfile.control-plane',
  )
})

test('package.json typecheck raises the Node heap for 8 GB machines', () => {
  const pkg = JSON.parse(readRepoFile('package.json'))
  assert.match(pkg.scripts.typecheck, /--max-old-space-size=8192/)
  assert.equal(pkg.scripts.quickstart, 'node scripts/quickstart.mjs')
})

test('quickstart fails with an actionable error when pnpm is missing', () => {
  const binDir = mkdtempSync(path.join(tmpdir(), 'wemux-quickstart-'))
  const result = runQuickstart({
    ...process.env,
    PATH: `${binDir}${path.delimiter}${path.dirname(process.execPath)}`,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /pnpm not found/)
})

test('quickstart fails with an actionable error when docker is missing', () => {
  const binDir = mkdtempSync(path.join(tmpdir(), 'wemux-quickstart-'))
  writeStub(binDir, 'pnpm', 'exit 0')
  const result = runQuickstart({
    ...process.env,
    PATH: `${binDir}${path.delimiter}${path.dirname(process.execPath)}`,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /docker not found/)
})

test('quickstart fails when the Docker daemon is unreachable', () => {
  const binDir = mkdtempSync(path.join(tmpdir(), 'wemux-quickstart-'))
  writeStub(binDir, 'pnpm', 'exit 0')
  writeStub(
    binDir,
    'docker',
    'if [ "$1" = "info" ]; then exit 1; fi\nif [ "$1" = "--version" ]; then echo "Docker version 0.0.0"; exit 0; fi\nexit 0',
  )
  const result = runQuickstart({
    ...process.env,
    PATH: `${binDir}${path.delimiter}${path.dirname(process.execPath)}`,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /daemon is not reachable/)
})

test('quickstart fails when docker compose v2 is unavailable', () => {
  const binDir = mkdtempSync(path.join(tmpdir(), 'wemux-quickstart-'))
  writeStub(binDir, 'pnpm', 'exit 0')
  writeStub(
    binDir,
    'docker',
    'if [ "$1" = "compose" ]; then exit 1; fi\nif [ "$1" = "info" ]; then exit 0; fi\nif [ "$1" = "--version" ]; then echo "Docker version 0.0.0"; exit 0; fi\nexit 0',
  )
  const result = runQuickstart({
    ...process.env,
    PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /docker compose/)
})
