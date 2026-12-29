import assert from 'node:assert/strict'
import test from 'node:test'
import { WORKSPACE_TILE_THEMES, getWorkspaceTileTheme } from './workspace-tile-theme'

test('workspace tile themes are six distinct full Tailwind gradient literals', () => {
  assert.equal(WORKSPACE_TILE_THEMES.length, 6)
  assert.equal(new Set(WORKSPACE_TILE_THEMES).size, 6)
  for (const theme of WORKSPACE_TILE_THEMES) {
    assert.match(theme, /^from-[a-z]+-\d+ to-[a-z]+-\d+$/)
  }
})

test('workspace tile color is deterministic per workspace name', () => {
  assert.equal(getWorkspaceTileTheme('DE'), getWorkspaceTileTheme('DE'))
  assert.equal(getWorkspaceTileTheme('Growth Lab'), getWorkspaceTileTheme('Growth Lab'))
  assert.equal(WORKSPACE_TILE_THEMES.includes(getWorkspaceTileTheme('Wemux')), true)
  assert.equal(WORKSPACE_TILE_THEMES.includes(getWorkspaceTileTheme('设计工作室')), true)
})

test('different workspace names get different identity tiles; empty names fall back stably', () => {
  assert.notEqual(getWorkspaceTileTheme('DE'), getWorkspaceTileTheme('Growth Lab'))
  assert.equal(getWorkspaceTileTheme(''), getWorkspaceTileTheme('WS'))
  assert.equal(getWorkspaceTileTheme(null), getWorkspaceTileTheme('  '))
  assert.equal(getWorkspaceTileTheme('  DE  '), getWorkspaceTileTheme('DE'))
})
