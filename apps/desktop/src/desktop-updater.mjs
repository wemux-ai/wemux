// [INPUT]: Auto-updater instance, app packaging state, local worker runtime status, timers, and renderer event sink.
// [OUTPUT]: Scheduled downloads and retries, pending snapshots, and installation only after a confirmed idle check.
// [POS]: Desktop main-process update policy; keeps the Electron shell responsive, avoids duplicate downloads, and never restarts while local Agent work is active or its state is unknown.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.
import process from 'node:process'

export const UPDATE_INITIAL_CHECK_DELAY_MS = 8_000
export const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000
export const UPDATE_RESTART_POLL_INTERVAL_MS = 10_000
export const UPDATE_RETRY_BASE_DELAY_MS = 15_000
export const UPDATE_RETRY_MAX_DELAY_MS = 30 * 60 * 1000
export const LOCAL_WORKER_STATUS_TIMEOUT_MS = 4_000

const defaultTimers = {
  setTimeout: (callback, delay) => {
    const timer = setTimeout(callback, delay)
    timer.unref?.()
    return timer
  },
  clearTimeout: (timer) => clearTimeout(timer),
  setInterval: (callback, delay) => {
    const timer = setInterval(callback, delay)
    timer.unref?.()
    return timer
  },
  clearInterval: (timer) => clearInterval(timer),
}

const errorMessage = (error) => (
  error instanceof Error ? error.message : String(error ?? 'unknown error')
)

const resolveBooleanOption = (value) => (
  typeof value === 'function' ? Boolean(value()) : Boolean(value)
)

export const parseLocalWorkerActivity = (payload) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { state: 'unknown', running: 0, queued: 0, reason: 'invalid-status-payload' }
  }
  const runtime = payload.runtime
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) {
    return { state: 'unknown', running: 0, queued: 0, reason: 'missing-runtime' }
  }
  const runningTaskIds = runtime.runningTaskIds
  const queuedTaskIds = runtime.queuedTaskIds
  if (!Array.isArray(runningTaskIds) || !Array.isArray(queuedTaskIds)) {
    return { state: 'unknown', running: 0, queued: 0, reason: 'missing-task-lists' }
  }
  const running = runningTaskIds.length
  const queued = queuedTaskIds.length
  const daemonMode = typeof runtime.daemonMode === 'string' ? runtime.daemonMode : null
  if (running > 0 || queued > 0) {
    return { state: 'busy', running, queued, daemonMode }
  }
  if (!['running', 'idle', 'unpaired'].includes(daemonMode)) {
    // An incomplete or disconnected daemon can still be recovering assigned work.
    return { state: 'unknown', running: 0, queued: 0, daemonMode, reason: daemonMode === 'starting' ? 'worker-starting' : 'worker-not-ready' }
  }
  return { state: 'idle', running: 0, queued: 0, daemonMode }
}

/**
 * Resolve local Agent activity from the desktop's last worker probe plus a
 * live `/api/status` request. Only a confirmed idle worker (or a machine with
 * no local worker installed/paired) allows an automatic restart; every other
 * state is conservative (`unknown`).
 */
