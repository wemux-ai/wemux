// [INPUT]: Shared macOS DMG window, icon, and background layout constants.
// [OUTPUT]: Canonical Wemux drag-to-Applications layout used by electron-builder and local hdiutil packaging.
// [POS]: Single source of truth for the styled macOS installer UI.
// [PROTOCOL]: Update this header when the DMG layout contract changes, then check apps/desktop/AGENTS.md.

const MAC_APP_NAME = 'Wemux'
const MAC_APP_BUNDLE_NAME = 'Wemux.app'
const WINDOWS_EXECUTABLE_NAME = 'Wemux'
const LINUX_EXECUTABLE_NAME = 'wemux-desktop'
const LEGACY_DESKTOP_EXECUTABLE_NAME = 'wemux-desktop'
const DMG_VOLUME_NAME = 'Wemux'
const DMG_BACKGROUND_FILE = 'assets/dmg-background.png'
const DMG_BACKGROUND_RETINA_FILE = 'assets/dmg-background@2x.png'
const DMG_WINDOW = Object.freeze({
  width: 660,
  height: 420,
})
const DMG_ICON_SIZE = 112
const DMG_ICON_TEXT_SIZE = 12
const DMG_CONTENTS = Object.freeze([
  Object.freeze({
    x: 185,
    y: 220,
    type: 'file',
    name: MAC_APP_BUNDLE_NAME,
  }),
  Object.freeze({
    x: 475,
    y: 220,
    type: 'link',
    path: '/Applications',
    name: 'Applications',
  }),
])

module.exports = {
  DMG_BACKGROUND_FILE,
  DMG_BACKGROUND_RETINA_FILE,
  DMG_CONTENTS,
  DMG_ICON_SIZE,
  DMG_ICON_TEXT_SIZE,
  DMG_VOLUME_NAME,
  DMG_WINDOW,
  LEGACY_DESKTOP_EXECUTABLE_NAME,
  LINUX_EXECUTABLE_NAME,
  MAC_APP_BUNDLE_NAME,
  MAC_APP_NAME,
  WINDOWS_EXECUTABLE_NAME,
}
