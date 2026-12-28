import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  assertDistinctComposeProjects,
  assertHardenedSandboxInspect,
  assertLoopbackBindHost,
  buildApiHeaders,
  buildComposeArgs,
  buildInfraComposeArgs,
  COMPOSE_FILE,
  DEFAULT_BIND_HOST,
  DEFAULT_PORT,
  DEFAULT_PROJECT_NAME,
  DEFAULT_SMOKE_IMAGE,
  getHealthUrl,
  INFRA_COMPOSE_FILE,
  parseEnvFile,
  parseExecdCommandOutput,
  parseSandboxEndpoint,
  parseSandboxEndpointInfo,
  REQUIRED_DROPPED_CAPABILITIES,
  resolveOpenSandboxSettings,
  summarizeSandboxInspect,
  toHttpBase,
} from './lib/opensandbox-dev.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readRepoFile = (relativePath) => readFileSync(path.join(repoRoot, relativePath), 'utf8')

const hardenedInspect = () => ({
  Name: '/sandbox-test-id',
  Config: { Image: 'ubuntu:24.04' },
  HostConfig: {
    NetworkMode: 'bridge',
    CapDrop: [...REQUIRED_DROPPED_CAPABILITIES],
    CapAdd: null,
    SecurityOpt: ['no-new-privileges=true'],
    Privileged: false,
    PidsLimit: 512,
    Binds: null,
    Memory: 512 * 1024 * 1024,
    NanoCpus: 500_000_000,
    PortBindings: {
      '44772/tcp': [{ HostIp: '127.0.0.1', HostPort: '42490' }],
      '8080/tcp': [{ HostIp: '127.0.0.1', HostPort: '54059' }],
    },
  },
})

