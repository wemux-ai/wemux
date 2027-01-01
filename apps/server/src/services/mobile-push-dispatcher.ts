// [INPUT]: Mobile push events (bot completed / approval pending / node offline), owner device tokens, and configured APNs/FCM providers.
// [OUTPUT]: Best-effort per-device dispatch summary; stale tokens are pruned; never throws and never logs payloads or tokens.
// [POS]: Server-side mobile push orchestration; called fire-and-forget from completion, approval, and executor-offline boundaries.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import {
  buildMobilePushNotification,
  type MobilePushEventInput,
  type MobilePushNotificationPayload,
} from '@shared/mobile-push'
import { isPostgresConfigured } from '../storage/postgres/db'
import { deleteDeviceToken, listDeviceTokens } from '../storage/postgres/device-tokens-store'
import {
  resolveDefaultMobilePushProviders,
  type MobilePushDevice,
  type MobilePushProvider,
} from './mobile-push-providers'

export type MobilePushDispatchResult = {
  eventType: string
  total: number
  delivered: number
  failed: number
  skipped: number
  pruned: number
  errors: string[]
}

export type MobilePushDispatcherDeps = {
  listDevices?: (userId: string) => Promise<MobilePushDevice[]>
  deleteDevice?: (userId: string, deviceId: string) => Promise<boolean>
  providers?: MobilePushProvider[]
  warn?: (code: string) => void
}

const MAX_REPORTED_ERRORS = 20

const defaultWarn = (code: string) => {
  console.warn('[mobile-push]', code)
}

const defaultListDevices = async (userId: string): Promise<MobilePushDevice[]> => {
  if (!isPostgresConfigured()) {
    return []
  }
  const rows = await listDeviceTokens(userId)
  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    platform: row.platform,
    token: row.token,
  }))
}

const defaultDeleteDevice = async (userId: string, deviceId: string): Promise<boolean> => {
  if (!isPostgresConfigured()) {
    return false
  }
  return deleteDeviceToken(userId, deviceId)
}

const emptyResult = (eventType: string): MobilePushDispatchResult => ({
  eventType,
  total: 0,
  delivered: 0,
  failed: 0,
  skipped: 0,
  pruned: 0,
  errors: [],
})

const pushError = (result: MobilePushDispatchResult, code: string) => {
  if (result.errors.length < MAX_REPORTED_ERRORS) {
    result.errors.push(code)
  }
}

const dispatchNotificationToUser = async (params: {
  userId: string
  notification: MobilePushNotificationPayload
  deps?: MobilePushDispatcherDeps
}): Promise<MobilePushDispatchResult> => {
  const { userId, notification, deps = {} } = params
  const result = emptyResult(notification.eventType)
  const warn = deps.warn ?? defaultWarn
  const userIdValue = userId?.trim() || ''
  if (!userIdValue) {
    result.skipped = 1
    return result
  }

  let devices: MobilePushDevice[] = []
  try {
    devices = await (deps.listDevices ?? defaultListDevices)(userIdValue)
  } catch {
    result.skipped = 1
    pushError(result, 'device-lookup-failed')
    warn('device-lookup-failed')
    return result
  }
  result.total = devices.length
  if (devices.length === 0) {
    return result
  }

  let providers: MobilePushProvider[]
  try {
    providers = deps.providers ?? resolveDefaultMobilePushProviders()
  } catch {
    providers = []
  }
  const deleteDevice = deps.deleteDevice ?? defaultDeleteDevice

  for (const device of devices) {
    const provider = providers.find((candidate) => candidate.platform === device.platform)
    if (!provider) {
      result.failed += 1
      pushError(result, `${device.platform}:provider-not-configured`)
      continue
    }
    try {
      const sendResult = await provider.send(device, notification)
      if (sendResult.ok) {
        result.delivered += 1
        continue
      }
      result.failed += 1
      pushError(result, `${device.platform}:${sendResult.error ?? 'send-failed'}`)
      if (sendResult.invalidToken) {
        try {
          const removed = await deleteDevice(userIdValue, device.id)
          if (removed) result.pruned += 1
        } catch {
          warn('prune-device-token-failed')
        }
      }
    } catch {
      result.failed += 1
      pushError(result, `${device.platform}:send-failed`)
    }
  }
  return result
}

/**
 * Dispatch one sanitized mobile push event to all devices owned by the event's user.
 * Never throws: callers may invoke fire-and-forget at hot path boundaries.
 */
export const dispatchMobilePushEvent = async (
  input: MobilePushEventInput,
  deps: MobilePushDispatcherDeps = {},
): Promise<MobilePushDispatchResult> => {
  let notification: MobilePushNotificationPayload
  try {
    notification = buildMobilePushNotification(input)
  } catch {
    return emptyResult(input?.eventType ?? 'unknown')
  }
  try {
    return await dispatchNotificationToUser({ userId: input.userId, notification, deps })
  } catch {
    const result = emptyResult(notification.eventType)
    result.skipped = 1
    pushError(result, 'dispatch-failed')
    ;(deps.warn ?? defaultWarn)('dispatch-failed')
    return result
  }
}

/** Fire-and-forget wrapper for production hot paths; guarantees no unhandled rejection. */
export const notifyMobilePushEvent = (input: MobilePushEventInput, deps?: MobilePushDispatcherDeps): void => {
  void dispatchMobilePushEvent(input, deps).catch(() => undefined)
}

/** Send a fixed, non-sensitive connectivity test push through the configured providers. */
export const dispatchMobilePushTest = async (
  userId: string,
  deps: MobilePushDispatcherDeps = {},
): Promise<MobilePushDispatchResult> => {
  const notification: MobilePushNotificationPayload = {
    eventType: 'bot.completed',
    title: 'Wemux 测试通知',
    body: '推送通道已连通，点按打开 Wemux。',
    route: '/dashboard',
    idempotencyKey: `mobile-push:test:${Date.now()}`,
    collapseId: 'wemux.test',
  }
  return dispatchNotificationToUser({ userId, notification, deps })
}
