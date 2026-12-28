import { afterEach, expect, it, vi } from 'vitest'
import { api, components, internal } from '../_generated/api'
import { newOrgDefaults } from '../model/orgs'
import {
  expectRefusal,
  newT,
  plantLogins,
  plantSeat,
  runInAuth,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'

const email = 'alex@testbed.test'
const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47'
const now = '2026-01-01T00:00:00.000Z'

afterEach(() => {
  vi.unstubAllGlobals()
})

async function session(t: T, userId: string, company?: string) {
  const at = Date.parse(now)
  const accountId = uuid()
  const providerId = company === tenant ? 'microsoft' : 'google'
  const sessionId = await runInAuth(t, async (ctx) => {
    const data = { userId, createdAt: at, updatedAt: at }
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

async function protectDomain(t: T, org_id: string) {
  await t.run((ctx) =>
    ctx.db.insert('sign_in_domains', {
      org_id,
      domain: 'testbed.test',
      requirement: { method: 'microsoft', company: tenant },
      version: uuid(),
    }),
  )
}

it('allows only a work-signed-in admin to require the Google domain confirmed at sign-in', async () => {
  const t = newT()
  const { org, admin, user } = await withOrg(t)
  const org_id = org.id
  const domain = 'testbed.test'
  const add = { org_id, domain, method: 'google' as const }
  const password = await session(t, admin.auth_user_id!)
  const google = await session(t, admin.auth_user_id!, domain)
  const member = await session(t, user.auth_user_id!, domain)
  await expectRefusal(member.query(api.signIn.settings, { org_id }), 'forbidden')
  await expectRefusal(member.action(api.signIn.requireMethod, add), 'forbidden')
  await expectRefusal(password.action(api.signIn.requireMethod, add), 'rule')
  await expectRefusal(
    google.action(api.signIn.requireMethod, { ...add, domain: 'other.test' }),
    'rule',
  )
  await expectRefusal(
    google.action(api.signIn.requireMethod, { ...add, method: 'microsoft' }),
    'rule',
  )
  expect(await google.query(api.signIn.domains, { org_id })).toEqual([])
  await google.action(api.signIn.requireMethod, { ...add, domain: ' TestBed.Test ' })
  expect(await member.query(api.signIn.domains, { org_id })).toEqual([{ domain, method: 'google' }])
  await expectRefusal(password.query(api.signIn.domains, { org_id }), 'forbidden')
  const {
    domains: [enabled],
  } = await google.query(api.signIn.settings, { org_id })
  const remove = { org_id, domain, version: enabled.version }
  await expectRefusal(member.mutation(api.signIn.removeDomain, remove), 'forbidden')
  await google.mutation(api.signIn.removeDomain, remove)
  expect(await password.query(api.signIn.domains, { org_id })).toEqual([])
  await google.action(api.signIn.requireMethod, add)
  await expectRefusal(google.mutation(api.signIn.removeDomain, remove), 'rule')
})

it('checks each Microsoft domain against the signed-in directory and fails closed on errors', async () => {
  const t = newT()
  const { org, admin } = await withOrg(t)
  const org_id = org.id
  const ms = await session(t, admin.auth_user_id!, tenant)
  const add = (domain: string) =>
    ms.action(api.signIn.requireMethod, { org_id, domain, method: 'microsoft' })
  const lookup = vi.fn()
  vi.stubGlobal('fetch', lookup)
  await expectRefusal(add('localhost/path'), 'rule')
  expect(lookup).not.toHaveBeenCalled()
  const metadata = (id: string) => ({
    ok: true,
    json: async () => ({ issuer: `https://login.microsoftonline.com/${id}/v2.0` }),
  })
  lookup.mockResolvedValueOnce(metadata(uuid())).mockRejectedValueOnce(new Error('offline'))
  await expectRefusal(add('other.test'), 'rule')
  await expectRefusal(add('testbed.test'), 'rule')
  expect(await ms.query(api.signIn.domains, { org_id })).toEqual([])
  lookup.mockResolvedValue(metadata(tenant))
  await add('testbed.test')
  await add('studio.test')
  expect(lookup).toHaveBeenLastCalledWith(
    'https://login.microsoftonline.com/studio.test/v2.0/.well-known/openid-configuration',
    expect.objectContaining({ redirect: 'error' }),
  )
  expect(await ms.query(api.signIn.domains, { org_id })).toEqual([
    { domain: 'studio.test', method: 'microsoft' },
    { domain: 'testbed.test', method: 'microsoft' },
  ])
})

it('keeps an invited admin’s home until a work session claims and pins its directory', async () => {
  const t = newT()
  const { org, otherOrg } = await withOrg(t)
  const [userId] = await plantLogins(t, [{ name: 'Alex', email }])
  const password = await session(t, userId)
  const google = await session(t, userId, 'testbed.test')
  const home = await plantSeat(t, {
    org_id: org.id,
    email,
    org_role: 'admin',
    sign_in_method: 'google',
  })
  const required = [{ org_id: org.id, org_name: org.name, email, method: 'google' }]
  expect(await password.mutation(api.identity.claimMySeats)).toBe(0)
  expect(await password.query(api.identity.requiredSignIns)).toEqual(required)
  expect(await password.query(api.identity.companyOrganizationStatus)).toBe('none')
  expect(await password.query(api.workspace.root, {})).toEqual({
    deleting: false,
    create: 'confirm_guest',
  })
  await expectRefusal(password.mutation(api.identity.createOrganization, { name: 'Next' }), 'rule')

  const later = await plantSeat(t, {
    org_id: otherOrg.id,
    email,
    created_at: '2026-01-02T00:00:00.000Z',
  })
  expect(await password.mutation(api.identity.claimMySeats)).toBe(1)
  expect(await password.query(api.workspace.root, {})).toMatchObject({
    myProfileIds: [later.id],
    profiles: [{ org_role: 'guest' }],
    create: 'confirm_guest',
  })
  expect(await google.mutation(api.identity.claimMySeats)).toBe(1)
  expect(await google.query(api.identity.requiredSignIns)).toEqual([])
  expect(await t.run((ctx) => ctx.db.get(home._id))).toMatchObject({
    auth_user_id: userId,
    org_role: 'admin',
    sign_in_company: 'testbed.test',
  })
  const foreign = await session(t, userId, 'other.test')
  expect(await foreign.query(api.identity.requiredSignIns)).toEqual(required)
  expect(await password.query(api.identity.requiredSignIns)).toEqual(required)
  await expectRefusal(password.query(api.billing.status, { org_id: org.id }), 'forbidden')
  expect(await google.query(api.billing.status, { org_id: org.id })).toMatchObject({
    writable: true,
  })
})

it('lets an invited admin choose a separate home and join the company only as a guest', async () => {
  const t = newT()
  const { org, admin, user, viewer, team } = await withOrg(t)
  const [userId] = await plantLogins(t, [{ name: 'Alex', email }])
  const password = await session(t, userId)
  await t.run((ctx) =>
    ctx.db.patch(admin._id, { email, auth_user_id: undefined, accepted_at: undefined }),
  )
  await protectDomain(t, org.id)
  const create = (accept_guest: boolean) =>
    password.mutation(api.identity.createOrganization, { name: 'Next', accept_guest })
  await expectRefusal(create(false), 'rule')
  const orgId = await create(true)
  expect(await password.query(api.workspace.root, {})).toMatchObject({
    create: 'blocked',
    profiles: [{ org_id: orgId, org_role: 'admin' }],
  })
  await expectRefusal(create(true), 'rule', /already belong/)
  const memberships = () =>
    t.run((ctx) =>
      ctx.db
        .query('team_members')
        .withIndex('by_profile', (q) => q.eq('profile_id', admin.id))
        .collect(),
    )
  expect(await password.mutation(api.identity.claimMySeats)).toBe(0)
  expect(await t.run((ctx) => ctx.db.get(admin._id))).toMatchObject({ org_role: 'admin' })
  expect(await memberships()).toMatchObject([{ team_id: team.id }])
  const microsoft = await session(t, userId, tenant)
  expect(await microsoft.mutation(api.identity.claimMySeats)).toBe(1)
  expect(await t.run((ctx) => ctx.db.get(admin._id))).toMatchObject({
    auth_user_id: userId,
    org_role: 'guest',
  })
  expect(await memberships()).toEqual([])
  expect(await t.run((ctx) => ctx.db.get(user._id))).toMatchObject({ org_role: 'user' })
  expect(await t.run((ctx) => ctx.db.get(viewer._id))).toMatchObject({ org_role: 'viewer' })
})

it('applies the current domain rule to billing and deletion even with a different seat method', async () => {
  const t = newT()
  const { admin, org } = await withOrg(t)
  const org_id = org.id
  const auth_user_id = admin.auth_user_id!
  const google = await session(t, auth_user_id, 'testbed.test')
  const microsoft = await session(t, auth_user_id, tenant)
  await t.run((ctx) => ctx.db.patch(admin._id, { sign_in_method: 'google' }))
  await google.mutation(api.identity.claimMySeats)
  expect(await google.query(internal.billing.adminContext, { org_id })).toMatchObject({
    auth_user_id,
  })
  await protectDomain(t, org_id)
  expect(await google.query(api.identity.requiredSignIns)).toEqual([
    { org_id, org_name: org.name, email: admin.email, method: 'microsoft' },
  ])
  await expectRefusal(google.query(internal.billing.adminContext, { org_id }), 'forbidden')
  await expectRefusal(
    google.action(api.orgRemovals.request, { org_id, confirm: org.slug }),
    'forbidden',
  )
  await expectRefusal(
    google.mutation(internal.orgRemovals.recordRequest, { org_id, auth_user_id }),
    'forbidden',
  )
  expect(await microsoft.query(internal.billing.adminContext, { org_id })).toMatchObject({
    auth_user_id,
  })
  await microsoft.action(api.orgRemovals.request, { org_id, confirm: org.slug })
  expect(await microsoft.query(api.orgRemovals.state, { org_id })).toMatchObject({
    deletion: { reason: 'requested' },
  })
})

it('changes names and retention only on seats and invitations this session can open', async () => {
  const t = newT()
  const { user, org, otherOrg } = await withOrg(t)
  const password = await session(t, user.auth_user_id!)
  const guest = await plantSeat(t, {
    org_id: otherOrg.id,
    email: user.email,
    auth_user_id: user.auth_user_id,
    org_role: 'guest',
    accepted_at: now,
  })
  const invitingOrg = uuid()
  await t.run((ctx) =>
    ctx.db.insert('organizations', {
      id: invitingOrg,
      name: 'Inviting organization',
      slug: 'inviting-org',
      ...newOrgDefaults(now),
    }),
  )
  const invitation = await plantSeat(t, {
    org_id: invitingOrg,
    email: user.email,
    sign_in_method: 'google',
    message_retention_days: 7,
  })
  await protectDomain(t, org.id)
  await password.mutation(api.profiles.setDisplayName, { name: 'Updated' })
  await password.mutation(api.profiles.setMessageRetention, { days: 30 })
  expect(await t.run((ctx) => ctx.db.get(guest._id))).toMatchObject({
    name: 'Updated',
    message_retention_days: 30,
  })
  expect(await t.run((ctx) => ctx.db.get(user._id))).toEqual(user)
  expect(await t.run((ctx) => ctx.db.get(invitation._id))).toEqual(invitation)
})

it('omits inactive and deleting invitations and never discloses an invitation before verification', async () => {
  const t = newT()
  const { org, otherOrg } = await withOrg(t)
  const [userId] = await plantLogins(t, [{ name: 'Alex', email }])
  const password = await session(t, userId)
  await plantSeat(t, { org_id: org.id, email, sign_in_method: 'google' })
  await plantSeat(t, { org_id: otherOrg.id, email, sign_in_method: 'google', active: false })
  const verify = (emailVerified: boolean) =>
    runInAuth(t, async (ctx) => {
      const id = ctx.db.normalizeId('user', userId)
      if (id) await ctx.db.patch(id, { emailVerified })
    })
  await verify(false)
  expect(await password.query(api.identity.requiredSignIns)).toEqual([])
  await verify(true)
  expect(await password.query(api.identity.requiredSignIns)).toEqual([
    { org_id: org.id, org_name: org.name, email, method: 'google' },
  ])
  await t.run((ctx) =>
    ctx.db.insert('org_removals', {
      org_id: org.id,
      reason: 'requested',
      ended_at: now,
      delete_after: now,
      phase: 'profiles',
      created_at: now,
    }),
  )
  expect(await password.query(api.identity.requiredSignIns)).toEqual([])
})

it('refuses recovery admins on a protected domain before creating a login and again at insertion', async () => {
  const t = newT()
  const { org, admin } = await withOrg(t)
  const org_id = org.id
  const actor = { auth_user_id: admin.auth_user_id!, email: admin.email! }
  await t.run((ctx) =>
    ctx.db.insert('platform_admins', {
      auth_user_id: actor.auth_user_id,
      note: 'Operator',
      created_at: now,
    }),
  )
  const operator = t.withIdentity({ subject: actor.auth_user_id })
  await protectDomain(t, org_id)
  await expectRefusal(
    t.mutation(internal.adminAuth.insertBreakGlass, {
      org_id,
      email,
      name: 'Recovery Admin',
      auth_user_id: 'recovery',
      actor,
    }),
    'rule',
  )
  await expectRefusal(operator.action(api.adminAuth.createBreakGlass, { org_id, email }), 'rule')
  expect(await runInAuth(t, (ctx) => ctx.db.query('user').collect())).not.toContainEqual(
    expect.objectContaining({ email }),
  )
  expect(await t.run((ctx) => ctx.db.query('platform_audit_log').collect())).toEqual([])
})
