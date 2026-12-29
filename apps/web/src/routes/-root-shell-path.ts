// [INPUT]: Router match list and committed location pathname.
// [OUTPUT]: Pathname used for root shell layout decisions.
// [POS]: Keeps the root shell layout aligned with the route currently rendered by Outlet.
// [PROTOCOL]: Update this header when responsibilities change, then check AGENTS.md.

export type RootShellMatch = {
  pathname?: string
}

/**
 * Index routes (for example `/blog/`, `/compare/`, `/use-cases/`, `/topics/`)
 * expose a trailing slash in their matched pathname, while public-route checks
 * key on the canonical no-slash path. Normalize once here so every root shell
 * decision sees the same pathname shape.
 */
const normalizeRootShellPathname = (pathname: string) => {
  if (!pathname || pathname === '/') {
    return '/'
  }
  return pathname.replace(/\/+$/, '') || '/'
}

/**
 * During a redirect the router location can advance before the matched route
 * tree commits. The root shell must follow the rendered match tree so an
 * outgoing protected page never renders outside its SidebarProvider.
 */
export const resolveRootShellPathname = (
  matches: readonly RootShellMatch[] | undefined,
  locationPathname: string,
) => {
  for (let index = (matches?.length ?? 0) - 1; index >= 0; index -= 1) {
    const pathname = matches?.[index]?.pathname
    if (typeof pathname === 'string' && pathname.startsWith('/')) {
      return normalizeRootShellPathname(pathname)
    }
  }
  return normalizeRootShellPathname(locationPathname)
}
