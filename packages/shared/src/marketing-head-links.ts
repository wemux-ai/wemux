// [INPUT]: 当前营销页面路径
// [OUTPUT]: <head> 发现链接对象/HTML（describedby + alternate markdown）
// [POS]: AI Discovery 头部元数据契约（web buildMarketingHead 与私有 SSR 共用）
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

import { buildMarketingMarkdownAlternateLink } from './marketing-markdown'
import { marketingLlmsTxtPath, marketingMarkdownContentType } from './marketing-llms'

export type MarketingDiscoveryHeadLink = {
  href: string
  rel: 'alternate' | 'describedby'
  type: string
}

export const marketingLlmsDescribeLink: MarketingDiscoveryHeadLink = {
  href: marketingLlmsTxtPath,
  rel: 'describedby',
  type: 'text/markdown',
}

export const marketingLlmsDescribeLinkTag =
  `<link rel="describedby" href="${marketingLlmsTxtPath}" type="text/markdown" />`

export function buildMarketingLlmsHeadLinks(): MarketingDiscoveryHeadLink[] {
  return [{ ...marketingLlmsDescribeLink }]
}

export function buildMarketingDiscoveryHeadLinks(sourcePath: string): MarketingDiscoveryHeadLink[] {
  const links: MarketingDiscoveryHeadLink[] = buildMarketingLlmsHeadLinks()
  const alternate = buildMarketingMarkdownAlternateLink(sourcePath)
  if (alternate) {
    links.push(alternate)
  }
  return links
}

export function buildMarketingDiscoveryHeadLinkTags(sourcePath: string) {
  return buildMarketingDiscoveryHeadLinks(sourcePath)
    .map((link) => `<link rel="${link.rel}" href="${link.href}" type="${link.type}" />`)
    .join('\n')
}
