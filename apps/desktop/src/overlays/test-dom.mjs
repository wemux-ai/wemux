// [INPUT]: Renderer DOM operations from island-app.js / dock-app.js during offline interaction tests.
// [OUTPUT]: Minimal fake DOM (elements, text nodes, bubbling events, focus, simple selectors) with no browser or Electron window.
// [POS]: Test-only helper; never imported by production modules.

export class FakeEvent {
  constructor(type, init = {}) {
    this.type = type
    this.bubbles = init.bubbles !== false
    this.cancelable = init.cancelable !== false
    this.defaultPrevented = false
    this.propagationStopped = false
    this.target = null
    this.currentTarget = null
    Object.assign(this, init)
  }

  preventDefault() {
    this.defaultPrevented = true
  }

  stopPropagation() {
    this.propagationStopped = true
  }
}

export class FakeTextNode {
  constructor(text, ownerDocument) {
    this.nodeType = 3
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this._text = String(text)
  }

  get textContent() {
    return this._text
  }

  set textContent(value) {
    this._text = String(value)
  }
}

const matchesSimple = (element, selector) => {
  if (!selector) return false
  let rest = selector
  const tagMatch = rest.match(/^([a-zA-Z][a-zA-Z0-9-]*|\*)/)
  if (tagMatch) {
    if (tagMatch[1] !== '*' && element.tagName !== tagMatch[1].toUpperCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  while (rest.length > 0) {
    if (rest[0] === '.') {
      const match = rest.match(/^\.([A-Za-z0-9_-]+)/)
      if (!match) return false
      const classes = (element.getAttribute('class') || '').split(/\s+/).filter(Boolean)
      if (!classes.includes(match[1])) return false
      rest = rest.slice(match[0].length)
    } else if (rest[0] === '#') {
      const match = rest.match(/^#([A-Za-z0-9_-]+)/)
      if (!match) return false
      if (element.getAttribute('id') !== match[1]) return false
      rest = rest.slice(match[0].length)
    } else if (rest[0] === '[') {
      const match = rest.match(/^\[([A-Za-z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/)
      if (!match) return false
      const name = match[1]
      const expected = match[2] ?? match[3] ?? match[4]
      if (!element.hasAttribute(name)) return false
      if (expected !== undefined && element.getAttribute(name) !== expected) return false
      rest = rest.slice(match[0].length)
    } else {
      return false
    }
  }
  return true
}

export class FakeElement {
  constructor(tagName, ownerDocument) {
    this.nodeType = 1
    this.tagName = tagName.toUpperCase()
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this.children = []
    this.attributes = new Map()
    this.listeners = new Map()
    this._text = ''
    this.style = {}
    this.disabled = false
    this.hidden = false
    this.tabIndex = this.tagName === 'BUTTON' ? 0 : -1
  }

  get firstChild() {
    return this.children[0] || null
  }

  get className() {
    return this.attributes.get('class') || ''
  }

  set className(value) {
    this.setAttribute('class', value)
  }

  get id() {
    return this.attributes.get('id') || ''
  }

  set id(value) {
    this.setAttribute('id', value)
  }

  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('')
  }

  set textContent(value) {
    this._text = String(value)
    this.children = []
  }

  setAttribute(name, value) {
    const stringValue = String(value)
    this.attributes.set(name, stringValue)
    if (name === 'disabled') this.disabled = true
    if (name === 'hidden') this.hidden = true
    if (name === 'tabindex') this.tabIndex = Number(stringValue)
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null
  }

  hasAttribute(name) {
    return this.attributes.has(name)
  }

  removeAttribute(name) {
    this.attributes.delete(name)
    if (name === 'disabled') this.disabled = false
    if (name === 'hidden') this.hidden = false
    if (name === 'tabindex') this.tabIndex = this.tagName === 'BUTTON' ? 0 : -1
  }

  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node)
    node.parentNode = this
    this.children.push(node)
    return node
  }

  append(...nodes) {
    for (const node of nodes) this.appendChild(node)
  }

  removeChild(node) {
    const index = this.children.indexOf(node)
    if (index >= 0) {
      this.children.splice(index, 1)
      node.parentNode = null
      if (this.ownerDocument && this.ownerDocument.activeElement === node) {
        this.ownerDocument.activeElement = this.ownerDocument.body
      }
    }
    return node
  }

  contains(node) {
    let current = node
    while (current) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
  }

  replaceChildren(...nodes) {
    const active = this.ownerDocument ? this.ownerDocument.activeElement : null
    if (active && this.contains(active)) this.ownerDocument.activeElement = this.ownerDocument.body
    for (const child of this.children) child.parentNode = null
    this.children = []
    this._text = ''
    for (const node of nodes) this.appendChild(node)
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(listener)
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type)
    if (!list) return
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
  }

  dispatchEvent(event) {
    if (!event.target) event.target = this
    let node = this
    while (node) {
      event.currentTarget = node
      const list = node.listeners ? node.listeners.get(event.type) : null
      if (list) {
        for (const listener of [...list]) listener.call(node, event)
      }
      if (event.propagationStopped || event.bubbles === false) break
      if (node === this.ownerDocument?.documentElement) {
        node = this.ownerDocument
        continue
      }
      node = node.parentNode
    }
    return !event.defaultPrevented
  }

  click() {
    if (this.disabled) return
    this.dispatchEvent(new FakeEvent('click', { bubbles: true }))
  }

  focus() {
    if (this.disabled) return
    const doc = this.ownerDocument
    if (!doc || doc.activeElement === this) return
    const previous = doc.activeElement
    if (previous && previous !== doc.body && typeof previous.blur === 'function') previous.blur()
    doc.activeElement = this
    this.dispatchEvent(new FakeEvent('focus', { bubbles: false }))
  }

  blur() {
    const doc = this.ownerDocument
    if (!doc || doc.activeElement !== this) return
    doc.activeElement = doc.body
    this.dispatchEvent(new FakeEvent('blur', { bubbles: false }))
  }

  matches(selector) {
    return selector.split(',').some((part) => matchesSimple(this, part.trim()))
  }

  closest(selector) {
    let node = this
    while (node && node.nodeType === 1) {
      if (node.matches(selector)) return node
      node = node.parentNode
    }
    return null
  }

  querySelectorAll(selector) {
    const results = []
    const walk = (node) => {
      for (const child of node.children) {
        if (child.nodeType !== 1) continue
        if (child.matches(selector)) results.push(child)
        walk(child)
      }
    }
    walk(this)
    return results
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null
  }

  getBoundingClientRect() {
    return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }
  }
}

export const createFakeDocument = () => {
  const doc = {
    activeElement: null,
    listeners: new Map(),
    documentElement: null,
    body: null,
  }
  doc.createElement = (tagName) => new FakeElement(tagName, doc)
  doc.createTextNode = (text) => new FakeTextNode(text, doc)
  doc.getElementById = (id) => doc.body.querySelector(`#${id}`)
  doc.addEventListener = (type, listener) => {
    if (!doc.listeners.has(type)) doc.listeners.set(type, [])
    doc.listeners.get(type).push(listener)
  }
  doc.removeEventListener = (type, listener) => {
    const list = doc.listeners.get(type)
    if (!list) return
    const index = list.indexOf(listener)
    if (index >= 0) list.splice(index, 1)
  }
  doc.dispatchEvent = (event) => {
    const list = doc.listeners.get(event.type) || []
    for (const listener of [...list]) listener.call(doc, event)
    return !event.defaultPrevented
  }
  doc.documentElement = new FakeElement('html', doc)
  doc.body = new FakeElement('body', doc)
  doc.documentElement.appendChild(doc.body)
  doc.activeElement = doc.body
  return doc
}
