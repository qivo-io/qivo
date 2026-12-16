/* API usage aggregates (schema.ts billing_usage `neg_calls` and `name_key`,
 * billing_usage_accounts and billing_month_totals), which the paged API
 * access and Billing lists and their totals read.
 *
 *   1. Every recorded call ranks its usage row and keeps its account row and
 *      its bucket's total exact: new rows, rows stored before ranks, paid and
 *      month buckets, a REST call through machine auth, deleted credentials,
 *      removed accounts and calls interleaved with the backfill's pages in
 *      any order. convex-test runs one transaction at a time, so each
 *      ordering is one sequence of transactions.
 *   2. The rank indexes read calls descending, then name, with ties broken
 *      by credential, and accounts by calls descending.
 *   3. A new seat never takes the id of a removed account its usage names.
 *   4. internal/usageRanksBackfill: the check, the dry run, a run across
 *      calls and pages, idempotence, repair and what the check reports.
 *
 * Organization deletion, the one-transaction teardown and the Northstar
 * seed are pinned where the rest of their rows are (orgRemovals.test.ts,
 * cascade.test.ts, marketingDemo.test.ts). */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { nameKey } from '../lib/nameKey'
import { sha256hex } from '../machine/auth'
import {
  MONTH_TOTAL_SHARDS,
  monthShard,
  periodCalls,
  recordApiCall,
  usageRanked,
} from '../model/billingUsage'
import { as, newT, type OrgFixture, type T, uuid, withOrg } from './helpers.setup'

type FetchInit = { method?: string; headers?: Record<string, string>; body?: string }

const NOW = '2026-09-20T12:00:00.000Z'
const MONTH = 'month:2026-09'
const PERIOD = '2026-09-15T12:00:00.000Z'
const END = '2026-10-15T12:00:00.000Z'
const FREE = '2026-03-02T08:00:00.000Z'

/* A REST call mints nothing, but the auth config reads this secret lazily. */
const g = globalThis as unknown as { process?: { env: Record<string, string | undefined> } }
g.process ??= { env: {} }
g.process.env.BETTER_AUTH_SECRET ??= 'test-files-secret'

