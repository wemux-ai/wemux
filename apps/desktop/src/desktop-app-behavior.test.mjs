import assert from 'node:assert/strict'
import test from 'node:test'
import {
  EXIT_PROMPT_DOUBLE_PRESS_MS,
  LOCAL_NODE_RUNTIME_STATES,
  authorizeAppBehaviorCommand,
  classifyLocalTaskActivity,
  createAppBehaviorController,
  defaultAppBehaviorSettings,
  evaluateExitProtection,
  normalizeAppBehaviorSettings,
  parseAppBehaviorState,
  resolveExitWaitTrayAction,
  resolveLocalNodeOfflineRuntimeState,
  serializeAppBehaviorState,
  validateAppBehaviorPatch,
} from './desktop-app-behavior.mjs'

const trustedAuth = {
  mode: 'local',
  senderIsMainWindow: true,
  senderIsMainFrame: true,
  senderOrigin: 'wemux-app://local',
  trustedOrigin: 'wemux-app://local',
}

const idle = { state: 'idle', running: 0, queued: 0, reason: 'daemon_running' }
const busy = {
  state: 'busy',
  running: 1,
  queued: 1,
  runningTaskIds: ['task-run'],
  queuedTaskIds: ['task-queue'],
}
const unknown = { state: 'unknown', running: 0, queued: 0, reason: 'worker_unreachable' }

test('默认设置：仅本机有任务时保护退出，退出后不默认保留本机节点', () => {
  assert.deepEqual(defaultAppBehaviorSettings(), {
    exitProtection: 'busy',
    keepLocalNodeRunningAfterExit: false,
  })
  assert.deepEqual(normalizeAppBehaviorSettings(null), defaultAppBehaviorSettings())
  assert.deepEqual(normalizeAppBehaviorSettings({ exitProtection: 'bad', keepLocalNodeRunningAfterExit: 'yes' }), defaultAppBehaviorSettings())
  assert.deepEqual(normalizeAppBehaviorSettings({ exitProtection: 'always', keepLocalNodeRunningAfterExit: true, extra: 1 }), {
    exitProtection: 'always',
    keepLocalNodeRunningAfterExit: true,
  })
})

test('本机任务三态：区分空闲、忙碌（含任务 ID）与保守未知', () => {
  assert.equal(classifyLocalTaskActivity({ runtime: { daemonMode: 'running', runningTaskIds: [], queuedTaskIds: [] } }).state, 'idle')
  assert.equal(classifyLocalTaskActivity({ runtime: { daemonMode: 'unpaired', runningTaskIds: [], queuedTaskIds: [] } }).state, 'idle')
  const busyRaw = classifyLocalTaskActivity({
    runtime: { daemonMode: 'running', runningTaskIds: ['run-1', 'run-1'], queuedTaskIds: ['queue-1'] },
  })
  assert.equal(busyRaw.state, 'busy')
  assert.deepEqual(busyRaw.runningTaskIds, ['run-1'])
  assert.deepEqual(busyRaw.queuedTaskIds, ['queue-1'])
  assert.equal(busyRaw.taskCount, 2)
  assert.equal(classifyLocalTaskActivity({ runtime: { daemonMode: 'starting', runningTaskIds: [], queuedTaskIds: [] } }).state, 'unknown')
  assert.equal(classifyLocalTaskActivity({ runtime: { daemonMode: 'running', runningTaskIds: null, queuedTaskIds: [] } }).state, 'unknown')
  assert.equal(classifyLocalTaskActivity({ runtime: null }).state, 'unknown')
  assert.equal(classifyLocalTaskActivity(null).state, 'unknown')
  assert.equal(classifyLocalTaskActivity({ state: 'busy', running: 2, queued: 0 }).state, 'busy')
  assert.equal(classifyLocalTaskActivity({ state: 'something-else' }).state, 'unknown')
})

