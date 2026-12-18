// [INPUT]: Computer enrollment / remote desktop admission requests from core services.
// [OUTPUT]: Neutral ComputerGate interface, community allow-all default, and registration hook.
// [POS]: Open Core gate boundary; private hosted/commercial extensions may inject quota/admission policy.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export interface ComputerGateAccessResult {
  allowed: boolean
  message: string
}

export interface ComputerGateEnrollmentParams {
  userId: string
  platform?: string
  existingComputers: number
}

export interface ComputerGateDesktopAccessParams {
  userId: string
  computerId: string
  approvalStatus: string
}

export interface ComputerGateUsageEvent {
  type: 'computer.enrolled' | 'computer.desktop.session'
  userId: string
  computerId: string
  at: string
  metadata?: Record<string, unknown>
}

export interface ComputerGate {
  ensureEnrollmentAccess(params: ComputerGateEnrollmentParams): Promise<ComputerGateAccessResult>
  ensureDesktopAccess(params: ComputerGateDesktopAccessParams): Promise<ComputerGateAccessResult>
  recordUsageEvent(event: ComputerGateUsageEvent): void
}

/** Community default: allow all local Computer capabilities without hosted quotas. */
export const openSourceComputerGate: ComputerGate = {
  async ensureEnrollmentAccess() {
    return { allowed: true, message: 'Computer registry is available without hosted limits.' }
  },
  async ensureDesktopAccess() {
    return { allowed: true, message: 'Remote desktop is available without hosted limits.' }
  },
  recordUsageEvent() {
    // Open-source edition does not persist hosted usage telemetry here.
  },
}

let currentGate: ComputerGate = openSourceComputerGate

export const registerComputerGate = (impl: ComputerGate): void => {
  currentGate = impl
}

export const getComputerGate = (): ComputerGate => currentGate
