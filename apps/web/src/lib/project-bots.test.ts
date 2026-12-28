import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readCustomAgentConfig, writeCustomAgentConfig } from '@shared/custom-agent'
import type { AgentRecord } from '@shared/types'
import { buildProjectBotMembershipConfig, resolveProjectBotCatalog } from './project-bots'

const agent = (overrides: Partial<AgentRecord> & { projectIds?: string[]; role?: string } = {}): AgentRecord => {
  const { projectIds = [], role = 'Engineer', ...rest } = overrides
  return {
    id: rest.id ?? 'bot-1',
    name: rest.name ?? 'Builder',
    type: rest.type ?? 'custom',
    status: rest.status ?? 'offline',
    endpoint: rest.endpoint ?? null,
    ownerUserId: rest.ownerUserId ?? 'user-1',
    config: rest.config ?? writeCustomAgentConfig({}, { role, projectIds }),
    createdAt: rest.createdAt ?? '2026-01-01T00:00:00.000Z',
    updatedAt: rest.updatedAt ?? '2026-01-01T00:00:00.000Z',
    lastHeartbeatAt: rest.lastHeartbeatAt ?? null,
    workDir: rest.workDir ?? '/tmp/wemux/agents/bot-1/workdir',
    workDirStatus: rest.workDirStatus ?? 'ready',
  }
}

test('project Bot catalog keeps CEO Bot at org level and projects share existing Bot records', () => {
  const ceo = agent({ id: 'ceo', name: 'CEO Bot', config: writeCustomAgentConfig({}, { role: 'CEO Bot', isPrimary: true }) })
  const member = agent({ id: 'member', name: 'Project Builder', projectIds: ['project-1'] })
  const available = agent({ id: 'available', name: 'Reviewer' })
  const catalog = resolveProjectBotCatalog({
    agents: [ceo, member, available],
    projectId: 'project-1',
  })
  assert.equal(catalog.primaryBotId, 'ceo')
  assert.deepEqual(catalog.memberBots.map((item) => item.id), ['member'])
  assert.deepEqual(catalog.availableBots.map((item) => item.id), ['available'])
})

test('project Bot membership update preserves existing Agent config fields', () => {
  const original = agent({
    id: 'member',
    config: writeCustomAgentConfig({}, {
      role: 'Release Bot',
      summary: 'Ship releases',
      preferredRuntime: 'Codex',
      projectIds: ['other-project'],
      skills: [{ id: 'skill-1', name: 'deploy', enabled: true }],
    }),
  })
  const added = buildProjectBotMembershipConfig(original, 'project-1', true)
  const addedProfile = readCustomAgentConfig(added)
  assert.deepEqual(addedProfile.projectIds, ['other-project', 'project-1'])
  assert.equal(addedProfile.role, 'Release Bot')
  assert.equal(addedProfile.preferredRuntime, 'Codex')
  assert.equal(addedProfile.skills[0]?.name, 'deploy')

  const removed = buildProjectBotMembershipConfig({ config: added }, 'project-1', false)
  assert.deepEqual(readCustomAgentConfig(removed).projectIds, ['other-project'])
})

test('user-visible zh/en locale values no longer expose Agent / Agents / CEO Agent', () => {
  for (const locale of ['zh', 'en']) {
    const data = JSON.parse(readFileSync(new URL(`../lib/i18n/locales/${locale}.json`, import.meta.url), 'utf8'))
    const offenders: string[] = []
    const walk = (value: unknown, path: string) => {
      if (typeof value === 'string') {
        const normalized = value.replace(/~\/\.wemux\/agents\/\{(?:agentId|botId)\}/g, '')
        if (/\bAgent(s)?\b|CEO Agent/.test(normalized)) {
          offenders.push(`${path}: ${value}`)
        }
        return
      }
      if (value && typeof value === 'object') {
        for (const [key, nested] of Object.entries(value)) {
          walk(nested, path ? `${path}.${key}` : key)
        }
      }
    }
    walk(data, '')
    assert.deepEqual(offenders, [], `${locale} still exposes Agent copy`)
  }
})

test('sidebar no longer renders the standalone Agents alpha section', () => {
  const sidebarSource = readFileSync(new URL('../components/app-sidebar.tsx', import.meta.url), 'utf8')
  assert.equal(sidebarSource.includes("title={t('nav.agents')}"), false)
  assert.equal(sidebarSource.includes('AgentSidebarGroups\n'), false)
  const zh = JSON.parse(readFileSync(new URL('../lib/i18n/locales/zh.json', import.meta.url), 'utf8'))
  const en = JSON.parse(readFileSync(new URL('../lib/i18n/locales/en.json', import.meta.url), 'utf8'))
  assert.equal(zh.nav.projectManagerAgent, 'Bot 聊天')
  assert.equal(en.nav.projectManagerAgent, 'Bot Chat')
})