test('退出保护矩阵：busy/always/never × idle/busy/unknown', () => {
  const cases = [
    ['busy', 'idle', false],
    ['busy', 'busy', true],
    ['busy', 'unknown', true],
    ['always', 'idle', true],
    ['always', 'busy', true],
    ['always', 'unknown', true],
    ['never', 'idle', false],
    ['never', 'busy', false],
    ['never', 'unknown', false],
  ]
  for (const [exitProtection, state, expected] of cases) {
    const result = evaluateExitProtection({
      settings: { exitProtection },
      activity: state === 'idle' ? idle : state === 'busy' ? busy : unknown,
    })
    assert.equal(result.protected, expected, `${exitProtection} + ${state}`)
    assert.equal(result.state, state)
  }
  const busyResult = evaluateExitProtection({ settings: { exitProtection: 'busy' }, activity: busy })
  assert.equal(busyResult.taskCount, 2)
  assert.deepEqual(busyResult.tasks, [
    { id: 'task-run', state: 'running' },
    { id: 'task-queue', state: 'queued' },
  ])
})

test('退出保护：空闲不拦、忙碌先提示，取消留在应用，等待则停接新任务并等在途结束', () => {
  const controller = createAppBehaviorController()
  assert.equal(controller.evaluateQuit({ activity: idle, nowMs: 1000 }).decision, 'allow')

  const prompt = controller.evaluateQuit({ activity: busy, nowMs: 2000 })
  assert.equal(prompt.decision, 'prompt')
  assert.equal(prompt.reason, 'local_tasks_active')
  assert.equal(prompt.taskCount, 2)
  assert.deepEqual(prompt.tasks.map((task) => task.id), ['task-run', 'task-queue'])

  assert.deepEqual(controller.chooseExitOption('cancel', { activity: busy }), { action: 'stay' })
  assert.equal(controller.getSnapshot().draining, false)

  const drain = controller.chooseExitOption('wait', { activity: busy, nowMs: 2500 })
  assert.equal(drain.action, 'drain')
  assert.equal(drain.draining, true)
  assert.equal(drain.stopAcceptingTasks, true)
  assert.equal(controller.getSnapshot().draining, true)

  assert.equal(controller.evaluateQuit({ activity: busy, nowMs: 3000, isMac: true }).decision, 'wait')
  assert.equal(controller.evaluateQuit({ activity: busy, nowMs: 3000, isMac: true, forceQuit: true }).decision, 'allow')
  assert.equal(controller.getSnapshot().draining, false)
  assert.equal(controller.chooseExitOption('wait', { activity: busy, nowMs: 3100 }).action, 'drain')
  assert.equal(controller.tickDrain({ activity: unknown }).action, 'wait')
  assert.equal(controller.tickDrain({ activity: busy }).action, 'wait')
  assert.equal(controller.tickDrain({ activity: idle }).action, 'quit')
  assert.equal(controller.getSnapshot().draining, false)
})

test('退出确认：等待时任务已空闲则直接退出，选择立即退出标记强制', () => {
  const controller = createAppBehaviorController()
  assert.deepEqual(controller.chooseExitOption('wait', { activity: idle, nowMs: 100 }), {
    action: 'quit',
    forced: false,
    state: 'idle',
    taskCount: 0,
    tasks: [],
  })
  assert.equal(controller.chooseExitOption('quit', { activity: busy }).forced, true)
  assert.equal(controller.chooseExitOption('quit', { activity: busy }).action, 'quit')
  assert.equal(controller.chooseExitOption('bogus', { activity: busy }).action, 'stay')
})

