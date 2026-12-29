import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  buildDesktopServerPageUrl,
  DEFAULT_DESKTOP_SERVER_URL,
  normalizeDesktopServerUrl,
  persistDesktopServerUrl,
  readDesktopServerUrl,
  readPersistedDesktopServerUrl,
} from './desktop-server-url.mjs'
import {
  DESKTOP_WEB_URL_ENV,
  evaluateNavigationPolicy,
  getRemotePartitionName,
  resolveDesktopWebTarget,
} from './desktop-web-target.mjs'

test('normalizeDesktopServerUrl accepts only credential-free HTTP origins', () => {
  assert.equal(normalizeDesktopServerUrl(' http://127.0.0.1:8989/path/ '), 'http://127.0.0.1:8989')
  assert.equal(normalizeDesktopServerUrl('https://example.com/'), 'https://example.com')
  assert.equal(normalizeDesktopServerUrl('file:///tmp/wemux'), null)
  assert.equal(normalizeDesktopServerUrl('https://user:secret@example.com'), null)
})

test('normalizeDesktopServerUrl keeps plaintext HTTP limited to loopback hosts', () => {
  assert.equal(normalizeDesktopServerUrl('http://localhost:8989'), 'http://localhost:8989')
  assert.equal(normalizeDesktopServerUrl('http://[::1]:8989'), 'http://[::1]:8989')
  assert.equal(normalizeDesktopServerUrl('http://192.168.1.10:15173'), null)
  assert.equal(normalizeDesktopServerUrl('http://selfhosted.example.com'), null)
})

test('buildDesktopServerPageUrl resolves application routes on the selected origin', () => {
  assert.equal(buildDesktopServerPageUrl('http://localhost:8989', '/login'), 'http://localhost:8989/login')
  assert.equal(buildDesktopServerPageUrl('https://selfhosted.example.com/', '/chat'), 'https://selfhosted.example.com/chat')
})

test('desktop server persistence falls back safely and writes normalized state', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'wemux-desktop-server-'))
  const configPath = path.join(directory, 'server-connection.json')

  assert.equal(readDesktopServerUrl(configPath), DEFAULT_DESKTOP_SERVER_URL)
  assert.equal(readPersistedDesktopServerUrl(configPath), null)
  assert.equal(persistDesktopServerUrl(configPath, 'http://127.0.0.1:8989/'), 'http://127.0.0.1:8989')
  assert.equal(readDesktopServerUrl(configPath), 'http://127.0.0.1:8989')
  assert.equal(readPersistedDesktopServerUrl(configPath), 'http://127.0.0.1:8989')
  assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), { serverUrl: 'http://127.0.0.1:8989' })
})

test('persisted desktop server reads reject invalid legacy values without falling back to remote', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'wemux-desktop-server-invalid-'))
  const configPath = path.join(directory, 'server-connection.json')

  writeFileSync(configPath, JSON.stringify({ serverUrl: 'http://192.168.1.10:8989' }), 'utf8')
  assert.equal(readPersistedDesktopServerUrl(configPath), null)
  assert.equal(readDesktopServerUrl(configPath), DEFAULT_DESKTOP_SERVER_URL)
})

test('selected self-host server resolves to an isolated remote target for same-origin auth redirects', () => {
  const serverUrl = 'http://127.0.0.1:8989'
  const loginUrl = buildDesktopServerPageUrl(serverUrl, '/login')
  const target = resolveDesktopWebTarget({
    env: { [DESKTOP_WEB_URL_ENV]: loginUrl },
    isPackaged: true,
  })

  assert.equal(target.mode, 'remote')
  assert.equal(target.url, 'http://127.0.0.1:8989/login')
  assert.equal(target.origin, serverUrl)
  assert.match(getRemotePartitionName(target.origin), /^persist:desktop-remote-[0-9a-f]{24}$/)
  assert.equal(evaluateNavigationPolicy({
    url: 'http://127.0.0.1:8989/login?error=please_restart_the_process',
    trustedOrigin: target.origin,
    isMainFrame: true,
  }).allowed, true)
  assert.equal(evaluateNavigationPolicy({
    url: 'https://wemux.ai/login',
    trustedOrigin: target.origin,
    isMainFrame: true,
  }).allowed, false)
})
