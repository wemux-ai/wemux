// [INPUT]: Public static file request and optional marketing/docs landing entries
// [OUTPUT]: Canonical 301 redirects, static asset, landing SSR response, console/marketing shell, or real 404 noindex shell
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
  '/computers',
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

// 精确路径（含尾斜杠）的服务端单跳 301；/computers/:computerId 等子路径不在表内。
const canonicalPageRedirects: Readonly<Record<string, string>> = {
  '/docs': '/docs/en/docs',
  '/docs/': '/docs/en/docs',
  '/computers': '/execution',
  '/computers/': '/execution',
}

/** 供路由中间件识别这些路径由 page-fallback 直接处理，避免尾斜杠规范化先产生多跳。 */
export const isPageFallbackCanonicalRedirectPath = (pathname: string) =>
  Object.prototype.hasOwnProperty.call(canonicalPageRedirects, pathname)

export const resolveCanonicalPageRedirect = (pathname: string): string | null =>
  canonicalPageRedirects[pathname] ?? null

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
  const requestUrl = new URL(request.url)
  const pathname = requestUrl.pathname
  const method = request.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD') {
    const redirectPath = resolveCanonicalPageRedirect(pathname)
    if (redirectPath) {
      return new Response(null, {
        headers: {
          Location: `${redirectPath}${requestUrl.search}`,
          'X-Robots-Tag': 'noindex, nofollow',
        },
        status: 301,
        statusText: 'Moved Permanently',
      })
    }
  }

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
