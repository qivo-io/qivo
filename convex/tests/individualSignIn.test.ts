import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, components, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import {
  as,
  expectRefusal,
  NOW,
  newT,
  plantSeat,
  runInAuth,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'

const start = Date.parse(NOW)
const domain = 'testbed.test'
const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: start })
})

afterEach(() => {
  vi.useRealTimers()
})

async function session(t: T, seat: Doc<'profiles'>, company?: string) {
  const userId = seat.auth_user_id!
  const accountId = uuid()
  const providerId = company === domain ? 'google' : 'microsoft'
  const sessionId = await runInAuth(t, async (ctx) => {
    const data = { userId, createdAt: Date.now(), updatedAt: Date.now() }
    if (company) await ctx.db.insert('account', { ...data, providerId, accountId })
    return ctx.db.insert('session', { ...data, token: uuid(), expiresAt: Date.UTC(2100, 0) })
  })
  if (company)
    await t.mutation(components.betterAuth.sessions.attestWorkIdentity, {
      userId,
      sessionId,
      providerId,
      accountId,
      company,
    })
  return t.withIdentity({ subject: userId, sessionId })
}

it('shows admins the saved individual method even when a domain takes priority', async () => {
  const t = newT()
  const { admin, guest, org } = await withOrg(t)
  const org_id = org.id
  const google = await session(t, admin, domain)
  await t.run((ctx) =>
    ctx.db.patch(guest._id, { sign_in_method: 'microsoft', sign_in_company: tenant }),
  )
  await google.action(api.signIn.requireMethod, { org_id, domain, method: 'google' })
  const read = (id: string) => google.query(api.people.get, { org_id, id })
  expect(await read(admin.id)).toMatchObject({ person: { sign_in_method: 'any' } })
  const result = await read(guest.id)
  expect(result).toMatchObject({ person: { sign_in_method: 'microsoft' } })
  expect(result).not.toHaveProperty('person.sign_in_company')
  await expectRefusal(
    google.mutation(api.signIn.setIndividual, {
      org_id,
      profile_id: guest.id,
      expected: 'microsoft',
      method: 'any',
    }),
    'rule',
  )
})

it.each([
  ['google', domain],
  ['microsoft', '7308aeb6-121d-4559-98d7-37418dc30f53'],
] as const)(
  'requires consent to replace the admin’s prior %s account when removing a domain',
  async (method, company) => {
    const t = newT()
    const { admin, user, org } = await withOrg(t)
    const org_id = org.id
    const version = uuid()
    const saved = { sign_in_method: method, sign_in_company: company, sign_in_version: uuid() }
    await t.run(async (ctx) => {
      await ctx.db.patch(admin._id, saved)
      await ctx.db.patch(user._id, saved)
      await ctx.db.insert('sign_in_domains', {
        org_id,
        domain,
        requirement: { method: 'microsoft', company: tenant },
        version,
      })
    })
    const microsoft = await session(t, admin, tenant)
    const remove = { org_id, domain, version }
    await expectRefusal(microsoft.mutation(api.signIn.removeDomain, remove), 'rule')
    await expectRefusal(
      microsoft.mutation(api.signIn.removeDomain, { ...remove, keep_own_method: false }),
      'rule',
    )
    expect((await microsoft.query(api.signIn.settings, { org_id })).domains).toEqual([
      { domain, method: 'microsoft', version, keep_own_method: true },
    ])
    const confirmed = { ...remove, keep_own_method: true }
    const previous = await session(t, admin, company)
    await expectRefusal(previous.mutation(api.signIn.removeDomain, confirmed), 'forbidden')
    const hash = 'a'.repeat(64)
    await microsoft.mutation(api.tokens.createMcpToken, {
      id: uuid(),
      profile_id: admin.id,
      name: 'Reports',
      token_prefix: 'qvt_0123456',
      token_hash: hash,
      access: 'read',
    })
    const lookup = () =>
      t.query(internal.machine.auth.lookupCredential, { hash, now: NOW, isAgent: false })
    expect(await lookup()).toMatchObject({ ok: true })
    await microsoft.mutation(api.signIn.removeDomain, confirmed)
    expect(await lookup()).toMatchObject({ ok: false, why: 'revoked' })
    expect((await microsoft.query(api.signIn.settings, { org_id })).domains).toEqual([])
    await expectRefusal(previous.query(api.signIn.domains, { org_id }), 'forbidden')
    const otherCompany = await session(t, admin, uuid())
    await expectRefusal(otherCompany.query(api.signIn.domains, { org_id }), 'forbidden')
    const member = await session(t, user, company)
    expect(await member.query(api.signIn.domains, { org_id })).toEqual([])
    const memberMicrosoft = await session(t, user, tenant)
    await expectRefusal(memberMicrosoft.query(api.signIn.domains, { org_id }), 'forbidden')
  },
)

