// T-87 phase 0 verification: BlockNote-compatible Yjs + Hocuspocus over Hono WebSocket + Postgres persistence + Drive ACL.
// Run: node spikes/t87-phase0/with-test-env.mjs node --import tsx --test --test-force-exit spikes/t87-phase0/tests/collab-doc.test.ts
import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { Hono } from 'hono'
import { createNodeWebSocket } from '@hono/node-ws'
import { serve } from '@hono/node-server'
import { HocuspocusProvider } from '@hocuspocus/provider'
import WebSocket from 'ws'
import * as Y from 'yjs'
import { eq } from 'drizzle-orm'
import { closePostgres } from '../../../apps/server/src/storage/postgres/db'
import { getDrizzleDb } from '../../../apps/server/src/storage/postgres/drizzle-db'
import { driveFiles } from '../../../apps/server/src/storage/postgres/schema-core'
import { registerCollabDocWsRoute } from '../../../apps/server/src/routes/collab-doc-ws-route'
import {
  createCollabDocFile,
  createCollabDocHocuspocus,
  getCollabDocPersistenceStats,
  loadCollabDocUpdate,
  readPersistedCollabDocText,
} from '../../../apps/server/src/services/collab-doc-service'
import { addTestWorkspaceMember, createTestUser, createTestWorkspace, grantTestDrivePermission, newId } from './fixtures'

