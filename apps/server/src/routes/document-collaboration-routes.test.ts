import assert from 'node:assert/strict'
import test from 'node:test'
import { Hono } from 'hono'
import type { MiddlewareHandler } from 'hono'
import { registerDocumentCollaborationRoutes } from './document-collaboration-routes'

const createApp = (userId?: string) => {
  const app = new Hono()
  const requireAuth: MiddlewareHandler = async (c, next) => {
    if (userId) {
      c.set('userId' as never, userId as never)
    }
    await next()
  }
  registerDocumentCollaborationRoutes(app, requireAuth)
  return app
}

test('document collaboration routes require authentication', async () => {
  const app = createApp()
  const response = await app.request('/api/document-approvals/mine')
  assert.equal(response.status, 401)
})

test('document collaboration routes reject invalid comment and approval payloads before touching storage', async () => {
  const app = createApp('user-1')

  const emptyComment = await app.request('/api/documents/file-1/comments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '   ' }),
  })
  assert.equal(emptyComment.status, 400)

  const missingApprover = await app.request('/api/documents/file-1/approvals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Approve doc' }),
  })
  assert.equal(missingApprover.status, 400)

  const invalidDecision = await app.request('/api/document-approvals/approval-1/respond', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision: 'maybe' }),
  })
  assert.equal(invalidDecision.status, 400)
})
