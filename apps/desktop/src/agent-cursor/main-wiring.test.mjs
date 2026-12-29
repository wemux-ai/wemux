import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const mainPath = path.join(here, '..', 'main.mjs')

const stripLineComments = (source) => source.replace(/^\s*\/\/.*$/gm, '')

test('main.mjs wires the overlay to the worker SSE bridge through the trusted probe and disposes both on quit', async () => {
  const source = await readFile(mainPath, 'utf8')
  const code = stripLineComments(source)
  assert.match(source, /import \{\s*AGENT_CURSOR_PARTITION,\s*createAgentCursorOverlay,\s*createWorkerAgentCursorBridge,\s*\} from '\.\/agent-cursor\/index\.mjs'/)
  assert.match(code, /let agentCursorOverlay = null\s*\n\s*let agentCursorWorkerBridge = null/)
  assert.match(code, /agentCursorOverlay = createAgentCursorOverlay\(\{[\s\S]*?overlaySession: session\.fromPartition\(AGENT_CURSOR_PARTITION\),[\s\S]*?\}\)\s*\n\s*agentCursorOverlay\.start\(\)\s*\n\s*agentCursorWorkerBridge = createWorkerAgentCursorBridge\(\{ overlay: agentCursorOverlay \}\)\s*\n\s*agentCursorWorkerBridge\.setPort\(workerTrayStatus\.running \? workerTrayStatus\.port : null\)/)
  assert.match(code, /agentCursorWorkerBridge\?\.setPort\(workerTrayStatus\.running \? workerTrayStatus\.port : null\)\s*\n\s*return workerTrayStatus/)
  assert.ok((code.match(/agentCursorWorkerBridge\?\.dispose\(\)/g) || []).length >= 2, 'dispose bridge on final quit and repeat before-quit')
  assert.ok((code.match(/agentCursorOverlay\?\.dispose\(\)/g) || []).length >= 2, 'dispose overlay on final quit and repeat before-quit')
  assert.doesNotMatch(code, /\bagentCursorOverlay\??\.(?:attachSource|detachSource|handleEvent)\(/, 'the bridge owns source lifecycle')
  assert.equal((code.match(/createAgentCursorOverlay\(/g) || []).length, 1)
  assert.equal((code.match(/createWorkerAgentCursorBridge\(/g) || []).length, 1)
  assert.doesNotMatch(code, /agent-cursor.*ipcMain|ipcMain.*agent-cursor|wemux:agent-cursor/i, 'no renderer control surface for the cursor overlay')
})

test('packaged Electron builds include the overlay modules, bridge and renderer assets', async () => {
  const builder = await readFile(path.join(here, '..', '..', 'electron-builder.config.cjs'), 'utf8')
  const filesBlock = builder.match(/files:\s*\[([\s\S]*?)\],/)?.[1] ?? ''
  assert.match(filesBlock, /['"]src\/agent-cursor\/\*\*['"]/, 'electron-builder files whitelist must include agent-cursor')
})
