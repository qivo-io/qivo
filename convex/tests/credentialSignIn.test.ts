import { expect, it } from 'vitest'
import { api, internal } from '../_generated/api'
import { requireGoogle } from './fileSignIn.setup'
import { as, expectRefusal, NOW, newT, plantSeat, type T, uuid, withOrg } from './helpers.setup'
import { keyOrg } from './nameKeys.setup'

const lookup = (t: T, hash: string, isAgent = false) =>
  t.query(internal.machine.auth.lookupCredential, { hash, isAgent, now: NOW })

it('requires work sign-in only for personal tokens in the restricted organization', async () => {
  const t = newT()
  const { user, otherOrg } = await withOrg(t)
  const guest = await plantSeat(t, {
    org_id: otherOrg.id,
    auth_user_id: user.auth_user_id,
    email: user.email,
    org_role: 'guest',
  })
  const { google } = await requireGoogle(t, user)
  const token = {
    id: uuid(),
    profile_id: user.id,
    name: 'Reports',
    token_prefix: 'qvt_0123456',
    token_hash: 'a'.repeat(64),
    access: 'read' as const,
  }
  const login = as(t, user)
  await expectRefusal(login.mutation(api.tokens.createMcpToken, token), 'not_found')
  expect(await google.mutation(api.tokens.createMcpToken, token)).toEqual({ id: token.id })
  const id = uuid()
  expect(
    await login.mutation(api.tokens.createMcpToken, {
      ...token,
      id,
      profile_id: guest.id,
      token_hash: 'b'.repeat(64),
    }),
  ).toEqual({ id })
})

it('ends only affected personal tokens and allows a replacement after a sign-in change', async () => {
  const t = newT()
  const { user, admin, org, agent } = await withOrg(t)
  await t.run((ctx) => ctx.db.patch(admin._id, { email: 'admin@other.test' }))
  const token = {
    id: uuid(),
    profile_id: user.id,
    name: 'Reports',
    token_prefix: 'qvt_0123456',
    token_hash: 'a'.repeat(64),
    access: 'read' as const,
  }
  await as(t, user).mutation(api.tokens.createMcpToken, token)
  const other = { ...token, profile_id: admin.id, id: uuid(), token_hash: 'b'.repeat(64) }
  const org_id = org.id
  await as(t, admin).mutation(api.tokens.createMcpToken, other)
  await as(t, admin).mutation(api.tokens.createAgentKey, {
    id: uuid(),
    org_id,
    agent_id: agent.id,
    name: 'Publisher',
    key_prefix: 'qva_012...abcde',
    key_hash: 'c'.repeat(64),
  })
  const { google, rotate } = await requireGoogle(t, user)
  expect(await lookup(t, token.token_hash)).toMatchObject({ ok: false, why: 'revoked' })
  expect(await lookup(t, other.token_hash)).toMatchObject({ ok: true })
  expect(await lookup(t, 'c'.repeat(64), true)).toMatchObject({ ok: true })
  expect((await google.query(api.tokens.personalTokens, {})).rows).toMatchObject([
    { id: token.id, signInChanged: true },
  ])
  await keyOrg(t, org.id)
  expect(
    await as(t, admin).query(api.apiAccess.page, {
      org_id,
      kind: 'all',
      state: 'all',
      person: user.id,
    }),
  ).toMatchObject({ state: 'ready', rows: [{ id: token.id, state: 'revoked', revoked_at: null }] })
  const replacement = { ...token, id: uuid(), token_hash: 'd'.repeat(64) }
  await google.mutation(api.tokens.createMcpToken, replacement)
  expect(await lookup(t, replacement.token_hash)).toMatchObject({ ok: true })
  await rotate()
  expect(await lookup(t, replacement.token_hash)).toMatchObject({ ok: false, why: 'revoked' })
})

