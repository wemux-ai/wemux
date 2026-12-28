export const MOBILE_BOTTOM_NAV_VISIBILITY_EVENT = 'vibemux:mobile-bottom-nav-visibility'
export const MOBILE_SITE_HEADER_VISIBILITY_EVENT = 'vibemux:mobile-site-header-visibility'

export type MobileBottomNavLinkId =
  | 'dashboard'
  | 'kanban'
  | 'workspaces'
  | 'chat'
  | 'approvals'
  | 'execution'
  | 'settings'

export type MobileBottomNavItemDefinition =
  | {
      type: 'link'
      id: MobileBottomNavLinkId
      labelKey: string
      path: string
      search?: Record<string, string | number | undefined>
    }
  | {
      type: 'action'
      id: 'newTask'
      labelKey: string
    }

export const MOBILE_BOTTOM_NAV_ITEMS: readonly MobileBottomNavItemDefinition[] = [
  { type: 'link', id: 'dashboard', labelKey: 'nav.dashboard', path: '/dashboard' },
  { type: 'link', id: 'kanban', labelKey: 'nav.kanban', path: '/kanban' },
  { type: 'link', id: 'workspaces', labelKey: 'nav.workspaces', path: '/workspaces' },
  { type: 'link', id: 'chat', labelKey: 'nav.projectManagerAgent', path: '/chat' },
  {
    type: 'link',
    id: 'approvals',
    labelKey: 'nav.approvals',
    path: '/drive',
    search: { approvals: 1 },
  },
  { type: 'link', id: 'execution', labelKey: 'nav.workstationManagement', path: '/execution' },
  { type: 'action', id: 'newTask', labelKey: 'sidebar.newTask' },
  { type: 'link', id: 'settings', labelKey: 'nav.settings', path: '/settings' },
]

export const isMobileBottomNavPathActive = (currentPath: string, targetPath: string) => {
  if (targetPath === '/dashboard') {
    return currentPath === '/dashboard'
  }

  return currentPath === targetPath || currentPath.startsWith(`${targetPath}/`)
}

export const setMobileBottomNavHidden = (hidden: boolean) => {
  if (typeof window === 'undefined') {
    return
  }

  window.dispatchEvent(new CustomEvent(MOBILE_BOTTOM_NAV_VISIBILITY_EVENT, {
    detail: { hidden },
  }))
}

export const setMobileSiteHeaderHidden = (hidden: boolean) => {
  if (typeof window === 'undefined') {
    return
  }

  window.dispatchEvent(new CustomEvent(MOBILE_SITE_HEADER_VISIBILITY_EVENT, {
    detail: { hidden },
  }))
}
