// [INPUT]: Overlay controller, worker port resolved by trusted main-process probing, and loopback SSE events.
// [OUTPUT]: Managed source lifecycle for attachSource/detachSource: hides immediately on stream loss, treats worker auth rejection as terminal without downgrade/retry until a new trusted probe, reconnects otherwise with a fresh ready baseline, never skips sequence gaps.
// [POS]: Desktop main-process bridge between the local worker action SSE stream and the Agent cursor overlay controller.
// [PROTOCOL]: No renderer input, no worker writes, no re-scaling, no authority stamping, no auth downgrade; update README.md when reconnect/sequence rules change.

import { openWorkerActionEventStream } from './worker-event-source.mjs'

const normalizePort = (port) => (Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null)

export const createWorkerAgentCursorBridge = (options = {}) => {
  const {
    overlay,
    fetchImpl,
    logger = console,
    retryDelayMs = 1_000,
    maxRetryDelayMs = 5_000,
  } = options
  if (!overlay || typeof overlay.attachSource !== 'function' || typeof overlay.getStatus !== 'function') {
    throw new TypeError('worker agent cursor bridge requires an overlay controller')
  }
  const baseRetryMs = Number.isFinite(retryDelayMs) && retryDelayMs >= 0 ? retryDelayMs : 1_000
  const maxRetryMs = Number.isFinite(maxRetryDelayMs) && maxRetryDelayMs >= baseRetryMs ? maxRetryDelayMs : Math.max(5_000, baseRetryMs)
  const schedule = typeof options.schedule === 'function'
    ? options.schedule
    : (callback, delay) => {
        const handle = setTimeout(callback, delay)
        handle.unref?.()
        return handle
      }
  const cancelSchedule = typeof options.cancelSchedule === 'function'
    ? options.cancelSchedule
    : (handle) => clearTimeout(handle)

  let desiredPort = null
  let run = null
  let retryHandle = null
  let retryPort = null
  let retryAttempt = 0
  let version = 0
  let disposed = false
  let attached = false
  let listener = null
  let ready = null
  const stats = {
    staleDropped: 0,
    events: 0,
    connections: 0,
    reconnects: 0,
    lastError: null,
    lastLoggedError: null,
  }

  const supported = () => {
    try {
      return overlay.getStatus().supported === true
    } catch {
      return false
    }
  }

  const cancelRetry = () => {
    if (retryHandle !== null) cancelSchedule(retryHandle)
    retryHandle = null
    retryPort = null
  }

  const detach = (reason) => {
    listener = null
    if (!attached) return
    attached = false
    try {
      overlay.detachSource(reason)
    } catch (error) {
      logger.warn?.('[agent-cursor] overlay detach failed', error)
    }
  }

  const noteError = (code) => {
    stats.lastError = code
    if (code === 'aborted' || stats.lastLoggedError === code) return
    stats.lastLoggedError = code
    logger.warn?.(`[agent-cursor] worker action stream unavailable (${code})`)
  }

  const scheduleReconnect = (port) => {
    if (disposed || desiredPort !== port || retryHandle !== null || run) return
    const delay = Math.min(maxRetryMs, baseRetryMs * (2 ** Math.min(retryAttempt, 4)))
    retryAttempt += 1
    stats.reconnects += 1
    retryPort = port
    retryHandle = schedule(() => {
      retryHandle = null
      const targetPort = retryPort
      retryPort = null
      if (disposed || desiredPort !== targetPort || run) return
      startRun(targetPort)
    }, delay)
  }

  const finishRun = (thisRun, reason) => {
    if (run !== thisRun) return
    run = null
    ready = null
    version += 1
    detach(reason === 'aborted' ? 'source-aborted' : `worker-${reason}`)
    if (disposed) return
    if (reason !== 'aborted') noteError(reason)
    // Auth rejection is fail-closed: never downgrade the request shape or hammer the worker.
    // Stay hidden and idle until the next trusted worker probe calls setPort() again or the port changes.
    if (reason === 'attach-failed' || reason === 'auth-rejected') return
    if (desiredPort === thisRun.port) scheduleReconnect(thisRun.port)
  }

  function startRun(port) {
    if (disposed || !supported()) return
    const currentVersion = ++version
    const controller = new AbortController()
    const thisRun = { port, controller, version: currentVersion, failed: null }
    run = thisRun
    stats.connections += 1
    void openWorkerActionEventStream({
      port,
      fetchImpl,
      signal: controller.signal,
      onReady: (nextReady) => {
        if (run !== thisRun || thisRun.version !== version || disposed) return
        ready = nextReady
        retryAttempt = 0
        stats.lastError = null
        stats.lastLoggedError = null
        if (attached) return
        const source = {
          subscribe(nextListener) {
            listener = nextListener
            return () => {
              if (listener === nextListener) listener = null
            }
          },
        }
        let ok = false
        try {
          ok = overlay.attachSource(source)
        } catch (error) {
          noteError(error?.code || 'attach-failed')
        }
        if (!ok) {
          listener = null
          thisRun.failed = 'attach-failed'
          try {
            controller.abort()
          } catch {
            // Already aborted.
          }
          return
        }
        attached = true
      },
      onEvent: (event) => {
        if (run !== thisRun || thisRun.version !== version || disposed) return
        if (!attached || typeof listener !== 'function') return
        stats.events += 1
        try {
          listener(event)
        } catch (error) {
          noteError(error?.code || 'listener-failed')
        }
      },
      onStale: () => {
        stats.staleDropped += 1
      },
    }).then((result) => {
      if (run !== thisRun) return
      const reason = thisRun.failed ?? (result?.reason === 'aborted' ? 'aborted' : 'stream-ended')
      finishRun(thisRun, reason)
    }).catch((error) => {
      if (run !== thisRun) return
      finishRun(thisRun, error?.code || 'connection-failed')
    })
  }

  const stopRun = (reason) => {
    cancelRetry()
    if (run) {
      const current = run
      run = null
      ready = null
      version += 1
      try {
        current.controller.abort()
      } catch {
        // Already aborted.
      }
    }
    detach(reason)
  }

  const setPort = (port) => {
    if (disposed) return false
    const normalized = normalizePort(port)
    if (normalized === desiredPort) {
      if (normalized !== null && supported() && !run && retryHandle === null) startRun(normalized)
      return normalized !== null
    }
    stopRun(normalized === null ? 'worker-unavailable' : 'worker-port-changed')
    desiredPort = normalized
    retryAttempt = 0
    if (normalized === null || !supported()) return false
    startRun(normalized)
    return true
  }

  const dispose = () => {
    if (disposed) return false
    disposed = true
    desiredPort = null
    stopRun('disposed')
    return true
  }

  const getStatus = () => ({
    desiredPort,
    connected: Boolean(run && ready),
    attached,
    ready: ready ? { ...ready } : null,
    staleDropped: stats.staleDropped,
    events: stats.events,
    connections: stats.connections,
    reconnects: stats.reconnects,
    lastError: stats.lastError,
  })

  return { setPort, dispose, getStatus }
}
