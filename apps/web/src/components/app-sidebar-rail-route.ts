// [INPUT]: Current pathname and a destination path inside the collapsed desktop rail.
// [OUTPUT]: Pure route-active helpers: Dashboard owns "/", Bot entry owns the Bots hub and Bot chat.
// [POS]: Shared by AppSidebarRail and its node tests; keeps selected-state logic free of React imports.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

/** Same route matching as the expanded panel: "/" belongs to the dashboard tab. */
export const isSidebarRailRouteActive = (currentPath: string, path: string) => {
  return currentPath === path || (path === '/dashboard' && currentPath === '/')
}

/** The Bot entry owns the Bots hub and Bot chat routes. */
export const isSidebarRailBotEntryActive = (currentPath: string) => {
  return currentPath === '/agents' || currentPath.startsWith('/agents/') || currentPath === '/chat'
}
