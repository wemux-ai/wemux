// [INPUT]: Electron app API, host platform, packaging state, executable path, and the electron-builder appId.
// [OUTPUT]: Windows AppUserModelID resolution and application for toast notification attribution.
// [POS]: Pure Electron-free desktop policy helper consumed by main.mjs; packaged builds match electron-builder appId, dev uses process.execPath.
// [PROTOCOL]: Update this header when policy or exports change, then check apps/desktop/AGENTS.md.

import process from 'node:process'

export const WEMUX_WINDOWS_APP_USER_MODEL_ID = 'com.wemux.app'

export const resolveWindowsAppUserModelId = ({
  platform = process.platform,
  isPackaged,
  execPath = process.execPath,
} = {}) => {
  if (platform !== 'win32') return null
  return isPackaged ? WEMUX_WINDOWS_APP_USER_MODEL_ID : execPath
}

export const applyWindowsAppUserModelId = ({
  app,
  platform = process.platform,
  isPackaged = app?.isPackaged,
  execPath = process.execPath,
} = {}) => {
  const appUserModelId = resolveWindowsAppUserModelId({ platform, isPackaged, execPath })
  if (!appUserModelId) return null
  app.setAppUserModelId(appUserModelId)
  return appUserModelId
}
