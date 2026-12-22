// [INPUT]: Drive file id + Yjs updates from Hocuspocus hooks, or block mutations from doc-service/MCP.
// [OUTPUT]: Collaborative document auth (Drive ACL + workspace membership + read-only), Postgres update log + snapshot versions, content extraction (blocks/markdown/plain text), block mutation, Hocuspocus instance factory.
// [POS]: Server core for T-87 collaborative documents; mounted over Hono WebSocket in routes/collab-doc-ws-route.ts and reused by services/doc-service.ts.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { randomUUID } from 'node:crypto'
import { Hocuspocus, type onAuthenticatePayload, type onLoadDocumentPayload, type onStoreDocumentPayload } from '@hocuspocus/server'
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm'
import * as Y from 'yjs'
import type { DocBlockInput, DocBlockRecord, DocContent, DocVersionRecord, DrivePermissionRole } from '@shared/types'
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

const docMetaByHocuspocus = new WeakMap<Hocuspocus<any>, WeakMap<Y.Doc, DocMeta>>()
let sharedHocuspocus: Hocuspocus<any> | null = null

/** App startup registers the shared Hocuspocus instance so HTTP/MCP doc mutations can reach live documents. */
export const setSharedCollabDocHocuspocus = (instance: Hocuspocus<any> | null) => {
  sharedHocuspocus = instance
}
export const getSharedCollabDocHocuspocus = () => sharedHocuspocus

export const getCollabCompactEvery = (): number => {
  const raw = Number(process.env.WEMUX_COLLAB_COMPACT_EVERY || 20)
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 20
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
    searchText: input.name,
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

// ---------- BlockNote-compatible content extraction / generation ----------

const collectXmlText = (node: Y.XmlElement | Y.XmlText | Y.XmlFragment): string => {
  if (node instanceof Y.XmlText) return node.toString()
  let text = ''
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText || child instanceof Y.XmlElement) text += collectXmlText(child)
  }
  return text
}

const blockTypeFromXml = (nodeName: string, attrs: Record<string, unknown>): string => {
  const name = nodeName.toLowerCase()
  if (name === 'heading') {
    const level = Number(attrs.level ?? 1)
    return `heading_${Math.min(Math.max(Number.isFinite(level) ? level : 1, 1), 6)}`
  }
  if (name === 'bulletlistitem') return 'bullet_list_item'
  if (name === 'numberedlistitem') return 'numbered_list_item'
  if (name === 'checklistitem') return 'check_list_item'
  if (name === 'codeblock') return 'code'
  if (name === 'blockquote' || name === 'quote') return 'quote'
  return 'paragraph'
}

const blocksToMarkdown = (blocks: DocBlockRecord[]): string => {
  return blocks.map((block) => {
    const heading = /^heading_(\d+)$/.exec(block.type)
    if (heading) return `${'#'.repeat(Number(heading[1]))} ${block.text}`
    if (block.type === 'bullet_list_item') return `- ${block.text}`
    if (block.type === 'numbered_list_item') return `1. ${block.text}`
    if (block.type === 'quote') return `> ${block.text}`
    if (block.type === 'code') return `\`\`\`\n${block.text}\n\`\`\``
    return block.text
  }).join('\n\n')
}

export const extractDocContentFromDoc = (doc: Y.Doc): DocContent => {
  const fragment = doc.getXmlFragment('prosemirror')
  const blocks: DocBlockRecord[] = []
  const visitContainer = (container: Y.XmlElement) => {
    const inner = container.toArray().find((child): child is Y.XmlElement => child instanceof Y.XmlElement)
    if (!inner) return
    const attrs = inner.getAttributes() as Record<string, unknown>
    const containerAttrs = container.getAttributes() as Record<string, unknown>
    blocks.push({
      id: String(containerAttrs.id ?? attrs.id ?? ''),
      type: blockTypeFromXml(inner.nodeName, attrs),
      text: collectXmlText(inner),
    })
  }
  const visitGroup = (group: Y.XmlElement) => {
    for (const child of group.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName.toLowerCase() === 'blockcontainer') {
        visitContainer(child)
      }
    }
  }
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue
    const name = child.nodeName.toLowerCase()
    if (name === 'blockgroup') visitGroup(child)
    else if (name === 'blockcontainer') visitContainer(child)
  }
  const plainText = blocks.map((block) => block.text).filter((text) => text.length > 0).join('\n')
  return { markdown: blocksToMarkdown(blocks), plainText, blocks }
}

