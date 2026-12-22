// [INPUT]: Drive file id + Yjs updates from Hocuspocus hooks.
// [OUTPUT]: Collaborative document auth (Drive ACL + workspace membership + read-only), Postgres append-only update log with snapshot compaction, and Hocuspocus instance factory.
// [POS]: Server core for T-87 phase 0 docs verification; mounted over Hono WebSocket in routes/collab-doc-ws-route.ts.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { randomUUID } from 'node:crypto'
import { Hocuspocus, type onAuthenticatePayload, type onLoadDocumentPayload, type onStoreDocumentPayload } from '@hocuspocus/server'
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm'
import * as Y from 'yjs'
import type { DrivePermissionRole } from '@shared/types'
import { parseTokenUserIdAsync } from '../repositories/auth'
import { isWorkspaceMember } from '../repositories/workspace'
import { hasRoleLevel, resolveEffectiveRole } from '../repositories/drive-store'
import { getDrizzleDb } from '../storage/postgres/drizzle-db'
import { docSnapshots, docUpdates, driveFiles } from '../storage/postgres/schema-core'

export const COLLAB_DOC_MIME_TYPE = 'application/vnd.wemux.doc+json'
const nowIso = () => new Date().toISOString()
const EMPTY_UPDATE = Y.encodeStateAsUpdate(new Y.Doc())

export interface CollabDocContext {
  userId: string
  role: DrivePermissionRole
  readOnly: boolean
  fileId: string
}

export interface CollabDocPersistenceStats {
  updates: number
  snapshots: number
  lastSeq: number
  snapshotLastSeq: number | null
  snapshotVersion: number | null
}

type DocMeta = {
  stateVector: Uint8Array
  actorType: 'user' | 'agent' | 'system'
  actorId: string
}

const isEmptyUpdate = (update: Uint8Array): boolean =>
  update.length === EMPTY_UPDATE.length && update.every((byte, index) => byte === EMPTY_UPDATE[index])

/** Create a Drive-backed collaborative document metadata row (no S3 object; Yjs state lives in doc_updates/doc_snapshots). */
export const createCollabDocFile = async (input: {
  userId: string
  workspaceId: string | null
  name: string
  parentId?: string | null
}) => {
  const now = nowIso()
  const record = {
    id: randomUUID(),
    workspaceId: input.workspaceId,
    parentId: input.parentId ?? null,
    name: input.name,
    fileType: 'file' as const,
    mimeType: COLLAB_DOC_MIME_TYPE,
    sizeBytes: 0,
    s3Key: null,
    thumbnailS3Key: null,
    contentType: 'document' as const,
    searchText: null,
    version: 1,
    visibility: 'team' as const,
    deletedAt: null,
    createdBy: input.userId,
    createdAt: now,
    updatedAt: now,
  }
  await getDrizzleDb().insert(driveFiles).values(record)
  return record
}

export const authorizeCollabDocToken = async (
  fileId: string,
  token: string,
): Promise<CollabDocContext> => {
  const userId = token ? await parseTokenUserIdAsync(token) : null
  if (!userId) throw new Error('Unauthorized: invalid or missing token')
  const { role, target } = await resolveEffectiveRole(fileId, userId)
  if (!target || target.deletedAt) throw new Error('Not found: document does not exist')
  if (target.fileType !== 'file' || target.mimeType !== COLLAB_DOC_MIME_TYPE) {
    throw new Error('Forbidden: not a collaborative document')
  }
  if (target.workspaceId && !(await isWorkspaceMember(target.workspaceId, userId))) {
    throw new Error('Forbidden: not a workspace member')
  }
  if (!hasRoleLevel(role, 'read')) throw new Error('Forbidden: no read access')
  return {
    userId,
    role: role!,
    readOnly: !hasRoleLevel(role, 'edit'),
    fileId,
  }
}

