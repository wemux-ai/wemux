import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readRepoFile = (relativePath) => readFileSync(path.join(repoRoot, relativePath), 'utf8')

const compose = parse(readRepoFile('deploy/docker/docker-compose.production.yml'))
const envExample = readRepoFile('.env.production.example')
const selfHosting = readRepoFile('docs/SELF-HOSTING.md')
const entrypoint = readRepoFile('deploy/docker/control-plane-entrypoint.sh')

test('production compose uses pinned RustFS instead of MinIO images', () => {
  const storage = compose.services['object-storage']
  const init = compose.services['object-storage-init']

  assert.equal(compose.services.minio, undefined)
  assert.equal(compose.services['minio-init'], undefined)
  assert.equal(storage.image, 'rustfs/rustfs:1.0.3')
  assert.deepEqual(storage.command, ['/data'])
  assert.equal(storage.environment.RUSTFS_ACCESS_KEY, '${OBJECT_STORAGE_ACCESS_KEY_ID:-wemux}')
  assert.equal(
    storage.environment.RUSTFS_SECRET_KEY,
    '${OBJECT_STORAGE_SECRET_ACCESS_KEY:?set OBJECT_STORAGE_SECRET_ACCESS_KEY in .env.production}',
  )
  assert.equal(storage.environment.RUSTFS_ADDRESS, '0.0.0.0:9000')
  assert.equal(storage.volumes[0], 'wemux-object-storage-data:/data')
  assert.equal(
    storage.ports[0],
    '${OBJECT_STORAGE_CONSOLE_PORT:-${MINIO_CONSOLE_PORT:-9001}}:9001',
  )
  assert.deepEqual(storage.healthcheck.test, ['CMD', 'curl', '-fsS', 'http://127.0.0.1:9000/health/ready'])

  assert.equal(init.image, 'amazon/aws-cli:2.38.5')
  assert.equal(init.depends_on['object-storage'].condition, 'service_healthy')
  assert.equal(init.environment.AWS_EC2_METADATA_DISABLED, 'true')
  assert.match(init.entrypoint.join('\n'), /object-storage:9000/)
  assert.match(init.entrypoint.join('\n'), /create-bucket/)
  assert.doesNotMatch(JSON.stringify(compose), /minio\/minio/)
  assert.doesNotMatch(JSON.stringify(compose), /minio\/mc/)
})

test('production server talks to sidecar Postgres and RustFS', () => {
  const server = compose.services.server

  assert.equal(server.environment.OBJECT_STORAGE_ENDPOINT, 'http://object-storage:9000')
  assert.equal(server.environment.WEMUX_BUNDLED_POSTGRES_ENABLED, 'false')
  assert.equal(server.environment.WEMUX_WORKER_INSTALLER_CHANNEL, 'production')
  assert.equal(server.environment.WEMUX_BUNDLED_OBJECT_STORAGE_ENABLED, 'false')
  assert.equal(server.depends_on['object-storage-init'].condition, 'service_completed_successfully')
  assert.equal(server.build.dockerfile, 'deploy/docker/Dockerfile.control-plane')
  assert.equal(compose.services.postgres.environment.POSTGRES_DB, 'wemux')
  assert.equal(compose.volumes['wemux-object-storage-data'], null)
  assert.equal(compose.volumes['wemux-minio-data'], undefined)
  assert.match(entrypoint, /WEMUX_BUNDLED_OBJECT_STORAGE_ENABLED:-true/)
})

test('production env example documents RustFS console port with MinIO fallback', () => {
  assert.match(envExample, /对象存储（默认内置 RustFS）/)
  assert.match(envExample, /^OBJECT_STORAGE_CONSOLE_PORT=9001$/m)
  assert.match(envExample, /MINIO_CONSOLE_PORT/)
  assert.doesNotMatch(envExample, /^MINIO_CONSOLE_PORT=/m)
})

test('self-hosting docs cover RustFS deploy, MinIO migration, and rollback', () => {
  assert.match(selfHosting, /RustFS（S3 兼容对象存储）/)
  assert.match(selfHosting, /起 RustFS 并建桶/)
  assert.match(selfHosting, /从 MinIO 迁移到 RustFS/)
  assert.match(selfHosting, /wemux_wemux-object-storage-data/)
  assert.match(selfHosting, /wemux_wemux-minio-data/)
  assert.match(selfHosting, /OBJECT_STORAGE_CONSOLE_PORT/)
  assert.match(selfHosting, /回滚到 MinIO/)
  assert.match(selfHosting, /确认 `object-storage` 容器健康/)
})
