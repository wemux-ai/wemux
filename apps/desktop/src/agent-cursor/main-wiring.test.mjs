import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const mainPath = path.join(here, '..', 'main.mjs')

test('main.mjs only performs minimal overlay wiring and leaves the worker event source unattached', async () => {
  const source = await readFile(mainPath, 'utf8')
  assert.match(source, /import \{\s*AGENT_CURSOR_PARTITION,\s*createAgentCursorOverlay,\s*\} from '\.\/agent-cursor\/index\.mjs'/)
  assert.match(source, /let agentCursorOverlay = null/)
  assert.match(source, /agentCursorOverlay = createAgentCursorOverlay\(\{[\s\S]*?overlaySession: session\.fromPartition\(AGENT_CURSOR_PARTITION\),[\s\S]*?\}\)\s*\n\s*agentCursorOverlay\.start\(\)/)
  assert.ok((source.match(/agentCursorOverlay\?\.dispose\(\)/g) || []).length >= 2, 'dispose on final quit and repeat before-quit')
  const code = source.replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /\bagentCursorOverlay\??\.attachSource\(/, 'worker bridge line owns attachSource wiring')
  assert.doesNotMatch(code, /\bagentCursorOverlay\??\.handleEvent\(/, 'worker bridge line owns event intake')
  // The main shell must not have grown a second cursor renderer or cursor IPC commands.
  assert.equal((source.match(/createAgentCursorOverlay\(/g) || []).length, 1)
  assert.doesNotMatch(source, /agent-cursor.*ipcMain|ipcMain.*agent-cursor/)
})

test('packaged Electron builds include the overlay modules and renderer assets', async () => {
  const builder = await readFile(path.join(here, '..', '..', 'electron-builder.config.cjs'), 'utf8')
  const filesBlock = builder.match(/files:\s*\[([\s\S]*?)\],/)?.[1] ?? ''
  assert.match(filesBlock, /['"]src\/agent-cursor\/\*\*['"]/, 'electron-builder files whitelist must include agent-cursor')
})
