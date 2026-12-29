// [INPUT]: Workspace name (or any stable workspace label) used as a color seed.
// [OUTPUT]: Deterministic Tailwind gradient classes for the compact workspace identity tile.
// [POS]: Pure presentation helper for AppSidebarWorkspaceSwitcher; keeps full literal class strings so Tailwind emits them.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

/** Full literal gradient utilities: never build these class names dynamically. */
export const WORKSPACE_TILE_THEMES = [
  'from-sky-500 to-indigo-600',
  'from-emerald-500 to-teal-700',
  'from-amber-500 to-orange-700',
  'from-rose-500 to-pink-700',
  'from-violet-500 to-purple-700',
  'from-cyan-500 to-blue-700',
] as const

export type WorkspaceTileTheme = (typeof WORKSPACE_TILE_THEMES)[number]

/**
 * Stable FNV-1a hash so the same workspace name always gets the same tile color,
 * across reloads, sidebar collapses and menu re-renders.
 */
export const getWorkspaceTileTheme = (seed?: string | null): WorkspaceTileTheme => {
  const normalized = (seed ?? '').trim() || 'WS'
  let hash = 2166136261
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return WORKSPACE_TILE_THEMES[(hash >>> 0) % WORKSPACE_TILE_THEMES.length]
}
