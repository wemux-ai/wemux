import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { AppHistoryNavButtons } from './app-history-nav'

const extractButton = (html: string, testId: string) => {
  const match = html.match(new RegExp(`<button[^>]*data-testid="${testId}"[^>]*>`))
  assert.ok(match, `missing button ${testId}`)
  return match[0]
}

test('history nav disables back and forward when there is no in-app history', () => {
  const html = renderToStaticMarkup(
    <AppHistoryNavButtons canGoBack={false} canGoForward={false} onBack={() => {}} onForward={() => {}} />,
  )
  assert.match(extractButton(html, 'app-history-back'), /disabled=""/)
  assert.match(extractButton(html, 'app-history-forward'), /disabled=""/)
  assert.match(html, /aria-label="(后退|Back)"/)
  assert.match(html, /aria-label="(前进|Forward)"/)
})

test('history nav enables only the directions with available in-app history', () => {
  const backOnly = renderToStaticMarkup(
    <AppHistoryNavButtons canGoBack canGoForward={false} onBack={() => {}} onForward={() => {}} />,
  )
  assert.doesNotMatch(extractButton(backOnly, 'app-history-back'), /disabled=""/)
  assert.match(extractButton(backOnly, 'app-history-forward'), /disabled=""/)

  const forwardOnly = renderToStaticMarkup(
    <AppHistoryNavButtons canGoBack={false} canGoForward onBack={() => {}} onForward={() => {}} />,
  )
  assert.match(extractButton(forwardOnly, 'app-history-back'), /disabled=""/)
  assert.doesNotMatch(extractButton(forwardOnly, 'app-history-forward'), /disabled=""/)

  const both = renderToStaticMarkup(
    <AppHistoryNavButtons canGoBack canGoForward onBack={() => {}} onForward={() => {}} />,
  )
  assert.doesNotMatch(extractButton(both, 'app-history-back'), /disabled=""/)
  assert.doesNotMatch(extractButton(both, 'app-history-forward'), /disabled=""/)
})

test('history nav buttons and their group are explicit no-drag hit targets for the titlebar', () => {
  const html = renderToStaticMarkup(
    <AppHistoryNavButtons canGoBack canGoForward onBack={() => {}} onForward={() => {}} />,
  )
  for (const testId of ['app-history-back', 'app-history-forward']) {
    const button = extractButton(html, testId)
    assert.match(button, /\[-webkit-app-region:no-drag\]/)
    assert.match(button, /\[app-region:no-drag\]/)
  }
  const groupTag = html.match(/<div[^>]*data-testid="app-history-nav"[^>]*>/)
  assert.ok(groupTag, 'missing history nav group')
  assert.match(groupTag[0], /\[-webkit-app-region:no-drag\]/)
  assert.match(groupTag[0], /\[app-region:no-drag\]/)
})
