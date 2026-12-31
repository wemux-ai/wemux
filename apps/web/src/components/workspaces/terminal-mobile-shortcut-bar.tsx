// [INPUT]: Terminal input sender, clipboard reader, and mobile/narrow-screen visibility state.
// [OUTPUT]: Reusable touch-friendly terminal shortcut key bar plus exported key sequences and action submit helper.
// [POS]: Workspace terminal mobile control surface; sends raw terminal sequences through the existing panel input path.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { ClipboardPaste } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslation } from '../../lib/i18n/react'
import { cn } from '../../lib/utils'

const tr = (language: string, zh: string, en: string) => language === 'zh' ? zh : en

export type TerminalMobileShortcutAction =
  | 'ctrl-c'
  | 'tab'
  | 'escape'
  | 'arrow-up'
  | 'arrow-down'
  | 'arrow-left'
  | 'arrow-right'
  | 'paste'

export type TerminalMobileShortcutKeyDefinition = {
  action: Exclude<TerminalMobileShortcutAction, 'paste'>
  sequence: string
  labelZh: string
  labelEn: string
  ariaLabelZh: string
  ariaLabelEn: string
}

export const TERMINAL_MOBILE_SHORTCUT_SEQUENCES = {
  'ctrl-c': '\x03',
  tab: '\t',
  escape: '\x1b',
  'arrow-up': '\x1b[A',
  'arrow-down': '\x1b[B',
  'arrow-left': '\x1b[D',
  'arrow-right': '\x1b[C',
} as const

export const TERMINAL_MOBILE_SHORTCUT_KEYS: TerminalMobileShortcutKeyDefinition[] = [
  {
    action: 'ctrl-c',
    sequence: TERMINAL_MOBILE_SHORTCUT_SEQUENCES['ctrl-c'],
    labelZh: 'Ctrl+C',
    labelEn: 'Ctrl+C',
    ariaLabelZh: '发送 Ctrl+C 中断信号',
    ariaLabelEn: 'Send Ctrl+C interrupt',
  },
  {
    action: 'tab',
    sequence: TERMINAL_MOBILE_SHORTCUT_SEQUENCES.tab,
    labelZh: 'Tab',
    labelEn: 'Tab',
    ariaLabelZh: '发送 Tab',
    ariaLabelEn: 'Send Tab',
  },
  {
    action: 'escape',
    sequence: TERMINAL_MOBILE_SHORTCUT_SEQUENCES.escape,
    labelZh: 'Esc',
    labelEn: 'Esc',
    ariaLabelZh: '发送 Esc',
    ariaLabelEn: 'Send Esc',
  },
  {
    action: 'arrow-up',
    sequence: TERMINAL_MOBILE_SHORTCUT_SEQUENCES['arrow-up'],
    labelZh: '↑',
    labelEn: '↑',
    ariaLabelZh: '向上',
    ariaLabelEn: 'Arrow up',
  },
  {
    action: 'arrow-down',
    sequence: TERMINAL_MOBILE_SHORTCUT_SEQUENCES['arrow-down'],
    labelZh: '↓',
    labelEn: '↓',
    ariaLabelZh: '向下',
    ariaLabelEn: 'Arrow down',
  },
  {
    action: 'arrow-left',
    sequence: TERMINAL_MOBILE_SHORTCUT_SEQUENCES['arrow-left'],
    labelZh: '←',
    labelEn: '←',
    ariaLabelZh: '向左',
    ariaLabelEn: 'Arrow left',
  },
  {
    action: 'arrow-right',
    sequence: TERMINAL_MOBILE_SHORTCUT_SEQUENCES['arrow-right'],
    labelZh: '→',
    labelEn: '→',
    ariaLabelZh: '向右',
    ariaLabelEn: 'Arrow right',
  },
]

export const resolveTerminalMobileShortcutSequence = (
  action: Exclude<TerminalMobileShortcutAction, 'paste'>,
): string => TERMINAL_MOBILE_SHORTCUT_SEQUENCES[action]

const readClipboardText = async (): Promise<string> => {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
    throw new Error('clipboard unavailable')
  }
  return navigator.clipboard.readText()
}

export const submitTerminalMobileShortcut = async (params: {
  action: TerminalMobileShortcutAction
  sendInput: (input: string) => boolean | void
  readClipboardText?: () => Promise<string>
  onClipboardEmpty?: () => void
  onClipboardError?: (error: unknown) => void
}): Promise<boolean> => {
  if (params.action === 'paste') {
    try {
      const clipboardText = await (params.readClipboardText ?? readClipboardText)()
      if (!clipboardText) {
        params.onClipboardEmpty?.()
        return false
      }
      return params.sendInput(clipboardText) !== false
    } catch (error) {
      params.onClipboardError?.(error)
      return false
    }
  }

  const sequence = resolveTerminalMobileShortcutSequence(params.action)
  return params.sendInput(sequence) !== false
}

export function TerminalMobileShortcutBar({
  isMobile = false,
  className,
  onSendInput,
  onFocusTerminal,
}: {
  isMobile?: boolean
  className?: string
  onSendInput: (input: string) => boolean | void
  onFocusTerminal?: () => void
}) {
  const { language } = useTranslation()

  const runAction = async (action: TerminalMobileShortcutAction) => {
    const sent = await submitTerminalMobileShortcut({
      action,
      sendInput: onSendInput,
      onClipboardEmpty: () => {
        toast.error(tr(language, '剪贴板为空，未粘贴任何内容。', 'Clipboard is empty; nothing was pasted.'))
      },
      onClipboardError: () => {
        toast.error(tr(language, '无法读取剪贴板，请手动粘贴或允许剪贴板访问。', 'Unable to read the clipboard. Paste manually or allow clipboard access.'))
      },
    })
    if (sent) {
      onFocusTerminal?.()
    }
  }

  return (
    <div
      data-testid="terminal-mobile-shortcut-bar"
      className={cn(
        'flex shrink-0 items-center gap-1 overflow-x-auto border-t border-zinc-800 bg-[#09090b] px-1.5 py-1.5',
        !isMobile && 'md:hidden',
        className,
      )}
    >
      {TERMINAL_MOBILE_SHORTCUT_KEYS.map((key) => (
        <button
          key={key.action}
          type="button"
          data-testid={`terminal-mobile-shortcut-${key.action}`}
          aria-label={tr(language, key.ariaLabelZh, key.ariaLabelEn)}
          title={tr(language, key.ariaLabelZh, key.ariaLabelEn)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => { void runAction(key.action) }}
          className="inline-flex h-10 min-w-10 shrink-0 touch-manipulation select-none items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-sm font-medium text-zinc-200 transition-colors active:bg-zinc-700"
        >
          {tr(language, key.labelZh, key.labelEn)}
        </button>
      ))}
      <button
        type="button"
        data-testid="terminal-mobile-shortcut-paste"
        aria-label={tr(language, '从剪贴板粘贴', 'Paste from clipboard')}
        title={tr(language, '从剪贴板粘贴', 'Paste from clipboard')}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => { void runAction('paste') }}
        className="inline-flex h-10 shrink-0 touch-manipulation select-none items-center justify-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 text-sm font-medium text-zinc-200 transition-colors active:bg-zinc-700"
      >
        <ClipboardPaste className="h-4 w-4" />
        {tr(language, '粘贴', 'Paste')}
      </button>
    </div>
  )
}
