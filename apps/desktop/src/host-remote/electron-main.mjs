// [INPUT]: Dev-gated launcher flags, local relay config, macOS display/input permissions, and host/viewer renderer IPC.
// [OUTPUT]: Isolated two-window Electron spike (host capture + viewer render) and a --self-check capability probe.
// [POS]: Dev-only entry point; never imported by the shipped apps/desktop/src/main.mjs shell.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  Menu,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
} from 'electron'
import { mapInputEventToNative } from './input-keymap.mjs'
import { NativeInputController } from './native-input.mjs'
import { parseInputEvent } from './protocol.mjs'
import { createHostRemoteRelayServer } from './relay-server.mjs'

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
const SPIKE_SCHEME = 'wemux-host-spike'
const SPIKE_ORIGIN = `${SPIKE_SCHEME}://app`
const isMac = process.platform === 'darwin'
const isSelfCheck = process.argv.includes('--self-check')
const captureSmoke = process.argv.includes('--capture-smoke')
const isUiSmoke = process.argv.includes('--ui-smoke') || captureSmoke
const devGateEnabled = process.env.WEMUX_HOST_REMOTE_DEV === '1'

if (!isSelfCheck && !devGateEnabled) {
  console.error('[host-remote] dev-gated spike: run "pnpm --dir apps/desktop dev:host-remote" or set WEMUX_HOST_REMOTE_DEV=1')
  app.quit()
  process.exit(1)
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: SPIKE_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

const ASSET_CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
}

const serveSpikeAsset = async (request) => {
  const url = new URL(request.url)
  let pathname
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    return new Response('Bad Request', { status: 400 })
  }
  const relativePath = pathname === '/' ? 'host.html' : pathname.replace(/^\/+/, '')
  const targetPath = path.resolve(moduleDirectory, relativePath)
  if (targetPath !== moduleDirectory && !targetPath.startsWith(`${moduleDirectory}${path.sep}`)) {
    return new Response('Forbidden', { status: 403 })
  }
  if (!existsSync(targetPath) || !statSync(targetPath).isFile()) {
    return new Response('Not found', { status: 404 })
  }
  return new Response(readFileSync(targetPath), {
    status: 200,
    headers: {
      'Content-Type': ASSET_CONTENT_TYPES[path.extname(targetPath)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    },
  })
}

const applyWindowHardening = (window) => {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${SPIKE_ORIGIN}/`)) {
      event.preventDefault()
    }
  })
}

const getScreenRecordingStatus = () => {
  if (!isMac) {
    return 'unsupported'
  }
  try {
    return systemPreferences.getMediaAccessStatus('screen')
  } catch {
    return 'unknown'
  }
}

const getAccessibilityStatus = () => {
  if (!isMac) {
    return false
  }
  try {
    return systemPreferences.isTrustedAccessibilityClient(false)
  } catch {
    return false
  }
}

const openPermissionSettings = (target) => {
  if (!isMac) {
    return false
  }
  const pane = target === 'accessibility' ? 'Privacy_Accessibility' : target === 'screen' ? 'Privacy_ScreenCapture' : ''
  if (!pane) {
    throw new Error('unknown permission settings target')
  }
  void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`)
  return true
}

const buildPermissionSnapshot = async (nativeInput) => {
  const screenRecording = getScreenRecordingStatus()
  const electronAccessibility = getAccessibilityStatus()
  if (!isMac) {
    return {
      supported: false,
      platform: process.platform,
      screenRecording,
      accessibility: false,
      inputHelper: 'unsupported',
      helperError: null,
    }
  }

  try {
    const helperPermissions = await nativeInput.getPermissions()
    return {
      supported: true,
      platform: 'darwin',
      screenRecording,
      accessibility: electronAccessibility || helperPermissions.accessibility,
      helperAccessibility: helperPermissions.accessibility,
      screenRecordingHelper: helperPermissions.screenRecordingHelper,
      inputHelper: 'ready',
      helperError: null,
    }
  } catch (error) {
    return {
      supported: true,
      platform: 'darwin',
      screenRecording,
      accessibility: electronAccessibility,
      helperAccessibility: false,
      inputHelper: 'error',
      helperError: error instanceof Error ? error.message : String(error),
    }
  }
}

