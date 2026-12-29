// [INPUT]: No real desktop, worker, Electron or network. Builds a scripted virtual scenario directly against the real state machine.
// [OUTPUT]: demo-frames.js containing clearly-labelled demo frames (demo: true) for demo.html + printed mapping summary.
// [POS]: Offline demo generator. These simulated events never pass through the production native-action gate and never touch real windows.
// [PROTOCOL]: Run `node apps/desktop/src/agent-cursor/demo/offline-demo.mjs` after changing state/frame shape.

import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createAgentCursorState } from '../state.mjs'
import { resolveWindowScreenshotPoint } from '../geometry.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const outputPath = path.join(here, 'demo-frames.js')

const BASE = 1_000_000_000
const DISPLAYS = [
  { id: 2, bounds: { x: -900, y: -120, width: 640, height: 400 }, scaleFactor: 2 },
  { id: 1, bounds: { x: 0, y: 0, width: 720, height: 440 }, scaleFactor: 2 },
]
const LEFT_WINDOW = { x: -740, y: -60, width: 460, height: 300 }
const LEFT_SHOT = { width: 920, height: 600 }
const MAIN_WINDOW = { x: 120, y: 70, width: 520, height: 340 }
const MAIN_SHOT = { width: 1040, height: 680 }
const DURATION_MS = 5_400
const STEP_MS = 20

const example = (label, point, windowBounds, screenshot) => {
  const resolved = resolveWindowScreenshotPoint({
    point: { ...point, screenshotWidth: screenshot.width, screenshotHeight: screenshot.height },
    windowBounds,
    displays: DISPLAYS,
  })
  if (!resolved) throw new Error(`demo mapping failed: ${label}`)
  return {
    label,
    windowBounds,
    screenshot,
    point,
    global: { x: round(resolved.global.x), y: round(resolved.global.y) },
    displayId: resolved.display.id,
    local: { x: round(resolved.local.x), y: round(resolved.local.y) },
  }
}

function round(value) {
  return Math.round(value * 1000) / 1000
}

const windowScreenshotPoint = ({ x, y, windowId, revision, windowBounds, screenshot, observedAt, withInlineWindow = true }) => ({
  space: 'window-screenshot',
  x,
  y,
  screenshotWidth: screenshot.width,
  screenshotHeight: screenshot.height,
  windowId,
  windowRevision: revision,
  ...(withInlineWindow ? { window: { bounds: windowBounds, observedAt } } : {}),
})

