import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import {
  createDesktopUpdateController,
  parseLocalWorkerActivity,
  requestLocalWorkerActivity,
} from './desktop-updater.mjs'

const flushMicrotasks = async () => {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve()
  }
}

const createFakeTimers = () => {
  let now = 0
  let nextId = 0
  const tasks = new Map()

  const schedule = (callback, delay, interval) => {
    nextId += 1
    const id = nextId
    tasks.set(id, {
      callback,
      at: now + Math.max(0, Number(delay) || 0),
      interval,
    })
    return id
  }
  const clear = (id) => {
    tasks.delete(id)
  }
  const advance = async (ms) => {
    const target = now + ms
    while (true) {
      let nextEntry = null
      for (const [id, task] of tasks) {
        if (task.at <= target && (!nextEntry || task.at < nextEntry[1].at)) {
          nextEntry = [id, task]
        }
      }
      if (!nextEntry) break
      const [id, task] = nextEntry
      now = task.at
      if (task.interval === null) {
        tasks.delete(id)
      } else {
        task.at = now + task.interval
      }
      task.callback()
      await flushMicrotasks()
    }
    now = target
    await flushMicrotasks()
  }

  return {
    timers: {
      setTimeout: (callback, delay) => schedule(callback, delay, null),
      clearTimeout: clear,
      setInterval: (callback, delay) => schedule(callback, delay, Math.max(1, Number(delay) || 0)),
      clearInterval: clear,
    },
    advance,
    pendingCount: () => tasks.size,
    scheduledDelays: () => [...tasks.values()].map((task) => task.at - now),
  }
}

class FakeUpdater extends EventEmitter {
  constructor() {
    super()
    this.autoDownload = true
    this.autoInstallOnAppQuit = false
    this.checkCalls = 0
    this.downloadCalls = 0
    this.quitCalls = []
    this.checkImpl = async () => {}
    this.downloadImpl = async () => {}
  }

  async checkForUpdates() {
    this.checkCalls += 1
    return this.checkImpl()
  }

  async downloadUpdate() {
    this.downloadCalls += 1
    return this.downloadImpl()
  }

  quitAndInstall(silent, runAfter) {
    this.quitCalls.push({ silent, runAfter })
  }
}

const createController = (overrides = {}) => {
  const updater = overrides.updater ?? new FakeUpdater()
  const fakeTimers = createFakeTimers()
  const events = []
  const activityCalls = []
  const controller = createDesktopUpdateController({
    autoUpdater: updater,
    getAppVersion: () => '0.3.132',
    isPackaged: true,
    emit: (event) => events.push(event),
    getLocalActivity: async () => {
      activityCalls.push(Date.now())
      const next = typeof overrides.activity === 'function'
        ? await overrides.activity(activityCalls.length)
        : overrides.activity
      return next ?? { state: 'idle', running: 0, queued: 0 }
    },
    logger: { warn: () => {}, error: () => {} },
    timers: fakeTimers.timers,
    ...overrides.options,
  })
  return { controller, updater, timers: fakeTimers, events, activityCalls }
}

const idleActivity = { state: 'idle', running: 0, queued: 0 }
const busyActivity = { state: 'busy', running: 1, queued: 2 }
const unknownActivity = { state: 'unknown', running: 0, queued: 0, reason: 'worker-offline' }

const wireSuccessfulUpdate = (updater, version = '0.4.0') => {
  updater.checkImpl = async () => {
    updater.emit('update-available', { version, releaseNotes: 'release notes' })
  }
  updater.downloadImpl = async () => {
    updater.emit('download-progress', { transferred: 40, total: 100 })
    updater.emit('update-downloaded', { version })
  }
}

