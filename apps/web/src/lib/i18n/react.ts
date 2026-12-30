import { useCallback, useMemo, useSyncExternalStore } from 'react'

import i18n, { normalizeLanguage, type Language } from './index'

function subscribe(onStoreChange: () => void) {
  const notify = () => onStoreChange()

  i18n.on('initialized', notify)
  i18n.on('loaded', notify)
  i18n.on('languageChanged', notify)

  return () => {
    i18n.off('initialized', notify)
    i18n.off('loaded', notify)
    i18n.off('languageChanged', notify)
  }
}

function getSnapshot() {
  return `${i18n.isInitialized ? '1' : '0'}:${i18n.resolvedLanguage ?? i18n.language}`
}

function languageFromSnapshot(snapshot: string): Language {
  return normalizeLanguage(snapshot.split(':')[1])
}

export function useTranslation() {
  // Server and the first client render both read the initialized English snapshot.
  // Browser language is applied after mount, so hydration does not see navigator/localStorage.
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const language = languageFromSnapshot(snapshot)
  const t = useCallback((...args: Parameters<typeof i18n.t>) => {
    const [key, options] = args
    if (typeof key === 'string' || Array.isArray(key)) {
      return i18n.t(key, { ...(typeof options === 'object' && options ? options : {}), lng: language })
    }
    return i18n.t(...args)
  }, [language])

  return useMemo(() => ({
    i18n,
    language,
    t,
  }), [language, t])
}
