import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { BillingPlan } from '../lib/billingTypes'
import { enrollOrganization } from '../model/billing'
import { recordApiCall } from '../model/billingUsage'
import {
  as,
  expectRefusal,
  NOW,
  newT,
  plantLogins,
  runInAuth,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'
import { polarCatalog } from './polarCatalog.setup'
import { assertNoDanglingRefs } from './refs.setup'

const terms = {
  name: 'Standard',
  currency: 'usd',
  seat_price_cents: 200,
  minimum_seats: 5,
  storage_gb_per_seat: 1,
  minimum_storage_gb: 5,
  api_calls_per_seat: 25_000,
  api_block_size: 25_000,
  api_block_price_cents: 100,
  storage_block_price_cents: 100,
}

const free = {
  plan: { id: 'free', name: 'Free' },
  status: 'free',
  writable: true,
  billed_seats: 0,
  next_seats: 0,
  next_seat_amount_cents: 0,
  complimentary_until: null,
  checkout_due_at: null,
  can_grant_complimentary: false,
  checkout_available: false,
  portal_available: false,
  cancel_available: false,
  deletion: null,
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('BILLING_ENABLED', 'true')
  vi.stubEnv('APP_MODE', '')
  vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar_oat_hermetic_billing_tests')
  vi.stubEnv('POLAR_SERVER', 'sandbox')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function withOperator(t: T) {
  const [subject] = await plantLogins(t, [{ name: 'Operator', email: 'operator@testbed.test' }])
  await t.run((ctx) =>
    ctx.db.insert('platform_admins', { auth_user_id: subject, note: 'test', created_at: NOW }),
  )
  return t.withIdentity({ subject })
}

async function connectedPlan(t: T, name = terms.name) {
  const plan = {
    ...terms,
    name,
    id: uuid(),
    polar_product_id: uuid(),
    api_meter_id: uuid(),
    storage_meter_id: uuid(),
    created_at: NOW,
    archived: false,
  }
  await t.run((ctx) => ctx.db.insert('billing_plans', plan))
  return plan
}

async function pending() {
  const t = newT()
  const operator = await withOperator(t)
  const f = await withOrg(t)
  const org_id = f.org.id
  const plan = await connectedPlan(t)
  await operator.mutation(api.adminBilling.setDefaultPlan, { plan_id: plan.id })
  const sub = await t.run((ctx) => enrollOrganization(ctx, org_id))
  if (!sub) throw new Error('The organization was not enrolled on Standard.')
  const assignFree = () =>
    operator.mutation(api.adminBilling.assignPlan, { org_id, plan_id: 'free' })
  return { t, operator, f, org_id, sub, plan, assignFree, admin: as(t, f.admin) }
}

it('lets Qivo Admin create a Free organization without a paid plan or Polar', async () => {
  vi.stubEnv('POLAR_ACCESS_TOKEN', '')
  const t = newT()
  const operator = await withOperator(t)
  const create = { name: 'Brightwater Studio', plan_id: 'free', people: [] }
  await expectRefusal(
    operator.action(api.adminOrgs.createOrganization, { ...create, complimentary_months: 3 }),
    'rule',
  )
  const { org_id } = await operator.action(api.adminOrgs.createOrganization, create)
  expect(await operator.query(api.adminBilling.orgBilling, { org_id })).toMatchObject(free)
  expect(await operator.query(api.adminBilling.listPlans, {})).toMatchObject({
    plans: [],
    default_plan_id: null,
  })
  await assertNoDanglingRefs(t, 'created on Free')
})

it('keeps Free out of paid plan setup and self-service signup', async () => {
  const { t, operator, sub, assignFree } = await pending()
  await assignFree()
  await expectRefusal(
    operator.mutation(api.adminBilling.setDefaultPlan, { plan_id: 'free' }),
    'not_found',
  )
  await expectRefusal(
    operator.action(api.billingActions.connectPlan, {
      plan_id: 'free',
      polar_product_id: uuid(),
      api_meter_id: uuid(),
      storage_meter_id: uuid(),
    }),
    'not_found',
  )
  expect(await operator.query(api.adminBilling.listPlans, {})).toMatchObject({
    plans: [{ id: sub.plan_id, name: 'Standard' }],
    default_plan_id: sub.plan_id,
  })
  const [subject] = await plantLogins(t, [{ name: 'Avery', email: 'avery@example.test' }])
  const sessionId = await runInAuth(t, (ctx) =>
    ctx.db.insert('session', {
      userId: subject,
      token: uuid(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      expiresAt: Date.now() + 3_600_000,
    }),
  )
  const signup = t.withIdentity({ subject, sessionId })
  expect(await signup.query(api.billing.newOrganizationPrice, {})).toEqual({
    currency: 'usd',
    seat_price_cents: 200,
    minimum_seats: 5,
  })
  const org_id = await signup.mutation(api.identity.createOrganization, { name: 'Northstar' })
  expect(await signup.query(api.billing.details, { org_id })).toMatchObject({
    plan: { id: sub.plan_id },
    status: 'pending',
    writable: false,
    checkout_available: true,
    checkout_due_at: '2026-01-04T00:00:00.000Z',
  })
})

it('refuses a paid plan whose name would be confused with Free', async () => {
  const operator = await withOperator(newT())
  await expectRefusal(
    operator.action(api.billingActions.createPlan, { plan: { ...terms, name: ' fReE ' } }),
    'bad_request',
  )
})

it('only lets Qivo Admin unlock editing on Free and keeps project permissions intact', async () => {
  const { t, f, org_id, admin, assignFree } = await pending()
  await expectRefusal(
    admin.mutation(api.adminBilling.assignPlan, { org_id, plan_id: 'free' }),
    'forbidden',
  )
  const task = { org_id, id: uuid(), project_id: f.sub.id, title: 'Review the sensor data' }
  const user = as(t, f.user)
  await expectRefusal(user.mutation(api.issues.create, task), 'forbidden', /read-only/)
  await assignFree()
  vi.setSystemTime('2031-02-01T00:00:00.000Z')
  await t.mutation(internal.orgRemovals.startNoCheckout, { org_id })
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject({
    ...free,
    enabled: false,
  })
  expect(await user.mutation(api.issues.create, task)).toMatchObject({ id: task.id })
  await expectRefusal(
    as(t, f.viewer).mutation(api.issues.create, { ...task, id: uuid() }),
    'forbidden',
  )
  expect(await as(t, f.guest).query(api.billing.status, { org_id })).toMatchObject({
    writable: true,
    checkout_due_at: null,
  })
  await expectRefusal(user.query(api.billing.details, { org_id }), 'forbidden')
})

it('reports usage on Free without allowances, charges or payment requests', async () => {
  const { t, f, admin, org_id, assignFree } = await pending()
  await assignFree()
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  await expectRefusal(admin.action(api.billingActions.checkout, { org_id }), 'rule')
  await expectRefusal(admin.action(api.billingActions.portal, { org_id }), 'rule')
  await expectRefusal(admin.action(api.billingActions.cancelSubscription, { org_id }), 'rule')
  await t.action(internal.billingSync.reconcile, { org_id })
  expect(fetchMock).not.toHaveBeenCalled()
  await t.run(async (ctx) => {
    await ctx.db.insert('storage_org_totals', {
      org_id,
      bytes: 6_000_000_000,
      files: 900,
      revision: 1,
    })
    await recordApiCall(ctx, {
      profile_id: f.agent.id,
      credential_id: uuid(),
      credential_name: 'Relay',
    })
  })
  expect(await admin.query(api.billing.usageFigures, { org_id })).toMatchObject({
    calls: 1,
    storage_bytes: 6_000_000_000,
    included_calls: null,
    included_storage_bytes: null,
    api_overage_cents: 0,
    storage_overage_cents: 0,
    waived: true,
  })
  expect(await admin.query(api.apiAccess.summary, { org_id })).toMatchObject({
    summary: { calls: 1, included_calls: null, waived: true },
  })
  expect(await t.run((ctx) => ctx.db.query('billing_events').collect())).toEqual([])
})

it('replaces a timed grant with Free and stops deletion caused by its expiry', async () => {
  const { t, operator, admin, org_id, assignFree } = await pending()
  const grant = () => operator.mutation(api.adminBilling.grantComplimentary, { org_id, months: 1 })
  await grant()
  vi.setSystemTime('2026-02-01T00:00:00.000Z')
  await t.mutation(internal.orgRemovals.sweep, { lane: 'due' })
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject({
    writable: false,
    deletion: { reason: 'service_ended' },
  })
  await assignFree()
  await expectRefusal(grant(), 'rule')
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject(free)
})

it('keeps an admin-requested deletion in force after switching to Free', async () => {
  const { t, f, org_id, assignFree, admin } = await pending()
  const { delete_after } = await t.mutation(internal.orgRemovals.recordRequest, {
    org_id,
    auth_user_id: f.admin.auth_user_id!,
  })
  await assignFree()
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject({
    status: 'free',
    writable: false,
    deletion: { reason: 'requested', delete_after },
  })
})

it.each([
  [
    'checkout preparation',
    { checkout_lock: uuid(), checkout_lock_until: '2026-01-01T00:01:00.000Z' },
  ],
  ['unresolved checkout', { checkout_id: uuid(), checkout_expires_at: NOW }],
  ['active subscription', { status: 'active', polar_subscription_id: uuid() }],
  ['canceled subscription', { status: 'canceled', polar_subscription_id: uuid() }],
] as const)('blocks a switch to Free during %s', async (_, state) => {
  const { t, sub, assignFree } = await pending()
  await t.run((ctx) => ctx.db.patch(sub._id, state))
  await expectRefusal(assignFree(), 'rule')
  expect(await t.run((ctx) => ctx.db.get(sub._id))).toMatchObject({
    ...state,
    plan_id: sub.plan_id,
  })
})

function servePolarPlan(plan: BillingPlan) {
  const catalog = polarCatalog(plan)
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: string, { method }: { method: string }) => {
    const path = url.replace('https://sandbox-api.polar.sh/v1', '')
    calls.push(`${method} ${path}`)
    if (!catalog.has(path)) throw new Error(`unexpected Polar call ${method} ${path}`)
    return new Response(JSON.stringify(catalog.get(path)))
  })
  return () => {
    expect(calls).toContain(`GET /products/${plan.polar_product_id}`)
    expect(calls.filter((call) => !call.startsWith('GET '))).toEqual([])
  }
}

async function onFree() {
  const fixture = await pending()
  await fixture.assignFree()
  const { operator, org_id, plan } = fixture
  const checkReadsOnly = servePolarPlan(plan)
  const paid = { org_id, plan_id: plan.id, confirm_end_free: true }
  const endFree = () => operator.action(api.billingActions.assignRecoveryPlan, paid)
  return { ...fixture, paid, endFree, checkReadsOnly }
}

it('requires Qivo Admin confirmation and available checkout before ending Free', async () => {
  const { t, f, operator, org_id, admin, paid, endFree } = await onFree()
  const details = () => operator.query(api.adminBilling.orgBilling, { org_id })
  expect(await details()).toMatchObject({ ...free, enabled: true, can_assign_plan: true })
  await expectRefusal(admin.action(api.billingActions.assignRecoveryPlan, paid), 'forbidden')
  await expectRefusal(
    operator.action(api.billingActions.assignRecoveryPlan, { ...paid, confirm_end_free: false }),
    'rule',
  )
  await expectRefusal(
    operator.mutation(api.adminBilling.assignPlan, { org_id, plan_id: paid.plan_id }),
    'rule',
  )
  const disconnected = await operator.action(api.billingActions.createPlan, {
    plan: { ...terms, name: 'Standard 2027' },
  })
  await expectRefusal(
    operator.action(api.billingActions.assignRecoveryPlan, { ...paid, plan_id: disconnected }),
    'rule',
  )
  vi.stubEnv('BILLING_ENABLED', 'false')
  await expectRefusal(endFree(), 'rule')
  expect(await details()).toMatchObject({ ...free, can_assign_plan: false })
  vi.stubEnv('BILLING_ENABLED', 'true')
  await t.mutation(internal.orgRemovals.recordRequest, {
    org_id,
    auth_user_id: f.admin.auth_user_id!,
  })
  await expectRefusal(endFree(), 'rule')
  expect(await details()).toMatchObject({
    status: 'free',
    can_assign_plan: false,
    deletion: { reason: 'requested' },
  })
})

it('keeps Free writable with no deletion when Polar has archived the connected product', async () => {
  const { plan, admin, org_id, endFree } = await onFree()
  const checkReadsOnly = servePolarPlan({ ...plan, archived: true })
  await expectRefusal(endFree(), 'rule', /Polar product does not match/)
  checkReadsOnly()
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject(free)
})

it('checks replacement terms without charging or restarting the 30 days after Free', async () => {
  const { t, operator, org_id, plan, admin, endFree, checkReadsOnly } = await onFree()
  expect(await endFree()).toBeNull()
  checkReadsOnly()
  vi.setSystemTime('2026-01-20T00:00:00.000Z')
  const replacement = await connectedPlan(t, 'Standard 2027')
  const change = { org_id, plan_id: replacement.id }
  const replace = () =>
    operator.action(api.billingActions.assignRecoveryPlan, { ...change, confirm_end_free: false })
  const recovery = {
    status: 'pending',
    writable: false,
    billed_seats: 0,
    checkout_available: true,
    checkout_due_at: null,
    deletion: { reason: 'service_ended', delete_after: '2026-01-31T00:00:00.000Z' },
  }
  await expectRefusal(operator.mutation(api.adminBilling.assignPlan, change), 'rule')
  const checkMismatch = servePolarPlan({ ...replacement, seat_price_cents: 300 })
  await expectRefusal(replace(), 'rule', /Polar product does not match/)
  checkMismatch()
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject({
    ...recovery,
    plan: { id: plan.id },
  })
  const checkReplacement = servePolarPlan(replacement)
  expect(await replace()).toBeNull()
  checkReplacement()
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject({
    ...recovery,
    plan: { id: replacement.id },
  })
})

it('gives 30 days to export after Free ends and stops deletion when Free returns', async () => {
  const { t, f, org_id, admin, endFree, assignFree } = await onFree()
  vi.setSystemTime('2026-02-13T10:30:00.000Z')
  await endFree()
  const deletion = { reason: 'service_ended', delete_after: '2026-03-15T10:30:00.000Z' }
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject({
    plan: { name: 'Standard' },
    status: 'pending',
    writable: false,
    billed_seats: 0,
    checkout_available: true,
    checkout_due_at: null,
    deletion,
  })
  vi.setSystemTime('2026-03-15T10:29:59.999Z')
  await expectRefusal(endFree(), 'rule')
  await t.mutation(internal.orgRemovals.startNoCheckout, { org_id })
  expect(await t.query(internal.orgRemovals.beginDue, { org_id })).toBeNull()
  const user = as(t, f.user)
  expect(await user.query(api.billing.status, { org_id })).toMatchObject({ deletion })
  const task = { org_id, id: uuid(), project_id: f.sub.id, title: 'Review the test results' }
  const refusal = await expectRefusal(user.mutation(api.issues.create, task), 'forbidden')
  expect(refusal.data.reason).toBe('deletion_scheduled')
  expect(refusal.data.message).toContain('Deletion is scheduled for 2026-03-15 at 10:30:00 UTC')
  expect(await admin.mutation(api.orgExport.request, { org_id })).toMatchObject({ joined: false })
  await assignFree()
  vi.setSystemTime(deletion.delete_after)
  await t.mutation(internal.orgRemovals.markDeleting, { org_id })
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject(free)
  expect(await user.mutation(api.issues.create, task)).toMatchObject({ id: task.id })
})

it('restores editing and stops deletion when a former Free organization subscribes', async () => {
  const { t, org_id, admin, endFree, sub } = await onFree()
  await endFree()
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject({
    deletion: { delete_after: '2026-01-31T00:00:00.000Z' },
  })
  vi.setSystemTime('2026-01-30T00:00:00.000Z')
  const checkout = await t.mutation(internal.billingActions.reserveCheckout, { org_id })
  expect(checkout).toMatchObject({ plan: { id: sub.plan_id }, seats: 5 })
  await t.mutation(internal.billingActions.finishCheckout, {
    org_id,
    token: checkout.token,
    checkout_id: uuid(),
    url: 'https://sandbox.polar.sh/checkout/example',
    expires_at: '2026-01-30T01:00:00.000Z',
  })
  const customer_id = uuid()
  await t.mutation(internal.billingSync.apply, {
    payload: JSON.stringify({
      id: uuid(),
      customer_id,
      customer: { id: customer_id, external_id: org_id },
      product_id: checkout.plan.polar_product_id,
      seats: 5,
      status: 'active',
      current_period_start: '2026-01-30T00:00:00.000Z',
      current_period_end: '2026-02-28T00:00:00.000Z',
      cancel_at_period_end: false,
    }),
  })
  vi.setSystemTime('2026-01-31T00:00:00.000Z')
  await t.mutation(internal.orgRemovals.markDeleting, { org_id })
  expect(await admin.query(api.billing.details, { org_id })).toMatchObject({
    status: 'active',
    writable: true,
    billed_seats: 5,
    deletion: null,
  })
})