const runSelfCheck = async () => {
  const startedAt = Date.now()
  const timeout = setTimeout(() => {
    console.error('[host-remote-self-check] timed out')
    app.exit(1)
  }, 20_000)
  timeout.unref?.()
  try {
    protocol.handle(SPIKE_SCHEME, serveSpikeAsset)
    const probeWindow = new BrowserWindow({
      show: false,
      width: 480,
      height: 320,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    })
    applyWindowHardening(probeWindow)
    await probeWindow.loadURL(`${SPIKE_ORIGIN}/probe.html`)
    const webCapabilities = await probeWindow.webContents.executeJavaScript('window.__runHostRemoteProbe()', true)

    let native = { supported: false, platform: process.platform }
    if (isMac) {
      const nativeInput = new NativeInputController({
        cacheDir: path.join(app.getPath('userData'), 'host-remote-spike'),
      })
      try {
        const helperPermissions = await nativeInput.getPermissions()
        native = {
          supported: true,
          inputHelper: 'ready',
          accessibility: helperPermissions.accessibility,
          screenRecordingHelper: helperPermissions.screenRecordingHelper,
        }
      } catch (error) {
        native = {
          supported: true,
          inputHelper: 'error',
          error: error instanceof Error ? error.message : String(error),
        }
      } finally {
        nativeInput.stop()
      }
    }

    console.log('[host-remote-self-check]', JSON.stringify({
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      permissionStatus: {
        screenRecording: getScreenRecordingStatus(),
        accessibility: getAccessibilityStatus(),
      },
      native,
      webCapabilities,
      durationMs: Date.now() - startedAt,
    }, null, 2))
    probeWindow.destroy()
    clearTimeout(timeout)
    app.exit(0)
  } catch (error) {
    console.error('[host-remote-self-check] failed', error)
    clearTimeout(timeout)
    app.exit(1)
  }
}

const waitForWindowCondition = async (window, expression, timeoutMs = 6000, label = expression) => {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await window.webContents.executeJavaScript(expression, true)
      if (value) {
        return value
      }
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`ui smoke timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`)
}

const readWindowTextMap = (window, ids) => window.webContents.executeJavaScript(
  `Object.fromEntries(${JSON.stringify(ids)}.map((id) => [id, document.getElementById(id)?.textContent ?? null]))`,
  true,
)

