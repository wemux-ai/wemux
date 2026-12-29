// [INPUT]: A DOM document and plain attribute/child descriptions.
// [OUTPUT]: Tiny DOM builder helpers (textContent only, never HTML string injection) and focusable-element helpers.
// [POS]: Classic-script UMD helper shared by island-app.js and dock-app.js; works with the offline fake DOM in tests.
// [PROTOCOL]: Keep all untrusted bot names as text nodes/textContent; never introduce HTML string injection.

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.WemuxOverlayDom = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const setAttributes = (element, attributes) => {
    if (!attributes) return
    for (const [name, value] of Object.entries(attributes)) {
      if (value === null || value === undefined || value === false) continue
      if (value === true) element.setAttribute(name, '')
      else element.setAttribute(name, String(value))
    }
  }

  const appendChild = (document, element, child) => {
    if (child === null || child === undefined || child === false) return
    if (Array.isArray(child)) {
      for (const item of child) appendChild(document, element, item)
      return
    }
    if (typeof child === 'string' || typeof child === 'number') {
      element.appendChild(document.createTextNode(String(child)))
      return
    }
    element.appendChild(child)
  }

  const h = (document, tag, attributes, ...children) => {
    const element = document.createElement(tag)
    setAttributes(element, attributes)
    for (const child of children) appendChild(document, element, child)
    return element
  }

  const clear = (element) => {
    if (element && typeof element.replaceChildren === 'function') element.replaceChildren()
  }

  const getFocusable = (root) => {
    if (!root || typeof root.querySelectorAll !== 'function') return []
    return Array.from(root.querySelectorAll('button')).filter((element) => (
      !element.disabled && !element.hidden && element.getAttribute('aria-hidden') !== 'true'
    ))
  }

  const focusElement = (element) => {
    if (!element || typeof element.focus !== 'function' || element.disabled) return false
    try {
      element.focus({ preventScroll: true })
      return true
    } catch {
      return false
    }
  }

  return { h, clear, getFocusable, focusElement }
})
