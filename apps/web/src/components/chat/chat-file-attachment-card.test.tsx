import assert from 'node:assert/strict'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { changeLanguage } from '../../lib/i18n'
import { ChatMessageItem, ToolCallGroup } from '../workspaces/workspace-session-chat/workspace-session-chat-ui'
import { ChatFileAttachmentCard, ChatFileAttachmentList } from './chat-file-attachment-card'
import {
  chatFileCardsFromAttachments,
  classifyChatFileKind,
  formatChatFileSize,
  parseChatFileToolCards,
  sha256Prefix,
} from './chat-file-attachment-model'

await changeLanguage('zh')

const lanCard = {
  id: 'xfer-lan',
  filename: 'clip.mp4',
  mimeType: 'video/mp4',
  sizeBytes: 13_002_342,
  sha256: 'abcdef1234567890deadbeef',
  channel: 'lan_direct' as const,
  targetPath: '/Users/demo/inbox/clip.mp4',
  durationMs: 180,
  downloadUrl: '/api/drive-attachments/token/download',
  kind: 'video' as const,
  source: 'transfer' as const,
}

const relayCard = {
  ...lanCard,
  id: 'xfer-relay',
  channel: 'cloud_relay' as const,
  fallbackReason: '局域网直连不可用，改走对象存储中转。',
  durationMs: 1420,
}

test('formatChatFileSize renders human-readable megabytes', () => {
  assert.equal(formatChatFileSize(13_002_342), '12.4 MB')
  assert.equal(formatChatFileSize(512), '512 B')
  assert.equal(formatChatFileSize(2048), '2.0 KB')
})

test('classifyChatFileKind distinguishes code, video, image, and generic files', () => {
  assert.equal(classifyChatFileKind('app.ts'), 'code')
  assert.equal(classifyChatFileKind('clip.mp4', 'video/mp4'), 'video')
  assert.equal(classifyChatFileKind('shot.png', 'image/png'), 'image')
  assert.equal(classifyChatFileKind('archive.zip'), 'file')
})

test('sha256Prefix keeps a copyable hash prefix', () => {
  assert.equal(sha256Prefix('abcdef1234567890deadbeef'), 'abcdef123456')
})

test('LAN Direct cards show channel, verified SHA-256, size, path, and actions', () => {
  const html = renderToStaticMarkup(
    <ChatFileAttachmentCard card={lanCard} language="zh" canRevealPath />,
  )

  assert.match(html, /data-chat-file-card/)
  assert.match(html, /clip\.mp4/)
  assert.match(html, /12\.4 MB/)
  assert.match(html, /局域网直连 · LAN P2P/)
  assert.match(html, /180ms/)
  assert.match(html, /已校验/)
  assert.match(html, /abcdef123456/)
  assert.match(html, /\/Users\/demo\/inbox\/clip\.mp4/)
  assert.match(html, /data-action="download"/)
  assert.match(html, /data-action="copy-path"/)
  assert.match(html, /data-action="open-folder"/)
  assert.match(html, /data-action="copy-sha256"/)
})

test('Cloud Relay cards show the relay badge and fallback reason', () => {
  const html = renderToStaticMarkup(
    <ChatFileAttachmentCard card={relayCard} language="zh" canRevealPath={false} />,
  )

  assert.match(html, /云端中转 · Cloud Relay/)
  assert.match(html, /1\.4s/)
  assert.match(html, /局域网直连不可用，改走对象存储中转。/)
  assert.doesNotMatch(html, /data-action="open-folder"/)
})

test('English channel labels stay aligned with the Chinese card copy', async () => {
  await changeLanguage('en')
  const html = renderToStaticMarkup(
    <ChatFileAttachmentList cards={[lanCard, relayCard]} language="en" canRevealPath={false} />,
  )
  assert.match(html, /LAN Direct · LAN P2P/)
  assert.match(html, /Cloud Relay/)
  assert.match(html, /Verified/)
  assert.match(html, /Download/)
  await changeLanguage('zh')
})

test('legacy chat attachments without new fields still render a file card', () => {
  const html = renderToStaticMarkup(
    <ChatMessageItem
      message={{
        id: 'msg-legacy',
        role: 'user',
        parts: [{ type: 'text', text: '旧附件' }],
        attachments: [{
          id: 'legacy-1',
          url: '/uploads/attachments/notes.txt',
          filename: 'notes.txt',
          contentType: 'text/plain',
        }],
      }}
    />,
  )

  assert.match(html, /notes\.txt/)
  assert.match(html, /data-chat-file-card/)
  assert.match(html, /data-action="download"/)
  assert.doesNotMatch(html, /局域网直连/)
  assert.doesNotMatch(html, /已校验/)
})

