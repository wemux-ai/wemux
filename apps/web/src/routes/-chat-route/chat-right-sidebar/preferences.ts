// [INPUT]: localStorage 中持久化的 Agent Chat 右侧栏偏好（open / activeTab / widthPercent）
// [OUTPUT]: 带校验与默认值的读写 helper；非法值回退默认可保证刷新后布局稳定
// [POS]: `/chat` 右栏偏好持久化层；只影响 UI 状态，不涉及会话/任务数据
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const CHAT_RIGHT_SIDEBAR_TABS = ['items', 'docs'] as const
export type ChatRightSidebarTab = (typeof CHAT_RIGHT_SIDEBAR_TABS)[number]

export type ChatRightSidebarPreferences = {
  open: boolean
  activeTab: ChatRightSidebarTab
  widthPercent: number
}

const STORAGE_KEY = 'vibemux.chat.right-sidebar'
export const CHAT_RIGHT_SIDEBAR_DEFAULT_WIDTH_PERCENT = 26
export const CHAT_RIGHT_SIDEBAR_MIN_WIDTH_PERCENT = 16
export const CHAT_RIGHT_SIDEBAR_MAX_WIDTH_PERCENT = 48

const createDefaultPreferences = (): ChatRightSidebarPreferences => ({
  open: false,
  activeTab: 'items',
  widthPercent: CHAT_RIGHT_SIDEBAR_DEFAULT_WIDTH_PERCENT,
})

const isTab = (value: unknown): value is ChatRightSidebarTab => (
  typeof value === 'string' && (CHAT_RIGHT_SIDEBAR_TABS as readonly string[]).includes(value)
)

export const normalizeChatRightSidebarWidthPercent = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return CHAT_RIGHT_SIDEBAR_DEFAULT_WIDTH_PERCENT
  }
  const clamped = Math.min(
    CHAT_RIGHT_SIDEBAR_MAX_WIDTH_PERCENT,
    Math.max(CHAT_RIGHT_SIDEBAR_MIN_WIDTH_PERCENT, value),
  )
  return Math.round(clamped * 10) / 10
}

export const readChatRightSidebarPreferences = (): ChatRightSidebarPreferences => {
  if (typeof window === 'undefined') {
    return createDefaultPreferences()
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return createDefaultPreferences()
    }
    const parsed = JSON.parse(raw) as Partial<ChatRightSidebarPreferences> | null
    if (!parsed || typeof parsed !== 'object') {
      return createDefaultPreferences()
    }
    return {
      open: typeof parsed.open === 'boolean' ? parsed.open : false,
      activeTab: isTab(parsed.activeTab) ? parsed.activeTab : 'items',
      widthPercent: normalizeChatRightSidebarWidthPercent(parsed.widthPercent),
    }
  } catch {
    return createDefaultPreferences()
  }
}

export const writeChatRightSidebarPreferences = (preferences: ChatRightSidebarPreferences) => {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      open: preferences.open,
      activeTab: isTab(preferences.activeTab) ? preferences.activeTab : 'items',
      widthPercent: normalizeChatRightSidebarWidthPercent(preferences.widthPercent),
    }))
  } catch {
    // Ignore storage failures so the sidebar remains interactive.
  }
}

/** 拖拽调整宽度时由 Group 布局回调调用：只更新宽度字段，保留当前 open/tab。 */
export const persistChatRightSidebarWidthPercent = (widthPercent: number) => {
  const current = readChatRightSidebarPreferences()
  writeChatRightSidebarPreferences({
    ...current,
    widthPercent: normalizeChatRightSidebarWidthPercent(widthPercent),
  })
}

export const CHAT_RIGHT_SIDEBAR_STORAGE_KEY = STORAGE_KEY
