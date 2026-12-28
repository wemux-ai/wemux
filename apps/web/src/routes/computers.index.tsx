// [INPUT]: /computers route request
// [OUTPUT]: Redirect to the unified workstation/node management page
// [POS]: Legacy Computers list route; /computers/:computerId remains the full-screen console.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/computers/')({
  beforeLoad: () => {
    throw redirect({
      to: '/execution',
      search: {
        createExecutor: undefined,
        editExecutorId: undefined,
        terminalExecutorId: undefined,
        workspaceId: undefined,
        teamId: undefined,
      },
      replace: true,
    })
  },
  component: () => null,
})
