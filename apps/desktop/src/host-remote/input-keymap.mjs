// [INPUT]: Validated normalized viewer input events, display bounds in points, and macOS virtual key codes.
// [OUTPUT]: Native Swift helper commands using global display coordinates and macOS key codes.
// [POS]: Pure input mapping between browser events and the macOS CGEvent helper.
// [PROTOCOL]: Update this header when responsibilities change, then check apps/desktop/AGENTS.md.

export const MAC_VIRTUAL_KEY_CODES = Object.freeze({
  KeyA: 0,
  KeyS: 1,
  KeyD: 2,
  KeyF: 3,
  KeyH: 4,
  KeyG: 5,
  KeyZ: 6,
  KeyX: 7,
  KeyC: 8,
  KeyV: 9,
  KeyB: 11,
  KeyQ: 12,
  KeyW: 13,
  KeyE: 14,
  KeyR: 15,
  KeyY: 16,
  KeyT: 17,
  Digit1: 18,
  Digit2: 19,
  Digit3: 20,
  Digit4: 21,
  Digit6: 22,
  Digit5: 23,
  Equal: 24,
  Digit9: 25,
  Digit7: 26,
  Minus: 27,
  Digit8: 28,
  Digit0: 29,
  BracketRight: 30,
  KeyO: 31,
  KeyU: 32,
  BracketLeft: 33,
  KeyI: 34,
  KeyP: 35,
  Enter: 36,
  KeyL: 37,
  KeyJ: 38,
  Quote: 39,
  KeyK: 40,
  Semicolon: 41,
  Backslash: 42,
  Comma: 43,
  Slash: 44,
  KeyN: 45,
  KeyM: 46,
  Period: 47,
  Tab: 48,
  Space: 49,
  Backquote: 50,
  Backspace: 51,
  Escape: 53,
  MetaRight: 54,
  MetaLeft: 55,
  ShiftLeft: 56,
  CapsLock: 57,
  AltLeft: 58,
  ControlLeft: 59,
  ShiftRight: 60,
  AltRight: 61,
  ControlRight: 62,
  F1: 122,
  F2: 120,
  F3: 99,
  F4: 118,
  F5: 96,
  F6: 97,
  F7: 98,
  F8: 100,
  F9: 101,
  F10: 109,
  F11: 103,
  F12: 111,
  ArrowLeft: 123,
  ArrowRight: 124,
  ArrowDown: 125,
  ArrowUp: 126,
  Home: 115,
  End: 119,
  PageUp: 116,
  PageDown: 121,
  ForwardDelete: 117,
  Insert: 114,
})

export const resolveMacKeyCode = (code) => {
  if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(MAC_VIRTUAL_KEY_CODES, code)) {
    return null
  }
  return MAC_VIRTUAL_KEY_CODES[code]
}

export const buildNativeKeyFlags = (modifiers = {}) => {
  const flags = []
  if (modifiers.ctrl === true) flags.push('ctrl')
  if (modifiers.alt === true) flags.push('alt')
  if (modifiers.shift === true) flags.push('shift')
  if (modifiers.meta === true) flags.push('cmd')
  return flags
}

export const mapNormalizedPointToGlobal = (x, y, bounds) => {
  const width = Number(bounds?.width)
  const height = Number(bounds?.height)
  const originX = Number(bounds?.x ?? 0)
  const originY = Number(bounds?.y ?? 0)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new TypeError('display bounds must have positive width and height')
  }
  const clampedX = Math.min(1, Math.max(0, x))
  const clampedY = Math.min(1, Math.max(0, y))
  return {
    x: originX + clampedX * width,
    y: originY + clampedY * height,
  }
}

export const mapInputEventToNative = (event, bounds) => {
  if (!event || typeof event !== 'object') {
    return null
  }

  if (event.kind === 'pointer.move') {
    return {
      type: 'mouse.move',
      ...mapNormalizedPointToGlobal(event.x, event.y, bounds),
    }
  }

  if (event.kind === 'pointer.button') {
    return {
      type: 'mouse.button',
      button: event.button,
      down: event.action === 'down',
      ...mapNormalizedPointToGlobal(event.x, event.y, bounds),
    }
  }

  if (event.kind === 'wheel') {
    return {
      type: 'scroll',
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      ...mapNormalizedPointToGlobal(event.x, event.y, bounds),
    }
  }

  if (event.kind === 'key') {
    const keyCode = resolveMacKeyCode(event.code)
    if (keyCode === null) {
      return null
    }
    return {
      type: 'key',
      down: event.action === 'down',
      keyCode,
      flags: buildNativeKeyFlags(event.modifiers),
    }
  }

  return null
}
