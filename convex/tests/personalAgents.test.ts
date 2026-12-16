import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import { AVATAR_COLORS } from '../lib/avatarColors'
import { byId } from '../lib/db'
import { as, expectRefusal, NOW, newT, uuid, withOrg } from './helpers.setup'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('BILLING_ENABLED', 'false')
  vi.stubEnv('APP_MODE', '')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

async function fixture() {
  const t = newT({ transactionLimits: true })
  const f = await withOrg(t)
  const org_id = f.org.id
  const owner = as(t, f.user)
  const admin = as(t, f.admin)
  const create = (name: string) => owner.mutation(api.personalAgents.create, { org_id, name })
  const list = () => owner.query(api.personalAgents.list, { org_id })
  const key = (agent_id: string) => ({
    org_id,
    agent_id,
    id: uuid(),
    name: ' Build runner ',
    key_prefix: 'qva_012...abcde',
    key_hash: uuid().replaceAll('-', '').padEnd(64, '0'),
  })
  const lookup = (hash: string) =>
    t.query(internal.machine.auth.lookupCredential, { hash, isAgent: true, now: NOW })
  return { t, f, org_id, owner, admin, create, list, key, lookup }
}

it('denies guests, viewers and former owners after a role change', async () => {
  const { t, f, org_id, owner, create, key } = await fixture()
  const agent_id = await create('Proofreader')
  await t.run((ctx) => ctx.db.patch(f.user._id, { org_role: 'viewer' }))
  for (const seat of [f.guest, f.viewer, f.user]) {
    const caller = as(t, seat)
    expect(await caller.query(api.personalAgents.list, { org_id })).toEqual({
      eligible: false,
      agents: [],
    })
    await expectRefusal(
      caller.mutation(api.personalAgents.create, { org_id, name: 'Reviewer' }),
      'forbidden',
    )
  }
  await expectRefusal(owner.mutation(api.personalAgents.createKey, key(agent_id)), 'forbidden')
  await expectRefusal(owner.mutation(api.personalAgents.retire, { org_id, agent_id }), 'forbidden')
})

it('normalizes names and keeps them distinct only among the owner’s active agents', async () => {
  const { f, org_id, owner, admin, create, list } = await fixture()
  const first = await create('  Café   editor\n')
  const second = await create(f.agent.name)
  const rename = (name: string) =>
    owner.mutation(api.personalAgents.rename, { org_id, agent_id: second, name })
  for (const name of [' ', '\u200d', 'A\u202eB', 'Cafe EDITOR', 'x'.repeat(81)]) {
    await expectRefusal(create(name), 'rule')
    await expectRefusal(rename(name), 'rule')
  }
  await admin.mutation(api.personalAgents.create, { org_id, name: 'Café editor' })
  await rename(' Code\t reviewer ')
  expect(await list()).toMatchObject({
    eligible: true,
    agents: [
      { id: first, name: 'Café editor', initials: 'CE', keys: [] },
      { id: second, name: 'Code reviewer', initials: 'CR', keys: [] },
    ],
  })
})

it('gives each personal agent its own avatar color and keeps it on rename', async () => {
  const { t, f, org_id, owner, create, list } = await fixture()
  const ownerColor = AVATAR_COLORS[0].toLowerCase()
  await t.run((ctx) => ctx.db.patch(f.user._id, { color: ownerColor }))
  const agent_id = await create('Claude')
  await create('Codex')
  const { agents } = await list()
  const colors = agents.map((agent) => agent.color.toLowerCase())
  expect(new Set([ownerColor, ...colors]).size).toBe(3)
  for (const agent of agents) expect(AVATAR_COLORS).toContain(agent.color)

  await owner.mutation(api.personalAgents.rename, { org_id, agent_id, name: 'Copy editor' })
  expect((await list()).agents[0]).toMatchObject({
    id: agent_id,
    initials: 'CE',
    color: agents[0].color,
  })
})

