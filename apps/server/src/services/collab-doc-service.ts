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

// Yjs XML attributes hold the same values y-prosemirror writes (strings, numbers, booleans).
const setAttr = (element: Y.XmlElement, key: string, value: string | number | boolean) => {
  element.setAttribute(key, value as string)
}

const attrsOf = (element: Y.XmlElement): Record<string, unknown> => element.getAttributes() as Record<string, unknown>

const blockTypeFromXml = (nodeName: string, attrs: Record<string, unknown>): string => {
  const name = nodeName.toLowerCase()
  if (name === 'heading') {
    const level = Number(attrs.level ?? 1)
    return `heading_${Math.min(Math.max(Number.isFinite(level) ? level : 1, 1), 6)}`
  }
  if (name === 'bulletlistitem') return 'bullet_list_item'
  if (name === 'numberedlistitem') return 'numbered_list_item'
  if (name === 'checklistitem') return 'check_list_item'
  if (name === 'togglelistitem') return 'toggle_list_item'
  if (name === 'codeblock') return 'code'
  if (name === 'blockquote' || name === 'quote') return 'quote'
  if (name === 'divider') return 'divider'
  if (name === 'image') return 'image'
  if (name === 'table') return 'table'
  return 'paragraph'
}

const escapeMarkdown = (value: string): string => value.replace(/[\\`*_{}[\]()#+\-.!|>]/g, '\\$&')

const markOn = (value: unknown) => value !== undefined && value !== null && value !== false

const inlineFromXmlText = (node: Y.XmlText): { markdown: string; plain: string } => {
  const delta = node.toDelta() as Array<{ insert?: unknown; attributes?: Record<string, unknown> }>
  let markdown = ''
  let plain = ''
  for (const op of delta) {
    if (typeof op.insert !== 'string' || op.insert.length === 0) continue
    const attrs = op.attributes ?? {}
    plain += op.insert
    let piece = markOn(attrs.code) ? `\`${op.insert.replace(/`/g, '\\`')}\`` : escapeMarkdown(op.insert)
    if (markOn(attrs.bold)) piece = `**${piece}**`
    if (markOn(attrs.italic)) piece = `*${piece}*`
    if (markOn(attrs.strike)) piece = `~~${piece}~~`
    if (markOn(attrs.underline)) piece = `<u>${piece}</u>`
    markdown += piece
  }
  return { markdown, plain }
}

const inlineFromElement = (element: Y.XmlElement): { markdown: string; plain: string } => {
  let markdown = ''
  let plain = ''
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement && child.nodeName.toLowerCase() === 'blockgroup') continue
    if (child instanceof Y.XmlText) {
      const piece = inlineFromXmlText(child)
      markdown += piece.markdown
      plain += piece.plain
    } else if (child instanceof Y.XmlElement) {
      const inner = inlineFromElement(child)
      if (child.nodeName.toLowerCase() === 'link') {
        const href = String(attrsOf(child).href ?? '')
        markdown += href ? `[${inner.markdown}](${href})` : inner.markdown
      } else {
        markdown += inner.markdown
      }
      plain += inner.plain
    }
  }
  return { markdown, plain }
}

const tableToMarkdown = (table: Y.XmlElement): { markdown: string; plain: string } => {
  const rows: string[][] = []
  const walk = (node: Y.XmlElement) => {
    const name = node.nodeName.toLowerCase()
    if (name === 'tablerow') {
      const cells: string[] = []
      for (const child of node.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue
        const childName = child.nodeName.toLowerCase()
        if (childName === 'tablecell' || childName === 'tableheader') {
          cells.push(collectXmlText(child).replace(/\|/g, '\\|').replace(/\n/g, ' ').trim())
        }
      }
      if (cells.length > 0) rows.push(cells)
      return
    }
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement) walk(child)
    }
  }
  walk(table)
  if (rows.length === 0) {
    const plain = collectXmlText(table).trim()
    return { markdown: plain, plain }
  }
  const width = Math.max(...rows.map((row) => row.length))
  const normalized = rows.map((row) => [...row, ...Array(width - row.length).fill('')])
  const header = normalized[0]!
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...normalized.slice(1).map((row) => `| ${row.join(' | ')} |`),
  ]
  return { markdown: lines.join('\n'), plain: normalized.flat().filter((cell) => cell.length > 0).join('\n') }
}

