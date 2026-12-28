// [INPUT]: Drive 请求
// [OUTPUT]: Drive 云盘页（协作目录 + 个人目录 双区树，支持 ?approvals=1 直接打开待确认审批弹窗）
// [POS]: Drive 云盘页；协作目录绑定全局当前组织（getStoredCollaborationWorkspaceId）
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { createFileRoute } from '@tanstack/react-router'
import { DrivePage } from '../components/drive/drive-page'
import { parseDriveRouteSearch } from './-drive-route-search'

export const Route = createFileRoute('/drive')({
  validateSearch: parseDriveRouteSearch,
  component: DriveRoute,
})

function DriveRoute() {
  const search = Route.useSearch()
  return <DrivePage openApprovals={search.approvals === 1} />
}