test('parseLocalWorkerActivity classifies busy, idle, and conservative unknown states', () => {
  assert.deepEqual(
    parseLocalWorkerActivity({
      runtime: { daemonMode: 'running', runningTaskIds: ['task-1'], queuedTaskIds: ['task-2'] },
    }),
    { state: 'busy', running: 1, queued: 1, daemonMode: 'running' },
  )
  assert.equal(
    parseLocalWorkerActivity({
      runtime: { daemonMode: 'running', runningTaskIds: [], queuedTaskIds: ['task-2'] },
    }).state,
    'busy',
  )
  assert.deepEqual(
    parseLocalWorkerActivity({
      runtime: { daemonMode: 'running', runningTaskIds: [], queuedTaskIds: [] },
    }),
    { state: 'idle', running: 0, queued: 0, daemonMode: 'running' },
  )
  assert.equal(parseLocalWorkerActivity({ runtime: { daemonMode: 'starting', runningTaskIds: [], queuedTaskIds: [] } }).state, 'unknown')
  assert.equal(parseLocalWorkerActivity({ runtime: { daemonMode: 'running', runningTaskIds: [] } }).state, 'unknown')
  assert.equal(parseLocalWorkerActivity({ runtime: null }).state, 'unknown')
  assert.equal(parseLocalWorkerActivity(null).state, 'unknown')
  assert.equal(parseLocalWorkerActivity({ runtime: { runningTaskIds: 'bad', queuedTaskIds: [] } }).state, 'unknown')
})

