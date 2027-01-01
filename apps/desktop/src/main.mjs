// [INPUT]: Electron lifecycle, `WEMUX_DESKTOP_WEB_URL`/dev URL/main-owned control-plane config, persisted desktop server selection, preload bridge, local-node-control/local-worker/computer-host/agent-cursor/overlays/updater/windows-app-identity/windows-window-chrome modules, and worker loopback APIs.
// [OUTPUT]: Desktop main-process shell: local bundled vs opt-in remote frontend window, isolated sessions, exact-origin navigation/permission/IPC policy (narrow verification subframe allowlist + about:blank restore), progress-aware remote load timeout with true-offline fallback, tray (mode switch, onboarding entry when the local node is missing, independent top-island/left-dock toggles, and window-mode-independent exit-wait cancel/retry), deep links, main-bound first-run installer, quit guard that allows exit when logged out or the local worker is not running and always offers Quit Now on protection dialogs, exit intake pause + verified exit node stop, Windows toast app identity, Windows menu-bar hiding that keeps Edit accelerators, and updater gating.
// [POS]: Electron main entry (`apps/desktop/src/main.mjs`); policy primitives live in `desktop-web-target.mjs`, `desktop-server-url.mjs`, and `app-protocol.mjs`; renderer bridge stays sandboxed in `preload.cjs`.
// [PROTOCOL]: Update this header when main-process shell responsibilities or security boundaries change, then check apps/desktop/AGENTS.md.

import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  protocol,
  screen,
  session,
  shell,
  Tray,
} from 'electron'
import updater from 'electron-updater'
import { createAppProtocolResponse } from './app-protocol.mjs'
import {
  buildDesktopServerPageUrl,
  DEFAULT_DESKTOP_SERVER_URL,
  normalizeDesktopServerUrl,
  persistDesktopServerUrl,
  readPersistedDesktopServerUrl,
} from './desktop-server-url.mjs'
import {
  WORKER_HOST,
  buildEnvironmentWorkerPortCandidates,
  buildHostNativeWorkerEnv,
  buildMainBoundInstallRequest,
  ensureLocalWorker,
  inspectLocalWorkerInstallation,
  installLocalWorker,
  pairLocalWorkerWithCode,
  probeWorker,
  resolveDesktopControlPlaneOrigin,
  resolveDesktopInspectEnvironment,
  resolveDesktopInstallerChannel,
  resolveDesktopWorkerEnvironment,
} from './local-worker.mjs'
import {
  deriveControlPlaneConnectionFromStatus,
  resolveManagedLocalNodeTarget,
  startLocalNodeWithVerification,
  stopLocalNodeProcess,
} from './local-node-control.mjs'
import {
  createComputerHostIpcHandler,
  isComputerHostCommand,
  parseHostTrayState,
  requestWorkerHostApi,
} from './computer-host.mjs'
import {
  COMPUTER_HOST_EMERGENCY_SHORTCUT,
  formatComputerHostShortcutLabel,
  registerComputerHostEmergencyShortcut,
  unregisterComputerHostEmergencyShortcut,
} from './computer-host-shortcuts.mjs'
import { createComputerHostControlIndicator } from './computer-host-control-indicator.mjs'
import {
  createDesktopUpdateController,
  requestLocalWorkerActivity,
} from './desktop-updater.mjs'
import {
  DESKTOP_SCHEME,
  DESKTOP_WEB_URL_ENV,
  DEFAULT_DEV_WEB_URL,
  authorizeDesktopIpc,
  buildLocalFallbackUrl,
  evaluateNavigationPolicy,
  evaluatePermissionDecision,
  getRemoteLoadDeadline,
  getRemotePartitionName,
  getUrlOrigin,
  resolveDesktopWebTarget,
  resolveExternalHttpUrl,
  resolveLocalWebTarget,
  shouldTriggerRemoteLoadTimeout,
} from './desktop-web-target.mjs'
import {
  APP_BEHAVIOR_COMMANDS,
  authorizeAppBehaviorCommand,
  createAppBehaviorController,
  resolveExitWaitTrayAction,
  serializeAppBehaviorState,
} from './desktop-app-behavior.mjs'
import {
  buildExitProtectionDialog,
  isDesktopLoggedOutUrl,
  resolveExitPromptChoice,
} from './desktop-quit-guard.mjs'
import {
  AGENT_CURSOR_PARTITION,
  createAgentCursorOverlay,
  createWorkerAgentCursorBridge,
} from './agent-cursor/index.mjs'
import { createDesktopOverlays } from './overlays/desktop-overlays.mjs'
import { createDesktopOverlayHost } from './overlays/desktop-overlay-host.mjs'
import { applyWindowsAppUserModelId } from './windows-app-identity.mjs'
import {
  applyWindowsMenuBarVisibility,
  resolveWindowsBrowserWindowChromeOptions,
  shouldSuppressWindowsAltMenu,
} from './windows-window-chrome.mjs'

const { autoUpdater } = updater
const DEEP_LINK_SCHEME = 'wemux'
const DEFAULT_BOUNDS = { width: 1440, height: 960 }
const DEV_LOAD_RETRY_DELAY_MS = 750
const DEV_LOAD_MAX_ATTEMPTS = 4
const MEETING_MODELS = {
  'moss-transcribe': {
    fileName: 'moss-transcribe-q4_k.gguf',
    sizeBytes: 535272448,
    sha256: 'ac22065a8f9ad10416262a950e9e87e4e6b51ef90e07a42a1a62cb718a12623b',
    url: 'https://huggingface.co/mudler/moss-transcribe.cpp-gguf/resolve/main/moss-transcribe-q4_k.gguf?download=true',
  },
  'minicpm5-value': {
    fileName: 'MiniCPM5-1B-Q4_K_M.gguf',
    sizeBytes: 688065920,
    sha256: '81b64d05a23b17b34c475f42b3e72fbde62d4b92cc34541f7a8031d0752deafa',
    url: 'https://huggingface.co/openbmb/MiniCPM5-1B-GGUF/resolve/main/MiniCPM5-1B-Q4_K_M.gguf?download=true',
  },
}
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
const desktopRoot = path.resolve(moduleDirectory, '..')
const isMac = process.platform === 'darwin'
const hostEmergencyShortcutLabel = formatComputerHostShortcutLabel(COMPUTER_HOST_EMERGENCY_SHORTCUT, process.platform)
// Keep the runtime application identity aligned with the product name in dev
// and packaged builds (macOS Dock/menu/About panel read this name), while
// preserving the existing userData directory so dev login/cookies survive.
const preservedUserDataPath = (() => {
  try {
    return app.getPath('userData')
  } catch {
    return ''
  }
})()
app.setName('Wemux')
// Windows toast notifications are attributed through AppUserModelID; packaged
// builds must match electron-builder's appId (also written to the Start Menu
// shortcut by NSIS), while dev uses Electron's executable path.
applyWindowsAppUserModelId({ app })
if (preservedUserDataPath) {
  try {
    if (app.getPath('userData') !== preservedUserDataPath) {
      app.setPath('userData', preservedUserDataPath)
    }
  } catch {
    // Keep Electron's default path if it cannot be overridden before ready.
  }
}

const resolveAppIconPath = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.resolve(desktopRoot, 'assets/icons/icon.png')

const appBehaviorStatePath = () => path.join(app.getPath('userData'), 'app-behavior.json')
const loadAppBehaviorState = () => {
  try {
    const raw = readFileSync(appBehaviorStatePath(), 'utf8')
    appBehaviorController = createAppBehaviorController({ state: raw })
  } catch (error) {
    if (error?.code !== 'ENOENT') console.warn('[desktop] failed to load app behavior state; using defaults', error)
  }
}
const persistAppBehaviorState = () => {
  try {
    writeFileSync(appBehaviorStatePath(), `${serializeAppBehaviorState(appBehaviorController.persistSnapshot())}\n`)
  } catch (error) {
    console.warn('[desktop] failed to persist app behavior state', error)
  }
}
const applyAppBehaviorScopeForTarget = (target) => {
  const nextScopeKey = `${target.mode}:${target.origin}`
  if (appBehaviorController.getSnapshot().scopeKey !== nextScopeKey) {
    appBehaviorController.setScope(nextScopeKey)
    void clearExitDrainAndResumeIntake('scope_changed')
  }
}

process.on('uncaughtException', (error) => console.error('[desktop] uncaught main-process error', error))
process.on('unhandledRejection', (error) => console.error('[desktop] unhandled main-process rejection', error))
console.log(`[desktop] Electron ${process.versions.electron ?? 'unavailable'} process type: ${process.type ?? 'browser'}`)