it('rejects stale consent and only flags the admin’s own conflicting domain in settings', async () => {
  const t = newT()
  const { admin, org } = await withOrg(t)
  const org_id = org.id
  const version = uuid()
  const other = { domain: 'other.test', method: 'microsoft' as const, version: uuid() }
  await t.run(async (ctx) => {
    await ctx.db.patch(admin._id, { sign_in_method: 'google' })
    await ctx.db.insert('platform_admins', {
      auth_user_id: admin.auth_user_id!,
      note: 'Operator',
      created_at: NOW,
    })
    for (const rule of [other, { domain, version }]) {
      await ctx.db.insert('sign_in_domains', {
        org_id,
        domain: rule.domain,
        requirement: { method: 'microsoft', company: tenant },
        version: rule.version,
      })
    }
  })
  const microsoft = await session(t, admin, tenant)
  const read = async () => (await microsoft.query(api.signIn.settings, { org_id })).domains
  const ordinary = { domain, method: 'microsoft', version }
  expect(await read()).toEqual([other, { ...ordinary, keep_own_method: true }])
  const visible = [
    { domain: other.domain, method: 'microsoft' },
    { domain, method: 'microsoft' },
  ]
  expect(await microsoft.query(api.signIn.domains, { org_id })).toEqual(visible)
  expect(await microsoft.query(api.signIn.operatorDomains, { org_id })).toEqual(visible)
  await t.run((ctx) =>
    ctx.db.patch(admin._id, { sign_in_method: 'microsoft', sign_in_company: tenant }),
  )
  const remove = { org_id, domain, version }
  await expectRefusal(
    microsoft.mutation(api.signIn.removeDomain, { ...remove, keep_own_method: true }),
    'rule',
  )
  expect(await read()).toEqual([other, ordinary])
  await microsoft.mutation(api.signIn.removeDomain, remove)
  expect(await read()).toEqual([other])
})

it('limits individual changes to joined people in the admin’s organization and checks the address', async () => {
  const t = newT()
  const { admin, user, agent, otherAdmin, org } = await withOrg(t)
  const org_id = org.id
  const pending = await plantSeat(t, { org_id, email: 'waiting@example.com' })
  const args = { org_id, expected: 'any', method: 'google', profile_id: user.id } as const
  await expectRefusal(as(t, user).mutation(api.signIn.setIndividual, args), 'forbidden')
  const change = (profile_id: string) =>
    as(t, admin).mutation(api.signIn.setIndividual, { ...args, profile_id })
  await expectRefusal(change(otherAdmin.id), 'not_found')
  await expectRefusal(change(agent.id), 'rule')
  await expectRefusal(change(pending.id), 'rule')
  await t.run((ctx) => ctx.db.patch(user._id, { email: 'user@gmail.com' }))
  await expectRefusal(change(user.id), 'rule', /Google Workspace/)
})

it('requires the selected work sign-in for a guest and never revives older credentials', async () => {
  const t = newT()
  const { admin, guest, org } = await withOrg(t)
  const org_id = org.id
  const profile_id = guest.id
  const password = await session(t, guest)
  const google = await session(t, guest, domain)
  const microsoft = await session(t, guest, tenant)
  const token = {
    id: uuid(),
    profile_id,
    name: 'Reports',
    token_prefix: 'qvt_0123456',
    token_hash: 'a'.repeat(64),
    access: 'read' as const,
  }
  const lookup = (hash: string) =>
    t.query(internal.machine.auth.lookupCredential, { hash, now: NOW, isAgent: false })
  await password.mutation(api.tokens.createMcpToken, token)
  expect(await lookup(token.token_hash)).toMatchObject({ ok: true })
  const change = { org_id, profile_id, method: 'google', expected: 'any' } as const
  const actor = as(t, admin)
  expect(await actor.mutation(api.signIn.setIndividual, change)).toBeNull()
  await expectRefusal(
    actor.mutation(api.signIn.setIndividual, { ...change, method: 'any' }),
    'rule',
  )
  await expectRefusal(password.query(api.signIn.domains, { org_id }), 'forbidden')
  await expectRefusal(microsoft.query(api.signIn.domains, { org_id }), 'forbidden')
  expect(await google.query(api.signIn.domains, { org_id })).toEqual([])
  expect(await lookup(token.token_hash)).toMatchObject({ ok: false, why: 'revoked' })
  const next = { ...token, id: uuid(), token_hash: 'b'.repeat(64) }
  await google.mutation(api.tokens.createMcpToken, next)
  await actor.mutation(api.signIn.setIndividual, { ...change, method: 'any', expected: 'google' })
  expect(await password.query(api.signIn.domains, { org_id })).toEqual([])
  expect(await lookup(token.token_hash)).toMatchObject({ ok: false, why: 'revoked' })
  expect(await lookup(next.token_hash)).toMatchObject({ ok: true })
  await actor.mutation(api.signIn.setIndividual, change)
  expect(await lookup(next.token_hash)).toMatchObject({ ok: false, why: 'revoked' })
  const companyAdmin = await session(t, admin, domain)
  await companyAdmin.action(api.signIn.requireMethod, { org_id, domain, method: 'google' })
  const current = { ...token, id: uuid(), token_hash: 'c'.repeat(64) }
  await google.mutation(api.tokens.createMcpToken, current)
  const {
    domains: [active],
  } = await companyAdmin.query(api.signIn.settings, { org_id })
  await companyAdmin.mutation(api.signIn.removeDomain, { org_id, domain, version: active.version })
  expect(await lookup(current.token_hash)).toMatchObject({ ok: true })
  await actor.mutation(api.signIn.setIndividual, {
    ...change,
    method: 'microsoft',
    expected: 'google',
  })
  expect(await lookup(current.token_hash)).toMatchObject({ ok: false, why: 'revoked' })
  expect(await microsoft.query(api.signIn.domains, { org_id })).toEqual([])
})

