// [INPUT]: TanStack router instance used by the client entry.
// [OUTPUT]: Marks the router as hydrating server-rendered HTML.
// [POS]: Prevents Matches from inserting a client-only Suspense boundary during hydrateRoot.
// [PROTOCOL]: Update this header when responsibilities change, then check AGENTS.md.

export function markRouterForSsrHydration(router: {
  ssr?: {
    manifest: unknown
  }
}) {
  router.ssr = { manifest: router.ssr?.manifest }
}
