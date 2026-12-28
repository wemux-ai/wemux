// [INPUT]: Electron lifecycle, `WEMUX_DESKTOP_WEB_URL`/dev URL config, preload bridge, local-worker/computer-host/updater modules, and worker loopback APIs.
// [OUTPUT]: Desktop main-process shell: local bundled vs opt-in remote frontend window, isolated sessions, exact-origin navigation/permission/IPC policy (narrow verification subframe allowlist + about:blank restore), progress-aware remote load timeout with true-offline fallback, tray, deep links, and updater gating.
// [POS]: Electron main entry (`apps/desktop/src/main.mjs`); policy primitives live in `desktop-web-target.mjs`; renderer bridge stays sandboxed in `preload.cjs`.
// [PROTOCOL]: Update this header when main-process shell responsibilities or security boundaries change, then check apps/desktop/AGENTS.md.

import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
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
  net as electronNet,
  Notification,
  protocol,
  screen,
  session,
  shell,
  Tray,
} from 'electron'
import updater from 'electron-updater'
import {
  WORKER_HOST,
  buildEnvironmentWorkerPortCandidates,
  buildHostNativeWorkerEnv,
  ensureLocalWorker,
  pairLocalWorkerWithCode,
  probeWorker,
  resolveDesktopWorkerEnvironment,
} from './local-worker.mjs'
import {
  createComputerHostIpcHandler,
  isComputerHostCommand,
  parseHostTrayState,
  requestWorkerHostApi,
} from './computer-host.mjs'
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
let isQuitting = false
let pendingDeepLinks = []
let windowMode = 'local'
let windowTrustedOrigin = ''
let localWebTarget = resolveLocalWebTarget({ isPackaged: false, devUrl: DEFAULT_DEV_WEB_URL })
let configuredRemoteTarget = null
let remoteFallbackInfo = null
let windowSwitchInProgress = false
let lastExternalOpen = { url: '', at: 0 }
let workerTrayStatus = {
  running: false,
  online: false,
  host: WORKER_HOST,
  port: null,
  environment: null,
  reason: null,
}
let localWorkerEnsurePromise = null
let stateSaveTimer = null
let hostTrayState = parseHostTrayState(null)
let hostTrayStateSerialized = JSON.stringify(hostTrayState)
let lastHostPendingApprovalNoticeKey = ''
const meetingModelJobs = new Map()
let meetingRuntime = null
let meetingRuntimeStarting = null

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

const getWorkerProbeCandidates = () => buildEnvironmentWorkerPortCandidates({
  environment: resolveWorkerProbeEnvironment(),
})

const probeWorkerStatus = async () => {
  const candidates = getWorkerProbeCandidates()
  const probe = await probeWorker({ candidates })
  const previousReason = workerTrayStatus.reason
  const nextReason = probe.running
    ? null
    : (workerTrayStatus.running ? 'offline' : previousReason || 'offline')
  workerTrayStatus = {
    ...workerTrayStatus,
    running: probe.running,
    online: probe.running,
    host: probe.host,
    port: probe.port,
    environment: probe.environment,
    reason: nextReason,
    candidates: candidates.map((candidate) => candidate.port),
    error: probe.running ? null : workerTrayStatus.error ?? null,
    startedBy: probe.running ? workerTrayStatus.startedBy ?? null : null,
    checkedAtMs: Date.now(),
  }
  return workerTrayStatus
}

const workerStatus = () => probeWorkerStatus()

async function resolveLocalWorkerPortForHostApi() {
  // The tray probe already tracks the live worker port; when offline it
  // falls back to the first candidate, and a local request fails fast
  // instead of blocking IPC on a full port scan.
  return typeof workerTrayStatus.port === 'number' ? workerTrayStatus.port : null
}

