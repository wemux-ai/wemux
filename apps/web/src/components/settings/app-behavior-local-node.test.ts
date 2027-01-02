import assert from 'node:assert/strict'
import test from 'node:test'
import {
  describeLocalNodeStartFailure,
  describeLocalNodeStopFailure,
  resolveLocalNodeView,
  type LocalNodeViewInput,
} from './app-behavior-local-node'

const base: LocalNodeViewInput = {
  zh: true,
  running: false,
  stoppedByUser: false,
  desiredState: 'running',
  runtimeState: 'unknown',
  controlPlaneConnection: 'unknown',
  reason: null,
  error: null,
}

test('desired-running not_installed shows 未安装 and the install action, never the stop-unconfirmed copy', () => {
  const view = resolveLocalNodeView({ ...base, runtimeState: 'not_installed', reason: 'not_installed' })
  assert.equal(view.label, '未安装')
  assert.equal(view.notInstalled, true)
  assert.equal(view.stoppedUnverified, false)
  assert.equal(view.showStartButton, true)
  assert.equal(view.showReinstallButton, false)
  assert.equal(view.startButtonLabel, '安装并启动本机节点')
  assert.match(view.reasonText ?? '', /还没有安装当前通道的本机节点/)
  assert.match(view.reasonText ?? '', /安装并启动本机节点/)
  assert.equal(`${view.label} ${view.reasonText}`.includes('无法确认本机节点是否已停止'), false)
  assert.equal(view.stopDisabled, true)
})

test('desired-running start_failed shows 启动失败 with the reason and a reinstall repair action', () => {
  const view = resolveLocalNodeView({
    ...base,
    runtimeState: 'start_failed',
    reason: 'start_failed',
    error: 'worker did not become reachable after start',
  })
  assert.equal(view.label, '启动失败')
  assert.equal(view.startFailed, true)
  assert.equal(view.showStartButton, true)
  assert.equal(view.showReinstallButton, true)
  assert.equal(view.startButtonLabel, '重试启动')
  assert.match(view.reasonText ?? '', /worker did not become reachable after start/)
  assert.match(view.reasonText ?? '', /重新安装本机节点/)
  assert.equal(`${view.label} ${view.reasonText}`.includes('无法确认本机节点是否已停止'), false)
})

test('desired-running not_running shows 未运行 with a plain start action', () => {
  const view = resolveLocalNodeView({ ...base, runtimeState: 'not_running', reason: 'worker_not_running' })
  assert.equal(view.label, '未运行')
  assert.equal(view.notRunning, true)
  assert.equal(view.showReinstallButton, false)
  assert.equal(view.startButtonLabel, '启动本机节点')
  assert.match(view.reasonText ?? '', /当前未运行/)
  assert.equal(`${view.label} ${view.reasonText}`.includes('无法确认本机节点是否已停止'), false)
})

test('only a requested stop with unverified state shows 无法确认已停止', () => {
  const view = resolveLocalNodeView({
    ...base,
    desiredState: 'stopped',
    runtimeState: 'unknown',
  })
  assert.equal(view.stoppedUnverified, true)
  assert.equal(view.runtimeUnknown, true)
  assert.equal(view.label, '无法确认已停止（状态未知）')
  assert.equal(view.reasonText, '无法确认本机节点是否已停止，因此不会显示为“已停止”。')
  assert.equal(view.stopDisabled, true)

  // Desired running + unknown is a pending status check, not a stop warning.
  const pending = resolveLocalNodeView({ ...base, runtimeState: 'unknown' })
  assert.equal(pending.stoppedUnverified, false)
  assert.equal(pending.runtimeUnknown, false)
  assert.equal(pending.pendingUnknown, true)
  assert.equal(`${pending.label} ${pending.reasonText ?? ''}`.includes('无法确认本机节点是否已停止'), false)
})

test('running, disconnected-only, and manually stopped states keep their labels and actions', () => {
  const running = resolveLocalNodeView({ ...base, running: true, runtimeState: 'running', controlPlaneConnection: 'connected' })
  assert.equal(running.label, '运行中')
  assert.equal(running.showStartButton, false)
  assert.equal(running.reasonText, null)
  assert.equal(running.showReinstallButton, false)

  const unpaired = resolveLocalNodeView({ ...base, running: true, runtimeState: 'running', controlPlaneConnection: 'unpaired' })
  assert.equal(unpaired.label, '运行中（未配对）')

  const disconnected = resolveLocalNodeView({ ...base, running: true, runtimeState: 'running', controlPlaneConnection: 'disconnected' })
  assert.equal(disconnected.label, '仅已断开控制面（本机进程仍在运行）')
  assert.match(disconnected.reasonText ?? '', /控制面已断开，但本机节点进程仍在运行/)

  const stoppedByUser = resolveLocalNodeView({
    ...base,
    stoppedByUser: true,
    desiredState: 'stopped',
    runtimeState: 'stopped',
    controlPlaneConnection: 'disconnected',
  })
  assert.equal(stoppedByUser.label, '已手动停止（不会自动启动）')
  assert.equal(stoppedByUser.showStartButton, true)
  assert.equal(stoppedByUser.showReinstallButton, false)
  assert.equal(stoppedByUser.startButtonLabel, '启动本机节点')
  assert.equal(stoppedByUser.stoppedUnverified, false)
})

test('English copy mirrors the truthful states', () => {
  const notInstalled = resolveLocalNodeView({ ...base, zh: false, runtimeState: 'not_installed' })
  assert.equal(notInstalled.label, 'Not installed')
  assert.equal(notInstalled.startButtonLabel, 'Install and start local node')
  assert.equal(`${notInstalled.label} ${notInstalled.reasonText}`.includes('cannot be confirmed stopped'), false)

  const startFailed = resolveLocalNodeView({ ...base, zh: false, runtimeState: 'start_failed', error: 'boom' })
  assert.equal(startFailed.label, 'Start failed')
  assert.equal(startFailed.showReinstallButton, true)
  assert.match(startFailed.reasonText ?? '', /boom/)
  assert.match(startFailed.reasonText ?? '', /reinstall the local node/i)
})

test('start/stop failure copy maps install and repair reasons', () => {
  assert.match(describeLocalNodeStartFailure({ reason: 'installer_download_failed' }, true), /安装本机节点失败（installer_download_failed）/)
  assert.match(describeLocalNodeStartFailure({ reason: 'installer_download_failed' }, true), /重新安装本机节点/)
  assert.match(describeLocalNodeStartFailure({ reason: 'start_failed', error: 'cli /x/vibemux-worker: exit 1' }, true), /cli \/x\/vibemux-worker: exit 1/)
  assert.match(describeLocalNodeStartFailure({ reason: 'start_failed', error: 'cli /x/vibemux-worker: exit 1' }, true), /重新安装本机节点/)
  assert.match(describeLocalNodeStartFailure({ reason: 'connect_failed' }, true), /未能连接控制面/)
  assert.match(describeLocalNodeStopFailure({ reason: 'stop_unverified' }, true), /无法确认本机节点已停止/)
  assert.match(describeLocalNodeStopFailure({ reason: 'ownership_unverified', controlPlaneDisconnected: true }, true), /仅已断开控制面/)
})
