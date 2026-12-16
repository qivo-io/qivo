import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import { sha256hex } from '../machine/auth'
import { as, expectRefusal, newT, type T, uuid, withOrg } from './helpers.setup'
import { keyOrg } from './nameKeys.setup'

const START = '2026-09-01T00:00:00.000Z'
const NOW = '2026-09-20T12:00:00.000Z'
const END = '2026-10-01T00:00:00.000Z'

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
  const t = newT()
  const f = await withOrg(t)
  const org_id = f.org.id
  await keyOrg(t, org_id)
  const owner = as(t, f.user)
  const agent_id = await owner.mutation(api.personalAgents.create, { org_id, name: 'Research' })
  const second = await owner.mutation(api.personalAgents.create, { org_id, name: 'Editor' })
  const plan_id = uuid()
  await t.run(async (ctx) => {
    await ctx.db.insert('billing_plans', {
      id: plan_id,
      name: 'Team',
      currency: 'usd',
      seat_price_cents: 500,
      minimum_seats: 5,
      storage_gb_per_seat: 2,
      minimum_storage_gb: 5,
      api_calls_per_seat: 1,
      api_block_size: 2,
      api_block_price_cents: 100,
      storage_block_price_cents: 100,
      polar_product_id: uuid(),
      archived: false,
      created_at: START,
    })
    await ctx.db.insert('billing_settings', { key: 'default', default_plan_id: plan_id })
  })
  return { t, f, org_id, owner, agent_id, second, plan_id, admin: as(t, f.admin) }
}

const call = async (t: T, secret: string) => {
  const http = t as unknown as {
    fetch(
      path: string,
      init: { method: string; headers: Record<string, string> },
    ): Promise<Response>
  }
  const response = await http.fetch('/v1/me', {
    method: 'GET',
    headers: { Authorization: `Bearer ${secret}` },
  })
  return response.status
}

async function credentials() {
  const data = await fixture()
  const { f, org_id, owner, agent_id, second, admin } = data
  const id = uuid()
  const key = async (agent: string, name: string, keyId = uuid()) => {
    const secret = `qva_${uuid().replaceAll('-', '')}`
    const args = {
      org_id,
      agent_id: agent,
      id: keyId,
      name,
      key_hash: await sha256hex(secret),
      key_prefix: `${secret.slice(0, 7)}...${secret.slice(-5)}`,
    }
    if (agent === f.agent.id) await admin.mutation(api.tokens.createAgentKey, args)
    else await owner.mutation(api.personalAgents.createKey, args)
    return { id: keyId, secret }
  }
  const personal = await key(agent_id, 'Laptop', id)
  const sibling = await key(second, 'Desktop')
  const organization = await key(f.agent.id, 'Service')
  const token = `qvt_${uuid().replaceAll('-', '')}`
  await owner.mutation(api.tokens.createMcpToken, {
    profile_id: f.user.id,
    id,
    name: 'Phone',
    token_prefix: token.slice(0, 11),
    token_hash: await sha256hex(token),
    access: 'read',
  })
  return { ...data, personal, sibling, organization, token }
}

it('keeps personal agents out of fixture credential minting by ID and by name', async () => {
  const t = newT()
  const f = await withOrg(t)
  const profile_id = await as(t, f.user).mutation(api.personalAgents.create, {
    org_id: f.org.id,
    name: f.agent.name,
  })
  const mint = internal.machine.testing.mintCredential
  const key = {
    kind: 'agent_key',
    key_prefix: 'qva_fixture',
    key_hash: await sha256hex(uuid()),
    name: 'Contract pass',
    pending: true,
  } as const
  await expectRefusal(t.mutation(mint, { ...key, profile_id }), 'not_found')
  expect(await t.mutation(mint, { ...key, agent_name: f.agent.name })).toMatchObject({
    profile_id: f.agent.id,
  })
})

it('keeps active and retired personal agents out of checkout, renewal and both billing lists', async () => {
  const { t, f, owner, org_id, second, admin } = await fixture()
  await owner.mutation(api.personalAgents.retire, { org_id, agent_id: second })
  vi.stubEnv('BILLING_ENABLED', 'true')
  vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar_oat_hermetic_billing_tests')
  vi.stubEnv('POLAR_SERVER', 'sandbox')
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject({
    active_users: 5,
    inactive_users: 0,
    billable_users: 5,
    next_seats: 5,
    next_seat_amount_cents: 2500,
  })
  expect(await admin.query(api.billing.usageFigures, { org_id })).toMatchObject({
    included_calls: 5,
    included_storage_bytes: 10_000_000_000,
  })
  const bills = await admin.query(api.billing.accountList, { org_id, kind: 'billable' })
  if (bills.state !== 'ready') throw new Error('billable list not ready')
  expect(bills.rows.map((row) => row.profile_id).sort()).toEqual(
    [f.admin.id, f.user.id, f.viewer.id, f.guest.id, f.agent.id].sort(),
  )
  expect(
    await admin.query(api.billing.accountList, { org_id, kind: 'non_billable' }),
  ).toMatchObject({
    state: 'ready',
    rows: [],
  })
  expect(await t.mutation(internal.billingActions.reserveCheckout, { org_id })).toMatchObject({
    seats: 5,
  })
  expect(await t.mutation(internal.billingSync.claim, { org_id })).toMatchObject({ seats: 5 })
})

