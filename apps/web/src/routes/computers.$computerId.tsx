// [INPUT]: /computers/$computerId route params
// [OUTPUT]: Full-screen Computer console route
// [POS]: Computers console route
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute } from '@tanstack/react-router'
import { ComputerConsole } from '../components/computers/computer-console'

export const Route = createFileRoute('/computers/$computerId')({
  component: ComputerConsoleRoute,
})

function ComputerConsoleRoute() {
  const { computerId } = Route.useParams()
  return <ComputerConsole computerId={computerId} />
}
