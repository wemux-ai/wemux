// [INPUT]: Electron globalShortcut registry, emergency-stop callback, platform, and logger.
// [OUTPUT]: Fixed emergency-stop accelerator, platform label formatter, and fail-safe registration helper that logs failures without throwing.
// [POS]: Desktop main-process global shortcut policy for Computer local emergency stop; pure helper covered by node:test.
// [PROTOCOL]: 变更时更新此头部，然后检查 apps/desktop/AGENTS.md

export const COMPUTER_HOST_EMERGENCY_SHORTCUT = 'CommandOrControl+Alt+Shift+Escape'

export const formatComputerHostShortcutLabel = (shortcut = COMPUTER_HOST_EMERGENCY_SHORTCUT, platform = process.platform) => {
  if (shortcut !== COMPUTER_HOST_EMERGENCY_SHORTCUT) {
    return String(shortcut)
  }
  return platform === 'darwin' ? '⌘⌥⇧Esc' : 'Ctrl+Alt+Shift+Esc'
}

export const registerComputerHostEmergencyShortcut = ({
  globalShortcut,
  onEmergencyStop,
  platform = process.platform,
  logger = console,
  shortcut = COMPUTER_HOST_EMERGENCY_SHORTCUT,
} = {}) => {
  const label = formatComputerHostShortcutLabel(shortcut, platform)
  const fail = (reason) => {
    try {
      logger?.warn?.(`[desktop] failed to register ${label} emergency-stop shortcut: ${reason}`)
    } catch {
      // Logging must never break registration of other shortcuts/features.
    }
    return { registered: false, shortcut, label, reason }
  }
  if (!globalShortcut || typeof globalShortcut.register !== 'function') {
    return fail('globalShortcut unavailable')
  }
  if (typeof onEmergencyStop !== 'function') {
    return fail('emergency callback unavailable')
  }
  try {
    const registered = globalShortcut.register(shortcut, () => {
      try {
        void onEmergencyStop()
      } catch (error) {
        try {
          logger?.warn?.('[desktop] emergency-stop shortcut handler failed', error)
        } catch {
          // Ignore logging failures.
        }
      }
    })
    if (!registered) {
      return fail('accelerator already in use or rejected')
    }
    return { registered: true, shortcut, label }
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
}

export const unregisterComputerHostEmergencyShortcut = (globalShortcut, shortcut = COMPUTER_HOST_EMERGENCY_SHORTCUT) => {
  try {
    globalShortcut?.unregister?.(shortcut)
  } catch {
    // Ignore unregister failures during shutdown.
  }
}