protocol.registerSchemesAsPrivileged([
  {
    scheme: DESKTOP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

let mainWindow = null
let tray = null
let desktopOverlays = null
let desktopOverlayHost = null
let computerHostControlIndicator = null
let agentCursorOverlay = null
let agentCursorWorkerBridge = null
let isQuitting = false
let quitFlowInProgress = false
let quitFinalizing = false
let relaunchAfterQuit = false
let drainingTimer = null
let drainGeneration = 0
let exitIntakePause = null
let appBehaviorController = createAppBehaviorController()
let pendingDeepLinks = []
let windowMode = 'local'
let windowTrustedOrigin = ''
let localWebTarget = resolveLocalWebTarget({ isPackaged: false, devUrl: DEFAULT_DEV_WEB_URL })
let configuredRemoteTarget = null
let activeDesktopServerUrl = DEFAULT_DESKTOP_SERVER_URL
let remoteFallbackInfo = null
let windowSwitchInProgress = false
let lastExternalOpen = { url: '', at: 0 }
let workerTrayStatus = {
  running: false,
  online: false,
  stoppedByUser: false,
  localNodeRuntimeState: 'unknown',
  controlPlaneConnection: 'unknown',
  host: WORKER_HOST,
  port: null,
  environment: null,
  reason: null,
}
let localWorkerEnsurePromise = null
let trackedDevWorker = null
let stateSaveTimer = null
let hostTrayState = parseHostTrayState(null)
let hostTrayStateSerialized = JSON.stringify(hostTrayState)
let lastHostPendingApprovalNoticeKey = ''
const meetingModelJobs = new Map()
let meetingRuntime = null
let meetingRuntimeStarting = null

const desktopServerConnectionPath = () => path.join(app.getPath('userData'), 'server-connection.json')

const resolveDesktopServerTarget = (serverUrl, pathname = '/chat') => {
  try {
    const pageUrl = buildDesktopServerPageUrl(serverUrl, pathname)
    const target = resolveDesktopWebTarget({
      env: { [DESKTOP_WEB_URL_ENV]: pageUrl },
      isPackaged: app.isPackaged,
    })
    return target.mode === 'remote' ? target : null
  } catch {
    return null
  }
}

const meetingRuntimeBinaryPath = () => {
  const binaryName = process.platform === 'win32' ? 'wemux-meeting-runtime.exe' : 'wemux-meeting-runtime'
  if (app.isPackaged) return path.join(process.resourcesPath, 'meeting-runtime', binaryName)
  const buildRoot = path.resolve(desktopRoot, '../meeting-runtime/native/build')
  const releaseRoot = process.platform === 'win32' ? path.join(buildRoot, 'Release') : buildRoot
  return path.join(releaseRoot, binaryName)
}

const meetingRuntimeBinaryAvailable = () => existsSync(meetingRuntimeBinaryPath())

const meetingModelsDirectory = () => {
  const directory = path.join(app.getPath('userData'), 'meeting-models')
  mkdirSync(directory, { recursive: true })
  return directory
}

const meetingModelState = (id, overrides = {}) => {
  const model = MEETING_MODELS[id]
  const target = path.join(meetingModelsDirectory(), model.fileName)
  const metadataPath = `${target}.json`
  let downloadedBytes = 0
  let ready = false
  try {
    downloadedBytes = statSync(target).size
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'))
    ready = downloadedBytes === model.sizeBytes && metadata.sha256 === model.sha256
  } catch {}
  return {
    id,
    status: overrides.status || (ready ? 'ready' : 'not-downloaded'),
    downloadedBytes: overrides.downloadedBytes ?? (ready ? model.sizeBytes : downloadedBytes),
    totalBytes: model.sizeBytes,
    error: overrides.error ?? null,
    path: ready ? target : null,
    inferenceReady: ready && meetingRuntime?.ready === true,
    inferenceBackendAvailable: meetingRuntimeBinaryAvailable(),
    inferenceStatus: !ready
      ? 'model-not-downloaded'
      : !meetingRuntimeBinaryAvailable()
        ? 'backend-unavailable'
        : meetingRuntime?.ready === true ? 'ready' : 'not-loaded',
  }
}

const meetingModelsStatus = () => ({
  supported: true,
  platform: 'desktop',
  models: Object.keys(MEETING_MODELS).map((id) => meetingModelState(id, meetingModelJobs.get(id))),
})

const hashFile = (filePath, hash) => new Promise((resolve, reject) => {
  const input = createReadStream(filePath)
  input.on('data', (chunk) => hash.update(chunk))
  input.once('error', reject)
  input.once('end', resolve)
})

const writeMeetingModel = async (id, onProgress) => {
  const model = MEETING_MODELS[id]
  const directory = meetingModelsDirectory()
  const target = path.join(directory, model.fileName)
  const temporary = `${target}.download`
  let offset = 0
  try {
    offset = statSync(temporary).size
  } catch {}
  if (offset > model.sizeBytes) {
    unlinkSync(temporary)
    offset = 0
  }
  if (offset === model.sizeBytes) {
    const completeHash = createHash('sha256')
    await hashFile(temporary, completeHash)
    const actualHash = completeHash.digest('hex')
    if (actualHash === model.sha256) {
      renameSync(temporary, target)
      writeFileSync(`${target}.json`, JSON.stringify({ sha256: actualHash, sizeBytes: model.sizeBytes }))
      onProgress(model.sizeBytes)
      return meetingModelState(id)
    }
    unlinkSync(temporary)
    offset = 0
  }

  let response = await fetch(model.url, {
    redirect: 'follow',
    headers: offset > 0 ? { Range: `bytes=${offset}-`, 'Accept-Encoding': 'identity' } : { 'Accept-Encoding': 'identity' },
  })
  if (!response.ok && offset > 0 && response.status === 416) {
    await response.body?.cancel().catch(() => {})
    unlinkSync(temporary)
    offset = 0
    response = await fetch(model.url, { redirect: 'follow', headers: { 'Accept-Encoding': 'identity' } })
  }
  if (!response.ok || !response.body) throw new Error(`model download failed (${response.status})`)

  let append = offset > 0 && response.status === 206
  if (append) {
    const rangeStart = Number(/^bytes\s+(\d+)-/i.exec(response.headers.get('content-range') || '')?.[1])
    if (!Number.isFinite(rangeStart) || rangeStart !== offset) append = false
  }
  if (!append && offset > 0) {
    // Some mirrors ignore Range. Restart cleanly instead of corrupting the artifact.
    await response.body.cancel().catch(() => {})
    unlinkSync(temporary)
    offset = 0
    response = await fetch(model.url, { redirect: 'follow', headers: { 'Accept-Encoding': 'identity' } })
    if (!response.ok || !response.body) throw new Error(`model download failed (${response.status})`)
  }

  const hash = createHash('sha256')
  let received = append ? offset : 0
  if (append) await hashFile(temporary, hash)
  onProgress(received)
  const output = createWriteStream(temporary, { flags: append ? 'a' : 'w' })
  const reader = response.body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = Buffer.from(value)
      hash.update(chunk)
      received += chunk.length
      if (!output.write(chunk)) await new Promise((resolve, reject) => {
        output.once('drain', resolve)
        output.once('error', reject)
      })
      onProgress(received)
    }
    await new Promise((resolve, reject) => {
      output.once('error', reject)
      output.end(resolve)
    })
    const actualHash = hash.digest('hex')
    if (received !== model.sizeBytes) throw new Error(`model size mismatch (${received} bytes)`)
    if (actualHash !== model.sha256) throw new Error('model SHA-256 verification failed')
    renameSync(temporary, target)
    writeFileSync(`${target}.json`, JSON.stringify({ sha256: actualHash, sizeBytes: received }))
  } catch (error) {
    output.destroy()
    // Preserve the partial file so the next download request can resume it.
    throw error
  }
  return meetingModelState(id)
}

const decodeRuntimePayload = (value) => Buffer.from(value, 'base64').toString('utf8')

const parseRuntimeResponse = (line) => {
  const fields = line.split('\t')
  if (fields.length < 3 || (fields[0] !== 'OK' && fields[0] !== 'ERROR')) return null
  return { status: fields[0], requestId: fields[1], payload: decodeRuntimePayload(fields[2]) }
}

const rejectRuntimeRequests = (error) => {
  if (!meetingRuntime) return
  for (const request of meetingRuntime.pending.values()) {
    clearTimeout(request.timer)
    request.reject(error)
  }
  meetingRuntime.pending.clear()
}

const stopMeetingRuntime = () => {
  if (!meetingRuntime) return
  const current = meetingRuntime
  const error = new Error('本地端侧 Runtime 已停止')
  for (const request of current.pending.values()) {
    clearTimeout(request.timer)
    request.reject(error)
  }
  current.pending.clear()
  meetingRuntime = null
  current.readline.close()
  current.child.kill()
}

const ensureMeetingRuntime = async () => {
  if (meetingRuntime?.ready) return meetingRuntime
  if (meetingRuntimeStarting) return meetingRuntimeStarting
  if (!meetingRuntimeBinaryAvailable()) throw new Error('桌面端本地 GGUF Runtime 未安装')
  for (const id of Object.keys(MEETING_MODELS)) {
    if (meetingModelState(id).status !== 'ready') throw new Error('请先下载并校验两个端侧模型')
  }

  meetingRuntimeStarting = new Promise((resolve, reject) => {
    const models = Object.fromEntries(Object.entries(MEETING_MODELS).map(([id, model]) => {
      const target = path.join(meetingModelsDirectory(), model.fileName)
      return [id, target]
    }))
    const child = spawn(meetingRuntimeBinaryPath(), [models['moss-transcribe'], models['minicpm5-value']], {
      cwd: path.dirname(meetingRuntimeBinaryPath()),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const readline = createInterface({ input: child.stdout })
    const pending = new Map()
    const state = { child, readline, pending, ready: false, nextRequestId: 1 }
    meetingRuntime = state
    const fail = (error) => {
      for (const request of pending.values()) {
        clearTimeout(request.timer)
        request.reject(error)
      }
      pending.clear()
      if (meetingRuntime === state) meetingRuntime = null
      if (!state.ready) reject(error)
    }
    child.stderr.on('data', (chunk) => console.warn(`[meeting-runtime] ${String(chunk).trimEnd()}`))
    child.once('error', fail)
    child.once('exit', (code, signal) => {
      const error = new Error(`本地端侧 Runtime 已退出（${code ?? signal ?? 'unknown'}）`)
      for (const request of pending.values()) {
        clearTimeout(request.timer)
        request.reject(error)
      }
      pending.clear()
      if (meetingRuntime === state) meetingRuntime = null
      if (!state.ready) reject(error)
    })
    readline.on('line', (line) => {
      if (line === 'READY') {
        state.ready = true
        resolve(state)
        return
      }
      const response = parseRuntimeResponse(line)
      if (!response) return
      const request = pending.get(response.requestId)
      if (!request) return
      pending.delete(response.requestId)
      clearTimeout(request.timer)
      if (response.status === 'OK') request.resolve(response.payload)
      else request.reject(new Error(response.payload || '本地端侧 Runtime 请求失败'))
    })
  }).finally(() => {
    meetingRuntimeStarting = null
  })
  return meetingRuntimeStarting
}

const sendMeetingRuntimeCommand = async (command, fields, timeoutMs = 180_000) => {
  const state = await ensureMeetingRuntime()
  const requestId = String(state.nextRequestId++)
  const encodedFields = fields.map((field) => Buffer.from(String(field), 'utf8').toString('base64'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(requestId)
      reject(new Error('本地端侧 Runtime 响应超时'))
    }, timeoutMs)
    state.pending.set(requestId, { resolve, reject, timer })
    state.child.stdin.write(`${command}\t${requestId}\t${encodedFields.join('\t')}\n`)
  })
}

const parseMossTranscript = (raw, startedAtMs, endedAtMs) => {
  const segments = []
  const pattern = /\[(\d+(?:\.\d+)?)\]\[(S\d+)\]([\s\S]*?)(?=\[\d+(?:\.\d+)?\]|$)/g
  let match
  while ((match = pattern.exec(raw)) !== null) {
    const transcript = match[3].trim()
    if (!transcript) continue
    const nextMarker = /\[(\d+(?:\.\d+)?)\]/.exec(raw.slice(pattern.lastIndex))
    const startOffset = Number(match[1])
    const endOffset = nextMarker ? Number(nextMarker[1]) : Math.max(startOffset + 1, (endedAtMs - startedAtMs) / 1000)
    segments.push({
      startedAt: new Date(startedAtMs + startOffset * 1000).toISOString(),
      endedAt: new Date(startedAtMs + endOffset * 1000).toISOString(),
      transcript,
      speakerId: match[2],
    })
  }
  if (segments.length > 0) return segments
  const fallback = raw.replace(/\[(?:\d+(?:\.\d+)?|S\d+)\]/g, ' ').replace(/\s+/g, ' ').trim()
  return fallback ? [{
    startedAt: new Date(startedAtMs).toISOString(),
    endedAt: new Date(endedAtMs).toISOString(),
    transcript: fallback,
  }] : []
}

const transcribeMeetingAudio = async ({ audioBase64, startedAtMs, endedAtMs, brainContext }) => {
  if (typeof audioBase64 !== 'string' || audioBase64.length > 16_000_000) throw new Error('本地音频片段过大')
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) throw new Error('本地音频时间戳无效')
  const temporary = path.join(app.getPath('temp'), `wemux-meeting-${process.pid}-${Date.now()}.wav`)
  try {
    writeFileSync(temporary, Buffer.from(audioBase64, 'base64'), { mode: 0o600 })
    const raw = await sendMeetingRuntimeCommand('TRANSCRIBE', [temporary])
    const segments = []
    for (const segment of parseMossTranscript(raw, startedAtMs, endedAtMs)) {
      const verdictRaw = await sendMeetingRuntimeCommand('JUDGE', [segment.transcript, String(brainContext || '').slice(0, 8_000)])
      let verdict = { valuable: false, valueLabel: null, confidence: 0, channels: [] }
      try {
        const parsed = JSON.parse(verdictRaw)
        verdict = {
          valuable: parsed.valuable === true,
          valueLabel: typeof parsed.valueLabel === 'string' ? parsed.valueLabel : null,
          confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0)),
          channels: Array.isArray(parsed.channels) ? parsed.channels : [],
        }
      } catch {}
      segments.push({ ...segment, ...verdict })
    }
    return { segments }
  } finally {
    try { unlinkSync(temporary) } catch {}
  }
}

const windowStatePath = () => path.join(app.getPath('userData'), 'window-state.json')

const readWindowState = () => {
  try {
    const value = JSON.parse(readFileSync(windowStatePath(), 'utf8'))
    if (!Number.isFinite(value.width) || !Number.isFinite(value.height)) return DEFAULT_BOUNDS
    return value
  } catch {
    return DEFAULT_BOUNDS
  }
}

const isVisibleOnAnyDisplay = (bounds) => screen.getAllDisplays().some((display) => {
  const area = display.workArea
  return bounds.x < area.x + area.width
    && bounds.x + bounds.width > area.x
    && bounds.y < area.y + area.height
    && bounds.y + bounds.height > area.y
})

const resolveWindowState = () => {
  const saved = readWindowState()
  if (!Number.isFinite(saved.x) || !Number.isFinite(saved.y) || !isVisibleOnAnyDisplay(saved)) {
    return { ...DEFAULT_BOUNDS, maximized: Boolean(saved.maximized) }
  }
  return saved
}

const persistWindowState = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const bounds = mainWindow.isMaximized() ? mainWindow.getNormalBounds() : mainWindow.getBounds()
  try {
    writeFileSync(windowStatePath(), JSON.stringify({ ...bounds, maximized: mainWindow.isMaximized() }))
  } catch (error) {
    console.warn('[desktop] failed to persist window state', error)
  }
}

const scheduleWindowStateSave = () => {
  clearTimeout(stateSaveTimer)
  stateSaveTimer = setTimeout(persistWindowState, 250)
}

const showMainWindow = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

const toggleMainWindow = () => {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide()
  else showMainWindow()
}

const sendRendererEvent = (channel, payload) => {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return false
  if (windowMode === 'remote') return false
  mainWindow.webContents.send(channel, payload)
  return true
}

const openExternalHttpUrl = (url) => {
  const externalUrl = resolveExternalHttpUrl(url)
  if (!externalUrl) return false
  const now = Date.now()
  if (lastExternalOpen.url === externalUrl && now - lastExternalOpen.at < 1_000) return true
  lastExternalOpen = { url: externalUrl, at: now }
  void shell.openExternal(externalUrl).catch((error) => {
    console.warn('[desktop] failed to open external url', error)
  })
  return true
}

const dispatchDeepLinks = (urls) => {
  const normalized = urls.filter((url) => typeof url === 'string' && url.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}://`))
  if (normalized.length === 0) return
  showMainWindow()
  if (!sendRendererEvent('wemux:deep-link', normalized)) pendingDeepLinks.push(...normalized)
}

const takeDeepLinksFromArgv = (argv) => argv.filter((value) => value.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}://`))

const resolveWorkerProbeEnvironment = () => resolveDesktopWorkerEnvironment({
  isPackaged: app.isPackaged,
  explicitEnvironment: process.env.WEMUX_DESKTOP_WORKER_ENV || process.env.WEMUX_WORKER_PORT_PROFILE,
  releaseChannel: process.env.WEMUX_DESKTOP_RELEASE_CHANNEL,
  nodeEnv: process.env.NODE_ENV,
})

const inspectCurrentChannelWorkerInstallation = () => inspectLocalWorkerInstallation({
  env: process.env,
  platform: process.platform,
  environment: resolveDesktopInspectEnvironment({ env: process.env, isPackaged: app.isPackaged }),
})

const getWorkerProbeCandidates = () => buildEnvironmentWorkerPortCandidates({
  environment: resolveWorkerProbeEnvironment(),
})

