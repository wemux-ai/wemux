// [INPUT]: GET /docs 与 /docs/
// [OUTPUT]: 服务端 301 到英文文档首页 /docs/en/docs（与 page-fallback 契约一致）
// [POS]: 文档站根路径重定向兜底；不再渲染 200 HTML + 客户端 JS 跳转包装页。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/docs/')({
  beforeLoad: () => {
    throw redirect({
      href: '/docs/en/docs',
      statusCode: 301,
    })
  },
})
