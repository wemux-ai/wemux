/**
 * [INPUT]: Chat file-card models, language, and optional desktop reveal callbacks.
 * [OUTPUT]: Adaptive file/video cards with SHA-256, channel badges, and shortcut actions.
 * [POS]: Shared chat presentation for message attachments and Bot transfer/Drive tool results.
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
 */

import { useState } from 'react'
import { Check, Copy, Download, File, FileCode2, FileVideo, FolderOpen, Image as ImageIcon } from 'lucide-react'
import { getCurrentLanguage, type Language } from '../../lib/i18n'
import { useTranslation } from '../../lib/i18n/react'
import { isDesktopNativeClient, revealNativePath } from '../../lib/native-client'
import { cn } from '../../lib/utils'
import {
  formatChatFileSize,
  formatChatTransferDuration,
  sha256Prefix,
  type ChatFileCardModel,
  type ChatFileKind,
} from './chat-file-attachment-model'

const copyText = async (value: string) => {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false
  }
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}

const fileKindIcon = (kind: ChatFileKind) => {
  if (kind === 'video') return FileVideo
  if (kind === 'image') return ImageIcon
  if (kind === 'code') return FileCode2
  return File
}

const fileKindLabel = (language: Language, kind: ChatFileKind) => {
  if (kind === 'video') return language === 'zh' ? '视频' : 'Video'
  if (kind === 'image') return language === 'zh' ? '图片' : 'Image'
  if (kind === 'code') return language === 'zh' ? '代码' : 'Code'
  return language === 'zh' ? '文件' : 'File'
}

export function ChatFileAttachmentCard({
  card,
  language = getCurrentLanguage(),
  canRevealPath = isDesktopNativeClient(),
}: {
  card: ChatFileCardModel
  language?: Language
  canRevealPath?: boolean
}) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState<'sha' | 'path' | null>(null)
  const Icon = fileKindIcon(card.kind)
  const sizeLabel = formatChatFileSize(card.sizeBytes)
  const durationLabel = formatChatTransferDuration(card.durationMs)
  const hashPrefix = sha256Prefix(card.sha256)
  const zh = language === 'zh'
  const lanLabel = zh ? '局域网直连 · LAN P2P' : t('chat.fileAttachment.lanDirect')
  const relayLabel = zh ? '云端中转 · Cloud Relay' : t('chat.fileAttachment.cloudRelay')

  const markCopied = (kind: 'sha' | 'path') => {
    setCopied(kind)
    window.setTimeout(() => setCopied((current) => (current === kind ? null : current)), 1200)
  }

  return (
    <article
      data-chat-file-card=""
      data-chat-file-kind={card.kind}
      data-chat-file-source={card.source}
      data-channel={card.channel ?? ''}
      className="flex w-full min-w-0 max-w-[28rem] flex-col gap-2 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-zinc-100 shadow-sm"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300">
          <Icon className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-medium text-zinc-100" title={card.filename}>{card.filename}</p>
          <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-zinc-500">
            <span>{fileKindLabel(language, card.kind)}</span>
            {sizeLabel ? <span data-chat-file-size="">{sizeLabel}</span> : null}
            {card.mimeType ? <span className="truncate">{card.mimeType}</span> : null}
          </p>
        </div>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {card.channel === 'lan_direct' ? (
          <span
            data-channel-badge="lan_direct"
            className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300"
          >
            {lanLabel}
            {durationLabel ? <span className="font-normal text-emerald-200/80">{durationLabel}</span> : null}
          </span>
        ) : null}
        {card.channel === 'cloud_relay' ? (
          <span
            data-channel-badge="cloud_relay"
            title={card.fallbackReason}
            className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300"
          >
            {relayLabel}
            {durationLabel ? <span className="font-normal text-sky-200/80">{durationLabel}</span> : null}
          </span>
        ) : null}
        {card.sha256 ? (
          <button
            type="button"
            data-sha256-verified=""
            data-action="copy-sha256"
            title={card.sha256}
            className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-300 hover:border-zinc-600"
            onClick={() => {
              void copyText(card.sha256 ?? '').then((ok) => {
                if (ok) markCopied('sha')
              })
            }}
          >
            <Check className="h-3 w-3 text-emerald-300" />
            <span>{zh ? '已校验' : t('chat.fileAttachment.verified')}</span>
            <span className="font-mono text-zinc-400">{hashPrefix}</span>
            {copied === 'sha' ? <span>{zh ? '已复制' : t('chat.fileAttachment.copied')}</span> : <Copy className="h-3 w-3 text-zinc-500" />}
          </button>
        ) : null}
      </div>

      {card.channel === 'cloud_relay' && card.fallbackReason ? (
        <p data-fallback-reason="" className="text-[10px] leading-4 text-zinc-500">
          {card.fallbackReason}
        </p>
      ) : null}

      {card.targetPath ? (
        <p data-target-path="" className="truncate font-mono text-[10px] text-zinc-400" title={card.targetPath}>
          {card.targetPath}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        {card.downloadUrl ? (
          <a
            data-action="download"
            href={card.downloadUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 text-[10px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
          >
            <Download className="h-3 w-3" />
            {zh ? '下载' : t('chat.fileAttachment.download')}
          </a>
        ) : null}
        {card.targetPath ? (
          <button
            type="button"
            data-action="copy-path"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 text-[10px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
            onClick={() => {
              void copyText(card.targetPath ?? '').then((ok) => {
                if (ok) markCopied('path')
              })
            }}
          >
            <Copy className="h-3 w-3" />
            {copied === 'path' ? (zh ? '已复制路径' : t('chat.fileAttachment.pathCopied')) : (zh ? '复制路径' : t('chat.fileAttachment.copyPath'))}
          </button>
        ) : null}
        {canRevealPath && card.targetPath ? (
          <button
            type="button"
            data-action="open-folder"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 text-[10px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
            onClick={() => {
              void revealNativePath(card.targetPath ?? '')
            }}
          >
            <FolderOpen className="h-3 w-3" />
            {zh ? '打开所在目录' : t('chat.fileAttachment.openFolder')}
          </button>
        ) : null}
      </div>
    </article>
  )
}

export function ChatFileAttachmentList({
  cards,
  className,
  language,
  canRevealPath,
}: {
  cards: ChatFileCardModel[]
  className?: string
  language?: Language
  canRevealPath?: boolean
}) {
  if (cards.length === 0) {
    return null
  }

  return (
    <div className={cn('flex flex-col gap-2', className)} data-chat-file-card-list="">
      {cards.map((card) => (
        <ChatFileAttachmentCard
          key={card.id}
          card={card}
          language={language}
          canRevealPath={canRevealPath}
        />
      ))}
    </div>
  )
}

export function ChatFileTransferToolResult({
  cards,
}: {
  cards: ChatFileCardModel[]
}) {
  if (cards.length === 0) {
    return null
  }

  return (
    <div className="mt-2" data-chat-file-tool-result="">
      <ChatFileAttachmentList cards={cards} />
    </div>
  )
}