test('Mac 再次按 ⌘Q 在窗口内可确认退出；超出窗口或长按强制退出', () => {
  const controller = createAppBehaviorController()
  const first = controller.evaluateQuit({ activity: busy, nowMs: 10_000, isMac: true })
  assert.equal(first.decision, 'prompt')
  const second = controller.evaluateQuit({ activity: busy, nowMs: 10_000 + EXIT_PROMPT_DOUBLE_PRESS_MS, isMac: true })
  assert.equal(second.decision, 'allow')
  assert.equal(second.reason, 'double_quit_confirmed')

  const third = controller.evaluateQuit({ activity: busy, nowMs: 20_000, isMac: true })
  assert.equal(third.decision, 'prompt')
  const tooLate = controller.evaluateQuit({ activity: busy, nowMs: 20_000 + EXIT_PROMPT_DOUBLE_PRESS_MS + 1, isMac: true })
  assert.equal(tooLate.decision, 'prompt')

  const longPress = controller.evaluateQuit({ activity: busy, nowMs: 30_000, isMac: true, forceQuit: true })
  assert.equal(longPress.decision, 'allow')
  assert.equal(longPress.reason, 'forced_confirmation')
})

test('Windows 退出确认：forceQuit 等价于确认立即退出；未知状态默认保护', () => {
  const controller = createAppBehaviorController()
  assert.equal(controller.evaluateQuit({ activity: unknown, nowMs: 100, isMac: false }).decision, 'prompt')
  const forced = controller.evaluateQuit({ activity: unknown, nowMs: 101, isMac: false, forceQuit: true })
  assert.equal(forced.decision, 'allow')
  assert.equal(forced.reason, 'forced_confirmation')
  assert.equal(controller.chooseExitOption('quit', { activity: busy }).forced, true)
})

test('always 模式空闲也需确认，never 模式忙碌也不拦', () => {
  const always = createAppBehaviorController({ settings: { exitProtection: 'always' } })
  assert.equal(always.evaluateQuit({ activity: idle, nowMs: 1000 }).decision, 'prompt')
  assert.equal(always.evaluateQuit({ activity: idle, nowMs: 1100, forceQuit: true }).decision, 'allow')
  const never = createAppBehaviorController({ settings: { exitProtection: 'never' } })
  assert.equal(never.evaluateQuit({ activity: busy, nowMs: 1000 }).decision, 'allow')
})

const verifiedStop = {
  verified: true,
  workerRunning: false,
  processRunning: false,
  autoReviveSuppressed: true,
  strategy: 'service',
  serviceName: 'wemux-worker',
}

test('手动停节点：空闲才允许预检；忙碌/未知拒绝且不改变节点状态；仅验证停稳后才标记已停止', () => {
  const controller = createAppBehaviorController()
  const busyStop = controller.stopLocalNode({ activity: busy })
  assert.equal(busyStop.ok, false)
  assert.equal(busyStop.reason, 'tasks_active')
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')
  const unknownStop = controller.stopLocalNode({ activity: unknown })
  assert.equal(unknownStop.ok, false)
  assert.equal(unknownStop.reason, 'activity_unknown')
  assert.equal(controller.getSnapshot().stoppedByUser, false)

  const preflight = controller.stopLocalNode({ activity: idle })
  assert.equal(preflight.ok, true)
  assert.equal(preflight.action, 'stop_local_node')
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')
  assert.equal(controller.getSnapshot().stoppedByUser, false)

  const unverifiedCases = [
    { verified: false, workerRunning: false, processRunning: false, autoReviveSuppressed: true },
    { verified: true, workerRunning: true, processRunning: false, autoReviveSuppressed: true },
    { verified: true, workerRunning: false, processRunning: true, autoReviveSuppressed: true },
    { verified: true, workerRunning: false, processRunning: false, autoReviveSuppressed: false },
    { verified: true, workerRunning: false, processRunning: null, autoReviveSuppressed: true },
  ]
  for (const outcome of unverifiedCases) {
    const result = controller.confirmLocalNodeStop({ ...outcome, reason: 'stop_unverified' })
    assert.equal(result.ok, false, JSON.stringify(outcome))
    assert.equal(result.stopped, false)
    assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')
    assert.equal(controller.getSnapshot().stoppedByUser, false)
    assert.notEqual(controller.getSnapshot().localNodeRuntimeState, 'stopped')
  }

  const stopped = controller.confirmLocalNodeStop(verifiedStop)
  assert.equal(stopped.ok, true)
  assert.equal(stopped.stopped, true)
  assert.equal(stopped.action, 'stop_verified')
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'stopped')
  assert.equal(controller.getSnapshot().stoppedByUser, true)
  assert.equal(controller.getSnapshot().localNodeRuntimeState, 'stopped')

  for (const context of [
    { isQuitting: false, appMode: 'local' },
    { isQuitting: false, appMode: 'remote' },
    { isQuitting: true, appMode: 'local' },
  ]) {
    const plan = controller.planLocalNodeStart({ ...context, epoch: controller.getSnapshot().epoch, scopeKey: controller.getSnapshot().scopeKey })
    assert.equal(plan.action, 'skip')
    assert.equal(plan.reason, 'stopped_by_user')
  }

  const started = controller.startLocalNode()
  assert.equal(started.action, 'start_local_node')
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'stopped')
  assert.equal(controller.getSnapshot().stoppedByUser, true)
  assert.equal(controller.planLocalNodeStart({ appMode: 'local', scopeKey: 'local' }).reason, 'stopped_by_user')

  const failedStart = controller.recordLocalNodeStartFailure({ workerRunning: false, reason: 'worker_not_running' })
  assert.equal(failedStart.ok, false)
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'stopped')
  assert.equal(controller.getSnapshot().stoppedByUser, true)

  const startedVerified = controller.confirmLocalNodeStart({
    verified: true,
    workerRunning: true,
    paired: true,
    connectOk: true,
    controlPlaneConnection: 'connected',
  })
  assert.equal(startedVerified.ok, true)
  assert.equal(startedVerified.action, 'start_verified')
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')
  assert.equal(controller.getSnapshot().stoppedByUser, false)
  assert.equal(controller.getSnapshot().localNodeRuntimeState, 'running')
  assert.equal(controller.getSnapshot().controlPlaneConnection, 'connected')
  assert.equal(controller.planLocalNodeStart({ appMode: 'local', scopeKey: 'local' }).action, 'start')
})