interface RichBlock {
  id: string
  type: string
  markdown: string
  plain: string
  checked?: boolean
  url?: string
  language?: string
  children: RichBlock[]
}

const readContainer = (container: Y.XmlElement): RichBlock | null => {
  const inner = container.toArray().find((child): child is Y.XmlElement =>
    child instanceof Y.XmlElement && child.nodeName.toLowerCase() !== 'blockgroup')
  if (!inner) return null
  const attrs = attrsOf(inner)
  const type = blockTypeFromXml(inner.nodeName, attrs)
  const id = String(attrsOf(container).id ?? attrs.id ?? '')
  let markdown = ''
  let plain = ''
  let checked: boolean | undefined
  let url: string | undefined
  let language: string | undefined
  if (type === 'image') {
    url = String(attrs.url ?? '')
    plain = String(attrs.caption ?? attrs.name ?? '')
    markdown = url ? `![${escapeMarkdown(plain)}](${url})` : plain
  } else if (type === 'divider') {
    markdown = '---'
  } else if (type === 'table') {
    const table = tableToMarkdown(inner)
    markdown = table.markdown
    plain = table.plain
  } else {
    const inline = inlineFromElement(inner)
    markdown = inline.markdown
    plain = inline.plain
    if (type === 'check_list_item') checked = attrs.checked === true || attrs.checked === 'true'
    if (type === 'code') language = typeof attrs.language === 'string' ? attrs.language : undefined
  }
  const children: RichBlock[] = []
  for (const child of container.toArray()) {
    if (!(child instanceof Y.XmlElement) || child.nodeName.toLowerCase() !== 'blockgroup') continue
    for (const nested of child.toArray()) {
      if (nested instanceof Y.XmlElement && nested.nodeName.toLowerCase() === 'blockcontainer') {
        const block = readContainer(nested)
        if (block) children.push(block)
      }
    }
  }
  return { id, type, markdown, plain, checked, url, language, children }
}

const renderRichBlocks = (blocks: RichBlock[], depth = 0): string => {
  const parts: string[] = []
  let number = 0
  for (const block of blocks) {
    if (block.type === 'numbered_list_item') number += 1
    else number = 0
    const own = renderRichBlock(block, number)
    const nested = block.children.length > 0 ? renderRichBlocks(block.children, depth + 1) : ''
    const combined = [own, nested].filter((part) => part.length > 0).join('\n\n')
    if (!combined) continue
    const indent = '  '.repeat(depth)
    parts.push(combined.split('\n').map((line) => (line.length > 0 ? indent + line : line)).join('\n'))
  }
  return parts.join('\n\n')
}

