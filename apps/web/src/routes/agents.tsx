// [INPUT]: Agent 请求
// [OUTPUT]: Agent 页
// [POS]: Agents 页
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { lazy, Suspense, useEffect } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { normalizeAgentsTab, type SettingsTab } from '../components/agents/custom-agent-detail-panel-shared'

const AgentsPage = lazy(() => import('../components/agents/agents-page').then((module) => ({ default: module.AgentsPage })))

export const Route = createFileRoute('/agents' as never)({
  validateSearch: (search: Record<string, unknown>) => ({
    agentId: typeof search.agentId === 'string' && search.agentId.trim() ? search.agentId.trim() : undefined,
    tab: typeof search.tab === 'string' ? search.tab : undefined,
    create: typeof search.create === 'string' && search.create.trim() ? search.create.trim() : undefined,
  }),
  component: AgentsRoute,
})

function AgentsRoute() {
  const search = Route.useSearch() as {
    agentId?: string
    tab?: string
    create?: string
  }
  const navigate = useNavigate()
  const requestedTab: SettingsTab | undefined = normalizeAgentsTab(search.tab)

  // Rewrite legacy/unknown `?tab=` in place so the address bar matches what is rendered.
  useEffect(() => {
    if (search.tab === undefined) {
      return
    }
    if (requestedTab && search.tab === requestedTab) {
      return
    }
    void navigate({
      to: '/agents' as never,
      search: ((previous: Record<string, unknown>) => ({
        ...previous,
        tab: requestedTab,
      })) as never,
      replace: true,
    })
  }, [navigate, requestedTab, search.tab])

  return (
    <Suspense fallback={null}>
      <AgentsPage requestedAgentId={search.agentId} requestedTab={requestedTab} createToken={search.create} />
    </Suspense>
  )
}
