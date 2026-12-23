// [INPUT]: Route /base/$fileId
// [OUTPUT]: 多维表格页面路由
// [POS]: apps/web route for the T-87 base MVP; renders BasePage with the Drive file id.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createFileRoute } from '@tanstack/react-router'
import { BasePage } from '../components/bases/base-page'

export const Route = createFileRoute('/base/$fileId')({
  validateSearch: (search: Record<string, unknown>): { workspaceId?: string } => ({
    workspaceId: typeof search.workspaceId === 'string' && search.workspaceId ? search.workspaceId : undefined,
  }),
  component: BaseRoute,
})

function BaseRoute() {
  const { fileId } = Route.useParams()
  return <BasePage fileId={fileId} />
}
