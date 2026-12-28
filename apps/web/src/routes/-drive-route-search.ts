// [INPUT]: `/drive` route search input
// [OUTPUT]: Parsed Drive route search with optional approvals dialog deep-link flag
// [POS]: Drive route search parser; keeps `/drive?approvals=1` deterministic and testable
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export type DriveRouteSearch = {
  approvals?: 1
}

export const parseDriveRouteSearch = (search: Record<string, unknown>): DriveRouteSearch => ({
  // TanStack Router JSON-parses `?approvals=1` into number 1; accept raw '1' for plain URL callers too.
  approvals: search.approvals === 1 || search.approvals === '1' ? 1 : undefined,
})
