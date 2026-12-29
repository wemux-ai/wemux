import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  createAppBehaviorController,
  evaluateExitProtection,
  resolveActivityForQuit,
} from './desktop-app-behavior.mjs'
import {
  buildExitProtectionDialog,
  isDesktopLoggedOutUrl,
  resolveExitPromptChoice,
  shouldBypassExitProtection,
} from './desktop-quit-guard.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const idle = { state: 'idle', running: 0, queued: 0, reason: 'daemon_running' }
const busy = {
  state: 'busy',
  running: 1,
  queued: 1,
  runningTaskIds: ['task-run'],
  queuedTaskIds: ['task-queue'],
}
const unknown = { state: 'unknown', running: 0, queued: 0, reason: 'worker_unreachable' }

test('未登录或本机 worker 未运行时，退出活动视为空闲且不拦截', () => {
  assert.equal(isDesktopLoggedOutUrl('wemux-app://local/login'), true)
  assert.equal(isDesktopLoggedOutUrl('https://wemux.ai/login'), true)
  assert.equal(isDesktopLoggedOutUrl('http://127.0.0.1:15173/login?next=/chat'), true)
  assert.equal(isDesktopLoggedOutUrl('wemux-app://local/chat'), false)
  assert.equal(isDesktopLoggedOutUrl(''), false)

  assert.equal(shouldBypassExitProtection({ loggedIn: false, workerRunning: true }), true)
  assert.equal(shouldBypassExitProtection({ workerRunning: false }), true)
  assert.equal(shouldBypassExitProtection({ loggedIn: true, workerRunning: true }), false)

  assert.equal(resolveActivityForQuit({ activity: unknown, loggedIn: false, workerRunning: true }).reason, 'not_logged_in')
  assert.equal(resolveActivityForQuit({ activity: unknown, workerRunning: false }).reason, 'worker_not_running')
  assert.equal(resolveActivityForQuit({ activity: unknown, workerRunning: false, stoppedByUser: true }).reason, 'stopped_by_user')
  assert.equal(resolveActivityForQuit({ activity: unknown, workerRunning: true }).state, 'unknown')

  const loggedOut = createAppBehaviorController()
  assert.equal(loggedOut.evaluateQuit({ activity: unknown, loggedIn: false, workerRunning: true, nowMs: 1000 }).decision, 'allow')
  assert.equal(loggedOut.evaluateQuit({ activity: busy, loggedIn: false, workerRunning: true, nowMs: 1100 }).decision, 'allow')

  const workerStopped = createAppBehaviorController()
  const allowed = workerStopped.evaluateQuit({ activity: unknown, workerRunning: false, nowMs: 1200 })
  assert.equal(allowed.decision, 'allow')
  assert.equal(allowed.reason, 'worker_not_running')

  const always = createAppBehaviorController({ settings: { exitProtection: 'always' } })
  assert.equal(always.evaluateQuit({ activity: idle, workerRunning: false, nowMs: 1300 }).decision, 'allow')
  assert.equal(always.evaluateQuit({ activity: idle, loggedIn: false, workerRunning: true, nowMs: 1400 }).decision, 'allow')
  assert.equal(evaluateExitProtection({ settings: { exitProtection: 'busy' }, activity: unknown, workerRunning: false }).protected, false)
})

test('在途任务弹窗包含立即退出，点击后立刻放行', () => {
  const dialog = buildExitProtectionDialog({
    state: 'busy',
    reason: 'local_tasks_active',
    taskCount: 2,
    tasks: [
      { id: 'task-run', state: 'running' },
      { id: 'task-queue', state: 'queued' },
    ],
  })
  assert.deepEqual(dialog.buttons, ['取消', '等待任务结束再退出', '立即退出'])
  assert.equal(dialog.buttons.includes('立即退出'), true)
  assert.equal(resolveExitPromptChoice(dialog, 2), 'quit')
  assert.match(dialog.message, /正在保护本机任务/)

  const english = buildExitProtectionDialog({ state: 'busy', taskCount: 1, tasks: [] }, { locale: 'en-US' })
  assert.deepEqual(english.buttons, ['Cancel', 'Wait for tasks then quit', 'Quit Now'])

  const controller = createAppBehaviorController()
  const prompt = controller.evaluateQuit({ activity: busy, workerRunning: true, nowMs: 2000 })
  assert.equal(prompt.decision, 'prompt')
  assert.equal(prompt.reason, 'local_tasks_active')
  const quit = controller.chooseExitOption(resolveExitPromptChoice(dialog, 2), { activity: busy, workerRunning: true })
  assert.equal(quit.action, 'quit')
  assert.equal(quit.forced, true)
  assert.equal(controller.getSnapshot().draining, false)
  assert.equal(controller.evaluateQuit({ activity: busy, workerRunning: true, forceQuit: true, nowMs: 2100 }).decision, 'allow')
})

