// [INPUT]: /computers route request
// [OUTPUT]: My Computers page route
// [POS]: Computers list route
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute } from '@tanstack/react-router'
import { ComputersPage } from '../components/computers/computers-page'

export const Route = createFileRoute('/computers/')({
  component: ComputersRoute,
})

function ComputersRoute() {
  return <ComputersPage />
}