export const requestLocalWorkerActivity = async ({
  workerStatus,
  fetchImpl = fetch,
  timeoutMs = LOCAL_WORKER_STATUS_TIMEOUT_MS,
} = {}) => {
  if (!workerStatus || typeof workerStatus !== 'object') {
    return { state: 'unknown', running: 0, queued: 0, reason: 'worker-status-missing' }
  }
  if (!workerStatus.running) {
    const reason = typeof workerStatus.reason === 'string' ? workerStatus.reason : ''
    const noLocalWorker = reason === 'not_installed' || reason === 'not_paired'
    const stoppedByUser = workerStatus.stoppedByUser === true || reason === 'stopped_by_user' || reason === 'stopped_verified'
    if (noLocalWorker || stoppedByUser) {
      return { state: 'idle', running: 0, queued: 0, reason: reason || 'no-local-worker' }
    }
    return { state: 'unknown', running: 0, queued: 0, reason: reason || 'worker-offline' }
  }

  const port = Number(workerStatus.port)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return { state: 'unknown', running: 0, queued: 0, reason: 'invalid-worker-port' }
  }

  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined
  let response
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}/api/status`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    })
  } catch (error) {
    return { state: 'unknown', running: 0, queued: 0, reason: 'worker-status-unreachable', error: errorMessage(error) }
  }
  if (!response?.ok) {
    return {
      state: 'unknown',
      running: 0,
      queued: 0,
      reason: 'worker-status-http-error',
      statusCode: response?.status,
    }
  }
  let payload
  try {
    payload = await response.json()
  } catch {
    return { state: 'unknown', running: 0, queued: 0, reason: 'invalid-worker-status-json' }
  }
  return parseLocalWorkerActivity(payload)
}

const backoffDelay = (failures, baseDelayMs, maxDelayMs) => {
  const exponent = Math.max(0, Math.min(failures - 1, 20))
  return Math.min(baseDelayMs * (2 ** exponent), maxDelayMs)
}

export const createDesktopUpdateController = ({
  autoUpdater,
  getAppVersion = () => process.env.WEMUX_APP_VERSION || '0.0.0',
  isPackaged = true,
  emit = () => {},
  getLocalActivity = async () => ({ state: 'unknown', running: 0, queued: 0, reason: 'activity-resolver-missing' }),
  quitAndInstall = () => autoUpdater.quitAndInstall(false, true),
  logger = console,
  timers = defaultTimers,
  initialCheckDelayMs = UPDATE_INITIAL_CHECK_DELAY_MS,
  checkIntervalMs = UPDATE_CHECK_INTERVAL_MS,
  restartPollIntervalMs = UPDATE_RESTART_POLL_INTERVAL_MS,
  retryBaseDelayMs = UPDATE_RETRY_BASE_DELAY_MS,
  retryMaxDelayMs = UPDATE_RETRY_MAX_DELAY_MS,
} = {}) => {
  let configured = false
  let started = false
  let stopped = false
  let quitting = false
  let pendingUpdate = null
  let updateDownloaded = false
  let downloadedVersion = null
  let checkInFlight = null
  let downloadInFlight = null
  let restartCheckInFlight = null
  let restartInProgress = false
  let restartDeferred = null
  let checkFailures = 0
  let downloadFailures = 0
  let lastError = null
  let initialTimer = null
  let intervalTimer = null
  let checkRetryTimer = null
  let downloadRetryTimer = null
  let restartTimer = null

  const logWarning = (...args) => {
    if (logger && typeof logger.warn === 'function') logger.warn(...args)
  }
  const logError = (...args) => {
    if (logger && typeof logger.error === 'function') logger.error(...args)
  }

  const clearTimer = (kind, timer) => {
    if (timer === null || timer === undefined) return null
    timers[kind](timer)
    return null
  }

  const clearCheckRetry = () => {
    checkRetryTimer = clearTimer('clearTimeout', checkRetryTimer)
  }
  const clearDownloadRetry = () => {
    downloadRetryTimer = clearTimer('clearTimeout', downloadRetryTimer)
  }
  const clearRestartPoll = () => {
    restartTimer = clearTimer('clearTimeout', restartTimer)
  }
  const clearAllTimers = () => {
    initialTimer = clearTimer('clearTimeout', initialTimer)
    intervalTimer = clearTimer('clearInterval', intervalTimer)
    clearCheckRetry()
    clearDownloadRetry()
    clearRestartPoll()
  }

  const isActive = () => !stopped && !quitting

  const scheduleCheckRetry = () => {
    if (!isActive() || updateDownloaded) return
    const delay = backoffDelay(checkFailures, retryBaseDelayMs, retryMaxDelayMs)
    clearCheckRetry()
    checkRetryTimer = timers.setTimeout(() => {
      checkRetryTimer = null
      if (!isActive()) return
      void checkForUpdates({ manual: false })
    }, delay)
  }

  const scheduleDownloadRetry = (version) => {
    if (!isActive() || updateDownloaded) return
    const delay = backoffDelay(downloadFailures, retryBaseDelayMs, retryMaxDelayMs)
    clearDownloadRetry()
    downloadRetryTimer = timers.setTimeout(() => {
      downloadRetryTimer = null
      if (!isActive() || updateDownloaded) return
      if (!pendingUpdate || pendingUpdate.version !== version) return
      void startDownload({ manual: false })
    }, delay)
  }

  const scheduleRestartPoll = () => {
    if (!isActive() || !updateDownloaded) return
    clearRestartPoll()
    restartTimer = timers.setTimeout(() => {
      restartTimer = null
      if (!isActive() || !updateDownloaded) return
      void evaluateRestart('auto')
    }, restartPollIntervalMs)
  }

  const startDownload = ({ manual = false } = {}) => {
    if (downloadInFlight) return downloadInFlight
    if (updateDownloaded) return Promise.resolve({ ok: true, downloaded: true })
    if (!pendingUpdate) return Promise.resolve({ ok: false, reason: 'no-update' })
    const targetVersion = pendingUpdate.version
    clearDownloadRetry()
    const run = (async () => {
      await Promise.resolve()
      try {
        await autoUpdater.downloadUpdate()
        downloadFailures = 0
        return { ok: true }
      } catch (error) {
        if (!isActive()) return { ok: false, error: errorMessage(error), stopped: true }
        const message = errorMessage(error)
        lastError = message
        downloadFailures += 1
        logWarning('[desktop] update download failed', message)
        emit({ type: 'error', message, willRetry: isActive() && pendingUpdate?.version === targetVersion })
        if (pendingUpdate?.version === targetVersion) scheduleDownloadRetry(targetVersion)
        return { ok: false, error: message }
      } finally {
        downloadInFlight = null
      }
    })()
    downloadInFlight = run
    return run
  }

  const handleUpdateAvailable = (info) => {
    const version = typeof info?.version === 'string' ? info.version.trim() : ''
    if (!version || !isActive()) return
    if (updateDownloaded && downloadedVersion === version) return
    if (pendingUpdate?.version === version) {
      if (downloadInFlight || updateDownloaded || downloadRetryTimer !== null) return
      void startDownload({ manual: false })
      return
    }
    clearDownloadRetry()
    pendingUpdate = {
      currentVersion: String(getAppVersion()),
      version,
      ...(typeof info?.releaseNotes === 'string' ? { notes: info.releaseNotes } : {}),
    }
    downloadFailures = 0
    lastError = null
    emit({ type: 'available', ...pendingUpdate, autoDownload: true })
    void startDownload({ manual: false })
  }

  const handleUpdateDownloaded = (info) => {
    if (!isActive()) return
    const version = typeof info?.version === 'string' && info.version.trim()
      ? info.version.trim()
      : pendingUpdate?.version
    if (!version) return
    if (updateDownloaded && downloadedVersion === version) return
    if (!pendingUpdate) {
      pendingUpdate = { currentVersion: String(getAppVersion()), version }
    } else if (pendingUpdate.version !== version) {
      pendingUpdate = { ...pendingUpdate, version }
    }
    updateDownloaded = true
    downloadedVersion = version
    downloadFailures = 0
    clearDownloadRetry()
    restartDeferred = null
    emit({ type: 'installed', version })
    void evaluateRestart('auto')
  }

  const handleUpdateNotAvailable = () => {
    if (!isActive() || updateDownloaded) return
    pendingUpdate = null
    checkFailures = 0
    clearCheckRetry()
    emit({ type: 'none' })
  }

  const configure = () => {
    if (configured) return
    configured = true
    autoUpdater.autoDownload = false
    // The updater's native quit hook cannot await the activity check. Keep
    // installation on the gated quitAndInstall path, even on macOS.
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.on('update-available', handleUpdateAvailable)
    autoUpdater.on('update-not-available', handleUpdateNotAvailable)
    autoUpdater.on('download-progress', (progress) => {
      if (!isActive()) return
      emit({
        type: 'downloading',
        received: Number(progress?.transferred) || 0,
        total: Number(progress?.total) || 0,
      })
    })
    autoUpdater.on('update-downloaded', handleUpdateDownloaded)
    autoUpdater.on('error', (error) => {
      lastError = errorMessage(error)
      if (isActive()) logWarning('[desktop] updater error event', lastError)
    })
  }

  const performRestart = (trigger) => {
    if (!isActive() || restartInProgress || !updateDownloaded) {
      return { restarted: false, reason: 'not-ready' }
    }
    restartInProgress = true
    restartDeferred = null
    clearRestartPoll()
    clearCheckRetry()
    clearDownloadRetry()
    if (initialTimer !== null) initialTimer = clearTimer('clearTimeout', initialTimer)
    if (intervalTimer !== null) intervalTimer = clearTimer('clearInterval', intervalTimer)
    emit({ type: 'restarting', trigger })
    try {
      quitAndInstall(trigger)
      return { restarted: true }
    } catch (error) {
      restartInProgress = false
      lastError = errorMessage(error)
      logError('[desktop] failed to install downloaded update', error)
      emit({ type: 'error', message: lastError, willRetry: isActive() })
      scheduleRestartPoll()
      return { restarted: false, reason: 'quit-failed', error: lastError }
    }
  }

  const evaluateRestart = (trigger) => {
    if (restartCheckInFlight) return restartCheckInFlight
    const run = (async () => {
      await Promise.resolve()
      if (!isActive() || !updateDownloaded) return { restarted: false, reason: 'not-ready' }
      if (restartInProgress) return { restarted: false, reason: 'already-restarting' }
      let activity
      try {
        activity = await getLocalActivity()
      } catch (error) {
        activity = {
          state: 'unknown',
          running: 0,
          queued: 0,
          reason: 'activity-query-failed',
          error: errorMessage(error),
        }
      }
      if (!isActive() || !updateDownloaded) return { restarted: false, reason: 'not-ready' }
      const state = activity?.state === 'idle' || activity?.state === 'busy'
        ? activity.state
        : 'unknown'
      if (state === 'idle') {
        return performRestart(trigger)
      }
      const reason = state === 'busy' ? 'agent-tasks-running' : 'agent-status-unknown'
      const nextDeferred = {
        reason,
        running: Number(activity?.running) || 0,
        queued: Number(activity?.queued) || 0,
        detail: typeof activity?.reason === 'string' ? activity.reason : undefined,
      }
      const changed = !restartDeferred
        || restartDeferred.reason !== nextDeferred.reason
        || restartDeferred.running !== nextDeferred.running
        || restartDeferred.queued !== nextDeferred.queued
      restartDeferred = nextDeferred
      if (changed) {
        emit({
          type: 'restart-deferred',
          reason: nextDeferred.reason,
          running: nextDeferred.running,
          queued: nextDeferred.queued,
          cause: trigger,
        })
      }
      scheduleRestartPoll()
      return { restarted: false, deferred: true, reason }
    })().finally(() => {
      restartCheckInFlight = null
    })
    restartCheckInFlight = run
    return run
  }

  const checkForUpdates = ({ manual = false } = {}) => {
    if (!resolveBooleanOption(isPackaged)) {
      if (manual) emit({ type: 'none' })
      return Promise.resolve(null)
    }
    if (!isActive()) return Promise.resolve(null)
    if (updateDownloaded) return Promise.resolve(pendingUpdate)
    if (pendingUpdate) return Promise.resolve(pendingUpdate)
    if (checkInFlight) return checkInFlight
    clearCheckRetry()
    const run = (async () => {
      await Promise.resolve()
      try {
        await autoUpdater.checkForUpdates()
        checkFailures = 0
        clearCheckRetry()
        return pendingUpdate
      } catch (error) {
        if (!isActive()) return pendingUpdate
        const message = errorMessage(error)
        lastError = message
        checkFailures += 1
        logWarning('[desktop] update check failed', message)
        if (manual) emit({ type: 'error', message, willRetry: true })
        scheduleCheckRetry()
        return pendingUpdate
      } finally {
        checkInFlight = null
      }
    })()
    checkInFlight = run
    return run
  }

  const downloadNow = async ({ manual = true } = {}) => {
    if (!resolveBooleanOption(isPackaged)) {
      throw new Error('开发模式不支持自动更新')
    }
    if (updateDownloaded) return { ok: true, downloaded: true }
    if (!pendingUpdate) {
      await checkForUpdates({ manual })
    }
    if (updateDownloaded) return { ok: true, downloaded: true }
    if (!pendingUpdate) return { ok: false, reason: 'no-update' }
    if (downloadInFlight) {
      const activeDownload = await downloadInFlight
      if (manual && !activeDownload?.ok && !updateDownloaded) {
        throw new Error(activeDownload?.error || 'update download failed')
      }
      return activeDownload
    }
    clearDownloadRetry()
    downloadFailures = 0
    const result = await startDownload({ manual })
    if (manual && !result?.ok && !updateDownloaded) {
      throw new Error(result?.error || 'update download failed')
    }
    return result
  }

  const requestRestart = async ({ trigger = 'command' } = {}) => {
    if (!resolveBooleanOption(isPackaged)) return { restarted: false, reason: 'not-packaged' }
    if (stopped || quitting) return { restarted: false, reason: 'quitting' }
    if (!updateDownloaded) return { restarted: false, reason: 'no-update' }
    return evaluateRestart(trigger)
  }

  const start = () => {
    if (!resolveBooleanOption(isPackaged) || started || stopped) return
    configure()
    started = true
    initialTimer = timers.setTimeout(() => {
      initialTimer = null
      if (!isActive()) return
      void checkForUpdates({ manual: false })
    }, initialCheckDelayMs)
    intervalTimer = timers.setInterval(() => {
      if (!isActive()) return
      void checkForUpdates({ manual: false })
    }, checkIntervalMs)
  }

  const stop = () => {
    stopped = true
    quitting = true
    clearAllTimers()
  }

  const getPendingUpdate = () => {
    if (!pendingUpdate) return null
    return {
      ...pendingUpdate,
      ...(updateDownloaded ? { downloaded: true } : {}),
      ...(updateDownloaded && restartDeferred
        ? {
            restartDeferred: {
              reason: restartDeferred.reason,
              running: restartDeferred.running,
              queued: restartDeferred.queued,
            },
          }
        : {}),
    }
  }

  configure()

  return {
    configure,
    start,
    stop,
    checkForUpdates,
    downloadNow,
    requestRestart,
    getPendingUpdate,
    hasDownloadedUpdate: () => updateDownloaded,
    getState: () => ({
      started,
      stopped,
      pendingUpdate: getPendingUpdate(),
      updateDownloaded,
      downloadedVersion,
      restartDeferred: restartDeferred ? { ...restartDeferred } : null,
      checkFailures,
      downloadFailures,
      lastError,
    }),
  }
}
