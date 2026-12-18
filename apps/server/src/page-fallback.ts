// [INPUT]: Public static file request and optional marketing/docs landing entries
// [OUTPUT]: Static asset, landing SSR response, console/marketing shell, or real 404 noindex shell
// [POS]: Control-plane catch-all page routing. Keeps unknown paths from becoming soft-404 SPA shells.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { isDocsPath } from '@shared/docs-content'
import { isIndexedMarketingPath } from '@shared/site-seo'

const consoleSpaRoutePrefixes = [
  '/actions',
  '/admin',
  '/agent-profile',
  '/agents',
  '/automations',
  '/brain',
  '/changelog',
  '/chat',
  '/dashboard',
  '/drive',
  '/embed',
  '/enterprise',
  '/execution',
  '/feedback',
  '/inbox',
  '/integrations',
  '/invite',
  '/kanban',
  '/lab',
  '/login',
  '/mcp',
  '/meeting-records',
  '/models',
  '/onboarding',
  '/overview',
  '/profile',
  '/projects',
  '/review',
  '/settings',
  '/shared',
  '/skills',
  '/tasks',
  '/teams',
  '/universe',
  '/usage',
  '/workspace',
  '/workspaces',
] as const

export const normalizePagePath = (pathname: string) => {
  if (pathname.length <= 1) {
    return pathname || '/'
  }

  return pathname.replace(/\/+$/, '') || '/'
}

export const isConsoleSpaPath = (pathname: string) => {
  const normalizedPath = normalizePagePath(pathname)
  return consoleSpaRoutePrefixes.some(
    (prefix) => normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`),
  )
}

export const isShellEligiblePath = (pathname: string) => {
  const normalizedPath = normalizePagePath(pathname)
  return isConsoleSpaPath(normalizedPath)
    || isDocsPath(normalizedPath)
    || isIndexedMarketingPath(normalizedPath)
}

export type PageRequestLandingEntry = {
  handlePageRequest: (c: { req: Request }) => Promise<Response | null>
}

export type PageRequestHandlerDeps = {
  landingEntries: PageRequestLandingEntry[]
  renderNotFoundShellPage: (request: Request) => Promise<Response>
  renderShellPage: (request: Request) => Promise<Response>
  servePublicFile: (requestPath: string) => Promise<Response | null>
}

export async function handlePageRequest(
  request: Request,
  deps: PageRequestHandlerDeps,
): Promise<Response> {
  const pathname = new URL(request.url).pathname
  const publicFile = await deps.servePublicFile(pathname)
  if (publicFile) {
    return publicFile
  }

  for (const landingEntry of deps.landingEntries) {
    const landingResponse = await landingEntry.handlePageRequest({ req: request })
    if (landingResponse) {
      return landingResponse
    }
  }

  if (isShellEligiblePath(pathname)) {
    return deps.renderShellPage(request)
  }

  return deps.renderNotFoundShellPage(request)
}
