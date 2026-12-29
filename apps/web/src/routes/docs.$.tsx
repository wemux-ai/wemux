// [INPUT]: GET /docs/{slug...}（无语言前缀的旧链接，如 /docs/getting-started/installation）
// [OUTPUT]: 服务端 301 跳转到 /docs/en/docs/{slug...}（不渲染 200 HTML 中间页）
// [POS]: 文档站旧链接兼容层，保持旧站 URL 不变且不进入索引。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute, redirect } from '@tanstack/react-router'
import { buildDocsLegacyRedirectUrl } from '@shared/docs-content'

export const Route = createFileRoute('/docs/$')({
  beforeLoad: ({ params }) => {
    const slugs = (params._splat ?? '').split('/').filter(Boolean)
    throw redirect({
      href: buildDocsLegacyRedirectUrl(slugs),
      statusCode: 301,
    })
  },
})