const renderRichBlock = (block: RichBlock, number: number): string => {
  const heading = /^heading_(\d+)$/.exec(block.type)
  if (heading) return `${'#'.repeat(Number(heading[1]))} ${block.markdown}`.trimEnd()
  if (block.type === 'bullet_list_item' || block.type === 'toggle_list_item') return `- ${block.markdown}`
  if (block.type === 'numbered_list_item') return `${number}. ${block.markdown}`
  if (block.type === 'check_list_item') return `- [${block.checked ? 'x' : ' '}] ${block.markdown}`
  if (block.type === 'quote') return block.markdown.split('\n').map((line) => `> ${line}`).join('\n')
  if (block.type === 'code') {
    const lang = block.language && block.language !== 'text' ? block.language : ''
    const body = block.plain.replace(/```/g, '``\\`')
    return `\`\`\`${lang}\n${body}\n\`\`\``
  }
  return block.markdown
}

const flattenRichBlocks = (blocks: RichBlock[], out: DocBlockRecord[]) => {
  for (const block of blocks) {
    out.push({
      id: block.id,
      type: block.type,
      text: block.plain,
      ...(block.checked !== undefined ? { checked: block.checked } : {}),
      ...(block.url ? { url: block.url } : {}),
      ...(block.language ? { language: block.language } : {}),
    })
    flattenRichBlocks(block.children, out)
  }
}

const readFragment = (fragment: Y.XmlFragment): RichBlock[] => {
  const blocks: RichBlock[] = []
  const visitGroup = (group: Y.XmlElement) => {
    for (const child of group.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName.toLowerCase() === 'blockcontainer') {
        const block = readContainer(child)
        if (block) blocks.push(block)
      }
    }
  }
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue
    const name = child.nodeName.toLowerCase()
    if (name === 'blockgroup') visitGroup(child)
    else if (name === 'blockcontainer') {
      const block = readContainer(child)
      if (block) blocks.push(block)
    }
  }
  return blocks
}

export const extractDocContentFromDoc = (doc: Y.Doc): DocContent => {
  const rich = readFragment(doc.getXmlFragment('prosemirror'))
  const blocks: DocBlockRecord[] = []
  flattenRichBlocks(rich, blocks)
  const plainText = blocks.map((block) => block.text).filter((text) => text.length > 0).join('\n')
  return { markdown: renderRichBlocks(rich), plainText, blocks }
}

export const extractDocContentFromUpdate = (update: Uint8Array | null): DocContent => {
  if (!update) return { markdown: '', plainText: '', blocks: [] }
  const doc = new Y.Doc()
  Y.applyUpdate(doc, update)
  return extractDocContentFromDoc(doc)
}

export const DOC_BLOCK_TYPES = [
  'paragraph',
  'heading_1',
  'heading_2',
  'heading_3',
  'heading_4',
  'heading_5',
  'heading_6',
  'bullet_list_item',
  'numbered_list_item',
  'check_list_item',
  'toggle_list_item',
  'quote',
  'code',
  'divider',
  'image',
  'table',
] as const satisfies readonly DocBlockInput['type'][]

const SAFE_BLOCK_URL = /^(https?:\/\/|\/)[^\s]*$/i

const isDocBlockType = (type: string): type is DocBlockInput['type'] =>
  (DOC_BLOCK_TYPES as readonly string[]).includes(type)

export const validateDocBlockInputs = (raw: unknown): DocBlockInput[] => {
  if (!Array.isArray(raw)) throw new Error('blocks must be an array')
  if (raw.length > 200) throw new Error('blocks must contain at most 200 items per call')
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`blocks[${index}] must be an object`)
    const source = item as { type?: unknown; text?: unknown; checked?: unknown; url?: unknown; language?: unknown; rows?: unknown }
    if (typeof source.type !== 'string' || !isDocBlockType(source.type)) {
      throw new Error(`blocks[${index}].type must be one of: ${DOC_BLOCK_TYPES.join(', ')}`)
    }
    if (typeof source.text !== 'string') throw new Error(`blocks[${index}].text must be a string`)
    if (source.text.length > 20000) throw new Error(`blocks[${index}].text exceeds 20000 characters`)
    const block: DocBlockInput = { type: source.type, text: source.text }
    if (source.checked !== undefined) {
      if (typeof source.checked !== 'boolean') throw new Error(`blocks[${index}].checked must be a boolean`)
      block.checked = source.checked
    }
    if (source.url !== undefined) {
      if (typeof source.url !== 'string' || !SAFE_BLOCK_URL.test(source.url)) {
        throw new Error(`blocks[${index}].url must be an http(s) or site-relative URL`)
      }
      block.url = source.url
    }
    if (source.language !== undefined) {
      if (typeof source.language !== 'string' || !/^[A-Za-z0-9_+#-]{1,32}$/.test(source.language)) {
        throw new Error(`blocks[${index}].language must be a short language tag`)
      }
      block.language = source.language
    }
    if (source.type === 'image' && !block.url) throw new Error(`blocks[${index}].url is required for image`)
    if (source.type === 'table') {
      if (!Array.isArray(source.rows) || source.rows.length === 0 || source.rows.length > 30) {
        throw new Error(`blocks[${index}].rows must contain 1 to 30 rows`)
      }
      block.rows = source.rows.map((row, rowIndex) => {
        if (!Array.isArray(row) || row.length === 0 || row.length > 12) {
          throw new Error(`blocks[${index}].rows[${rowIndex}] must contain 1 to 12 cells`)
        }
        return row.map((cell, cellIndex) => {
          if (typeof cell !== 'string') throw new Error(`blocks[${index}].rows[${rowIndex}][${cellIndex}] must be a string`)
          if (cell.length > 2000) throw new Error(`blocks[${index}].rows[${rowIndex}][${cellIndex}] exceeds 2000 characters`)
          return cell
        })
      })
    }
    return block
  })
}

