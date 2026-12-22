import assert from 'node:assert/strict'
import test from 'node:test'
import { createSerialWriteQueue } from './serial-write-queue'

test('createSerialWriteQueue serializes writes for the same key and keeps running after failure', async () => {
  const queue = createSerialWriteQueue()
  const order: string[] = []

  const first = queue.enqueue('executor-a', async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    order.push('first')
    throw new Error('transient failure')
  })
  const second = queue.enqueue('executor-a', async () => {
    order.push('second')
  })

  await assert.rejects(first, /transient failure/)
  await second
  assert.deepEqual(order, ['first', 'second'])
})

test('createSerialWriteQueue flush waits for pending writes and lets reads observe them', async () => {
  const queue = createSerialWriteQueue()
  let persisted = 'old-token-hash'
  let releaseFirstWrite = () => {}
  const firstGate = new Promise<void>((resolve) => {
    releaseFirstWrite = resolve
  })

  void queue.enqueue('executor-a', async () => {
    await firstGate
    persisted = 'old-token-hash'
  })
  void queue.enqueue('executor-a', async () => {
    persisted = 'new-token-hash'
  })

  let flushed = false
  const flushing = queue.flush('executor-a').then(() => {
    flushed = true
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(flushed, false)
  assert.equal(persisted, 'old-token-hash')

  releaseFirstWrite()
  await flushing
  assert.equal(flushed, true)
  assert.equal(persisted, 'new-token-hash')
})
