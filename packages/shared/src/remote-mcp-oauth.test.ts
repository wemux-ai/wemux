/**
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 * [INPUT]: Shared remote MCP OAuth helper inputs.
 * [OUTPUT]: Sensitive-tool classifier and URL normalization assertions.
 * [POS]: Shared unit tests for remote MCP OAuth contract helpers.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyRemoteMcpToolRisk,
  isRemoteMcpHttpUrl,
  isSensitiveRemoteMcpTool,
  normalizeRemoteMcpServerUrl,
  type RemoteMcpConnectionPublic,
} from './remote-mcp-oauth'

test('classifies sensitive remote MCP tools by name', () => {
  for (const name of [
    'send_email',
    'mail.send',
    'delete_file',
    'remove_record',
    'pay_invoice',
    'create_payment',
    'purchase_item',
    'transfer_money',
    'refund_order',
    'wire_funds',
    'SendEmail',
  ]) {
    assert.equal(isSensitiveRemoteMcpTool(name), true, `${name} should be sensitive`)
  }
  for (const name of ['list_files', 'search_docs', 'get_weather', 'read_file']) {
    assert.equal(isSensitiveRemoteMcpTool(name), false, `${name} should not be sensitive`)
  }
})

test('classifies sensitive remote MCP tools by description', () => {
  assert.equal(isSensitiveRemoteMcpTool('run', 'Delete files permanently'), true)
  assert.equal(isSensitiveRemoteMcpTool('run', 'Send an email to a contact'), true)
  assert.equal(isSensitiveRemoteMcpTool('run', 'Search documentation'), false)
  assert.equal(classifyRemoteMcpToolRisk('run', 'Transfer money'), 'sensitive')
})

test('normalizes remote MCP server URLs for matching', () => {
  assert.equal(normalizeRemoteMcpServerUrl(' https://mcp.example.com/mcp/ '), 'https://mcp.example.com/mcp')
  assert.equal(normalizeRemoteMcpServerUrl('https://MCP.Example.com/mcp#frag'), 'https://mcp.example.com/mcp')
  assert.equal(normalizeRemoteMcpServerUrl('HTTP://127.0.0.1:9000/'), 'http://127.0.0.1:9000')
  assert.equal(isRemoteMcpHttpUrl('https://mcp.example.com/mcp'), true)
  assert.equal(isRemoteMcpHttpUrl('stdio://something'), false)
  assert.equal(isRemoteMcpHttpUrl('built-in://vibemux'), false)
})

test('public DTO shape has no token or secret fields', () => {
  const dto: RemoteMcpConnectionPublic = {
    connectionId: 'conn-1',
    serverUrl: 'https://mcp.example.com/mcp',
    authMode: 'oauth_dcr',
    status: 'connected',
    hasClientSecret: false,
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  }
  const serialized = JSON.stringify(dto)
  assert.equal(serialized.includes('access_token'), false)
  assert.equal(serialized.includes('refresh_token'), false)
  assert.equal(serialized.includes('client_secret'), false)
})
