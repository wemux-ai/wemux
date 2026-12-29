// [INPUT]: Desktop main-frame URL, quit prompt decision payloads, locale, and worker-running / login flags.
// [OUTPUT]: Logged-out URL detection, quit-time protection bypass, idle activity shortcuts, and exit-protection dialog specs that always include Quit Now.
// [POS]: Pure Electron-free quit-guard helpers consumed by desktop-app-behavior.mjs and main.mjs; covered by node:test.
// [PROTOCOL]: Update this header when quit-guard policy or exports change, then check apps/desktop/AGENTS.md.

export const idleQuitActivity = (reason) => ({
  state: 'idle',
  runningTaskIds: [],
  queuedTaskIds: [],
  running: 0,
  queued: 0,
  taskCount: 0,
  reason,
})

/**
 * Login is a renderer concern; the desktop shell can still see the trusted
 * main-frame URL. A `/login` path means there is no authenticated local session
 * to protect on quit.
 */
export const isDesktopLoggedOutUrl = (url) => {
  if (typeof url !== 'string' || !url.trim()) return false
  try {
    const pathname = new URL(url).pathname.replace(/\/+$/, '') || '/'
    return pathname === '/login' || pathname.endsWith('/login')
  } catch {
    return false
  }
}

export const shouldBypassExitProtection = ({ loggedIn, workerRunning } = {}) => (
  loggedIn === false || workerRunning === false
)

const EXIT_PROMPT_COPY = Object.freeze({
  zh: Object.freeze({
    cancel: '取消',
    wait: '等待任务结束再退出',
    quitNow: '立即退出',
    idleTitle: '确认退出 Wemux？',
    idleDetail: '应用行为设置为“总是询问”：确认要退出 Wemux 吗？',
    protectTitle: 'Wemux 正在保护本机任务',
    busyLabel: (count) => `本机有 ${count} 个任务正在运行或排队。`,
    unknownLabel: '暂时无法确认本机任务状态。',
    waitHint: '可选择等待任务结束再退出：会立即停止接受新任务，等在途任务完成后自动退出。',
    running: '运行中',
    queued: '排队中',
    affected: '受影响任务',
    more: '等',
    title: '退出 Wemux',
  }),
  en: Object.freeze({
    cancel: 'Cancel',
    wait: 'Wait for tasks then quit',
    quitNow: 'Quit Now',
    idleTitle: 'Quit Wemux?',
    idleDetail: 'Exit protection is set to always ask. Quit Wemux now?',
    protectTitle: 'Wemux is protecting local tasks',
    busyLabel: (count) => `${count} local task(s) are running or queued.`,
    unknownLabel: 'Local task state could not be confirmed.',
    waitHint: 'Wait for tasks to finish: stop accepting new tasks now, then quit automatically when in-flight work completes.',
    running: 'running',
    queued: 'queued',
    affected: 'Affected tasks',
    more: 'more',
    title: 'Quit Wemux',
  }),
})

const isEnglishLocale = (locale) => typeof locale === 'string' && locale.toLowerCase().startsWith('en')

const exitPromptCopy = (locale) => (isEnglishLocale(locale) ? EXIT_PROMPT_COPY.en : EXIT_PROMPT_COPY.zh)

/**
 * Protection dialogs always expose Cancel / Wait / Quit Now. Idle "always ask"
 * confirmations expose Cancel / Quit Now. Choice order matches button order.
 */
export const buildExitProtectionDialog = (prompt = {}, { locale = 'zh' } = {}) => {
  const copy = exitPromptCopy(locale)
  const isIdleAlwaysPrompt = prompt.state === 'idle' && prompt.reason === 'always_confirm_idle'
  if (isIdleAlwaysPrompt) {
    return {
      kind: 'idle_confirm',
      buttons: [copy.cancel, copy.quitNow],
      choices: ['cancel', 'quit'],
      defaultId: 0,
      cancelId: 0,
      title: copy.idleTitle,
      message: copy.idleTitle,
      detail: copy.idleDetail,
    }
  }
  const stateLabel = prompt.state === 'busy'
    ? copy.busyLabel(prompt.taskCount ?? 0)
    : copy.unknownLabel
  const tasks = Array.isArray(prompt.tasks) ? prompt.tasks : []
  const joiner = isEnglishLocale(locale) ? ', ' : '、'
  const taskList = tasks.length
    ? `\n${copy.affected}${isEnglishLocale(locale) ? ': ' : '：'}${tasks.slice(0, 8).map((task) => `${task.id} (${task.state === 'running' ? copy.running : copy.queued})`).join(joiner)}${tasks.length > 8 ? ` ${copy.more}` : ''}`
    : ''
  return {
    kind: 'protect',
    buttons: [copy.cancel, copy.wait, copy.quitNow],
    choices: ['cancel', 'wait', 'quit'],
    defaultId: 0,
    cancelId: 0,
    title: copy.title,
    message: copy.protectTitle,
    detail: `${stateLabel}${taskList}\n\n${copy.waitHint}`,
  }
}

export const resolveExitPromptChoice = (dialog, response) => {
  const choices = Array.isArray(dialog?.choices) ? dialog.choices : []
  return choices[response] ?? 'cancel'
}
