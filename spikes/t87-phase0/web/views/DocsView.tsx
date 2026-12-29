import React, { useEffect, useState } from 'react'
import * as Y from 'yjs'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { useCreateBlockNote } from '@blocknote/react'
import { withCollaboration } from '@blocknote/core/yjs'
import { BlockNoteView } from '@blocknote/mantine'
import '@blocknote/core/fonts/inter.css'
import '@blocknote/mantine/style.css'
import '@blocknote/core/style.css'

type Props = { fileId: string; token: string; userName: string }

const collectText = (node: any): string => {
  if (!node) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (typeof node.text === 'string') return node.text
  if (Array.isArray(node.content)) return node.content.map(collectText).join('')
  return ''
}

const plainTextOf = (blocks: any[]): string => blocks.map((block) => collectText(block.content)).filter(Boolean).join('\n')

function DocEditor({ ydoc, provider, userName }: { ydoc: Y.Doc; provider: HocuspocusProvider; userName: string }) {
  const editor = useCreateBlockNote(withCollaboration({
    collaboration: {
      provider,
      fragment: ydoc.getXmlFragment('prosemirror'),
      user: { name: userName, color: '#2563eb' },
    },
  }), [provider])

  useEffect(() => {
    const api = {
      typeText: (text: string) => {
        const last = editor.document[editor.document.length - 1]
        editor.insertBlocks([{ type: 'paragraph', content: text }], last, 'after')
        return editor.document
      },
      getPlainText: () => plainTextOf(editor.document as any[]),
      getBlockCount: () => editor.document.length,
      getDocumentJson: () => JSON.stringify(editor.document),
      getYDocXml: () => ydoc.getXmlFragment('prosemirror').toString(),
      getProviderInfo: () => ({ synced: provider.isSynced, authenticated: provider.isAuthenticated, hasDoc: Boolean(provider.document) }),
      editor,
    }
    ;(window as any).__t87Docs = Object.assign((window as any).__t87Docs ?? {}, api)
  }, [editor])

  return (
    <div style={{ border: '1px solid #d4d4d8', borderRadius: 8, background: '#fff', minHeight: 420, padding: 8 }} data-testid="docs-editor">
      <BlockNoteView editor={editor} />
    </div>
  )
}

export function DocsView({ fileId, token, userName }: Props) {
  const [session, setSession] = useState<{ ydoc: Y.Doc; provider: HocuspocusProvider } | null>(null)
  const [status, setStatus] = useState('connecting')

  useEffect(() => {
    if (!fileId || !token) {
      setStatus('missing fileId or token')
      return
    }
    const ydoc = new Y.Doc()
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const provider = new HocuspocusProvider({
      url: `${wsProto}//${window.location.host}/api/collab/docs/${fileId}/ws`,
      name: fileId,
      document: ydoc,
      token,
      WebSocketPolyfill: WebSocket as any,
      onSynced: () => {
        setStatus('synced')
        ;(window as any).__t87Docs = Object.assign((window as any).__t87Docs ?? {}, { fileId, synced: true, authFailed: false })
      },
      onAuthenticationFailed: ({ reason }: { reason: string }) => {
        setStatus(`auth failed: ${reason}`)
        ;(window as any).__t87Docs = Object.assign((window as any).__t87Docs ?? {}, { fileId, synced: false, authFailed: true, reason })
      },
      onStatus: ({ status: nextStatus }: { status: string }) => {
        setStatus((prev) => (prev === 'synced' ? prev : nextStatus))
      },
    } as any)
    setSession({ ydoc, provider })
    return () => {
      try { provider.destroy() } catch { /* ignore */ }
      try { ydoc.destroy() } catch { /* ignore */ }
    }
  }, [fileId, token])

  return (
    <div>
      <div style={{ marginBottom: 8, fontSize: 13, color: '#555' }} data-testid="docs-status">
        文档：{fileId || '（未指定）'} · 状态：{status} · 用户：{userName}
      </div>
      {session ? <DocEditor ydoc={session.ydoc} provider={session.provider} userName={userName} /> : <div>等待连接…</div>}
    </div>
  )
}
