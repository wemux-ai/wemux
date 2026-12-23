import type { BaseAuditAction, DocAuditAction, DrivePermissionRole, SheetAuditAction } from '@shared/types'

export const roleLabel = (role?: DrivePermissionRole): string => {
  if (role === 'owner') return '所有者'
  if (role === 'manage') return '可管理'
  if (role === 'edit') return '可编辑'
  if (role === 'read') return '只读'
  return ''
}

export const shortActorId = (id?: string | null): string => {
  if (!id) return '未知'
  const clean = id.replace(/^user:/, '').replace(/^agent:/, '')
  if (clean.length <= 8) return clean
  return `…${clean.slice(-6)}`
}

export const actorLabel = (actorType: string, actorId: string): string => {
  const kind = actorType === 'agent' ? 'Agent' : '成员'
  return `${kind} ${shortActorId(actorId)}`
}

export const formatDateTime = (iso?: string | null): string => {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return ''
  }
}

export const formatBytes = (bytes?: number | null): string => {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const DOC_AUDIT_LABELS: Record<DocAuditAction, string> = {
  'doc.created': '创建文档',
  'doc.blocks_appended': '追加内容',
  'doc.blocks_replaced': '替换内容',
  'doc.renamed': '重命名文档',
  'doc.moved': '移动文档',
  'doc.delete_requested': '申请删除文档',
  'doc.deleted': '删除文档',
  'doc.version_saved': '保存版本',
  'doc.version_restored': '恢复版本',
  'confirmation.approved': '批准请求',
  'confirmation.rejected': '拒绝请求',
  'access.denied': '越权访问被拒绝',
}

const SHEET_AUDIT_LABELS: Record<SheetAuditAction, string> = {
  'sheet.created': '创建表格',
  'sheet.snapshot_saved': '保存表格修改',
  'sheet.imported': '导入表格内容',
  'sheet.renamed': '重命名表格',
  'sheet.moved': '移动表格',
  'sheet.overwrite_requested': '申请覆盖表格',
  'sheet.import_requested': '申请导入覆盖',
  'sheet.restore_requested': '申请恢复版本',
  'sheet.delete_requested': '申请删除表格',
  'sheet.deleted': '删除表格',
  'sheet.version_restored': '恢复历史版本',
  'confirmation.approved': '批准请求',
  'confirmation.rejected': '拒绝请求',
  'access.denied': '越权访问被拒绝',
}

const BASE_AUDIT_LABELS: Record<BaseAuditAction, string> = {
  'base.created': '创建多维表格',
  'field.created': '添加字段',
  'field.updated': '修改字段',
  'field.deleted': '删除字段',
  'view.created': '创建视图',
  'record.created': '新增记录',
  'record.updated': '修改记录',
  'record.replaced': '覆盖记录',
  'record.delete_requested': '申请删除记录',
  'record.replace_requested': '申请覆盖记录',
  'record.deleted': '删除记录',
  'base.imported': '导入 CSV',
  'base.renamed': '重命名多维表格',
  'base.moved': '移动多维表格',
  'base.delete_requested': '申请删除多维表格',
  'base.deleted': '删除多维表格',
  'confirmation.approved': '批准请求',
  'confirmation.rejected': '拒绝请求',
  'access.denied': '越权访问被拒绝',
}

const fallback = (action: string) => action

export const docAuditLabel = (action: DocAuditAction): string => DOC_AUDIT_LABELS[action] ?? fallback(action)
export const sheetAuditLabel = (action: SheetAuditAction): string => SHEET_AUDIT_LABELS[action] ?? fallback(action)
export const baseAuditLabel = (action: BaseAuditAction): string => BASE_AUDIT_LABELS[action] ?? fallback(action)