const startHostRemoteDevApp = async () => {
  protocol.handle(SPIKE_SCHEME, serveSpikeAsset)
  Menu.setApplicationMenu(null)

  const relay = await createHostRemoteRelayServer({
    sessionId: 'host-remote-spike',
    leaseTtlMs: 15_000,
  })
  console.log(`[host-remote] local relay ready at ${relay.url} (host + viewer authenticate outbound over WebSocket)`)
  console.log(`[host-remote] relay health: ${relay.url}/health`)

  let hostWindow = null
  let viewerWindow = null
  const nativeInput = new NativeInputController({
    cacheDir: path.join(app.getPath('userData'), 'host-remote-spike'),
  })
  if (isMac) {
    void nativeInput.start().catch((error) => {
      console.warn('[host-remote] native input helper unavailable:', error instanceof Error ? error.message : String(error))
    })
  }

  const ensureHostSender = (event) => {
    if (!hostWindow || event.sender !== hostWindow.webContents) {
      throw new Error('unauthorized renderer')
    }
  }

  ipcMain.handle('host-remote:get-info', (event) => {
    ensureHostSender(event)
    const display = screen.getPrimaryDisplay()
    return {
      platform: process.platform,
      inputSupported: isMac,
      displayBounds: display.bounds,
      scaleFactor: display.scaleFactor,
      screenCaptureStatus: getScreenRecordingStatus(),
      accessibilityTrusted: getAccessibilityStatus(),
    }
  })

  ipcMain.handle('host-remote:get-permissions', async (event) => {
    ensureHostSender(event)
    return buildPermissionSnapshot(nativeInput)
  })

  ipcMain.handle('host-remote:prompt-accessibility', async (event) => {
    ensureHostSender(event)
    if (isMac) {
      try {
        systemPreferences.isTrustedAccessibilityClient(true)
      } catch {
        // The snapshot below reports the real state even if prompting fails.
      }
    }
    return buildPermissionSnapshot(nativeInput)
  })

  ipcMain.handle('host-remote:open-permission-settings', (event, args = {}) => {
    ensureHostSender(event)
    return openPermissionSettings(args?.target)
  })

  ipcMain.handle('host-remote:inject-input', async (event, args) => {
    ensureHostSender(event)
    const inputEvent = parseInputEvent(args)
    if (!inputEvent) {
      throw new Error('invalid input event')
    }
    if (!isMac) {
      return { ok: false, supported: false, reason: 'unsupported_platform' }
    }
    const nativeCommand = mapInputEventToNative(inputEvent, screen.getPrimaryDisplay().bounds)
    if (!nativeCommand) {
      return { ok: true, skipped: true, reason: 'unsupported_key' }
    }
    await nativeInput.inject(nativeCommand)
    return { ok: true }
  })

  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 1, height: 1 },
      })
      const source = sources[0]
      if (!source) {
        callback({})
        return
      }
      callback({ video: source })
    } catch (error) {
      console.warn('[host-remote] failed to resolve desktop capture source', error)
      callback({})
    }
  })

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const isHostWindow = Boolean(hostWindow && webContents === hostWindow.webContents)
    callback(isHostWindow && (permission === 'media' || permission === 'display-capture'))
  })
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    const isHostWindow = Boolean(hostWindow && webContents === hostWindow.webContents)
    return isHostWindow && (permission === 'media' || permission === 'display-capture')
  })

  const hostQuery = new URLSearchParams({
    wsUrl: relay.wsUrl,
    sessionId: relay.sessionId,
    token: relay.hostToken,
  })
  hostWindow = new BrowserWindow({
    width: 780,
    height: 720,
    title: 'Wemux Host Remote Spike - Host',
    backgroundColor: '#09090b',
    show: !isUiSmoke,
    webPreferences: {
      preload: path.join(moduleDirectory, 'host-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  })
  applyWindowHardening(hostWindow)
  hostWindow.on('closed', () => {
    hostWindow = null
  })
  await hostWindow.loadURL(`${SPIKE_ORIGIN}/host.html?${hostQuery.toString()}`)

  const viewerQuery = new URLSearchParams({
    wsUrl: relay.wsUrl,
    sessionId: relay.sessionId,
    token: relay.viewerToken,
  })
  viewerWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    title: 'Wemux Host Remote Spike - Viewer',
    backgroundColor: '#09090b',
    show: !isUiSmoke,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  })
  applyWindowHardening(viewerWindow)
  viewerWindow.on('closed', () => {
    viewerWindow = null
  })
  await viewerWindow.loadURL(`${SPIKE_ORIGIN}/viewer.html?${viewerQuery.toString()}`)

  app.on('before-quit', () => {
    nativeInput.stop()
    void relay.close()
  })

  if (isUiSmoke) {
    const cleanup = async () => {
      nativeInput.stop()
      await relay.close()
    }
    try {
      const hostSessionId = await waitForWindowCondition(
        hostWindow,
        `document.getElementById('session-id')?.textContent || ''`,
        6000,
        'host session id',
      )
      if (hostSessionId !== relay.sessionId) {
        throw new Error(`host session id mismatch: ${hostSessionId}`)
      }
      await waitForWindowCondition(
        hostWindow,
        `document.getElementById('ws-status')?.textContent === 'relay online'`,
        6000,
        'host relay online',
      )
      await waitForWindowCondition(
        viewerWindow,
        `document.getElementById('ws-status')?.textContent === 'relay online'`,
        6000,
        'viewer relay online',
      )
      const viewerId = await waitForWindowCondition(
        viewerWindow,
        `(document.getElementById('viewer-id')?.textContent || '').startsWith('viewer-') ? document.getElementById('viewer-id').textContent : ''`,
        6000,
        'viewer id',
      )
      await waitForWindowCondition(
        viewerWindow,
        `document.getElementById('host-badge')?.textContent?.includes('host online')`,
        6000,
        'viewer sees host online',
      )
      await waitForWindowCondition(
        hostWindow,
        `document.getElementById('viewer-count')?.textContent === '1'`,
        6000,
        'host sees one viewer',
      )

      await viewerWindow.webContents.executeJavaScript(`document.getElementById('request-control').click()`, true)
      await waitForWindowCondition(
        viewerWindow,
        `document.getElementById('lease-badge')?.textContent === 'you control'`,
        6000,
        'viewer control lease granted',
      )
      await waitForWindowCondition(
        hostWindow,
        `(document.getElementById('controller-id')?.textContent || '').startsWith('viewer-')`,
        6000,
        'host sees controller',
      )
      await hostWindow.webContents.executeJavaScript(`document.getElementById('revoke-control').click()`, true)
      await waitForWindowCondition(
        viewerWindow,
        `document.getElementById('lease-badge')?.textContent === 'no control'`,
        6000,
        'viewer control lease revoked',
      )

      let captureResult = null
      if (captureSmoke) {
        if (getScreenRecordingStatus() !== 'granted') {
          throw new Error('capture smoke requires macOS Screen Recording permission')
        }
        await hostWindow.webContents.executeJavaScript(`document.getElementById('start-capture').click()`, true)
        await waitForWindowCondition(
          hostWindow,
          `document.getElementById('capture-status')?.textContent?.startsWith('capturing')`,
          8000,
          'host capture start',
        )
        await waitForWindowCondition(
          viewerWindow,
          `Number((document.getElementById('stream-fps')?.textContent || '').split('/')[1] || 0) >= 3`,
          10000,
          'viewer renders 3 frames',
        )
        await new Promise((resolve) => setTimeout(resolve, 800))
        const [hostText, viewerText] = await Promise.all([
          readWindowTextMap(hostWindow, [
            'capture-status',
            'capture-resolution',
            'capture-fps',
            'capture-encode',
            'input-stats',
          ]),
          readWindowTextMap(viewerWindow, [
            'stream-resolution',
            'stream-fps',
            'stream-bitrate',
            'stream-dropped',
            'stream-encode',
            'stream-render',
            'stream-e2e',
            'stream-rtt',
            'stream-errors',
            'host-capture',
          ]),
        ])
        const canvasSample = await viewerWindow.webContents.executeJavaScript(`(() => {
          const canvas = document.getElementById('canvas')
          const context = canvas.getContext('2d')
          if (!context || !canvas.width || !canvas.height) {
            return { nonBlank: false, sampled: 0, variance: 0 }
          }
          const width = Math.min(canvas.width, 64)
          const height = Math.min(canvas.height, 64)
          const data = context.getImageData(0, 0, width, height).data
          let sum = 0
          let sumSquares = 0
          let min = 255
          let max = 0
          let count = 0
          for (let index = 0; index < data.length; index += 4) {
            const luminance = (data[index] + data[index + 1] + data[index + 2]) / 3
            sum += luminance
            sumSquares += luminance * luminance
            if (luminance < min) min = luminance
            if (luminance > max) max = luminance
            count += 1
          }
          const mean = sum / count
          const variance = sumSquares / count - mean * mean
          return {
            sampled: count,
            variance: Number(variance.toFixed(2)),
            nonBlank: max - min > 4 && variance > 0.5,
          }
        })()`, true)
        captureResult = { host: hostText, viewer: viewerText, canvasSample, relay: { ...relay.stats } }
        await hostWindow.webContents.executeJavaScript(`document.getElementById('stop-capture').click()`, true)
      }

      console.log('[host-remote-ui-smoke]', JSON.stringify({
        ok: true,
        sessionId: relay.sessionId,
        viewerId,
        lease: 'granted-then-revoked',
        captureSmoke: captureSmoke ? 'passed' : 'skipped',
        captureResult,
        relayStats: { ...relay.stats },
      }, null, 2))
      await cleanup()
      app.exit(0)
    } catch (error) {
      console.error('[host-remote-ui-smoke] failed', error)
      await cleanup()
      app.exit(1)
    }
  }
}

app.on('window-all-closed', () => {
  app.quit()
})

void app.whenReady()
  .then(async () => {
    if (isSelfCheck) {
      await runSelfCheck()
      return
    }
    await startHostRemoteDevApp()
  })
  .catch((error) => {
    console.error('[host-remote] failed to start dev spike', error)
    app.exit(1)
  })
