// [INPUT]: Sanitized overlay snapshots from the preload bridge.
// [OUTPUT]: Pure island/dock view models, fixed bilingual labels, notice copy, and keyboard list navigation.
// [POS]: Classic-script UMD module shared by island-app.js and dock-app.js; also importable from node:test.
// [PROTOCOL]: Never add raw message/step/approval fields here; only sanitized bot id/name/status/canStop/stopVersion are rendered.

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.WemuxOverlayView = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const STATUS_META = Object.freeze({
    running: { zh: '运行中', en: 'Running', tone: 'running', priority: 2 },
    waiting: { zh: '等待批准', en: 'Needs approval', tone: 'waiting', priority: 0 },
    completed: { zh: '已完成', en: 'Completed', tone: 'completed', priority: 3 },
    error: { zh: '异常', en: 'Error', tone: 'error', priority: 1 },
    idle: { zh: '空闲', en: 'Idle', tone: 'idle', priority: 4 },
  })
  const ACTIVE_STATUSES = Object.freeze(['running', 'waiting', 'completed', 'error'])
  const ACTIVE_SET = new Set(ACTIVE_STATUSES)

  const localeOf = (snapshot) => (snapshot && snapshot.locale === 'en' ? 'en' : 'zh')
  const botsOf = (snapshot) => (
    Array.isArray(snapshot && snapshot.bots)
      ? snapshot.bots.filter((bot) => bot && typeof bot.id === 'string' && STATUS_META[bot.status])
      : []
  )

  const statusLabel = (status, locale) => {
    const meta = STATUS_META[status] || STATUS_META.idle
    return locale === 'en' ? meta.en : meta.zh
  }

  const statusTone = (status) => (STATUS_META[status] || STATUS_META.idle).tone
  const statusPriority = (status) => (STATUS_META[status] || STATUS_META.idle).priority

  const countBots = (bots) => {
    const counts = { running: 0, waiting: 0, completed: 0, error: 0, idle: 0, active: 0 }
    for (const bot of bots) {
      const status = STATUS_META[bot.status] ? bot.status : 'idle'
      counts[status] += 1
      if (ACTIVE_SET.has(status)) counts.active += 1
    }
    return counts
  }

  const sortBots = (bots, includeIdle) => bots
    .filter((bot) => includeIdle || ACTIVE_SET.has(bot.status))
    .slice()
    .sort((left, right) => (
      statusPriority(left.status) - statusPriority(right.status)
      || (right.updatedAt || 0) - (left.updatedAt || 0)
      || String(left.name || '').localeCompare(String(right.name || ''), 'zh-Hans-CN')
    ))

  const toViewBot = (bot, locale) => {
    const stopVersion = Number.isSafeInteger(bot.stopVersion) && bot.stopVersion > 0 ? bot.stopVersion : 0
    return {
      id: bot.id,
      name: typeof bot.name === 'string' && bot.name ? bot.name : 'Bot',
      status: bot.status,
      statusLabel: statusLabel(bot.status, locale),
      tone: statusTone(bot.status),
      canStop: bot.canStop === true
        && (bot.status === 'running' || bot.status === 'waiting')
        && stopVersion > 0,
      stopVersion,
      canOpen: true,
    }
  }

  const summaryFor = (counts, locale) => {
    const en = locale === 'en'
    if (counts.waiting > 0) {
      return { tone: 'waiting', label: en ? `Needs approval · ${counts.waiting}` : `等待批准 · ${counts.waiting}`, count: counts.active }
    }
    if (counts.error > 0) {
      return { tone: 'error', label: en ? `Error · ${counts.error}` : `异常 · ${counts.error}`, count: counts.active }
    }
    if (counts.running > 0) {
      return { tone: 'running', label: en ? `Running · ${counts.running}` : `运行中 · ${counts.running}`, count: counts.active }
    }
    if (counts.completed > 0) {
      return { tone: 'completed', label: en ? `Completed · ${counts.completed}` : `已完成 · ${counts.completed}`, count: counts.active }
    }
    return { tone: 'idle', label: en ? 'Idle' : '空闲', count: 0 }
  }

  const buildIslandView = (snapshot) => {
    const locale = localeOf(snapshot)
    const bots = botsOf(snapshot)
    const counts = countBots(bots)
    const active = sortBots(bots, false)
    const en = locale === 'en'
    return {
      locale,
      counts,
      summary: summaryFor(counts, locale),
      chips: [
        { key: 'running', label: en ? 'Running' : '运行中', count: counts.running, tone: 'running' },
        { key: 'waiting', label: en ? 'Needs approval' : '等待批准', count: counts.waiting, tone: 'waiting' },
        { key: 'completed', label: en ? 'Completed' : '已完成', count: counts.completed, tone: 'completed' },
        { key: 'error', label: en ? 'Error' : '异常', count: counts.error, tone: 'error' },
      ],
      bots: active.map((bot) => toViewBot(bot, locale)),
      hasBots: active.length > 0,
      emptyLabel: en ? 'No active Bots' : '暂无进行中的 Bot',
      title: en ? 'Wemux status' : 'Wemux 状态',
      openLabel: en ? 'Open' : '打开',
      stopLabel: en ? 'Stop' : '停止',
      stoppingLabel: en ? 'Stopping…' : '停止中…',
      closeLabel: en ? 'Close status overlay' : '关闭状态窗',
      expandLabel: en ? 'Expand Wemux status' : '展开 Wemux 状态',
      collapseLabel: en ? 'Collapse' : '收起',
      footerHint: en ? 'Open a Bot in main chat · Esc to collapse' : '点击 Bot 回到主聊天 · Esc 收起',
      moreLabel: (count) => (en ? `+${count} more in main chat` : `另有 ${count} 个，请在主聊天查看`),
    }
  }

  const buildDockView = (snapshot) => {
    const locale = localeOf(snapshot)
    const bots = botsOf(snapshot)
    const counts = countBots(bots)
    const sorted = sortBots(bots, true)
    const en = locale === 'en'
    return {
      locale,
      counts,
      bots: sorted.map((bot) => toViewBot(bot, locale)),
      hasBots: sorted.length > 0,
      emptyLabel: en ? 'No Bots yet' : '暂无 Bot',
      title: 'Bots',
      railLabel: 'BOTS',
      expandLabel: en ? 'Expand Bot dock' : '展开 Bot 停靠',
      collapseLabel: en ? 'Collapse Bot dock' : '收起 Bot 停靠',
      closeLabel: en ? 'Close Bot dock' : '关闭 Bot 停靠',
      footerHint: en ? 'Open a Bot in main chat · Esc to collapse' : '点击 Bot 进入主聊天 · Esc 收起',
      moreLabel: (count) => (en ? `+${count} more in main chat` : `另有 ${count} 个，请在主聊天查看`),
    }
  }

  const getNoticeLabel = (code, locale) => {
    const en = locale === 'en'
    switch (code) {
      case 'stop_failed':
        return en ? 'Could not stop. Retry in main chat.' : '停止失败，请到主聊天重试'
      case 'stop_unavailable':
        return en ? 'Stop is not available for this Bot.' : '当前 Bot 无法停止'
      case 'action_unavailable':
        return en ? 'Open Wemux first, then try again.' : '请先打开 Wemux 主窗口再试'
      case 'host_error':
        return en ? 'Action did not complete.' : '操作未完成，请重试'
      default:
        return ''
    }
  }

  const resolveListNavigation = ({ key, index, length }) => {
    if (!Number.isInteger(length) || length <= 0) return null
    const current = Number.isInteger(index) && index >= 0 && index < length ? index : -1
    if (key === 'ArrowDown') return current < 0 ? 0 : (current + 1) % length
    if (key === 'ArrowUp') return current < 0 ? length - 1 : (current - 1 + length) % length
    if (key === 'Home') return 0
    if (key === 'End') return length - 1
    return null
  }

  return {
    STATUS_META,
    ACTIVE_STATUSES,
    statusLabel,
    statusTone,
    countBots,
    buildIslandView,
    buildDockView,
    getNoticeLabel,
    resolveListNavigation,
  }
})