test('状态未知且确需提示时同样包含立即退出，点击后立刻放行', () => {
  const dialog = buildExitProtectionDialog({
    state: 'unknown',
    reason: 'local_tasks_unknown',
    taskCount: 0,
    tasks: [],
  })
  assert.deepEqual(dialog.buttons, ['取消', '等待任务结束再退出', '立即退出'])
  assert.match(dialog.detail, /暂时无法确认本机任务状态/)
  assert.equal(resolveExitPromptChoice(dialog, 2), 'quit')

  const controller = createAppBehaviorController()
  const prompt = controller.evaluateQuit({ activity: unknown, workerRunning: true, nowMs: 3000 })
  assert.equal(prompt.decision, 'prompt')
  assert.equal(prompt.reason, 'local_tasks_unknown')
  const quit = controller.chooseExitOption('quit', { activity: unknown, workerRunning: true })
  assert.equal(quit.action, 'quit')
  assert.equal(quit.forced, true)
  assert.equal(controller.evaluateQuit({
    activity: unknown,
    workerRunning: true,
    forceQuit: true,
    nowMs: 3100,
  }).reason, 'forced_confirmation')
})

test('等待任务结束再退出与取消保持原有行为', () => {
  const dialog = buildExitProtectionDialog({ state: 'busy', taskCount: 2, tasks: [] })
  assert.equal(resolveExitPromptChoice(dialog, 0), 'cancel')
  assert.equal(resolveExitPromptChoice(dialog, 1), 'wait')
  assert.equal(resolveExitPromptChoice(dialog, 99), 'cancel')

  const controller = createAppBehaviorController()
  controller.evaluateQuit({ activity: busy, workerRunning: true, nowMs: 4000 })
  assert.deepEqual(controller.chooseExitOption('cancel', { activity: busy, workerRunning: true }), { action: 'stay' })
  assert.equal(controller.getSnapshot().draining, false)

  const drain = controller.chooseExitOption('wait', { activity: busy, workerRunning: true, nowMs: 4100 })
  assert.equal(drain.action, 'drain')
  assert.equal(drain.stopAcceptingTasks, true)
  assert.equal(controller.getSnapshot().draining, true)
  assert.equal(controller.tickDrain({ activity: busy, workerRunning: true }).action, 'wait')
  assert.equal(controller.tickDrain({ activity: unknown, workerRunning: true }).action, 'wait')
  assert.equal(controller.tickDrain({ activity: idle, workerRunning: true }).action, 'quit')
  assert.equal(controller.getSnapshot().draining, false)

  const waitWhenWorkerGone = createAppBehaviorController()
  waitWhenWorkerGone.evaluateQuit({ activity: busy, workerRunning: true, nowMs: 4200 })
  assert.equal(waitWhenWorkerGone.chooseExitOption('wait', { activity: unknown, workerRunning: false }).action, 'quit')
})

test('main.mjs 退出保护在所有平台都提供立即退出，并在强制退出时跳过二次拦截', () => {
  const source = readFileSync(path.join(here, 'main.mjs'), 'utf8')
  assert.match(source, /from '\.\/desktop-quit-guard\.mjs'/)
  assert.match(source, /buildExitProtectionDialog\(prompt, \{ locale \}\)/)
  assert.match(source, /resolveExitPromptChoice\(dialogSpec, response\)/)
  assert.match(source, /await finalizeQuit\(\{ force: resolution\.forced === true \}\)/)
  assert.match(source, /if \(quitFinalizing \|\| isQuitting\)/)
  assert.doesNotMatch(source, /isMac\s*\n\s*\? \['取消', '等待任务结束再退出'\]/)
  assert.doesNotMatch(source, /\['取消', '等待任务结束再退出'\]/)
  const quitGuard = readFileSync(path.join(here, 'desktop-quit-guard.mjs'), 'utf8')
  assert.match(quitGuard, /立即退出/)
  assert.match(quitGuard, /Quit Now/)
})
