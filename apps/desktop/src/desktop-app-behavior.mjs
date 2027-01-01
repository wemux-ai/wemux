// [INPUT]: Device-local app-behavior settings, local worker /api/status activity, quit intents, login-page URL, local-node stop/start verification results, and renderer IPC authorization metadata.
// [OUTPUT]: Three-state local task classification (idle/busy/unknown), quit-time idle shortcuts when logged out or the local worker is not running, exit protection and wait-for-tasks draining decisions, always-available force-quit prompt choices, truthful control-plane/runtime/desired local-node state (running / stopped / not_running / not_installed / start_failed; 'unknown' reserved for an unverified requested stop) with verified-only sticky stop, session-scope isolation, trusted-local-main-frame settings authorization, and a window-mode-independent tray cancel/retry action while a wait is active or its intake pause is still pending.
// [POS]: Pure Electron-free desktop behavior policy module; consumed by main.mjs for window/quit/node lifecycle and covered by node:test.
// [PROTOCOL]: Update this header when policy or exports change, then check apps/desktop/AGENTS.md.

import {
  idleQuitActivity,
  shouldBypassExitProtection,
} from './desktop-quit-guard.mjs'

export {
  buildExitProtectionDialog,
  isDesktopLoggedOutUrl,
  resolveExitPromptChoice,
  shouldBypassExitProtection,
} from './desktop-quit-guard.mjs'

export const APP_BEHAVIOR_STATE_VERSION = 2
export const EXIT_PROTECTION_MODES = Object.freeze(['busy', 'always', 'never'])
export const LOCAL_NODE_RUNTIME_STATES = Object.freeze(['running', 'stopped', 'not_running', 'not_installed', 'start_failed', 'unknown'])
export const CONTROL_PLANE_CONNECTION_STATES = Object.freeze(['connected', 'disconnected', 'unpaired', 'unknown'])
export const EXIT_PROMPT_DOUBLE_PRESS_MS = 2_000
export const APP_BEHAVIOR_COMMANDS = Object.freeze([
  'app_behavior_get',
  'app_behavior_set',
  'app_behavior_cancel_wait',
  'local_node_status',
  'local_node_stop',
  'local_node_start',
])

const SETTING_KEYS = Object.freeze(['exitProtection', 'keepLocalNodeRunningAfterExit'])

export const defaultAppBehaviorSettings = () => Object.freeze({
  exitProtection: 'busy',
  keepLocalNodeRunningAfterExit: false,
})

export const normalizeAppBehaviorSettings = (value) => {
  const defaults = defaultAppBehaviorSettings()
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...defaults }
  }
  const exitProtection = EXIT_PROTECTION_MODES.includes(value.exitProtection)
    ? value.exitProtection
    : defaults.exitProtection
  return {
    exitProtection,
    keepLocalNodeRunningAfterExit: typeof value.keepLocalNodeRunningAfterExit === 'boolean'
      ? value.keepLocalNodeRunningAfterExit
      : defaults.keepLocalNodeRunningAfterExit,
  }
}

export const validateAppBehaviorPatch = (patch) => {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, error: 'invalid_patch' }
  }
  const keys = Object.keys(patch)
  const unknownFields = keys.filter((key) => !SETTING_KEYS.includes(key))
  if (unknownFields.length > 0) {
    return { ok: false, error: 'unknown_fields', fields: unknownFields }
  }
  if ('exitProtection' in patch && !EXIT_PROTECTION_MODES.includes(patch.exitProtection)) {
    return { ok: false, error: 'invalid_exit_protection' }
  }
  if ('keepLocalNodeRunningAfterExit' in patch && typeof patch.keepLocalNodeRunningAfterExit !== 'boolean') {
    return { ok: false, error: 'invalid_keep_local_node_running_after_exit' }
  }
  const sanitized = {}
  if ('exitProtection' in patch) sanitized.exitProtection = patch.exitProtection
  if ('keepLocalNodeRunningAfterExit' in patch) sanitized.keepLocalNodeRunningAfterExit = patch.keepLocalNodeRunningAfterExit
  return { ok: true, patch: sanitized }
}

