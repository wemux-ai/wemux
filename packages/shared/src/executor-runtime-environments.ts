// [INPUT]: None (shared runtime environment contract + upgrade allowlist).
// [OUTPUT]: Runtime environment ids, labels, probe snapshots, upgrade progress/result/job types, and validation helpers.
// [POS]: Cross-surface contract for node runtime environment detection and one-click upgrades (web/server/worker).
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const RUNTIME_ENVIRONMENT_IDS = ['opencode', 'codex', 'claude-code', 'pi'] as const
export type RuntimeEnvironmentId = typeof RUNTIME_ENVIRONMENT_IDS[number]

/** Environments the control plane may ask a worker to upgrade. Pi is bundled with the worker release. */
export const UPGRADABLE_RUNTIME_ENVIRONMENT_IDS = ['opencode', 'codex', 'claude-code'] as const
export type UpgradableRuntimeEnvironmentId = typeof UPGRADABLE_RUNTIME_ENVIRONMENT_IDS[number]

export const RUNTIME_ENVIRONMENT_LABELS: Record<RuntimeEnvironmentId, string> = {
  opencode: 'OpenCode',
  codex: 'Codex',
  'claude-code': 'Claude Code',
  pi: 'Pi',
}

export type RuntimeEnvironmentAvailability = 'available' | 'missing' | 'error'

export type RuntimeEnvironmentUpgradeAction = 'upgrade' | 'install'

export type RuntimeEnvironmentUnsupportedCode =
  | 'bundled_runtime'
  | 'npm_unavailable'
  | 'packaged_opencode'
  | 'not_allowed'
  | 'unknown_environment'

export interface ExecutorRuntimeEnvironment {
  id: RuntimeEnvironmentId
  label: string
  availability: RuntimeEnvironmentAvailability
  available: boolean
  version?: string
  detail?: string
  upgradeSupported: boolean
  upgradeAction?: RuntimeEnvironmentUpgradeAction
  upgradeStrategy?: string
  upgradeUnsupportedCode?: RuntimeEnvironmentUnsupportedCode
  upgradeUnsupportedReason?: string
}

export interface ExecutorRuntimeEnvironmentsSnapshot {
  capturedAt: string
  environments: ExecutorRuntimeEnvironment[]
}

export type RuntimeEnvironmentUpgradePhase =
  | 'preparing'
  | 'installing'
  | 'verifying'
  | 'succeeded'
  | 'failed'

export interface RuntimeEnvironmentUpgradeProgress {
  phase: RuntimeEnvironmentUpgradePhase
  percent?: number
  message: string
  at: string
}

export interface ExecutorRuntimeEnvironmentUpgradeResult {
  ok: boolean
  environmentId: RuntimeEnvironmentId
  previousVersion?: string
  version?: string
  error?: string
  code?:
    | 'invalid_environment'
    | 'unsupported'
    | 'busy'
    | 'command_failed'
    | 'timeout'
    | 'verify_failed'
    | 'unexpected_error'
  environment?: ExecutorRuntimeEnvironment
  progress: RuntimeEnvironmentUpgradeProgress[]
  startedAt: string
  finishedAt: string
}

export type RuntimeEnvironmentUpgradeJobStatus = 'running' | 'succeeded' | 'failed'

export interface RuntimeEnvironmentUpgradeJob {
  upgradeId: string
  executorId: string
  environmentId: RuntimeEnvironmentId
  status: RuntimeEnvironmentUpgradeJobStatus
  progress: RuntimeEnvironmentUpgradeProgress[]
  startedAt: string
  finishedAt?: string
  result?: ExecutorRuntimeEnvironmentUpgradeResult
  error?: string
}

export const isRuntimeEnvironmentId = (value: unknown): value is RuntimeEnvironmentId => (
  typeof value === 'string' && (RUNTIME_ENVIRONMENT_IDS as readonly string[]).includes(value)
)

export const isRuntimeEnvironmentUpgradeAllowed = (
  value: unknown,
): value is UpgradableRuntimeEnvironmentId => (
  typeof value === 'string' && (UPGRADABLE_RUNTIME_ENVIRONMENT_IDS as readonly string[]).includes(value)
)

export const getRuntimeEnvironmentLabel = (id: RuntimeEnvironmentId): string => (
  RUNTIME_ENVIRONMENT_LABELS[id]
)
