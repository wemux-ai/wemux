declare module 'node:assert/strict' {
  const assert: {
    ok: (value: unknown, message?: string) => asserts value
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

declare module 'node:module' {
  export function createRequire(url: string | URL): (id: string) => unknown
}

declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
}

declare module 'node:path' {
  const path: {
    resolve: (...parts: string[]) => string
    dirname: (value: string) => string
    join: (...parts: string[]) => string
  }
  export default path
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}
