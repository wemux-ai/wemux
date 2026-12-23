// [INPUT]: Organization membership/admin checks, placement candidate sources, runtime target store, and cloud capability.
// [OUTPUT]: Organization default runtime-target read/update (`canEdit`, options, cloud state), audit records, and authoritative dispatch resolution.
// [POS]: Server business service for collab_workspaces.default_runtime_* and runtime target precedence.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { randomUUID } from 'node:crypto'
import type { AuditLogRecord } from '../storage/postgres/governance-store'
import type { ExecutorDescriptor } from '@shared/types'
import {
  RUNTIME_TARGET_CLOUD_AVAILABLE,
  RUNTIME_TARGET_CLOUD_UNSUPPORTED,
  RUNTIME_TARGET_ERROR_MESSAGES,
  normalizeRuntimePlacementTarget,
  resolveRuntimeTarget,
  validateRuntimeTargetUpdate,
  type RuntimeCloudAvailability,
  type RuntimePlacementTarget,
  type RuntimeTargetResolution,
  type RuntimeTargetBotDefault,
  type WorkspaceRuntimeTargetResponse,
} from '@shared/runtime-placement'
import { listVisibleExecutorsForUser } from '../control-plane/collaboration'
import { executorRegistry } from '../control-plane/executor-registry'
import { getWorkspaceById, isWorkspaceMember } from '../repositories/workspace'
import { isTeamAdmin } from '../repositories/auth'
import { postgresComputerStore } from '../storage/postgres/computer-store'
import { saveAuditLog } from '../storage/postgres/governance-store'
import {
  postgresWorkspaceRuntimeTargetStore,
  type WorkspaceRuntimeTargetStore,
} from '../storage/postgres/workspace-runtime-target-store'
import { getManagedCloudGate } from './gate/managed-cloud-gate'
import {
  buildRuntimeTargetOptions,
  loadPlacementCandidateSet,
  pickFirstOnlineLocalExecutorId,
  type PlacementCandidateSet,
  type PlacementCandidateSources,
} from './placement-candidate-service'

export interface RuntimeTargetServiceFailure {
  ok: false
  status: number
  code: string
  message: string
}

export type RuntimeTargetServiceResult<T> =
  | { ok: true; value: T }
  | RuntimeTargetServiceFailure

export interface WorkspaceRuntimeTargetServiceDeps {
  workspaceExists: (workspaceId: string) => Promise<boolean>
  isMember: (workspaceId: string, userId: string) => Promise<boolean>
  isAdmin: (workspaceId: string, userId: string) => Promise<boolean>
  candidateSources: PlacementCandidateSources
  store: WorkspaceRuntimeTargetStore
  appendAudit: (record: AuditLogRecord) => void | Promise<void>
  cloud: () => RuntimeCloudAvailability
  now: () => string
  newId: () => string
}

export interface ResolveRuntimeTargetForDispatchInput {
  actorUserId: string
  workspaceId?: string | null
  explicitTarget?: RuntimePlacementTarget | null
  botDefault?: RuntimeTargetBotDefault | null
  workspaceExecutorNodeId?: string | null
  sessionExecutorNodeId?: string | null
  userDefaultExecutorId?: string | null
  projectPreferredExecutorId?: string | null
  /** Online local machine hint. Does not override an explicit target, Bot default, fixed node, or org default. */
  onlineLocalPreferenceExecutorId?: string | null
  requirements?: { computer?: boolean }
}

const defaultDeps: WorkspaceRuntimeTargetServiceDeps = {
  workspaceExists: async (workspaceId) => (await getWorkspaceById(workspaceId)) !== null,
  isMember: (workspaceId, userId) => isWorkspaceMember(workspaceId, userId),
  isAdmin: async (workspaceId, userId) => isTeamAdmin(workspaceId, userId),
  candidateSources: {
    listComputersByOwner: (ownerUserId) => postgresComputerStore.listComputersByOwner(ownerUserId),
    listVisibleExecutors: (ownerUserId) => listVisibleExecutorsForUser(ownerUserId) as ExecutorDescriptor[],
    getExecutor: (executorId) => executorRegistry.getExecutor(executorId),
  },
  store: postgresWorkspaceRuntimeTargetStore,
  appendAudit: (record) => saveAuditLog(record),
  cloud: () => {
    try {
      return getManagedCloudGate().isDevOnlyEnabled() ? RUNTIME_TARGET_CLOUD_AVAILABLE : RUNTIME_TARGET_CLOUD_UNSUPPORTED
    } catch {
      return RUNTIME_TARGET_CLOUD_UNSUPPORTED
    }
  },
  now: () => new Date().toISOString(),
  newId: () => randomUUID(),
}