test('断开控制面不等于停止：未验证停止保留运行意图，观测到真实运行会撤销已停止声明', () => {
  const controller = createAppBehaviorController()
  const unverified = controller.confirmLocalNodeStop({
    verified: false,
    workerRunning: true,
    processRunning: true,
    autoReviveSuppressed: false,
    controlPlaneDisconnected: true,
    reason: 'ownership_unverified',
  })
  assert.equal(unverified.ok, false)
  assert.equal(unverified.stopped, false)
  assert.equal(unverified.controlPlaneConnection, 'disconnected')
  assert.equal(unverified.localNodeRuntimeState, 'running')
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')
  assert.equal(controller.getSnapshot().stoppedByUser, false)
  assert.equal(controller.getSnapshot().controlPlaneConnection, 'disconnected')
  assert.equal(controller.getSnapshot().lastStopOutcome.controlPlaneDisconnected, true)

  const stopped = createAppBehaviorController()
  stopped.confirmLocalNodeStop(verifiedStop)
  assert.equal(stopped.getSnapshot().stoppedByUser, true)
  const observedRunning = stopped.observeLocalNode({ workerRunning: true, controlPlaneConnection: 'connected' })
  assert.equal(observedRunning.applied, true)
  assert.equal(observedRunning.runtimeState, 'running')
  assert.equal(stopped.getSnapshot().stoppedByUser, false)
  assert.equal(stopped.getSnapshot().localNodeDesiredState, 'running')
  assert.equal(stopped.planLocalNodeStart({ appMode: 'local', scopeKey: 'local' }).action, 'start')

  const restarted = createAppBehaviorController({ state: serializeAppBehaviorState(stopped.persistSnapshot()) })
  assert.equal(restarted.getSnapshot().localNodeDesiredState, 'running')
  assert.equal(restarted.getSnapshot().stoppedByUser, false)
})

