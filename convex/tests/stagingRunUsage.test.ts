import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { byId } from '../lib/db'
import { marketingId } from '../lib/marketingId'
import { periodCalls, recordApiCall } from '../model/billingUsage'
import { newOrgDefaults } from '../model/orgs'
import { as, newT, plantLogins, plantSeat, type T, uuid } from './helpers.setup'

const SEPT = '2026-09-30T23:50:00.000Z'
const OCT = '2026-10-01T00:10:00.000Z'
const SEPTEMBER = 'month:2026-09'
const OCTOBER = 'month:2026-10'
const NORTHSTAR = 'northstar-labs'
const TAG = 'stgchk-a1b2c3'

beforeEach(() => {
  vi.stubEnv('QIVO_ENVIRONMENT', 'staging')
  vi.stubEnv('SITE_URL', 'https://preview.qivo.io')
  vi.stubEnv('BILLING_ENABLED', 'false')
  vi.stubEnv('APP_MODE', '')
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(SEPT))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const at = (iso: string) => vi.mocked(Date.now).mockReturnValue(Date.parse(iso))
const hex = (): string => uuid().replace(/-/g, '').padEnd(64, '0')

async function northstar(t: T) {
  const [noraLogin, leoLogin] = await plantLogins(t, [
    { name: 'Nora Berg', email: 'nora@demo.qivo.io' },
    { name: 'Leo Martins', email: 'leo@demo.qivo.io' },
  ])
  const orgId = await marketingId(NORTHSTAR, 'org')
  const receipt = await t.run(async (ctx) => {
    await ctx.db.insert('organizations', {
      id: orgId,
      name: 'Northstar Labs',
      slug: NORTHSTAR,
      ...newOrgDefaults(SEPT),
    })
    await ctx.db.insert('org_counters', { org_id: orgId, next_issue_num: 1, next_project_num: 1 })
    return await ctx.db.insert('marketing_demo', {
      key: NORTHSTAR,
      org_id: orgId,
      auth_ids: { nora: noraLogin, leo: leoLogin },
      credential_set_id: uuid(),
      state: 'ready',
      version: 1,
      created_at: SEPT,
      updated_at: SEPT,
    })
  })
  const person = async (key: string, name: string, login: string) =>
    plantSeat(t, {
      id: await marketingId(NORTHSTAR, `person:${key}`),
      org_id: orgId,
      name,
      org_role: 'admin',
      email: `${key}@demo.qivo.io`,
      auth_user_id: login,
      accepted_at: SEPT,
    })
  return {
    orgId,
    receipt,
    leoLogin,
    nora: await person('nora', 'Nora Berg', noraLogin),
    leo: await person('leo', 'Leo Martins', leoLogin),
    agent: (name: string) => plantSeat(t, { org_id: orgId, name, kind: 'agent' }),
  }
}
type Northstar = Awaited<ReturnType<typeof northstar>>

async function createToken(t: T, owner: Doc<'profiles'>, name: string, id = uuid()) {
  await as(t, owner).mutation(api.tokens.createMcpToken, {
    id,
    profile_id: owner.id,
    name,
    token_prefix: 'qvt_0123456',
    token_hash: hex(),
    access: 'write',
  })
  return id
}

async function createKey(
  t: T,
  f: Northstar,
  by: Doc<'profiles'>,
  agent: Doc<'profiles'>,
  name: string,
) {
  const id = uuid()
  await as(t, by).mutation(api.tokens.createAgentKey, {
    org_id: f.orgId,
    id,
    agent_id: agent.id,
    name,
    key_prefix: 'qva_012...abcde',
    key_hash: hex(),
  })
  return id
}

async function connect(t: T, f: Northstar, clientName: string) {
  const id = uuid()
  await t.run((ctx) =>
    ctx.db.insert('oauth_connections', {
      id,
      authorization_hash: hex(),
      auth_user_id: f.nora.auth_user_id!,
      profile_id: f.nora.id,
      org_id: f.orgId,
      client_id: uuid(),
      client_name: clientName,
      resource: 'https://some.convex.site/mcp',
      requested_scopes: ['qivo:read'],
      scopes: ['qivo:read'],
      created_at: SEPT,
      authorization_expires_at: OCT,
      approved_at: SEPT,
    }),
  )
  return id
}

async function call(t: T, table: 'mcp_tokens' | 'agent_keys', id: string, times = 1) {
  const row = await t.run((ctx) => byId(ctx, table, id))
  if (row === null) throw new Error(`no ${table} row ${id}`)
  for (let i = 0; i < times; i++)
    expect(
      await t.mutation(internal.machine.auth.touchCredential, {
        table,
        tokenId: id,
        rowId: row._id,
        profileId: row.profile_id,
        now: new Date(Date.now()).toISOString(),
      }),
    ).toBe(true)
}

const oauthCall = async (t: T, id: string) =>
  expect(await t.mutation(internal.billingMetering.oauthCall, { connection_id: id })).toBe(true)

const usage = async (t: T) =>
  (await t.run((ctx) => ctx.db.query('billing_usage').collect()))
    .map((row) => [row.profile_id, row.credential_name, row.period_start, row.calls])
    .sort()

const accounts = async (t: T) =>
  (await t.run((ctx) => ctx.db.query('billing_usage_accounts').collect()))
    .map((row) => [row.profile_id, row.period_start, row.calls])
    .sort()

const total = (t: T, f: Northstar, period: string) =>
  t.run((ctx) => periodCalls(ctx, f.orgId, period))

const totalWrites = async (t: T, f: Northstar, period: string) =>
  (await t.run((ctx) => ctx.db.query('billing_month_totals').collect()))
    .filter((row) => row.org_id === f.orgId && row.period_start === period)
    .reduce((sum, row) => sum + row.writes, 0)

describe('deleting staging check credentials', () => {
  it('removes calls across the month boundary and keeps the owner’s other calls', async () => {
    const t = newT()
    const f = await northstar(t)
    const shell = await createToken(t, f.nora, 'Shell')
    const run = await createToken(t, f.nora, `${TAG} write token`)
    await call(t, 'mcp_tokens', shell)
    await call(t, 'mcp_tokens', run, 2)
    at(OCT)
    await call(t, 'mcp_tokens', run)
    const writes = [await totalWrites(t, f, SEPTEMBER), await totalWrites(t, f, OCTOBER)]

    expect(await as(t, f.nora).mutation(api.tokens.deleteMcpToken, { id: run })).toBe(true)
    expect(await usage(t)).toEqual([[f.nora.id, 'Shell', SEPTEMBER, 1]])
    expect(await accounts(t)).toEqual([[f.nora.id, SEPTEMBER, 1]])
    expect([await total(t, f, SEPTEMBER), await total(t, f, OCTOBER)]).toEqual([1, 0])
    expect([await totalWrites(t, f, SEPTEMBER), await totalWrites(t, f, OCTOBER)]).toEqual([
      writes[0] + 1,
      writes[1] + 1,
    ])
  })

  it('removes test keys from usage and drops only accounts with no calls left', async () => {
    const t = newT()
    const f = await northstar(t)
    const std = await f.agent(`${TAG} Standard agent`)
    const viewer = await f.agent(`${TAG} Viewer agent`)
    const other = await f.agent('stgchk-c0ffee Viewer agent')
    const keys = [
      await createKey(t, f, f.nora, std, 'Default key'),
      await createKey(t, f, f.nora, std, `${TAG} Standard key`),
      await createKey(t, f, f.nora, std, 'stgchk-999999 Standard key'),
      await createKey(t, f, f.nora, viewer, 'Default key'),
      await createKey(t, f, f.leo, other, 'Default key'),
    ]
    for (const key of keys) await call(t, 'agent_keys', key, 2)

    for (const key of keys)
      expect(
        await as(t, f.nora).mutation(api.tokens.deleteAgentKey, { org_id: f.orgId, id: key }),
      ).toBe(true)
    expect(await usage(t)).toEqual(
      [
        [std.id, 'stgchk-999999 Standard key', SEPTEMBER, 2],
        [other.id, 'Default key', SEPTEMBER, 2],
      ].sort(),
    )
    expect(await accounts(t)).toEqual(
      [
        [std.id, SEPTEMBER, 2],
        [other.id, SEPTEMBER, 2],
      ].sort(),
    )
    expect(await total(t, f, SEPTEMBER)).toBe(4)
  })

  it('clears only test calls when removing an agent with keys still attached', async () => {
    const t = newT()
    const f = await northstar(t)
    const run = await f.agent(`${TAG} Standard agent`)
    const ordinary = await f.agent('Release bot')
    for (const agent of [run, ordinary]) {
      const key = await createKey(t, f, f.nora, agent, 'Default key')
      await call(t, 'agent_keys', key)
      await as(t, f.nora).mutation(api.profiles.remove, { org_id: f.orgId, id: agent.id })
      expect(await t.run((ctx) => byId(ctx, 'agent_keys', key))).toBeNull()
    }
    expect(await usage(t)).toEqual([[ordinary.id, 'Default key', SEPTEMBER, 1]])
    expect(await accounts(t)).toEqual([[ordinary.id, SEPTEMBER, 1]])
    expect(await total(t, f, SEPTEMBER)).toBe(1)
  })

  it('removes live and revoked connections from usage and keeps earlier history', async () => {
    const t = newT()
    const f = await northstar(t)
    const live = await connect(t, f, `${TAG} OAuth read client`)
    const revoked = await connect(t, f, `${TAG} OAuth write client`)
    const earlier = await connect(t, f, 'stgchk-123abc OAuth read client')
    for (const id of [live, revoked, earlier]) await oauthCall(t, id)
    await t.run(async (ctx) => {
      const current = await byId(ctx, 'oauth_connections', revoked)
      const old = await byId(ctx, 'oauth_connections', earlier)
      await ctx.db.patch(current!._id, { revoked_at: SEPT, revocation_reason: 'admin' })
      await ctx.db.patch(old!._id, { revoked_at: SEPT, revocation_reason: 'deleted' })
    })

    for (const id of [live, revoked, earlier])
      expect(await as(t, f.nora).mutation(api.oauthConnections.revoke, { id })).toBe(true)
    expect(await usage(t)).toEqual([[f.nora.id, 'stgchk-123abc OAuth read client', SEPTEMBER, 1]])
    expect(await accounts(t)).toEqual([[f.nora.id, SEPTEMBER, 1]])
  })

  it('keeps calls from an earlier credential with the same id', async () => {
    const t = newT()
    const f = await northstar(t)
    const id = uuid()
    await t.run((ctx) =>
      recordApiCall(ctx, {
        profile_id: f.nora.id,
        credential_id: `mcp_tokens:${id}`,
        credential_name: `${TAG} write token`,
      }),
    )
    await createToken(t, f.nora, `${TAG} write token`, id)
    at(OCT)
    await call(t, 'mcp_tokens', id)

    expect(await as(t, f.nora).mutation(api.tokens.deleteMcpToken, { id })).toBe(true)
    expect(await usage(t)).toEqual([[f.nora.id, `${TAG} write token`, SEPTEMBER, 1]])
    expect(await accounts(t)).toEqual([[f.nora.id, SEPTEMBER, 1]])
  })
})

describe('a deleted token keeps its calls', () => {
  type Case = {
    setup?: (t: T, f: Northstar) => unknown
    owner?: 'nora' | 'leo'
    name?: string
  }
  it.each<[string, Case]>([
    ['on production', { setup: () => vi.stubEnv('QIVO_ENVIRONMENT', 'production') }],
    ['on another site', { setup: () => vi.stubEnv('SITE_URL', 'https://qivo.io') }],
    ['with billing on', { setup: () => vi.stubEnv('BILLING_ENABLED', 'true') }],
    [
      'while Northstar is being seeded',
      { setup: (t, f) => t.run((ctx) => ctx.db.patch(f.receipt, { state: 'seeding' })) },
    ],
    [
      'when the receipt names another login for Nora',
      {
        setup: (t, f) =>
          t.run((ctx) =>
            ctx.db.patch(f.receipt, { auth_ids: { nora: f.leoLogin, leo: f.leoLogin } }),
          ),
      },
    ],
    ['when its name only starts like a run’s', { name: `${TAG} write token 2` }],
    ['when someone other than Nora holds it', { owner: 'leo' }],
  ])('%s', async (_, { setup, owner = 'nora', name = `${TAG} write token` }) => {
    const t = newT()
    const f = await northstar(t)
    await setup?.(t, f)
    const holder = f[owner]
    const id = await createToken(t, holder, name)
    await call(t, 'mcp_tokens', id)

    expect(await as(t, holder).mutation(api.tokens.deleteMcpToken, { id })).toBe(true)
    expect(await t.run((ctx) => byId(ctx, 'mcp_tokens', id))).toBeNull()
    expect(await usage(t)).toEqual([[holder.id, name, SEPTEMBER, 1]])
    expect(await accounts(t)).toEqual([[holder.id, SEPTEMBER, 1]])
  })
})
