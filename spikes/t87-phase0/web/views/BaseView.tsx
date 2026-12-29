import React, { useCallback, useEffect, useMemo, useState } from 'react'

type Props = { baseId: string; token: string; workspaceId: string; agentId: string }

type FieldDef = { id: string; key: string; name: string; type: string; options: Array<{ label: string; value: string }>; required: boolean }
type RecordRow = { id: string; values: Record<string, any>; version: number; updatedBy: string }
type AuditRow = { id: string; action: string; actorType: string; actorId: string; targetType: string; targetId: string; summary: any; createdAt: string }

const emptyValue = (type: string): any => type === 'checkbox' ? false : type === 'multi_select' ? [] : type === 'number' || type === 'duration' ? '' : ''

const parseInput = (field: FieldDef, raw: any): any => {
  if (field.type === 'checkbox') return Boolean(raw)
  if (field.type === 'number' || field.type === 'duration') return raw === '' || raw === null || raw === undefined ? null : Number(raw)
  if (field.type === 'multi_select') {
    if (Array.isArray(raw)) return raw
    return String(raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  }
  return raw === '' || raw === undefined ? null : raw
}

const displayValue = (value: any): string => {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.join(', ')
  return String(value)
}

export function BaseView({ baseId, token, workspaceId, agentId }: Props) {
  const [describe, setDescribe] = useState<{ base: any; fields: FieldDef[]; views: any[] } | null>(null)
  const [records, setRecords] = useState<RecordRow[]>([])
  const [audit, setAudit] = useState<AuditRow[]>([])
  const [drafts, setDrafts] = useState<Record<string, Record<string, any>>>({})
  const [newValues, setNewValues] = useState<Record<string, any>>({})
  const [pending, setPending] = useState<{ confirmationId: string; action: string; recordId: string } | null>(null)
  const [message, setMessage] = useState('')

  const scope = useMemo(() => ({ workspaceId: workspaceId || null }), [workspaceId])

  const call = useCallback(async (path: string, init: RequestInit = {}, opts: { agent?: boolean } = {}) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    if (opts.agent && agentId) headers['x-wemux-runtime-agent'] = agentId
    const res = await fetch(path, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(`${json.code || res.status}: ${json.message || 'request failed'}`)
    return json
  }, [token, agentId])

  const refresh = useCallback(async () => {
    if (!baseId || !token) return
    const query = `workspaceId=${encodeURIComponent(workspaceId)}`
    const [d, q, a] = await Promise.all([
      call(`/api/bases/${baseId}?${query}`),
      call(`/api/bases/${baseId}/records/query`, { method: 'POST', body: JSON.stringify({ scope, pageSize: 100 }) }),
      call(`/api/bases/${baseId}/audit?${query}&limit=50`).catch(() => ({ events: [] })),
    ])
    setDescribe({ base: d.base, fields: d.fields, views: d.views })
    setRecords(q.records)
    setAudit(a.events ?? [])
    const nextDrafts: Record<string, Record<string, any>> = {}
    for (const record of q.records) nextDrafts[record.id] = Object.fromEntries(d.fields.map((f: FieldDef) => [f.key, record.values[f.key] ?? emptyValue(f.type)]))
    setDrafts(nextDrafts)
    setNewValues((prev) => Object.keys(prev).length > 0 ? prev : Object.fromEntries(d.fields.map((f: FieldDef) => [f.key, emptyValue(f.type)])))
  }, [baseId, token, workspaceId, scope, call])

  useEffect(() => {
    refresh().catch((error) => setMessage(error instanceof Error ? error.message : String(error)))
  }, [refresh])

  const addRecord = async () => {
    try {
      const values = Object.fromEntries((describe?.fields ?? []).map((f) => [f.key, parseInput(f, newValues[f.key])]))
      await call(`/api/bases/${baseId}/records`, { method: 'POST', body: JSON.stringify({ scope, values }) }, { agent: true })
      setMessage('记录已创建')
      setNewValues(Object.fromEntries((describe?.fields ?? []).map((f) => [f.key, emptyValue(f.type)])))
      await refresh()
    } catch (error) {
      setMessage(`创建失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const saveRecord = async (record: RecordRow) => {
    try {
      const draft = drafts[record.id] ?? {}
      const patch: Record<string, any> = {}
      for (const field of describe?.fields ?? []) {
        const next = parseInput(field, draft[field.key])
        if (JSON.stringify(next) !== JSON.stringify(record.values[field.key] ?? null)) patch[field.key] = next
      }
      if (Object.keys(patch).length === 0) {
        setMessage('没有改动')
        return
      }
      await call(`/api/bases/${baseId}/records/${record.id}`, { method: 'PATCH', body: JSON.stringify({ scope, patch, expectedVersion: record.version }) }, { agent: true })
      setMessage('记录已保存')
      await refresh()
    } catch (error) {
      setMessage(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const deleteRecord = async (record: RecordRow, confirmationId?: string) => {
    try {
      const json = await call(`/api/bases/${baseId}/records/${record.id}/delete`, {
        method: 'POST',
        body: JSON.stringify({ scope, ...(confirmationId ? { confirmationId } : {}) }),
      }, { agent: true })
      if (json.result?.status === 'confirmation_required') {
        setPending({ confirmationId: json.result.confirmationId, action: json.result.action, recordId: record.id })
        setMessage('删除需要人工确认')
        return
      }
      setPending(null)
      setMessage('记录已删除')
      await refresh()
    } catch (error) {
      setMessage(`删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const decide = async (decision: 'approve' | 'reject') => {
    if (!pending) return
    try {
      // Human approval is sent without the Agent principal header.
      await call(`/api/bases/${baseId}/confirmations/${pending.confirmationId}/decide`, {
        method: 'POST',
        body: JSON.stringify({ scope, decision }),
      }, { agent: false })
      if (decision === 'approve') {
        const record = records.find((r) => r.id === pending.recordId)
        if (record) {
          await deleteRecord(record, pending.confirmationId)
          return
        }
      }
      setPending(null)
      setMessage(decision === 'approve' ? '已批准，但记录已不存在' : '已拒绝')
      await refresh()
    } catch (error) {
      setMessage(`确认失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const renderInput = (field: FieldDef, value: any, onChange: (next: any) => void, namePrefix: string) => {
    if (field.type === 'checkbox') {
      return <input type="checkbox" name={`${namePrefix}-${field.key}`} checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />
    }
    if (field.type === 'select') {
      return (
        <select name={`${namePrefix}-${field.key}`} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
          <option value="">--</option>
          {field.options.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      )
    }
    if (field.type === 'multi_select') {
      return <input name={`${namePrefix}-${field.key}`} value={displayValue(value)} onChange={(e) => onChange(e.target.value)} style={{ width: 110 }} />
    }
    return (
      <input
        name={`${namePrefix}-${field.key}`}
        type={field.type === 'number' || field.type === 'duration' ? 'number' : field.type === 'date' ? 'date' : 'text'}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        style={{ width: field.type === 'text' || field.type === 'url' ? 140 : 110 }}
      />
    )
  }

  if (!baseId || !token) return <div data-testid="base-status">缺少 baseId 或 token</div>
  if (!describe) return <div data-testid="base-status">加载中… {message}</div>

  return (
    <div style={{ fontSize: 13 }}>
      <div style={{ marginBottom: 8 }}>
        <strong data-testid="base-title">{describe.base.title}</strong> · workspace：{workspaceId || 'personal'} · {agentId ? `Agent 视角（${agentId}）` : '用户视角'}
      </div>
      <div data-testid="base-message" style={{ color: message.includes('失败') ? '#b91c1c' : '#166534', minHeight: 18, marginBottom: 6 }}>{message}</div>

      {pending && (
        <div data-testid="confirm-box" style={{ border: '1px solid #f59e0b', background: '#fffbeb', padding: 10, borderRadius: 8, marginBottom: 10 }}>
          <strong>需要确认：</strong>{pending.action} 记录 {pending.recordId}（确认单 {pending.confirmationId}）
          <button data-testid="confirm-approve" onClick={() => decide('approve')} style={{ marginLeft: 12 }}>批准</button>
          <button data-testid="confirm-reject" onClick={() => decide('reject')} style={{ marginLeft: 8 }}>拒绝</button>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10, padding: 8, background: '#f4f4f5', borderRadius: 8 }}>
        <span>新增记录：</span>
        {describe.fields.map((field) => (
          <label key={field.key} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            {field.name}{field.required ? '*' : ''}
            {renderInput(field, newValues[field.key], (next) => setNewValues((prev) => ({ ...prev, [field.key]: next })), 'new')}
          </label>
        ))}
        <button data-testid="add-record-btn" onClick={addRecord}>新增记录</button>
      </div>

      <table style={{ borderCollapse: 'collapse', width: '100%' }} data-testid="base-table">
        <thead>
          <tr style={{ background: '#fafafa' }}>
            {describe.fields.map((field) => <th key={field.key} style={{ border: '1px solid #d4d4d8', padding: 4 }}>{field.name}<div style={{ color: '#888', fontWeight: 400 }}>{field.key} · {field.type}</div></th>)}
            <th style={{ border: '1px solid #d4d4d8', padding: 4 }}>版本</th>
            <th style={{ border: '1px solid #d4d4d8', padding: 4 }}>操作</th>
          </tr>
        </thead>
        <tbody>
          {records.map((record) => (
            <tr key={record.id} data-testid={`record-${record.id}`}>
              {describe.fields.map((field) => (
                <td key={field.key} style={{ border: '1px solid #d4d4d8', padding: 4 }}>
                  {renderInput(field, drafts[record.id]?.[field.key], (next) => setDrafts((prev) => ({ ...prev, [record.id]: { ...(prev[record.id] ?? {}), [field.key]: next } })), `row-${record.id}`)}
                </td>
              ))}
              <td style={{ border: '1px solid #d4d4d8', padding: 4, textAlign: 'center' }} data-testid={`version-${record.id}`}>{record.version}</td>
              <td style={{ border: '1px solid #d4d4d8', padding: 4, whiteSpace: 'nowrap' }}>
                <button data-action="save" onClick={() => saveRecord(record)}>保存</button>
                <button data-action="delete" onClick={() => deleteRecord(record)} style={{ marginLeft: 6 }}>删除</button>
              </td>
            </tr>
          ))}
          {records.length === 0 && <tr><td colSpan={describe.fields.length + 2} style={{ textAlign: 'center', padding: 12, color: '#777' }}>暂无记录</td></tr>}
        </tbody>
      </table>

      <h4 style={{ margin: '16px 0 6px' }}>审计（最近 50 条）</h4>
      <div data-testid="audit-list" style={{ maxHeight: 220, overflow: 'auto', border: '1px solid #e4e4e7', borderRadius: 6, padding: 6, fontFamily: 'monospace', fontSize: 12 }}>
        {audit.map((event) => (
          <div key={event.id} data-action={event.action} style={{ padding: '2px 0' }}>
            {event.createdAt} | {event.action} | {event.actorType}:{event.actorId} | {event.targetType}:{event.targetId} | {JSON.stringify(event.summary)}
          </div>
        ))}
      </div>
    </div>
  )
}