test('legacy image attachments keep the existing preview gallery', () => {
  const html = renderToStaticMarkup(
    <ChatMessageItem
      message={{
        id: 'msg-image',
        role: 'assistant',
        parts: [{ type: 'text', text: '截图' }],
        attachments: [{
          id: 'img-1',
          url: '/uploads/attachments/shot.png',
          filename: 'shot.png',
          contentType: 'image/png',
        }],
      }}
    />,
  )

  assert.match(html, /shot\.png/)
  assert.doesNotMatch(html, /data-chat-file-card/)
})

test('transfer_file tool results render LAN and relay cards', () => {
  const lanHtml = renderToStaticMarkup(
    <ToolCallGroup
      tools={[{
        id: 'tool-lan',
        name: 'transfer_file',
        args: JSON.stringify({ sourcePath: '/tmp/clip.mp4', targetPath: '/Users/demo/inbox/clip.mp4' }),
        result: JSON.stringify({
          ok: true,
          channel: 'lan_direct',
          targetPath: '/Users/demo/inbox/clip.mp4',
          sizeBytes: 13_002_342,
          sha256: 'abcdef1234567890deadbeef',
          durationMs: 180,
          transferId: 'xfer-lan',
        }),
        startedAt: '2026-12-29T00:00:00.000Z',
        finishedAt: '2026-12-29T00:00:01.000Z',
      }]}
    />,
  )
  assert.match(lanHtml, /局域网直连 · LAN P2P/)
  assert.match(lanHtml, /12\.4 MB/)
  assert.match(lanHtml, /已校验/)

  const relayHtml = renderToStaticMarkup(
    <ToolCallGroup
      tools={[{
        id: 'tool-relay',
        name: 'mcp.transfer_file',
        args: JSON.stringify({ targetPath: '/data/report.pdf' }),
        result: JSON.stringify({
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              channel: 'cloud_relay',
              fallbackReason: '涉及云端节点，改走对象存储中转。',
              targetPath: '/data/report.pdf',
              sizeBytes: 2048,
              sha256: 'feedface',
              durationMs: 900,
              transferId: 'xfer-relay',
            }),
          }],
        }),
        startedAt: '2026-12-29T00:00:00.000Z',
        finishedAt: '2026-12-29T00:00:02.000Z',
      }]}
    />,
  )
  assert.match(relayHtml, /云端中转 · Cloud Relay/)
  assert.match(relayHtml, /涉及云端节点，改走对象存储中转。/)
})

test('drive and chat.send tool payloads produce attachment cards', () => {
  const driveCards = parseChatFileToolCards({
    name: 'drive.upload_file',
    args: JSON.stringify({ localPath: '/tmp/app.ts' }),
    result: JSON.stringify({
      ok: true,
      fileId: 'file-1',
      name: 'app.ts',
      mimeType: 'text/plain',
      sizeBytes: 1200,
      sha256: 'aaaabbbbccccdddd',
    }),
  })
  assert.equal(driveCards[0]?.filename, 'app.ts')
  assert.equal(driveCards[0]?.kind, 'code')
  assert.equal(driveCards[0]?.sha256, 'aaaabbbbccccdddd')

  const downloadCards = parseChatFileToolCards({
    name: 'drive.download_file',
    args: JSON.stringify({ fileId: 'file-1', targetPath: '/Users/demo/app.ts' }),
    result: JSON.stringify({
      ok: true,
      fileId: 'file-1',
      name: 'app.ts',
      mimeType: 'text/plain',
      sizeBytes: 1200,
      sha256: 'aaaabbbbccccdddd',
      localPath: '/Users/demo/app.ts',
    }),
  })
  assert.equal(downloadCards[0]?.targetPath, '/Users/demo/app.ts')

  const chatCards = parseChatFileToolCards({
    name: 'chat.send',
    args: JSON.stringify({
      attachments: [{
        id: 'att-1',
        url: 'drive://file-1',
        filename: 'clip.mp4',
        kind: 'drive',
        driveFileId: 'file-1',
        sizeBytes: 13_002_342,
        sha256: 'abcdef1234567890deadbeef',
      }],
    }),
    result: JSON.stringify({ ok: true }),
  })
  assert.equal(chatCards[0]?.filename, 'clip.mp4')
  assert.equal(chatFileCardsFromAttachments([{
    id: 'legacy',
    url: '/uploads/a.bin',
    filename: 'a.bin',
  }])[0]?.filename, 'a.bin')
})

test('unrelated tools do not invent file cards', () => {
  assert.deepEqual(parseChatFileToolCards({
    name: 'Bash',
    args: JSON.stringify({ command: 'ls' }),
    result: 'ok',
  }), [])
})
