// [INPUT]: Trusted local identity observations from desktop bridge and/or loopback local worker.
// [OUTPUT]: Normalized trusted local executor identities and exact "current computer" matching helpers.
// [POS]: Pure shared identity matching boundary; hostname/machineName labels are never trusted for marking.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type TrustedLocalIdentitySource = 'desktop_bridge' | 'loopback_worker'

export interface TrustedLocalExecutorIdentity {
  /** Executor id reported by a trusted local channel (desktop IPC or loopback local worker). */
  executorId: string
  source: TrustedLocalIdentitySource
}

export interface TrustedLocalExecutorIdentityInput {
  executorId?: string | null
  source?: string | null
}

const MAX_EXECUTOR_ID_LENGTH = 256

export const normalizeTrustedLocalExecutorId = (value: unknown): string => {
  if (typeof value !== 'string') {
    return ''
  }
  const normalized = value.trim()
  if (!normalized || normalized.length > MAX_EXECUTOR_ID_LENGTH) {
    return ''
  }
  return normalized
}

export const normalizeTrustedLocalExecutorIdentities = (
  identities: ReadonlyArray<TrustedLocalExecutorIdentityInput | null | undefined>,
): TrustedLocalExecutorIdentity[] => {
  const seen = new Set<string>()
  const normalized: TrustedLocalExecutorIdentity[] = []
  for (const identity of identities) {
    if (!identity) continue
    const source = identity.source === 'desktop_bridge' || identity.source === 'loopback_worker'
      ? identity.source
      : null
    const executorId = normalizeTrustedLocalExecutorId(identity.executorId)
    if (!source || !executorId) continue
    const key = `${source}:${executorId}`
    if (seen.has(key)) continue
    seen.add(key)
    normalized.push({ source, executorId })
  }
  return normalized
}

export const resolveTrustedLocalExecutorIds = (
  identities: ReadonlyArray<TrustedLocalExecutorIdentityInput | null | undefined>,
): string[] => {
  return Array.from(new Set(
    normalizeTrustedLocalExecutorIdentities(identities).map((identity) => identity.executorId),
  ))
}

export const isCurrentComputerExecutorId = (params: {
  executorId?: string | null
  trustedIdentities: ReadonlyArray<TrustedLocalExecutorIdentityInput | null | undefined>
}): boolean => {
  const targetExecutorId = normalizeTrustedLocalExecutorId(params.executorId)
  if (!targetExecutorId) {
    return false
  }
  return resolveTrustedLocalExecutorIds(params.trustedIdentities).includes(targetExecutorId)
}
