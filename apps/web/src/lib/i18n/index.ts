import i18n from 'i18next'
import LanguageDetector from 'i18next-browser-languagedetector'

import en from './locales/en.json'
import zh from './locales/zh.json'

export const languages = ['en', 'zh'] as const
export type Language = (typeof languages)[number]

export const languageNames: Record<Language, string> = {
  en: 'English',
  zh: '中文',
}

const resources = {
  en: { translation: en },
  zh: { translation: zh },
}

export function normalizeLanguage(input?: string | null): Language {
  if (input?.toLowerCase().startsWith('zh')) {
    return 'zh'
  }

  return 'en'
}

function syncDocumentLanguage(lang: string) {
  if (typeof document === 'undefined') {
    return
  }

  document.documentElement.lang = normalizeLanguage(lang)
}

const LANGUAGE_STORAGE_KEY = 'vibemux-language'

i18n
  .use(LanguageDetector)
  .init({
    resources,
    // Keep SSR and the first client render on English so hydration matches.
    // Browser language is applied after mount via applyDetectedLanguage().
    lng: 'en',
    fallbackLng: 'en',
    supportedLngs: languages,
    load: 'languageOnly',
    nonExplicitSupportedLngs: true,
    interpolation: {
      escapeValue: false,
    },
    detection: {
      order: ['localStorage', 'navigator'],
      // Cache only after an explicit language change so init with lng:'en'
      // does not overwrite a stored zh preference before applyDetectedLanguage().
      caches: [],
      lookupLocalStorage: LANGUAGE_STORAGE_KEY,
    },
  })

i18n.on('languageChanged', syncDocumentLanguage)
syncDocumentLanguage(i18n.resolvedLanguage ?? i18n.language)

export function detectBrowserLanguage(): Language {
  if (typeof window === 'undefined') {
    return 'en'
  }

  try {
    const stored = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)
    if (stored) {
      return normalizeLanguage(stored)
    }
  } catch {
    // Ignore storage access failures and fall through to navigator.
  }

  return normalizeLanguage(window.navigator.language)
}

export function applyDetectedLanguage() {
  const next = detectBrowserLanguage()
  if (next !== getCurrentLanguage()) {
    return i18n.changeLanguage(next)
  }

  syncDocumentLanguage(next)
  return Promise.resolve(next)
}

/**
 * 深合并追加语言资源（enterprise 商业 locale 经此注册；核心不 import enterprise）。
 * deep=true 保留已有命名空间下的其它键，overwrite=true 允许覆盖同名键。
 */
export function addI18nResources(lang: Language, bundle: Record<string, unknown>) {
  i18n.addResourceBundle(lang, 'translation', bundle, true, true)
}

export default i18n

export function changeLanguage(lang: Language) {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lang)
    }
  } catch {
    // Optional persistence; the in-memory language still updates.
  }
  return i18n.changeLanguage(lang)
}

export function getCurrentLanguage(): Language {
  return normalizeLanguage(i18n.resolvedLanguage ?? i18n.language)
}
