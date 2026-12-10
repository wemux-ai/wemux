import { isCustomAgentEnabled, readCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord } from '../api'

/** Resolve the user Main Bot id: saved isPrimary first, else oldest enabled custom agent. */
export const resolvePrimaryAgentId = (agents: AgentRecord[]): string => {
  const owned = agents
    .filter((agent) => agent.type.trim().toLowerCase() !== 'main')
    .filter((agent) => isCustomAgentEnabled(readCustomAgentConfig(agent.config)))
  const marked = owned.find((agent) => readCustomAgentConfig(agent.config).isPrimary)
  if (marked) return marked.id
  const fallback = [...owned].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))[0]
  return fallback?.id || ''
}