beforeEach(() => {
  vi.stubEnv('APP_MODE', '')
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(NOW))
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const hex = (): string => uuid().replace(/-/g, '').padEnd(64, '0')

/** One accepted call of `credential` by `profile`, as machine auth counts it. */
const call = (t: T, profile: Pick<Doc<'profiles'>, 'id'>, credential: string, name = credential) =>
  t.run((ctx) =>
    recordApiCall(ctx, {
      profile_id: profile.id,
      credential_id: credential,
      credential_name: name,
    }),
  )

const all = <Table extends 'billing_usage' | 'billing_usage_accounts' | 'billing_month_totals'>(
  t: T,
  table: Table,
) => t.run((ctx) => ctx.db.query(table).collect())

/** A usage row as releases before ranks stored it. */
const plantLegacyUsage = (
  t: T,
  row: Pick<Doc<'billing_usage'>, 'org_id' | 'profile_id' | 'credential_id' | 'period_start'> & {
    calls: number
    credential_name?: string
  },
) => t.run((ctx) => ctx.db.insert('billing_usage', { credential_name: row.credential_id, ...row }))

/** Checks that bucket `period` of organization `orgId` is ranked and that its
 * account rows, its total and its rank fields are exactly what its usage
 * rows give, and answers that total. */
async function expectExact(t: T, orgId: string, period: string): Promise<number> {
  const usage = (await all(t, 'billing_usage')).filter(
    (row) => row.org_id === orgId && row.period_start === period,
  )
  for (const row of usage)
    expect(row, row.credential_id).toMatchObject({
      neg_calls: -row.calls,
      name_key: nameKey(row.credential_name),
    })
  const perAccount: Record<string, number> = {}
  for (const row of usage)
    perAccount[row.profile_id] = (perAccount[row.profile_id] ?? 0) + row.calls
  const accounts = (await all(t, 'billing_usage_accounts')).filter(
    (row) => row.org_id === orgId && row.period_start === period,
  )
  expect(Object.fromEntries(accounts.map((row) => [row.profile_id, row.calls]))).toEqual(perAccount)
  const calls = usage.reduce((sum, row) => sum + row.calls, 0)
  expect(await t.run((ctx) => usageRanked(ctx, orgId, period))).toBe(true)
  expect(await t.run((ctx) => periodCalls(ctx, orgId, period))).toBe(calls)
  return calls
}

/** A live paid period for the organization, with its plan. */
async function paidPeriod(t: T, f: OrgFixture) {
  await t.run(async (ctx) => {
    const plan = uuid()
    await ctx.db.insert('billing_plans', {
      id: plan,
      name: 'Team',
      currency: 'usd',
      seat_price_cents: 100,
      minimum_seats: 5,
      storage_gb_per_seat: 1,
      minimum_storage_gb: 5,
      api_calls_per_seat: 25_000,
      api_block_size: 25_000,
      api_block_price_cents: 100,
      storage_block_price_cents: 100,
      archived: false,
      created_at: FREE,
    })
    await ctx.db.insert('billing_subscriptions', {
      id: uuid(),
      org_id: f.org.id,
      plan_id: plan,
      status: 'active',
      polar_subscription_id: 'provider-sub',
      current_period_start: PERIOD,
      current_period_end: END,
      billed_seats: 7,
      next_seats: 7,
      cancel_at_period_end: false,
      created_at: FREE,
      updated_at: FREE,
    })
  })
}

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

/* ------------------------------------------------------------- aggregates */

describe('API usage aggregates', () => {
  it('ranks every call’s row and counts it on its account and the month total', async () => {
    const t = newT()
    const f = await withOrg(t)
    for (let i = 0; i < 3; i++) await call(t, f.user, 'mcp_tokens:a', 'Cursor')
    await call(t, f.user, 'mcp_tokens:b', 'Raycast')
    for (let i = 0; i < 2; i++) await call(t, f.agent, 'agent_keys:c', 'GitHub Actions')
    for (let i = 0; i < 2; i++) await call(t, f.admin, 'oauth_connections:d', 'Claude')
    // another organization's calls stay its own
    await call(t, f.otherAdmin, 'mcp_tokens:e', 'Elsewhere')

    expect(await expectExact(t, f.org.id, MONTH)).toBe(8)
    expect(await expectExact(t, f.otherOrg.id, MONTH)).toBe(1)
    const shards = (await all(t, 'billing_month_totals')).filter((row) => row.org_id === f.org.id)
    expect(shards.map((row) => row.shard).sort()).toEqual(
      [...new Set([f.user, f.agent, f.admin].map((p) => monthShard(p.id)))].sort(),
    )
    // a calendar month keeps no billing_usage_totals row
    expect(await t.run((ctx) => ctx.db.query('billing_usage_totals').collect())).toEqual([])
  })

  it('counts a paid period on accounts and keeps its total in billing_usage_totals only', async () => {
    const t = newT()
    const f = await withOrg(t)
    await paidPeriod(t, f)
    for (let i = 0; i < 3; i++) await call(t, f.user, 'mcp_tokens:a', 'Cursor')
    await call(t, f.agent, 'agent_keys:c', 'GitHub Actions')
    expect(await expectExact(t, f.org.id, PERIOD)).toBe(4)
    expect(await all(t, 'billing_month_totals')).toEqual([])
    const totals = await t.run((ctx) => ctx.db.query('billing_usage_totals').collect())
    expect(totals.map((row) => [row.period_start, row.calls])).toEqual([[PERIOD, 4]])
  })

  it('counts a REST call through machine auth', async () => {
    const t = newT()
    const f = await withOrg(t)
    const secret = `qvt_${uuid().replace(/-/g, '')}${'0'.repeat(16)}`
    await createToken(t, f.user, 'Shell', f.user.id, await sha256hex(secret))
    for (let i = 0; i < 2; i++) {
      const response = await (
        t as unknown as { fetch(path: string, init?: FetchInit): Promise<{ status: number }> }
      ).fetch('/v1/me', { method: 'GET', headers: { Authorization: `Bearer ${secret}` } })
      expect(response.status).toBe(200)
    }
    expect(await expectExact(t, f.org.id, MONTH)).toBe(2)
    const [row] = await all(t, 'billing_usage')
    expect(row).toMatchObject({ credential_name: 'Shell', name_key: 'shell', neg_calls: -2 })
  })

  it('adds all the calls of a row stored before ranks at its next call, and only then', async () => {
    const t = newT()
    const f = await withOrg(t)
    await plantLegacyUsage(t, {
      org_id: f.org.id,
      profile_id: f.user.id,
      credential_id: 'mcp_tokens:a',
      period_start: MONTH,
      calls: 5,
    })
    await plantLegacyUsage(t, {
      org_id: f.org.id,
      profile_id: f.agent.id,
      credential_id: 'agent_keys:c',
      period_start: MONTH,
      calls: 4,
    })
    // not complete, so no reader may take the month's total from its shards
    expect(await t.run((ctx) => usageRanked(ctx, f.org.id, MONTH))).toBe(false)
    expect(await t.run((ctx) => periodCalls(ctx, f.org.id, MONTH))).toBeNull()

    await call(t, f.user, 'mcp_tokens:a')
    const accounts = await all(t, 'billing_usage_accounts')
    expect(accounts.map((row) => [row.profile_id, row.calls])).toEqual([[f.user.id, 6]])
    expect(await t.run((ctx) => usageRanked(ctx, f.org.id, MONTH, f.user.id))).toBe(true)
    expect(await t.run((ctx) => usageRanked(ctx, f.org.id, MONTH, f.agent.id))).toBe(false)
    expect(await t.run((ctx) => periodCalls(ctx, f.org.id, MONTH))).toBeNull()
    // the next call adds one
    await call(t, f.user, 'mcp_tokens:a')
    expect((await all(t, 'billing_usage_accounts'))[0].calls).toBe(7)
  })

  it('keeps the calls of a deleted credential and a removed account', async () => {
    const t = newT()
    const f = await withOrg(t)
    const { id } = await createToken(t, f.user, 'Zapier')
    for (let i = 0; i < 3; i++) await call(t, f.user, `mcp_tokens:${id}`, 'Zapier')
    await call(t, f.admin, 'mcp_tokens:kept', 'Kept')
    const before = await all(t, 'billing_usage_accounts')
    await as(t, f.user).mutation(api.tokens.deleteMcpToken, { id })
    await as(t, f.admin).mutation(api.profiles.remove, { org_id: f.org.id, id: f.user.id })
    expect(await t.run((ctx) => ctx.db.get(f.user._id))).toBeNull()
    expect(await all(t, 'billing_usage_accounts')).toEqual(before)
    expect(await expectExact(t, f.org.id, MONTH)).toBe(4)
  })

  it('reads credentials by calls descending, then name, ties broken by credential, and accounts by calls', async () => {
    const t = newT()
    const f = await withOrg(t)
    const calls: [Doc<'profiles'>, string, string, number][] = [
      [f.user, 'mcp_tokens:2', 'beta', 3],
      [f.user, 'mcp_tokens:1', 'Alpha', 3],
      [f.agent, 'agent_keys:9', 'zeta', 1],
      [f.admin, 'oauth_connections:5', 'Émile', 1],
      [f.admin, 'oauth_connections:4', 'emile', 1],
      [f.agent, 'agent_keys:8', 'Gamma', 2],
    ]
    for (const [profile, credential, name, n] of calls)
      for (let i = 0; i < n; i++) await call(t, profile, credential, name)
    const ranked = await t.run((ctx) =>
      ctx.db
        .query('billing_usage')
        .withIndex('by_org_period_rank', (q) => q.eq('org_id', f.org.id).eq('period_start', MONTH))
        .collect(),
    )
    expect(ranked.map((row) => row.credential_id)).toEqual([
      'mcp_tokens:1',
      'mcp_tokens:2',
      'agent_keys:8',
      'oauth_connections:4',
      'oauth_connections:5',
      'agent_keys:9',
    ])
    const agent = await t.run((ctx) =>
      ctx.db
        .query('billing_usage')
        .withIndex('by_org_period_profile_rank', (q) =>
          q.eq('org_id', f.org.id).eq('period_start', MONTH).eq('profile_id', f.agent.id),
        )
        .collect(),
    )
    expect(agent.map((row) => row.credential_name)).toEqual(['Gamma', 'zeta'])
    const accounts = await t.run((ctx) =>
      ctx.db
        .query('billing_usage_accounts')
        .withIndex('by_org_period_calls', (q) => q.eq('org_id', f.org.id).eq('period_start', MONTH))
        .order('desc')
        .collect(),
    )
    expect(accounts.map((row) => [row.profile_id, row.calls])).toEqual([
      [f.user.id, 6],
      [f.agent.id, 3],
      [f.admin.id, 2],
    ])
  })

  it('spreads a month total over its shards by profile', () => {
    // fixed ids, so the spread never depends on chance
    const ids = Array.from(
      { length: 64 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    )
    const shards = ids.map(monthShard)
    expect(ids.map(monthShard)).toEqual(shards)
    for (const shard of shards)
      expect(Number.isInteger(shard) && shard >= 0 && shard < MONTH_TOTAL_SHARDS).toBe(true)
    expect(new Set(shards).size).toBe(MONTH_TOTAL_SHARDS)
  })

  it('never lets a new seat take the id of a removed account its usage still names', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const t = newT()
    const f = await withOrg(t)
    const seat = (org_id: string, id: string, admin: Doc<'profiles'>) =>
      as(t, admin).mutation(api.profiles.create, {
        org_id,
        id,
        name: 'Returning',
        email: `returning-${uuid().slice(0, 8)}@testbed.test`,
        org_role: 'user',
        kind: 'person',
        color: '#7a7ad0',
      })
    const id = uuid()
    await seat(f.org.id, id, f.admin)
    await call(t, { id }, 'mcp_tokens:old', 'Old token')
    await as(t, f.admin).mutation(api.profiles.remove, { org_id: f.org.id, id })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    // the removal is over, so only the usage still names the id
    expect(await t.run((ctx) => ctx.db.query('profile_removals').collect())).toEqual([])
    await expect(seat(f.org.id, id, f.admin)).rejects.toThrow(/already exists/)
    expect(await all(t, 'billing_usage_accounts')).toMatchObject([{ profile_id: id, calls: 1 }])
    // another organization keeps its own accounts, so the id is free there
    await seat(f.otherOrg.id, id, f.otherAdmin)
    await call(t, { id }, 'mcp_tokens:new', 'New token')
    const accounts = await all(t, 'billing_usage_accounts')
    expect(accounts.map((row) => [row.org_id, row.profile_id, row.calls])).toEqual([
      [f.org.id, id, 1],
      [f.otherOrg.id, id, 1],
    ])
    // a fresh id in the first organization is fine
    await seat(f.org.id, uuid(), f.admin)
  })

  it('answers no total for an ISO bucket with usage rows and no totals row', async () => {
    const t = newT()
    const f = await withOrg(t)
    expect(await t.run((ctx) => periodCalls(ctx, f.org.id, FREE))).toBe(0)
    await plantLegacyUsage(t, {
      org_id: f.org.id,
      profile_id: f.user.id,
      credential_id: 'mcp_tokens:a',
      period_start: FREE,
      calls: 2,
    })
    expect(await t.run((ctx) => periodCalls(ctx, f.org.id, FREE))).toBeNull()
    await t.run((ctx) =>
      ctx.db.insert('billing_usage_totals', {
        org_id: f.org.id,
        period_start: FREE,
        calls: 2,
        reported_api_blocks: 0,
      }),
    )
    expect(await t.run((ctx) => periodCalls(ctx, f.org.id, FREE))).toBe(2)
  })
})

/* ------------------------------------------------------------- backfill */
