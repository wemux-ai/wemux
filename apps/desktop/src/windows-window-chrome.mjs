// [INPUT]: Host platform, Electron BrowserWindow chrome APIs, and keyboard input events.
// [OUTPUT]: Windows menu-bar hide policy that keeps the application menu (and Edit accelerators) while hiding the English top bar.
// [POS]: Pure Electron-free desktop chrome helper consumed by main.mjs; macOS/Linux window chrome stays unchanged.
// [PROTOCOL]: Update this header when policy or exports change, then check apps/desktop/AGENTS.md.

export const WINDOWS_EDIT_ACCELERATORS = Object.freeze([
  'Ctrl+C',
  'Ctrl+V',
  'Ctrl+X',
  'Ctrl+A',
  'Ctrl+Z',
  'Ctrl+Y',
  'Ctrl+Shift+Z',
])

export const resolveWindowsMenuBarPolicy = (platform = process.platform) => {
  const hideMenuBar = platform === 'win32'
  return Object.freeze({
    hideMenuBar,
    autoHideMenuBar: hideMenuBar,
    keepApplicationMenu: true,
    interceptAltMenu: hideMenuBar,
    editAccelerators: WINDOWS_EDIT_ACCELERATORS,
  })
}

export const resolveWindowsBrowserWindowChromeOptions = (platform = process.platform) => {
  const policy = resolveWindowsMenuBarPolicy(platform)
  if (!policy.hideMenuBar) return Object.freeze({})
  return Object.freeze({
    autoHideMenuBar: true,
  })
}

export const applyWindowsMenuBarVisibility = (win, platform = process.platform) => {
  const policy = resolveWindowsMenuBarPolicy(platform)
  if (!policy.hideMenuBar || !win || win.isDestroyed?.()) return false
  if (typeof win.setAutoHideMenuBar === 'function') win.setAutoHideMenuBar(true)
  if (typeof win.setMenuBarVisibility === 'function') win.setMenuBarVisibility(false)
  return true
}

export const shouldSuppressWindowsAltMenu = (input, platform = process.platform) => {
  const policy = resolveWindowsMenuBarPolicy(platform)
  if (!policy.interceptAltMenu || !input) return false
  if (input.type !== 'keyDown' && input.type !== 'keyUp') return false
  if (input.key !== 'Alt') return false
  return !input.control && !input.meta && !input.shift && !input.altGraph
}
