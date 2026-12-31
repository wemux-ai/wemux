// [INPUT]: R2 桌面端 downloads.json 与构建时 fallback manifest
// [OUTPUT]: 消费级桌面端下载页：单一主 CTA、平台卡片、折叠校验信息与内联品牌标识
// [POS]: 商业桌面端分发入口；R2 是唯一当前发布源
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { useEffect, useMemo, useState, type ReactNode } from 'react'

import { useTranslation } from '../../lib/i18n/react'
import type { Language } from '../../lib/i18n'
import { BrandLogo } from '../brand-logo'
import { LanguageSwitcher } from '../language-switcher'
import { SupportEmailText } from '../marketing/marketing-page-layout'
import {
  detectArch,
  detectMacArchSync,
  detectOS,
  loadLiveDownloadsManifest,
  parsePlatforms,
  resolveDownloadsManifest,
  resolvePrimaryDownload,
  type DetectedArch,
  type DetectedOS,
  type DesktopDownloadsManifest,
  type R2DownloadFile,
  type R2DownloadsManifest,
} from './download-manifest'

export type { DesktopDownloadsManifest, R2DownloadFile, R2DownloadsManifest } from './download-manifest'

const loginPath = '/login'

const formatSize = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

const headerNav = [
  { href: '/', label: '首页', labelEn: 'Home' },
  { href: '/#agents', label: 'Bot', labelEn: 'Bots' },
  { href: '/pricing', label: '定价', labelEn: 'Pricing' },
  { href: '/faq', label: '常见问题', labelEn: 'FAQ' },
  { href: '/docs/en/docs', label: '文档', labelEn: 'Docs' },
]

function AppleIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="currentColor" viewBox="0 0 24 24">
      <path d="M16.37 12.63c.03 3.03 2.66 4.04 2.69 4.05-.02.07-.42 1.44-1.38 2.85-.83 1.22-1.7 2.43-3.06 2.46-1.34.03-1.77-.79-3.3-.79-1.53 0-2.01.77-3.27.82-1.31.05-2.31-1.32-3.15-2.53-1.72-2.49-3.03-7.03-1.27-10.1.87-1.52 2.43-2.48 4.12-2.51 1.29-.02 2.5.87 3.3.87.79 0 2.28-1.07 3.84-.91.65.03 2.49.26 3.67 1.98-.1.06-2.19 1.28-2.19 3.81ZM14.7 5.5c.7-.85 1.17-2.03 1.04-3.2-1.01.04-2.23.67-2.95 1.52-.65.75-1.22 1.95-1.07 3.1 1.12.09 2.28-.57 2.98-1.42Z" />
    </svg>
  )
}

function WindowsIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="currentColor" viewBox="0 0 24 24">
      <path d="M3 5.4 10.4 4.3v7.2H3V5.4Zm8.2-1.3L21 2.7v8.8h-9.8V4.1ZM3 12.5h7.4v7.2L3 18.6v-6.1Zm8.2 0H21v8.8l-9.8-1.4v-7.4Z" />
    </svg>
  )
}

function WebIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" stroke="currentColor" strokeWidth="1.7" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="8.25" />
      <path d="M3.75 12h16.5M12 3.75c2.4 2.4 3.6 5.1 3.6 8.25s-1.2 5.85-3.6 8.25c-2.4-2.4-3.6-5.1-3.6-8.25s1.2-5.85 3.6-8.25Z" />
    </svg>
  )
}

