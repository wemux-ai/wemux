declare module 'node:assert/strict' {
  const assert: {
    equal: (actual: unknown, expected: unknown, message?: string) => void
    deepEqual: (actual: unknown, expected: unknown, message?: string) => void
    match: (actual: string, pattern: RegExp) => void
    doesNotThrow: (fn: () => void) => void
    throws: (fn: () => void) => void
    rejects: (fn: () => Promise<unknown>) => Promise<void>
  }
  export default assert
}

declare module 'node:test' {
  const test: (name: string, fn: () => void | Promise<void>) => void
  export default test
}