test('显式启动：配对时需连接成功，失败保持真实错误/未知；未配对运行也算启动验证', () => {
  const controller = createAppBehaviorController()
  controller.confirmLocalNodeStop(verifiedStop)

  const connectFailed = controller.confirmLocalNodeStart({
    verified: true,
    workerRunning: true,
    paired: true,
    connectOk: false,
    controlPlaneConnection: 'disconnected',
  })
  assert.equal(connectFailed.ok, false)
  assert.equal(connectFailed.reason, 'start_unverified')
  assert.equal(controller.getSnapshot().localNodeRuntimeState, 'running')
  assert.equal(controller.getSnapshot().controlPlaneConnection, 'disconnected')
  assert.equal(controller.getSnapshot().stoppedByUser, false)

  const unpaired = createAppBehaviorController()
  unpaired.confirmLocalNodeStop(verifiedStop)
  const startedUnpaired = unpaired.confirmLocalNodeStart({
    verified: true,
    workerRunning: true,
    paired: false,
    connectOk: false,
    controlPlaneConnection: 'unpaired',
  })
  assert.equal(startedUnpaired.ok, true)
  assert.equal(startedUnpaired.controlPlaneConnection, 'unpaired')
})

test('退出后继续运行节点需明确开启；默认退出停节点，手动停止优先', () => {
  const defaultController = createAppBehaviorController()
  const exitPlan = defaultController.planLocalNodeStart({ isQuitting: true, appMode: 'local', scopeKey: 'local' })
  assert.equal(exitPlan.action, 'skip')
  assert.equal(exitPlan.reason, 'exit_stops_local_node')
  assert.equal(defaultController.shouldDisconnectLocalNodeOnExit(), true)
  assert.equal(defaultController.shouldStopLocalNodeOnExit(), true)

  const authorized = createAppBehaviorController({ settings: { keepLocalNodeRunningAfterExit: true } })
  assert.equal(authorized.planLocalNodeStart({ isQuitting: true, appMode: 'local', scopeKey: 'local' }).action, 'start')
  assert.equal(authorized.shouldDisconnectLocalNodeOnExit(), false)

  assert.equal(authorized.stopLocalNode({ activity: idle }).ok, true)
  assert.equal(authorized.confirmLocalNodeStop(verifiedStop).ok, true)
  const stoppedPlan = authorized.planLocalNodeStart({ isQuitting: true, appMode: 'local', scopeKey: 'local' })
  assert.equal(stoppedPlan.reason, 'stopped_by_user')
  assert.equal(authorized.shouldDisconnectLocalNodeOnExit(), false)
})

test('取消等待只清除临时 draining，不复活手动停用节点也不改设备偏好', () => {
  const controller = createAppBehaviorController({ settings: { exitProtection: 'always', keepLocalNodeRunningAfterExit: true } })
  assert.equal(controller.stopLocalNode({ activity: idle }).ok, true)
  assert.equal(controller.confirmLocalNodeStop(verifiedStop).ok, true)
  controller.evaluateQuit({ activity: busy, nowMs: 1000 })
  assert.equal(controller.chooseExitOption('wait', { activity: busy }).action, 'drain')
  assert.equal(controller.getSnapshot().draining, true)

  const firstCancel = controller.cancelWait()
  assert.equal(firstCancel.ok, true)
  assert.equal(firstCancel.canceled, true)
  assert.equal(firstCancel.draining, false)
  assert.equal(firstCancel.localNodeDesiredState, 'stopped')
  assert.equal(firstCancel.stoppedByUser, true)
  assert.equal(controller.getSnapshot().settings.keepLocalNodeRunningAfterExit, true)
  assert.equal(controller.planLocalNodeStart({ appMode: 'local', scopeKey: 'local' }).reason, 'stopped_by_user')
  assert.equal(controller.evaluateQuit({ activity: busy }).decision, 'prompt')

  const secondCancel = controller.cancelWait()
  assert.equal(secondCancel.ok, true)
  assert.equal(secondCancel.canceled, false)
  assert.equal(controller.getSnapshot().stoppedByUser, true)
})

