// [INPUT]: Route /doc/$fileId
// [OUTPUT]: 协作文档页面路由（BlockNote + Yjs/Hocuspocus）
// [POS]: apps/web route for Phase 1 docs MVP; renders DocPage with fileId from route params.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { createFileRoute } from '@tanstack/react-router'
import { DocPage } from '../components/docs/doc-page'

export const Route = createFileRoute('/doc/$fileId')({
  validateSearch: (search: Record<string, unknown>): { workspaceId?: string } => ({
    workspaceId: typeof search.workspaceId === 'string' && search.workspaceId ? search.workspaceId : undefined,
  }),
  component: DocRoute,
})

function DocRoute() {
  const { fileId } = Route.useParams()
  return <DocPage fileId={fileId} />
}
