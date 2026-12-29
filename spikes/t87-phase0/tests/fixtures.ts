// Shared Postgres fixtures for T-87 phase 0 tests. Uses unique ids per run (prefix t87_<run>_) and never touches non-t87 rows.
import { randomUUID } from 'node:crypto'
import { getDrizzleDb } from '../../../apps/server/src/storage/postgres/drizzle-db'
import {
  collabWorkspaceMembers,
  collabWorkspaces,
  driveFilePermissions,
  users,
} from '../../../apps/server/src/storage/postgres/schema-core'
import { createToken } from '../../../apps/server/src/repositories/auth'

export const RUN_ID = randomUUID().slice(0, 8)
const now = () => new Date().toISOString()

export const newId = (name: string) => `t87_${RUN_ID}_${name}`

export const createTestUser = async (name: string) => {
  const id = newId(`user_${name}`)
  await getDrizzleDb().insert(users).values({
    id,
    email: `${id}@t87.test`,
    passwordHash: 'not-a-real-hash',
    name: `T87 ${name}`,
    authProvider: 'password',
    isInternal: false,
    createdAt: now(),
  })
  return { id, token: createToken(id) }
}

export const createTestWorkspace = async (name: string, ownerUserId: string) => {
  const id = newId(`ws_${name}`)
  await getDrizzleDb().insert(collabWorkspaces).values({
    id,
    name: `T87 ${name}`,
    ownerUserId,
    createdAt: now(),
    updatedAt: now(),
  })
  await addTestWorkspaceMember(id, ownerUserId, 'owner')
  return id
}

export const addTestWorkspaceMember = async (workspaceId: string, userId: string, role: 'owner' | 'admin' | 'member' = 'member') => {
  await getDrizzleDb().insert(collabWorkspaceMembers).values({ workspaceId, userId, role })
}

export const grantTestDrivePermission = async (
  fileId: string,
  principalType: 'user' | 'agent' | 'workspace',
  principalId: string,
  role: 'owner' | 'manage' | 'edit' | 'read',
) => {
  await getDrizzleDb().insert(driveFilePermissions).values({
    fileId,
    principalType,
    principalId,
    role,
    createdBy: null,
    createdAt: now(),
  })
}