test('切换服务器/账号 scope 会重置临时退出保护与排队状态，并隔离旧会话异步结果', () => {
  const controller = createAppBehaviorController({ scopeKey: 'server-a:user-1' })
  const oldEpoch = controller.getSnapshot().epoch
  controller.observeActivity(oldEpoch, busy)
  controller.evaluateQuit({ activity: busy, nowMs: 1000 })
  controller.chooseExitOption('wait', { activity: busy, nowMs: 2000 })
  assert.equal(controller.getSnapshot().draining, true)
  controller.updateSettings({ exitProtection: 'always' }, trustedAuth)
  assert.equal(controller.stopLocalNode({ activity: idle }).ok, true)
  assert.equal(controller.confirmLocalNodeStop(verifiedStop).ok, true)

  const nextScope = controller.setScope('server-b:user-2')
  assert.equal(nextScope.epoch, oldEpoch + 1)
  const snapshot = controller.getSnapshot()
  assert.equal(snapshot.scopeKey, 'server-b:user-2')
  assert.equal(snapshot.draining, false)
  assert.equal(snapshot.settings.exitProtection, 'always')
  assert.equal(snapshot.localNodeDesiredState, 'stopped')
  assert.equal(snapshot.stoppedByUser, true)

  const stale = controller.observeActivity(oldEpoch, idle)
  assert.equal(stale.applied, false)
  assert.equal(stale.reason, 'stale_session')
  assert.equal(controller.observeActivity(nextScope.epoch, idle).applied, true)

  const staleQuit = controller.evaluateQuit({ activity: busy, epoch: oldEpoch, forceQuit: true })
  assert.equal(staleQuit.staleSession, true)
  assert.equal(staleQuit.reason, 'stale_session')
  assert.equal(controller.planLocalNodeStart({ epoch: oldEpoch, isQuitting: false, appMode: 'local' }).reason, 'stale_session')
  assert.equal(controller.stopLocalNode({ activity: idle, epoch: oldEpoch }).reason, 'stale_session')
  assert.equal(controller.confirmLocalNodeStop({ ...verifiedStop, epoch: oldEpoch }).reason, 'stale_session')
  assert.equal(controller.observeLocalNode({ workerRunning: false, epoch: oldEpoch }).applied, false)
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'stopped')
  controller.startLocalNode()
  assert.equal(controller.planLocalNodeStart({ appMode: 'local', scopeKey: 'local' }).reason, 'stopped_by_user')
  assert.equal(controller.confirmLocalNodeStart({
    verified: true,
    workerRunning: true,
    paired: false,
    controlPlaneConnection: 'unpaired',
  }).ok, true)
  assert.equal(controller.planLocalNodeStart({ epoch: nextScope.epoch, scopeKey: 'wrong-scope', appMode: 'local' }).reason, 'scope_mismatch')
})

test('退出等待的托盘取消/重试入口不依赖窗口模式，等待中和暂停待恢复时都有可达入口', () => {
  assert.deepEqual(resolveExitWaitTrayAction({ draining: true, intakePausePending: false }), {
    action: 'cancel',
    label: '取消等待退出并恢复接单',
  })
  assert.deepEqual(resolveExitWaitTrayAction({ draining: true, intakePausePending: true }), {
    action: 'cancel',
    label: '取消等待退出并恢复接单',
  })
  assert.deepEqual(resolveExitWaitTrayAction({ draining: false, intakePausePending: true }), {
    action: 'retry_resume',
    label: '重试恢复本机节点接单',
  })
  assert.equal(resolveExitWaitTrayAction({ draining: false, intakePausePending: false }), null)
  assert.equal(resolveExitWaitTrayAction(), null)
})