/** Build the deterministic demo payload. Exported for the offline determinism test. */
export const buildDemoData = () => {
  const state = createAgentCursorState({ displays: DISPLAYS, demo: true })
  const captionMarks = [
    { at: 0, label: '移动', caption: '移动：左副屏（负坐标、2× Retina）上解析窗口截图坐标，光标出现并滑向真实落点。' },
    { at: 500, label: '点击', caption: '点击：左副屏截图 (690, 450) 映射到屏内 (505, 285)，光标与点击波纹同点。' },
    { at: 600, label: '跨屏', caption: '跨屏：主屏窗口与点击使用同一套映射；左副屏旧波纹仍在收尾，两屏各自有透明层。' },
    { at: 1_100, label: '静止', caption: '静止：点击按压结束，光标保持静止态；波纹自然消散。' },
    { at: 1_900, label: '停止', caption: '停止（stop）：光标和所有波纹立即收起，无残留。' },
    { at: 2_400, label: '新会话', caption: '新会话：重新出现；窗口快照 observedAt 开始计时。' },
    { at: 3_900, label: '窗口过期', caption: '窗口过期：超过 1500ms 没有窗口刷新，不再绘制剩余光标。' },
    { at: 4_400, label: '再移动', caption: '新会话：主屏移动到截图 (700, 500) 对应位置。' },
    { at: 4_900, label: '失联', caption: '失联（disconnect）：立即收起；后续事件必须重新授权接入。' },
  ]

  const events = []
  const add = (at, action) => events.push({ at, ...action })
  const event = (at, kind, seq, sessionId, extra = {}) => {
    const base = { kind, seq, sessionId, emittedAt: BASE + at, ...extra }
    if (kind === 'cursor' || kind === 'click') {
      base.actor = extra.actor ?? { actorType: 'bot', id: 'demo-bot', name: 'Wemux' }
    }
    return base
  }

  // Session demo-a: left display move, click, then move/click on main while left ripple finishes.
  add(0, { type: 'event', event: event(0, 'window', 1, 'demo-a', { windowId: 'w-left', present: true, bounds: LEFT_WINDOW, revision: 'left-rev-1', observedAt: BASE }) })
  add(0, {
    type: 'event',
    event: event(0, 'cursor', 2, 'demo-a', {
      point: windowScreenshotPoint({ x: 230, y: 150, windowId: 'w-left', revision: 'left-rev-1', windowBounds: LEFT_WINDOW, screenshot: LEFT_SHOT, observedAt: BASE }),
    }),
  })
  add(120, {
    type: 'event',
    event: event(120, 'cursor', 3, 'demo-a', {
      point: windowScreenshotPoint({ x: 380, y: 300, windowId: 'w-left', revision: 'left-rev-1', windowBounds: LEFT_WINDOW, screenshot: LEFT_SHOT, observedAt: BASE + 120 }),
    }),
  })
  add(500, {
    type: 'event',
    event: event(500, 'click', 4, 'demo-a', {
      point: windowScreenshotPoint({ x: 690, y: 450, windowId: 'w-left', revision: 'left-rev-1', windowBounds: LEFT_WINDOW, screenshot: LEFT_SHOT, observedAt: BASE + 500 }),
      click: { button: 'left', count: 1 },
    }),
  })
  add(550, { type: 'event', event: event(550, 'window', 5, 'demo-a', { windowId: 'w-main', present: true, bounds: MAIN_WINDOW, revision: 'main-rev-1', observedAt: BASE + 550 }) })
  add(600, {
    type: 'event',
    event: event(600, 'click', 6, 'demo-a', {
      point: windowScreenshotPoint({ x: 260, y: 170, windowId: 'w-main', revision: 'main-rev-1', windowBounds: MAIN_WINDOW, screenshot: MAIN_SHOT, observedAt: BASE + 600 }),
      click: { button: 'left', count: 1 },
    }),
  })
  add(1_900, { type: 'event', event: event(1_900, 'stop', 7, 'demo-a') })

  // Session demo-b: window snapshot expires without refresh.
  add(2_400, {
    type: 'event',
    event: event(2_400, 'cursor', 1, 'demo-b', {
      point: windowScreenshotPoint({ x: 700, y: 500, windowId: 'w-main', revision: 'main-rev-1', windowBounds: MAIN_WINDOW, screenshot: MAIN_SHOT, observedAt: BASE + 2_400 }),
    }),
  })

  // Session demo-c: cursor on main, then explicit disconnect.
  add(4_400, {
    type: 'event',
    event: event(4_400, 'cursor', 1, 'demo-c', {
      point: windowScreenshotPoint({ x: 300, y: 200, windowId: 'w-main', revision: 'main-rev-1', windowBounds: MAIN_WINDOW, screenshot: MAIN_SHOT, observedAt: BASE + 4_400 }),
    }),
  })
  add(4_900, { type: 'event', event: event(4_900, 'disconnect', 2, 'demo-c') })

  const markersByTime = new Map(captionMarks.map((mark) => [mark.at, mark]))
  let caption = captionMarks[0].caption
  let eventIndex = 0
  let lastSignature = null
  const keyframes = []

  for (let ms = 0; ms <= DURATION_MS; ms += STEP_MS) {
    const mark = markersByTime.get(ms)
    if (mark) caption = mark.caption
    while (eventIndex < events.length && events[eventIndex].at <= ms) {
      const item = events[eventIndex]
      state.ingest(item.event, BASE + item.event.emittedAt - BASE)
      eventIndex += 1
    }
    const now = BASE + ms
    state.tick(now)
    const frames = state.getFrames(now)
    const signature = JSON.stringify(frames.map((frame) => ({
      ...frame,
      ripples: frame.ripples.map((ripple) => ({ ...ripple, elapsed: 0 })),
    })))
    if (signature !== lastSignature) {
      keyframes.push({
        at: ms,
        caption,
        frames: Object.fromEntries(frames.map((frame) => [String(frame.displayId), frame])),
      })
      lastSignature = signature
    }
  }

  return {
    disclaimer: '离线演示 · 仅模拟，不代表真实设备操作',
    generatedBy: 'node apps/desktop/src/agent-cursor/demo/offline-demo.mjs',
    protocol: 1,
    durationMs: DURATION_MS,
    displays: [
      {
        id: 2,
        title: '左副屏',
        note: '负坐标 (-900, -120) · 2× Retina · 640×400 逻辑点',
        bounds: DISPLAYS[0].bounds,
        scaleFactor: 2,
        screenshot: LEFT_SHOT,
        windowBounds: LEFT_WINDOW,
        fakeWindow: { title: '示例文档', left: 40, top: 34, width: 360, height: 240 },
      },
      {
        id: 1,
        title: '主屏',
        note: '原点 (0, 0) · 2× Retina · 720×440 逻辑点',
        bounds: DISPLAYS[1].bounds,
        scaleFactor: 2,
        screenshot: MAIN_SHOT,
        windowBounds: MAIN_WINDOW,
        fakeWindow: { title: '示例窗口', left: 92, top: 50, width: 440, height: 300 },
      },
    ],
    timeline: captionMarks.map(({ at, label, caption: text }) => ({ at, label, caption: text })),
    mappingExamples: [
      example('左副屏 · 2× Retina 截图 (230, 150)', { x: 230, y: 150 }, LEFT_WINDOW, LEFT_SHOT),
      example('左副屏 · 点击 (690, 450)', { x: 690, y: 450 }, LEFT_WINDOW, LEFT_SHOT),
      example('主屏 · 点击 (260, 170)', { x: 260, y: 170 }, MAIN_WINDOW, MAIN_SHOT),
      example('主屏 · 移动 (700, 500)', { x: 700, y: 500 }, MAIN_WINDOW, MAIN_SHOT),
    ],
    keyframes,
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const data = buildDemoData()
  const source = `// GENERATED by apps/desktop/src/agent-cursor/demo/offline-demo.mjs. Do not edit by hand.\n// Simulated offline demo frames only (demo: true); never real device actions.\nwindow.WEMUX_CURSOR_DEMO = ${JSON.stringify(data, null, 2)};\n`
  mkdirSync(here, { recursive: true })
  writeFileSync(outputPath, source)
  console.log(`[offline-demo] wrote ${path.relative(process.cwd(), outputPath)} (${data.keyframes.length} keyframes, ${data.durationMs}ms)`)
  for (const item of data.mappingExamples) {
    console.log(`[mapping] ${item.label}: screenshot(${item.point.x},${item.point.y})/${item.screenshot.width}x${item.screenshot.height} + window(${item.windowBounds.x},${item.windowBounds.y},${item.windowBounds.width}x${item.windowBounds.height}) -> global(${item.global.x},${item.global.y}) -> display#${item.displayId} local(${item.local.x},${item.local.y})`)
  }
}

export { outputPath }
