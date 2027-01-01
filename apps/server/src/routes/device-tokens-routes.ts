// [INPUT]: 已鉴权 Hono app + requireAuth；native 端推送 token 注册/注销/测试推送请求
// [OUTPUT]: /api/device-tokens（POST 注册 / DELETE :id 注销 / POST unregister 按 token 注销 / GET 列表 / POST test 真实通道测试）
// [POS]: 推送设备注册 HTTP 协议层；响应不回传原始 token，测试推送走 mobile-push-dispatcher（未配置凭据时优雅降级）
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import type { Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import {
  deleteDeviceToken,
  deleteDeviceTokenByToken,
  listDeviceTokens,
  upsertDeviceToken,
} from '../storage/postgres/device-tokens-store'
import { dispatchMobilePushTest } from '../services/mobile-push-dispatcher'
import { getUserIdFromHeader } from './shared'

const tokenValueSchema = z.string().trim().min(10).max(1024).refine(
  (value) => !/[\s\u0000-\u001f\u007f]/.test(value),
  { message: '设备 token 不合法' },
)

const deviceTokenSchema = z.object({
  platform: z.enum(['android', 'ios']),
  token: tokenValueSchema,
})

const unregisterDeviceTokenSchema = z.object({
  token: tokenValueSchema,
})

type DeviceTokenRow = Awaited<ReturnType<typeof listDeviceTokens>>[number]

/** Never echo raw push tokens back over HTTP; clients only need the row id for explicit unbind. */
const toPublicDeviceToken = (row: DeviceTokenRow) => ({
  id: row.id,
  platform: row.platform,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

export const registerDeviceTokenRoutes = (app: Hono, requireAuth: MiddlewareHandler) => {
  // 注册/刷新设备推送 token（幂等 upsert；同一 token 会从旧 owner 转移到当前账号）
  app.post('/api/device-tokens', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const body = await c.req.json().catch(() => null)
    const parsed = deviceTokenSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ message: '设备 token 不合法', issues: parsed.error.flatten() }, 400)
    }
    const token = await upsertDeviceToken({
      userId,
      platform: parsed.data.platform,
      token: parsed.data.token,
    })
    return c.json({ token: toPublicDeviceToken(token) }, 201)
  })

  // 注销设备 token（退出登录/卸载时按 id 调用；owner 隔离）
  app.delete('/api/device-tokens/:id', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const id = c.req.param('id')?.trim()
    if (!id) {
      return c.json({ message: 'token ID 缺失' }, 400)
    }
    const removed = await deleteDeviceToken(userId, id)
    if (!removed) {
      return c.json({ message: 'token 不存在' }, 404)
    }
    return c.json({ removed: true })
  })

  // 按设备 token 注销（原生端 token 轮换/退出登录时使用；owner 隔离且幂等）
  app.post('/api/device-tokens/unregister', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const body = await c.req.json().catch(() => null)
    const parsed = unregisterDeviceTokenSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ message: '设备 token 不合法' }, 400)
    }
    const removed = await deleteDeviceTokenByToken(userId, parsed.data.token)
    return c.json({ removed })
  })

  // 设备 token 列表（诊断/管理用；不回传原始 token）
  app.get('/api/device-tokens', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const tokens = await listDeviceTokens(userId)
    return c.json({ tokens: tokens.map(toPublicDeviceToken) })
  })

  // 测试推送：走真实 APNs/FCM provider；未配置凭据时返回 provider-not-configured，不伪造成功
  app.post('/api/device-tokens/test', requireAuth, async (c) => {
    const userId = getUserIdFromHeader(c)
    if (!userId) {
      return c.json({ message: '未登录' }, 401)
    }
    const result = await dispatchMobilePushTest(userId)
    return c.json({ result })
  })
}
