// [INPUT]: A DOM document and the narrow window.__WEMUX_OVERLAY__ bridge (state/layout/notice in, actions/interactive out).
// [OUTPUT]: Accessible left-edge rail and expandable Bot list: status dots, Bot rows that open the same main chat, collapse/close, keyboard focus trap, pointer click-through signaling.
// [POS]: Classic-script UMD renderer for dock.html; no network, no Node, no HTML string injection, no stop or approval controls.
// [PROTOCOL]: Only send open-chat/collapse/dismiss/set-expanded actions; never render message text, prompts, paths, tokens, or approval codes.

(function (root, factory) {
  const view = root.WemuxOverlayView || (typeof require === 'function' ? require('./overlay-view-model.js') : null)
  const dom = root.WemuxOverlayDom || (typeof require === 'function' ? require('./overlay-dom.js') : null)
  const api = factory(view, dom)
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.WemuxDockApp = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function (view, dom) {
  'use strict'

  const MAX_VISIBLE_ROWS = 8

  const isInside = (rootElement, node) => {
    let current = node
    while (current) {
      if (current === rootElement) return true
      current = current.parentNode
    }
    return false
  }

  const railTone = (counts) => {
    if (counts.waiting > 0) return 'waiting'
    if (counts.error > 0) return 'error'
    if (counts.running > 0) return 'running'
    if (counts.completed > 0) return 'completed'
    return 'idle'
  }

  const mountDock = ({ document: doc, bridge } = {}) => {
    if (!doc) throw new Error('document is required')
    const overlayBridge = bridge || {
      onState() {}, onLayout() {}, onNotice() {}, sendAction() { return false }, setInteractive() {}, ready() {},
    }
    let rootElement = doc.getElementById ? doc.getElementById('dock-root') : null
    if (!rootElement) {
      rootElement = doc.createElement('div')
      rootElement.setAttribute('id', 'dock-root')
      rootElement.setAttribute('class', 'dock-root')
      doc.body.appendChild(rootElement)
    }

    let snapshot = { locale: 'zh', bots: [] }
    let layout = { mode: 'collapsed' }
    let notice = ''
    let lastMode = 'collapsed'
    let interactive = false
    let destroyed = false

    const send = (action) => {
      if (destroyed) return false
      return overlayBridge.sendAction(action) !== false
    }

    const setInteractive = (next) => {
      if (destroyed || interactive === next) return
      interactive = next
      overlayBridge.setInteractive(next)
    }

    const buildRail = (dockView) => {
      const tone = railTone(dockView.counts)
      return dom.h(
        doc,
        'button',
        {
          type: 'button',
          class: 'dock-rail',
          'data-hit': '',
          'data-action': 'expand',
          'data-tone': tone,
          'aria-label': dockView.expandLabel,
          'aria-expanded': 'false',
        },
        dom.h(doc, 'span', { class: `status-dot tone-${tone}`, 'aria-hidden': 'true' }),
        dom.h(doc, 'span', { class: 'dock-rail-label' }, dockView.railLabel),
        dockView.counts.active > 0
          ? dom.h(doc, 'span', { class: 'dock-rail-count' }, String(dockView.counts.active))
          : null,
      )
    }

    const buildHeader = (dockView) => {
      const tone = railTone(dockView.counts)
      return dom.h(
        doc,
        'div',
        { class: 'dock-header' },
        dom.h(
          doc,
          'div',
          { class: 'dock-title-wrap' },
          dom.h(doc, 'span', { class: `status-dot tone-${tone}`, 'aria-hidden': 'true' }),
          dom.h(doc, 'span', { class: 'dock-title' }, dockView.title),
          dockView.counts.active > 0
            ? dom.h(doc, 'span', { class: 'dock-title-count' }, String(dockView.counts.active))
            : null,
        ),
        dom.h(
          doc,
          'div',
          { class: 'dock-header-actions' },
          dom.h(doc, 'button', {
            type: 'button',
            class: 'icon-button',
            'data-action': 'collapse',
            'data-focus-key': 'collapse',
            'aria-label': dockView.collapseLabel,
            title: dockView.collapseLabel,
          }, '‹'),
          dom.h(doc, 'button', {
            type: 'button',
            class: 'icon-button icon-button-close',
            'data-action': 'dismiss',
            'data-focus-key': 'dismiss',
            'aria-label': dockView.closeLabel,
            title: dockView.closeLabel,
          }, '×'),
        ),
      )
    }

    const buildRow = (bot, index, dockView) => dom.h(
      doc,
      'button',
      {
        type: 'button',
        class: 'dock-bot',
        'data-action': 'open-chat',
        'data-bot-id': bot.id,
        'data-bot-row': '',
        'data-row-index': String(index),
        'data-focus-key': `open:${bot.id}`,
        'data-tone': bot.tone,
        'aria-label': `${dockView.openLabel} ${bot.name} · ${bot.statusLabel}`,
      },
      dom.h(doc, 'span', { class: `status-dot tone-${bot.tone}`, 'aria-hidden': 'true' }),
      dom.h(
        doc,
        'span',
        { class: 'dock-bot-copy' },
        dom.h(doc, 'span', { class: 'dock-bot-name' }, bot.name),
        dom.h(doc, 'span', { class: 'dock-bot-status' }, bot.statusLabel),
      ),
      dom.h(doc, 'span', { class: 'dock-bot-chevron', 'aria-hidden': 'true' }, '›'),
    )

    const buildPanel = (dockView) => {
      const visibleBots = dockView.bots.slice(0, MAX_VISIBLE_ROWS)
      const hiddenCount = dockView.bots.length - visibleBots.length
      const listChildren = dockView.hasBots
        ? visibleBots.map((bot, index) => buildRow(bot, index, dockView))
        : [dom.h(doc, 'div', { class: 'dock-empty' }, dockView.emptyLabel)]
      if (hiddenCount > 0) {
        listChildren.push(dom.h(doc, 'div', { class: 'dock-more' }, dockView.moreLabel(hiddenCount)))
      }
      const noticeLabel = notice ? view.getNoticeLabel(notice, dockView.locale) : ''
      return dom.h(
        doc,
        'section',
        {
          class: 'dock-panel',
          'data-hit': '',
          role: 'dialog',
          'aria-label': dockView.title,
          'aria-modal': 'false',
          tabindex: '-1',
        },
        buildHeader(dockView),
        dom.h(doc, 'div', { class: 'dock-list', role: 'group', 'aria-label': dockView.title }, listChildren),
        dom.h(
          doc,
          'div',
          { class: 'dock-footer' },
          noticeLabel
            ? dom.h(doc, 'span', { class: 'dock-notice', role: 'status' }, noticeLabel)
            : dom.h(doc, 'span', { class: 'dock-hint' }, dockView.footerHint),
        ),
      )
    }

    const render = () => {
      if (destroyed) return
      const dockView = view.buildDockView(snapshot)
      const mode = layout && layout.mode === 'expanded' ? 'expanded' : 'collapsed'
      const activeElement = doc.activeElement
      const focusKey = activeElement && typeof activeElement.getAttribute === 'function'
        ? activeElement.getAttribute('data-focus-key')
        : null
      const hadFocusInside = activeElement ? isInside(rootElement, activeElement) : false

      doc.documentElement.setAttribute('lang', dockView.locale === 'en' ? 'en' : 'zh-CN')
      rootElement.setAttribute('data-mode', mode)
      rootElement.setAttribute('data-tone', railTone(dockView.counts))
      dom.clear(rootElement)
      rootElement.appendChild(mode === 'expanded' ? buildPanel(dockView) : buildRail(dockView))

      if (mode === 'expanded') {
        if (lastMode !== 'expanded' || hadFocusInside) {
          const focusables = dom.getFocusable(rootElement)
          let restored = false
          if (focusKey) {
            const match = focusables.find((element) => element.getAttribute('data-focus-key') === focusKey)
            restored = match ? dom.focusElement(match) : false
          }
          if (!restored) {
            const target = rootElement.querySelector('[data-bot-row]') || focusables[0] || rootElement.querySelector('.dock-panel')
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
        const rows = Array.from(rootElement.querySelectorAll('[data-bot-row]'))
        if (rows.length === 0) return
        const index = rows.indexOf(doc.activeElement)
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

  return { mountDock }
})