test('compose file publishes OpenSandbox on loopback only and keeps dev hardening', () => {
  const compose = readRepoFile(COMPOSE_FILE)
  assert.match(compose, /name: \$\{OPENSANDBOX_PROJECT_NAME:-wemux-opensandbox-dev\}/)
  assert.match(compose, /image: opensandbox\/server:\$\{OPENSANDBOX_VERSION:-release-1\.3\.1\}/)
  assert.match(compose, /network_mode: bridge/)
  assert.match(compose, /host\.docker\.internal:host-gateway/)
  assert.match(compose, /- '\$\{OPENSANDBOX_BIND_HOST:-127\.0\.0\.1\}:\$\{OPENSANDBOX_PORT:-8080\}:8080'/)
  assert.match(compose, /\/var\/run\/docker\.sock:\/var\/run\/docker\.sock/)
  assert.match(compose, /\.\/opensandbox\.sandbox\.toml:\/etc\/opensandbox\/config\.toml:ro/)
  assert.match(compose, /opensandbox-data:\/var\/lib\/opensandbox/)
  assert.match(compose, /no-new-privileges:true/)
  assert.match(compose, /cap_drop:\n\s+- ALL/)
  assert.match(compose, /read_only: true/)
  assert.match(compose, /pids_limit: 2048/)
  assert.match(compose, /http:\/\/127\.0\.0\.1:8080\/health/)
  assert.doesNotMatch(compose, /0\.0\.0\.0:\$\{OPENSANDBOX_PORT/)
})

test('sandbox TOML matches the production Docker-runtime hardening baseline', () => {
  const toml = readRepoFile('deploy/docker/opensandbox.sandbox.toml')
  assert.match(toml, /\[server\][\s\S]*?port = 8080/)
  assert.match(toml, /eip = "127\.0\.0\.1"/)
  assert.match(toml, /max_sandbox_timeout_seconds = 86400/)
  assert.match(toml, /\[runtime\][\s\S]*?type = "docker"/)
  assert.match(toml, /execd_image = "opensandbox\/execd:release-1\.3\.1"/)
  assert.match(toml, /\[docker\][\s\S]*?network_mode = "bridge"/)
  assert.match(toml, /publish_host = "127\.0\.0\.1"/)
  assert.match(toml, /host_ip = "host\.docker\.internal"/)
  assert.match(toml, /port_range_min = 40000/)
  assert.match(toml, /port_range_max = 60000/)
  assert.match(toml, /no_new_privileges = true/)
  assert.match(toml, /pids_limit = 512/)
  assert.match(toml, /allowed_host_paths = \[\]/)
  assert.match(toml, /drop_capabilities = \["AUDIT_WRITE", "MKNOD", "NET_ADMIN", "NET_RAW", "SYS_ADMIN", "SYS_MODULE", "SYS_PTRACE", "SYS_TIME", "SYS_TTY_CONFIG"\]/)
  assert.doesNotMatch(toml, /drop_capabilities = \[.*"ALL"/)
  assert.match(toml, /\[ingress\][\s\S]*?mode = "direct"/)
  assert.match(toml, /\[egress\][\s\S]*?image = "opensandbox\/egress:release-1\.3\.1"/)
  assert.match(toml, /mode = "dns\+nft"/)
  assert.match(toml, /\[store\][\s\S]*?path = "\/var\/lib\/opensandbox\/opensandbox\.db"/)
})

test('env template is key-free and uses loopback local-dev defaults', () => {
  const fileEnv = parseEnvFile(readRepoFile('.env.opensandbox.example'))
  assert.equal(fileEnv.OPENSANDBOX_PROJECT_NAME, DEFAULT_PROJECT_NAME)
  assert.equal(fileEnv.OPENSANDBOX_BIND_HOST, DEFAULT_BIND_HOST)
  assert.equal(fileEnv.OPENSANDBOX_PORT, String(DEFAULT_PORT))
  assert.equal(fileEnv.OPENSANDBOX_SERVER_API_KEY, '')
  assert.equal(fileEnv.OPENSANDBOX_INSECURE_SERVER, 'YES')
  assert.equal(fileEnv.OPENSANDBOX_SMOKE_IMAGE, DEFAULT_SMOKE_IMAGE)
  const settings = resolveOpenSandboxSettings({ fileEnv })
  assert.deepEqual(
    {
      projectName: settings.projectName,
      bindHost: settings.bindHost,
      port: settings.port,
      apiKey: settings.apiKey,
      insecureServer: settings.insecureServer,
      smokeImage: settings.smokeImage,
    },
    {
      projectName: DEFAULT_PROJECT_NAME,
      bindHost: '127.0.0.1',
      port: 8080,
      apiKey: '',
      insecureServer: 'YES',
      smokeImage: 'ubuntu:24.04',
    },
  )
  assert.equal(getHealthUrl(settings), 'http://127.0.0.1:8080/health')
})

test('parseEnvFile ignores comments and supports quoted values', () => {
  const parsed = parseEnvFile(`
    # comment
    A=1
    B = "two words"
    C='three'
    EMPTY=
    INVALID LINE
  `)
  assert.deepEqual(parsed, { A: '1', B: 'two words', C: 'three', EMPTY: '' })
})

test('resolveOpenSandboxSettings gives process env precedence over env file', () => {
  const settings = resolveOpenSandboxSettings({
    env: {
      OPENSANDBOX_PORT: '18080',
      OPENSANDBOX_PROJECT_NAME: 'custom-project',
    },
    fileEnv: {
      OPENSANDBOX_PORT: '8080',
      OPENSANDBOX_PROJECT_NAME: 'file-project',
      OPENSANDBOX_BIND_HOST: '127.0.0.1',
    },
  })
  assert.equal(settings.port, 18080)
  assert.equal(settings.projectName, 'custom-project')
  assert.equal(settings.bindHost, '127.0.0.1')
  assert.throws(() => resolveOpenSandboxSettings({ env: { OPENSANDBOX_PORT: 'not-a-port' } }), /Invalid OpenSandbox port/)
})

test('loopback bind validation refuses non-loopback exposure', () => {
  assert.doesNotThrow(() => assertLoopbackBindHost('127.0.0.1'))
  assert.doesNotThrow(() => assertLoopbackBindHost('localhost'))
  assert.throws(() => assertLoopbackBindHost('0.0.0.0'), /must bind host loopback/)
  assert.throws(() => assertLoopbackBindHost('192.168.1.20'), /must bind host loopback/)
})

test('buildComposeArgs pins project, env file, compose file and command', () => {
  const args = buildComposeArgs({
    settings: { projectName: 'wemux-opensandbox-test' },
    envFile: '.env.opensandbox.example',
    args: ['up', '-d', '--remove-orphans'],
  })
  assert.deepEqual(args, [
    'compose',
    '-p',
    'wemux-opensandbox-test',
    '--env-file',
    '.env.opensandbox.example',
    '-f',
    COMPOSE_FILE,
    'up',
    '-d',
    '--remove-orphans',
  ])
})

test('infra compose keeps existing defaults and supports isolated overrides', () => {
  const infra = readRepoFile(INFRA_COMPOSE_FILE)
  assert.match(infra, /name: \$\{WEMUX_INFRA_PROJECT_NAME:-docker\}/)
  assert.match(infra, /container_name: \$\{WEMUX_INFRA_CONTAINER_PREFIX:-wemux\}-postgres/)
  assert.match(infra, /container_name: \$\{WEMUX_INFRA_CONTAINER_PREFIX:-wemux\}-postgres-init/)
  assert.match(infra, /container_name: \$\{WEMUX_INFRA_CONTAINER_PREFIX:-wemux\}-rustfs/)
  assert.match(infra, /container_name: \$\{WEMUX_INFRA_CONTAINER_PREFIX:-wemux\}-rustfs-init/)
  assert.match(infra, /'\$\{WEMUX_INFRA_POSTGRES_PORT:-5434\}:5432'/)
  assert.match(infra, /'\$\{WEMUX_INFRA_RUSTFS_PORT:-9100\}:9000'/)
  assert.match(infra, /'\$\{WEMUX_INFRA_RUSTFS_CONSOLE_PORT:-9101\}:9001'/)
  assert.match(infra, /psql -h postgres -U wemux -d postgres.*wemux_preview/)
  assert.doesNotMatch(infra, /-U vibemux/)
})

test('infra compose project must differ from the OpenSandbox project', () => {
  assert.doesNotThrow(() => assertDistinctComposeProjects('wemux-opensandbox-dev', 'docker'))
  assert.doesNotThrow(() => assertDistinctComposeProjects('wemux-opensandbox-dev', ''))
  assert.throws(
    () => assertDistinctComposeProjects('wemux-opensandbox-stack-test', 'wemux-opensandbox-stack-test'),
    /must differ from the OpenSandbox compose project/,
  )
})

test('buildInfraComposeArgs adds an explicit project name only when isolating', () => {
  assert.deepEqual(buildInfraComposeArgs({ args: ['up', '-d'] }), [
    'compose',
    '-f',
    INFRA_COMPOSE_FILE,
    'up',
    '-d',
  ])
  assert.deepEqual(buildInfraComposeArgs({ projectName: 'wemux-opensandbox-infra-test', args: ['down', '-v'] }), [
    'compose',
    '-p',
    'wemux-opensandbox-infra-test',
    '-f',
    INFRA_COMPOSE_FILE,
    'down',
    '-v',
  ])
})

test('API headers only include an API key when configured', () => {
  assert.deepEqual(buildApiHeaders({ apiKey: '' }, { 'content-type': 'application/json' }), {
    accept: 'application/json',
    'content-type': 'application/json',
  })
  assert.deepEqual(buildApiHeaders({ apiKey: 'local-placeholder' }), {
    accept: 'application/json',
    'OPEN-SANDBOX-API-KEY': 'local-placeholder',
  })
})

test('execd command stream parser extracts stdout, stderr, and exit code', () => {
  const body = [
    '{"type":"init","text":"cmd-1"}',
    'data: {"type":"stdout","text":"hello\\n"}',
    'data: {"type":"stderr","text":"warn\\n"}',
    'data: {"type":"execution_complete","exit_code":0}',
  ].join('\n')
  const parsed = parseExecdCommandOutput(body)
  assert.equal(parsed.stdout, 'hello\n')
  assert.equal(parsed.stderr, 'warn\n')
  assert.equal(parsed.exitCode, 0)
  assert.equal(parsed.error, null)
  assert.equal(parsed.events.length, 4)
})

test('sandbox endpoint helpers handle plain hosts and full URLs', () => {
  assert.equal(parseSandboxEndpoint('{"endpoint":"127.0.0.1:42490"}'), '127.0.0.1:42490')
  assert.equal(parseSandboxEndpoint('"127.0.0.1:42490"'), '127.0.0.1:42490')
  assert.deepEqual(
    parseSandboxEndpointInfo('{"endpoint":"127.0.0.1:42490","headers":{"X-EXECD-ACCESS-TOKEN":"local"}}'),
    { endpoint: '127.0.0.1:42490', headers: { 'X-EXECD-ACCESS-TOKEN': 'local' } },
  )
  assert.throws(() => parseSandboxEndpoint('{}'), /did not contain an endpoint/)
  assert.equal(toHttpBase('127.0.0.1:42490'), 'http://127.0.0.1:42490')
  assert.equal(toHttpBase('http://127.0.0.1:42490/'), 'http://127.0.0.1:42490')
})

test('sandbox container inspect hardening assertions pass and fail closed', () => {
  const summary = assertHardenedSandboxInspect(hardenedInspect())
  assert.equal(summary.networkMode, 'bridge')
  assert.equal(summary.publishedPorts.length, 2)
  assert.equal(summarizeSandboxInspect(hardenedInspect()).pidsLimit, 512)

  const cases = [
    ['network mode', (data) => { data.HostConfig.NetworkMode = 'host' }, /networkMode must be bridge/],
    ['no-new-privileges', (data) => { data.HostConfig.SecurityOpt = [] }, /no-new-privileges/],
    ['missing capability', (data) => { data.HostConfig.CapDrop = data.HostConfig.CapDrop.filter((cap) => cap !== 'SYS_ADMIN') }, /missing dropped capabilities: SYS_ADMIN/],
    ['drop all', (data) => { data.HostConfig.CapDrop = ['ALL'] }, /must not be ALL/],
    ['pids limit', (data) => { data.HostConfig.PidsLimit = 4096 }, /pidsLimit must be within/],
    ['host bind', (data) => { data.HostConfig.Binds = ['/tmp:/tmp'] }, /host bind mounts are forbidden/],
    ['public port', (data) => { data.HostConfig.PortBindings['44772/tcp'][0].HostIp = '0.0.0.0' }, /non-loopback host IP/],
    ['missing memory', (data) => { data.HostConfig.Memory = 0 }, /memory limit/],
    ['missing cpu', (data) => { data.HostConfig.NanoCpus = 0 }, /CPU limit/],
  ]

  for (const [label, mutate, expected] of cases) {
    const data = hardenedInspect()
    mutate(data)
    assert.throws(() => assertHardenedSandboxInspect(data), expected, label)
  }
})