const BLOCK_TAG: Record<DocBlockInput['type'], string> = {
  paragraph: 'paragraph',
  heading_1: 'heading',
  heading_2: 'heading',
  heading_3: 'heading',
  heading_4: 'heading',
  heading_5: 'heading',
  heading_6: 'heading',
  bullet_list_item: 'bulletListItem',
  numbered_list_item: 'numberedListItem',
  check_list_item: 'checkListItem',
  toggle_list_item: 'toggleListItem',
  quote: 'quote',
  code: 'codeBlock',
  divider: 'divider',
  image: 'image',
  table: 'table',
}

const insertPlainText = (parent: Y.XmlElement, text: string) => {
  if (text.length === 0) return
  const node = new Y.XmlText()
  node.insert(0, text)
  parent.insert(0, [node])
}

const setTextBlockAttrs = (inner: Y.XmlElement) => {
  setAttr(inner, 'backgroundColor', 'default')
  setAttr(inner, 'textAlignment', 'left')
  setAttr(inner, 'textColor', 'default')
}

const createBlockContainer = (block: DocBlockInput): Y.XmlElement => {
  const container = new Y.XmlElement('blockContainer')
  setAttr(container, 'id', randomUUID())
  const inner = new Y.XmlElement(BLOCK_TAG[block.type])
  if (block.type === 'divider') {
    container.insert(0, [inner])
    return container
  }
  if (block.type === 'image') {
    setAttr(inner, 'url', block.url ?? '')
    setAttr(inner, 'name', '')
    setAttr(inner, 'caption', block.text)
    setAttr(inner, 'textAlignment', 'left')
    setAttr(inner, 'backgroundColor', 'default')
    container.insert(0, [inner])
    return container
  }
  if (block.type === 'table') {
    setAttr(inner, 'textColor', 'default')
    let rowPos = 0
    for (const [rowIndex, row] of (block.rows ?? []).entries()) {
      const tableRow = new Y.XmlElement('tableRow')
      let cellPos = 0
      for (const cell of row) {
        const tableCell = new Y.XmlElement(rowIndex === 0 ? 'tableHeader' : 'tableCell')
        setAttr(tableCell, 'colspan', 1)
        setAttr(tableCell, 'rowspan', 1)
        const paragraph = new Y.XmlElement('tableParagraph')
        insertPlainText(paragraph, cell)
        tableCell.insert(0, [paragraph])
        tableRow.insert(cellPos, [tableCell])
        cellPos += 1
      }
      inner.insert(rowPos, [tableRow])
      rowPos += 1
    }
    container.insert(0, [inner])
    return container
  }
  setTextBlockAttrs(inner)
  const heading = /^heading_(\d+)$/.exec(block.type)
  if (heading) setAttr(inner, 'level', Number(heading[1]))
  if (block.type === 'check_list_item') setAttr(inner, 'checked', block.checked === true)
  if (block.type === 'code') setAttr(inner, 'language', block.language || 'text')
  insertPlainText(inner, block.text)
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
