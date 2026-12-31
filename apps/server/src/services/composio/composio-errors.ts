/**
 * [INPUT]: Composio/OAuth failure categories.
 * [OUTPUT]: Sanitized error type whose message never contains credentials or token payloads.
 * [POS]: Composio service boundary error contract.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

export class ComposioError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ComposioError'
    this.code = code
  }
}
