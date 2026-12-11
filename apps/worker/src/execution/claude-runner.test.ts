import assert from 'node:assert/strict'
import test from 'node:test'
import { extractClaudeResultUsage, resolveClaudePermissionMode, resolveClaudeToolDecision, shouldAllowClaudeTool } from './claude-runner'

test('resolveClaudePermissionMode follows the configured runtime settings', () => {
  const settings = {
    _runtime: 'ClaudeCode' as const,
    defaultModel: '',
    permissionMode: 'bypassPermissions' as const,
    planMode: false,
  }

  assert.equal(resolveClaudePermissionMode(settings), 'bypassPermissions')
  assert.equal(resolveClaudePermissionMode({ ...settings, planMode: true }), 'plan')
  assert.equal(resolveClaudePermissionMode(undefined), 'bypassPermissions')
})

test('default permission mode allows read and delegation tools but blocks writes', () => {
  assert.equal(shouldAllowClaudeTool('default', 'Read'), true)
  assert.equal(shouldAllowClaudeTool('default', 'Task'), true)
  assert.equal(shouldAllowClaudeTool('default', 'Edit'), false)
  assert.equal(shouldAllowClaudeTool('acceptEdits', 'Edit'), true)
  assert.equal(shouldAllowClaudeTool('bypassPermissions', 'Bash'), true)
})

test('claude default mode waits for the user before allowing a write tool', async () => {
  let release: (decision: 'approved' | 'rejected') => void = () => undefined
  const waitForUserDecision = () => new Promise<'approved' | 'rejected'>((resolve) => {
    release = resolve
  })

  let settled = false
  const decisionPromise = resolveClaudeToolDecision({
    allowed: false,
    waitForUserDecision,
  }).then((decision) => {
    settled = true
    return decision
  })

  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(settled, false)

  release('approved')
  assert.equal(await decisionPromise, 'allow')
})

test('claude waits and denies only after the user rejects', async () => {
  const decision = await resolveClaudeToolDecision({
    allowed: false,
    waitForUserDecision: async () => 'rejected',
  })

  assert.equal(decision, 'deny')
})

test('claude bypass mode allows tools without asking', async () => {
  let waitCount = 0
  const decision = await resolveClaudeToolDecision({
    allowed: true,
    waitForUserDecision: async () => {
      waitCount += 1
      return 'approved'
    },
  })

  assert.equal(decision, 'allow')
  assert.equal(waitCount, 0)
})

test('extractClaudeResultUsage maps Claude Code CLI usage to ModelTokenUsage', () => {
  assert.deepEqual(
    extractClaudeResultUsage({
      usage: {
        input_tokens: 1800,
        output_tokens: 450,
        cache_creation_input_tokens: 120,
        cache_read_input_tokens: 600,
      },
    }),
    {
      inputTokens: 1800,
      outputTokens: 450,
      reasoningTokens: undefined,
      cacheReadTokens: 600,
      cacheWriteTokens: 120,
      // 真实消耗口径：input + output；cache 单独列不计入总量。
      totalTokens: 2250,
    },
  )
})

test('extractClaudeResultUsage returns undefined for missing or zero usage', () => {
  assert.equal(extractClaudeResultUsage({}), undefined)
  assert.equal(
    extractClaudeResultUsage({ usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }),
    undefined,
  )
})
