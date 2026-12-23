import React from 'react'
import { createRoot } from 'react-dom/client'
import { DocsView } from './views/DocsView'
import { SheetsView } from './views/SheetsView'
import { BaseView } from './views/BaseView'

const params = new URLSearchParams(window.location.search)
const view = params.get('view') || 'docs'
const fileId = params.get('fileId') || ''
const baseId = params.get('baseId') || ''
const token = params.get('token') || ''
const workspaceId = params.get('workspaceId') || ''
const userName = params.get('user') || 'Tester'
const agentId = params.get('agentId') || ''

const navLink = (target: string, label: string) => {
  const next = new URLSearchParams(params)
  next.set('view', target)
  return <a href={`?${next.toString()}`} style={{ marginRight: 12 }}>{label}</a>
}

function App() {
  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', padding: 12 }}>
      <div style={{ marginBottom: 10, fontSize: 13 }}>
        <strong>T-87 阶段 0 原型</strong> · {navLink('docs', '文档')} {navLink('sheets', '表格')} {navLink('base', '多维表格')}
        <span style={{ color: '#666', marginLeft: 12 }}>user: {userName} · workspace: {workspaceId || 'personal'}{agentId ? ` · agent: ${agentId}` : ''}</span>
      </div>
      {view === 'docs' && <DocsView fileId={fileId} token={token} userName={userName} />}
      {view === 'sheets' && <SheetsView fileId={fileId} token={token} workspaceId={workspaceId} />}
      {view === 'base' && <BaseView baseId={baseId} token={token} workspaceId={workspaceId} agentId={agentId} />}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
