// [INPUT]: Router match list and committed location pathname.
// [OUTPUT]: Pathname used for root shell layout decisions.
// [POS]: Keeps the root shell layout aligned with the route currently rendered by Outlet.
// [PROTOCOL]: Update this header when responsibilities change, then check AGENTS.md.

export type RootShellMatch = {
  pathname?: string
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
      return pathname
    }
  }
  return locationPathname || '/'
}
