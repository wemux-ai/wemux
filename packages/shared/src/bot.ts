// [INPUT]: Agent records/config, effective placement policy, and bound computer summaries.
// [OUTPUT]: BotDto, BotWorkItemKind, channel summary helpers, and the pure BotDto projection.
// [POS]: Unified BOT read contract (botId = agents.id) for web/server/worker; no second entity.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { RuntimeId } from './agent-type'
import type { BotPlacementSource, BotTarget, BotTargetKind } from './bot-placement'
import type { ComputerApprovalStatus } from './types/computer'
import type { AgentRecord } from './types/task-domain'
import type { CustomAgentChannelsConfig } from './custom-agent'
import { readCustomAgentConfig } from './custom-agent'

export type BotWorkItemKind =
  | 'chat-turn'
  | 'workspace-session-turn'
  | 'project-task'
  | 'inbox-event'
  | 'cron'

export const BOT_CHANNEL_KEYS = [
  'telegram',
  'feishu',
  'wechat',
  'discord',
  'slack',
  'wecom',
  'whatsapp',
  'dingtalk',
] as const
export type BotChannelKey = typeof BOT_CHANNEL_KEYS[number]

export interface BotChannelSummaryItem {
  channel: BotChannelKey
  enabled: boolean
}

export interface BotChannelsSummary {
  total: number
  enabled: BotChannelKey[]
  channels: BotChannelSummaryItem[]
}

export interface BotDefaultTargetSummary {
  kind: BotTargetKind
  targetId?: string
  source: BotPlacementSource
  allowAgentChoice: boolean
  /** Whether chat/task dispatch currently enforces this target; absent/false means contract-only metadata. */
  runtimeEnforced?: boolean
  note?: string
}

export interface BotBoundComputerSummary {
  computerId: string
  name?: string
  online?: boolean
  approvalStatus?: ComputerApprovalStatus
  allowAgentControl?: boolean
}

export interface BotDto {
  /** Unified BOT id; always equals agents.id. */
  botId: string
  name: string
  type: string
  role: string
  summary: string
  avatarUrl: string
  ownerUserId?: string
  enabled: boolean
  archived: boolean
  isPrimary: boolean
  preferredRuntime: RuntimeId
  preferredModel: string
  status: AgentRecord['status']
  channelsSummary: BotChannelsSummary
  defaultTargetSummary: BotDefaultTargetSummary
  boundComputer?: BotBoundComputerSummary
  createdAt: string
  updatedAt: string
  lastHeartbeatAt: string | null
}

export interface BotDtoProjectionInput {
  agent: AgentRecord
  effectiveDefault: {
    target: BotTarget
    source: BotPlacementSource
    allowAgentChoice: boolean
    runtimeEnforced?: boolean
    note?: string
  }
  boundComputer?: BotBoundComputerSummary
}

export const summarizeBotChannels = (channels: CustomAgentChannelsConfig): BotChannelsSummary => {
  const items: BotChannelSummaryItem[] = BOT_CHANNEL_KEYS.map((channel) => ({
    channel,
    enabled: channels[channel]?.enabled === true,
  }))
  return {
    total: items.length,
    enabled: items.filter((item) => item.enabled).map((item) => item.channel),
    channels: items,
  }
}

export const projectBotDefaultTargetSummary = (params: {
  target: BotTarget
  source: BotPlacementSource
  allowAgentChoice: boolean
  runtimeEnforced?: boolean
  note?: string
}): BotDefaultTargetSummary => {
  const metadata = {
    ...(params.runtimeEnforced !== undefined ? { runtimeEnforced: params.runtimeEnforced } : {}),
    ...(params.note ? { note: params.note } : {}),
  }
  if (params.target.kind === 'computer') {
    return {
      kind: 'computer',
      targetId: params.target.computerId,
      source: params.source,
      allowAgentChoice: params.allowAgentChoice,
      ...metadata,
    }
  }
  if (params.target.kind === 'executor') {
    return {
      kind: 'executor',
      targetId: params.target.executorId,
      source: params.source,
      allowAgentChoice: params.allowAgentChoice,
      ...metadata,
    }
  }
  return {
    kind: 'cloud-headless',
    source: params.source,
    allowAgentChoice: params.allowAgentChoice,
    ...metadata,
  }
}

export const projectBotDto = (input: BotDtoProjectionInput): BotDto => {
  const { agent } = input
  const config = readCustomAgentConfig(agent.config)

  return {
    botId: agent.id,
    name: agent.name,
    type: agent.type,
    role: config.role,
    summary: config.summary,
    avatarUrl: config.avatarUrl,
    ownerUserId: agent.ownerUserId,
    enabled: config.enabled,
    archived: config.archived,
    isPrimary: config.isPrimary,
    preferredRuntime: config.preferredRuntime,
    preferredModel: config.preferredModel,
    status: agent.status,
    channelsSummary: summarizeBotChannels(config.channels),
    defaultTargetSummary: projectBotDefaultTargetSummary(input.effectiveDefault),
    ...(input.boundComputer ? { boundComputer: input.boundComputer } : {}),
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    lastHeartbeatAt: agent.lastHeartbeatAt,
  }
}
