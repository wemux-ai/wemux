import assert from 'node:assert/strict'
import test from 'node:test'
import view from './renderer/overlay-view-model.js'

const bots = [
  { id: 'idle', name: 'Idle', status: 'idle', updatedAt: 1, canStop: false },
  { id: 'complete', name: 'Complete', status: 'completed', updatedAt: 2, canStop: false },
  { id: 'running', name: 'Running', status: 'running', updatedAt: 3, canStop: true, stopVersion: 1 },
  { id: 'error', name: 'Error', status: 'error', updatedAt: 4, canStop: false },
  { id: 'waiting', name: 'Waiting', status: 'waiting', updatedAt: 5, canStop: true, stopVersion: 2 },
]

test('island view counts active statuses, prioritizes waiting, and excludes idle Bots', () => {
  const zh = view.buildIslandView({ locale: 'zh', bots })
  assert.equal(zh.locale, 'zh')
  assert.deepEqual(zh.counts, { running: 1, waiting: 1, completed: 1, error: 1, idle: 1, active: 4 })
  assert.deepEqual(zh.summary, { tone: 'waiting', label: '等待批准 · 1', count: 4 })
  assert.deepEqual(zh.bots.map((bot) => bot.id), ['waiting', 'error', 'running', 'complete'])
  assert.equal(zh.bots.some((bot) => bot.id === 'idle'), false)
  assert.equal(zh.bots.find((bot) => bot.id === 'waiting').canStop, true)
  assert.equal(zh.bots.find((bot) => bot.id === 'waiting').stopVersion, 2)
  assert.equal(zh.bots.find((bot) => bot.id === 'complete').canStop, false)
  const withoutVersion = view.buildIslandView({
    locale: 'zh',
    bots: [{ id: 'no-version', name: 'No version', status: 'running', updatedAt: 6, canStop: true }],
  })
  assert.equal(withoutVersion.bots[0].canStop, false)
  assert.equal(withoutVersion.bots[0].stopVersion, 0)
  assert.equal(zh.title, 'Wemux 状态')
  assert.equal(zh.moreLabel(3), '另有 3 个，请在主聊天查看')
  assert.deepEqual(zh.chips.map((chip) => [chip.key, chip.count]), [['running', 1], ['waiting', 1], ['completed', 1], ['error', 1]])

  const en = view.buildIslandView({ locale: 'en', bots })
  assert.deepEqual(en.summary, { tone: 'waiting', label: 'Needs approval · 1', count: 4 })
  assert.equal(en.bots[0].statusLabel, 'Needs approval')
  assert.equal(en.title, 'Wemux status')
  assert.equal(en.moreLabel(2), '+2 more in main chat')
})

test('island summary falls back through error, running, completed, and idle', () => {
  const summary = (statuses) => view.buildIslandView({
    locale: 'zh',
    bots: statuses.map((status, index) => ({ id: `b-${index}`, name: `B${index}`, status, updatedAt: index, canStop: false })),
  }).summary
  assert.deepEqual(summary(['error', 'running']), { tone: 'error', label: '异常 · 1', count: 2 })
  assert.deepEqual(summary(['running', 'completed']), { tone: 'running', label: '运行中 · 1', count: 2 })
  assert.deepEqual(summary(['completed']), { tone: 'completed', label: '已完成 · 1', count: 1 })
  assert.deepEqual(summary(['idle']), { tone: 'idle', label: '空闲', count: 0 })
  assert.deepEqual(summary([]), { tone: 'idle', label: '空闲', count: 0 })
})

test('dock view includes idle Bots and sorts by status priority then recency', () => {
  const zh = view.buildDockView({ locale: 'zh', bots })
  assert.deepEqual(zh.bots.map((bot) => bot.id), ['waiting', 'error', 'running', 'complete', 'idle'])
  assert.equal(zh.hasBots, true)
  assert.equal(zh.title, 'Bots')
  assert.equal(zh.railLabel, 'BOTS')
  assert.equal(zh.emptyLabel, '暂无 Bot')
  assert.equal(zh.moreLabel(2), '另有 2 个，请在主聊天查看')
  const en = view.buildDockView({ locale: 'en', bots: [] })
  assert.equal(en.hasBots, false)
  assert.equal(en.emptyLabel, 'No Bots yet')
  assert.equal(en.moreLabel(2), '+2 more in main chat')
})

test('view model tolerates malformed snapshots and unknown statuses', () => {
  const island = view.buildIslandView(null)
  assert.equal(island.hasBots, false)
  assert.equal(island.summary.label, '空闲')
  const dock = view.buildDockView({ locale: 'fr', bots: [null, { id: 'x', name: '', status: 'unknown' }, { id: 3, name: 'Bad', status: 'running' }] })
  assert.equal(dock.locale, 'zh')
  assert.equal(dock.bots.length, 0)
  assert.equal(dock.hasBots, false)
})

test('notice labels are fixed bilingual copy and unknown codes render nothing', () => {
  assert.equal(view.getNoticeLabel('stop_failed', 'zh'), '停止失败，请到主聊天重试')
  assert.equal(view.getNoticeLabel('stop_failed', 'en'), 'Could not stop. Retry in main chat.')
  assert.equal(view.getNoticeLabel('stop_unavailable', 'zh'), '当前 Bot 无法停止')
  assert.equal(view.getNoticeLabel('action_unavailable', 'en'), 'Open Wemux first, then try again.')
  assert.equal(view.getNoticeLabel('host_error', 'zh'), '操作未完成，请重试')
  assert.equal(view.getNoticeLabel('raw error', 'zh'), '')
  assert.equal(view.getNoticeLabel(null, 'en'), '')
})

test('list navigation wraps and handles Home/End', () => {
  assert.equal(view.resolveListNavigation({ key: 'ArrowDown', index: 0, length: 3 }), 1)
  assert.equal(view.resolveListNavigation({ key: 'ArrowDown', index: 2, length: 3 }), 0)
  assert.equal(view.resolveListNavigation({ key: 'ArrowDown', index: -1, length: 3 }), 0)
  assert.equal(view.resolveListNavigation({ key: 'ArrowUp', index: 0, length: 3 }), 2)
  assert.equal(view.resolveListNavigation({ key: 'ArrowUp', index: -1, length: 3 }), 2)
  assert.equal(view.resolveListNavigation({ key: 'Home', index: 2, length: 3 }), 0)
  assert.equal(view.resolveListNavigation({ key: 'End', index: 0, length: 3 }), 2)
  assert.equal(view.resolveListNavigation({ key: 'ArrowDown', index: 0, length: 0 }), null)
  assert.equal(view.resolveListNavigation({ key: 'Enter', index: 0, length: 3 }), null)
})
