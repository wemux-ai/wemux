/**
 * [INPUT]: Authenticated transfer/drive binary requests and live executor signaling.
 * [OUTPUT]: Dual-channel file transfer results plus Drive binary upload/download metadata.
 * [POS]: Control-plane orchestrator: LAN Direct P2P first, object-storage relay fallback; file bytes never enter server memory.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import { randomUUID } from 'node:crypto'
import {
  FILE_TRANSFER_MAX_BYTES,
  type DriveBinaryFileResult,
  type FileTransferMode,
  type FileTransferOpResult,
  type FileTransferPrepareResult,
  type FileTransferPullResult,
  type FileTransferRelayResult,
  type FileTransferResult,
  type FileTransferStatResult,
} from '@shared/file-transfer'
import type { DriveFileRecord } from '@shared/types'
import { extractSearchText } from '@shared/drive-search'
import { executorRegistry } from '../control-plane/executor-registry'
import { isWorkspaceMember, getWorkspaceById } from '../repositories/workspace'
import {
  hasRoleLevel,
  registerDriveFile,
  resolveEffectiveRole,
} from '../repositories/drive-store'
import { getCommercialGate } from './gate/commercial-gate'
import { isExecutorVisibleToUser } from '../control-plane/collaboration'
import type { DriveFileContentType } from '@shared/types'
import {
  buildDriveObjectKey,
  buildTransferObjectKey,
  createDrivePresignedDownloadUrl,
  createDrivePresignedUploadUrl,
  deleteDriveObject,
} from './drive-storage'
import { createPresignedObjectUrl, deleteObject } from './object-storage'
import { assertFileTransferAccess, isLanDirectEligible } from './file-transfer-access'

export type FileTransferServiceDeps = {
  getExecutor: (executorId: string) => import('@shared/types').ExecutorRecord | null | undefined
  requestFileTransfer: (
    executorId: string,
    payload: Omit<Extract<import('@shared/types').ControlPlaneToExecutorMessage, { type: 'executor.file-transfer.request' }>, 'type' | 'requestId' | 'at'>,
    timeoutMs?: number,
  ) => Promise<FileTransferOpResult>
  createPresignedUploadUrl: (key: string, contentType: string) => Promise<string>
  createPresignedDownloadUrl: (key: string) => Promise<string>
  deleteObjectKey: (key: string) => Promise<void>
}

const defaultDeps: FileTransferServiceDeps = {
  getExecutor: (executorId) => executorRegistry.getExecutor(executorId),
  requestFileTransfer: async (executorId, payload, timeoutMs) => {
    const { executorWsRequests } = await import('../control-plane/executor-ws-requests')
    return executorWsRequests.requestFileTransfer(executorId, payload, timeoutMs)
  },
  createPresignedUploadUrl: (key, contentType) => createPresignedObjectUrl({ key, method: 'PUT', contentType }),
  createPresignedDownloadUrl: (key) => createPresignedObjectUrl({ key, method: 'GET' }),
  deleteObjectKey: (key) => deleteObject(key),
}

const guessDriveContentType = (mimeType: string | null, fileName: string): DriveFileContentType => {
  const mime = mimeType?.toLowerCase() ?? ''
  const name = fileName.toLowerCase()
  if (/\.(js|ts|tsx|py|go|rs|java|c|cpp|sh|yaml|yml|toml)$/.test(name)) return 'code'
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('text/') || mime.includes('markdown') || /\.(md|html?|txt|json|csv|pdf)$/.test(name)) return 'document'
  if (mime.includes('zip') || mime.includes('tar') || mime.includes('gzip') || /\.(zip|tar|gz|7z|rar)$/.test(name)) return 'archive'
  return 'other'
}

const asStat = (result: FileTransferOpResult): FileTransferStatResult => result as FileTransferStatResult
const asPrepare = (result: FileTransferOpResult): FileTransferPrepareResult => result as FileTransferPrepareResult
const asPull = (result: FileTransferOpResult): FileTransferPullResult => result as FileTransferPullResult
const asRelay = (result: FileTransferOpResult): FileTransferRelayResult => result as FileTransferRelayResult

const requireOnlineExecutor = (deps: FileTransferServiceDeps, executorId: string) => {
  const executor = deps.getExecutor(executorId)
  if (!executor || executor.status !== 'online') {
    throw new Error('执行节点不存在或当前离线。')
  }
  return executor
}

export const transferFileBetweenNodes = async (params: {
  userId: string
  sourceNodeId: string
  sourcePath: string
  targetNodeId: string
  targetPath: string
  mode?: FileTransferMode
  deps?: FileTransferServiceDeps
}): Promise<FileTransferResult> => {
  const deps = params.deps ?? defaultDeps
  const startedAt = Date.now()
  const transferId = randomUUID()
  const source = requireOnlineExecutor(deps, params.sourceNodeId)
  const target = requireOnlineExecutor(deps, params.targetNodeId)
  const access = assertFileTransferAccess({ userId: params.userId, source, target })
  if (!access.ok) {
    throw new Error(access.message)
  }

  const stat = asStat(await deps.requestFileTransfer(source.executorId, {
    action: 'stat',
    sourcePath: params.sourcePath,
  }))
  if (!stat.ok || stat.sizeBytes === undefined || !stat.sha256) {
    throw new Error(stat.message || '无法读取源文件。')
  }
  if (stat.sizeBytes > FILE_TRANSFER_MAX_BYTES) {
    throw new Error('文件超过跨节点传输上限。')
  }

  const mode = params.mode ?? 'auto'
  let fallbackReason: string | undefined
  if (mode !== 'relay' && isLanDirectEligible(source) && isLanDirectEligible(target)) {
    const prepared = asPrepare(await deps.requestFileTransfer(source.executorId, {
      action: 'prepare',
      transferId,
      sourcePath: params.sourcePath,
    }))
    if (prepared.ok && prepared.token && prepared.lanCandidates?.length) {
      const pulled = asPull(await deps.requestFileTransfer(target.executorId, {
        action: 'pull',
        transferId,
        token: prepared.token,
        lanCandidates: prepared.lanCandidates,
        targetPath: params.targetPath,
        expectedSizeBytes: prepared.sizeBytes ?? stat.sizeBytes,
        expectedSha256: prepared.sha256 ?? stat.sha256,
      }))
      await deps.requestFileTransfer(source.executorId, { action: 'revoke', transferId }).catch(() => undefined)
      if (pulled.ok && pulled.sha256 === stat.sha256 && pulled.sizeBytes === stat.sizeBytes) {
        return {
          ok: true,
          channel: 'lan_direct',
          targetPath: params.targetPath,
          sizeBytes: stat.sizeBytes,
          sha256: stat.sha256,
          durationMs: Date.now() - startedAt,
          transferId,
          sourceNodeId: source.executorId,
          targetNodeId: target.executorId,
        }
      }
      fallbackReason = pulled.message || '局域网直连传输失败。'
    } else {
      fallbackReason = prepared.message || '源节点未能创建局域网直连端点。'
    }
    if (mode === 'lan') {
      throw new Error(fallbackReason)
    }
  } else if (mode === 'lan') {
    throw new Error('当前节点不支持局域网直连。')
  } else if (mode !== 'relay') {
    fallbackReason = source.executorSource === 'managed-cloud' || target.executorSource === 'managed-cloud'
      ? '涉及云端节点，改走对象存储中转。'
      : '局域网直连不可用，改走对象存储中转。'
  }

  const objectKey = buildTransferObjectKey(params.userId, transferId)
  try {
    const uploadUrl = await deps.createPresignedUploadUrl(objectKey, stat.mimeType || 'application/octet-stream')
    const uploaded = asRelay(await deps.requestFileTransfer(source.executorId, {
      action: 'relay-upload',
      sourcePath: params.sourcePath,
      uploadUrl,
      contentType: stat.mimeType,
    }))
    if (!uploaded.ok || uploaded.sha256 !== stat.sha256 || uploaded.sizeBytes !== stat.sizeBytes) {
      throw new Error(uploaded.message || '源节点对象存储直传校验失败。')
    }
    const downloadUrl = await deps.createPresignedDownloadUrl(objectKey)
    const downloaded = asRelay(await deps.requestFileTransfer(target.executorId, {
      action: 'relay-download',
      targetPath: params.targetPath,
      downloadUrl,
      expectedSizeBytes: stat.sizeBytes,
      expectedSha256: stat.sha256,
    }))
    if (!downloaded.ok || downloaded.sha256 !== stat.sha256 || downloaded.sizeBytes !== stat.sizeBytes) {
      throw new Error(downloaded.message || '目标节点对象存储直下校验失败。')
    }
    return {
      ok: true,
      channel: 'cloud_relay',
      fallbackReason,
      targetPath: params.targetPath,
      sizeBytes: stat.sizeBytes,
      sha256: stat.sha256,
      durationMs: Date.now() - startedAt,
      transferId,
      sourceNodeId: source.executorId,
      targetNodeId: target.executorId,
    }
  } finally {
    await deps.deleteObjectKey(objectKey).catch(() => undefined)
  }
}

const resolveDriveScope = async (userId: string, input: { personal?: boolean; workspaceId?: string }) => {
  if (input.personal) {
    return { workspaceId: null as string | null, userId }
  }
  const workspaceId = input.workspaceId?.trim()
  if (!workspaceId) {
    throw new Error('缺少 workspaceId。')
  }
  if (!(await isWorkspaceMember(workspaceId, userId))) {
    throw new Error('无权访问该组织。')
  }
  return { workspaceId, userId }
}

const assertDriveQuota = async (workspaceId: string | null, userId: string, fileSizeBytes: number) => {
  const quotaOwnerUserId = workspaceId
    ? (await getWorkspaceById(workspaceId))?.ownerUserId || userId
    : userId
  const policy = await getCommercialGate().resolveBillingPolicySnapshot(quotaOwnerUserId)
  const quotaAccess = getCommercialGate().buildDriveQuotaAccess({
    plan: policy.plan,
    fileSizeBytes,
    usedStorageBytes: 0,
  })
  if (!quotaAccess.allowed) {
    throw new Error(quotaAccess.message)
  }
}

export const uploadLocalFileToDrive = async (params: {
  userId: string
  executorId: string
  localPath: string
  personal?: boolean
  workspaceId?: string
  parentId?: string
  name?: string
  deps?: FileTransferServiceDeps
}): Promise<DriveBinaryFileResult> => {
  const deps = params.deps ?? defaultDeps
  const executor = requireOnlineExecutor(deps, params.executorId)
  if (!isExecutorVisibleToUser(executor, params.userId)) {
    throw new Error('无权使用该执行节点上传文件。')
  }
  const scope = await resolveDriveScope(params.userId, params)
  const stat = asStat(await deps.requestFileTransfer(executor.executorId, {
    action: 'stat',
    sourcePath: params.localPath,
  }))
  if (!stat.ok || !stat.sha256 || stat.sizeBytes === undefined || !stat.fileName) {
    throw new Error(stat.message || '无法读取本地文件。')
  }
  await assertDriveQuota(scope.workspaceId, params.userId, stat.sizeBytes)
  const name = params.name?.trim() || stat.fileName
  const mimeType = stat.mimeType || 'application/octet-stream'
  const key = buildDriveObjectKey(scope.workspaceId, scope.userId, name)
  const uploadUrl = await createDrivePresignedUploadUrl(key, mimeType)
  const uploaded = asRelay(await deps.requestFileTransfer(executor.executorId, {
    action: 'relay-upload',
    sourcePath: params.localPath,
    uploadUrl,
    contentType: mimeType,
  }))
  if (!uploaded.ok || uploaded.sha256 !== stat.sha256) {
    await deleteDriveObject(key).catch(() => undefined)
    throw new Error(uploaded.message || '二进制文件上传校验失败。')
  }
  const record = await registerDriveFile(params.userId, {
    workspaceId: scope.workspaceId,
    parentId: params.parentId ?? null,
    name,
    mimeType,
    sizeBytes: stat.sizeBytes,
    s3Key: key,
    contentType: guessDriveContentType(mimeType, name),
    searchText: mimeType.startsWith('text/') ? extractSearchText(mimeType, name, '') : null,
  })
  return {
    ok: true,
    fileId: record.id,
    name: record.name,
    mimeType: record.mimeType,
    sizeBytes: stat.sizeBytes,
    sha256: stat.sha256,
  }
}

export const downloadDriveFileToLocalPath = async (params: {
  userId: string
  runtimeAgentId?: string
  executorId: string
  fileId: string
  targetPath: string
  deps?: FileTransferServiceDeps
}): Promise<DriveBinaryFileResult> => {
  const deps = params.deps ?? defaultDeps
  const executor = requireOnlineExecutor(deps, params.executorId)
  const { role, target } = await resolveEffectiveRole(params.fileId, params.userId, params.runtimeAgentId)
  if (!target || !role || !hasRoleLevel(role, 'read')) {
    throw new Error('无权访问该文件。')
  }
  if (target.fileType !== 'file' || !target.s3Key) {
    throw new Error('不是可下载的文件。')
  }
  const downloadUrl = await createDrivePresignedDownloadUrl(target.s3Key)
  const downloaded = asRelay(await deps.requestFileTransfer(executor.executorId, {
    action: 'relay-download',
    targetPath: params.targetPath,
    downloadUrl,
    expectedSizeBytes: target.sizeBytes ?? undefined,
  }))
  if (!downloaded.ok || !downloaded.sha256 || downloaded.sizeBytes === undefined) {
    throw new Error(downloaded.message || '二进制文件下载失败。')
  }
  return toDriveBinaryResult(target, downloaded, params.targetPath)
}

const toDriveBinaryResult = (
  file: DriveFileRecord,
  downloaded: FileTransferRelayResult,
  localPath: string,
): DriveBinaryFileResult => ({
  ok: true,
  fileId: file.id,
  name: file.name,
  mimeType: file.mimeType,
  sizeBytes: downloaded.sizeBytes ?? file.sizeBytes ?? 0,
  sha256: downloaded.sha256 ?? '',
  localPath,
})
