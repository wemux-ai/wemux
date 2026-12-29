import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const workflowSource = readFileSync(`${repoRoot}.github/workflows/windows-smoke.yml`, 'utf8')

test('Windows smoke workflow runs on relevant pull requests and manual dispatch', () => {
  assert.match(workflowSource, /^\s*workflow_dispatch:/m)
  assert.match(workflowSource, /^\s*pull_request:/m)
  assert.doesNotMatch(workflowSource, /pull_request_target/)
  for (const path of [
    'apps/worker/**',
    'apps/desktop/**',
    'packages/shared/**',
    'package.json',
    'pnpm-lock.yaml',
    '.github/workflows/windows-smoke.yml',
  ]) {
    assert.ok(workflowSource.includes(`'${path}'`), `missing PR path trigger: ${path}`)
  }
})

test('Windows smoke workflow keeps least privilege and bounded concurrency', () => {
  assert.match(workflowSource, /permissions:\r?\n  contents: read/)
  assert.doesNotMatch(workflowSource, /:\s*write\b/)
  assert.doesNotMatch(workflowSource, /secrets\./)
  assert.match(workflowSource, /persist-credentials:\s*false/)
  assert.match(workflowSource, /group:\s*windows-smoke-/)
  assert.match(workflowSource, /cancel-in-progress:\s*true/)
  assert.match(workflowSource, /timeout-minutes:\s*45/)
})

test('Windows smoke workflow preserves mobile dependency installation and current checks', () => {
  assert.ok(workflowSource.includes('pnpm --dir apps/mobile install --frozen-lockfile'))
  assert.ok(workflowSource.includes('NODE_OPTIONS: --max-old-space-size=8192'))
  assert.ok(workflowSource.includes('run: pnpm typecheck'))
  assert.ok(workflowSource.includes('run: pnpm run build:worker:runtime'))
  assert.ok(workflowSource.includes('run: node dist-worker/apps/worker/src/index.js doctor'))
  assert.doesNotMatch(workflowSource, /doctor\s*\|\|\s*true/)
})

test('Windows smoke workflow runs worker unit tests report-only', () => {
  const workerTestsBlock = workflowSource.match(
    /- name: Worker unit tests \(report-only\)\r?\n([\s\S]*?)(?:\r?\n\s*- name:|\s*$)/,
  )
  assert.ok(workerTestsBlock, 'missing worker unit tests step')
  assert.match(workerTestsBlock[1], /continue-on-error:\s*true/)
  assert.match(workerTestsBlock[1], /shell:\s*bash/)
  assert.ok(workerTestsBlock[1].includes(
    "find apps/worker/src -name '*.test.ts' | sort | xargs -n 25 pnpm exec tsx --test --test-force-exit",
  ))
})
