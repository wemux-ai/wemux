import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  CHAT_RIGHT_SIDEBAR_DEFAULT_WIDTH_PERCENT,
  CHAT_RIGHT_SIDEBAR_STORAGE_KEY,
  normalizeChatRightSidebarWidthPercent,
  persistChatRightSidebarWidthPercent,
  readChatRightSidebarPreferences,
  writeChatRightSidebarPreferences,
} from './preferences'

const createLocalStorage = () => {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
  }
}

const installWindow = (t: TestContext) => {
  const previousWindow = globalThis.window
  const localStorage = createLocalStorage()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { localStorage } as unknown as Window & typeof globalThis,
  })
  t.after(() => {
    if (previousWindow) {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow })
    } else {
      delete (globalThis as { window?: Window }).window
    }
  })
  return localStorage
}

test('readChatRightSidebarPreferences falls back to defaults when storage is empty or invalid', (t) => {
  const localStorage = installWindow(t)
  assert.deepEqual(readChatRightSidebarPreferences(), {
    open: false,
    activeTab: 'items',
    widthPercent: CHAT_RIGHT_SIDEBAR_DEFAULT_WIDTH_PERCENT,
  })

  localStorage.setItem(CHAT_RIGHT_SIDEBAR_STORAGE_KEY, '{broken')
  assert.deepEqual(readChatRightSidebarPreferences(), {
    open: false,
    activeTab: 'items',
    widthPercent: CHAT_RIGHT_SIDEBAR_DEFAULT_WIDTH_PERCENT,
  })
})

test('readChatRightSidebarPreferences validates tab, open flag and width bounds', (t) => {
  const localStorage = installWindow(t)
  localStorage.setItem(CHAT_RIGHT_SIDEBAR_STORAGE_KEY, JSON.stringify({
    open: true,
    activeTab: 'docs',
    widthPercent: 120,
  }))
  assert.deepEqual(readChatRightSidebarPreferences(), {
    open: true,
    activeTab: 'docs',
    widthPercent: 48,
  })

  localStorage.setItem(CHAT_RIGHT_SIDEBAR_STORAGE_KEY, JSON.stringify({
    open: 'yes',
    activeTab: 'unknown',
    widthPercent: 3,
  }))
  assert.deepEqual(readChatRightSidebarPreferences(), {
    open: false,
    activeTab: 'items',
    widthPercent: 16,
  })
})

test('writeChatRightSidebarPreferences and width persistence keep other fields', (t) => {
  const localStorage = installWindow(t)
  writeChatRightSidebarPreferences({ open: true, activeTab: 'docs', widthPercent: 30 })
  assert.deepEqual(JSON.parse(localStorage.getItem(CHAT_RIGHT_SIDEBAR_STORAGE_KEY) ?? '{}'), {
    open: true,
    activeTab: 'docs',
    widthPercent: 30,
  })

  persistChatRightSidebarWidthPercent(33.333)
  assert.deepEqual(readChatRightSidebarPreferences(), {
    open: true,
    activeTab: 'docs',
    widthPercent: 33.3,
  })
  persistChatRightSidebarWidthPercent(Number.NaN)
  assert.equal(normalizeChatRightSidebarWidthPercent(Number.NaN), CHAT_RIGHT_SIDEBAR_DEFAULT_WIDTH_PERCENT)
})