it('charges one pooled overage and keeps personal keys reviewable under the owner after retirement', async () => {
  const { t, f, org_id, plan_id, admin, owner, agent_id, token, personal, sibling, organization } =
    await credentials()
  await t.run((ctx) =>
    ctx.db.insert('billing_subscriptions', {
      id: uuid(),
      org_id,
      plan_id,
      status: 'active',
      polar_subscription_id: uuid(),
      current_period_start: START,
      current_period_end: END,
      billed_seats: 5,
      next_seats: 5,
      cancel_at_period_end: false,
      created_at: START,
      updated_at: START,
    }),
  )
  vi.stubEnv('BILLING_ENABLED', 'true')
  for (const secret of [organization.secret, token, token, token, personal.secret, personal.secret])
    expect(await call(t, secret)).toBe(200)
  await owner.mutation(api.personalAgents.retire, { org_id, agent_id })
  expect(await admin.query(api.billing.usageFigures, { org_id })).toMatchObject({
    calls: 6,
    included_calls: 5,
    api_overage_cents: 100,
  })
  expect(await admin.query(api.billing.apiAccounts, { org_id, period: START })).toMatchObject({
    state: 'ready',
    rows: [
      { profile_id: f.user.id, name: f.user.name, calls: 5 },
      { profile_id: f.agent.id, name: f.agent.name, calls: 1 },
    ],
  })
  const page = { org_id, kind: 'all', state: 'all' } as const
  const person = f.user.id
  expect(await admin.query(api.apiAccess.page, { ...page, person })).toMatchObject({
    state: 'ready',
    rows: [
      { id: personal.id, table: 'mcp_tokens', calls: 3, state: 'active' },
      { id: personal.id, table: 'agent_keys', calls: 2, state: 'revoked', profile_id: person },
      { id: sibling.id, table: 'agent_keys', calls: 0, state: 'active', profile_id: person },
    ],
  })
  expect(await admin.query(api.apiAccess.page, { ...page, person: agent_id })).toEqual({
    state: 'unknown_person',
  })
  expect(await admin.query(api.apiAccess.page, { ...page, search: 'Research' })).toMatchObject({
    state: 'ready',
    rows: [],
  })
  await admin.mutation(api.apiAccess.revoke, { org_id, table: 'agent_keys', id: sibling.id })
  expect(await call(t, sibling.secret)).toBe(401)
  expect(await call(t, token)).toBe(200)
  expect(await admin.query(api.billing.usageFigures, { org_id })).toMatchObject({
    calls: 7,
    api_overage_cents: 100,
  })
})

it('shares the owner’s last request across personal agents and keeps organization agents separate', async () => {
  const { t, f, admin, org_id, personal, sibling, organization, token } = await credentials()
  await t.run((ctx) =>
    ctx.db.insert('machine_rate_limits', {
      key: `profile:${f.user.id}`,
      window_start: Date.parse(NOW),
      count: 299,
    }),
  )
  expect(await call(t, personal.secret)).toBe(200)
  expect(await call(t, token)).toBe(429)
  expect(await call(t, sibling.secret)).toBe(429)
  expect(await call(t, organization.secret)).toBe(200)
  expect(await admin.query(api.billing.usageFigures, { org_id })).toMatchObject({ calls: 2 })
})

it('keeps calls on the removed human account when an organization agent reuses a key ID', async () => {
  const { t, f, admin, org_id, personal } = await credentials()
  expect(await call(t, personal.secret)).toBe(200)
  await admin.mutation(api.profiles.remove, { org_id, id: f.user.id })
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  const replacement = `qva_${uuid().replaceAll('-', '')}`
  await admin.mutation(api.tokens.createAgentKey, {
    org_id,
    agent_id: f.agent.id,
    id: personal.id,
    name: 'Replacement',
    key_hash: await sha256hex(replacement),
    key_prefix: `${replacement.slice(0, 7)}...${replacement.slice(-5)}`,
  })
  expect(await call(t, replacement)).toBe(200)
  const page = { org_id, period: 'month:2026-09', kind: 'agent_keys', state: 'all' } as const
  expect(await admin.query(api.apiAccess.page, { ...page, person: f.user.id })).toMatchObject({
    state: 'ready',
    person: { name: 'Removed user', removed: true, agent: false },
    rows: [{ id: personal.id, name: 'Laptop', calls: 1, agent: false, state: 'deleted' }],
  })
  expect(await admin.query(api.apiAccess.page, { ...page, person: f.agent.id })).toMatchObject({
    state: 'ready',
    rows: [
      { id: personal.id, name: 'Replacement', calls: 1, agent: true, state: 'active' },
      { name: 'Service', calls: 0 },
    ],
  })
  expect(await admin.query(api.billing.usageFigures, { org_id })).toMatchObject({ calls: 2 })
})

it('counts monthly activity by seat even when a personal agent wrote the changes', async () => {
  const { t, f, admin, org_id, agent_id, second } = await fixture()
  await t.run(async (ctx) => {
    await ctx.db.insert('platform_admins', {
      auth_user_id: f.admin.auth_user_id!,
      note: 'test',
      created_at: START,
    })
    for (const actor_id of [f.user.id, agent_id, second, f.agent.id])
      await ctx.db.insert('activity_events', {
        id: uuid(),
        org_id,
        actor_id,
        ts: NOW,
        verb: 'updated',
        target_type: 'project',
        target_id: f.meta.id,
        label: f.meta.name,
      })
  })
  const month = '2026-09'
  const table = await admin.action(api.usage.monthTable, { month })
  expect(table.rows.find((row) => row.org_id === org_id)?.counts).toMatchObject({
    billable: 5,
    agents: 1,
    active_people: 2,
    changes: 6,
  })
  const { people } = await admin.action(api.usage.orgPeople, { org_id, month })
  expect(people.map((p) => [p.profile_id, p.changes]).sort()).toEqual(
    [
      [f.user.id, 5],
      [f.agent.id, 1],
    ].sort(),
  )
})
