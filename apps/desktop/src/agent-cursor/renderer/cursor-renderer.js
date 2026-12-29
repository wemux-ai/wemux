// [INPUT]: Sanitized per-display frames from the desktop main process (window.wemuxCursor.onFrame).
// [OUTPUT]: Transparent DOM surface: blue arrow cursor, moving wake, click ripples, immediate clear on stop.
// [POS]: Sandboxed overlay renderer; no network, storage, Node or input APIs. Shared by production and offline demo.
// [PROTOCOL]: Frames are display-local DIP; never persist frame contents. Update this header when frame fields change.

(function attach(root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory()
  } else {
    root.WemuxAgentCursorRenderer = factory()
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildRenderer() {
  const MAX_RIPPLES = 8
  const SVG_NS = 'http://www.w3.org/2000/svg'
  const ARROW_PATH = 'M0 0 L0 20.5 L4.9 16.2 L8.3 23.8 L12.3 22 L9 14.6 L15.4 14.6 Z'
  const PHASES = new Set(['moving', 'clicking', 'resting', 'idle'])

  const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)

  function createElement(document, tag) {
    return document.createElement(tag)
  }

  function createArrow(document) {
    const svg = document.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('class', 'wac-arrow')
    svg.setAttribute('viewBox', '-5 -5 30 36')
    svg.setAttribute('width', '30')
    svg.setAttribute('height', '36')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', ARROW_PATH)
    path.setAttribute('fill', 'currentColor')
    path.setAttribute('stroke', '#ffffff')
    path.setAttribute('stroke-width', '1.8')
    path.setAttribute('stroke-linejoin', 'round')
    svg.appendChild(path)
    return svg
  }

  function mount(options) {
    const root = options && options.root
    if (!root) throw new Error('Agent cursor renderer needs a root element')
    const document = root.ownerDocument
    const win = document.defaultView
    const motion = (win && win.WemuxCursorMotion) || (typeof require === 'function' ? require('./cursor-motion.js') : null)
    if (!motion) throw new Error('Agent cursor motion helper is missing')
    const now = options.now || (() => win.performance.now())
    const requestFrame = options.requestAnimationFrame
      || (win && win.requestAnimationFrame ? win.requestAnimationFrame.bind(win) : (cb) => setTimeout(() => cb(now()), 16))
    const cancelFrame = options.cancelAnimationFrame
      || (win && win.cancelAnimationFrame ? win.cancelAnimationFrame.bind(win) : clearTimeout)

    root.replaceChildren()
    root.classList.add('wac-root')
    root.dataset.visible = 'false'
    root.dataset.phase = 'idle'

    const ripplesLayer = createElement(document, 'div')
    ripplesLayer.className = 'wac-ripples'
    const pointer = createElement(document, 'div')
    pointer.className = 'wac-pointer'
    pointer.dataset.visible = 'false'
    pointer.dataset.flipX = 'false'
    pointer.dataset.flipY = 'false'
    const wake = createElement(document, 'div')
    wake.className = 'wac-wake'
    const arrow = createArrow(document)
    const label = createElement(document, 'span')
    label.className = 'wac-label'
    label.textContent = 'Wemux'
    pointer.append(wake, arrow, label)
    root.append(ripplesLayer, pointer)

    const rippleNodes = new Map()
    let sessionId = null
    let lastRevision = -1
    let phase = 'idle'
    let cursorVisible = false
    let shown = null
    let target = null
    let loopHandle = 0
    let lastTickAt = 0
    let viewport = { width: 0, height: 0 }
    let destroyed = false

    const prefersReducedMotion = () => Boolean(win && win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches)

    function stopLoop() {
      if (loopHandle) {
        cancelFrame(loopHandle)
        loopHandle = 0
      }
      lastTickAt = 0
    }

    function renderPointer() {
      if (!shown) return
      pointer.style.transform = 'translate3d(' + shown.x + 'px, ' + shown.y + 'px, 0)'
      const width = viewport.width || root.clientWidth || 0
      const height = viewport.height || root.clientHeight || 0
      const flip = motion.flipLabelForPoint(shown, { width, height }, label.textContent || 'Wemux')
      pointer.dataset.flipX = flip.flipX ? 'true' : 'false'
      pointer.dataset.flipY = flip.flipY ? 'true' : 'false'
    }

    function step(timestamp) {
      loopHandle = 0
      if (destroyed || !cursorVisible || !target) return
      const at = isFiniteNumber(timestamp) ? timestamp : now()
      const dt = lastTickAt ? at - lastTickAt : 16.7
      lastTickAt = at
      shown = prefersReducedMotion()
        ? { x: target.x, y: target.y }
        : motion.advanceCursor(shown, target, dt)
      renderPointer()
      if (shown.x !== target.x || shown.y !== target.y || phase === 'moving') {
        loopHandle = requestFrame(step)
      }
    }

    function ensureLoop() {
      if (loopHandle || destroyed) return
      lastTickAt = 0
      loopHandle = requestFrame(step)
    }

    function removeRipple(id) {
      const node = rippleNodes.get(id)
      if (!node) return
      rippleNodes.delete(id)
      if (node.parentNode) node.parentNode.removeChild(node)
    }

    function clearSurface() {
      stopLoop()
      cursorVisible = false
      shown = null
      target = null
      phase = 'idle'
      sessionId = null
      lastRevision = -1
      for (const id of [...rippleNodes.keys()]) removeRipple(id)
      pointer.dataset.visible = 'false'
      pointer.dataset.flipX = 'false'
      pointer.dataset.flipY = 'false'
      root.dataset.visible = 'false'
      root.dataset.phase = 'idle'
      delete root.dataset.demo
      label.textContent = 'Wemux'
    }

    function applyFrame(frame) {
      if (destroyed) return false
      if (!frame || typeof frame !== 'object') {
        clearSurface()
        return false
      }
      const frameSession = typeof frame.sessionId === 'string' ? frame.sessionId : null
      const revision = isFiniteNumber(frame.revision) ? frame.revision : -1
      if (frame.visible !== true) {
        if (frameSession === sessionId && revision >= 0 && revision < lastRevision) return false
        clearSurface()
        return true
      }
      if (frameSession !== sessionId) {
        clearSurface()
        sessionId = frameSession
      }
      if (revision < lastRevision) return false

      if (frame.demo === true) root.dataset.demo = 'true'
      else delete root.dataset.demo

      viewport = {
        width: isFiniteNumber(frame.width) && frame.width > 0 ? frame.width : 0,
        height: isFiniteNumber(frame.height) && frame.height > 0 ? frame.height : 0,
      }
      if (isFiniteNumber(frame.rippleMs) && frame.rippleMs > 0 && frame.rippleMs <= 2000) {
        root.style.setProperty('--wac-ripple', frame.rippleMs + 'ms')
      }

      const incoming = Array.isArray(frame.ripples) ? frame.ripples.slice(0, MAX_RIPPLES) : []
      const activeIds = new Set()
      for (const ripple of incoming) {
        if (!ripple || typeof ripple.id !== 'string' || !ripple.id || !isFiniteNumber(ripple.x) || !isFiniteNumber(ripple.y)) continue
        activeIds.add(ripple.id)
        if (rippleNodes.has(ripple.id)) continue
        const node = createElement(document, 'span')
        node.className = 'wac-ripple'
        node.style.left = ripple.x + 'px'
        node.style.top = ripple.y + 'px'
        const elapsed = isFiniteNumber(ripple.elapsed) ? Math.max(0, ripple.elapsed) : 0
        node.style.setProperty('--wac-ripple-delay', (-elapsed) + 'ms')
        const cleanup = () => {
          if (rippleNodes.get(ripple.id) === node) removeRipple(ripple.id)
        }
        node.addEventListener('animationend', cleanup)
        rippleNodes.set(ripple.id, node)
        ripplesLayer.appendChild(node)
        if (rippleNodes.size > MAX_RIPPLES) {
          const oldest = rippleNodes.keys().next().value
          if (oldest !== undefined && oldest !== ripple.id) removeRipple(oldest)
        }
      }
      for (const id of [...rippleNodes.keys()]) {
        if (!activeIds.has(id)) removeRipple(id)
      }

      const nextCursor = frame.cursor && isFiniteNumber(frame.cursor.x) && isFiniteNumber(frame.cursor.y) ? frame.cursor : null
      const nextPhase = typeof frame.phase === 'string' && PHASES.has(frame.phase) ? frame.phase : 'resting'
      if (nextCursor) {
        const nextLabel = typeof nextCursor.label === 'string' && nextCursor.label.trim() ? nextCursor.label.trim().slice(0, 24) : 'Wemux'
        if (label.textContent !== nextLabel) label.textContent = nextLabel
        target = { x: nextCursor.x, y: nextCursor.y }
        if (!cursorVisible || shown === null || nextCursor.snap === true) {
          shown = { x: target.x, y: target.y }
        }
        cursorVisible = true
        phase = nextPhase
        pointer.dataset.visible = 'true'
        root.dataset.phase = phase
        renderPointer()
      } else {
        cursorVisible = false
        shown = null
        target = null
        phase = 'idle'
        pointer.dataset.visible = 'false'
        root.dataset.phase = 'idle'
        stopLoop()
      }

      lastRevision = revision
      const visible = cursorVisible || rippleNodes.size > 0
      root.dataset.visible = visible ? 'true' : 'false'
      if (cursorVisible) ensureLoop()
      return true
    }

    return {
      applyFrame,
      clear() {
        clearSurface()
      },
      getSnapshot() {
        return {
          visible: root.dataset.visible === 'true',
          phase,
          cursorVisible,
          shown: shown ? { x: shown.x, y: shown.y } : null,
          target: target ? { x: target.x, y: target.y } : null,
          label: label.textContent || 'Wemux',
          ripples: [...rippleNodes.keys()],
          revision: lastRevision,
          sessionId,
        }
      },
      destroy() {
        destroyed = true
        clearSurface()
      },
    }
  }

  let booted = false
  function boot() {
    if (booted || typeof window === 'undefined' || typeof document === 'undefined') return
    const root = document.getElementById('wemux-agent-cursor-root')
    const api = window.wemuxCursor
    if (!root || !api || typeof api.onFrame !== 'function') return
    booted = true
    const surface = mount({ root })
    api.onFrame((frame) => surface.applyFrame(frame))
  }

  if (typeof window !== 'undefined' && window.wemuxCursor) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true })
    else boot()
  }

  return Object.freeze({ mount, MAX_RIPPLES })
})