test('仅可信本机主帧可读改应用行为与停启本机节点', () => {
  for (const command of ['app_behavior_get', 'app_behavior_set', 'app_behavior_cancel_wait', 'local_node_status', 'local_node_stop', 'local_node_start']) {
    assert.equal(authorizeAppBehaviorCommand({ command, ...trustedAuth }).allowed, true, command)
  }
  const denied = [
    { ...trustedAuth, mode: 'remote' },
    { ...trustedAuth, senderIsMainWindow: false },
    { ...trustedAuth, senderIsMainFrame: false },
    { ...trustedAuth, senderOrigin: 'https://evil.example' },
    { ...trustedAuth, trustedOrigin: '' },
    { ...trustedAuth, command: 'local_node_exec' },
  ]
  for (const context of denied) {
    const result = authorizeAppBehaviorCommand(context)
    assert.equal(result.allowed, false, JSON.stringify(context))
  }

  const controller = createAppBehaviorController()
  const remoteAttempt = controller.updateSettings({ exitProtection: 'never' }, { ...trustedAuth, mode: 'remote' })
  assert.equal(remoteAttempt.ok, false)
  assert.equal(remoteAttempt.error, 'unauthorized')
  assert.equal(controller.getSnapshot().settings.exitProtection, 'busy')

  const badPatch = controller.updateSettings({ exitProtection: 'sometimes' }, trustedAuth)
  assert.equal(badPatch.ok, false)
  assert.equal(badPatch.error, 'invalid_exit_protection')
  const unknownField = controller.updateSettings({ arbitrary: true }, trustedAuth)
  assert.equal(unknownField.ok, false)
  assert.equal(unknownField.error, 'unknown_fields')
  assert.deepEqual(unknownField.fields, ['arbitrary'])

  const saved = controller.updateSettings({ exitProtection: 'always', keepLocalNodeRunningAfterExit: true }, trustedAuth)
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.settings, { exitProtection: 'always', keepLocalNodeRunningAfterExit: true })
})

test('设置 patch 校验未知字段与非法类型', () => {
  assert.deepEqual(validateAppBehaviorPatch(null), { ok: false, error: 'invalid_patch' })
  assert.equal(validateAppBehaviorPatch({ keepLocalNodeRunningAfterExit: 'true' }).error, 'invalid_keep_local_node_running_after_exit')
  assert.deepEqual(validateAppBehaviorPatch({}).patch, {})
  assert.deepEqual(validateAppBehaviorPatch({ exitProtection: 'never' }).patch, { exitProtection: 'never' })
})

test('设备本地状态持久化：仅确认停稳后持久化手动停止，往返保留设置，旧版仅断连状态不冒充已停止', () => {
  const controller = createAppBehaviorController()
  controller.stopLocalNode({ activity: idle })
  controller.updateSettings({ exitProtection: 'always', keepLocalNodeRunningAfterExit: true }, trustedAuth)
  assert.deepEqual(parseAppBehaviorState(serializeAppBehaviorState(controller.persistSnapshot())), {
    settings: { exitProtection: 'always', keepLocalNodeRunningAfterExit: true },
    localNodeDesiredState: 'running',
  })
  assert.equal(controller.confirmLocalNodeStop(verifiedStop).ok, true)
  const serialized = serializeAppBehaviorState(controller.persistSnapshot())
  const raw = JSON.parse(serialized)
  assert.equal(raw.localNodeDesiredState, 'stopped')
  assert.equal(raw.localNodeStopVerified, true)
  const parsed = parseAppBehaviorState(serialized)
  assert.deepEqual(parsed, {
    settings: { exitProtection: 'always', keepLocalNodeRunningAfterExit: true },
    localNodeDesiredState: 'stopped',
  })
  const restored = createAppBehaviorController({ state: serialized })
  assert.equal(restored.getSnapshot().stoppedByUser, true)
  assert.equal(restored.getSnapshot().localNodeDesiredState, 'stopped')
  assert.equal(restored.getSnapshot().settings.exitProtection, 'always')
  assert.equal(restored.planLocalNodeStart({ appMode: 'local', scopeKey: 'local' }).reason, 'stopped_by_user')
  assert.equal(restored.observeActivity(restored.getSnapshot().epoch, idle).applied, true)
  assert.equal(restored.getSnapshot().stoppedByUser, true)

  assert.deepEqual(parseAppBehaviorState('{broken'), {
    settings: defaultAppBehaviorSettings(),
    localNodeDesiredState: 'running',
  })
  assert.deepEqual(parseAppBehaviorState('{"settings":{"exitProtection":"evil"},"localNodeDesiredState":"weird"}'), {
    settings: defaultAppBehaviorSettings(),
    localNodeDesiredState: 'running',
  })
  assert.deepEqual(parseAppBehaviorState(JSON.stringify({
    version: 1,
    settings: { exitProtection: 'busy' },
    localNodeDesiredState: 'stopped',
  })), {
    settings: defaultAppBehaviorSettings(),
    localNodeDesiredState: 'running',
  })
})