export const createWorkspaceRuntimeTargetService = (
  overrides: Partial<WorkspaceRuntimeTargetServiceDeps> = {},
) => {
  const deps: WorkspaceRuntimeTargetServiceDeps = { ...defaultDeps, ...overrides }

  const loadOptions = async (params: {
    actorUserId: string
    currentTarget?: RuntimePlacementTarget | null
    thisComputerId?: string | null
  }): Promise<{ candidates: PlacementCandidateSet; options: ReturnType<typeof buildRuntimeTargetOptions> }> => {
    const cloud = deps.cloud()
    const candidates = await loadPlacementCandidateSet(params.actorUserId, deps.candidateSources)
    const options = buildRuntimeTargetOptions({
      candidates,
      actorUserId: params.actorUserId,
      cloud,
      currentTarget: params.currentTarget ?? null,
      thisComputerId: params.thisComputerId ?? null,
    })
    return { candidates, options }
  }

  const buildResponse = async (params: {
    workspaceId: string
    actorUserId: string
    canEdit: boolean
    thisComputerId?: string | null
  }): Promise<WorkspaceRuntimeTargetResponse> => {
    const record = await deps.store.read(params.workspaceId)
    const target = record?.target ?? null
    const cloud = deps.cloud()
    const { options } = await loadOptions({
      actorUserId: params.actorUserId,
      currentTarget: target,
      thisComputerId: params.thisComputerId,
    })
    return {
      workspaceId: params.workspaceId,
      target,
      options,
      cloud,
      canEdit: params.canEdit,
      ...(record?.updatedByUserId ? { updatedByUserId: record.updatedByUserId } : {}),
      ...(record?.updatedAt ? { updatedAt: record.updatedAt } : {}),
    }
  }

  const service = {
    async getRuntimeTarget(params: {
      workspaceId: string
      actorUserId: string
      thisComputerId?: string | null
    }): Promise<RuntimeTargetServiceResult<WorkspaceRuntimeTargetResponse>> {
      const workspaceId = params.workspaceId.trim()
      const actorUserId = params.actorUserId.trim()
      if (!workspaceId || !actorUserId) {
        return { ok: false, status: 400, code: 'invalid_request', message: '请求参数无效。' }
      }
      if (!(await deps.workspaceExists(workspaceId))) {
        return { ok: false, status: 404, code: 'workspace_not_found', message: '组织不存在。' }
      }
      if (!(await deps.isMember(workspaceId, actorUserId))) {
        return { ok: false, status: 403, code: 'workspace_forbidden', message: '无权限访问这个组织。' }
      }
      const canEdit = await deps.isAdmin(workspaceId, actorUserId)
      return {
        ok: true,
        value: await buildResponse({
          workspaceId,
          actorUserId,
          canEdit,
          thisComputerId: params.thisComputerId ?? null,
        }),
      }
    },

    async updateRuntimeTarget(params: {
      workspaceId: string
      actorUserId: string
      target: RuntimePlacementTarget | null
      thisComputerId?: string | null
    }): Promise<RuntimeTargetServiceResult<WorkspaceRuntimeTargetResponse>> {
      const workspaceId = params.workspaceId.trim()
      const actorUserId = params.actorUserId.trim()
      if (!workspaceId || !actorUserId) {
        return { ok: false, status: 400, code: 'invalid_request', message: '请求参数无效。' }
      }
      if (!(await deps.workspaceExists(workspaceId))) {
        return { ok: false, status: 404, code: 'workspace_not_found', message: '组织不存在。' }
      }
      if (!(await deps.isAdmin(workspaceId, actorUserId))) {
        return {
          ok: false,
          status: 403,
          code: 'workspace_forbidden',
          message: '只有组织所有者或管理员可以修改默认运行电脑。',
        }
      }

      const target = params.target === null ? null : normalizeRuntimePlacementTarget(params.target)
      const cloud = deps.cloud()
      const before = await deps.store.read(workspaceId)
      const beforeTarget = before?.target ?? null
      const { options } = await loadOptions({ actorUserId, currentTarget: beforeTarget })
      const validation = validateRuntimeTargetUpdate({
        target,
        actorUserId,
        options,
        cloud,
      })
      if (!validation.ok) {
        await deps.appendAudit({
          id: deps.newId(),
          workspaceId,
          eventType: 'workspace.runtime_target.update_rejected',
          actorType: 'user',
          actorId: actorUserId,
          payload: {
            actorUserId,
            before: beforeTarget,
            requested: target,
            code: validation.code,
            status: validation.status,
          },
          createdAt: deps.now(),
        })
        return {
          ok: false,
          status: validation.status,
          code: validation.code,
          message: validation.message || RUNTIME_TARGET_ERROR_MESSAGES[validation.code],
        }
      }

      const updatedAt = deps.now()
      const saved = await deps.store.write({
        workspaceId,
        target: validation.target,
        updatedByUserId: actorUserId,
        updatedAt,
      })
      if (!saved) {
        return { ok: false, status: 404, code: 'workspace_not_found', message: '组织不存在。' }
      }
      await deps.appendAudit({
        id: deps.newId(),
        workspaceId,
        eventType: 'workspace.runtime_target.updated',
        actorType: 'user',
        actorId: actorUserId,
        payload: {
          actorUserId,
          before: beforeTarget,
          after: validation.target,
          previousUpdatedByUserId: before?.updatedByUserId ?? null,
          updatedAt,
        },
        createdAt: updatedAt,
      })
      return {
        ok: true,
        value: await buildResponse({
          workspaceId,
          actorUserId,
          canEdit: true,
          thisComputerId: params.thisComputerId ?? null,
        }),
      }
    },

    async resolveForDispatch(
      params: ResolveRuntimeTargetForDispatchInput,
    ): Promise<RuntimeTargetResolution> {
      const actorUserId = params.actorUserId.trim()
      if (!actorUserId) {
        return {
          ok: false,
          code: 'node_not_allowed',
          status: 403,
          message: '缺少有效的用户身份。',
        }
      }
      const workspaceId = params.workspaceId?.trim() || ''
      let orgDefaultTarget: RuntimePlacementTarget | null = null
      if (workspaceId) {
        const record = await deps.store.read(workspaceId)
        orgDefaultTarget = record?.target ?? null
      }
      const cloud = deps.cloud()
      const candidates = await loadPlacementCandidateSet(actorUserId, deps.candidateSources)
      const options = buildRuntimeTargetOptions({
        candidates,
        actorUserId,
        cloud,
        currentTarget: orgDefaultTarget,
      })
      const firstOnlineLocalExecutorId = pickFirstOnlineLocalExecutorId(candidates.visibleExecutors)
      return resolveRuntimeTarget({
        explicitTarget: params.explicitTarget ?? null,
        botDefault: params.botDefault ?? null,
        workspaceExecutorNodeId: params.workspaceExecutorNodeId ?? null,
        sessionExecutorNodeId: params.sessionExecutorNodeId ?? null,
        orgDefaultTarget,
        userDefaultExecutorId: params.userDefaultExecutorId ?? null,
        projectPreferredExecutorId: params.projectPreferredExecutorId ?? null,
        onlineLocalPreferenceExecutorId: params.onlineLocalPreferenceExecutorId ?? null,
        firstOnlineLocalExecutorId,
        options,
        cloud,
        actorUserId,
        requirements: params.requirements,
      })
    },

    readWorkspaceDefaultTarget(workspaceId: string): Promise<RuntimePlacementTarget | null> {
      return deps.store.read(workspaceId).then((record) => record?.target ?? null)
    },
  }

  return service
}

export type WorkspaceRuntimeTargetService = ReturnType<typeof createWorkspaceRuntimeTargetService>

export const workspaceRuntimeTargetService = createWorkspaceRuntimeTargetService()
