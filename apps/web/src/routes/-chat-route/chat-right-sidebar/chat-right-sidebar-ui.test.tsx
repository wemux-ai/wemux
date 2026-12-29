import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { TaskProposal } from '@shared/types'
import type { ChatTimelineInteraction } from '@shared/timeline'
import { ChatRightInteractionCard } from './interaction-card'
import { ChatRightTaskProposalCard } from './task-proposal-card'
import { DocumentApprovalStatusPill } from './document-approval'

test('ChatRightInteractionCard renders pending approval title and approve/reject actions', () => {
  const interaction: ChatTimelineInteraction = {
    id: 'interaction-1',
    type: 'approval',
    status: 'pending',
    title: 'Run npm test in workspace',
    prompt: 'Command: pnpm test',
    provider: 'codex',
  }
  const html = renderToStaticMarkup(
    <ChatRightInteractionCard
      interaction={interaction}
      language="zh"
      onRespond={() => {}}
    />,
  )
  assert.match(html, /等待确认/)
  assert.match(html, /Run npm test in workspace/)
  assert.match(html, /Command: pnpm test/)
  assert.match(html, /同意/)
  assert.match(html, /拒绝/)
})

test('ChatRightTaskProposalCard renders proposal details and actions in English', () => {
  const proposal: TaskProposal = {
    id: 'proposal-1',
    projectId: 'project-1',
    title: 'Ship right sidebar',
    description: 'Bring Orca-style right sidebar into Agent chat',
    difficulty: 'medium',
    agentManaged: 'ai',
    agentType: 'OpenCode',
  }
  const html = renderToStaticMarkup(
    <ChatRightTaskProposalCard
      proposal={proposal}
      projectName="wemux"
      language="en"
      busy={false}
      onConfirm={() => {}}
      onCancel={() => {}}
    />,
  )
  assert.match(html, /Task proposal/)
  assert.match(html, /Ship right sidebar/)
  assert.match(html, /wemux/)
  assert.match(html, /Medium/)
  assert.match(html, /AI-managed/)
  assert.match(html, /Create task/)
  assert.match(html, /Dismiss/)
})

test('task rows keep the timestamp in the title row and wrap metadata so narrow task lists never overlap', () => {
  const source = readFileSync(new URL('./items-panel.tsx', import.meta.url), 'utf8')
  assert.match(source, /min-w-0 flex-1 overflow-hidden/)
  assert.match(source, /flex min-w-0 items-start gap-2/)
  assert.match(source, /shrink-0 whitespace-nowrap pt-0\.5 text-\[10px\] text-zinc-600/)
  assert.match(source, /mt-0\.5 flex min-w-0 flex-wrap items-center gap-x-1\.5 gap-y-1/)
  assert.match(source, /inline-flex max-w-full shrink-0 items-center gap-0\.5 whitespace-nowrap/)
})

test('DocumentApprovalStatusPill exposes zh/en labels', () => {
  const zh = renderToStaticMarkup(<DocumentApprovalStatusPill status="pending" language="zh" />)
  const en = renderToStaticMarkup(<DocumentApprovalStatusPill status="approved" language="en" />)
  assert.match(zh, /待审批/)
  assert.match(en, /Approved/)
})