it('gives only one concurrent create the third slot and never reuses a retired identity', async () => {
  const { t, org_id, owner, create, list, key, lookup } = await fixture()
  const agent_id = await create('Release notes')
  const credential = key(agent_id)
  await owner.mutation(api.personalAgents.createKey, credential)
  await create('Bug triage')
  const results = await Promise.allSettled([create('Reviewer'), create('Linter')])
  expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  await expectRefusal(create('Fourth'), 'rule', /3 personal agents/)
  expect((await list()).agents).toHaveLength(3)
  await owner.mutation(api.personalAgents.retire, { org_id, agent_id })
  const replacement = await create('Release notes')
  expect(replacement).not.toBe(agent_id)
  expect((await list()).agents.map((a) => a.id)).toContain(replacement)
  await expectRefusal(owner.mutation(api.personalAgents.createKey, key(agent_id)), 'not_found')
  await t.run(async (ctx) => {
    const stored = await byId(ctx, 'agent_keys', credential.id)
    if (!stored) throw new Error('Retirement lost the credential record')
    await ctx.db.patch(stored._id, { revoked_at: undefined })
  })
  expect(await lookup(credential.key_hash)).toMatchObject({ ok: false, why: 'inactive' })
})

it('lets admins inspect and revoke a personal key without granting them control of the agent', async () => {
  const { t, f, org_id, admin, owner, create, key, lookup } = await fixture()
  const agent_id = await create('Test writer')
  const credential = key(agent_id)
  const { id } = await owner.mutation(api.personalAgents.createKey, credential)
  expect(await admin.query(api.personalAgents.list, { org_id })).toEqual({
    eligible: true,
    agents: [],
  })
  await expectRefusal(admin.mutation(api.tokens.createAgentKey, key(agent_id)), 'not_found')
  await expectRefusal(admin.mutation(api.personalAgents.createKey, key(agent_id)), 'not_found')
  await expectRefusal(owner.mutation(api.personalAgents.createKey, key(f.agent.id)), 'not_found')
  await expectRefusal(
    admin.mutation(api.personalAgents.rename, { org_id, agent_id, name: 'Mine' }),
    'not_found',
  )
  await expectRefusal(admin.mutation(api.personalAgents.retire, { org_id, agent_id }), 'not_found')
  await expectRefusal(admin.mutation(api.tokens.deleteAgentKey, { org_id, id }), 'not_found')
  await expectRefusal(
    as(t, f.otherAdmin).mutation(api.personalAgents.retire, { org_id: f.otherOrg.id, agent_id }),
    'not_found',
  )
  const review = await admin.query(api.tokens.agentKeys, { org_id, agent_ids: [agent_id] })
  expect(review.agents).toMatchObject([{ agent_id, keys: [{ id, revokedAt: null }] }])
  await admin.mutation(api.apiAccess.revoke, { org_id, table: 'agent_keys', id })
  expect(await lookup(credential.key_hash)).toMatchObject({ ok: false, why: 'revoked' })
})

it('shows only the key fingerprint and binds the credential to its agent and owner', async () => {
  const { t, f, org_id, owner, create, list, key, lookup } = await fixture()
  const agent_id = await create('Test writer')
  const sibling = await create('Issue triage')
  const credential = key(agent_id)
  for (const bad of [{ id: 'key' }, { key_prefix: 'invalid' }, { key_hash: 'abc' }]) {
    await expectRefusal(
      owner.mutation(api.personalAgents.createKey, { ...credential, ...bad }),
      'bad_request',
    )
  }
  const { id } = credential
  expect(await owner.mutation(api.personalAgents.createKey, credential)).toEqual({ id })
  expect((await list()).agents[0].keys).toEqual([
    { id, name: 'Build runner', prefix: 'qva_012...abcde' },
  ])
  expect(await t.run((ctx) => byId(ctx, 'agent_keys', id))).toMatchObject({
    profile_id: agent_id,
    personal_owner_id: f.user.id,
    org_id,
    created_by: f.user.id,
  })
  await expectRefusal(
    owner.mutation(api.personalAgents.revokeKey, { org_id, agent_id: sibling, id }),
    'not_found',
  )
  expect(await lookup(credential.key_hash)).toMatchObject({
    ok: true,
    cred: { profileId: agent_id, access: 'write' },
  })
})