const uniqueTaskIds = (value) => [...new Set(
  (Array.isArray(value) ? value : [])
    .filter((entry) => typeof entry === 'string' && entry.trim())
    .map((entry) => entry.trim().slice(0, 128)),
)]

/**
 * Classify local Agent activity as idle / busy / unknown.
 * Accepts either a raw worker `/api/status` payload ({ runtime }) or a
 * normalized activity object ({ state, running, queued, runningTaskIds, queuedTaskIds }).
 */
export const classifyLocalTaskActivity = (activity) => {
  const unknown = (reason) => ({
    state: 'unknown',
    runningTaskIds: [],
    queuedTaskIds: [],
    running: 0,
    queued: 0,
    taskCount: 0,
    reason,
  })
  if (!activity || typeof activity !== 'object' || Array.isArray(activity)) {
    return unknown('invalid_activity')
  }

  if (typeof activity.state === 'string') {
    const runningTaskIds = uniqueTaskIds(activity.runningTaskIds)
    const queuedTaskIds = uniqueTaskIds(activity.queuedTaskIds)
    const running = Math.max(runningTaskIds.length, Number.isFinite(Number(activity.running)) ? Math.max(0, Math.floor(Number(activity.running))) : 0)
    const queued = Math.max(queuedTaskIds.length, Number.isFinite(Number(activity.queued)) ? Math.max(0, Math.floor(Number(activity.queued))) : 0)
    const taskCount = Math.max(running + queued, runningTaskIds.length + queuedTaskIds.length)
    if (running > 0 || queued > 0 || activity.state === 'busy') {
      return {
        state: 'busy',
        runningTaskIds,
        queuedTaskIds,
        running,
        queued,
        taskCount: Math.max(taskCount, 1),
        reason: activity.reason ?? 'reported_busy',
      }
    }
    if (activity.state === 'idle') {
      return {
        state: 'idle',
        runningTaskIds: [],
        queuedTaskIds: [],
        running: 0,
        queued: 0,
        taskCount: 0,
        reason: activity.reason ?? 'reported_idle',
      }
    }
    return unknown(activity.reason ?? 'reported_unknown')
  }

  const runtime = activity.runtime
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) {
    return unknown('missing_runtime')
  }
  const runningTaskIds = arrayOrNull(runtime.runningTaskIds)
  const queuedTaskIds = arrayOrNull(runtime.queuedTaskIds)
  if (!runningTaskIds || !queuedTaskIds) {
    return unknown('missing_task_lists')
  }
  const normalizedRunning = uniqueTaskIds(runningTaskIds)
  const normalizedQueued = uniqueTaskIds(queuedTaskIds)
  const running = normalizedRunning.length
  const queued = normalizedQueued.length
  if (running > 0 || queued > 0) {
    return {
      state: 'busy',
      runningTaskIds: normalizedRunning,
      queuedTaskIds: normalizedQueued,
      running,
      queued,
      taskCount: running + queued,
      reason: 'local_tasks_active',
    }
  }
  const daemonMode = typeof runtime.daemonMode === 'string' ? runtime.daemonMode : ''
  if (['running', 'idle', 'unpaired'].includes(daemonMode)) {
    return {
      state: 'idle',
      runningTaskIds: [],
      queuedTaskIds: [],
      running: 0,
      queued: 0,
      taskCount: 0,
      reason: `daemon_${daemonMode}`,
    }
  }
  return unknown(daemonMode === 'starting' ? 'worker_starting' : 'worker_not_ready')
}

const arrayOrNull = (value) => (Array.isArray(value) ? value : null)

const affectedTasksOf = (classified) => [
  ...classified.runningTaskIds.map((id) => ({ id, state: 'running' })),
  ...classified.queuedTaskIds
    .filter((id) => !classified.runningTaskIds.includes(id))
    .map((id) => ({ id, state: 'queued' })),
]

