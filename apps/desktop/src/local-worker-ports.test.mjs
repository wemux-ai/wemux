import assert from 'node:assert/strict'
import test from 'node:test'
// Node 24 strips the erasable TypeScript annotations in shared; importing the
// source directly keeps this parity check tied to the real shared contract.
import {
  WORKER_CONSOLE_PORT_BASES as SHARED_PORT_BASES,
  buildWorkerConsolePortCandidates as buildSharedPortCandidates,
} from '../../../packages/shared/src/worker-console-ports.ts'
import {
  WORKER_CONSOLE_PORT_BASES as DESKTOP_PORT_BASES,
  buildWorkerConsolePortCandidates as buildDesktopPortCandidates,
} from './local-worker.mjs'

const environments = ['production', 'preview', 'development']

test('desktop worker console port bases match packages/shared', () => {
  assert.deepEqual(DESKTOP_PORT_BASES, SHARED_PORT_BASES)
})

for (const environment of environments) {
  test(`desktop worker console fallback ports match packages/shared (${environment})`, () => {
    assert.deepEqual(
      buildDesktopPortCandidates({ environment }),
      buildSharedPortCandidates({ environment }),
    )
  })
}
