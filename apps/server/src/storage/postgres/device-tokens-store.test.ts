// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
// [INPUT]: Isolated temporary Postgres database with core migrations applied.
// [OUTPUT]: Verifies device_tokens owner isolation, idempotent registration, and token ownership transfer on account switch.
// [POS]: Focused Postgres integration test for mobile push device registration; skips cleanly when Postgres is unavailable.

import assert from 'node:assert/strict'
import test from 'node:test'

import { closePostgres, switchDatabaseConnection } from './db'
import {
  deleteDeviceToken,
  deleteDeviceTokenByToken,
  listDeviceTokens,
  upsertDeviceToken,
} from './device-tokens-store'
import {
  resolveTestDbUrl,
  withTempDatabase,
} from './migration-database.test-helper'

const withDatabaseUrl = async (
  connectionString: string,
  run: () => Promise<void>,
) => {
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = connectionString
  try {
    const switched = await switchDatabaseConnection(connectionString)
    assert.equal(switched.ok, true, switched.ok ? '' : switched.message)
    await run()
  } finally {
    if (previous === undefined) {
      delete process.env.DATABASE_URL
    } else {
      process.env.DATABASE_URL = previous
    }
    await closePostgres().catch(() => undefined)
  }
}

test('device token store keeps owner isolation and transfers token ownership when the device switches account', async (t) => {
  await withTempDatabase(t, resolveTestDbUrl(), 'device_tokens_store', async (database) => {
    await withDatabaseUrl(database.connectionString, async () => {
      const registered = await upsertDeviceToken({
        userId: 'user-a',
        platform: 'ios',
        token: '  apns-token-user-a-123456  ',
      })
      assert.equal(registered.userId, 'user-a')
      assert.equal(registered.token, 'apns-token-user-a-123456')

      const repeated = await upsertDeviceToken({
        userId: 'user-a',
        platform: 'ios',
        token: 'apns-token-user-a-123456',
      })
      assert.equal(repeated.id, registered.id)
      assert.equal((await listDeviceTokens('user-a')).length, 1)
      assert.equal((await listDeviceTokens('user-b')).length, 0)

      // Owner-scoped delete: user B cannot delete user A's token by id or by token value.
      assert.equal(await deleteDeviceToken('user-b', registered.id), false)
      assert.equal(await deleteDeviceTokenByToken('user-b', 'apns-token-user-a-123456'), false)
      assert.equal((await listDeviceTokens('user-a')).length, 1)

      // Same device logs in as user B: ownership moves, old owner loses the binding.
      const transferred = await upsertDeviceToken({
        userId: 'user-b',
        platform: 'android',
        token: 'apns-token-user-a-123456',
      })
      assert.equal(transferred.userId, 'user-b')
      assert.equal(transferred.platform, 'android')
      assert.notEqual(transferred.id, registered.id)
      assert.equal((await listDeviceTokens('user-a')).length, 0)
      const userBTokens = await listDeviceTokens('user-b')
      assert.equal(userBTokens.length, 1)
      assert.equal(userBTokens[0]!.id, transferred.id)

      // Old owner can no longer delete the transferred row.
      assert.equal(await deleteDeviceToken('user-a', transferred.id), false)
      assert.equal(await deleteDeviceTokenByToken('user-b', 'apns-token-user-a-123456'), true)
      assert.equal((await listDeviceTokens('user-b')).length, 0)

      // Multiple distinct devices per owner remain independent.
      const ios = await upsertDeviceToken({ userId: 'user-c', platform: 'ios', token: 'ios-token-user-c-123456' })
      const android = await upsertDeviceToken({ userId: 'user-c', platform: 'android', token: 'fcm-token-user-c-123456' })
      assert.equal((await listDeviceTokens('user-c')).length, 2)
      assert.equal(await deleteDeviceToken('user-c', ios.id), true)
      const remaining = await listDeviceTokens('user-c')
      assert.deepEqual(remaining.map((row) => row.id), [android.id])
    })
  })
})
