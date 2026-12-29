// [INPUT]: 目标路径（可选 search）与替换/压栈模式。
// [OUTPUT]: 仅在挂载后执行一次的客户端路由重定向，渲染加载占位。
// [POS]: root/feature-gate 守卫跳转安全替代 TanStack <Navigate>，避免路由过渡期间重复触发 startTransition 导致 React #185。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

import { useEffect, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'

export function ClientRedirect({
  to,
  search,
  replace = true,
  children,
}: {
  to: string
  search?: Record<string, unknown>
  replace?: boolean
  children?: React.ReactNode
}) {
  const navigate = useNavigate()
  const triggeredRef = useRef(false)

  useEffect(() => {
    if (triggeredRef.current) {
      return
    }
    triggeredRef.current = true
    void navigate({
      to: to as never,
      ...(search ? { search: search as never } : {}),
      replace,
    })
  }, [navigate, replace, search, to])

  return <>{children ?? null}</>
}
