import assert from 'node:assert/strict'
import test from 'node:test'
import {
  enrollComputerWithControlPlane,
  rotateComputerApprovalCodeWithControlPlane,
  unpairComputerFromControlPlane,
} from './computer-enroll-client'

test('computer enroll client calls the control-plane enroll and device endpoints', async () => {
  const originalFetch = globalThis.fetch
  const calls: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), init })
    if (String(input).endsWith('/enroll')) {
      return new Response(JSON.stringify({ executorId: 'executor-1' }), { status: 200 })
    }
    if (String(input).endsWith('/approval-code/rotate')) {
      return new Response(JSON.stringify({ approvalCode: 'ABCD2345', expiresAt: '2026-12-18T00:10:00.000Z' }), { status: 200 })
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }

  try {
    const enrolled = await enrollComputerWithControlPlane({
      enrollmentCode: 'enroll-code',
      machineId: 'machine-1',
      machineName: 'mac-mini',
      name: 'My Mac',
      workspaceRoot: '/tmp/wemux',
    }, 'http://127.0.0.1:18989/')
    assert.equal(enrolled.executorId, 'executor-1')

    const rotated = await rotateComputerApprovalCodeWithControlPlane('executor-token', 'http://127.0.0.1:18989/')
    assert.equal(rotated.approvalCode, 'ABCD2345')

    const unpaired = await unpairComputerFromControlPlane('executor-token', 'http://127.0.0.1:18989/')
    assert.equal(unpaired.ok, true)

    assert.equal(calls[0]?.url, 'http://127.0.0.1:18989/api/control-plane/executors/enroll')
    assert.equal(calls[1]?.url, 'http://127.0.0.1:18989/api/control-plane/executors/approval-code/rotate')
    assert.equal(calls[2]?.url, 'http://127.0.0.1:18989/api/control-plane/executors/host/unpair')
    assert.equal((calls[1]?.init?.headers as Record<string, string>).Authorization, 'Bearer executor-token')
    assert.equal(calls[1]?.init?.method, 'POST')
  } finally {
    globalThis.fetch = originalFetch
  }
})
