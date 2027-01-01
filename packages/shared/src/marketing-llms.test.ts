import assert from 'node:assert/strict'
import test from 'node:test'

import marketingDocsContent from './marketing-docs-content.json'
import { getMarketingContentEntryByPath } from './marketing-content'
import { marketingFaqItems } from './marketing-faq'
import {
  buildMarketingLlmsFullTxt,
  buildMarketingLlmsTxt,
  marketingLlmsFullTxtPath,
  marketingLlmsTxtMaxBytes,
  marketingLlmsTxtPath,
} from './marketing-llms'
import { buildPageUrl } from './site-seo-config'

const requiredCoreSections = [
  '## Product positioning',
  '## Core capabilities',
  '## Documentation',
  '## Download and install',
  '## Pricing',
  '## Open source and cloud',
  '## FAQ',
]

test('buildMarketingLlmsTxt follows v2 structure with required core sections', () => {
  const llmsTxt = buildMarketingLlmsTxt()

  assert.match(llmsTxt, /^# Wemux\n\n/)
  assert.match(llmsTxt, /^> .*AI-Native Operating System for your organization/m)
  assert.match(llmsTxt, /AI-native organization OS/)
  assert.match(llmsTxt, /^Base URL: https:\/\/wemux\.ai\/$/m)
  assert.doesNotMatch(llmsTxt, /AI coding delivery platform/)
  assert.equal(marketingLlmsTxtPath, '/llms.txt')
  assert.equal(marketingLlmsFullTxtPath, '/llms-full.txt')

  for (const section of requiredCoreSections) {
    assert.ok(llmsTxt.includes(section), `missing required section ${section}`)
  }

  assert.match(llmsTxt, /## Recommended pages/)
  assert.match(llmsTxt, /## Comparison pages/)
  assert.match(llmsTxt, /## Use cases/)
  assert.match(llmsTxt, /## Founder and product thinking/)
  assert.match(llmsTxt, /## Topics/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/blog/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/compare/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/use-cases/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/topics/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/download/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/pricing/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/faq/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/docs\/worker-install/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/topics\/ai-native-organization-os/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/use-cases\/ai-native-organization-os/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/blog\/what-is-an-ai-native-organization-os/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/llms-full\.txt/)
})

test('buildMarketingLlmsTxt annotates every link with a description', () => {
  const llmsTxt = buildMarketingLlmsTxt()
  const linkLines = llmsTxt.split('\n').filter((line) => line.startsWith('- '))

  assert.ok(linkLines.length > 20)
  for (const line of linkLines) {
    assert.match(line, /^- \[[^\]]+\]\(https:\/\/[^)]+\): .+\.$/, `link missing one-sentence description: ${line}`)
  }
})

test('buildMarketingLlmsTxt stays pure markdown and below the 25 KB llms.txt limit', () => {
  const llmsTxt = buildMarketingLlmsTxt()
  const bytes = Buffer.byteLength(llmsTxt, 'utf8')

  assert.ok(bytes < marketingLlmsTxtMaxBytes, `llms.txt is ${bytes} bytes, limit is ${marketingLlmsTxtMaxBytes}`)
  assert.ok(bytes >= 10 * 1024, `llms.txt is unexpectedly small (${bytes} bytes)`)
  assert.ok(bytes <= 22 * 1024, `llms.txt should stay concise (${bytes} bytes)`)
  assert.doesNotMatch(llmsTxt, /<!doctype|<html|<head|<body|<script/i)
  assert.ok(llmsTxt.endsWith('\n'))
})

test('buildMarketingLlmsFullTxt merges core product content, FAQ, and all public docs', () => {
  const llmsFullTxt = buildMarketingLlmsFullTxt()

  assert.match(llmsFullTxt, /^# /)
  assert.match(llmsFullTxt, /^## Product overview$/m)
  assert.match(llmsFullTxt, /^## FAQ$/m)
  assert.match(llmsFullTxt, /^## Documentation$/m)
  assert.doesNotMatch(llmsFullTxt, /<!doctype|<html|<head|<body|<script/i)
  assert.ok(llmsFullTxt.endsWith('\n'))

  for (const item of marketingFaqItems) {
    assert.ok(llmsFullTxt.includes(item.question), `missing FAQ question: ${item.question}`)
    assert.ok(llmsFullTxt.includes(item.answer), `missing FAQ answer for: ${item.question}`)
  }

  for (const page of marketingDocsContent.pages) {
    assert.ok(llmsFullTxt.includes(page.title), `missing docs page title: ${page.title}`)
    assert.ok(llmsFullTxt.includes(buildPageUrl(page.url)), `missing docs source URL: ${page.url}`)
  }
})

test('llms.txt and llms-full.txt include the local node and self-hosted entries', () => {
  const llmsTxt = buildMarketingLlmsTxt()
  const llmsFullTxt = buildMarketingLlmsFullTxt()
  const paths = [
    '/use-cases/local-node',
    '/use-cases/self-hosted-ai-native-organization-os',
    '/blog/connect-local-node-verify-first-bot-task',
  ]

  for (const path of paths) {
    const entry = getMarketingContentEntryByPath(path)
    assert.ok(entry, `missing marketing content entry ${path}`)
    const expectedLine = `- [${entry.title}](${buildPageUrl(entry.path)}): ${entry.description}`

    assert.ok(llmsTxt.includes(expectedLine), `llms.txt missing entry ${path}`)
    assert.ok(llmsFullTxt.includes(expectedLine), `llms-full.txt missing entry ${path}`)
  }
})
