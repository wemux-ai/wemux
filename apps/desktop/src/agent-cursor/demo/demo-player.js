// [INPUT]: demo-frames.js (simulated demo:true frames) and the production cursor renderer scripts.
// [OUTPUT]: Offline playback of the generated frames on two virtual monitors; no Electron, network, storage or real input.
// [POS]: Demo-only player. Never imported by the production desktop shell.

(function bootDemoPlayer() {
  const data = window.WEMUX_CURSOR_DEMO
  const renderer = window.WemuxAgentCursorRenderer
  if (!data || !renderer) throw new Error('离线演示数据或渲染器缺失')

  const params = new URLSearchParams(window.location.search)
  const frozen = params.get('freeze') === '1'
  const screens = new Map()
  for (const display of data.displays) {
    const id = String(display.id)
    const root = document.getElementById(id === '2' ? 'cursor-left' : 'cursor-main')
    if (root) screens.set(id, renderer.mount({ root }))
  }

  const phasePill = document.getElementById('phase-pill')
  const captionEl = document.getElementById('caption')
  const clockEl = document.getElementById('clock')
  const playButton = document.getElementById('play')
  const phaseLabels = { moving: '移动', clicking: '点击', resting: '静止', ripple: '波纹', stopped: '已收起' }

  let currentMs = 0
  let appliedIndex = -1
  let playing = false
  let lastTick = 0
  let frameHandle = 0
  let lastStatus = { phase: 'stopped', caption: data.timeline[0].caption }

  function findKeyframeIndex(ms) {
    let index = 0
    for (let cursor = 0; cursor < data.keyframes.length; cursor += 1) {
      if (data.keyframes[cursor].at <= ms) index = cursor
      else break
    }
    return index
  }

  function timelineEntryAt(ms) {
    let entry = data.timeline[0]
    for (const item of data.timeline) {
      if (item.at <= ms) entry = item
      else break
    }
    return entry
  }

  function withSeekElapsed(frame, keyframeAt, ms) {
    if (!frame.ripples || frame.ripples.length === 0) return frame
    const extra = Math.max(0, ms - keyframeAt)
    const limit = Math.max(0, (frame.rippleMs || 520) - 1)
    return {
      ...frame,
      ripples: frame.ripples.map((ripple) => ({
        ...ripple,
        elapsed: Math.min(limit, (ripple.elapsed || 0) + extra),
      })),
    }
  }

  function summarize(frames) {
    const list = Object.values(frames)
    if (list.length === 0) return 'stopped'
    const withCursor = list.find((frame) => frame.cursor)
    if (withCursor) return withCursor.phase
    return 'ripple'
  }

  function applyKeyframe(index, ms) {
    if (index < 0) return
    const keyframe = data.keyframes[index]
    for (const [id, surface] of screens) {
      const frame = keyframe.frames[id]
      if (!frame) {
        surface.clear()
        continue
      }
      surface.applyFrame(withSeekElapsed(frame, keyframe.at, ms))
    }
    appliedIndex = index
    lastStatus = { phase: summarize(keyframe.frames), caption: timelineEntryAt(ms).caption }
    paintStatus()
  }

  function clearAllSurfaces() {
    for (const surface of screens.values()) surface.clear()
  }

  function paintStatus() {
    const entry = timelineEntryAt(currentMs)
    const phase = frozen || appliedIndex >= 0 ? lastStatus.phase : 'stopped'
    phasePill.textContent = phaseLabels[phase] || phase
    phasePill.dataset.phase = phase
    captionEl.textContent = entry.caption
    clockEl.textContent = (currentMs / 1000).toFixed(1) + 's / ' + (data.durationMs / 1000).toFixed(1) + 's'
    playButton.textContent = playing ? '暂停' : currentMs >= data.durationMs ? '重播' : '播放'
  }

  function reconcile(ms) {
    currentMs = Math.max(0, Math.min(data.durationMs, ms))
    const index = findKeyframeIndex(currentMs)
    if (index !== appliedIndex) applyKeyframe(index, currentMs)
    else paintStatus()
  }

  function seek(ms, options) {
    const pause = !options || options.pause !== false
    if (pause) stopLoop()
    currentMs = Math.max(0, Math.min(data.durationMs, ms))
    appliedIndex = -1
    clearAllSurfaces()
    reconcile(currentMs)
    if (!pause) {
      playing = true
      lastTick = performance.now()
      frameHandle = window.requestAnimationFrame(loop)
      paintStatus()
    }
  }

  function stopLoop() {
    playing = false
    if (frameHandle) window.cancelAnimationFrame(frameHandle)
    frameHandle = 0
  }

  function play() {
    if (currentMs >= data.durationMs) seek(0, { pause: true })
    playing = true
    lastTick = performance.now()
    frameHandle = window.requestAnimationFrame(loop)
    paintStatus()
  }

  function loop(timestamp) {
    if (!playing) return
    const delta = lastTick ? Math.min(120, timestamp - lastTick) : 16
    lastTick = timestamp
    currentMs = Math.min(data.durationMs, currentMs + Math.max(0, delta))
    reconcile(currentMs)
    if (currentMs >= data.durationMs) {
      stopLoop()
      paintStatus()
      return
    }
    frameHandle = window.requestAnimationFrame(loop)
  }

  function renderMappingTable() {
    const tbody = document.querySelector('#mapping-table tbody')
    for (const item of data.mappingExamples) {
      const row = document.createElement('tr')
      const cells = [
        item.label,
        '(' + item.point.x + ', ' + item.point.y + ') / ' + item.screenshot.width + '×' + item.screenshot.height + ' px',
        '(' + item.windowBounds.x + ', ' + item.windowBounds.y + '), ' + item.windowBounds.width + '×' + item.windowBounds.height,
        '(' + item.global.x + ', ' + item.global.y + ')',
        '屏幕 #' + item.displayId + ' · 屏内 (' + item.local.x + ', ' + item.local.y + ')',
      ]
      cells.forEach((text, index) => {
        const cell = document.createElement('td')
        if (index >= 1) cell.className = 'mono'
        cell.textContent = text
        row.appendChild(cell)
      })
      tbody.appendChild(row)
    }
  }

  playButton.addEventListener('click', () => {
    if (playing) {
      stopLoop()
      paintStatus()
      return
    }
    if (frozen) {
      document.documentElement.classList.remove('freeze')
      stopLoop()
      seek(0, { pause: false })
      return
    }
    play()
  })

  document.querySelectorAll('[data-seek]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = Number(button.getAttribute('data-seek'))
      if (!Number.isFinite(target)) return
      stopLoop()
      if (frozen) document.documentElement.classList.remove('freeze')
      seek(target, { pause: true })
    })
  })

  renderMappingTable()
  if (frozen) {
    document.documentElement.classList.add('freeze')
    stopLoop()
    seek(Number(params.get('t') || 0), { pause: true })
  } else if (params.has('t')) {
    stopLoop()
    seek(Number(params.get('t') || 0), { pause: true })
  } else {
    seek(0, { pause: false })
  }
})()
