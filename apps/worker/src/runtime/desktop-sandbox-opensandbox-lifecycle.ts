// [INPUT]: OpenSandbox connect/inspect/stop outcomes for desktop and CLI sandboxes.
// [OUTPUT]: Pure reuse/create/stop decisions that keep running containers intact.
// [POS]: Public OpenSandbox desktop-sandbox lifecycle policy used by desktop-sandbox-client.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const OPENSANDBOX_METADATA_SOURCES = ['wemux', 'vibemux'] as const

const ACTIVE_SANDBOX_STATES = new Set([
  'Creating',
  'Running',
  'Pausing',
  'Paused',
  'Resuming',
])

export const isOpenSandboxActiveState = (state?: string | null) => {
  return Boolean(state && ACTIVE_SANDBOX_STATES.has(state.trim()))
}

export const isOpenSandboxGoneState = (state?: string | null) => {
  const normalized = state?.trim()
  return !normalized || normalized === 'Deleted' || normalized === 'Error'
}

export const matchesOpenSandboxMetadataSource = (source?: string | null) => {
  const normalized = source?.trim()
  return Boolean(normalized && (OPENSANDBOX_METADATA_SOURCES as readonly string[]).includes(normalized))
}

export const shouldCreateReplacementSandbox = (params: {
  connectSucceeded: boolean
  inspectFailed?: boolean
  sandboxState?: string | null
}) => {
  if (params.connectSucceeded) {
    return false
  }
  if (params.inspectFailed) {
    return false
  }
  return isOpenSandboxGoneState(params.sandboxState)
}

export const shouldKeepRunningSandboxOnReconnect = (params: {
  connectSucceeded: boolean
  inspectFailed?: boolean
  sandboxState?: string | null
}) => {
  if (params.connectSucceeded) {
    return true
  }
  if (params.inspectFailed) {
    return true
  }
  return isOpenSandboxActiveState(params.sandboxState)
}

export const resolveOpenSandboxStopOutcome = (params: {
  killSucceeded: boolean
  stillPresent: boolean
}) => {
  if (!params.killSucceeded || params.stillPresent) {
    return {
      phase: 'error' as const,
      recycled: false,
    }
  }

  return {
    phase: 'stopped' as const,
    recycled: true,
  }
}

export const pickReusableSandboxId = (
  items: Array<{
    id?: string
    createdAt?: string | Date
    metadata?: Record<string, string>
    status?: { state?: string }
  }>,
  kind: 'desktop' | 'cli',
) => {
  return items
    .filter((item) => (
      Boolean(item.id)
      && item.metadata?.kind === kind
      && matchesOpenSandboxMetadataSource(item.metadata?.source)
      && isOpenSandboxActiveState(item.status?.state || 'Running')
    ))
    .slice()
    .sort((left, right) => {
      const rightTime = new Date(right.createdAt || 0).getTime()
      const leftTime = new Date(left.createdAt || 0).getTime()
      return rightTime - leftTime
    })[0]
    ?.id
}
