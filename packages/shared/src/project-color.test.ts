import assert from 'node:assert/strict'
import test from 'node:test'

import {
  deriveProjectColor,
  generateRandomProjectColor,
  getProjectColor,
  normalizeHexColor,
} from './project-color'

const HEX_COLOR = /^#[0-9a-f]{6}$/

test('normalizeHexColor expands shorthand and lowercases, with or without #', () => {
  assert.equal(normalizeHexColor('#AbC'), '#aabbcc')
  assert.equal(normalizeHexColor('f00'), '#ff0000')
  assert.equal(normalizeHexColor('#A1B2C3'), '#a1b2c3')
  assert.equal(normalizeHexColor('A1B2C3'), '#a1b2c3')
  assert.equal(normalizeHexColor('  #abc  '), '#aabbcc')
})

test('normalizeHexColor returns null for missing or blank input', () => {
  for (const value of [undefined, null, '', '   ']) {
    assert.equal(normalizeHexColor(value), null)
  }
})

test('normalizeHexColor returns null for malformed input', () => {
  for (const value of ['#', '#ab', '#abcd', '#abcde', '#abcdef0', '#ggg', '##fff', 'red']) {
    assert.equal(normalizeHexColor(value), null, value)
  }
})

test('deriveProjectColor returns a stable hex color for the same seed', () => {
  const color = deriveProjectColor('wemux')

  assert.match(color, HEX_COLOR)
  assert.equal(deriveProjectColor('wemux'), color)
  assert.equal(deriveProjectColor('  wemux  '), color)
  assert.notEqual(deriveProjectColor('wemux-web'), color)
})

test('deriveProjectColor uses the "project" seed when the input is blank', () => {
  const fallback = deriveProjectColor('project')

  assert.equal(deriveProjectColor(''), fallback)
  assert.equal(deriveProjectColor('   '), fallback)
})

test('generateRandomProjectColor maps the random hue to a hex color', (t) => {
  // One sample per 60-degree sector of the HSL color wheel.
  const cases = [
    [0, '#db4343'],
    [60, '#dbdb43'],
    [120, '#43db43'],
    [180, '#43dbdb'],
    [240, '#4343db'],
    [300, '#db43db'],
  ] as const
  const random = t.mock.method(Math, 'random')

  for (const [hue, expected] of cases) {
    random.mock.mockImplementation(() => (hue + 0.5) / 360)
    assert.equal(generateRandomProjectColor(), expected, `hue ${hue}`)
  }
})

test('getProjectColor prefers a valid explicit color', () => {
  assert.equal(getProjectColor({ name: 'wemux', color: '#ABC' }), '#aabbcc')
})

test('getProjectColor derives a color from the name when none is usable', () => {
  const derived = deriveProjectColor('wemux')

  for (const color of [undefined, null, '', 'not-a-color']) {
    assert.equal(getProjectColor({ name: 'wemux', color }), derived)
  }
})