it.each([
  ['microsoft', '72f988bf-86f1-41af-91ab-2d7cd011db47', 'revoked'],
  ['google', 'other.test', 'revoked'],
  ['google', 'testbed.test', 'valid'],
] as const)(
  'checks tokens when a domain rule is removed and %s at %s is required again',
  async (method, company, result) => {
    const t = newT()
    const { admin, user, org } = await withOrg(t)
    const org_id = org.id
    await t.run(async (ctx) => {
      await ctx.db.patch(admin._id, { email: 'admin@other.test' })
      await ctx.db.patch(user._id, { sign_in_method: method, sign_in_company: company })
    })
    const { google } = await requireGoogle(t, user)
    const token = {
      id: uuid(),
      profile_id: user.id,
      name: 'Reports',
      token_prefix: 'qvt_0123456',
      token_hash: 'a'.repeat(64),
      access: 'read' as const,
    }
    await google.mutation(api.tokens.createMcpToken, token)
    expect(await lookup(t, token.token_hash)).toMatchObject({ ok: true })
    const actor = as(t, admin)
    const {
      domains: [rule],
    } = await actor.query(api.signIn.settings, { org_id })
    await actor.mutation(api.signIn.removeDomain, {
      org_id,
      domain: rule.domain,
      version: rule.version,
    })
    expect(await lookup(t, token.token_hash)).toMatchObject(
      result === 'revoked' ? { ok: false, why: 'revoked' } : { ok: true },
    )
  },
)

it('requires the owner’s work sign-in to issue a personal agent key', async () => {
  const t = newT()
  const { user, org } = await withOrg(t)
  const { google } = await requireGoogle(t, user)
  const org_id = org.id
  const agent_id = await google.mutation(api.personalAgents.create, { org_id, name: 'Research' })
  const key = {
    id: uuid(),
    org_id,
    agent_id,
    name: 'Research key',
    key_prefix: 'qva_012...abcde',
    key_hash: 'c'.repeat(64),
  }
  await expectRefusal(as(t, user).mutation(api.personalAgents.createKey, key), 'forbidden')
  expect(await google.mutation(api.personalAgents.createKey, key)).toEqual({ id: key.id })
})

it('shows disabled personal agent keys after a sign-in change and frees all 50 slots', async () => {
  const t = newT()
  const { user, org } = await withOrg(t)
  const org_id = org.id
  const owner = as(t, user)
  const agent_id = await owner.mutation(api.personalAgents.create, { org_id, name: 'Research' })
  const key = (n: number) => ({
    id: uuid(),
    org_id,
    agent_id,
    name: `Research ${n}`,
    key_prefix: 'qva_012...abcde',
    key_hash: n.toString(16).padStart(64, '0'),
  })
  const keys = Array.from({ length: 50 }, (_, i) => key(i + 1))
  for (const old of keys) await owner.mutation(api.personalAgents.createKey, old)
  const fresh = key(51)
  await expectRefusal(owner.mutation(api.personalAgents.createKey, fresh), 'rule')
  const { google, rotate } = await requireGoogle(t, user)
  expect(await lookup(t, keys[0].key_hash, true)).toMatchObject({ ok: false, why: 'revoked' })
  const listed = async () =>
    (await google.query(api.personalAgents.list, { org_id })).agents[0].keys
  expect(await listed()).toEqual(
    expect.arrayContaining(
      keys.map(({ id, name, key_prefix }) => ({
        id,
        name,
        prefix: key_prefix,
        signInChanged: true,
      })),
    ),
  )
  await google.mutation(api.personalAgents.createKey, fresh)
  expect(await listed()).toEqual([{ id: fresh.id, name: fresh.name, prefix: fresh.key_prefix }])
  expect(await lookup(t, keys[0].key_hash, true)).toMatchObject({ ok: false, why: 'revoked' })
  expect(await lookup(t, fresh.key_hash, true)).toMatchObject({ ok: true })
  await rotate()
  expect(await lookup(t, fresh.key_hash, true)).toMatchObject({ ok: false })
})
