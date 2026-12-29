// [INPUT]: A DOM document and the narrow window.__WEMUX_OVERLAY__ bridge (state/layout/notice in, actions/interactive out).
// [OUTPUT]: Accessible compact status pill and expandable island panel: status counts, Bot rows, open-main-chat, trusted stop button carrying the rendered stopVersion and a fresh per-click actionId, close/collapse, keyboard focus trap, pointer click-through signaling.
// [POS]: Classic-script UMD renderer for island.html; no network, no Node, no HTML string injection, no approval controls.
// [PROTOCOL]: Only send actions in overlay-contract.mjs; stop-bot always carries the rendered display stopVersion and a unique per-click actionId, never a session id, stop key, message text, or approval code.

(function (root, factory) {
  const view = root.WemuxOverlayView || (typeof require === 'function' ? require('./overlay-view-model.js') : null)
  const dom = root.WemuxOverlayDom || (typeof require === 'function' ? require('./overlay-dom.js') : null)
  const api = factory(view, dom)
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.WemuxIslandApp = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function (view, dom) {
  'use strict'

  const MAX_VISIBLE_ROWS = 6

  const isInside = (rootElement, node) => {
    let current = node
    while (current) {
      if (current === rootElement) return true
      current = current.parentNode
    }
    return false
  }

  const mountIsland = ({ document: doc, bridge } = {}) => {
    if (!doc) throw new Error('document is required')
    const overlayBridge = bridge || {
      onState() {}, onLayout() {}, onNotice() {}, sendAction() { return false }, setInteractive() {}, ready() {},
    }
    let rootElement = doc.getElementById ? doc.getElementById('island-root') : null
    if (!rootElement) {
      rootElement = doc.createElement('div')
      rootElement.setAttribute('id', 'island-root')
      rootElement.setAttribute('class', 'island-root')
      doc.body.appendChild(rootElement)
    }

    let snapshot = { locale: 'zh', bots: [] }
    let layout = { mode: 'collapsed', pendingStopIds: [] }
    let notice = ''
    let lastMode = 'collapsed'
    let interactive = false
    let destroyed = false
    const mountNonce = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10) || '0'}`
    let stopActionSequence = 0
    const nextStopActionId = () => `stop-${mountNonce}-${++stopActionSequence}`

    const send = (action) => {
      if (destroyed) return false
      return overlayBridge.sendAction(action) !== false
    }

    const setInteractive = (next) => {
      if (destroyed || interactive === next) return
      interactive = next
      overlayBridge.setInteractive(next)
    }

    const buildPill = (islandView) => dom.h(
      doc,
      'button',
      {
        type: 'button',
        class: 'island-pill',
        'data-hit': '',
        'data-action': 'expand',
        'data-tone': islandView.summary.tone,
        'aria-label': islandView.expandLabel,
        'aria-expanded': 'false',
      },
      dom.h(doc, 'span', { class: `status-dot tone-${islandView.summary.tone}`, 'aria-hidden': 'true' }),
      dom.h(doc, 'span', { class: 'island-summary' }, islandView.summary.label),
      islandView.summary.count > 0
        ? dom.h(doc, 'span', { class: 'island-count' }, String(islandView.summary.count))
        : null,
      dom.h(doc, 'span', { class: 'island-chevron', 'aria-hidden': 'true' }, '⌄'),
    )

    const buildHeader = (islandView) => dom.h(
      doc,
      'div',
      { class: 'island-header' },
      dom.h(
        doc,
        'div',
        { class: 'island-title-wrap' },
        dom.h(doc, 'span', { class: `status-dot tone-${islandView.summary.tone}`, 'aria-hidden': 'true' }),
        dom.h(doc, 'span', { class: 'island-title' }, islandView.title),
      ),
      dom.h(
        doc,
        'div',
        { class: 'island-header-actions' },
        dom.h(doc, 'button', {
          type: 'button',
          class: 'icon-button',
          'data-action': 'collapse',
          'data-focus-key': 'collapse',
          'aria-label': islandView.collapseLabel,
          title: islandView.collapseLabel,
        }, '⌃'),
        dom.h(doc, 'button', {
          type: 'button',
          class: 'icon-button icon-button-close',
          'data-action': 'dismiss',
          'data-focus-key': 'dismiss',
          'aria-label': islandView.closeLabel,
          title: islandView.closeLabel,
        }, '×'),
      ),
    )

    const buildChips = (islandView) => dom.h(
      doc,
      'div',
      { class: 'island-chips', role: 'group', 'aria-label': islandView.locale === 'en' ? 'Status counts' : '状态统计' },
      islandView.chips.map((chip) => dom.h(
        doc,
        'span',
        { class: `island-chip tone-${chip.tone}`, 'data-chip': chip.key },
        dom.h(doc, 'span', { class: `status-dot tone-${chip.tone}`, 'aria-hidden': 'true' }),
        dom.h(doc, 'span', { class: 'chip-label' }, chip.label),
        dom.h(doc, 'span', { class: 'chip-count' }, String(chip.count)),
      )),
    )

    const buildRow = (bot, index, islandView, pendingStopIds) => {
      const pending = pendingStopIds.has(bot.id)
      return dom.h(
        doc,
        'div',
        {
          class: 'island-bot-row',
          role: 'listitem',
          'data-bot-row': '',
          'data-row-index': String(index),
          'data-bot-id': bot.id,
          'data-tone': bot.tone,
        },
        dom.h(doc, 'span', { class: `status-dot tone-${bot.tone}`, 'aria-hidden': 'true' }),
        dom.h(
          doc,
          'div',
          { class: 'island-bot-copy' },
          dom.h(doc, 'span', { class: 'island-bot-name', title: bot.name }, bot.name),
          dom.h(doc, 'span', { class: 'island-bot-status' }, bot.statusLabel),
        ),
        dom.h(
          doc,
          'div',
          { class: 'island-bot-actions' },
          dom.h(doc, 'button', {
            type: 'button',
            class: 'row-button',
            'data-action': 'open-chat',
            'data-bot-id': bot.id,
            'data-row-open': '',
            'data-focus-key': `open:${bot.id}`,
            'aria-label': `${islandView.openLabel} ${bot.name}`,
          }, islandView.openLabel),
          bot.canStop
            ? dom.h(doc, 'button', {
              type: 'button',
              class: 'row-button row-button-stop',
              'data-action': 'stop-bot',
              'data-bot-id': bot.id,
              'data-stop-version': String(bot.stopVersion),
              'data-focus-key': `stop:${bot.id}`,
              disabled: pending,
              'aria-label': `${islandView.stopLabel} ${bot.name}`,
            }, pending ? islandView.stoppingLabel : islandView.stopLabel)
            : null,
        ),
      )
    }

    const buildPanel = (islandView, pendingStopIds) => {
      const visibleBots = islandView.bots.slice(0, MAX_VISIBLE_ROWS)
      const hiddenCount = islandView.bots.length - visibleBots.length
      const listChildren = islandView.hasBots
        ? visibleBots.map((bot, index) => buildRow(bot, index, islandView, pendingStopIds))
        : [dom.h(doc, 'div', { class: 'island-empty' }, islandView.emptyLabel)]
      if (hiddenCount > 0) {
        listChildren.push(dom.h(doc, 'div', { class: 'island-more' }, islandView.moreLabel(hiddenCount)))
      }
      const noticeLabel = notice ? view.getNoticeLabel(notice, islandView.locale) : ''
      return dom.h(
        doc,
        'section',
        {
          class: 'island-panel',
          'data-hit': '',
          role: 'dialog',
          'aria-label': islandView.title,
          'aria-modal': 'false',
          tabindex: '-1',
        },
        buildHeader(islandView),
        buildChips(islandView),
        dom.h(doc, 'div', { class: 'island-list', role: 'list' }, listChildren),
        dom.h(
          doc,
          'div',
          { class: 'island-footer' },
          noticeLabel
            ? dom.h(doc, 'span', { class: 'island-notice', role: 'status' }, noticeLabel)
            : dom.h(doc, 'span', { class: 'island-hint' }, islandView.footerHint),
        ),
      )
    }

    const render = () => {
      if (destroyed) return
      const islandView = view.buildIslandView(snapshot)
      const mode = layout && layout.mode === 'expanded' ? 'expanded' : 'collapsed'
      const pendingStopIds = new Set(Array.isArray(layout && layout.pendingStopIds) ? layout.pendingStopIds : [])
      const activeElement = doc.activeElement
      const focusKey = activeElement && typeof activeElement.getAttribute === 'function'
        ? activeElement.getAttribute('data-focus-key')
        : null
      const hadFocusInside = activeElement ? isInside(rootElement, activeElement) : false

      doc.documentElement.setAttribute('lang', islandView.locale === 'en' ? 'en' : 'zh-CN')
      rootElement.setAttribute('data-mode', mode)
      rootElement.setAttribute('data-tone', islandView.summary.tone)
      dom.clear(rootElement)
      rootElement.appendChild(mode === 'expanded' ? buildPanel(islandView, pendingStopIds) : buildPill(islandView))

      if (mode === 'expanded') {
        if (lastMode !== 'expanded' || hadFocusInside) {
          const focusables = dom.getFocusable(rootElement)
          let restored = false
          if (focusKey) {
            const match = focusables.find((element) => element.getAttribute('data-focus-key') === focusKey)
            restored = match ? dom.focusElement(match) : false
          }
          if (!restored) {
            const target = rootElement.querySelector('[data-row-open]') || focusables[0] || rootElement.querySelector('.island-panel')
            dom.focusElement(target)
          }
        }
      } else if (lastMode === 'expanded' && hadFocusInside && activeElement && typeof activeElement.blur === 'function') {
        activeElement.blur()
      }
      lastMode = mode
    }

    const onClick = (event) => {
      const target = event.target && typeof event.target.closest === 'function'
        ? event.target.closest('[data-action]')
        : null
      if (!target || !isInside(rootElement, target)) return
      const action = target.getAttribute('data-action')
      if (action === 'expand') {
        send({ type: 'set-expanded', expanded: true })
      } else if (action === 'collapse') {
        send({ type: 'collapse' })
      } else if (action === 'dismiss') {
        send({ type: 'dismiss' })
      } else if (action === 'open-chat') {
        const botId = target.getAttribute('data-bot-id')
        if (botId) send({ type: 'open-chat', botId })
      } else if (action === 'stop-bot') {
        const botId = target.getAttribute('data-bot-id')
        const stopVersion = Number(target.getAttribute('data-stop-version'))
        if (botId && Number.isSafeInteger(stopVersion) && stopVersion > 0) {
          send({ type: 'stop-bot', botId, stopVersion, actionId: nextStopActionId() })
        }
      }
    }

    const onKeyDown = (event) => {
      const key = event.key
      const mode = layout && layout.mode === 'expanded' ? 'expanded' : 'collapsed'
      if (key === 'Escape') {
        if (mode === 'expanded') {
          event.preventDefault?.()
          send({ type: 'collapse' })
        }
        return
      }
      if (mode !== 'expanded') return
      if (key === 'Tab') {
        const focusables = dom.getFocusable(rootElement)
        if (focusables.length === 0) {
          event.preventDefault?.()
          return
        }
        const currentIndex = focusables.indexOf(doc.activeElement)
        if (event.shiftKey) {
          if (currentIndex <= 0) {
            event.preventDefault?.()
            dom.focusElement(focusables[focusables.length - 1])
          }
        } else if (currentIndex === -1 || currentIndex === focusables.length - 1) {
          event.preventDefault?.()
          dom.focusElement(focusables[0])
        }
        return
      }
      if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
        const rows = Array.from(rootElement.querySelectorAll('[data-row-open]'))
        if (rows.length === 0) return
        const activeRow = doc.activeElement && typeof doc.activeElement.closest === 'function'
          ? doc.activeElement.closest('[data-bot-row]')
          : null
        const index = activeRow ? Number(activeRow.getAttribute('data-row-index')) : -1
        const next = view.resolveListNavigation({ key, index, length: rows.length })
        if (next === null) return
        event.preventDefault?.()
        dom.focusElement(rows[next])
      }
    }

    const onPointerMove = (event) => {
      const hit = event.target && typeof event.target.closest === 'function'
        ? event.target.closest('[data-hit]')
        : null
      setInteractive(Boolean(hit && isInside(rootElement, hit)))
    }

    const onPointerLeave = () => {
      setInteractive(false)
    }

    rootElement.addEventListener('click', onClick)
    doc.addEventListener('keydown', onKeyDown)
    rootElement.addEventListener('pointermove', onPointerMove)
    rootElement.addEventListener('mousemove', onPointerMove)
    rootElement.addEventListener('mouseover', onPointerMove)
    rootElement.addEventListener('pointerleave', onPointerLeave)
    rootElement.addEventListener('mouseleave', onPointerLeave)

    const unsubscribeState = overlayBridge.onState((next) => {
      if (destroyed || !next || typeof next !== 'object') return
      snapshot = next
      render()
    })
    const unsubscribeLayout = overlayBridge.onLayout((next) => {
      if (destroyed || !next || typeof next !== 'object') return
      const previousMode = layout && layout.mode
      layout = next
      if (layout.mode !== previousMode) notice = ''
      render()
    })
    const unsubscribeNotice = overlayBridge.onNotice((payload) => {
      if (destroyed) return
      notice = payload && typeof payload.code === 'string' ? payload.code : ''
      render()
    })

    render()
    overlayBridge.ready()

    return {
      destroy() {
        if (destroyed) return
        destroyed = true
        rootElement.removeEventListener('click', onClick)
        doc.removeEventListener('keydown', onKeyDown)
        rootElement.removeEventListener('pointermove', onPointerMove)
        rootElement.removeEventListener('mousemove', onPointerMove)
        rootElement.removeEventListener('mouseover', onPointerMove)
        rootElement.removeEventListener('pointerleave', onPointerLeave)
        rootElement.removeEventListener('mouseleave', onPointerLeave)
        if (typeof unsubscribeState === 'function') unsubscribeState()
        if (typeof unsubscribeLayout === 'function') unsubscribeLayout()
        if (typeof unsubscribeNotice === 'function') unsubscribeNotice()
        dom.clear(rootElement)
      },
      getState() {
        return { snapshot, layout, notice }
      },
    }
  }

  return { mountIsland }
})