/**
 * Quit-time activity: a logged-out shell or a local worker that is not running
 * cannot have in-flight local tasks, so treat those as idle instead of unknown.
 * A running worker whose status is unreachable stays unknown and still prompts.
 */
export const resolveActivityForQuit = ({
  activity,
  workerRunning,
  loggedIn,
  stoppedByUser = false,
} = {}) => {
  if (loggedIn === false) return idleQuitActivity('not_logged_in')
  if (workerRunning === false) {
    return idleQuitActivity(stoppedByUser ? 'stopped_by_user' : 'worker_not_running')
  }
  return classifyLocalTaskActivity(activity)
}

/**
 * Decide whether the current activity must be protected on quit.
 * - busy (default): protect only when local tasks are running/queued or a running worker's state is unknown.
 * - always: always require confirmation, including when idle.
 * - never: never protect.
 * Logged-out shells and a local worker that is not running never intercept quit.
 */
export const evaluateExitProtection = ({
  settings,
  activity,
  workerRunning,
  loggedIn,
  stoppedByUser,
} = {}) => {
  const normalizedSettings = normalizeAppBehaviorSettings(settings)
  const classified = resolveActivityForQuit({ activity, workerRunning, loggedIn, stoppedByUser })
  const tasks = affectedTasksOf(classified)
  const base = {
    mode: normalizedSettings.exitProtection,
    state: classified.state,
    taskCount: Math.max(classified.taskCount, tasks.length),
    tasks,
  }
  if (normalizedSettings.exitProtection === 'never') {
    return { ...base, protected: false, reason: 'protection_never' }
  }
  if (shouldBypassExitProtection({ loggedIn, workerRunning })) {
    return { ...base, protected: false, reason: classified.reason }
  }
  if (classified.state === 'idle') {
    if (normalizedSettings.exitProtection === 'always') {
      return { ...base, protected: true, reason: 'always_confirm_idle' }
    }
    return { ...base, protected: false, reason: classified.reason === 'reported_idle' ? 'idle' : (classified.reason ?? 'idle') }
  }
  return {
    ...base,
    protected: true,
    reason: classified.state === 'busy' ? 'local_tasks_active' : 'local_tasks_unknown',
  }
}

export const parseAppBehaviorState = (raw) => {
  let value = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      value = null
    }
  }
  const settings = normalizeAppBehaviorSettings(value?.settings)
  // Older builds persisted `stopped` after a control-plane-only disconnect.
  // Only accept a persisted stop when it carries explicit stop verification.
  const localNodeDesiredState = value?.localNodeDesiredState === 'stopped' && value?.localNodeStopVerified === true
    ? 'stopped'
    : 'running'
  return { settings, localNodeDesiredState }
}

export const serializeAppBehaviorState = ({ settings, localNodeDesiredState, localNodeStopVerified } = {}) => {
  const stopped = localNodeDesiredState === 'stopped' && localNodeStopVerified === true
  return JSON.stringify({
    version: APP_BEHAVIOR_STATE_VERSION,
    settings: normalizeAppBehaviorSettings(settings),
    localNodeDesiredState: stopped ? 'stopped' : 'running',
    localNodeStopVerified: stopped,
  }, null, 2)
}

export const normalizeControlPlaneConnection = (value) => (
  CONTROL_PLANE_CONNECTION_STATES.includes(value) ? value : 'unknown'
)

/**
 * When the user wants the local node running but it is not running, report
 * why: not installed, a start failure, or simply not running. 'unknown' is
 * reserved for an unverified manual stop, never for the desired-running path.
 */
export const resolveLocalNodeOfflineRuntimeState = ({ reason, installed } = {}) => {
  if (reason === 'not_installed' || installed === false) return 'not_installed'
  if (reason === 'start_failed') return 'start_failed'
  return 'not_running'
}