async function beginSwitch() {
  const t = newT()
  const { admin, user, org } = await withOrg(t)
  const org_id = org.id
  const profile_id = admin.id
  const google = await session(t, admin, domain)
  const oldMicrosoft = await session(t, admin, tenant)
  const args = { org_id, profile_id, method: 'google', expected: 'any' } as const
  expect(await google.mutation(api.signIn.setIndividual, args)).toBeNull()
  vi.setSystemTime(start + 1_000)
  const pending = await google.mutation(api.signIn.setIndividual, {
    ...args,
    method: 'microsoft',
    expected: 'google',
  })
  if (!pending) throw new Error('The previous work sign-in must stay required until proof')
  vi.setSystemTime(start + 2_000)
  const microsoft = await session(t, admin, tenant)
  return { t, admin, user, org_id, google, oldMicrosoft, microsoft, pending }
}

it('switches the only admin with fresh proof from the same account and keeps the company on a repeat save', async () => {
  const { t, admin, user, org_id, google, oldMicrosoft, microsoft, pending } = await beginSwitch()
  const password = await session(t, admin)
  const other = await session(t, user, tenant)
  const settings = { org_id, id: admin.id }
  expect(await google.query(api.people.get, settings)).toMatchObject({
    person: { sign_in_method: 'google' },
  })
  await expectRefusal(microsoft.query(api.people.get, settings), 'forbidden')
  for (const login of [password, google, oldMicrosoft, other])
    await expectRefusal(login.mutation(api.signIn.finishSwitch, pending), 'rule')
  await expectRefusal(
    microsoft.mutation(api.signIn.finishSwitch, { ticket: pending.ticket.slice(2) }),
    'rule',
  )
  expect(await microsoft.mutation(api.signIn.finishSwitch, pending)).toBeNull()
  await expectRefusal(microsoft.mutation(api.signIn.finishSwitch, pending), 'rule')
  await expectRefusal(google.query(api.people.get, settings), 'forbidden')
  expect(await microsoft.query(api.people.get, settings)).toMatchObject({
    person: { sign_in_method: 'microsoft' },
  })
  await microsoft.mutation(api.signIn.setIndividual, {
    org_id,
    profile_id: admin.id,
    expected: 'microsoft',
    method: 'microsoft',
  })
  const foreign = await session(t, admin, uuid())
  await expectRefusal(foreign.query(api.people.get, settings), 'forbidden')
  await microsoft.mutation(api.signIn.setIndividual, {
    org_id,
    profile_id: admin.id,
    expected: 'microsoft',
    method: 'any',
  })
  await google.mutation(api.signIn.setIndividual, {
    org_id,
    profile_id: admin.id,
    expected: 'any',
    method: 'google',
  })
  await expectRefusal(microsoft.mutation(api.signIn.finishSwitch, pending), 'rule')
})

it('rejects a switch after the admin loses authority, deletion starts or ten minutes elapse', async () => {
  const { t, admin, org_id, microsoft, pending, google } = await beginSwitch()
  const finish = () => microsoft.mutation(api.signIn.finishSwitch, pending)
  await t.run((ctx) => ctx.db.patch(admin._id, { org_role: 'user' }))
  await expectRefusal(finish(), 'rule')
  const removal = await t.run(async (ctx) => {
    await ctx.db.patch(admin._id, { org_role: 'admin' })
    return ctx.db.insert('org_removals', {
      org_id,
      reason: 'requested',
      ended_at: NOW,
      delete_after: NOW,
      created_at: NOW,
    })
  })
  await expectRefusal(finish(), 'forbidden', /read-only/)
  await t.run((ctx) => ctx.db.delete(removal))
  vi.setSystemTime(start + 601_000)
  await expectRefusal(finish(), 'rule')
  expect(await google.query(api.signIn.domains, { org_id })).toEqual([])
})

it('rejects a switch after a domain requirement was added and removed', async () => {
  const { google, org_id, microsoft, pending } = await beginSwitch()
  await google.action(api.signIn.requireMethod, { org_id, domain, method: 'google' })
  const {
    domains: [active],
  } = await google.query(api.signIn.settings, { org_id })
  await google.mutation(api.signIn.removeDomain, { org_id, domain, version: active.version })
  await expectRefusal(microsoft.mutation(api.signIn.finishSwitch, pending), 'rule')
  expect(await google.query(api.signIn.domains, { org_id })).toEqual([])
})
