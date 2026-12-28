import { Link, useLocation, useNavigate } from "@tanstack/react-router"
import {
  ClipboardCheck,
  FolderGit2,
  LayoutDashboard,
  LayoutGrid,
  MessageCircle,
  PlusSquare,
  Settings,
  Workflow,
  type LucideIcon,
} from "lucide-react"
import { useApp } from "../lib/app-provider"
import { useTranslation } from "../lib/i18n/react"
import {
  isMobileBottomNavPathActive,
  MOBILE_BOTTOM_NAV_ITEMS,
  MOBILE_BOTTOM_NAV_VISIBILITY_EVENT,
  type MobileBottomNavLinkId,
} from "../lib/mobile-bottom-nav"
import { cn } from "../lib/utils"
import { useEffect, useState } from "react"

type MobileNavActionItem = {
  type: "action"
  id: "newTask"
  icon: LucideIcon
  label: string
  onClick: () => void
  active: boolean
}

type MobileNavLinkItem = {
  type: "link"
  id: MobileBottomNavLinkId
  icon: LucideIcon
  label: string
  path: string
  search?: Record<string, string | number | undefined>
  active: boolean
}

type MobileNavItem = MobileNavLinkItem | MobileNavActionItem

const MOBILE_NAV_ICONS: Record<MobileBottomNavLinkId, LucideIcon> = {
  dashboard: LayoutDashboard,
  kanban: LayoutGrid,
  workspaces: FolderGit2,
  chat: MessageCircle,
  approvals: ClipboardCheck,
  execution: Workflow,
  settings: Settings,
}

export function MobileBottomNav() {
  const { t } = useTranslation()
  const location = useLocation()
  const navigate = useNavigate()
  const { selectedProjectId } = useApp()
  const [hidden, setHidden] = useState(false)
  const isCreateTaskOpen =
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("createTask") === "1"

  useEffect(() => {
    const handleVisibilityChange = (event: Event) => {
      const detail = (event as CustomEvent<{ hidden?: boolean }>).detail
      setHidden(Boolean(detail?.hidden))
    }

    window.addEventListener(MOBILE_BOTTOM_NAV_VISIBILITY_EVENT, handleVisibilityChange)
    return () => {
      window.removeEventListener(MOBILE_BOTTOM_NAV_VISIBILITY_EVENT, handleVisibilityChange)
    }
  }, [])

  useEffect(() => {
    if (location.pathname !== "/chat") {
      setHidden(false)
    }
  }, [location.pathname])

  if (hidden) {
    return null
  }

  const items: MobileNavItem[] = MOBILE_BOTTOM_NAV_ITEMS.map((definition) => {
    if (definition.type === "action") {
      return {
        type: "action",
        id: definition.id,
        icon: PlusSquare,
        label: t(definition.labelKey),
        active: location.pathname === "/kanban" && isCreateTaskOpen,
        onClick: () =>
          void navigate({
            to: "/kanban",
            search: {
              projectId: selectedProjectId || undefined,
              taskId: undefined,
              createTask: "1",
            },
          }),
      }
    }

    const search = definition.id === "kanban"
      ? {
          projectId: selectedProjectId || undefined,
          taskId: undefined,
          createTask: undefined,
        }
      : definition.search

    return {
      type: "link",
      id: definition.id,
      icon: MOBILE_NAV_ICONS[definition.id],
      label: t(definition.labelKey),
      path: definition.path,
      search,
      active: isMobileBottomNavPathActive(location.pathname, definition.path),
    }
  })

  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-[#09090b]/80 px-1 pb-[var(--mobile-bottom-nav-safe-area)] shadow-[0_-12px_32px_rgba(0,0,0,0.32),inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-2xl backdrop-saturate-150 md:hidden"
      aria-label={t('mobile.navigation')}
    >
      <div className="grid h-[var(--mobile-bottom-nav-height)] grid-cols-8 gap-0.5">
        {items.map((item) => {
          const Icon = item.icon

          if (item.type === "action") {
            return (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                aria-label={item.label}
                aria-pressed={item.active}
                data-mobile-nav-id={item.id}
                data-active={item.active ? "true" : "false"}
                className={cn(
                  "flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 text-[9px] font-medium leading-none transition-colors duration-200 sm:text-[10px]",
                  item.active
                    ? "bg-emerald-500/18 text-emerald-300"
                    : "text-zinc-400 hover:bg-white/10 hover:text-zinc-100",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="max-w-full truncate">{item.label}</span>
              </button>
            )
          }

          return (
            <Link
              key={item.id}
              to={item.path as never}
              search={(item.search ?? {}) as never}
              aria-label={item.label}
              aria-current={item.active ? "page" : undefined}
              title={item.label}
              data-mobile-nav-id={item.id}
              data-active={item.active ? "true" : "false"}
              className={cn(
                "flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-0.5 text-[9px] font-medium leading-none transition-colors duration-200 sm:text-[10px]",
                item.active
                  ? "bg-white/12 text-zinc-50"
                  : "text-zinc-400 hover:bg-white/10 hover:text-zinc-100",
              )}
            >
              <Icon className={cn("h-4 w-4 shrink-0", item.active && "stroke-[2.3]")} />
              <span className="max-w-full truncate">{item.label}</span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