test('requestLocalWorkerActivity queries /api/status and treats missing worker installation as idle', async () => {
  const calls = []
  const busy = await requestLocalWorkerActivity({
    workerStatus: { running: true, port: 48100, reason: null },
    fetchImpl: async (url) => {
      calls.push(url)
      return new Response(JSON.stringify({
        runtime: { daemonMode: 'running', runningTaskIds: ['run-1'], queuedTaskIds: [] },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  assert.deepEqual(calls, ['http://127.0.0.1:48100/api/status'])
  assert.equal(busy.state, 'busy')
  assert.equal(busy.running, 1)

  assert.deepEqual(
    await requestLocalWorkerActivity({
      workerStatus: { running: false, port: 48100, reason: 'not_installed' },
      fetchImpl: async () => { throw new Error('must not fetch') },
    }),
    { state: 'idle', running: 0, queued: 0, reason: 'not_installed' },
  )
  assert.equal(
    (await requestLocalWorkerActivity({
      workerStatus: { running: false, port: 48100, reason: 'not_paired' },
      fetchImpl: async () => { throw new Error('must not fetch') },
    })).state,
    'idle',
  )
  assert.deepEqual(
    await requestLocalWorkerActivity({
      workerStatus: { running: false, port: 48100, reason: 'stopped_by_user', stoppedByUser: true },
      fetchImpl: async () => { throw new Error('must not fetch') },
    }),
    { state: 'idle', running: 0, queued: 0, reason: 'stopped_by_user' },
  )
  assert.equal(
    (await requestLocalWorkerActivity({
      workerStatus: { running: false, port: 48100, reason: 'stopped_verified' },
      fetchImpl: async () => { throw new Error('must not fetch') },
    })).state,
    'idle',
  )
  assert.equal(
    (await requestLocalWorkerActivity({
      workerStatus: { running: false, port: 48100, reason: 'offline' },
      fetchImpl: async () => { throw new Error('must not fetch') },
    })).state,
    'unknown',
  )
  assert.equal(
    (await requestLocalWorkerActivity({
      workerStatus: { running: true, port: 48100 },
      fetchImpl: async () => { throw new Error('connect ECONNREFUSED') },
    })).state,
    'unknown',
  )
  assert.equal(
    (await requestLocalWorkerActivity({
      workerStatus: { running: true, port: 48100 },
      fetchImpl: async () => new Response('{}', { status: 500 }),
    })).state,
    'unknown',
  )
  assert.equal(
    (await requestLocalWorkerActivity({
      workerStatus: { running: true, port: 48100 },
      fetchImpl: async () => new Response('not json', { status: 200 }),
    })).state,
    'unknown',
  )
})

test('missing, invalid and disconnected daemon modes cannot authorize installation', () => {
  for (const daemonMode of [undefined, null, false, 'unknown', 'disconnected']) {
    assert.equal(parseLocalWorkerActivity({
      runtime: { daemonMode, runningTaskIds: [], queuedTaskIds: [] },
    }).state, 'unknown')
  }
})

test('stale pairing flags on a failed probe do not authorize a restart', async () => {
  const workerStatus = { running: false, installed: false, paired: false, reason: 'offline' }
  assert.equal((await requestLocalWorkerActivity({ workerStatus })).state, 'unknown')
})

test('explicit quit cannot bypass a deferred restart via the native installer', async () => {
  for (const activity of [busyActivity, unknownActivity]) {
    const { controller, updater, timers } = createController({ activity: () => activity })
    wireSuccessfulUpdate(updater)
    await controller.checkForUpdates({ manual: false })
    await flushMicrotasks()
    assert.ok(controller.getState().restartDeferred)
    controller.stop()
    assert.equal(updater.autoInstallOnAppQuit, false)
    assert.equal(updater.quitCalls.length, 0)
    assert.equal(timers.pendingCount(), 0)
  }
})

test('quit while the activity check is pending cannot trigger a late install', async () => {
  let finish
  const pending = new Promise((resolve) => { finish = resolve })
  const { controller, updater } = createController({ activity: () => pending })
  wireSuccessfulUpdate(updater)
  await controller.checkForUpdates({ manual: false })
  await flushMicrotasks()
  assert.equal(controller.hasDownloadedUpdate(), true)
  controller.stop()
  finish(idleActivity)
  await flushMicrotasks()
  assert.equal(updater.autoInstallOnAppQuit, false)
  assert.equal(updater.quitCalls.length, 0)
})

test('configure keeps installation under controller control and schedules timed checks', async () => {
  const { controller, updater, timers, events } = createController()
  controller.configure()
  assert.equal(updater.autoDownload, false)
  assert.equal(updater.autoInstallOnAppQuit, false)

  controller.start()
  assert.equal(updater.checkCalls, 0)
  assert.deepEqual(timers.scheduledDelays().sort((a, b) => a - b), [8_000, 4 * 60 * 60 * 1000])

  await timers.advance(8_000)
  assert.equal(updater.checkCalls, 1)

  updater.checkImpl = async () => {
    updater.emit('update-not-available')
  }
  await timers.advance(4 * 60 * 60 * 1000)
  assert.equal(updater.checkCalls, 2)
  assert.ok(events.some((event) => event.type === 'none'))

  controller.stop()
  assert.equal(timers.pendingCount(), 0)
  await timers.advance(12 * 60 * 60 * 1000)
  assert.equal(updater.checkCalls, 2)
})

test('update available automatically downloads once even with duplicate events and concurrent manual installs', async () => {
  const { controller, updater, events } = createController()
  let releaseDownload
  const downloadGate = new Promise((resolve) => { releaseDownload = resolve })
  updater.checkImpl = async () => {
    updater.emit('update-available', { version: '0.4.0', releaseNotes: 'notes' })
    updater.emit('update-available', { version: '0.4.0', releaseNotes: 'notes' })
  }
  updater.downloadImpl = async () => {
    await downloadGate
    updater.emit('download-progress', { transferred: 50, total: 100 })
    updater.emit('update-downloaded', { version: '0.4.0' })
  }

  const first = controller.checkForUpdates({ manual: true })
  const second = controller.checkForUpdates({ manual: true })
  assert.equal(first, second)
  await Promise.all([first, second])
  await flushMicrotasks()

  assert.equal(updater.checkCalls, 1)
  assert.equal(updater.downloadCalls, 1)
  assert.equal(events.filter((event) => event.type === 'available').length, 1)
  assert.equal(events.find((event) => event.type === 'available').autoDownload, true)
  assert.equal(updater.quitCalls.length, 0)

  const manualInstallA = controller.downloadNow({ manual: true })
  const manualInstallB = controller.downloadNow({ manual: true })
  await flushMicrotasks()
  assert.equal(updater.downloadCalls, 1)
  releaseDownload()
  await Promise.all([manualInstallA, manualInstallB])
  await flushMicrotasks()

  assert.equal(updater.downloadCalls, 1)
  assert.ok(events.some((event) => event.type === 'downloading' && event.received === 50 && event.total === 100))
  assert.equal(events.filter((event) => event.type === 'installed').length, 1)
  assert.equal(updater.quitCalls.length, 1)
  assert.deepEqual(updater.quitCalls[0], { silent: false, runAfter: true })
  assert.equal(controller.getPendingUpdate().downloaded, true)

  const afterDownloaded = await controller.checkForUpdates({ manual: false })
  assert.equal(afterDownloaded.version, '0.4.0')
  assert.equal(updater.checkCalls, 1)
  assert.equal(updater.downloadCalls, 1)
})

test('download failures emit a retryable error and back off until a retry succeeds', async () => {
  const { controller, updater, timers, events } = createController()
  let attempts = 0
  updater.checkImpl = async () => {
    updater.emit('update-available', { version: '0.4.0' })
  }
  updater.downloadImpl = async () => {
    attempts += 1
    if (attempts === 1) throw new Error('net::ERR_INTERNET_DISCONNECTED')
    updater.emit('update-downloaded', { version: '0.4.0' })
  }

  await controller.checkForUpdates({ manual: false })
  await flushMicrotasks()
  assert.equal(attempts, 1)
  assert.equal(events.filter((event) => event.type === 'error').length, 1)
  assert.equal(events.find((event) => event.type === 'error').willRetry, true)
  assert.equal(updater.downloadCalls, 1)
  assert.equal(updater.quitCalls.length, 0)
  assert.deepEqual(timers.scheduledDelays(), [15_000])

  await timers.advance(15_000)
  assert.equal(updater.downloadCalls, 2)
  assert.equal(events.filter((event) => event.type === 'installed').length, 1)

  const retryResult = await controller.downloadNow({ manual: true })
  assert.equal(retryResult.downloaded, true)
  assert.equal(updater.downloadCalls, 2)
})

test('manual download retry is allowed after an error and a repeated failure doubles backoff', async () => {
  const { controller, updater, timers, events } = createController()
  let attempts = 0
  updater.checkImpl = async () => {
    updater.emit('update-available', { version: '0.4.0' })
  }
  updater.downloadImpl = async () => {
    attempts += 1
    throw new Error(`offline-${attempts}`)
  }

  await controller.checkForUpdates({ manual: false })
  await flushMicrotasks()
  assert.deepEqual(timers.scheduledDelays(), [15_000])
  await timers.advance(15_000)
  assert.equal(attempts, 2)
  assert.deepEqual(timers.scheduledDelays(), [30_000])
  await timers.advance(30_000)
  assert.equal(attempts, 3)
  assert.deepEqual(timers.scheduledDelays(), [60_000])

  await assert.rejects(() => controller.downloadNow({ manual: true }), /offline-4/)
  assert.equal(attempts, 4)
  assert.equal(events.filter((event) => event.type === 'error').length, 4)
})

test('check failures retry automatically and only manual checks surface errors', async () => {
  const { controller, updater, timers, events } = createController()
  let checks = 0
  updater.checkImpl = async () => {
    checks += 1
    if (checks < 3) throw new Error('network down')
    updater.emit('update-available', { version: '0.5.0' })
  }
  updater.downloadImpl = async () => {
    updater.emit('update-downloaded', { version: '0.5.0' })
  }

  await controller.checkForUpdates({ manual: false })
  assert.equal(events.filter((event) => event.type === 'error').length, 0)
  assert.deepEqual(timers.scheduledDelays(), [15_000])

  await timers.advance(15_000)
  assert.equal(checks, 2)
  assert.equal(events.filter((event) => event.type === 'error').length, 0)
  assert.deepEqual(timers.scheduledDelays(), [30_000])

  await timers.advance(30_000)
  assert.equal(checks, 3)
  assert.equal(events.filter((event) => event.type === 'available').length, 1)
  assert.equal(events.filter((event) => event.type === 'installed').length, 1)

  const failing = createController({
    options: {
      retryBaseDelayMs: 1_000,
      retryMaxDelayMs: 4_000,
    },
  })
  failing.updater.checkImpl = async () => { throw new Error('offline') }
  const result = await failing.controller.checkForUpdates({ manual: true })
  assert.equal(result, null)
  assert.equal(failing.events.filter((event) => event.type === 'error').length, 1)
  assert.equal(failing.events[0].willRetry, true)
})

test('restart waits for running local Agent tasks and completes automatically after they finish', async () => {
  let activity = busyActivity
  const { controller, updater, timers, events } = createController({
    activity: () => activity,
  })
  wireSuccessfulUpdate(updater)

  await controller.checkForUpdates({ manual: false })
  await flushMicrotasks()

  assert.equal(events.filter((event) => event.type === 'installed').length, 1)
  assert.equal(updater.quitCalls.length, 0)
  const deferred = events.find((event) => event.type === 'restart-deferred')
  assert.equal(deferred.reason, 'agent-tasks-running')
  assert.equal(deferred.running, 1)
  assert.equal(deferred.queued, 2)
  assert.equal(controller.getState().restartDeferred.reason, 'agent-tasks-running')
  assert.equal(controller.getPendingUpdate().restartDeferred.reason, 'agent-tasks-running')

  await timers.advance(10_000)
  assert.equal(updater.quitCalls.length, 0)
  assert.equal(events.filter((event) => event.type === 'restart-deferred').length, 1)

  activity = idleActivity
  await timers.advance(10_000)
  assert.equal(updater.quitCalls.length, 1)
  assert.deepEqual(updater.quitCalls[0], { silent: false, runAfter: true })
  assert.ok(events.some((event) => event.type === 'restarting'))
  assert.equal(controller.getState().restartDeferred, null)
})

test('unknown local Agent state defers restart conservatively until state becomes idle', async () => {
  let activity = unknownActivity
  const { controller, updater, timers, events } = createController({
    activity: () => activity,
  })
  wireSuccessfulUpdate(updater)

  await controller.checkForUpdates({ manual: false })
  await flushMicrotasks()
  assert.equal(updater.quitCalls.length, 0)
  const deferred = events.find((event) => event.type === 'restart-deferred')
  assert.equal(deferred.reason, 'agent-status-unknown')

  await timers.advance(25_000)
  assert.equal(updater.quitCalls.length, 0)

  activity = idleActivity
  await timers.advance(10_000)
  assert.equal(updater.quitCalls.length, 1)
})

test('active restart command is deferred while tasks run and auto-completes once idle', async () => {
  let activity = busyActivity
  const { controller, updater, timers, events } = createController({
    activity: () => activity,
  })
  wireSuccessfulUpdate(updater)

  await controller.checkForUpdates({ manual: false })
  await flushMicrotasks()
  assert.equal(updater.quitCalls.length, 0)

  const result = await controller.requestRestart({ trigger: 'command' })
  assert.deepEqual(result, { restarted: false, deferred: true, reason: 'agent-tasks-running' })
  assert.equal(updater.quitCalls.length, 0)

  activity = idleActivity
  const restarted = await controller.requestRestart({ trigger: 'command' })
  assert.equal(restarted.restarted, true)
  assert.equal(updater.quitCalls.length, 1)
  assert.equal(events.filter((event) => event.type === 'restarting').at(-1).trigger, 'command')
})

test('activity query errors are treated as unknown and never restart', async () => {
  const { controller, updater, timers, events } = createController({
    activity: () => { throw new Error('worker status failed') },
  })
  wireSuccessfulUpdate(updater)

  await controller.checkForUpdates({ manual: false })
  await flushMicrotasks()
  assert.equal(updater.quitCalls.length, 0)
  assert.equal(events.find((event) => event.type === 'restart-deferred').reason, 'agent-status-unknown')

  await timers.advance(60_000)
  assert.equal(updater.quitCalls.length, 0)
})

test('stop cancels scheduled work and prevents a downloaded update from restarting while the app quits', async () => {
  const { controller, updater, timers, events } = createController({
    activity: () => idleActivity,
  })
  let releaseDownload
  const gate = new Promise((resolve) => { releaseDownload = resolve })
  updater.checkImpl = async () => {
    updater.emit('update-available', { version: '0.4.0' })
  }
  updater.downloadImpl = async () => {
    await gate
    updater.emit('update-downloaded', { version: '0.4.0' })
  }
  controller.start()
  await timers.advance(8_000)
  assert.equal(updater.downloadCalls, 1)

  controller.stop()
  assert.equal(timers.pendingCount(), 0)
  releaseDownload()
  await flushMicrotasks()
  assert.equal(updater.quitCalls.length, 0)
  assert.equal(events.filter((event) => event.type === 'installed').length, 0)
  assert.equal((await controller.requestRestart()).reason, 'quitting')
})

test('manual check in development mode emits none and never touches the updater', async () => {
  const { controller, updater, events } = createController({
    options: { isPackaged: false },
  })
  controller.configure()
  controller.start()
  const result = await controller.checkForUpdates({ manual: true })
  assert.equal(result, null)
  assert.equal(updater.checkCalls, 0)
  assert.equal(updater.downloadCalls, 0)
  assert.deepEqual(events, [{ type: 'none' }])
  await assert.rejects(() => controller.downloadNow({ manual: true }), /开发模式不支持自动更新/)
})
