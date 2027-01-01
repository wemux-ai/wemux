// [INPUT]: Sanitized host tray/control state (active, holder metadata), emergency-stop shortcut label, and Electron BrowserWindow/screen.
// [OUTPUT]: Pure visible indicator model + HTML builder and a small non-focusing, always-on-top controlled-state banner controller.
// [POS]: Desktop main-process resident indicator while this Mac is being remotely controlled; hides and disposes when control ends/emergency stops.
// [PROTOCOL]: 变更时更新此头部，然后检查 apps/desktop/AGENTS.md

const INDICATOR_WIDTH = 320
const INDICATOR_HEIGHT = 120
const INDICATOR_MARGIN = 16

const escapeHtml = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;')

const sanitizeLabel = (value, maxLength = 60) => {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength)
}
// Keep the holder label short enough that title + up to three body lines + shortcut line fit the fixed banner height.
const HOLDER_LABEL_MAX_LENGTH = 24

export const buildComputerHostControlIndicatorModel = (state, shortcutLabel = '') => {
  if (!state || state.active !== true) {
    return null
  }
  const holderName = sanitizeLabel(state.holderName, HOLDER_LABEL_MAX_LENGTH)
    || sanitizeLabel(state.control?.holderName, HOLDER_LABEL_MAX_LENGTH)
  const isBot = state.holderActorType === 'bot' || state.control?.holderActorType === 'bot'
  const holderLabel = holderName || (isBot ? 'BOT' : '远程设备')
  const shortcut = sanitizeLabel(shortcutLabel)
  return {
    title: isBot ? 'BOT 正在操作这台电脑' : '这台电脑正在被远程控制',
    holderLabel,
    shortcutLabel: shortcut,
    body: shortcut
      ? `${holderLabel} 正在控制。按 ${shortcut} 可立即紧急停止本机共享。`
      : `${holderLabel} 正在控制。请从托盘菜单紧急停止本机共享。`,
  }
}

export const buildComputerHostControlIndicatorHtml = (model) => {
  const title = escapeHtml(model.title)
  const body = escapeHtml(model.body)
  const shortcut = escapeHtml(model.shortcutLabel)
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .card { box-sizing: border-box; width: 100%; height: 100%; padding: 12px 14px; border-radius: 12px; background: rgba(17, 24, 39, 0.96); color: #f9fafb; border: 1px solid rgba(251, 191, 36, 0.55); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35); }
  .title { font-size: 13px; font-weight: 600; color: #fbbf24; }
  .body { margin-top: 6px; font-size: 12px; line-height: 1.45; color: #e5e7eb; }
  .shortcut { margin-top: 6px; font-size: 11px; color: #9ca3af; }
</style>
</head>
<body>
  <div class="card">
    <div class="title">${title}</div>
    <div class="body">${body}</div>
    ${shortcut ? `<div class="shortcut">紧急停止快捷键：${shortcut}</div>` : ''}
  </div>
</body>
</html>`
}

export const resolveComputerHostIndicatorBounds = (workArea) => {
  const x = Math.round((workArea?.x ?? 0) + Math.max(0, (workArea?.width ?? 1280) - INDICATOR_WIDTH - INDICATOR_MARGIN))
  const y = Math.round((workArea?.y ?? 0) + INDICATOR_MARGIN)
  return { x, y, width: INDICATOR_WIDTH, height: INDICATOR_HEIGHT }
}

export const createComputerHostControlIndicator = ({
  BrowserWindow,
  app,
  screen,
  logger = console,
} = {}) => {
  let indicatorWindow = null
  let renderedKey = ''
  let disposed = false

  const ensureWindow = () => {
    if (indicatorWindow && !indicatorWindow.isDestroyed?.()) {
      return indicatorWindow
    }
    if (typeof BrowserWindow !== 'function') {
      return null
    }
    const display = screen?.getPrimaryDisplay?.()
    const bounds = resolveComputerHostIndicatorBounds(display?.workArea)
    indicatorWindow = new BrowserWindow({
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      focusable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      fullscreenable: false,
      acceptFirstMouse: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        devTools: false,
        partition: 'wemux-control-indicator',
      },
    })
    try {
      indicatorWindow.setAlwaysOnTop?.(true, 'floating')
      indicatorWindow.setIgnoreMouseEvents?.(true)
      indicatorWindow.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true })
    } catch (error) {
      logger?.warn?.('[desktop] failed to configure control indicator window', error?.message || error)
    }
    return indicatorWindow
  }

  const hide = () => {
    renderedKey = ''
    const win = indicatorWindow
    if (!win || win.isDestroyed?.()) return
    try {
      win.hide()
    } catch {
      // Ignore hide failures during shutdown.
    }
  }

  const update = (state, shortcutLabel = '') => {
    if (disposed) return
    const model = buildComputerHostControlIndicatorModel(state, shortcutLabel)
    if (!model) {
      hide()
      return
    }
    const key = JSON.stringify({ model, shortcutLabel })
    if (key === renderedKey && indicatorWindow && !indicatorWindow.isDestroyed?.()) {
      return
    }
    renderedKey = key
    const win = ensureWindow()
    if (!win) return
    try {
      const html = buildComputerHostControlIndicatorHtml(model)
      const load = win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      if (load && typeof load.catch === 'function') {
        load.catch((error) => {
          logger?.warn?.('[desktop] failed to load control indicator html', error?.message || error)
        })
      }
      win.showInactive?.()
    } catch (error) {
      logger?.warn?.('[desktop] failed to show control indicator', error?.message || error)
    }
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    renderedKey = ''
    const win = indicatorWindow
    indicatorWindow = null
    if (!win || win.isDestroyed?.()) return
    try {
      win.destroy()
    } catch {
      // Ignore destroy failures during shutdown.
    }
  }

  return {
    update,
    dispose,
    isVisible: () => Boolean(indicatorWindow && !indicatorWindow.isDestroyed?.() && renderedKey),
    getWindow: () => indicatorWindow,
  }
}
