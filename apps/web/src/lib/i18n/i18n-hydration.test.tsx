import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { DownloadPage } from '../../components/download/download-page'
import downloadsManifest from '../../data/desktop-downloads.json'
import i18n, { applyDetectedLanguage, changeLanguage, detectBrowserLanguage } from './index'
import { useTranslation } from './react'

function LanguageProbe() {
  const { language } = useTranslation()
  return <span>{language}</span>
}

test('i18n initializes in English so SSR and the first client render share one language', async () => {
  await changeLanguage('en')
  assert.equal(i18n.language.startsWith('en'), true)
  const html = renderToStaticMarkup(<LanguageProbe />)
  assert.match(html, />en</)
})

test('download page SSR markup stays English and platform-neutral before browser detection', async () => {
  await changeLanguage('en')
  const html = renderToStaticMarkup(<DownloadPage manifest={downloadsManifest} />)
  assert.match(html, /Download Wemux/)
  assert.match(html, /Download for macOS/)
  assert.equal(html.includes('下载 Wemux'), false)
  assert.equal(html.includes('Your device'), false)
  assert.equal(html.includes('<img'), false)
})

test('detectBrowserLanguage prefers stored language and applyDetectedLanguage can switch after mount', async () => {
  const storage = new Map<string, string>([['vibemux-language', 'zh']])
  const originalWindow = globalThis.window
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
      },
      navigator: { language: 'en-US' },
    },
  })

  try {
    assert.equal(detectBrowserLanguage(), 'zh')
    await changeLanguage('en')
    await applyDetectedLanguage()
    assert.equal(i18n.language.startsWith('zh'), true)
  } finally {
    await changeLanguage('en')
    if (originalWindow === undefined) {
      // @ts-expect-error test cleanup for the synthetic window
      delete globalThis.window
    } else {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
    }
  }
})
