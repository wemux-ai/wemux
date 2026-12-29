// [INPUT]: Owner-scoped Bot records, target project id, and membership change request.
// [OUTPUT]: Project Bot member/available catalogs and updated Agent config preserving existing fields.
// [POS]: Pure project Bot membership projection shared by project management UI and tests.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { readCustomAgentConfig, resolvePrimaryAgentId, writeCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord } from '@shared/types'

export const resolveProjectBotCatalog = (params: {
  agents: readonly AgentRecord[]
  projectId: string
  primaryBotId?: string
}) => {
  const projectId = params.projectId.trim()
  const primaryBotId = params.primaryBotId?.trim() || resolvePrimaryAgentId(params.agents)
  const projectAgents = params.agents.filter((agent) => agent.type.trim().toLowerCase() !== 'main')
  const memberBots = projectId
    ? projectAgents.filter((agent) => (
      agent.id !== primaryBotId
      && readCustomAgentConfig(agent.config).projectIds.includes(projectId)
    ))
    : []
  const memberBotIds = new Set(memberBots.map((agent) => agent.id))
  const availableBots = projectAgents
    .filter((agent) => agent.id !== primaryBotId && !memberBotIds.has(agent.id))
    .sort((left, right) => left.name.localeCompare(right.name))
  return {
    primaryBotId,
    memberBots,
    availableBots,
  }
}

export const buildProjectBotMembershipConfig = (
  agent: Pick<AgentRecord, 'config'>,
  projectId: string,
  include: boolean,
) => {
  const normalizedProjectId = projectId.trim()
  const profile = readCustomAgentConfig(agent.config)
  if (!normalizedProjectId) {
    return writeCustomAgentConfig(agent.config, profile)
  }
  const nextProjectIds = include
    ? Array.from(new Set([...profile.projectIds, normalizedProjectId]))
    : profile.projectIds.filter((id) => id !== normalizedProjectId)
  return writeCustomAgentConfig(agent.config, {
    ...profile,
    projectIds: nextProjectIds,
  })
}