export const authorizeAppBehaviorCommand = ({
  command,
  mode,
  senderIsMainWindow = false,
  senderIsMainFrame = false,
  senderOrigin,
  trustedOrigin,
} = {}) => {
  if (!APP_BEHAVIOR_COMMANDS.includes(command)) {
    return { allowed: false, reason: 'unsupported_command' }
  }
  if (mode !== 'local') {
    return { allowed: false, reason: 'local_mode_required' }
  }
  if (!senderIsMainWindow) {
    return { allowed: false, reason: 'sender_not_main_window' }
  }
  if (!senderIsMainFrame) {
    return { allowed: false, reason: 'sender_not_main_frame' }
  }
  if (!trustedOrigin || !senderOrigin || senderOrigin !== trustedOrigin) {
    return { allowed: false, reason: 'untrusted_origin' }
  }
  return { allowed: true, reason: 'trusted_local_main_frame' }
}

/**
 * Tray entry for exit-wait recovery. Independent of window mode so a remote
 * frontend (which has no local IPC bridge) still gets a reachable cancel/retry
 * action from the main-process tray.
 */
export const resolveExitWaitTrayAction = ({ draining = false, intakePausePending = false } = {}) => {
  if (draining) {
    return { action: 'cancel', label: '取消等待退出并恢复接单' }
  }
  if (intakePausePending) {
    return { action: 'retry_resume', label: '重试恢复本机节点接单' }
  }
  return null
}

/**
 * Stateful, Electron-free coordinator for app-behavior behavior. All transient
 * quit/drain state is scoped to a session epoch; switching server/account scope
 * or logging out bumps the epoch so late async results from the old session are
 * ignored. Device-local settings and manual node stop survive scope switches.
 */