export const extractDocContentFromUpdate = (update: Uint8Array | null): DocContent => {
  if (!update) return { markdown: '', plainText: '', blocks: [] }
  const doc = new Y.Doc()
  Y.applyUpdate(doc, update)
  return extractDocContentFromDoc(doc)
}

export const DOC_BLOCK_TYPES: DocBlockInput['type'][] = [
  'paragraph',
  'heading_1',
  'heading_2',
  'heading_3',
  'bullet_list_item',
  'numbered_list_item',
  'quote',
  'code',
]

export const validateDocBlockInputs = (raw: unknown): DocBlockInput[] => {
  if (!Array.isArray(raw)) throw new Error('blocks must be an array')
  if (raw.length > 200) throw new Error('blocks must contain at most 200 items per call')
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`blocks[${index}] must be an object`)
    const type = (item as { type?: unknown }).type
    const text = (item as { text?: unknown }).text
    if (typeof type !== 'string' || !DOC_BLOCK_TYPES.includes(type as DocBlockInput['type'])) {
      throw new Error(`blocks[${index}].type must be one of: ${DOC_BLOCK_TYPES.join(', ')}`)
    }
    if (typeof text !== 'string') throw new Error(`blocks[${index}].text must be a string`)
    if (text.length > 20000) throw new Error(`blocks[${index}].text exceeds 20000 characters`)
    return { type: type as DocBlockInput['type'], text }
  })
}

const BLOCK_NODE_SPEC: Record<DocBlockInput['type'], { tag: string; attrs: Record<string, string> }> = {
  paragraph: { tag: 'paragraph', attrs: {} },
  heading_1: { tag: 'heading', attrs: { level: '1' } },
  heading_2: { tag: 'heading', attrs: { level: '2' } },
  heading_3: { tag: 'heading', attrs: { level: '3' } },
  bullet_list_item: { tag: 'bulletListItem', attrs: {} },
  numbered_list_item: { tag: 'numberedListItem', attrs: {} },
  quote: { tag: 'quote', attrs: {} },
  code: { tag: 'codeBlock', attrs: { language: 'text' } },
}

const createBlockContainer = (block: DocBlockInput): Y.XmlElement => {
  const container = new Y.XmlElement('blockContainer')
  container.setAttribute('id', randomUUID())
  const spec = BLOCK_NODE_SPEC[block.type]
  const inner = new Y.XmlElement(spec.tag)
  inner.setAttribute('backgroundColor', 'default')
  inner.setAttribute('textAlignment', 'left')
  inner.setAttribute('textColor', 'default')
  for (const [key, value] of Object.entries(spec.attrs)) inner.setAttribute(key, value)
  if (block.text.length > 0) {
    const text = new Y.XmlText()
    text.insert(0, block.text)
    inner.insert(0, [text])
  }
  container.insert(0, [inner])
  return container
}

const getOrCreateBlockGroup = (fragment: Y.XmlFragment): Y.XmlElement => {
  for (const child of fragment.toArray()) {
    if (child instanceof Y.XmlElement && child.nodeName.toLowerCase() === 'blockgroup') return child
  }
  const group = new Y.XmlElement('blockGroup')
  fragment.insert(0, [group])
  return group
}

export const appendDocBlocksToFragment = (fragment: Y.XmlFragment, blocks: DocBlockInput[]) => {
  const group = getOrCreateBlockGroup(fragment)
  group.insert(group.length, blocks.map((block) => createBlockContainer(block)))
}

export const replaceDocBlocksInFragment = (fragment: Y.XmlFragment, blocks: DocBlockInput[]) => {
  fragment.delete(0, fragment.length)
  appendDocBlocksToFragment(fragment, blocks)
}

/**
 * Persist a block-level mutation as an incremental Yjs update, then mirror it into the live Hocuspocus document if loaded
 * (advancing the stored state vector so the live store hook does not persist the same update twice).
 */