function DownloadHeader({ language }: { language: Language }) {
  return (
    <header className="fixed inset-x-0 top-0 z-40 border-b border-white/[0.07] bg-black/[0.88] backdrop-blur-xl">
      <div className="mx-auto flex h-11 max-w-[1440px] items-center justify-between px-4 sm:px-6">
        <div className="flex items-center gap-8">
          <a className="text-[11px] font-black uppercase tracking-[0.18em] text-white" href="/">
            Wemux
          </a>
          <nav className="hidden items-center gap-7 lg:flex">
            {headerNav.map((item) => (
              <a
                key={item.href}
                className="text-[10px] uppercase tracking-[0.18em] text-zinc-400 transition hover:text-white"
                href={item.href}
              >
                {language === 'zh' ? item.label : item.labelEn}
              </a>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-3">
          <LanguageSwitcher />
          <a
            className="rounded-lg bg-white px-4 py-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-black transition hover:bg-zinc-200"
            href={loginPath}
          >
            {language === 'zh' ? '开始使用' : 'Get Started'}
          </a>
        </div>
      </div>
    </header>
  )
}

function primaryCtaLabel(language: Language, os: DetectedOS, arch: DetectedArch | null) {
  if (os === 'windows') return language === 'zh' ? '下载 Windows 版' : 'Download for Windows'
  if (os === 'macos' && arch === 'x64') return language === 'zh' ? '下载 Intel Mac 版' : 'Download for Intel Mac'
  return language === 'zh' ? '下载 macOS 版' : 'Download for macOS'
}

function PrimaryOsIcon({ os, className }: { os: DetectedOS; className?: string }) {
  if (os === 'windows') return <WindowsIcon className={className} />
  return <AppleIcon className={className} />
}

function PlatformCard({
  badge,
  children,
  highlighted,
  icon,
  subtitle,
  title,
}: {
  badge?: string
  children: ReactNode
  highlighted: boolean
  icon: ReactNode
  subtitle: string
  title: string
}) {
  return (
    <article
      className={`relative flex h-full flex-col rounded-2xl border bg-black/40 p-6 ${
        highlighted ? 'border-white/25 shadow-[0_0_0_1px_rgba(255,255,255,0.08)]' : 'border-white/[0.08]'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex size-11 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white">
          {icon}
        </div>
        {badge ? (
          <span className="rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] text-zinc-300">
            {badge}
          </span>
        ) : null}
      </div>
      <h3 className="mt-5 text-xl font-medium tracking-[-0.03em] text-white">{title}</h3>
      <p className="mt-2 text-sm leading-6 text-zinc-400">{subtitle}</p>
      <div className="mt-6 flex flex-1 flex-col justify-end">{children}</div>
    </article>
  )
}

function ChecksumDrawer({
  language,
  manifest,
}: {
  language: Language
  manifest: R2DownloadsManifest
}) {
  return (
    <details className="group mx-auto w-full max-w-3xl rounded-2xl border border-white/[0.08] bg-black/30 px-5 py-4">
      <summary className="cursor-pointer list-none text-sm text-zinc-400 transition hover:text-white [&::-webkit-details-marker]:hidden">
        <span className="flex items-center justify-between gap-4">
          <span>
            {language === 'zh' ? '查看所有安装包与 SHA-512 校验信息' : 'View all installers & SHA-512 checksums'}
          </span>
          <span className="font-mono text-[11px] text-zinc-500">v{manifest.version}</span>
        </span>
      </summary>
      <div className="mt-4 space-y-4 border-t border-white/[0.07] pt-4">
        {manifest.files.map((file) => (
          <div key={file.name}>
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
              <a
                className="truncate font-mono text-xs text-zinc-200 transition hover:text-white"
                href={`https://downloads.wemux.ai/desktop/${encodeURIComponent(file.name)}`}
                rel="noopener noreferrer"
              >
                {file.name}
              </a>
              <span className="shrink-0 font-mono text-[11px] text-zinc-500">{formatSize(file.size)}</span>
            </div>
            <p className="mt-1 break-all font-mono text-[10px] leading-5 text-zinc-500">{file.sha512}</p>
          </div>
        ))}
      </div>
    </details>
  )
}

export function DownloadPage({ manifest: fallbackManifest }: { manifest: DesktopDownloadsManifest }) {
  const { language } = useTranslation()
  const [manifest, setManifest] = useState<R2DownloadsManifest>(fallbackManifest)
  const [currentOS, setCurrentOS] = useState<DetectedOS>('other')
  const [currentArch, setCurrentArch] = useState<DetectedArch | null>(null)

  useEffect(() => {
    let cancelled = false
    loadLiveDownloadsManifest().then((liveManifest) => {
      if (cancelled) return
      const next = resolveDownloadsManifest(fallbackManifest, liveManifest)
      setManifest(next.manifest)
    })
    return () => { cancelled = true }
  }, [fallbackManifest])

  useEffect(() => {
    let cancelled = false
    const os = detectOS()
    setCurrentOS(os)
    if (os === 'macos') setCurrentArch(detectMacArchSync())
    detectArch().then((arch) => {
      if (!cancelled) setCurrentArch(arch)
    })
    return () => { cancelled = true }
  }, [])

  const platforms = useMemo(() => parsePlatforms(manifest, currentArch, currentOS), [currentArch, currentOS, manifest])
  const macArm = platforms.find((platform) => platform.id === 'macos-arm64')
  const macIntel = platforms.find((platform) => platform.id === 'macos-x64')
  const windows = platforms.find((platform) => platform.id === 'windows-x64')
  const primary = resolvePrimaryDownload(platforms, currentOS, currentArch)
  const yourDevice = language === 'zh' ? '当前设备' : 'Your device'

  return (
    <main className="min-h-screen overflow-hidden bg-[#0a0a0a] font-sans text-zinc-100 selection:bg-white/40">
      <DownloadHeader language={language} />
      <div aria-hidden="true" className="h-11" />

      <section className="relative mx-auto max-w-[1440px] px-4 pb-16 pt-20 text-center sm:px-6 sm:pt-28">
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[420px] bg-[radial-gradient(ellipse_60%_50%_at_50%_0%,rgba(255,255,255,0.06),transparent)]" />
        <div className="relative mx-auto max-w-3xl">
          <h1 className="text-balance text-5xl font-medium leading-[1.05] tracking-[-0.065em] text-white sm:text-6xl">
            {language === 'zh' ? '下载 Wemux' : 'Download Wemux'}
          </h1>
          <p className="mx-auto mt-6 max-w-3xl text-balance text-lg leading-8 text-zinc-300">
            {language === 'zh'
              ? '把任务、Bot 和工作区放进一个桌面窗口。也可以直接打开网页版，马上开始。'
              : 'Keep tasks, Bots, and workspaces in one desktop window. Or open the web app and start immediately.'}
          </p>
          <div className="mt-10 flex flex-col items-center justify-center gap-4 sm:flex-row">
            {primary ? (
              <a
                className="inline-flex items-center gap-2.5 rounded-full bg-white px-6 py-3 text-sm font-semibold text-black transition hover:bg-zinc-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                href={primary.url}
                rel="noopener noreferrer"
              >
                <PrimaryOsIcon className="size-4" os={currentOS === 'windows' ? 'windows' : 'macos'} />
                {primaryCtaLabel(language, currentOS, currentArch)}
              </a>
            ) : null}
            <a
              className="inline-flex items-center gap-2 text-sm font-medium text-zinc-300 transition hover:text-white"
              href={loginPath}
            >
              {language === 'zh' ? '直接打开网页版' : 'Open Web App'}
            </a>
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-4 pb-16 sm:px-6" id="downloads">
        <div className="grid gap-4 md:grid-cols-3">
          {macArm ? (
            <PlatformCard
              badge={currentOS === 'macos' ? yourDevice : undefined}
              highlighted={currentOS === 'macos'}
              icon={<AppleIcon className="size-6" />}
              subtitle={language === 'zh' ? '支持 macOS 13+' : 'Requires macOS 13+'}
              title="macOS"
            >
              <a
                className="inline-flex w-full items-center justify-center rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black transition hover:bg-zinc-100"
                href={macArm.url}
                rel="noopener noreferrer"
              >
                {language === 'zh' ? '下载 Apple Silicon 版 (M1–M4)' : 'Download for Apple Silicon (M1–M4)'}
              </a>
              {macIntel ? (
                <a
                  className="mt-3 text-center text-sm text-zinc-500 underline-offset-4 transition hover:text-white hover:underline"
                  href={macIntel.url}
                  rel="noopener noreferrer"
                >
                  {language === 'zh' ? 'Intel Mac 版本（x64）' : 'Intel Mac (x64)'}
                </a>
              ) : null}
            </PlatformCard>
          ) : null}

          {windows ? (
            <PlatformCard
              badge={currentOS === 'windows' ? yourDevice : undefined}
              highlighted={currentOS === 'windows'}
              icon={<WindowsIcon className="size-6" />}
              subtitle={language === 'zh' ? 'Windows 10/11 64 位' : 'Windows 10/11 (64-bit)'}
              title="Windows"
            >
              <a
                className="inline-flex w-full items-center justify-center rounded-full bg-white px-5 py-2.5 text-sm font-semibold text-black transition hover:bg-zinc-100"
                href={windows.url}
                rel="noopener noreferrer"
              >
                {language === 'zh' ? '下载 Windows 安装包' : 'Download for Windows'}
              </a>
            </PlatformCard>
          ) : null}

          <PlatformCard
            highlighted={false}
            icon={<WebIcon className="size-6" />}
            subtitle={language === 'zh' ? '无需安装，打开浏览器即用' : 'No install needed — start right in your browser'}
            title={language === 'zh' ? '网页版' : 'Web'}
          >
            <a
              className="inline-flex w-full items-center justify-center rounded-full border border-white/[0.14] px-5 py-2.5 text-sm font-medium text-zinc-200 transition hover:border-white/30 hover:text-white"
              href={loginPath}
            >
              {language === 'zh' ? '直接打开网页版' : 'Open Web App'}
            </a>
          </PlatformCard>
        </div>
      </section>

      <section className="mx-auto w-full max-w-6xl px-4 pb-10 sm:px-6">
        <ChecksumDrawer language={language} manifest={manifest} />
      </section>

      <section className="mx-auto w-full max-w-3xl px-4 pb-20 sm:px-6">
        <div className="space-y-3 text-sm leading-7 text-zinc-500">
          <p>
            {language === 'zh'
              ? 'macOS 安装包已使用 Developer ID 签名并完成 Apple 公证，可直接安装打开。'
              : 'macOS installers are signed with Developer ID and notarized by Apple, so they open directly.'}
          </p>
          <p>
            {language === 'zh'
              ? 'Windows 目前使用未签名安装包；如果系统弹出 SmartScreen 提示，请选择「更多信息」，然后点击「仍要运行」。'
              : 'Windows currently uses an unsigned installer; if SmartScreen prompts, choose "More info" and then "Run anyway".'}
          </p>
        </div>
      </section>

      <footer className="border-t border-white/[0.07] bg-[#060607] px-4 py-12 sm:px-6 sm:py-16">
        <div className="mx-auto flex max-w-[1368px] flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <BrandLogo className="h-8 w-8 shrink-0" />
            <span className="text-lg font-semibold tracking-[-0.04em] text-white">Wemux</span>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-zinc-500">
            <a className="transition-colors hover:text-white" href="/">{language === 'zh' ? '首页' : 'Home'}</a>
            <a className="transition-colors hover:text-white" href="/pricing">{language === 'zh' ? '定价' : 'Pricing'}</a>
            <a className="transition-colors hover:text-white" href="/faq">{language === 'zh' ? '常见问题' : 'FAQ'}</a>
            <a className="transition-colors hover:text-white" href="https://github.com/wemux-ai/wemux" rel="noreferrer" target="_blank">GitHub</a>
            <a className="transition-colors hover:text-white" href={loginPath}>{language === 'zh' ? '登录' : 'Sign in'}</a>
          </div>
          <SupportEmailText className="text-sm text-zinc-500" />
        </div>
        <div className="mx-auto mt-8 flex max-w-[1368px] flex-col gap-3 border-t border-white/[0.07] pt-5 font-mono text-[10px] tracking-[0.12em] text-zinc-600 sm:flex-row sm:items-center sm:justify-between">
          <span>{language === 'zh' ? 'AI 原生组织操作系统' : 'AI-native organization OS'}</span>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <a className="transition-colors hover:text-zinc-300" href="/privacy">{language === 'zh' ? '隐私政策' : 'Privacy'}</a>
            <a className="transition-colors hover:text-zinc-300" href="/terms">{language === 'zh' ? '服务条款' : 'Terms'}</a>
            <span>
              {language === 'zh' ? '构建者' : 'Built by'}{' '}
              <a className="transition-colors hover:text-zinc-300" href="https://zijiekyro.com" rel="author" target="_blank">Zijie Kyro</a>
            </span>
          </div>
        </div>
      </footer>
    </main>
  )
}
