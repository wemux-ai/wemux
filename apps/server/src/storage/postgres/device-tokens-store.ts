// [INPUT]: device-tokens-routes 的注册/注销调用点 and mobile-push dispatcher pruning on invalid tokens.
// [OUTPUT]: device_tokens 表的 owner-scoped 读写；注册同一 token 时转移旧 owner，保证一个设备只归属一个账号。
// [POS]: Postgres repository for 推送设备 token（mobile push 端侧注册表，复用 0000 迁移的 device_tokens 表）。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { and, eq, ne } from 'drizzle-orm'
import { ensurePostgresReady } from './db'
import { getDrizzleDb } from './drizzle-db'
import { deviceTokens } from './schema'

type DeviceTokenRow = typeof deviceTokens.$inferSelect

export type DeviceTokenInput = {
  userId: string
  platform: 'android' | 'ios'
  token: string
}

const normalizeToken = (token: string) => token.trim()

export const upsertDeviceToken = async (input: DeviceTokenInput): Promise<DeviceTokenRow> => {
  await ensurePostgresReady()
  const now = new Date().toISOString()
  const id = `dt:${crypto.randomUUID()}`
  const token = normalizeToken(input.token)
  return getDrizzleDb().transaction(async (tx) => {
    // 一个设备 token 只能属于当前注册账号：设备换账号登录时撤销旧 owner 的绑定，避免把通知推给旧账号。
    await tx.delete(deviceTokens).where(and(eq(deviceTokens.token, token), ne(deviceTokens.userId, input.userId)))
    const [row] = await tx
      .insert(deviceTokens)
      .values({
        id,
        userId: input.userId,
        platform: input.platform,
        token,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [deviceTokens.userId, deviceTokens.token],
        set: { platform: input.platform, updatedAt: now },
      })
      .returning()
    return row
  })
}

export const deleteDeviceToken = async (userId: string, id: string): Promise<boolean> => {
  await ensurePostgresReady()
  const deleted = await getDrizzleDb()
    .delete(deviceTokens)
    .where(and(eq(deviceTokens.id, id), eq(deviceTokens.userId, userId)))
    .returning({ id: deviceTokens.id })
  return deleted.length > 0
}

export const deleteDeviceTokenByToken = async (userId: string, token: string): Promise<boolean> => {
  await ensurePostgresReady()
  const normalized = normalizeToken(token)
  if (!normalized) return false
  const deleted = await getDrizzleDb()
    .delete(deviceTokens)
    .where(and(eq(deviceTokens.token, normalized), eq(deviceTokens.userId, userId)))
    .returning({ id: deviceTokens.id })
  return deleted.length > 0
}

export const listDeviceTokens = async (userId: string): Promise<DeviceTokenRow[]> => {
  await ensurePostgresReady()
  return getDrizzleDb()
    .select()
    .from(deviceTokens)
    .where(eq(deviceTokens.userId, userId))
    .orderBy(deviceTokens.createdAt)
}
