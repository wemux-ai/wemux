// [INPUT]: Route /sheet/$fileId
// [OUTPUT]: 表格页面路由（Univer 开源核心）
// [POS]: apps/web route for the T-87 sheet MVP; renders SheetPage with fileId from route params.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createFileRoute } from '@tanstack/react-router'
import { SheetPage } from '../components/sheets/sheet-page'

export const Route = createFileRoute('/sheet/$fileId')({
  validateSearch: (search: Record<string, unknown>): { workspaceId?: string } => ({
    workspaceId: typeof search.workspaceId === 'string' && search.workspaceId ? search.workspaceId : undefined,
  }),
  component: SheetRoute,
})

function SheetRoute() {
  const { fileId } = Route.useParams()
  return <SheetPage fileId={fileId} />
}