/** Load persisted Yjs state as one merged update (snapshot + later updates), or null when the doc is empty. */
export const loadCollabDocUpdate = async (fileId: string): Promise<Uint8Array | null> => {
  const db = getDrizzleDb()
  const [snapshot] = await db
    .select()
    .from(docSnapshots)
    .where(eq(docSnapshots.fileId, fileId))
    .orderBy(desc(docSnapshots.version))
    .limit(1)
  const lastSeq = snapshot?.lastSeq ?? 0
  const updates = await db
    .select()
    .from(docUpdates)
    .where(and(eq(docUpdates.fileId, fileId), gt(docUpdates.seq, lastSeq)))
    .orderBy(asc(docUpdates.seq))
  const parts: Uint8Array[] = []
  if (snapshot?.stateBase64) parts.push(new Uint8Array(Buffer.from(snapshot.stateBase64, 'base64')))
  for (const row of updates) parts.push(new Uint8Array(Buffer.from(row.updateBase64, 'base64')))
  if (parts.length === 0) return null
  return Y.mergeUpdates(parts)
}

/**
 * Append one incremental update and compact into a snapshot every `compactEvery` updates.
 * Uses a transaction-scoped advisory lock on the document id so seq allocation and compaction are serialized.
 */
export const appendCollabDocUpdate = async (input: {
  fileId: string
  update: Uint8Array
  fullState: Uint8Array
  actorType: 'user' | 'agent' | 'system'
  actorId: string
  compactEvery: number
}): Promise<{ seq: number; compacted: boolean; snapshotVersion: number | null }> => {
  return getDrizzleDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${input.fileId}))`)
    const [maxRow] = await tx
      .select({ maxSeq: sql<number>`COALESCE(MAX(${docUpdates.seq}), 0)` })
      .from(docUpdates)
      .where(eq(docUpdates.fileId, input.fileId))
    const [maxSnapshotSeqRow] = await tx
      .select({ maxSeq: sql<number>`COALESCE(MAX(${docSnapshots.lastSeq}), 0)` })
      .from(docSnapshots)
      .where(eq(docSnapshots.fileId, input.fileId))
    // Updates are pruned after compaction, so the sequence high-water mark is max(updates, snapshots).
    const seq = Math.max(Number(maxRow?.maxSeq ?? 0), Number(maxSnapshotSeqRow?.maxSeq ?? 0)) + 1
    const now = nowIso()
    await tx.insert(docUpdates).values({
      id: randomUUID(),
      fileId: input.fileId,
      seq,
      updateBase64: Buffer.from(input.update).toString('base64'),
      actorType: input.actorType,
      actorId: input.actorId,
      createdAt: now,
    })
    await tx.update(driveFiles).set({ updatedAt: now }).where(eq(driveFiles.id, input.fileId))

    const [snapshotCountRow] = await tx
      .select({ count: sql<number>`COUNT(*)` })
      .from(docUpdates)
      .where(eq(docUpdates.fileId, input.fileId))
    const pendingUpdates = Number(snapshotCountRow?.count ?? 0)
    const shouldCompact = pendingUpdates >= Math.max(1, input.compactEvery)
    if (!shouldCompact) return { seq, compacted: false, snapshotVersion: null }

    const [latestSnapshot] = await tx
      .select({ version: docSnapshots.version })
      .from(docSnapshots)
      .where(eq(docSnapshots.fileId, input.fileId))
      .orderBy(desc(docSnapshots.version))
      .limit(1)
    const version = (latestSnapshot?.version ?? 0) + 1
    await tx.insert(docSnapshots).values({
      id: randomUUID(),
      fileId: input.fileId,
      version,
      lastSeq: seq,
      stateBase64: Buffer.from(input.fullState).toString('base64'),
      createdAt: now,
    })
    await tx.delete(docUpdates).where(and(eq(docUpdates.fileId, input.fileId), sql`${docUpdates.seq} <= ${seq}`))
    return { seq, compacted: true, snapshotVersion: version }
  })
}

export const getCollabDocPersistenceStats = async (fileId: string): Promise<CollabDocPersistenceStats> => {
  const db = getDrizzleDb()
  const [updateRow] = await db
    .select({ count: sql<number>`COUNT(*)`, maxSeq: sql<number>`COALESCE(MAX(${docUpdates.seq}), 0)` })
    .from(docUpdates)
    .where(eq(docUpdates.fileId, fileId))
  const [snapshotRow] = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(docSnapshots)
    .where(eq(docSnapshots.fileId, fileId))
  const [latestSnapshot] = await db
    .select({ version: docSnapshots.version, lastSeq: docSnapshots.lastSeq })
    .from(docSnapshots)
    .where(eq(docSnapshots.fileId, fileId))
    .orderBy(desc(docSnapshots.version))
    .limit(1)
  return {
    updates: Number(updateRow?.count ?? 0),
    snapshots: Number(snapshotRow?.count ?? 0),
    lastSeq: Math.max(Number(updateRow?.maxSeq ?? 0), Number(latestSnapshot?.lastSeq ?? 0)),
    snapshotLastSeq: latestSnapshot?.lastSeq ?? null,
    snapshotVersion: latestSnapshot?.version ?? null,
  }
}

export const createCollabDocHocuspocus = (options: { compactEvery?: number; debounceMs?: number; maxDebounceMs?: number } = {}) => {
  const compactEvery = Math.max(1, options.compactEvery ?? 20)
  const docMeta = new WeakMap<Y.Doc, DocMeta>()

  const hocuspocus = new Hocuspocus<CollabDocContext>({
    name: 'wemux-collab-doc',
    debounce: options.debounceMs ?? 500,
    maxDebounce: options.maxDebounceMs ?? 2000,
    quiet: true,
    async onAuthenticate(data: onAuthenticatePayload) {
      const context = await authorizeCollabDocToken(data.documentName, data.token)
      data.connectionConfig.readOnly = context.readOnly
      return context
    },
    async onLoadDocument(data: onLoadDocumentPayload) {
      const persisted = await loadCollabDocUpdate(data.documentName)
      if (persisted) Y.applyUpdate(data.document, persisted)
      docMeta.set(data.document, {
        stateVector: Y.encodeStateVector(data.document),
        actorType: 'system',
        actorId: 'system',
      })
      return data.document
    },
    async onStoreDocument(data: onStoreDocumentPayload) {
      const meta = docMeta.get(data.document)
      const stateVector = meta?.stateVector ?? Y.encodeStateVector(new Y.Doc())
      const update = Y.encodeStateAsUpdate(data.document, stateVector)
      if (isEmptyUpdate(update)) return
      const context = data.lastContext as CollabDocContext | undefined
      const result = await appendCollabDocUpdate({
        fileId: data.documentName,
        update,
        fullState: Y.encodeStateAsUpdate(data.document),
        actorType: context?.userId ? 'user' : 'system',
        actorId: context?.userId ?? 'system',
        compactEvery,
      })
      meta?.stateVector && docMeta.set(data.document, {
        stateVector: Y.encodeStateVector(data.document),
        actorType: context?.userId ? 'user' : 'system',
        actorId: context?.userId ?? 'system',
      })
      return result
    },
    async afterUnloadDocument() {
      // metadata lives in a WeakMap keyed by Y.Document, so unloaded docs are garbage-collected automatically
    },
  })

  return { hocuspocus, compactEvery }
}

/** Extract all text from a persisted doc for assertions without opening a WebSocket. */
export const readPersistedCollabDocText = async (fileId: string): Promise<string> => {
  const update = await loadCollabDocUpdate(fileId)
  if (!update) return ''
  const doc = new Y.Doc()
  Y.applyUpdate(doc, update)
  return doc.getXmlFragment('prosemirror').toString()
}