export const createAppBehaviorController = (initial = {}) => {
  const restored = parseAppBehaviorState(initial.state ?? initial)
  let settings = restored.settings
  let localNodeDesiredState = restored.localNodeDesiredState
  let localNodeStopVerified = restored.localNodeDesiredState === 'stopped'
  let scope = {
    key: typeof initial.scopeKey === 'string' && initial.scopeKey ? initial.scopeKey : 'local',
    epoch: Number.isInteger(initial.epoch) ? initial.epoch : 0,
  }
  let draining = false
  let lastProtectedQuitAtMs = null
  let lastActivity = classifyLocalTaskActivity(null)
  let localNodeObservation = {
    runtimeState: localNodeStopVerified ? 'stopped' : 'unknown',
    controlPlaneConnection: localNodeStopVerified ? 'disconnected' : 'unknown',
    reason: localNodeStopVerified ? 'stopped_verified' : null,
    checkedAtMs: null,
  }
  let lastStopOutcome = null

  const persistSnapshot = () => ({
    settings: { ...settings },
    localNodeDesiredState: localNodeDesiredState === 'stopped' && localNodeStopVerified ? 'stopped' : 'running',
    localNodeStopVerified: localNodeDesiredState === 'stopped' && localNodeStopVerified,
  })

  const stoppedByUser = () => (
    localNodeDesiredState === 'stopped'
    && localNodeStopVerified
    && localNodeObservation.runtimeState === 'stopped'
  )

  const getSnapshot = () => ({
    settings: { ...settings },
    localNodeDesiredState: localNodeDesiredState === 'stopped' && localNodeStopVerified ? 'stopped' : 'running',
    stoppedByUser: stoppedByUser(),
    localNodeRuntimeState: localNodeObservation.runtimeState,
    controlPlaneConnection: localNodeObservation.controlPlaneConnection,
    localNodeReason: localNodeObservation.reason,
    localNodeCheckedAtMs: localNodeObservation.checkedAtMs,
    lastStopOutcome: lastStopOutcome ? { ...lastStopOutcome } : null,
    draining,
    scopeKey: scope.key,
    epoch: scope.epoch,
    lastActivity: { ...lastActivity },
  })

  const updateSettings = (patch, auth = {}) => {
    const authorization = authorizeAppBehaviorCommand({ command: 'app_behavior_set', ...auth })
    if (!authorization.allowed) {
      return { ok: false, error: 'unauthorized', reason: authorization.reason }
    }
    const validation = validateAppBehaviorPatch(patch)
    if (!validation.ok) {
      return { ok: false, error: validation.error, fields: validation.fields }
    }
    settings = normalizeAppBehaviorSettings({ ...settings, ...validation.patch })
    return { ok: true, settings: { ...settings } }
  }

  const setScope = (key) => {
    scope = {
      key: typeof key === 'string' && key ? key.slice(0, 256) : 'local',
      epoch: scope.epoch + 1,
    }
    draining = false
    lastProtectedQuitAtMs = null
    return { ...scope }
  }

  const isCurrentEpoch = (epoch) => epoch === scope.epoch

  const observeActivity = (epoch, activity) => {
    if (!isCurrentEpoch(epoch)) {
      return { applied: false, reason: 'stale_session', epoch: scope.epoch }
    }
    lastActivity = classifyLocalTaskActivity(activity)
    return { applied: true, activity: { ...lastActivity } }
  }

  const resolveActivity = (activity) => classifyLocalTaskActivity(activity ?? lastActivity)

  const resolveQuitActivity = (activity, context = {}) => resolveActivityForQuit({
    activity: activity ?? lastActivity,
    workerRunning: context.workerRunning,
    loggedIn: context.loggedIn,
    stoppedByUser: context.stoppedByUser,
  })

  const observeLocalNode = ({
    workerRunning,
    controlPlaneConnection,
    reason,
    installed,
    nowMs = Date.now(),
    epoch,
  } = {}) => {
    if (epoch !== undefined && !isCurrentEpoch(epoch)) {
      return { applied: false, reason: 'stale_session', epoch: scope.epoch }
    }
    const connection = normalizeControlPlaneConnection(controlPlaneConnection)
    if (workerRunning === true) {
      // An actually running worker invalidates a persisted "stopped" claim.
      localNodeDesiredState = 'running'
      localNodeStopVerified = false
      localNodeObservation = {
        runtimeState: 'running',
        controlPlaneConnection: connection,
        reason: reason || 'worker_running',
        checkedAtMs: nowMs,
      }
    } else if (localNodeDesiredState === 'stopped' && localNodeStopVerified) {
      localNodeObservation = {
        runtimeState: 'stopped',
        controlPlaneConnection: connection === 'unknown' ? 'disconnected' : connection,
        reason: reason || 'stopped_verified',
        checkedAtMs: nowMs,
      }
    } else {
      // Desired running but not running: say so truthfully (not installed /
      // start failed / not running) instead of the stop-unconfirmed bucket.
      // "无法确认是否已停止" only belongs to a requested stop that is unverified.
      const runtimeState = resolveLocalNodeOfflineRuntimeState({ reason, installed })
      localNodeObservation = {
        runtimeState,
        controlPlaneConnection: connection,
        reason: runtimeState === 'not_installed'
          ? 'not_installed'
          : runtimeState === 'start_failed'
            ? 'start_failed'
            : 'worker_not_running',
        checkedAtMs: nowMs,
      }
    }
    return { applied: true, ...localNodeObservation, stoppedByUser: stoppedByUser() }
  }

  const evaluateQuit = ({
    activity,
    nowMs = Date.now(),
    isMac = false,
    forceQuit = false,
    epoch,
    workerRunning,
    loggedIn,
    stoppedByUser,
  } = {}) => {
    if (epoch !== undefined && !isCurrentEpoch(epoch)) {
      return { decision: 'prompt', reason: 'stale_session', staleSession: true }
    }
    const quitContext = { workerRunning, loggedIn, stoppedByUser }
    const classified = resolveQuitActivity(activity, quitContext)
    lastActivity = classified
    const protection = evaluateExitProtection({ settings, activity: classified, ...quitContext })
    const affectedTasks = affectedTasksOf(classified)
    const bypassProtection = shouldBypassExitProtection(quitContext)

    if (draining) {
      if (classified.state === 'idle' || bypassProtection) {
        draining = false
        return { decision: 'allow', reason: bypassProtection ? classified.reason : 'tasks_drained', state: 'idle', taskCount: 0, tasks: [], protection }
      }
      if (forceQuit) {
        draining = false
        lastProtectedQuitAtMs = null
        return { decision: 'allow', reason: 'forced_confirmation', state: classified.state, taskCount: protection.taskCount, tasks: protection.tasks, protection }
      }
      return {
        decision: 'wait',
        reason: 'waiting_for_tasks',
        state: classified.state,
        taskCount: Math.max(classified.taskCount, affectedTasks.length),
        tasks: affectedTasks,
        protection,
      }
    }
    if (!protection.protected) {
      return { decision: 'allow', reason: protection.reason, state: classified.state, taskCount: protection.taskCount, tasks: protection.tasks, protection }
    }
    if (forceQuit) {
      lastProtectedQuitAtMs = null
      return { decision: 'allow', reason: 'forced_confirmation', state: classified.state, taskCount: protection.taskCount, tasks: protection.tasks, protection }
    }
    if (isMac && lastProtectedQuitAtMs !== null && nowMs >= lastProtectedQuitAtMs && nowMs - lastProtectedQuitAtMs <= EXIT_PROMPT_DOUBLE_PRESS_MS) {
      lastProtectedQuitAtMs = null
      return { decision: 'allow', reason: 'double_quit_confirmed', state: classified.state, taskCount: protection.taskCount, tasks: protection.tasks, protection }
    }
    lastProtectedQuitAtMs = nowMs
    return {
      decision: 'prompt',
      reason: protection.reason,
      state: classified.state,
      taskCount: protection.taskCount,
      tasks: protection.tasks,
      protection,
      doublePressWindowMs: EXIT_PROMPT_DOUBLE_PRESS_MS,
    }
  }

  const chooseExitOption = (choice, { activity, nowMs = Date.now(), workerRunning, loggedIn, stoppedByUser } = {}) => {
    if (choice === 'cancel') {
      draining = false
      lastProtectedQuitAtMs = null
      return { action: 'stay' }
    }
    if (choice === 'quit') {
      draining = false
      lastProtectedQuitAtMs = null
      return { action: 'quit', forced: true }
    }
    if (choice === 'wait') {
      const classified = resolveQuitActivity(activity, { workerRunning, loggedIn, stoppedByUser })
      const tasks = affectedTasksOf(classified)
      if (classified.state === 'idle' || shouldBypassExitProtection({ workerRunning, loggedIn })) {
        draining = false
        return { action: 'quit', forced: false, state: 'idle', taskCount: 0, tasks: [] }
      }
      draining = true
      lastProtectedQuitAtMs = null
      return {
        action: 'drain',
        draining: true,
        stopAcceptingTasks: true,
        state: classified.state,
        taskCount: Math.max(classified.taskCount, tasks.length),
        tasks,
        startedAtMs: nowMs,
      }
    }
    return { action: 'stay', error: 'invalid_choice' }
  }

  const tickDrain = ({ activity, workerRunning, loggedIn, stoppedByUser } = {}) => {
    if (!draining) return { action: 'idle' }
    const classified = resolveQuitActivity(activity, { workerRunning, loggedIn, stoppedByUser })
    const tasks = affectedTasksOf(classified)
    if (classified.state === 'idle' || shouldBypassExitProtection({ workerRunning, loggedIn })) {
      draining = false
      return { action: 'quit', state: 'idle', taskCount: 0, tasks: [] }
    }
    return {
      action: 'wait',
      state: classified.state,
      taskCount: Math.max(classified.taskCount, tasks.length),
      tasks,
    }
  }

  const clearDrain = () => {
    draining = false
    return { draining }
  }

  // Cancel only the temporary exit-wait state. Device-local settings and a
  // verified manual stop stay untouched; main.mjs restores this wait's intake.
  const cancelWait = () => {
    const wasDraining = draining
    draining = false
    lastProtectedQuitAtMs = null
    return {
      ok: true,
      canceled: wasDraining,
      draining,
      localNodeDesiredState,
      stoppedByUser: stoppedByUser(),
    }
  }

  // Preflight only: busy/unknown activity refuses stop and never mutates the
  // persisted desired state. Call confirmLocalNodeStop after real stop
  // verification succeeds.
  const stopLocalNode = ({ activity, epoch } = {}) => {
    if (epoch !== undefined && !isCurrentEpoch(epoch)) {
      return { ok: false, reason: 'stale_session', staleSession: true }
    }
    const classified = resolveActivity(activity)
    lastActivity = classified
    const tasks = affectedTasksOf(classified)
    if (classified.state === 'busy') {
      return {
        ok: false,
        reason: 'tasks_active',
        state: 'busy',
        taskCount: Math.max(classified.taskCount, tasks.length),
        tasks,
      }
    }
    if (classified.state === 'unknown') {
      return { ok: false, reason: 'activity_unknown', state: 'unknown', taskCount: 0, tasks: [] }
    }
    return { ok: true, action: 'stop_local_node', desiredState: 'stopped', state: 'idle' }
  }

  const confirmLocalNodeStop = ({
    verified,
    workerRunning,
    processRunning,
    autoReviveSuppressed,
    controlPlaneDisconnected = false,
    strategy = null,
    serviceName = null,
    reason,
    epoch,
    nowMs = Date.now(),
  } = {}) => {
    if (epoch !== undefined && !isCurrentEpoch(epoch)) {
      return { ok: false, stopped: false, reason: 'stale_session', staleSession: true }
    }
    const verifiedStop = verified === true
      && workerRunning === false
      && processRunning === false
      && autoReviveSuppressed === true
    if (verifiedStop) {
      localNodeDesiredState = 'stopped'
      localNodeStopVerified = true
      localNodeObservation = {
        runtimeState: 'stopped',
        controlPlaneConnection: 'disconnected',
        reason: 'stopped_verified',
        checkedAtMs: nowMs,
      }
      lastStopOutcome = {
        stopped: true,
        verified: true,
        strategy,
        serviceName,
        controlPlaneDisconnected: Boolean(controlPlaneDisconnected),
        reason: 'stopped_verified',
        attemptedAtMs: nowMs,
      }
      return {
        ok: true,
        stopped: true,
        verified: true,
        action: 'stop_verified',
        desiredState: 'stopped',
        reason: 'stopped_verified',
        localNodeRuntimeState: 'stopped',
        controlPlaneConnection: 'disconnected',
      }
    }

    const failureReason = reason || 'stop_unverified'
    if (workerRunning === true) {
      localNodeDesiredState = 'running'
      localNodeStopVerified = false
    }
    const runtimeState = workerRunning === true
      ? 'running'
      : (localNodeDesiredState === 'stopped' && localNodeStopVerified ? 'stopped' : 'not_running')
    const connection = controlPlaneDisconnected ? 'disconnected' : 'unknown'
    localNodeObservation = {
      runtimeState,
      controlPlaneConnection: connection,
      reason: failureReason,
      checkedAtMs: nowMs,
    }
    lastStopOutcome = {
      stopped: false,
      verified: false,
      strategy,
      serviceName,
      controlPlaneDisconnected: Boolean(controlPlaneDisconnected),
      reason: failureReason,
      attemptedAtMs: nowMs,
    }
    return {
      ok: false,
      stopped: false,
      verified: false,
      action: 'stop_unverified',
      desiredState: localNodeDesiredState === 'stopped' && localNodeStopVerified ? 'stopped' : 'running',
      reason: failureReason,
      localNodeRuntimeState: runtimeState,
      controlPlaneConnection: connection,
    }
  }

  // Preflight only: explicit start does not clear a confirmed manual stop until
  // main verifies the worker is running and (when paired) connected.
  const startLocalNode = () => ({
    ok: true,
    action: 'start_local_node',
    desiredState: 'running',
  })

  const confirmLocalNodeStart = ({
    verified,
    workerRunning,
    controlPlaneConnection,
    paired = false,
    connectOk = false,
    strategy = null,
    reason,
    epoch,
    nowMs = Date.now(),
  } = {}) => {
    if (epoch !== undefined && !isCurrentEpoch(epoch)) {
      return { ok: false, started: false, reason: 'stale_session', staleSession: true }
    }
    const connection = normalizeControlPlaneConnection(controlPlaneConnection)
    const started = verified === true
      && workerRunning === true
      && (paired !== true || (connectOk === true && connection !== 'disconnected'))
    if (started) {
      localNodeDesiredState = 'running'
      localNodeStopVerified = false
      lastStopOutcome = null
      localNodeObservation = {
        runtimeState: 'running',
        controlPlaneConnection: connection,
        reason: connection === 'connected' || connection === 'unpaired' ? 'started_verified' : 'worker_running',
        checkedAtMs: nowMs,
      }
      return {
        ok: true,
        started: true,
        action: 'start_verified',
        desiredState: 'running',
        reason: 'started_verified',
        localNodeRuntimeState: 'running',
        controlPlaneConnection: connection,
      }
    }

    const failureReason = reason || 'start_unverified'
    const remainsVerifiedStopped = workerRunning === false
      && localNodeDesiredState === 'stopped'
      && localNodeStopVerified
    if (workerRunning === true) {
      localNodeDesiredState = 'running'
      localNodeStopVerified = false
    }
    localNodeObservation = {
      runtimeState: workerRunning === true
        ? 'running'
        : (remainsVerifiedStopped
          ? 'stopped'
          : (failureReason === 'not_installed' ? 'not_installed' : 'start_failed')),
      controlPlaneConnection: connection,
      reason: failureReason,
      checkedAtMs: nowMs,
    }
    return {
      ok: false,
      started: false,
      action: 'start_unverified',
      desiredState: localNodeDesiredState === 'stopped' && localNodeStopVerified ? 'stopped' : 'running',
      reason: failureReason,
      localNodeRuntimeState: localNodeObservation.runtimeState,
      controlPlaneConnection: connection,
    }
  }

  const recordLocalNodeStartFailure = (options = {}) => confirmLocalNodeStart({ ...options, verified: false })

  const planLocalNodeStart = ({
    isQuitting = false,
    appMode = 'local',
    scopeKey,
    epoch,
  } = {}) => {
    if (epoch !== undefined && !isCurrentEpoch(epoch)) {
      return { action: 'skip', reason: 'stale_session' }
    }
    if (localNodeDesiredState === 'stopped' && localNodeStopVerified) {
      return { action: 'skip', reason: 'stopped_by_user' }
    }
    if (isQuitting && !settings.keepLocalNodeRunningAfterExit) {
      return { action: 'skip', reason: 'exit_stops_local_node' }
    }
    if (draining) {
      return { action: 'skip', reason: 'draining_exit_protection' }
    }
    if (scopeKey !== undefined && scopeKey !== scope.key) {
      return { action: 'skip', reason: 'scope_mismatch' }
    }
    if (appMode !== 'local' && appMode !== 'remote') {
      return { action: 'skip', reason: 'invalid_app_mode' }
    }
    return { action: 'start', reason: 'allowed' }
  }

  const shouldStopLocalNodeOnExit = () => (
    settings.keepLocalNodeRunningAfterExit !== true
    && !(localNodeDesiredState === 'stopped' && localNodeStopVerified)
  )

  return {
    getSnapshot,
    persistSnapshot,
    updateSettings,
    setScope,
    isCurrentEpoch,
    observeActivity,
    observeLocalNode,
    evaluateQuit,
    chooseExitOption,
    tickDrain,
    clearDrain,
    cancelWait,
    stopLocalNode,
    confirmLocalNodeStop,
    startLocalNode,
    confirmLocalNodeStart,
    recordLocalNodeStartFailure,
    planLocalNodeStart,
    shouldStopLocalNodeOnExit,
    shouldDisconnectLocalNodeOnExit: shouldStopLocalNodeOnExit,
  }
}
