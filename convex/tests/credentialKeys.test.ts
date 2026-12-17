/* The organization and name keys of API credentials (schema.ts agent_keys,
 * mcp_tokens and oauth_connections `org_id`, `name_key`), which the paged
 * API access and personal credential lists read by.
 *
 * Organization deletion, the one-transaction teardown and demo cleanup are
 * pinned where the rest of their rows are (orgRemovals.test.ts,
 * cascade.test.ts, demoCleanup.test.ts). */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import {
  activityFor,
  as,
  newT,
  type OrgFixture,
  plantSeat,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'

beforeEach(() => {
  vi.stubEnv('APP_MODE', '')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const hex = (): string => uuid().replace(/-/g, '').padEnd(64, '0')

/** An agent key of the fixture's agent, created by its admin. */
const createKey = (t: T, f: OrgFixture, name: string, id = uuid()) =>
  as(t, f.admin).mutation(api.tokens.createAgentKey, {
    org_id: f.org.id,
    id,
    agent_id: f.agent.id,
    name,
    key_prefix: 'qva_012...abcde',
    key_hash: hex(),
  })

/** A personal token of `owner` on their seat `profile_id`, created by them. */
const createToken = (
  t: T,
  owner: Doc<'profiles'>,
  name: string,
  profile_id = owner.id,
  token_hash = hex(),
) =>
  as(t, owner).mutation(api.tokens.createMcpToken, {
    id: uuid(),
    profile_id,
    name,
    token_prefix: 'qvt_0123456',
    token_hash,
    access: 'write',
  })

/** The names in organization `orgId`'s name index of `table`, in its order. */
const byOrgName = (t: T, table: 'agent_keys' | 'mcp_tokens' | 'oauth_connections', orgId: string) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query(table)
        .withIndex('by_org_name', (q) => q.eq('org_id', orgId))
        .collect()
    ).map((row) => ('client_name' in row ? row.client_name : row.name)),
  )

describe('credential keys', () => {
  it('stores the organization and name key of every key and token a writer creates', async () => {
    const t = newT()
    const f = await withOrg(t)
    const { id: keyId } = await createKey(t, f, '  Déploy   Bot ')
    await createKey(t, f, 'alpha')
    await createToken(t, f.user, 'Zed')
    // a token on the person's guest seat belongs to that seat's organization
    const elsewhere = await plantSeat(t, {
      org_id: f.otherOrg.id,
      auth_user_id: f.user.auth_user_id,
      email: f.user.email,
      org_role: 'guest',
    })
    await createToken(t, f.user, 'Guest seat token', elsewhere.id)
    // the contract suites' test credentials
    for (const kind of ['agent_key', 'mcp_token'] as const)
      await t.mutation(internal.machine.testing.mintCredential, {
        profile_id: kind === 'agent_key' ? f.agent.id : f.viewer.id,
        kind,
        key_prefix: kind === 'agent_key' ? 'qva_012...abcde' : 'qvt_0123456',
        key_hash: hex(),
        name: `Contract ${kind === 'agent_key' ? 'Key' : 'Token'}`,
        ...(kind === 'mcp_token' ? { access: 'read' as const } : {}),
        pending: true,
      })

    const keys = await t.run((ctx) => ctx.db.query('agent_keys').collect())
    const tokens = await t.run((ctx) => ctx.db.query('mcp_tokens').collect())
    expect(keys.map((k) => [k.name, k.org_id, k.name_key])).toEqual([
      ['Déploy   Bot', f.org.id, 'deploy bot'],
      ['alpha', f.org.id, 'alpha'],
      ['Contract Key', f.org.id, 'contract key'],
    ])
    expect(tokens.map((k) => [k.name, k.org_id, k.name_key])).toEqual([
      ['Zed', f.org.id, 'zed'],
      ['Guest seat token', f.otherOrg.id, 'guest seat token'],
      ['Contract Token', f.org.id, 'contract token'],
    ])
    // name order by key, not by the raw name's bytes, which put 'Zed' first
    expect(await byOrgName(t, 'agent_keys', f.org.id)).toEqual([
      'alpha',
      'Contract Key',
      'Déploy   Bot',
    ])
    expect(await byOrgName(t, 'mcp_tokens', f.org.id)).toEqual(['Contract Token', 'Zed'])
    expect(await byOrgName(t, 'mcp_tokens', f.otherOrg.id)).toEqual(['Guest seat token'])
    const agentKeys = await t.run((ctx) =>
      ctx.db
        .query('agent_keys')
        .withIndex('by_profile_name', (q) => q.eq('profile_id', f.agent.id))
        .collect(),
    )
    expect(agentKeys.map((k) => k.name_key)).toEqual(['alpha', 'contract key', 'deploy bot'])
    // a refused create writes nothing
    await expect(createKey(t, f, '   ', keyId)).rejects.toThrow()
    expect((await t.run((ctx) => ctx.db.query('agent_keys').collect())).length).toBe(3)
  })

  it('keeps the first revocation time and history when a stale confirmation arrives', async () => {
    const t = newT()
    const f = await withOrg(t)
    const { id: key } = await createKey(t, f, 'Release bot')
    const { id: token } = await createToken(t, f.user, 'Weekly reports')
    const org_id = f.org.id
    const admin = as(t, f.admin)
    await admin.mutation(api.apiAccess.revoke, { org_id, table: 'agent_keys', id: key })
    await admin.mutation(api.apiAccess.revoke, { org_id, table: 'mcp_tokens', id: token })
    const times = () =>
      t.run(async (ctx) => [
        (await ctx.db.query('agent_keys').unique())?.revoked_at,
        (await ctx.db.query('mcp_tokens').unique())?.revoked_at,
      ])
    const original = await times()
    const events = await activityFor(t, org_id)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.advanceTimersByTime(60_000)
    await admin.mutation(api.tokens.revokeAgentKey, { org_id, id: key })
    await as(t, f.user).mutation(api.tokens.revokeMcpToken, { id: token })
    expect(await times()).toEqual(original)
    expect(await activityFor(t, org_id)).toEqual(events)
  })

  it('keeps the keys through every revoke, and a delete leaves the name index', async () => {
    const t = newT()
    const f = await withOrg(t)
    const { id: keyId } = await createKey(t, f, 'Release bot')
    const { id: ownId } = await createToken(t, f.user, 'Own revoke')
    const { id: adminId } = await createToken(t, f.user, 'Admin revoke')
    const before = await t.run(async (ctx) => [
      ...(await ctx.db.query('agent_keys').collect()),
      ...(await ctx.db.query('mcp_tokens').collect()),
    ])
    await as(t, f.admin).mutation(api.tokens.revokeAgentKey, { org_id: f.org.id, id: keyId })
    await as(t, f.user).mutation(api.tokens.revokeMcpToken, { id: ownId })
    await as(t, f.admin).mutation(api.apiAccess.revoke, {
      org_id: f.org.id,
      table: 'mcp_tokens',
      id: adminId,
    })
    const after = await t.run(async (ctx) => [
      ...(await ctx.db.query('agent_keys').collect()),
      ...(await ctx.db.query('mcp_tokens').collect()),
    ])
    expect(after.map((row) => [row.org_id, row.name_key, row.revoked_at !== undefined])).toEqual(
      before.map((row) => [row.org_id, row.name_key, true]),
    )

    await as(t, f.admin).mutation(api.tokens.deleteAgentKey, { org_id: f.org.id, id: keyId })
    await as(t, f.user).mutation(api.tokens.deleteMcpToken, { id: ownId })
    expect(await byOrgName(t, 'agent_keys', f.org.id)).toEqual([])
    expect(await byOrgName(t, 'mcp_tokens', f.org.id)).toEqual(['Admin revoke'])
  })

  it("leaves none of a removed profile's keys and tokens in its organization's name indexes", async () => {
    const t = newT()
    const f = await withOrg(t)
    await createKey(t, f, 'Night job')
    await createToken(t, f.user, 'Cursor')
    await createToken(t, f.admin, 'Kept')
    await as(t, f.admin).mutation(api.profiles.remove, { org_id: f.org.id, id: f.user.id })
    await as(t, f.admin).mutation(api.profiles.remove, { org_id: f.org.id, id: f.agent.id })
    expect(await byOrgName(t, 'agent_keys', f.org.id)).toEqual([])
    expect(await byOrgName(t, 'mcp_tokens', f.org.id)).toEqual(['Kept'])
  })

  it('stores the client name key of every connection, unfinished ones included, and approval keeps it', async () => {
    const t = newT()
    const f = await withOrg(t)
    const consent = (hash: string, clientName: string, approve: boolean) =>
      t.mutation(internal.oauthConnections.ensure, {
        authorizationHash: hash,
        authUserId: f.admin.auth_user_id ?? '',
        clientId: `client-${hash}`,
        clientName,
        resource: 'https://qivo.test/mcp',
        requestedScopes: ['qivo:read'],
        scopes: ['qivo:read'],
        approve,
      })
    await consent('one', '  Claude   Désktop ', false)
    await consent('two', 'abandoned', false)
    const unfinished = await t.run((ctx) => ctx.db.query('oauth_connections').collect())
    expect(unfinished.map((row) => [row.client_name, row.name_key, row.approved_at])).toEqual([
      ['Claude Désktop', 'claude desktop', undefined],
      ['abandoned', 'abandoned', undefined],
    ])
    await consent('one', 'ignored, the row exists', true)
    const rows = await t.run((ctx) => ctx.db.query('oauth_connections').collect())
    expect(rows[0]).toMatchObject({ client_name: 'Claude Désktop', name_key: 'claude desktop' })
    expect(rows[0].approved_at).toBeDefined()
    // the login's connected apps read approved connections only
    const listed = await t.run((ctx) =>
      ctx.db
        .query('oauth_connections')
        .withIndex('by_auth_user_approved', (q) =>
          q.eq('auth_user_id', f.admin.auth_user_id ?? '').gt('approved_at', ''),
        )
        .order('desc')
        .collect(),
    )
    expect(listed.map((row) => row.client_name)).toEqual(['Claude Désktop'])
    expect(await byOrgName(t, 'oauth_connections', f.org.id)).toEqual([
      'abandoned',
      'Claude Désktop',
    ])
  })
})
