import assert from 'node:assert/strict'
import test from 'node:test'
import { buildMarketingLlmsTxt } from './marketing-llms'

test('buildMarketingLlmsTxt uses the AI-native organization positioning and lists core hubs', () => {
  const llmsTxt = buildMarketingLlmsTxt()

  assert.match(llmsTxt, /^# wemux\n/m)
  assert.match(llmsTxt, /AI-Native Operating System for your organization/)
  assert.doesNotMatch(llmsTxt, /AI coding delivery platform/)
  assert.match(llmsTxt, /## Product and docs/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/blog/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/compare/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/use-cases/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/topics/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/download/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/docs\/worker-install/)
  assert.match(llmsTxt, /## Comparison pages/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/compare\/best-cursor-alternative-for-teams/)
  assert.match(llmsTxt, /## Topics/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/topics\/ai-native-organization-os/)
})

test('buildMarketingLlmsTxt links the three new AI-native organization pages', () => {
  const llmsTxt = buildMarketingLlmsTxt()

  assert.match(llmsTxt, /https:\/\/wemux\.ai\/use-cases\/ai-native-organization-os/)
  assert.match(llmsTxt, /https:\/\/wemux\.ai\/blog\/what-is-an-ai-native-organization-os/)
})