after(async () => {
  await closePostgres()
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const waitFor = async (label: string, predicate: () => boolean | Promise<boolean>, timeoutMs = 6000) => {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return
    await sleep(40)
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

const addParagraph = (doc: Y.Doc, text: string) => {
  doc.transact(() => {
    const fragment = doc.getXmlFragment('prosemirror')
    const paragraph = new Y.XmlElement('paragraph')
    const xmlText = new Y.XmlText()
    xmlText.insert(0, text)
    paragraph.insert(0, [xmlText])
    fragment.insert(fragment.length, [paragraph])
  })
}

const fragmentText = (doc: Y.Doc) => doc.getXmlFragment('prosemirror').toString()

/** Adds a no-op error listener so destroying a provider mid-reconnect after auth failure cannot crash the test process. */
class ProviderWebSocket extends WebSocket {
  constructor(address: any) {
    super(address)
    this.on('error', () => {})
  }
}

type Conn = {
  doc: Y.Doc
  provider: HocuspocusProvider
  events: { synced: boolean; authFailed: string | null; closed: boolean }
  close: () => void
}

const connectDoc = (url: string, fileId: string, token: string | null): Conn => {
  const doc = new Y.Doc()
  const events = { synced: false, authFailed: null as string | null, closed: false }
  const provider = new HocuspocusProvider({
    url,
    name: fileId,
    document: doc,
    token: token ?? '',
    WebSocketPolyfill: ProviderWebSocket as any,
    onSynced: () => { events.synced = true },
    onAuthenticationFailed: ({ reason }: { reason: string }) => { events.authFailed = reason || 'authenticationFailed' },
    onClose: () => { events.closed = true },
  } as any)
  return {
    doc,
    provider,
    events,
    close: () => {
      try {
        provider.destroy()
      } catch {
        // Provider teardown may race with a reconnect attempt after auth failure.
      }
      try {
        doc.destroy()
      } catch {
        // ignore
      }
    },
  }
}

test('T-87 docs: Hono + Hocuspocus realtime sync, Drive ACL, Postgres update log + snapshots, reconnect', async (t) => {
  const owner = await createTestUser('doc_owner')
  const member = await createTestUser('doc_member')
  const readOnly = await createTestUser('doc_readonly')
  const outsider = await createTestUser('doc_outsider')
  const wsA = await createTestWorkspace('doc_ws', owner.id)
  await addTestWorkspaceMember(wsA, member.id, 'member')
  await addTestWorkspaceMember(wsA, readOnly.id, 'member')

  const docFile = await createCollabDocFile({ userId: owner.id, workspaceId: wsA, name: 'T87 协作文档' })
  await grantTestDrivePermission(docFile.id, 'user', readOnly.id, 'read')
  const plainFile = await getDrizzleDb().insert(driveFiles).values({
    id: newId('plain_file'),
    workspaceId: null,
    parentId: null,
    name: 'plain.txt',
    fileType: 'file',
    mimeType: 'text/plain',
    sizeBytes: 1,
    s3Key: 'inline/plain.txt',
    thumbnailS3Key: null,
    contentType: 'document',
    searchText: 'plain',
    version: 1,
    visibility: 'team',
    deletedAt: null,
    createdBy: owner.id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).returning()

  const app = new Hono()
  const webSocket = createNodeWebSocket({ app })
  const { hocuspocus } = createCollabDocHocuspocus({ compactEvery: 3, debounceMs: 60, maxDebounceMs: 120 })
  registerCollabDocWsRoute(app, webSocket.upgradeWebSocket, hocuspocus)
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, () => resolve(s))
  })
  webSocket.injectWebSocket(server)
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const wsUrl = `ws://127.0.0.1:${address.port}/api/collab/docs/${docFile.id}/ws`

  try {
    // 1. Unauthenticated / unauthorized / wrong-file-type connections are rejected before sync.
    {
      const bad = connectDoc(wsUrl, docFile.id, 'not-a-token')
      await waitFor('auth failure (invalid token)', () => bad.events.authFailed !== null)
      assert.equal(bad.events.synced, false)
      await sleep(100)
      bad.close()

      const noMember = connectDoc(wsUrl, docFile.id, outsider.token)
      await waitFor('auth failure (non-member)', () => noMember.events.authFailed !== null)
      assert.equal(noMember.events.synced, false)
      await sleep(100)
      noMember.close()

      const wrongType = connectDoc(wsUrl, plainFile[0]!.id, owner.token)
      await waitFor('auth failure (not a collab doc)', () => wrongType.events.authFailed !== null)
      assert.equal(wrongType.events.synced, false)
      await sleep(100)
      wrongType.close()
      t.diagnostic('✓ invalid token / non-member / non-doc file rejected before sync')
    }

    // 2. Two clients over Hono WebSocket converge on concurrent edits.
    const ownerConn = connectDoc(wsUrl, docFile.id, owner.token)
    const memberConn = connectDoc(wsUrl, docFile.id, member.token)
    await waitFor('owner synced', () => ownerConn.events.synced)
    await waitFor('member synced', () => memberConn.events.synced)
    addParagraph(ownerConn.doc, 'Hello from owner')
    await waitFor('member sees owner text', () => fragmentText(memberConn.doc).includes('Hello from owner'))
    addParagraph(memberConn.doc, 'Reply from member')
    await waitFor('owner sees member text', () => fragmentText(ownerConn.doc).includes('Reply from member'))
    assert.equal(fragmentText(ownerConn.doc), fragmentText(memberConn.doc))
    t.diagnostic('✓ two clients synced concurrently and converged via Hocuspocus over Hono WS')

    // 3. Persistence: updates land in doc_updates / doc_snapshots and survive fresh reconstruction.
    hocuspocus.flushPendingStores()
    await waitFor('persisted content contains both edits', async () => {
      const text = await readPersistedCollabDocText(docFile.id)
      return text.includes('Hello from owner') && text.includes('Reply from member')
    })
    const persistedStats = await getCollabDocPersistenceStats(docFile.id)
    assert.ok(persistedStats.snapshots + persistedStats.updates > 0, `expected persisted rows, got ${JSON.stringify(persistedStats)}`)
    const fileRow = (await getDrizzleDb().select().from(driveFiles).where(eq(driveFiles.id, docFile.id)))[0]!
    assert.ok(fileRow.updatedAt >= docFile.updatedAt)
    t.diagnostic(`✓ Postgres persistence: ${JSON.stringify(persistedStats)}`)

    // 4. Explicit read-only Drive permission can read, but writes must not persist.
    {
      const roConn = connectDoc(wsUrl, docFile.id, readOnly.token)
      await waitFor('readonly synced', () => roConn.events.synced)
      assert.ok(fragmentText(roConn.doc).includes('Hello from owner'), 'readonly client received document')
      addParagraph(roConn.doc, 'READONLY_SHOULD_NOT_PERSIST')
      await sleep(500)
      hocuspocus.flushPendingStores()
      await sleep(150)
      const persisted = await readPersistedCollabDocText(docFile.id)
      assert.ok(!persisted.includes('READONLY_SHOULD_NOT_PERSIST'), 'read-only edit must not be persisted')
      roConn.close()
      t.diagnostic('✓ read-only Drive permission: can read, edits not persisted')
    }

    ownerConn.close()
    memberConn.close()
    await sleep(150)

    // 5. Snapshot compaction + reload from Postgres.
    for (let i = 1; i <= 6; i += 1) {
      const c = connectDoc(wsUrl, docFile.id, owner.token)
      await waitFor(`compaction edit ${i} synced`, () => c.events.synced)
      addParagraph(c.doc, `Compaction edit ${i}`)
      await waitFor(`compaction edit ${i} persisted`, async () => (await readPersistedCollabDocText(docFile.id)).includes(`Compaction edit ${i}`))
      c.close()
      await sleep(120)
    }
    hocuspocus.flushPendingStores()
    await sleep(150)
    const compacted = await getCollabDocPersistenceStats(docFile.id)
    assert.ok(compacted.snapshots >= 1, `expected at least one compacted snapshot, got ${JSON.stringify(compacted)}`)
    assert.ok(compacted.lastSeq >= 1, 'doc_updates seq advanced')
    const persistedText = await readPersistedCollabDocText(docFile.id)
    for (let i = 1; i <= 6; i += 1) assert.ok(persistedText.includes(`Compaction edit ${i}`), `kept edit ${i}`)
    assert.ok(persistedText.includes('Hello from owner') && persistedText.includes('Reply from member'))

    const reloaded = new Y.Doc()
    const persistedUpdate = await loadCollabDocUpdate(docFile.id)
    assert.ok(persistedUpdate)
    Y.applyUpdate(reloaded, persistedUpdate!)
    assert.ok(fragmentText(reloaded).includes('Hello from owner'))
    assert.ok(fragmentText(reloaded).includes('Compaction edit 6'))
    t.diagnostic(`✓ compaction + reload: ${JSON.stringify(compacted)}`)

    // 6. A fresh client after full disconnect reconnects and receives the full persisted document.
    {
      const fresh = connectDoc(wsUrl, docFile.id, member.token)
      await waitFor('fresh client synced', () => fresh.events.synced)
      await waitFor('fresh client has persisted content', () => fragmentText(fresh.doc).includes('Compaction edit 6'))
      assert.ok(fragmentText(fresh.doc).includes('Hello from owner'))
      assert.ok(fragmentText(fresh.doc).includes('Reply from member'))
      fresh.close()
      t.diagnostic('✓ fresh client after disconnect re-synced complete document from Postgres')
    }
  } finally {
    await Promise.race([hocuspocus.destroy().catch(() => {}), sleep(1500)])
    ;(server as any).closeAllConnections?.()
    await Promise.race([
      new Promise<void>((resolve) => server.close(() => resolve())),
      sleep(1000),
    ])
  }
})
