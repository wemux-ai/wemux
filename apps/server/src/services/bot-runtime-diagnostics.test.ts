import assert from 'node:assert/strict'
import test from 'node:test'
import type { MainChatSession } from '@shared/types'
import {
  deriveNodeOfflineErrorCode,
  mapAbortReasonToInterruptionReason,
  mapMainChatFailureCategoryToReason,
  mapNodeOfflineReason,
  resolveMainChatInterruptionSurface,
} from './bot-runtime-diagnostics'

test('mapAbortReasonToInterruptionReason maps every executor abort reason', () => {
  assert.equal(mapAbortReasonToInterruptionReason('user_stop'), 'user_cancel')
  assert.equal(mapAbortReasonToInterruptionReason('server_timeout'), 'timeout')
  assert.equal(mapAbortReasonToInterruptionReason('server_abort'), 'control_plane_abort')
  assert.equal(mapAbortReasonToInterruptionReason('executor_disconnected'), 'worker_offline')
  assert.equal(mapAbortReasonToInterruptionReason('executor_reconnect'), 'worker_offline')
  assert.equal(mapAbortReasonToInterruptionReason('control_plane_disconnect'), 'network_disconnect')
  assert.equal(mapAbortReasonToInterruptionReason('unknown'), 'unknown')
  assert.equal(mapAbortReasonToInterruptionReason(undefined), 'unknown')
})

test('mapMainChatFailureCategoryToReason classifies timeout network worker and model failures', () => {
  assert.equal(mapMainChatFailureCategoryToReason('aborted', 'aborted:user_stop'), 'user_cancel')
  assert.equal(mapMainChatFailureCategoryToReason('aborted', 'aborted:executor_disconnected'), 'worker_offline')
  assert.equal(mapMainChatFailureCategoryToReason('timeout', 'timeout'), 'timeout')
  assert.equal(mapMainChatFailureCategoryToReason('network', 'network'), 'network_disconnect')
  assert.equal(mapMainChatFailureCategoryToReason('executor_unavailable', 'http_503'), 'worker_offline')
  assert.equal(mapMainChatFailureCategoryToReason('invalid_api_key', 'http_401'), 'model_error')
  assert.equal(mapMainChatFailureCategoryToReason('rate_limit', 'http_429'), 'model_error')
  assert.equal(mapMainChatFailureCategoryToReason('model_unavailable', 'model_unavailable'), 'model_error')
  assert.equal(mapMainChatFailureCategoryToReason('unknown', 'unknown'), 'unknown')
  assert.equal(mapMainChatFailureCategoryToReason(undefined), 'unknown')
})

test('mapNodeOfflineReason and deriveNodeOfflineErrorCode distinguish heartbeat timeouts from websocket drops', () => {
  assert.equal(mapNodeOfflineReason('executor heartbeat timed out'), 'heartbeat_timeout')
  assert.equal(mapNodeOfflineReason('executor 归属节点失联（heartbeat timed out），已回收在线状态。'), 'heartbeat_timeout')
  assert.equal(mapNodeOfflineReason('executor websocket disconnected'), 'worker_offline')
  assert.equal(mapNodeOfflineReason(undefined), 'worker_offline')

  assert.equal(deriveNodeOfflineErrorCode('executor heartbeat timed out'), 'heartbeat_timeout')
  assert.equal(deriveNodeOfflineErrorCode('executor websocket disconnected'), 'websocket_disconnected')
  assert.equal(deriveNodeOfflineErrorCode('executor websocket unavailable'), 'websocket_unavailable')
  assert.equal(deriveNodeOfflineErrorCode('manual disconnect'), 'worker_offline')
})

test('resolveMainChatInterruptionSurface distinguishes channels, agent events and main chat', () => {
  const base = { sourceChannel: undefined, externalConversationId: undefined } as Pick<MainChatSession, 'sourceChannel' | 'externalConversationId'>
  assert.equal(resolveMainChatInterruptionSurface(base), 'main_chat')
  assert.equal(resolveMainChatInterruptionSurface({ ...base, sourceChannel: 'feishu' }), 'channel')
  assert.equal(resolveMainChatInterruptionSurface({ ...base, externalConversationId: 'agent-runtime:inbox-1' }), 'agent_event')
  assert.equal(resolveMainChatInterruptionSurface({ ...base, sourceChannel: 'telegram' }, 'workspace_chat'), 'workspace_chat')
})