export const applyDocBlocksMutation = async (params: {
  fileId: string
  actorType: 'user' | 'agent'
  actorId: string
  mode: 'append' | 'replace'
  blocks: DocBlockInput[]
}): Promise<DocContent> => {
  const existing = await loadCollabDocUpdate(params.fileId)
  const doc = new Y.Doc()
  if (existing) Y.applyUpdate(doc, existing)
  const beforeVector = Y.encodeStateVector(doc)
  doc.transact(() => {
    const fragment = doc.getXmlFragment('prosemirror')
    if (params.mode === 'replace') replaceDocBlocksInFragment(fragment, params.blocks)
    else appendDocBlocksToFragment(fragment, params.blocks)
  })
  const update = Y.encodeStateAsUpdate(doc, beforeVector)
  const fullState = Y.encodeStateAsUpdate(doc)
  if (!isEmptyUpdate(update)) {
    await appendCollabDocUpdate({
      fileId: params.fileId,
      update,
      fullState,
      actorType: params.actorType,
      actorId: params.actorId,
      compactEvery: getCollabCompactEvery(),
    })
    const liveInstance = getSharedCollabDocHocuspocus()
    const liveDoc = liveInstance?.documents.get(params.fileId) as Y.Doc | undefined
    if (liveInstance && liveDoc && liveDoc !== doc) {
      // Apply the agent diff; the next Hocuspocus store may persist this idempotent update together with
      // any concurrent browser edits (Yjs merge is safe) so no pending local change is skipped.
      Y.applyUpdate(liveDoc, update, 'wemux-doc-service')
    }
  }
  return extractDocContentFromDoc(doc)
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
  const searchable = extractDocContentFromUpdate(input.fullState).plainText.slice(0, 8000)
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
    await tx.update(driveFiles)
      .set({ updatedAt: now, searchText: searchable || null })
      .where(eq(driveFiles.id, input.fileId))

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

// ---------- Document versions (doc_snapshots used as version history) ----------

export const listCollabDocVersions = async (fileId: string): Promise<DocVersionRecord[]> => {
  const rows = await getDrizzleDb()
    .select({ version: docSnapshots.version, lastSeq: docSnapshots.lastSeq, createdAt: docSnapshots.createdAt, stateBase64: docSnapshots.stateBase64 })
    .from(docSnapshots)
    .where(eq(docSnapshots.fileId, fileId))
    .orderBy(desc(docSnapshots.version))
  return rows.map((row) => ({
    version: row.version,
    lastSeq: row.lastSeq,
    createdAt: row.createdAt,
    sizeBytes: Math.floor((row.stateBase64.length * 3) / 4),
  }))
}

export const getCollabDocVersionUpdate = async (fileId: string, version: number): Promise<Uint8Array | null> => {
  const [row] = await getDrizzleDb()
    .select({ stateBase64: docSnapshots.stateBase64 })
    .from(docSnapshots)
    .where(and(eq(docSnapshots.fileId, fileId), eq(docSnapshots.version, version)))
    .limit(1)
  if (!row) return null
  return new Uint8Array(Buffer.from(row.stateBase64, 'base64'))
}

/** Save the current persisted state as a new explicit version snapshot (no-op on content). */
export const saveCollabDocVersion = async (input: { fileId: string; actorType: 'user' | 'agent'; actorId: string }) => {
  const current = await loadCollabDocUpdate(input.fileId)
  const fullState = current ?? Y.encodeStateAsUpdate(new Y.Doc())
  return getDrizzleDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${input.fileId}))`)
    const [maxUpdate] = await tx
      .select({ maxSeq: sql<number>`COALESCE(MAX(${docUpdates.seq}), 0)` })
      .from(docUpdates)
      .where(eq(docUpdates.fileId, input.fileId))
    const [maxSnapshot] = await tx
      .select({ maxSeq: sql<number>`COALESCE(MAX(${docSnapshots.lastSeq}), 0)`, maxVersion: sql<number>`COALESCE(MAX(${docSnapshots.version}), 0)` })
      .from(docSnapshots)
      .where(eq(docSnapshots.fileId, input.fileId))
    const lastSeq = Math.max(Number(maxUpdate?.maxSeq ?? 0), Number(maxSnapshot?.maxSeq ?? 0))
    const version = Number(maxSnapshot?.maxVersion ?? 0) + 1
    const now = nowIso()
    await tx.insert(docSnapshots).values({
      id: randomUUID(),
      fileId: input.fileId,
      version,
      lastSeq,
      stateBase64: Buffer.from(fullState).toString('base64'),
      createdAt: now,
    })
    await tx.delete(docUpdates).where(and(eq(docUpdates.fileId, input.fileId), sql`${docUpdates.seq} <= ${lastSeq}`))
    await tx.update(driveFiles).set({ updatedAt: now }).where(eq(driveFiles.id, input.fileId))
    return { version, lastSeq, createdAt: now, sizeBytes: fullState.length }
  })
}

/** Replace the persisted document with a previous snapshot (disconnects live clients first; they reconnect to restored state). */
export const restoreCollabDocVersion = async (input: { fileId: string; targetVersion: number }) => {
  const target = await getCollabDocVersionUpdate(input.fileId, input.targetVersion)
  if (!target) throw new Error('DOC_VERSION_NOT_FOUND')
  const shared = getSharedCollabDocHocuspocus()
  if (shared) {
    shared.closeConnections(input.fileId)
    const live = shared.documents.get(input.fileId)
    if (live) await shared.unloadDocument(live).catch(() => {})
  }
  const content = extractDocContentFromUpdate(target)
  const searchable = content.plainText.slice(0, 8000)
  const result = await getDrizzleDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${input.fileId}))`)
    const [maxUpdate] = await tx
      .select({ maxSeq: sql<number>`COALESCE(MAX(${docUpdates.seq}), 0)` })
      .from(docUpdates)
      .where(eq(docUpdates.fileId, input.fileId))
    const [maxSnapshot] = await tx
      .select({ maxSeq: sql<number>`COALESCE(MAX(${docSnapshots.lastSeq}), 0)`, maxVersion: sql<number>`COALESCE(MAX(${docSnapshots.version}), 0)` })
      .from(docSnapshots)
      .where(eq(docSnapshots.fileId, input.fileId))
    const lastSeq = Math.max(Number(maxUpdate?.maxSeq ?? 0), Number(maxSnapshot?.maxSeq ?? 0)) + 1
    const version = Number(maxSnapshot?.maxVersion ?? 0) + 1
    const now = nowIso()
    await tx.delete(docUpdates).where(eq(docUpdates.fileId, input.fileId))
    await tx.insert(docSnapshots).values({
      id: randomUUID(),
      fileId: input.fileId,
      version,
      lastSeq,
      stateBase64: Buffer.from(target).toString('base64'),
      createdAt: now,
    })
    await tx.update(driveFiles)
      .set({ updatedAt: now, searchText: searchable || null })
      .where(eq(driveFiles.id, input.fileId))
    return { version, lastSeq, createdAt: now }
  })
  return { ...result, restoredFrom: input.targetVersion, content }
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
  const compactEvery = Math.max(1, options.compactEvery ?? getCollabCompactEvery())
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
      if (meta) {
        meta.stateVector = Y.encodeStateVector(data.document)
        meta.actorType = context?.userId ? 'user' : 'system'
        meta.actorId = context?.userId ?? 'system'
      }
      return result
    },
  })

  docMetaByHocuspocus.set(hocuspocus, docMeta)
  return { hocuspocus, compactEvery }
}

/** Extract raw XML for assertions without opening a WebSocket. */
export const readPersistedCollabDocText = async (fileId: string): Promise<string> => {
  const update = await loadCollabDocUpdate(fileId)
  if (!update) return ''
  const doc = new Y.Doc()
  Y.applyUpdate(doc, update)
  return doc.getXmlFragment('prosemirror').toString()
}

/** Remove unused helper warning guard (kept for future live-meta access from tests). */
export const getLiveCollabDocMeta = (instance: Hocuspocus<any>, doc: Y.Doc) => docMetaByHocuspocus.get(instance)?.get(doc)
