import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clearMainChatWsStateForTests,
  publishMainChatEvent,
  registerMainChatWsConnection,
  unregisterMainChatWsConnection,
  type MainChatWsEvent,
  type MainChatWsServerMessage,
  type MainChatWsSocket,
} from './main-chat-ws-service'
import { bindMainChatExecutionAbortSignal } from './main-chat-runtime-state'

const THREAD = 'test-thread-replay'

const event = (seq: number, type: 'delta' | 'status' = 'delta'): MainChatWsEvent => ({
  id: `e${seq}`,
  threadId: THREAD,
  seq,
  type,
  payload: { content: `chunk-${seq}` },
  createdAt: '2026-08-06T00:00:00.000Z',
})

const fakeSocket = () => {
  const sent: MainChatWsServerMessage[] = []
  const socket = {
    readyState: 1,
    OPEN: 1,
    send: (data: string) => {
      sent.push(JSON.parse(data) as MainChatWsServerMessage)
    },
    close: () => undefined,
  }
  return { socket: socket as unknown as MainChatWsSocket, sent }
}

const eventSeqs = (messages: MainChatWsServerMessage[]) => messages
  .filter((message) => message.type === 'main_chat.event')
  .map((message) => (message.type === 'main_chat.event' ? message.event.seq : -1))

const subscribedResumed = (messages: MainChatWsServerMessage[]) => {
  const subscribed = messages.find((message) => message.type === 'main_chat.subscribed')
  return subscribed?.type === 'main_chat.subscribed' ? subscribed.resumed : undefined
}

test('fresh connection without a cursor receives the full snapshot', () => {
  clearMainChatWsStateForTests()
  const { socket, sent } = fakeSocket()
  registerMainChatWsConnection({
    threadId: THREAD,
    socket,
    initialEvents: [event(1), event(2)],
  })

  assert.equal(sent[0]?.type, 'main_chat.snapshot')
  assert.equal(subscribedResumed(sent), false)
})

test('reconnect with lastSeq replays only the missed events as main_chat.event', () => {
  clearMainChatWsStateForTests()
  const initial = fakeSocket()
  registerMainChatWsConnection({
    threadId: THREAD,
    socket: initial.socket,
    initialEvents: [event(1), event(2), event(3)],
  })

  // 断线期间错过了 e2/e3，重连带 lastSeq=1 → 逐条重放。
  const resumed = fakeSocket()
  registerMainChatWsConnection({
    threadId: THREAD,
    socket: resumed.socket,
    lastSeq: 1,
  })

  assert.deepEqual(eventSeqs(resumed.sent), [2, 3])
  assert.equal(subscribedResumed(resumed.sent), true)
})

test('reconnect with a caught-up cursor falls back to the snapshot', () => {
  clearMainChatWsStateForTests()
  const initial = fakeSocket()
  registerMainChatWsConnection({
    threadId: THREAD,
    socket: initial.socket,
    initialEvents: [event(1), event(2), event(3)],
  })

  const caughtUp = fakeSocket()
  registerMainChatWsConnection({
    threadId: THREAD,
    socket: caughtUp.socket,
    lastSeq: 3,
  })

  assert.equal(caughtUp.sent[0]?.type, 'main_chat.snapshot')
  assert.equal(subscribedResumed(caughtUp.sent), false)
})

test('active run keeps replay buffer across disconnect and reconnects mid-run through message_saved', async () => {
  clearMainChatWsStateForTests()
  const activeThread = 'test-thread-active-run'
  const binding = bindMainChatExecutionAbortSignal({
    userId: 'user-active',
    sessionId: activeThread,
  })
  try {
    const first = fakeSocket()
    const subscriberId = registerMainChatWsConnection({
      threadId: activeThread,
      socket: first.socket,
    })
    const firstSubscribed = first.sent.find((message) => message.type === 'main_chat.subscribed')
    assert.equal(
      firstSubscribed?.type === 'main_chat.subscribed' ? firstSubscribed.running : undefined,
      true,
    )

    publishMainChatEvent(activeThread, 'status', { status: 'thinking', content: 'analyzing' })
    publishMainChatEvent(activeThread, 'delta', { content: 'hello ' })
    unregisterMainChatWsConnection(activeThread, subscriberId)

    // Disconnected client misses this delta, but the active run keeps the buffer alive.
    publishMainChatEvent(activeThread, 'delta', { content: 'world' })

    const resumed = fakeSocket()
    registerMainChatWsConnection({
      threadId: activeThread,
      socket: resumed.socket,
      lastSeq: 2,
    })
    assert.deepEqual(eventSeqs(resumed.sent), [3])
    const resumedSubscribed = resumed.sent.find((message) => message.type === 'main_chat.subscribed')
    assert.equal(
      resumedSubscribed?.type === 'main_chat.subscribed' ? resumedSubscribed.running : undefined,
      true,
    )

    publishMainChatEvent(activeThread, 'delta', { content: '!' })
    publishMainChatEvent(activeThread, 'message_saved', { content: 'hello world!', status: 'complete' })
    const liveEvents = resumed.sent.filter((message) => message.type === 'main_chat.event')
    assert.deepEqual(liveEvents.map((message) => message.type === 'main_chat.event' ? message.event.type : ''), [
      'delta',
      'delta',
      'message_saved',
    ])
  } finally {
    binding.cleanup()
  }

  // After completion + reconnecting, the subscription reports the run is no longer active.
  const afterCompletion = fakeSocket()
  registerMainChatWsConnection({
    threadId: activeThread,
    socket: afterCompletion.socket,
    lastSeq: 5,
  })
  const afterSubscribed = afterCompletion.sent.find((message) => message.type === 'main_chat.subscribed')
  assert.equal(
    afterSubscribed?.type === 'main_chat.subscribed' ? afterSubscribed.running : undefined,
    false,
  )
})