test('期望运行但未运行时，节点状态区分未安装/启动失败/未运行，而不是停止态无法确认', () => {
  assert.deepEqual([...LOCAL_NODE_RUNTIME_STATES], ['running', 'stopped', 'not_running', 'not_installed', 'start_failed', 'unknown'])
  assert.equal(resolveLocalNodeOfflineRuntimeState({ reason: 'not_installed', installed: false }), 'not_installed')
  assert.equal(resolveLocalNodeOfflineRuntimeState({ installed: false }), 'not_installed')
  assert.equal(resolveLocalNodeOfflineRuntimeState({ reason: 'start_failed', installed: true }), 'start_failed')
  assert.equal(resolveLocalNodeOfflineRuntimeState({ installed: true }), 'not_running')

  const controller = createAppBehaviorController()

  const notInstalled = controller.observeLocalNode({ workerRunning: false, installed: false, controlPlaneConnection: 'unknown' })
  assert.equal(notInstalled.runtimeState, 'not_installed')
  assert.equal(notInstalled.reason, 'not_installed')
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')
  assert.equal(controller.getSnapshot().stoppedByUser, false)

  const startFailed = controller.observeLocalNode({ workerRunning: false, installed: true, reason: 'start_failed', controlPlaneConnection: 'unknown' })
  assert.equal(startFailed.runtimeState, 'start_failed')
  assert.equal(startFailed.reason, 'start_failed')
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')

  const notRunning = controller.observeLocalNode({ workerRunning: false, installed: true, controlPlaneConnection: 'unknown' })
  assert.equal(notRunning.runtimeState, 'not_running')
  assert.equal(notRunning.reason, 'worker_not_running')

  // Explicit start failures record the truthful state too.
  const failedInstall = controller.recordLocalNodeStartFailure({ workerRunning: false, reason: 'not_installed', controlPlaneConnection: 'unknown' })
  assert.equal(failedInstall.ok, false)
  assert.equal(controller.getSnapshot().localNodeRuntimeState, 'not_installed')
  assert.equal(controller.getSnapshot().localNodeReason, 'not_installed')

  const failedStart = controller.recordLocalNodeStartFailure({ workerRunning: false, reason: 'worker_not_running', controlPlaneConnection: 'unknown' })
  assert.equal(failedStart.ok, false)
  assert.equal(controller.getSnapshot().localNodeRuntimeState, 'start_failed')
  assert.equal(controller.getSnapshot().localNodeReason, 'worker_not_running')
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')
  assert.equal(controller.planLocalNodeStart({ appMode: 'local', scopeKey: 'local' }).action, 'start')
})

test('未验证的停止失败不再把期望运行的节点标成停止态未知', () => {
  const controller = createAppBehaviorController()
  const result = controller.confirmLocalNodeStop({
    verified: false,
    workerRunning: false,
    processRunning: null,
    autoReviveSuppressed: false,
    reason: 'stop_unverified',
  })
  assert.equal(result.ok, false)
  assert.equal(controller.getSnapshot().localNodeDesiredState, 'running')
  assert.equal(controller.getSnapshot().stoppedByUser, false)
  assert.equal(controller.getSnapshot().localNodeRuntimeState, 'not_running')
  assert.equal(controller.observeLocalNode({ workerRunning: true, controlPlaneConnection: 'connected' }).runtimeState, 'running')
})