const describeWorkerTrayStatus = () => {
  if (workerTrayStatus.running) {
    const location = workerTrayStatus.port
      ? `${workerTrayStatus.environment ? `${workerTrayStatus.environment}:` : ''}${workerTrayStatus.port}`
      : ''
    return `本地 Worker: 在线${location ? ` (${location})` : ''}`
  }

  const reasonLabels = {
    not_installed: '未安装',
    not_paired: '未配对',
    start_failed: '启动失败',
  }
  return `本地 Worker: 离线 (${reasonLabels[workerTrayStatus.reason] || '离线'})`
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

const describeHostControlShort = () => {
  if (!hostTrayState.active) {
    return ''
  }
  return hostTrayState.holderActorType === 'bot' ? 'BOT 正在操作' : '正在被远程控制'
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
  tray.setToolTip(`Wemux - ${describeWorkerTrayStatus()}${controlLabel ? ` · ${controlLabel}` : ''}`)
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

const ensureLocalWorkerInBackground = () => {
  if (localWorkerEnsurePromise) return localWorkerEnsurePromise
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
      workerTrayStatus = { ...status }
      updateTrayWorkerStatus()
      return status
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
  const items = [
    { label: '打开 Wemux', click: showMainWindow },
    { label: describeFrontendMode(), enabled: false },
  ]
  if (windowMode === 'remote') {
    items.push({ label: '切换到内置本地前端', click: switchToLocalFrontend })
  } else if (configuredRemoteTarget) {
    items.push({
      label: remoteFallbackInfo ? '重试远程前端' : '切换到远程前端',
      click: retryRemoteFrontend,
    })
  }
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
      }
    } else {
      items.push({ label: '此设备尚未注册为电脑', enabled: false })
    }
  }
  items.push({ type: 'separator' })
  if (hostTrayState.active) {
    items.push({
      label: hostTrayState.holderActorType === 'bot' ? 'BOT 正在操作此电脑' : '正在被远程控制',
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
      label: '紧急停止本机共享',
      click: () => {
        void stopHostFromTray({ emergency: true })
      },
    })
  }
  items.push({ type: 'separator' })
  items.push({
    label: '退出',
    click: () => {
      isQuitting = true
      app.quit()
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

const registerIpc = () => {
  ipcMain.handle('wemux:invoke', async (event, command, args = {}) => {
    const authorization = authorizeDesktopIpcEvent(event, command)
    if (!authorization.allowed) {
      const safeCommand = typeof command === 'string' ? command.slice(0, 80) : '<invalid>'
      console.warn(`[desktop] rejected desktop IPC ${safeCommand} (${authorization.reason})`)
      throw new Error('unauthorized renderer')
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
      case 'worker_daemon_status':
        return workerStatus()
      case 'worker_daemon_ensure':
      case 'ensure_local_worker':
        return ensureLocalWorkerInBackground()
      case 'pair_local_worker':
        return pairLocalWorkerInBackground(args?.pairingCode)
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
        isQuitting = true
        app.relaunch()
        app.exit(0)
        return null
      default:
        throw new Error(`unsupported desktop command: ${String(command)}`)
    }
  })
}

const registerAppProtocol = () => {
  const webRoot = path.join(process.resourcesPath, 'web')
  protocol.handle(DESKTOP_SCHEME, (request) => {
    const requestUrl = new URL(request.url)
    let pathname
    try {
      pathname = decodeURIComponent(requestUrl.pathname)
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
    const requestedPath = path.resolve(webRoot, `.${pathname}`)
    if (requestedPath !== webRoot && !requestedPath.startsWith(`${webRoot}${path.sep}`)) {
      return new Response('Forbidden', { status: 403 })
    }
    const hasFile = existsSync(requestedPath) && statSync(requestedPath).isFile()
    const filePath = hasFile ? requestedPath : path.join(webRoot, 'index.html')
    return electronNet.fetch(pathToFileURL(filePath).toString())
  })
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
      trafficLightPosition: isMac ? { x: 16, y: 20 } : undefined,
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
  app.on('before-quit', () => {
    isQuitting = true
    desktopUpdateController.stop()
    stopMeetingRuntime()
    persistWindowState()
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
      registerDeepLinkProtocol()
      if (app.isPackaged) registerAppProtocol()
      registerIpc()
      configureUpdater()

      const devUrl = process.env.WEMUX_DESKTOP_DEV_URL || DEFAULT_DEV_WEB_URL
      localWebTarget = resolveLocalWebTarget({ isPackaged: app.isPackaged, devUrl })
      const initialTarget = resolveDesktopWebTarget({
        env: process.env,
        isPackaged: app.isPackaged,
        devUrl,
      })
      if (initialTarget.invalidRemoteConfigReason) {
        console.warn(`[desktop] ignoring invalid ${DESKTOP_WEB_URL_ENV} (${initialTarget.invalidRemoteConfigReason}); using local built-in frontend`)
      } else if (initialTarget.mode === 'remote') {
        configuredRemoteTarget = initialTarget
        console.log(`[desktop] remote web frontend enabled: ${initialTarget.origin}`)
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
      createTray()
      openMainWindow(initialTarget)
      void ensureLocalWorkerInBackground()
      globalShortcut.register('CommandOrControl+Shift+W', toggleMainWindow)
      dispatchDeepLinks(takeDeepLinksFromArgv(process.argv))

      if (app.isPackaged) {
        desktopUpdateController.start()
      }
    })
    .catch((error) => console.error('[desktop] failed to bootstrap Electron', error))
}
