/**
 * [INPUT]: Requested local file path and allowed worker roots.
 * [OUTPUT]: Resolved absolute path inside an allowed root, or a rejection.
 * [POS]: File-transfer path boundary; blocks traversal and out-of-scope reads/writes.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */
import path from 'node:path'
import { hasPathTraversal, isAbsoluteLocalPath } from '@shared/file-transfer'

const isInsideRoot = (rootPath: string, candidatePath: string) => {
  const relativePath = path.relative(rootPath, candidatePath)
  return relativePath === '' || (!relativePath.startsWith('..') && !path.isAbsolute(relativePath))
}

export const resolveTransferFilePath = (params: {
  filePath: string
  allowedRoots: string[]
}) => {
  const requested = params.filePath.trim()
  if (!requested || hasPathTraversal(requested) || !isAbsoluteLocalPath(requested)) {
    throw new Error('文件路径非法或存在路径穿越。')
  }

  const resolved = path.resolve(requested)
  const roots = params.allowedRoots.map((root) => path.resolve(root)).filter(Boolean)
  if (!roots.some((root) => isInsideRoot(root, resolved))) {
    throw new Error('文件路径超出当前节点允许的工作目录。')
  }
  return resolved
}