const readLocalWorkerStatusPayload = async (port, timeoutMs = 1_200) => {
  if (!Number.isInteger(port) || port <= 0) return null
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/status`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

const probeWorkerStatus = async () => {
  const candidates = getWorkerProbeCandidates()
  const probe = await probeWorker({ candidates })
  let installation = { cliPath: null, serviceInstalls: [], devWorker: null, paired: false, executorId: null }
  try {
    installation = inspectCurrentChannelWorkerInstallation()
  } catch (error) {
    console.warn('[desktop] failed to inspect local worker installation during probe', error)
  }
  const installed = Boolean(installation.cliPath || installation.devWorker || installation.serviceInstalls?.length)
  let controlPlaneConnection = 'unknown'
  if (probe.running && probe.port) {
    const statusPayload = await readLocalWorkerStatusPayload(probe.port)
    controlPlaneConnection = deriveControlPlaneConnectionFromStatus(statusPayload)
  }
  const previousReason = workerTrayStatus.reason
  const previousError = workerTrayStatus.error ?? null
  const wasPersistedStopped = appBehaviorController.getSnapshot().localNodeDesiredState === 'stopped'
  if (!probe.running && wasPersistedStopped) {
    controlPlaneConnection = 'disconnected'
  }
  const observedOfflineReason = probe.running
    ? undefined
    : (wasPersistedStopped
      ? 'stopped_verified'
      : (!installed
        ? 'not_installed'
        : (previousReason === 'start_failed' || previousError ? 'start_failed' : 'worker_not_running')))
  const observation = appBehaviorController.observeLocalNode({
    workerRunning: probe.running,
    controlPlaneConnection,
    reason: observedOfflineReason,
    installed,
    nowMs: Date.now(),
  })
  const snapshot = appBehaviorController.getSnapshot()
  if (wasPersistedStopped && snapshot.localNodeDesiredState === 'running') {
    persistAppBehaviorState()
  }
  const nextReason = probe.running
    ? (snapshot.controlPlaneConnection === 'disconnected' ? 'control_plane_disconnected' : null)
    : (snapshot.stoppedByUser
      ? 'stopped_by_user'
      : (snapshot.localNodeReason || observedOfflineReason || 'offline'))
  const nextError = probe.running || observedOfflineReason === 'not_installed' || observedOfflineReason === 'stopped_verified'
    ? null
    : previousError
  workerTrayStatus = {
    ...workerTrayStatus,
    running: probe.running,
    online: probe.running,
    stoppedByUser: snapshot.stoppedByUser,
    localNodeRuntimeState: observation.applied ? observation.runtimeState : snapshot.localNodeRuntimeState,
    controlPlaneConnection: observation.applied ? observation.controlPlaneConnection : snapshot.controlPlaneConnection,
    host: probe.host,
    port: probe.port,
    environment: probe.environment,
    installed,
    paired: Boolean(installation.paired),
    executorId: installation.executorId ?? workerTrayStatus.executorId ?? null,
    reason: nextReason,
    candidates: candidates.map((candidate) => candidate.port),
    error: nextError,
    startedBy: probe.running ? workerTrayStatus.startedBy ?? null : null,
    checkedAtMs: Date.now(),
  }
  agentCursorWorkerBridge?.setPort(workerTrayStatus.running ? workerTrayStatus.port : null)
  return workerTrayStatus
}

const workerStatus = () => probeWorkerStatus()

async function resolveLocalWorkerPortForHostApi() {
  // The tray probe already tracks the live worker port; when offline it
  // falls back to the first candidate, and a local request fails fast
  // instead of blocking IPC on a full port scan.
  return typeof workerTrayStatus.port === 'number' ? workerTrayStatus.port : null
}

const LOCAL_NODE_REASON_LABELS = {
  not_installed: '未安装',
  not_paired: '未配对',
  start_failed: '启动失败',
  stopped_by_user: '已手动停止',
  stopped_verified: '已手动停止',
  tasks_active: '有任务运行中，暂不能停止',
  activity_unknown: '任务状态未知，未停止',
  ownership_unverified: '无法确认已停止（未找到应用管理的节点）',
  no_managed_local_node: '无法确认已停止（未找到应用管理的节点）',
  worker_port_still_open: '无法确认已停止（端口仍可连接）',
  process_still_running: '无法确认已停止（进程仍在运行）',
  process_state_unknown: '无法确认已停止（进程状态未知）',
  auto_revive_risk: '无法确认已停止（可能自动重启）',
  stop_command_failed: '无法确认已停止（停止命令执行失败）',
  probe_failed: '无法确认已停止（本机端口探测失败）',
  stop_not_verified: '无法确认已停止',
  stale_session: '会话已切换，未确认停止',
  worker_not_running: '未运行',
  not_running: '未运行',
  connect_failed: '本机进程已运行，但控制面连接失败',
  status_unverified: '启动未确认',
  control_plane_disconnected: '仅已断开控制面（本机进程仍在运行）',
}

const describeWorkerTrayStatus = () => {
  const snapshot = appBehaviorController.getSnapshot()
  const location = workerTrayStatus.port
    ? `${workerTrayStatus.environment ? `${workerTrayStatus.environment}:` : ''}${workerTrayStatus.port}`
    : ''
  if (workerTrayStatus.running) {
    if (snapshot.localNodeDesiredState === 'stopped' && snapshot.localNodeRuntimeState === 'running') {
      return `本地 Worker: 本机进程仍在运行（已手动停止未生效）${location ? ` (${location})` : ''}`
    }
    if (snapshot.controlPlaneConnection === 'disconnected') {
      return `本地 Worker: 仅已断开控制面，本机进程仍在运行${location ? ` (${location})` : ''}`
    }
    if (snapshot.controlPlaneConnection === 'unpaired') {
      return `本地 Worker: 运行中（未配对）${location ? ` (${location})` : ''}`
    }
    return `本地 Worker: 在线${location ? ` (${location})` : ''}`
  }
  if (snapshot.stoppedByUser) {
    return '本地 Worker: 已手动停止（不会自动启动）'
  }
  const lastOutcome = snapshot.lastStopOutcome
  if (lastOutcome && lastOutcome.stopped === false) {
    const prefix = lastOutcome.controlPlaneDisconnected ? '仅已断开控制面；' : ''
    return `本地 Worker: ${prefix}${LOCAL_NODE_REASON_LABELS[lastOutcome.reason] || '未确认已停止'}`
  }
  const reasonLabel = LOCAL_NODE_REASON_LABELS[workerTrayStatus.reason] || '离线'
  return `本地 Worker: 离线（${reasonLabel}）`
}

const HOST_APPROVAL_LABELS = {
  pending_approval: '待批准',
  approved: '已批准',
  rejected: '已拒绝',
  revoked: '已撤销',
}

const HOST_PERMISSION_LABELS = {
  granted: '已授权',
  denied: '未授权',
  unknown: '待确认',
  not_applicable: '无需授权',
}

const readHostControlHolderName = (state = hostTrayState) => (
  state.control?.holderName || state.holderName || ''
)

const describeHostControlShort = () => {
  if (!hostTrayState.active) {
    return ''
  }
  const holderName = readHostControlHolderName()
  const isBot = hostTrayState.holderActorType === 'bot' || hostTrayState.control?.holderActorType === 'bot'
  if (isBot) {
    return holderName ? `BOT ${holderName} 正在操作` : 'BOT 正在操作'
  }
  return holderName ? `${holderName} 正在远程控制` : '正在被远程控制'
}

const describeHostTrayStatus = () => {
  if (!hostTrayState.available) {
    return workerTrayStatus.running ? '此电脑：状态不可用' : '此电脑：本地 Worker 离线'
  }
  if (!hostTrayState.computerId) {
    return '此电脑：未注册'
  }
  const approval = HOST_APPROVAL_LABELS[hostTrayState.approvalStatus] || '未知状态'
  const sharing = hostTrayState.hostEnabled
    ? (hostTrayState.reportingActive ? '共享中' : '共享已开启')
    : '共享已关闭'
  return `此电脑：${approval} · ${sharing}`
}

const describeHostPermission = (permission) => HOST_PERMISSION_LABELS[permission] || '待确认'

const createHostNotification = ({ body, onClick, actions }) => {
  if (!Notification.isSupported()) {
    return null
  }
  const notification = new Notification({
    title: 'Wemux',
    body,
    ...(actions ? { actions } : {}),
  })
  if (onClick) {
    notification.on('click', onClick)
  }
  return notification
}

const showHostControlNotification = (state) => {
  const body = state.holderActorType === 'bot' ? 'BOT 正在操作这台电脑' : '这台电脑正在被远程控制'
  const notification = createHostNotification({
    body,
    onClick: showMainWindow,
    ...(isMac ? { actions: [{ type: 'button', text: '停止当前控制' }] } : {}),
  })
  if (!notification) {
    return
  }
  if (isMac) {
    notification.on('action', () => {
      void stopHostFromTray({ emergency: false })
    })
  }
  notification.show()
}

const showHostPendingApprovalNotification = () => {
  const notification = createHostNotification({
    body: '这台电脑等待批准，可在托盘菜单查看并复制审批码',
    onClick: showMainWindow,
  })
  notification?.show()
}

const updateTrayWorkerStatus = () => {
  if (!tray || tray.isDestroyed()) return
  const controlLabel = describeHostControlShort()
  tray.setToolTip(`Wemux - ${describeWorkerTrayStatus()}${controlLabel ? ` · ${controlLabel} · 紧急停止 ${hostEmergencyShortcutLabel}` : ''}`)
  if (isMac && typeof tray.setTitle === 'function') {
    tray.setTitle(hostTrayState.active ? '被控' : '')
  }
  tray.setContextMenu(createTrayMenu())
}

const updateHostTrayState = (nextState) => {
  const nextSerialized = JSON.stringify(nextState)
  if (nextSerialized === hostTrayStateSerialized) {
    return
  }
  hostTrayStateSerialized = nextSerialized
  const previous = hostTrayState
  hostTrayState = nextState
  if (nextState.active && !previous.active) {
    showHostControlNotification(nextState)
  }
  if (nextState.approvalStatus === 'pending_approval') {
    const pendingKey = `${nextState.computerId || ''}:${nextState.approvalStatus}`
    if (pendingKey !== lastHostPendingApprovalNoticeKey) {
      lastHostPendingApprovalNoticeKey = pendingKey
      showHostPendingApprovalNotification()
    }
  } else {
    lastHostPendingApprovalNoticeKey = ''
  }
  computerHostControlIndicator?.update(nextState, hostEmergencyShortcutLabel)
  updateTrayWorkerStatus()
}

const refreshHostTrayState = async () => {
  if (!workerTrayStatus.running || !workerTrayStatus.port) {
    updateHostTrayState(parseHostTrayState(null))
    return
  }
  const result = await requestWorkerHostApi({
    port: workerTrayStatus.port,
    path: '/api/host/status',
    method: 'GET',
  })
  updateHostTrayState(result.ok ? parseHostTrayState(result.data) : parseHostTrayState(null))
}

const invokeHostCommandFromTray = async (command, args) => {
  const handler = createComputerHostIpcHandler({
    resolveWorkerPort: async () => resolveLocalWorkerPortForHostApi(),
    openExternal: (url) => shell.openExternal(url),
  })
  return handler(command, args)
}

const stopHostFromTray = async ({ emergency }) => {
  const command = emergency ? 'computer_host_emergency_stop' : 'computer_host_stop'
  const result = await invokeHostCommandFromTray(command)
  if (!result.ok) {
    console.warn(`[desktop] failed to ${emergency ? 'emergency stop' : 'stop'} host from tray`, result.error)
    return
  }
  await refreshHostTrayState()
}

const enableHostFromTray = async () => {
  const result = await invokeHostCommandFromTray('computer_host_enable')
  if (!result.ok) {
    console.warn('[desktop] failed to re-enable host from tray', result.error)
    return
  }
  await refreshHostTrayState()
}

const rotateApprovalCodeFromTray = async () => {
  const result = await invokeHostCommandFromTray('computer_host_rotate_approval_code')
  if (!result.ok) {
    console.warn('[desktop] failed to rotate host approval code from tray', result.error)
    return
  }
  await refreshHostTrayState()
}

const openPermissionSettingsFromTray = async (target) => {
  const result = await invokeHostCommandFromTray('computer_host_open_permission_settings', { target })
  if (!result.ok) {
    console.warn('[desktop] failed to open host permission settings from tray', result.error)
  }
}

const requestLocalWorkerApi = async (pathname, method = 'GET', timeoutMs = 4_000, portOverride = null, body = null) => {
  const port = portOverride ?? await resolveLocalWorkerPortForHostApi()
  if (!port) return { ok: false, unavailable: true, error: 'local worker unavailable' }
  try {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await response.text()
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = null
      }
    }
    return {
      ok: response.ok,
      statusCode: response.status,
      data,
      ...(response.ok ? {} : { error: typeof data?.message === 'string' ? data.message : `request failed (${response.status})` }),
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

const readDesktopLoggedInState = () => {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return undefined
    return isDesktopLoggedOutUrl(mainWindow.webContents.getURL()) ? false : undefined
  } catch {
    return undefined
  }
}

const getQuitGuardContext = async () => {
  const loggedIn = readDesktopLoggedInState()
  try {
    const status = await probeWorkerStatus()
    const activity = await requestLocalWorkerActivity({ workerStatus: status })
    return {
      activity,
      workerRunning: status?.running === true,
      loggedIn,
      stoppedByUser: status?.stoppedByUser === true,
    }
  } catch (error) {
    return {
      activity: { state: 'unknown', running: 0, queued: 0, reason: error instanceof Error ? error.message : String(error) },
      workerRunning: workerTrayStatus.running === true,
      loggedIn,
      stoppedByUser: workerTrayStatus.stoppedByUser === true,
    }
  }
}

const getLocalActivityForBehavior = async () => (await getQuitGuardContext()).activity

const pauseLocalWorkerIntakeForExit = async () => {
  const probe = await probeWorker({ candidates: getWorkerProbeCandidates() }).catch(() => ({ running: false, port: null }))
  if (!probe.running || !probe.port) {
    return { ok: false, reason: 'worker_unavailable', port: null, error: 'local worker unavailable' }
  }
  const result = await requestLocalWorkerApi('/api/intake', 'POST', 2_000, probe.port, { paused: true })
  const paused = result.ok && result.data?.intakePaused === true
  if (!paused) {
    return {
      ok: false,
      reason: result.statusCode === 404 ? 'worker_unsupported' : 'intake_pause_failed',
      port: probe.port,
      error: result.error || result.data?.message || 'local worker did not confirm paused intake',
    }
  }
  exitIntakePause = { port: probe.port }
  return { ok: true, port: probe.port, intakePaused: true }
}

const resumeLocalWorkerIntake = async (reason = '') => {
  if (!exitIntakePause) {
    return { ok: true, skipped: true, reason }
  }
  const paused = exitIntakePause
  const probe = await probeWorker({ candidates: getWorkerProbeCandidates() }).catch(() => ({ running: false, port: null }))
  const ports = []
  if (probe.running && probe.port) ports.push(probe.port)
  if (Number.isInteger(paused.port) && paused.port > 0 && !ports.includes(paused.port)) ports.push(paused.port)
  let lastResult = { ok: false, reason, error: 'local worker unavailable' }
  for (const port of ports) {
    const result = await requestLocalWorkerApi('/api/intake', 'POST', 1_500, port, { paused: false })
    if (result.ok && result.data?.intakePaused === false) {
      if (exitIntakePause === paused) exitIntakePause = null
      return { ok: true, port, reason }
    }
    lastResult = {
      ok: false,
      port,
      reason,
      error: result.error || result.data?.message || 'local worker did not confirm resumed intake',
    }
  }
  // Keep the pending pause so a later cancel/start/finalize can retry instead of
  // silently leaving the local node refusing new tasks forever.
  console.warn(`[desktop] failed to restore local worker task intake (${reason})`, lastResult.error)
  return lastResult
}

const cancelExitWait = async (reason = 'ipc') => {
  if (quitFinalizing) {
    return { ok: false, canceled: false, reason: 'quit_in_progress' }
  }
  const before = appBehaviorController.getSnapshot()
  const wasDraining = before.draining
  const hadIntakePause = Boolean(exitIntakePause)
  const controllerResult = appBehaviorController.cancelWait()
  if (wasDraining || drainingTimer) stopDrainingTimer()
  drainGeneration += 1
  const intake = hadIntakePause ? await resumeLocalWorkerIntake(reason) : { ok: true, skipped: true, reason }
  const snapshot = appBehaviorController.getSnapshot()
  workerTrayStatus = {
    ...workerTrayStatus,
    stoppedByUser: snapshot.stoppedByUser,
    localNodeRuntimeState: snapshot.localNodeRuntimeState,
    controlPlaneConnection: snapshot.controlPlaneConnection,
  }
  updateTrayWorkerStatus()
  return {
    ok: intake.ok === true,
    canceled: wasDraining || hadIntakePause,
    draining: snapshot.draining,
    intakeRestored: intake.ok === true,
    intakeSkipped: intake.skipped === true,
    reason: intake.ok ? (controllerResult.canceled ? 'wait_canceled' : 'no_wait') : (intake.error || 'intake_resume_failed'),
    localNodeDesiredState: snapshot.localNodeDesiredState,
    stoppedByUser: snapshot.stoppedByUser,
  }
}

const clearExitDrainAndResumeIntake = async (reason) => {
  const wasDraining = appBehaviorController.getSnapshot().draining
  if (drainingTimer) stopDrainingTimer()
  if (wasDraining) {
    appBehaviorController.cancelWait()
  }
  return resumeLocalWorkerIntake(reason)
}

const stopAppManagedLocalNodeOnExit = async () => {
  const environment = resolveWorkerProbeEnvironment()
  const candidates = getWorkerProbeCandidates()
  let initialProbe = { running: false, port: null, environment }
  try {
    initialProbe = await probeWorker({ candidates })
  } catch (error) {
    return {
      ok: false,
      stopped: false,
      verified: false,
      reason: 'probe_failed',
      strategy: null,
      serviceName: null,
      workerRunning: null,
      controlPlaneDisconnected: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  let installation = { cliPath: null, serviceInstalls: [], devWorker: null, paired: false, executorId: null }
  try {
    installation = inspectCurrentChannelWorkerInstallation()
  } catch (error) {
    console.warn('[desktop] failed to inspect local worker installation for exit stop', error)
  }
  let target = null
  try {
    target = await resolveManagedLocalNodeTarget({
      installation,
      environment,
      env: process.env,
      platform: process.platform,
      probe: initialProbe,
      trackedDevWorker,
    })
  } catch (error) {
    console.warn('[desktop] failed to resolve managed local node target for exit stop', error)
  }
  if (!target && !initialProbe.running) {
    return {
      ok: true,
      stopped: true,
      verified: true,
      action: 'stop_verified',
      reason: 'no_local_node_running',
      strategy: null,
      serviceName: null,
      workerRunning: false,
      processRunning: false,
      autoReviveSuppressed: true,
      controlPlaneDisconnected: false,
    }
  }
  let outcome
  try {
    outcome = await stopLocalNodeProcess({
      target,
      installation,
      environment,
      candidates,
      env: process.env,
      platform: process.platform,
      probeWorkerImpl: ({ candidates: probeCandidates }) => probeWorker({ candidates: probeCandidates }),
      disconnectControlPlane: (port) => requestLocalWorkerApi('/api/disconnect', 'POST', 1_500, port),
    })
  } catch (error) {
    outcome = {
      ok: false,
      stopped: false,
      verified: false,
      action: 'stop_unverified',
      reason: 'stop_not_verified',
      strategy: target?.kind === 'service' ? 'service' : target?.kind === 'dev_process' ? 'dev_process' : null,
      serviceName: target?.serviceName ?? null,
      workerRunning: initialProbe.running === true,
      processRunning: null,
      autoReviveSuppressed: false,
      controlPlaneDisconnected: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
  if (outcome.ok && target?.kind === 'dev_process') {
    trackedDevWorker = null
  }
  return outcome
}

const localNodeStartPlan = () => appBehaviorController.planLocalNodeStart({
  isQuitting,
  appMode: windowMode,
  scopeKey: `${windowMode}:${windowTrustedOrigin}`,
})

const skipLocalNodeStart = (plan) => {
  const snapshot = appBehaviorController.getSnapshot()
  workerTrayStatus = {
    ...workerTrayStatus,
    stoppedByUser: snapshot.stoppedByUser,
    localNodeRuntimeState: snapshot.localNodeRuntimeState,
    controlPlaneConnection: snapshot.controlPlaneConnection,
    ...(plan.reason === 'stopped_by_user' && snapshot.stoppedByUser ? { running: false, online: false } : {}),
    reason: plan.reason,
    checkedAtMs: Date.now(),
  }
  updateTrayWorkerStatus()
  return workerTrayStatus
}

const applyLocalNodeObservationToTray = (snapshot, extra = {}) => {
  workerTrayStatus = {
    ...workerTrayStatus,
    stoppedByUser: snapshot.stoppedByUser,
    localNodeRuntimeState: snapshot.localNodeRuntimeState,
    controlPlaneConnection: snapshot.controlPlaneConnection,
    online: Boolean(extra.running ?? workerTrayStatus.running),
    ...extra,
    checkedAtMs: Date.now(),
  }
  updateTrayWorkerStatus()
  return workerTrayStatus
}

const stopLocalNodeFromIpc = async () => {
  const epoch = appBehaviorController.getSnapshot().epoch
  const activity = await getLocalActivityForBehavior()
  const preflight = appBehaviorController.stopLocalNode({ activity, epoch })
  if (!preflight.ok) {
    updateTrayWorkerStatus()
    return preflight
  }
  if (localWorkerEnsurePromise) {
    try {
      await localWorkerEnsurePromise
    } catch {
      // Ensure failures are already reflected in workerTrayStatus; continue to stop.
    }
  }
  const environment = resolveWorkerProbeEnvironment()
  const candidates = getWorkerProbeCandidates()
  let initialProbe = { running: false, port: null, environment }
  try {
    initialProbe = await probeWorker({ candidates })
  } catch (error) {
    initialProbe = { running: false, port: null, environment, error: error instanceof Error ? error.message : String(error) }
  }
  let installation = { cliPath: null, serviceInstalls: [], devWorker: null, paired: false, executorId: null }
  try {
    installation = inspectCurrentChannelWorkerInstallation()
  } catch (error) {
    console.warn('[desktop] failed to inspect local worker installation for stop', error)
  }
  let target = null
  try {
    target = await resolveManagedLocalNodeTarget({
      installation,
      environment,
      env: process.env,
      platform: process.platform,
      probe: initialProbe,
      trackedDevWorker,
    })
  } catch (error) {
    console.warn('[desktop] failed to resolve managed local node target', error)
  }
  let outcome
  try {
    outcome = await stopLocalNodeProcess({
      target,
      installation,
      environment,
      candidates,
      env: process.env,
      platform: process.platform,
      probeWorkerImpl: ({ candidates: probeCandidates }) => probeWorker({ candidates: probeCandidates }),
      disconnectControlPlane: (port) => requestLocalWorkerApi('/api/disconnect', 'POST', 1_500, port),
    })
  } catch (error) {
    outcome = {
      ok: false,
      stopped: false,
      verified: false,
      action: 'stop_unverified',
      reason: 'stop_not_verified',
      strategy: target?.kind === 'service' ? 'service' : target?.kind === 'dev_process' ? 'dev_process' : null,
      serviceName: target?.serviceName ?? null,
      workerRunning: initialProbe.running === true,
      processRunning: null,
      autoReviveSuppressed: false,
      controlPlaneDisconnected: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  const confirmation = appBehaviorController.confirmLocalNodeStop({
    ...outcome,
    epoch,
    nowMs: Date.now(),
  })
  if (confirmation.staleSession) {
    return { ...outcome, ok: false, stopped: false, reason: 'stale_session', staleSession: true }
  }
  persistAppBehaviorState()
  const snapshot = appBehaviorController.getSnapshot()
  if (confirmation.ok) {
    if (target?.kind === 'dev_process') trackedDevWorker = null
    // The verified stopped worker cannot take tasks; there is no pause left to resume.
    exitIntakePause = null
    applyLocalNodeObservationToTray(snapshot, {
      running: false,
      online: false,
      reason: 'stopped_by_user',
      error: null,
      startedBy: null,
    })
    return {
      ...outcome,
      ...confirmation,
      workerDisconnected: false,
      controlPlaneDisconnected: false,
    }
  }
  applyLocalNodeObservationToTray(snapshot, {
    running: outcome.workerRunning === true,
    online: outcome.workerRunning === true,
    reason: outcome.reason,
    error: outcome.error ?? outcome.disconnectError ?? outcome.stopCommandError ?? null,
  })
  return {
    ...outcome,
    ...confirmation,
    ok: false,
    stopped: false,
    controlPlaneDisconnected: Boolean(outcome.controlPlaneDisconnected),
    strategy: outcome.strategy ?? null,
    serviceName: outcome.serviceName ?? null,
  }
}

const startLocalNodeFromIpc = async () => {
  const epoch = appBehaviorController.getSnapshot().epoch
  appBehaviorController.startLocalNode()
  if (exitIntakePause) {
    await resumeLocalWorkerIntake('explicit_start')
  }
  const environment = resolveWorkerProbeEnvironment()
  const candidates = getWorkerProbeCandidates()
  const workerEnv = buildHostNativeWorkerEnv({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    desktopRoot,
    platform: process.platform,
  })
  let outcome
  try {
    outcome = await startLocalNodeWithVerification({
      environment,
      candidates,
      probeWorkerImpl: ({ candidates: probeCandidates }) => probeWorker({ candidates: probeCandidates }),
      ensureRunning: () => ensureLocalWorker({
        environment,
        candidates,
        workerEnv,
      }),
      requestConnect: (port) => requestLocalWorkerApi('/api/connect', 'POST', 4_000, port),
      readStatus: (port) => readLocalWorkerStatusPayload(port, 1_500),
    })
  } catch (error) {
    outcome = {
      ok: false,
      started: false,
      verified: false,
      action: 'start_unverified',
      reason: 'start_unverified',
      error: error instanceof Error ? error.message : String(error),
      workerRunning: false,
      paired: null,
      connectOk: false,
      controlPlaneConnection: 'unknown',
      ensureResult: null,
    }
  }

  const ensureResult = outcome.ensureResult
  if (ensureResult?.startedBy === 'dev' && Number.isInteger(ensureResult.startedPid) && ensureResult.startedPid > 0) {
    trackedDevWorker = {
      pid: ensureResult.startedPid,
      port: outcome.port ?? ensureResult.port ?? null,
      environment,
    }
  } else if (trackedDevWorker && outcome.workerRunning && Number.isInteger(outcome.port)) {
    trackedDevWorker = { ...trackedDevWorker, port: outcome.port }
  }

  const confirmation = outcome.verified
    ? appBehaviorController.confirmLocalNodeStart({
      verified: true,
      workerRunning: outcome.workerRunning === true,
      paired: outcome.paired === true,
      connectOk: outcome.connectOk === true,
      controlPlaneConnection: outcome.controlPlaneConnection,
      strategy: ensureResult?.startedBy ?? null,
      epoch,
      nowMs: Date.now(),
    })
    : appBehaviorController.recordLocalNodeStartFailure({
      workerRunning: outcome.workerRunning === true,
      paired: outcome.paired === true,
      connectOk: outcome.connectOk === true,
      controlPlaneConnection: outcome.controlPlaneConnection,
      reason: outcome.reason,
      epoch,
      nowMs: Date.now(),
    })
  if (confirmation.staleSession) {
    return { ...outcome, ok: false, started: false, reason: 'stale_session', staleSession: true }
  }
  persistAppBehaviorState()
  const snapshot = appBehaviorController.getSnapshot()
  if (confirmation.ok) {
    // An explicit start reconnects the worker (which clears its intake flag).
    exitIntakePause = null
    applyLocalNodeObservationToTray(snapshot, {
      running: true,
      online: true,
      port: outcome.port ?? workerTrayStatus.port,
      environment: workerTrayStatus.environment ?? environment,
      reason: null,
      error: null,
      startedBy: ensureResult?.startedBy ?? workerTrayStatus.startedBy ?? null,
    })
    return {
      ...outcome,
      ...confirmation,
      ok: true,
      action: confirmation.action || 'start_verified',
      startMethod: ensureResult ? 'ensure' : 'connect',
      workerRunning: true,
      workerDisconnected: false,
    }
  }
  applyLocalNodeObservationToTray(snapshot, {
    running: outcome.workerRunning === true,
    online: outcome.workerRunning === true,
    reason: outcome.reason,
    error: outcome.error ?? outcome.connectError ?? null,
  })
  return {
    ...outcome,
    ...confirmation,
    ok: false,
    started: false,
    error: outcome.error ?? outcome.connectError ?? null,
  }
}

const ensureLocalWorkerInBackground = () => {
  if (localWorkerEnsurePromise) return localWorkerEnsurePromise
  const plan = localNodeStartPlan()
  if (plan.action !== 'start') {
    return Promise.resolve(skipLocalNodeStart(plan))
  }
  localWorkerEnsurePromise = ensureLocalWorker({
    environment: resolveWorkerProbeEnvironment(),
    candidates: getWorkerProbeCandidates(),
    workerEnv: buildHostNativeWorkerEnv({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      desktopRoot,
      platform: process.platform,
    }),
  })
    .then((status) => {
      if (status?.startedBy === 'dev' && Number.isInteger(status.startedPid) && status.startedPid > 0) {
        trackedDevWorker = {
          pid: status.startedPid,
          port: status.port ?? null,
          environment: resolveWorkerProbeEnvironment(),
        }
      }
      const snapshot = appBehaviorController.getSnapshot()
      workerTrayStatus = {
        ...status,
        stoppedByUser: snapshot.stoppedByUser,
        localNodeRuntimeState: snapshot.localNodeRuntimeState,
        controlPlaneConnection: snapshot.controlPlaneConnection,
      }
      // Refresh the controller's local-node observation right away so the
      // settings panel sees not_installed / start_failed / running without
      // waiting for the next periodic probe.
      if (status && (status.running === true || ['not_installed', 'start_failed'].includes(status.reason))) {
        try {
          appBehaviorController.observeLocalNode({
            workerRunning: status.running === true,
            controlPlaneConnection: status.running === true ? snapshot.controlPlaneConnection : 'unknown',
            reason: status.running === true
              ? undefined
              : (status.reason === 'not_installed' ? 'not_installed' : 'start_failed'),
            installed: status.installed !== false,
            nowMs: Date.now(),
          })
        } catch {
          // Observation is best-effort; the next probe retries it.
        }
        const observed = appBehaviorController.getSnapshot()
        workerTrayStatus = {
          ...workerTrayStatus,
          stoppedByUser: observed.stoppedByUser,
          localNodeRuntimeState: observed.localNodeRuntimeState,
          controlPlaneConnection: observed.controlPlaneConnection,
        }
      }
      updateTrayWorkerStatus()
      return workerTrayStatus
    })
    .catch((error) => {
      console.error('[desktop] failed to ensure local worker', error)
      workerTrayStatus = {
        ...workerTrayStatus,
        running: false,
        online: false,
        reason: 'start_failed',
        error: error instanceof Error ? error.message : String(error),
        checkedAtMs: Date.now(),
      }
      updateTrayWorkerStatus()
      return workerTrayStatus
    })
    .finally(() => {
      localWorkerEnsurePromise = null
    })
  return localWorkerEnsurePromise
}

const pairLocalWorkerInBackground = async (pairingCode) => {
  const normalizedCode = typeof pairingCode === 'string' ? pairingCode.trim() : ''
  if (!normalizedCode) {
    return { ok: false, error: 'pairing code is required' }
  }
  const plan = localNodeStartPlan()
  if (plan.action !== 'start') {
    return { ok: false, error: plan.reason, status: skipLocalNodeStart(plan) }
  }
  const currentStatus = await ensureLocalWorkerInBackground()
  if (!currentStatus?.running || !currentStatus?.port) {
    return {
      ok: false,
      error: currentStatus?.error || currentStatus?.reason || 'local worker unavailable',
      status: currentStatus,
    }
  }
  const result = await pairLocalWorkerWithCode({
    port: currentStatus.port,
    pairingCode: normalizedCode,
  })
  if (!result.ok) {
    return {
      ok: false,
      error: result.error || 'pair local worker failed',
      status: currentStatus,
    }
  }
  workerTrayStatus = {
    ...workerTrayStatus,
    running: true,
    online: true,
    paired: true,
    executorId: result.executorId || workerTrayStatus.executorId || null,
    reason: null,
    error: null,
  }
  updateTrayWorkerStatus()
  return {
    ok: true,
    executorId: result.executorId || null,
    status: workerTrayStatus,
  }
}

const resolveMainBoundControlPlaneOrigin = () => resolveDesktopControlPlaneOrigin({
  env: process.env,
  isPackaged: app.isPackaged,
  remoteOrigin: configuredRemoteTarget?.origin || '',
})

const installLocalWorkerFromIpc = async (args = {}) => {
  const plan = localNodeStartPlan()
  if (plan.action !== 'start') {
    return { ok: false, error: plan.reason, status: skipLocalNodeStart(plan) }
  }
  const request = buildMainBoundInstallRequest({
    rendererArgs: args,
    controlPlaneOrigin: resolveMainBoundControlPlaneOrigin(),
  })
  if (!request.ok) {
    return { ok: false, error: request.error }
  }
  if (localWorkerEnsurePromise) {
    try { await localWorkerEnsurePromise } catch {}
  }
  const installed = await installLocalWorker({
    serverUrl: request.serverUrl,
    pairingCode: request.pairingCode,
    platform: process.platform,
    name: os.hostname(),
    environment: resolveWorkerProbeEnvironment(),
    expectedChannel: resolveDesktopInstallerChannel(resolveWorkerProbeEnvironment()),
  })
  if (!installed.ok) {
    return {
      ok: false,
      error: installed.error || 'installer_failed',
      exitCode: installed.exitCode ?? null,
    }
  }

  let status = null
  for (let attempt = 0; attempt < 12; attempt += 1) {
    status = await probeWorkerStatus()
    if (status.running) break
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  if (!status?.running) {
    return { ok: false, error: 'worker_not_running_after_install' }
  }
  let installation = { paired: false, executorId: null }
  try {
    installation = inspectCurrentChannelWorkerInstallation()
  } catch {
    console.warn('[desktop] failed to inspect local worker after install')
  }
  workerTrayStatus = {
    ...status,
    paired: Boolean(installation.paired),
    executorId: installation.executorId ?? null,
  }
  updateTrayWorkerStatus()
  return {
    ok: true,
    exitCode: installed.exitCode,
    executorId: installation.executorId ?? null,
    status: workerTrayStatus,
  }
}

const describeFrontendMode = () => {
  if (windowMode === 'remote') {
    return `网页界面：远程 (${windowTrustedOrigin})`
  }
  if (remoteFallbackInfo) {
    return '网页界面：内置本地（远程页面离线回退）'
  }
  return '网页界面：内置本地'
}

const switchToLocalFrontend = () => {
  if (isQuitting || windowMode === 'local') return false
  console.log('[desktop] switching frontend to local built-in target')
  return Boolean(openMainWindow(localWebTarget, { fallback: null }))
}

const retryRemoteFrontend = () => {
  if (isQuitting || !configuredRemoteTarget || windowMode !== 'local') return false
  console.log(`[desktop] switching frontend to remote target ${configuredRemoteTarget.origin}`)
  return Boolean(openMainWindow(configuredRemoteTarget, { fallback: null }))
}

const createTrayMenu = () => {
  const currentBehavior = appBehaviorController.getSnapshot()
  const items = [
    { label: '打开 Wemux', click: showMainWindow },
    { label: describeFrontendMode(), enabled: false },
  ]
  if (windowMode === 'remote') {
    const needsLocalNodeOnboarding = !workerTrayStatus.running || !workerTrayStatus.paired
    items.push({
      label: needsLocalNodeOnboarding ? '切换到内置本地前端并接入本机节点' : '切换到内置本地前端',
      click: switchToLocalFrontend,
    })
  } else if (configuredRemoteTarget) {
    items.push({
      label: remoteFallbackInfo ? '重试远程前端' : '切换到远程前端',
      click: retryRemoteFrontend,
    })
  }
  items.push({ type: 'separator' })
  items.push({
    label: '顶部灵动岛',
    type: 'checkbox',
    checked: desktopOverlays?.island?.isEnabled?.() === true,
    enabled: Boolean(desktopOverlays),
    click: () => {
      desktopOverlays?.toggleIsland()
      updateTrayWorkerStatus()
    },
  })
  items.push({
    label: '左侧 Bot 停靠',
    type: 'checkbox',
    checked: desktopOverlays?.dock?.isEnabled?.() === true,
    enabled: Boolean(desktopOverlays),
    click: () => {
      desktopOverlays?.toggleDock()
      updateTrayWorkerStatus()
    },
  })
  items.push({ type: 'separator' })
  items.push(
    { label: describeWorkerTrayStatus(), enabled: false },
    { label: describeHostTrayStatus(), enabled: false },
  )
  if (hostTrayState.available) {
    if (hostTrayState.computerId) {
      if (hostTrayState.approvalStatus === 'pending_approval' && hostTrayState.approvalCode) {
        items.push({
          label: `审批码：${hostTrayState.approvalCode}（点击复制）`,
          click: () => {
            clipboard.writeText(hostTrayState.approvalCode || '')
          },
        })
        items.push({
          label: '刷新批准码',
          click: () => {
            void rotateApprovalCodeFromTray()
          },
        })
      }
      items.push({
        label: `屏幕录制权限：${describeHostPermission(hostTrayState.screenRecording)}`,
        enabled: false,
      })
      if (hostTrayState.screenRecording !== 'granted' && hostTrayState.screenRecording !== 'not_applicable') {
        items.push({
          label: '打开屏幕录制设置…',
          click: () => {
            void openPermissionSettingsFromTray('screenRecording')
          },
        })
      }
      items.push({
        label: `辅助功能权限：${describeHostPermission(hostTrayState.accessibility)}`,
        enabled: false,
      })
      if (hostTrayState.accessibility !== 'granted' && hostTrayState.accessibility !== 'not_applicable') {
        items.push({
          label: '打开辅助功能设置…',
          click: () => {
            void openPermissionSettingsFromTray('accessibility')
          },
        })
      }
      if (hostTrayState.emergencyStoppedAt) {
        items.push({ label: '本机共享已紧急停止', enabled: false })
        items.push({
          label: '重新开启本机共享',
          click: () => {
            void enableHostFromTray()
          },
        })
      }
    } else {
      items.push({ label: '此设备尚未注册为电脑', enabled: false })
    }
  }
  const exitWaitAction = resolveExitWaitTrayAction({
    draining: currentBehavior.draining,
    intakePausePending: Boolean(exitIntakePause),
  })
  if (exitWaitAction) {
    items.push({
      label: exitWaitAction.label,
      click: () => {
        showMainWindow()
        void cancelExitWait(exitWaitAction.action === 'cancel' ? 'tray_cancel' : 'tray_retry_resume')
      },
    })
  }
  items.push({ type: 'separator' })
  if (hostTrayState.active) {
    const holderName = readHostControlHolderName()
    const isBot = hostTrayState.holderActorType === 'bot' || hostTrayState.control?.holderActorType === 'bot'
    items.push({
      label: isBot
        ? (holderName ? `BOT ${holderName} 正在操作此电脑` : 'BOT 正在操作此电脑')
        : (holderName ? `${holderName} 正在远程控制此电脑` : '正在被远程控制'),
      enabled: false,
    })
    items.push({
      label: '停止当前控制',
      click: () => {
        void stopHostFromTray({ emergency: false })
      },
    })
  }
  if (hostTrayState.hostEnabled || hostTrayState.active) {
    items.push({
      label: `紧急停止本机共享（${hostEmergencyShortcutLabel}）`,
      click: () => {
        void stopHostFromTray({ emergency: true })
      },
    })
  }
  items.push({ type: 'separator' })
  items.push({
    label: '退出',
    click: () => {
      void requestAppQuit()
    },
  })
  return Menu.buildFromTemplate(items)
}

const refreshTrayWorkerStatus = async () => {
  try {
    await probeWorkerStatus()
    await refreshHostTrayState()
  } catch (error) {
    console.warn('[desktop] failed to probe local worker', error)
    workerTrayStatus = {
      ...workerTrayStatus,
      running: false,
      online: false,
      reason: 'offline',
      checkedAtMs: Date.now(),
    }
    updateHostTrayState(parseHostTrayState(null))
  }
  updateTrayWorkerStatus()
}

const createTray = () => {
  let icon = nativeImage.createFromPath(resolveAppIconPath())
  if (isMac) icon = icon.resize({ width: 18, height: 18 })
  tray = new Tray(icon)
  tray.on('click', showMainWindow)
  tray.setContextMenu(createTrayMenu())
  void refreshTrayWorkerStatus()
  setInterval(() => void refreshTrayWorkerStatus(), 15_000).unref()
  setInterval(() => {
    if (workerTrayStatus.running) {
      void refreshHostTrayState()
    }
  }, 5_000).unref()
}

const emitUpdate = (payload) => sendRendererEvent('wemux:update', payload)

const desktopUpdateController = createDesktopUpdateController({
  autoUpdater,
  getAppVersion: () => app.getVersion(),
  isPackaged: () => app.isPackaged,
  emit: emitUpdate,
  getLocalActivity: async () => requestLocalWorkerActivity({
    workerStatus: await probeWorkerStatus(),
  }),
  quitAndInstall: () => {
    isQuitting = true
    autoUpdater.quitAndInstall(false, true)
  },
  logger: console,
})

const configureUpdater = () => {
  desktopUpdateController.configure()
}

const checkForDesktopUpdate = async () => {
  return desktopUpdateController.checkForUpdates({ manual: true })
}

const installDesktopUpdate = async () => {
  if (!app.isPackaged) throw new Error('开发模式不支持自动更新')
  await desktopUpdateController.downloadNow({ manual: true })
}

const authorizeDesktopIpcEvent = (event, command) => {
  const activeWindow = mainWindow
  const hasMainWindow = Boolean(activeWindow && !activeWindow.isDestroyed())
  const senderIsMainWindow = Boolean(hasMainWindow && event?.sender === activeWindow.webContents)
  const senderFrame = event?.senderFrame ?? null
  const senderIsMainFrame = Boolean(
    senderIsMainWindow
    && senderFrame
    && activeWindow.webContents.mainFrame
    && senderFrame === activeWindow.webContents.mainFrame,
  )
  const senderUrl = senderFrame?.url || event?.sender?.getURL?.() || ''
  return authorizeDesktopIpc({
    mode: windowMode,
    command,
    senderIsMainWindow,
    senderIsMainFrame,
    senderOrigin: getUrlOrigin(senderUrl),
    trustedOrigin: windowTrustedOrigin,
  })
}

const buildAppBehaviorAuth = (event, command) => {
  const activeWindow = mainWindow
  const hasMainWindow = Boolean(activeWindow && !activeWindow.isDestroyed())
  const senderIsMainWindow = Boolean(hasMainWindow && event?.sender === activeWindow.webContents)
  const senderFrame = event?.senderFrame ?? null
  const senderIsMainFrame = Boolean(
    senderIsMainWindow
    && senderFrame
    && activeWindow.webContents.mainFrame
    && senderFrame === activeWindow.webContents.mainFrame,
  )
  const senderUrl = senderFrame?.url || event?.sender?.getURL?.() || ''
  return {
    command,
    mode: windowMode,
    senderIsMainWindow,
    senderIsMainFrame,
    senderOrigin: getUrlOrigin(senderUrl),
    trustedOrigin: windowTrustedOrigin,
  }
}

const appBehaviorSnapshot = () => {
  const snapshot = appBehaviorController.getSnapshot()
  return {
    settings: snapshot.settings,
    localNodeDesiredState: snapshot.localNodeDesiredState,
    stoppedByUser: snapshot.stoppedByUser,
    localNodeRuntimeState: snapshot.localNodeRuntimeState,
    controlPlaneConnection: snapshot.controlPlaneConnection,
    localNodeReason: snapshot.localNodeReason,
    lastStopOutcome: snapshot.lastStopOutcome,
    draining: snapshot.draining,
    exitWait: {
      active: snapshot.draining,
      intakePausePending: Boolean(exitIntakePause),
      intakePausePort: exitIntakePause?.port ?? null,
    },
    epoch: snapshot.epoch,
    scopeKey: snapshot.scopeKey,
    localNodeStatus: {
      ...workerTrayStatus,
      stoppedByUser: snapshot.stoppedByUser,
      localNodeRuntimeState: snapshot.localNodeRuntimeState,
      controlPlaneConnection: snapshot.controlPlaneConnection,
    },
  }
}

const registerIpc = () => {
  ipcMain.handle('wemux:invoke', async (event, command, args = {}) => {
    const authorization = authorizeDesktopIpcEvent(event, command)
    if (!authorization.allowed) {
      const safeCommand = typeof command === 'string' ? command.slice(0, 80) : '<invalid>'
      console.warn(`[desktop] rejected desktop IPC ${safeCommand} (${authorization.reason})`)
      throw new Error('unauthorized renderer')
    }
    if (APP_BEHAVIOR_COMMANDS.includes(command)) {
      const auth = buildAppBehaviorAuth(event, command)
      const appBehaviorAuthorization = authorizeAppBehaviorCommand(auth)
      if (!appBehaviorAuthorization.allowed) {
        console.warn(`[desktop] rejected app-behavior IPC ${command} (${appBehaviorAuthorization.reason})`)
        throw new Error('unauthorized renderer')
      }
      switch (command) {
        case 'app_behavior_get':
        case 'local_node_status':
          await probeWorkerStatus()
          return appBehaviorSnapshot()
        case 'app_behavior_set': {
          const patch = args && typeof args === 'object' && args.patch && typeof args.patch === 'object' && !Array.isArray(args.patch)
            ? args.patch
            : args
          const result = appBehaviorController.updateSettings(patch, auth)
          if (!result.ok) throw new Error(result.error)
          persistAppBehaviorState()
          return { ok: true, ...appBehaviorSnapshot() }
        }
        case 'app_behavior_cancel_wait':
          return cancelExitWait('ipc')
        case 'local_node_stop':
          return stopLocalNodeFromIpc()
        case 'local_node_start':
          return startLocalNodeFromIpc()
        default:
          throw new Error(`unsupported app behavior command: ${String(command)}`)
      }
    }
    if (isComputerHostCommand(command)) {
      const computerHostHandler = createComputerHostIpcHandler({
        resolveWorkerPort: () => resolveLocalWorkerPortForHostApi(),
        openExternal: (url) => shell.openExternal(url),
      })
      return computerHostHandler(command, args)
    }
    switch (command) {
      case 'app_version':
        return app.getVersion()
      case 'desktop_server_url':
        return activeDesktopServerUrl
      case 'desktop_server_connect': {
        const requestedServerUrl = typeof args.serverUrl === 'string' ? args.serverUrl : ''
        const normalizedServerUrl = normalizeDesktopServerUrl(requestedServerUrl)
        if (!normalizedServerUrl) throw new Error('invalid desktop server URL')
        const target = resolveDesktopServerTarget(normalizedServerUrl, '/chat')
        if (!target) throw new Error('invalid desktop server URL')
        activeDesktopServerUrl = persistDesktopServerUrl(desktopServerConnectionPath(), normalizedServerUrl)
        configuredRemoteTarget = target
        const loginTarget = { ...target, url: buildDesktopServerPageUrl(activeDesktopServerUrl, '/login') }
        setTimeout(() => {
          if (isQuitting) return
          if (!openMainWindow(loginTarget, { fallback: null })) {
            console.warn(`[desktop] failed to open selected desktop server ${activeDesktopServerUrl}`)
          }
        }, 0)
        return activeDesktopServerUrl
      }
      case 'worker_daemon_status':
        return workerStatus()
      case 'worker_daemon_ensure':
      case 'ensure_local_worker':
        return ensureLocalWorkerInBackground()
      case 'pair_local_worker':
        return pairLocalWorkerInBackground(args?.pairingCode)
      case 'install_local_worker':
        return installLocalWorkerFromIpc(args)
      case 'meeting_models_status':
        return meetingModelsStatus()
      case 'meeting_model_download': {
        const id = typeof args.modelId === 'string' ? args.modelId : ''
        const model = MEETING_MODELS[id]
        if (!model) throw new Error('unknown meeting model')
        if (meetingModelJobs.get(id)?.status === 'downloading') return meetingModelsStatus()
        meetingModelJobs.set(id, { status: 'downloading', downloadedBytes: 0 })
        emitUpdate({ type: 'meeting-model-download-started', modelId: id })
        void writeMeetingModel(id, (received) => {
          meetingModelJobs.set(id, { status: 'downloading', downloadedBytes: received })
          emitUpdate({ type: 'meeting-model-download-progress', modelId: id, received, total: model.sizeBytes })
        }).then(() => {
          meetingModelJobs.delete(id)
          emitUpdate({ type: 'meeting-model-download-finished', modelId: id })
        }).catch((error) => {
          meetingModelJobs.set(id, { status: 'error', error: error instanceof Error ? error.message : String(error) })
          emitUpdate({ type: 'meeting-model-download-failed', modelId: id })
        })
        return meetingModelsStatus()
      }
      case 'meeting_model_delete': {
        const id = typeof args.modelId === 'string' ? args.modelId : ''
        const model = MEETING_MODELS[id]
        if (!model) throw new Error('unknown meeting model')
        const target = path.join(meetingModelsDirectory(), model.fileName)
        for (const file of [target, `${target}.json`, `${target}.download`]) {
          try { unlinkSync(file) } catch {}
        }
        meetingModelJobs.delete(id)
        if (meetingRuntime) stopMeetingRuntime()
        return meetingModelsStatus()
      }
      case 'meeting_runtime_transcribe': {
        return transcribeMeetingAudio({
          audioBase64: args.audioBase64,
          startedAtMs: Number(args.startedAtMs),
          endedAtMs: Number(args.endedAtMs),
          brainContext: typeof args.brainContext === 'string' ? args.brainContext : '',
        })
      }
      case 'show_notification': {
        const title = typeof args.title === 'string' ? args.title.slice(0, 160) : 'Wemux'
        const body = typeof args.body === 'string' ? args.body.slice(0, 2000) : ''
        if (!Notification.isSupported()) throw new Error('system notifications are unavailable')
        new Notification({ title, body }).show()
        return true
      }
      case 'select_directory': {
        const result = await dialog.showOpenDialog(mainWindow, {
          title: '选择项目目录',
          properties: ['openDirectory', 'createDirectory'],
        })
        return result.canceled ? null : (result.filePaths[0] ?? null)
      }
      case 'show_item_in_folder': {
        const targetPath = typeof args.path === 'string' ? args.path.trim() : ''
        if (
          !targetPath
          || targetPath.includes('\0')
          || !path.isAbsolute(targetPath)
          || targetPath.split(/[\\/]+/).includes('..')
        ) {
          throw new Error('invalid path')
        }
        shell.showItemInFolder(targetPath)
        return true
      }
      case 'autostart_is_enabled':
        return app.getLoginItemSettings().openAtLogin
      case 'autostart_set_enabled': {
        const enabled = Boolean(args.enabled)
        app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: enabled })
        return app.getLoginItemSettings().openAtLogin
      }
      case 'take_pending_deep_links': {
        const urls = pendingDeepLinks
        pendingDeepLinks = []
        return urls
      }
      case 'check_for_update':
        return checkForDesktopUpdate()
      case 'pending_update':
        return desktopUpdateController.getPendingUpdate()
      case 'install_update':
        return installDesktopUpdate()
      case 'restart_app':
        if (desktopUpdateController.hasDownloadedUpdate()) {
          return desktopUpdateController.requestRestart({ trigger: 'command' })
        }
        void requestAppQuit({ relaunch: true })
        return null
      default:
        throw new Error(`unsupported desktop command: ${String(command)}`)
    }
  })
}

const registerAppProtocol = () => {
  const webRoot = path.join(process.resourcesPath, 'web')
  protocol.handle(DESKTOP_SCHEME, (request) => createAppProtocolResponse(webRoot, request))
}

const configureSessionPermissions = (sessionInstance, expectedMode, expectedRemoteOrigin = null) => {
  const allowPermission = ({ webContents, permission, requestingOrigin, details }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false
    if (windowMode !== expectedMode) return false
    if (expectedRemoteOrigin && windowTrustedOrigin !== expectedRemoteOrigin) return false
    if (webContents !== mainWindow.webContents) return false
    const requestOrigin = getUrlOrigin(
      details?.requestingUrl
      || details?.securityOrigin
      || requestingOrigin
      || webContents.getURL(),
    )
    const decision = evaluatePermissionDecision({
      mode: expectedMode,
      permission,
      webContentsIsMainWindow: true,
      isMainFrame: details?.isMainFrame === true,
      origin: requestOrigin,
      trustedOrigin: windowTrustedOrigin,
    })
    if (!decision.allowed) {
      console.warn(`[desktop] denied permission ${String(permission)} (${decision.reason})`)
    }
    return decision.allowed
  }

  sessionInstance.setPermissionRequestHandler((webContents, permission, callback, details) => {
    callback(allowPermission({ webContents, permission, details }))
  })
  sessionInstance.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => (
    allowPermission({ webContents, permission, requestingOrigin, details })
  ))
}

const resolveTargetSession = (target) => {
  if (target.mode === 'remote') {
    const remoteSession = session.fromPartition(getRemotePartitionName(target.origin))
    configureSessionPermissions(remoteSession, 'remote', target.origin)
    return remoteSession
  }
  configureSessionPermissions(session.defaultSession, 'local')
  return session.defaultSession
}

const attachWindowSecurity = (window, target, { onBlockedRemoteMainFrameRedirect } = {}) => {
  const webContents = window.webContents
  const trustedOrigin = target.origin
  webContents.setWindowOpenHandler(({ url }) => {
    openExternalHttpUrl(url)
    return { action: 'deny' }
  })
  webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
    console.warn(`[desktop] blocked webview attachment in ${target.mode} window`)
  })

  const handleNavigation = ({ event, url, isMainFrame, isRedirect }) => {
    const policy = evaluateNavigationPolicy({ url, trustedOrigin, isMainFrame })
    if (policy.allowed) return
    event.preventDefault()
    console.warn(`[desktop] blocked ${isRedirect ? 'redirect' : 'navigation'} in ${target.mode} window to ${String(url)} (${policy.reason}, mainFrame=${isMainFrame})`)
    if (isMainFrame && !isRedirect) openExternalHttpUrl(url)
    if (target.mode === 'remote' && isMainFrame && isRedirect) {
      onBlockedRemoteMainFrameRedirect?.(policy.reason)
    }
  }

  webContents.on('will-navigate', (event, legacyUrl) => {
    const url = typeof event?.url === 'string' ? event.url : legacyUrl
    handleNavigation({ event, url, isMainFrame: true, isRedirect: false })
  })
  webContents.on('will-redirect', (event, legacyUrl, _isInPlace, legacyIsMainFrame) => {
    const url = typeof event?.url === 'string' ? event.url : legacyUrl
    const isMainFrame = typeof event?.isMainFrame === 'boolean'
      ? event.isMainFrame
      : legacyIsMainFrame !== false
    handleNavigation({ event, url, isMainFrame, isRedirect: true })
  })
  webContents.on('will-frame-navigate', (event, legacyUrl, _isInPlace, legacyIsMainFrame) => {
    const url = typeof event?.url === 'string' ? event.url : legacyUrl
    let isMainFrame = true
    if (typeof event?.isMainFrame === 'boolean') isMainFrame = event.isMainFrame
    else if (typeof legacyIsMainFrame === 'boolean') isMainFrame = legacyIsMainFrame
    handleNavigation({ event, url, isMainFrame, isRedirect: false })
  })

  // Electron/Chromium does not emit will-navigate/will-frame-navigate for a
  // content-initiated main-frame navigation to about:blank, and the event is
  // not cancellable at did-start-navigation. Enforce the same policy there and
  // restore the last trusted page once the unexpected blank document settles,
  // so script-initiated about:blank never becomes the persistent page.
  let restoringTrustedPage = false
  let pendingTrustedRestoreUrl = null
  let lastTrustedMainFrameUrl = target.url
  const restoreTrustedPage = () => {
    if (!pendingTrustedRestoreUrl || restoringTrustedPage || isQuitting) return
    if (window !== mainWindow || window.isDestroyed()) return
    const restoreUrl = pendingTrustedRestoreUrl
    restoringTrustedPage = true
    console.warn(`[desktop] restoring trusted page ${restoreUrl} after blocked navigation`)
    void webContents.loadURL(restoreUrl)
      .then(() => {
        if (pendingTrustedRestoreUrl === restoreUrl) pendingTrustedRestoreUrl = null
      })
      .catch((error) => console.error(`[desktop] failed to restore trusted page after blocked navigation`, error))
      .finally(() => { restoringTrustedPage = false })
  }
  webContents.on('did-finish-load', () => {
    if (!pendingTrustedRestoreUrl) return
    if (getUrlOrigin(webContents.getURL()) === trustedOrigin) {
      pendingTrustedRestoreUrl = null
      return
    }
    restoreTrustedPage()
  })
  webContents.on('did-navigate', (event, legacyUrl) => {
    const url = typeof event?.url === 'string' ? event.url : legacyUrl
    if (getUrlOrigin(url) === trustedOrigin) lastTrustedMainFrameUrl = url
  })
  webContents.on('did-start-navigation', (event, legacyUrl, legacyIsInPlace, legacyIsMainFrame) => {
    const url = typeof event?.url === 'string' ? event.url : legacyUrl
    const isMainFrame = typeof event?.isMainFrame === 'boolean'
      ? event.isMainFrame
      : legacyIsMainFrame !== false
    const isSameDocument = typeof event?.isSameDocument === 'boolean'
      ? event.isSameDocument
      : legacyIsInPlace === true
    if (!isMainFrame || isSameDocument) return
    const policy = evaluateNavigationPolicy({ url, trustedOrigin, isMainFrame: true })
    if (policy.allowed) {
      lastTrustedMainFrameUrl = url
      return
    }
    console.warn(`[desktop] blocked non-cancellable navigation in ${target.mode} window to ${String(url)} (${policy.reason}, mainFrame=true)`)
    if (isQuitting || window !== mainWindow || window.isDestroyed()) return
    pendingTrustedRestoreUrl = getUrlOrigin(webContents.getURL()) === trustedOrigin
      ? webContents.getURL()
      : lastTrustedMainFrameUrl
  })
}

const loadMainWindow = async (window, target, { saved, fallback = null } = {}) => {
  const webContents = window.webContents
  let rendererReadyToShow = false
  window.once('ready-to-show', () => {
    rendererReadyToShow = true
    if (window === mainWindow) console.log('[desktop] main window ready to show')
  })

  let remoteLoaded = false
  let fallbackRequested = false
  let loadTimer = null
  let remoteLoadStartedAt = 0
  let remoteLoadLastActivityAt = 0
  const clearRemoteLoadTimeout = () => {
    if (loadTimer) {
      clearTimeout(loadTimer)
      loadTimer = null
    }
  }
  const requestRemoteFallback = (reason) => {
    if (fallbackRequested || isQuitting) return
    if (window !== mainWindow || window.isDestroyed()) return
    fallbackRequested = true
    clearRemoteLoadTimeout()
    console.warn(`[desktop] remote frontend unavailable (${reason}); switching to local built-in frontend`)
    setTimeout(() => {
      if (isQuitting || window !== mainWindow || window.isDestroyed()) return
      openMainWindow(localWebTarget, { fallback: { reason, at: Date.now() } })
    }, 0)
  }

  const scheduleRemoteLoadTimeout = () => {
    if (target.mode !== 'remote' || remoteLoaded || fallbackRequested || isQuitting) return
    if (!remoteLoadStartedAt) remoteLoadStartedAt = Date.now()
    if (!remoteLoadLastActivityAt) remoteLoadLastActivityAt = remoteLoadStartedAt
    clearRemoteLoadTimeout()
    const deadline = getRemoteLoadDeadline({
      startedAtMs: remoteLoadStartedAt,
      lastActivityAtMs: remoteLoadLastActivityAt,
    })
    const delay = Math.max(0, deadline - Date.now())
    loadTimer = setTimeout(() => {
      loadTimer = null
      if (remoteLoaded || fallbackRequested || isQuitting) return
      if (!shouldTriggerRemoteLoadTimeout({
        nowMs: Date.now(),
        startedAtMs: remoteLoadStartedAt,
        lastActivityAtMs: remoteLoadLastActivityAt,
      })) {
        scheduleRemoteLoadTimeout()
        return
      }
      requestRemoteFallback('load_timeout')
    }, delay)
  }

  const noteRemoteLoadActivity = () => {
    if (target.mode !== 'remote' || remoteLoaded || fallbackRequested || isQuitting) return
    remoteLoadLastActivityAt = Date.now()
    scheduleRemoteLoadTimeout()
  }

  attachWindowSecurity(window, target, {
    onBlockedRemoteMainFrameRedirect: (reason) => {
      if (target.mode !== 'remote' || remoteLoaded) return
      requestRemoteFallback(`unauthorized_redirect:${reason}`)
    },
  })

  if (target.mode === 'remote') {
    webContents.on('did-start-loading', noteRemoteLoadActivity)
    webContents.on('did-start-navigation', (event, _legacyUrl, _legacyIsInPlace, legacyIsMainFrame) => {
      const isMainFrame = typeof event?.isMainFrame === 'boolean'
        ? event.isMainFrame
        : legacyIsMainFrame !== false
      const isSameDocument = typeof event?.isSameDocument === 'boolean' ? event.isSameDocument : false
      if (isMainFrame && !isSameDocument) noteRemoteLoadActivity()
    })
    webContents.on('did-navigate', (event, legacyUrl) => {
      const url = typeof event?.url === 'string' ? event.url : legacyUrl
      if (url && url !== 'about:blank') noteRemoteLoadActivity()
    })
    webContents.on('dom-ready', noteRemoteLoadActivity)
    webContents.on('did-frame-finish-load', (_event, isMainFrame) => {
      if (isMainFrame !== false) noteRemoteLoadActivity()
    })
  }

  webContents.on('did-finish-load', () => {
    if (window !== mainWindow) return
    if (target.mode === 'remote') {
      if (fallbackRequested) return
      const finishedUrl = webContents.getURL()
      if (getUrlOrigin(finishedUrl) !== target.origin) {
        console.warn(`[desktop] ignoring remote load finish for untrusted page ${String(finishedUrl)}`)
        return
      }
      remoteLoaded = true
      clearRemoteLoadTimeout()
      console.log(`[desktop] remote frontend loaded ${target.origin}`)
      return
    }
    if (fallback) {
      webContents.send('wemux:remote-fallback', { reason: fallback.reason, at: fallback.at })
    }
    if (pendingDeepLinks.length > 0) {
      const urls = pendingDeepLinks
      pendingDeepLinks = []
      webContents.send('wemux:deep-link', urls)
    }
  })

  webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
    const location = validatedUrl || target.origin
    if (target.mode === 'remote' && isMainFrame !== false) {
      console.error(`[desktop] remote frontend load failed ${location}: ${errorCode} ${errorDescription}`)
      if (errorCode === -3) return
      requestRemoteFallback(`did-fail-load:${errorCode}`)
      return
    }
    console.error(`[desktop] failed to load ${location}: ${errorCode} ${errorDescription}`)
  })

  if (target.mode === 'remote') {
    webContents.on('did-fail-provisional-load', (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
      console.error(`[desktop] remote provisional load failed ${validatedUrl || target.origin}: ${errorCode} ${errorDescription}`)
      if (isMainFrame === false || errorCode === -3) return
      requestRemoteFallback(`did-fail-provisional-load:${errorCode}`)
    })
    webContents.on('render-process-gone', (_event, details) => {
      console.error(`[desktop] remote renderer process exited: ${details?.reason || 'unknown'}`)
      requestRemoteFallback(`render-process-gone:${details?.reason || 'unknown'}`)
    })
  } else {
    webContents.on('render-process-gone', (_event, details) => {
      console.error(`[desktop] renderer process exited: ${details?.reason || 'unknown'}`)
    })
  }

  if (target.mode === 'remote') {
    remoteLoadStartedAt = Date.now()
    remoteLoadLastActivityAt = remoteLoadStartedAt
    scheduleRemoteLoadTimeout()
    try {
      await window.loadURL(target.url)
    } catch (error) {
      if (!fallbackRequested && !isQuitting && window === mainWindow && !window.isDestroyed()) {
        console.error(`[desktop] failed to load remote frontend ${target.origin}`, error)
        requestRemoteFallback(`load-error:${error?.code || 'unknown'}`)
      }
      return
    }
    if (isQuitting || window !== mainWindow || window.isDestroyed()) return
    if (saved?.maximized) window.maximize()
    showMainWindow()
    console.log(`[desktop] main window loaded ${target.url}`)
    return
  }

  const initialUrl = fallback ? buildLocalFallbackUrl(target.url) : target.url
  const retryableDevLoadError = (error) => !app.isPackaged
    && (String(error?.code) === '-3' || String(error?.message).includes('ERR_ABORTED'))

  for (let attempt = 1; attempt <= DEV_LOAD_MAX_ATTEMPTS; attempt += 1) {
    try {
      await window.loadURL(initialUrl)
      break
    } catch (error) {
      if (!retryableDevLoadError(error) || attempt === DEV_LOAD_MAX_ATTEMPTS) throw error
      console.warn(`[desktop] Vite interrupted initial navigation; retrying (${attempt}/${DEV_LOAD_MAX_ATTEMPTS})`)
      await new Promise((resolve) => setTimeout(resolve, DEV_LOAD_RETRY_DELAY_MS))
    }
  }
  if (isQuitting || window !== mainWindow || window.isDestroyed()) return
  console.log(`[desktop] main window loaded ${initialUrl}`)
  if (saved?.maximized) window.maximize()
  if (rendererReadyToShow || !window.isVisible()) showMainWindow()
}

const openMainWindow = (target, { fallback = null } = {}) => {
  if (isQuitting) return null
  if (windowSwitchInProgress) {
    console.warn('[desktop] ignored overlapping main window switch')
    return null
  }
  if (!target || (target.mode !== 'local' && target.mode !== 'remote')) {
    throw new Error('invalid desktop web target')
  }
  windowSwitchInProgress = true
  try {
    const previousWindow = mainWindow
    if (previousWindow && !previousWindow.isDestroyed()) {
      persistWindowState()
    }
    clearTimeout(stateSaveTimer)
    stateSaveTimer = null
    const saved = resolveWindowState()
    const windowIcon = resolveAppIconPath()
    const targetSession = resolveTargetSession(target)
    console.log(`[desktop] creating main window (${target.mode}${target.mode === 'remote' ? `:${target.origin}` : ''}${fallback ? ', local fallback' : ''})`)
    const window = new BrowserWindow({
      ...DEFAULT_BOUNDS,
      ...saved,
      minWidth: 960,
      minHeight: 640,
      show: false,
      title: 'Wemux',
      icon: windowIcon,
      backgroundColor: isMac ? '#00000000' : '#09090b',
      titleBarStyle: isMac ? 'hiddenInset' : 'default',
      ...resolveWindowsBrowserWindowChromeOptions(process.platform),
      // Centre the 12px controls on the 34px titlebar row (y 11..23 -> centre 17) so the compact back/forward/tabs align with them.
      trafficLightPosition: isMac ? { x: 16, y: 9 } : undefined,
      vibrancy: isMac ? 'sidebar' : undefined,
      visualEffectState: isMac ? 'active' : undefined,
      webPreferences: {
        ...(target.mode === 'local' ? { preload: path.join(moduleDirectory, 'preload.cjs') } : {}),
        session: targetSession,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
      },
    })
    mainWindow = window
    windowMode = target.mode
    windowTrustedOrigin = target.origin
    applyWindowsMenuBarVisibility(window, process.platform)
    window.on('show', () => {
      if (!window.isDestroyed()) applyWindowsMenuBarVisibility(window, process.platform)
    })
    window.webContents.on('before-input-event', (event, input) => {
      if (shouldSuppressWindowsAltMenu(input, process.platform)) event.preventDefault()
    })
    desktopOverlays?.refreshMainWindow()
    applyAppBehaviorScopeForTarget(target)
    remoteFallbackInfo = fallback
    const isCurrentWindow = () => mainWindow === window && !window.isDestroyed()
    const saveGeometry = () => {
      if (isCurrentWindow()) scheduleWindowStateSave()
    }

    window.on('close', (event) => {
      if (isQuitting) return
      event.preventDefault()
      window.hide()
    })
    window.on('move', saveGeometry)
    window.on('resize', saveGeometry)
    window.on('maximize', saveGeometry)
    window.on('unmaximize', saveGeometry)
    if (isMac) {
      window.on('enter-full-screen', () => {
        if (isCurrentWindow()) window.setVibrancy(null)
      })
      window.on('leave-full-screen', () => {
        if (isCurrentWindow()) window.setVibrancy('sidebar')
      })
    }

    if (previousWindow && previousWindow !== window && !previousWindow.isDestroyed()) {
      previousWindow.destroy()
    }
    const loadPromise = loadMainWindow(window, target, { saved, fallback })
    void loadPromise.catch((error) => {
      console.error(`[desktop] failed to load main window (${target.mode})`, error)
    })
    return window
  } finally {
    windowSwitchInProgress = false
  }
}

const stopDrainingTimer = () => {
  if (drainingTimer) {
    clearInterval(drainingTimer)
    drainingTimer = null
  }
  drainGeneration += 1
}

const startDrainPolling = () => {
  if (drainingTimer) return
  const generation = ++drainGeneration
  drainingTimer = setInterval(() => {
    void (async () => {
      if (quitFinalizing || generation !== drainGeneration) return
      const quitContext = await getQuitGuardContext()
      if (quitFinalizing || generation !== drainGeneration) return
      const tick = appBehaviorController.tickDrain(quitContext)
      if (tick.action === 'quit' && generation === drainGeneration) {
        stopDrainingTimer()
        await finalizeQuit()
      }
    })()
  }, 1_500)
  drainingTimer.unref?.()
}

const finalizeQuit = async ({ force = false } = {}) => {
  if (quitFinalizing) return
  quitFinalizing = true
  stopDrainingTimer()
  isQuitting = true
  if (force) {
    appBehaviorController.clearDrain()
  }
  try {
    const snapshot = appBehaviorController.getSnapshot()
    const keepRunningOnExit = snapshot.settings.keepLocalNodeRunningAfterExit === true
    const manualStopped = snapshot.stoppedByUser || snapshot.localNodeDesiredState === 'stopped'
    if (manualStopped) {
      await resumeLocalWorkerIntake('manual_stop_exit')
    } else if (keepRunningOnExit) {
      await resumeLocalWorkerIntake('keep_running_exit')
    } else if (appBehaviorController.shouldStopLocalNodeOnExit()) {
      const activity = await getLocalActivityForBehavior()
      if (activity.state === 'idle') {
        const outcome = await stopAppManagedLocalNodeOnExit()
        if (outcome.ok) {
          exitIntakePause = null
          console.log(`[desktop] stopped app-managed local node on exit (${outcome.strategy || outcome.reason}${outcome.serviceName ? `:${outcome.serviceName}` : ''})`)
        } else {
          console.warn(`[desktop] local node exit stop was not verified (${outcome.reason || 'unknown'}); leaving process untouched`)
          await resumeLocalWorkerIntake('exit_stop_unverified')
          if (!outcome.controlPlaneDisconnected && outcome.workerRunning === true) {
            const probe = await probeWorker({ candidates: getWorkerProbeCandidates() }).catch(() => ({ running: false, port: null }))
            if (probe.running && probe.port) {
              await requestLocalWorkerApi('/api/disconnect', 'POST', 1_500, probe.port)
            }
          }
        }
      } else {
        console.warn(`[desktop] leaving local worker running on exit because activity is ${activity.state}`)
        await resumeLocalWorkerIntake('activity_not_idle_exit')
      }
    } else {
      await resumeLocalWorkerIntake('exit_no_stop')
    }
  } catch (error) {
    console.warn('[desktop] failed to finalize local node on exit', error)
  }
  desktopOverlays?.dispose()
  desktopOverlays = null
  desktopOverlayHost?.dispose()
  desktopOverlayHost = null
  computerHostControlIndicator?.dispose()
  computerHostControlIndicator = null
  unregisterComputerHostEmergencyShortcut(globalShortcut)
  agentCursorWorkerBridge?.dispose()
  agentCursorWorkerBridge = null
  agentCursorOverlay?.dispose()
  agentCursorOverlay = null
  desktopUpdateController.stop()
  stopMeetingRuntime()
  persistWindowState()
  if (relaunchAfterQuit) {
    relaunchAfterQuit = false
    app.relaunch()
  }
  app.quit()
}

const showExitProtectionPrompt = async (prompt, quitContext) => {
  const locale = app.getLocale?.() || 'zh'
  const dialogSpec = buildExitProtectionDialog(prompt, { locale })
  let response = 0
  try {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: dialogSpec.buttons,
      defaultId: dialogSpec.defaultId,
      cancelId: dialogSpec.cancelId,
      noLink: true,
      title: dialogSpec.title,
      message: dialogSpec.message,
      detail: dialogSpec.detail,
    })
    response = result.response
  } catch (error) {
    console.warn('[desktop] failed to show exit protection dialog; allowing quit', error)
    await finalizeQuit({ force: true })
    return
  }
  const choice = resolveExitPromptChoice(dialogSpec, response)
  const resolution = appBehaviorController.chooseExitOption(choice, { ...quitContext, nowMs: Date.now() })
  if (resolution.action === 'quit') {
    await finalizeQuit({ force: resolution.forced === true })
    return
  }
  if (resolution.action === 'drain') {
    const pause = await pauseLocalWorkerIntakeForExit()
    if (!appBehaviorController.getSnapshot().draining) {
      // Cancelled while the pause request was in flight: release exactly that
      // pause and never start polling or auto-quit behind the user's back.
      await resumeLocalWorkerIntake('cancel_during_pause')
      return
    }
    if (!pause.ok) {
      appBehaviorController.clearDrain()
      console.warn(`[desktop] cannot start wait-for-tasks exit: ${pause.reason}: ${pause.error || ''}`)
      try {
        await dialog.showMessageBox(mainWindow, {
          type: 'error',
          buttons: ['确定'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
          title: '无法等待任务结束',
          message: '未能暂停本机节点接收新任务',
          detail: '未确认本机节点已停止接收新任务，已取消等待退出，应用保持打开。',
        })
      } catch (error) {
        console.warn('[desktop] failed to show intake pause error dialog', error)
      }
      return
    }
    console.log(`[desktop] exit waiting for ${resolution.taskCount} local task(s); app-managed local task intake paused on port ${pause.port}`)
    startDrainPolling()
  }
}

const requestAppQuit = async ({ relaunch = false } = {}) => {
  if (relaunch) relaunchAfterQuit = true
  if (quitFinalizing) return
  const quitContext = await getQuitGuardContext()
  const decision = appBehaviorController.evaluateQuit({
    ...quitContext,
    isMac,
    nowMs: Date.now(),
    forceQuit: false,
  })
  if (decision.decision === 'allow') {
    await finalizeQuit()
    return
  }
  if (decision.decision === 'wait') {
    startDrainPolling()
    return
  }
  if (quitFlowInProgress) return
  quitFlowInProgress = true
  try {
    await showExitProtectionPrompt(decision, quitContext)
  } finally {
    quitFlowInProgress = false
  }
}

const registerDeepLinkProtocol = () => {
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [path.resolve(process.argv[1])])
  } else {
    app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME)
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()
console.log(`[desktop] single-instance lock: ${gotSingleInstanceLock ? 'acquired' : 'unavailable'}; ready: ${app.isReady()}`)

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    dispatchDeepLinks(takeDeepLinksFromArgv(argv))
    showMainWindow()
  })
  app.on('open-url', (event, url) => {
    event.preventDefault()
    dispatchDeepLinks([url])
  })
  app.on('before-quit', (event) => {
    if (quitFinalizing || isQuitting) {
      isQuitting = true
      desktopOverlays?.dispose()
      desktopOverlays = null
      desktopOverlayHost?.dispose()
      desktopOverlayHost = null
      computerHostControlIndicator?.dispose()
      computerHostControlIndicator = null
      unregisterComputerHostEmergencyShortcut(globalShortcut)
      agentCursorWorkerBridge?.dispose()
      agentCursorWorkerBridge = null
      agentCursorOverlay?.dispose()
      agentCursorOverlay = null
      desktopUpdateController.stop()
      stopMeetingRuntime()
      persistWindowState()
      return
    }
    event.preventDefault()
    void requestAppQuit().catch((error) => {
      console.error('[desktop] quit protection failed; allowing exit', error)
      void finalizeQuit()
    })
  })
  app.on('activate', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      showMainWindow()
      return
    }
    const target = windowMode === 'remote' && configuredRemoteTarget ? configuredRemoteTarget : localWebTarget
    openMainWindow(target, { fallback: remoteFallbackInfo })
  })
  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })

  app.on('ready', () => console.log('[desktop] Electron ready event received'))
  void app.whenReady()
    .then(async () => {
      console.log('[desktop] Electron ready promise resolved')
      nativeTheme.themeSource = 'dark'
      loadAppBehaviorState()
      registerDeepLinkProtocol()
      if (app.isPackaged) registerAppProtocol()
      registerIpc()
      configureUpdater()
      const devUrl = process.env.WEMUX_DESKTOP_DEV_URL || DEFAULT_DEV_WEB_URL
      localWebTarget = resolveLocalWebTarget({ isPackaged: app.isPackaged, devUrl })
      let initialTarget = resolveDesktopWebTarget({
        env: process.env,
        isPackaged: app.isPackaged,
        devUrl,
      })
      const persistedDesktopServerUrl = app.isPackaged
        ? readPersistedDesktopServerUrl(desktopServerConnectionPath())
        : null
      if (persistedDesktopServerUrl) {
        activeDesktopServerUrl = persistedDesktopServerUrl
      }
      if (initialTarget.invalidRemoteConfigReason) {
        console.warn(`[desktop] ignoring invalid ${DESKTOP_WEB_URL_ENV} (${initialTarget.invalidRemoteConfigReason}); using local built-in frontend`)
      } else if (initialTarget.mode === 'remote') {
        configuredRemoteTarget = initialTarget
        console.log(`[desktop] remote web frontend enabled: ${initialTarget.origin}`)
      } else if (persistedDesktopServerUrl) {
        const persistedTarget = resolveDesktopServerTarget(persistedDesktopServerUrl, '/chat')
        if (persistedTarget) {
          initialTarget = persistedTarget
          configuredRemoteTarget = persistedTarget
          console.log(`[desktop] persisted self-hosted web frontend enabled: ${persistedTarget.origin}`)
        } else {
          console.warn(`[desktop] ignoring invalid persisted desktop server URL; using local built-in frontend`)
        }
      } else {
        console.log(`[desktop] local built-in web frontend enabled: ${initialTarget.url}`)
      }

      Menu.setApplicationMenu(Menu.buildFromTemplate([
        ...(isMac ? [{ role: 'appMenu' }] : []),
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
      ]))

      if (isMac) {
        const dockIcon = nativeImage.createFromPath(resolveAppIconPath())
        if (!dockIcon.isEmpty()) app.dock.setIcon(dockIcon)
      }
      app.setAboutPanelOptions({
        applicationName: 'Wemux',
        applicationVersion: app.getVersion(),
        version: app.getVersion(),
        copyright: 'Wemux',
      })
      openMainWindow(initialTarget)
      desktopOverlayHost = createDesktopOverlayHost({
        ipcMain,
        getMainWindow: () => mainWindow,
        authorizeSender: (event) => authorizeDesktopIpcEvent(event, 'overlay_bridge').allowed,
        isLocalFrontend: () => windowMode === 'local',
        showMainWindow,
        logger: console,
      })
      desktopOverlays = createDesktopOverlays({
        app,
        BrowserWindow,
        ipcMain,
        screen,
        getMainWindow: () => mainWindow,
        getFocusedWindow: () => BrowserWindow.getFocusedWindow(),
        host: desktopOverlayHost.host,
        onPreferencesChanged: () => {
          if (tray) updateTrayWorkerStatus()
        },
        logger: console,
      })
      desktopOverlays.refreshMainWindow()
      // The cursor follows only the trusted local worker's read-only SSE stream.
      // Start it after the main window to keep Electron startup ordering stable.
      agentCursorOverlay = createAgentCursorOverlay({
        app,
        screen,
        BrowserWindow,
        overlaySession: session.fromPartition(AGENT_CURSOR_PARTITION),
      })
      agentCursorOverlay.start()
      agentCursorWorkerBridge = createWorkerAgentCursorBridge({ overlay: agentCursorOverlay })
      agentCursorWorkerBridge.setPort(workerTrayStatus.running ? workerTrayStatus.port : null)
      computerHostControlIndicator = createComputerHostControlIndicator({
        BrowserWindow,
        app,
        screen,
        logger: console,
      })
      createTray()
      void ensureLocalWorkerInBackground()
      globalShortcut.register('CommandOrControl+Shift+W', toggleMainWindow)
      registerComputerHostEmergencyShortcut({
        globalShortcut,
        onEmergencyStop: () => stopHostFromTray({ emergency: true }),
        platform: process.platform,
        logger: console,
      })
      dispatchDeepLinks(takeDeepLinksFromArgv(process.argv))

      if (app.isPackaged) {
        desktopUpdateController.start()
      }
    })
    .catch((error) => console.error('[desktop] failed to bootstrap Electron', error))
}