it('limits only active keys, permits rotation and revokes the whole set on retirement', async () => {
  const { t, org_id, owner, create, list, key } = await fixture()
  const agent_id = await create('Automated checks')
  const credentials = Array.from({ length: 50 }, () => key(agent_id))
  for (const credential of credentials) {
    await owner.mutation(api.personalAgents.createKey, credential)
  }
  await expectRefusal(owner.mutation(api.personalAgents.createKey, key(agent_id)), 'rule', /50/)
  const id = credentials[0].id
  await owner.mutation(api.personalAgents.revokeKey, { org_id, agent_id, id })
  const replacement = key(agent_id)
  await owner.mutation(api.personalAgents.createKey, replacement)
  const ids = (await list()).agents[0].keys.map((k) => k.id)
  expect(ids).toHaveLength(50)
  expect(ids).toContain(replacement.id)
  expect(ids).not.toContain(id)
  await owner.mutation(api.personalAgents.retire, { org_id, agent_id })
  const stored = await t.run((ctx) =>
    ctx.db
      .query('agent_keys')
      .withIndex('by_profile', (q) => q.eq('profile_id', agent_id))
      .collect(),
  )
  expect(stored.map((k) => k.revoked_at)).toEqual(Array(51).fill(NOW))
})

it('allows owners only to revoke and retire during a billing pause', async () => {
  const { org_id, owner, create, list, key, lookup } = await fixture()
  const agent_id = await create('Release notes')
  const credential = key(agent_id)
  const { id } = await owner.mutation(api.personalAgents.createKey, credential)
  vi.stubEnv('BILLING_ENABLED', 'true')
  await expectRefusal(create('Editor'), 'forbidden', /read-only/)
  await expectRefusal(
    owner.mutation(api.personalAgents.rename, { org_id, agent_id, name: 'Editor' }),
    'forbidden',
    /read-only/,
  )
  await expectRefusal(owner.mutation(api.personalAgents.createKey, key(agent_id)), 'forbidden')
  await owner.mutation(api.personalAgents.revokeKey, { org_id, agent_id, id })
  expect(await lookup(credential.key_hash)).toMatchObject({ ok: false, why: 'revoked' })
  await owner.mutation(api.personalAgents.retire, { org_id, agent_id })
  expect(await list()).toEqual({ eligible: true, agents: [] })
})

it('refuses personal agent settings and credentials in a ready demo', async () => {
  const { t, f, org_id, owner, create, list, key } = await fixture()
  const agent_id = await create('Editor')
  const auth_user_id = f.user.auth_user_id
  if (!auth_user_id) throw new Error('The owner needs a login')
  await t.run((ctx) =>
    ctx.db.insert('demo_sessions', {
      id: uuid(),
      org_id,
      auth_user_id,
      status: 'ready',
      created_at: Date.parse(NOW),
      expires_at: Date.parse(NOW) + 60_000,
    }),
  )
  vi.stubEnv('APP_MODE', 'demo')
  vi.stubEnv('QIVO_ENVIRONMENT', 'demo')
  vi.stubEnv('SITE_URL', 'https://demo.example.com')
  await expectRefusal(list(), 'forbidden', /regular workspace/)
  await expectRefusal(create('Reviewer'), 'forbidden', /regular workspace/)
  await expectRefusal(
    owner.mutation(api.personalAgents.createKey, key(agent_id)),
    'forbidden',
    /regular workspace/,
  )
})
