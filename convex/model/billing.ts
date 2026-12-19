import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { getBillableUsers, rosterCounts } from '../lib/billableUsers'
import {
  addCalendarMonths,
  assertOrgAvailable,
  billingEnabled,
  FREE_PLAN_ID,
  orgRemovalFor,
  subscriptionFor,
  subscriptionWritable,
} from '../lib/billingAccess'
import type {
  BillingDetails,
  BillingPeriodHead,
  BillingPlan,
  BillingUsageFigures,
} from '../lib/billingTypes'
import { byId } from '../lib/db'
import { badRequest, notFound, require, rule } from '../lib/functions'
import { limitedText } from '../lib/limitRules'
import { grouped, LIMITS, PLAN_CURRENCIES, PLAN_CURRENCY } from '../lib/limits'
import { polarConfigured } from '../lib/polar'
import { allowanceSeats, includedApiCalls, periodCalls, usagePeriod } from './billingUsage'
import { utcDate } from './demoMetrics'
import {
  CHECKOUT_DAYS,
  checkoutDeadline,
  DAY_MS,
  retentionDue,
  syncOrgRemoval,
} from './orgRetention'
import { newUuid } from './orgs'
import { periodAverage, periodDays, type StorageDay, samplesOfDays } from './storageSamples'
import { storageTotalsOf } from './storageTotals'

export const GB = 1_000_000_000
export const isoNow = () => new Date().toISOString()

// A cached checkout may have succeeded before its local expiry with a lost
// webhook. Keep it locked until reconciliation verifies its provider state.
// An abandoned preparation lease has no exposed session and may expire locally.
export function hasPendingCheckout(sub: Doc<'billing_subscriptions'> | null, now = isoNow()) {
  return !!(
    sub?.checkout_id ||
    (sub?.checkout_lock && (!sub.checkout_lock_until || sub.checkout_lock_until > now))
  )
}

export async function paidPlanById(ctx: QueryCtx, planId: string) {
  return planId === FREE_PLAN_ID ? null : await byId(ctx, 'billing_plans', planId)
}

export async function defaultPlan(ctx: QueryCtx) {
  const settings = await ctx.db
    .query('billing_settings')
    .withIndex('by_key', (q) => q.eq('key', 'default'))
    .unique()
  return settings ? await paidPlanById(ctx, settings.default_plan_id) : null
}

export const planRow = (plan: Doc<'billing_plans'>): BillingPlan => {
  const { _id, _creationTime, ...row } = plan
  return row
}

/** The organization's subscription row, created as `pending` on the given
 * or default plan when it has none. Null when no plan exists. Enrollment
 * while billing runs starts the CHECKOUT_DAYS checkout deadline. */
export async function enrollOrganization(ctx: MutationCtx, orgId: string, planId?: string) {
  const old = await subscriptionFor(ctx, orgId)
  if (old) return old
  const plan = planId ? await paidPlanById(ctx, planId) : await defaultPlan(ctx)
  if (!plan) return null
  const count = await getBillableUsers(ctx, orgId)
  const now = isoNow()
  const row = {
    id: newUuid(),
    org_id: orgId,
    plan_id: plan.id,
    status: 'pending',
    billed_seats: 0,
    next_seats: Math.max(plan.minimum_seats, count.total),
    cancel_at_period_end: false,
    // reconciled once among the other due organizations (billingSync.ts sweep)
    sync_due_at: now,
    // Only organizations enrolled while billing runs get a checkout deadline.
    ...(billingEnabled()
      ? { checkout_due_at: new Date(Date.parse(now) + CHECKOUT_DAYS * DAY_MS).toISOString() }
      : {}),
    created_at: now,
    updated_at: now,
  } as const
  const id = await ctx.db.insert('billing_subscriptions', {
    ...row,
    retention_at: retentionDue(row),
    remind_at: null,
  })
  return await ctx.db.get(id)
}

async function assignFreePlan(
  ctx: MutationCtx,
  orgId: string,
  sub: Doc<'billing_subscriptions'> | null,
) {
  await assertOrgAvailable(ctx, orgId)
  const now = isoNow()
  if (!(await byId(ctx, 'billing_plans', FREE_PLAN_ID))) {
    await ctx.db.insert('billing_plans', {
      id: FREE_PLAN_ID,
      name: 'Free',
      currency: 'usd',
      seat_price_cents: 0,
      minimum_seats: 0,
      storage_gb_per_seat: 0,
      minimum_storage_gb: 0,
      api_calls_per_seat: 0,
      storage_block_price_cents: 0,
      api_block_price_cents: 0,
      api_block_size: 0,
      archived: false,
      created_at: now,
    })
  }
  const row = {
    id: sub?.id ?? newUuid(),
    org_id: orgId,
    plan_id: FREE_PLAN_ID,
    status: 'pending',
    billed_seats: 0,
    next_seats: 0,
    cancel_at_period_end: false,
    sync_due_at: now,
    retention_at: null,
    remind_at: null,
    created_at: sub?.created_at ?? now,
    updated_at: now,
  } as const
  if (sub) await ctx.db.replace(sub._id, row)
  else await ctx.db.insert('billing_subscriptions', row)
  await syncOrgRemoval(ctx, orgId)
}

async function endFreePlan(
  ctx: MutationCtx,
  sub: Doc<'billing_subscriptions'>,
  plan: Doc<'billing_plans'>,
) {
  const seats = Math.max(plan.minimum_seats, (await rosterCounts(ctx, sub.org_id)).billable)
  require(seats <= LIMITS.billingSeats.max, rule(LIMITS.billingSeats.refusal))
  const now = isoNow()
  await ctx.db.patch(sub._id, {
    plan_id: plan.id,
    next_seats: seats,
    ended_at: now,
    retention_at: now,
    checkout_due_at: undefined,
    sync_due_at: now,
    sync_safety: undefined,
    updated_at: now,
  })
  await syncOrgRemoval(ctx, sub.org_id)
}

async function assignableSubscription(ctx: QueryCtx, orgId: string) {
  require(await byId(ctx, 'organizations', orgId), notFound('organization not found'))
  const sub = await subscriptionFor(ctx, orgId)
  require(!sub?.polar_subscription_id && !hasPendingCheckout(sub), rule(
    'An existing checkout or subscription keeps its assigned plan.',
  ))
  return sub
}

async function assignablePaidPlan(ctx: QueryCtx, planId: string) {
  const plan = await paidPlanById(ctx, planId)
  require(plan && !plan.archived, notFound('plan not found'))
  return plan
}

export async function recoveryPlan(
  ctx: QueryCtx,
  orgId: string,
  planId: string,
  confirmEndFree: boolean,
) {
  const sub = await assignableSubscription(ctx, orgId)
  const endingFree = sub?.plan_id === FREE_PLAN_ID
  if (endingFree && !confirmEndFree) throw rule('Confirm that you want to end Free.')
  require(sub && (confirmEndFree ? endingFree : sub.ended_at), rule(
    'Review the current plan and try again.',
  ))
  const plan = await assignablePaidPlan(ctx, planId)
  require(plan.polar_product_id, rule('Choose a plan connected to Polar.'))
  require(billingEnabled() && polarConfigured(), rule('Set up billing before ending Free.'))
  const removal = await orgRemovalFor(ctx, orgId)
  if (endingFree)
    require(!removal, rule('Free cannot end while the organization is scheduled for deletion.'))
  else
    require(removal?.reason === 'service_ended' && removal.phase === undefined, rule(
      'Review the current plan and try again.',
    ))
  const version = JSON.stringify([
    sub._id,
    sub.plan_id,
    sub.ended_at,
    sub.updated_at,
    removal?._id,
    removal?.delete_after,
    plan,
  ])
  return { sub, plan, version }
}

async function changePaidPlan(ctx: MutationCtx, sub: Doc<'billing_subscriptions'>, planId: string) {
  await ctx.db.patch(sub._id, {
    plan_id: planId,
    updated_at: isoNow(),
    checkout_id: undefined,
    checkout_url: undefined,
    checkout_expires_at: undefined,
    checkout_lock: undefined,
    checkout_lock_until: undefined,
  })
}

export async function assignOrganizationPlan(
  ctx: MutationCtx,
  orgId: string,
  planId: string,
  checked?: { confirm_end_free: boolean; version: string },
) {
  if (checked) {
    const { sub, plan, version } = await recoveryPlan(ctx, orgId, planId, checked.confirm_end_free)
    require(version === checked.version, rule('Review the current plan and try again.'))
    if (checked.confirm_end_free) await endFreePlan(ctx, sub, plan)
    else await changePaidPlan(ctx, sub, plan.id)
    return sub.plan_id
  }
  const sub = await assignableSubscription(ctx, orgId)
  if (planId === FREE_PLAN_ID) {
    await assignFreePlan(ctx, orgId, sub)
  } else {
    if (sub?.plan_id === FREE_PLAN_ID) throw rule('Confirm that you want to end Free.')
    if (sub?.ended_at) throw rule('Check the plan with Polar before changing it.')
    await assignablePaidPlan(ctx, planId)
    if (sub) await changePaidPlan(ctx, sub, planId)
    else await enrollOrganization(ctx, orgId, planId)
  }
  return sub?.plan_id ?? null
}

/** How long before a free period ends its two reminders go out, and its end,
 * when the expired notice goes out and the members' pages refresh
 * (billingSync.ts reminders). */
const REMINDER_THRESHOLDS = [7 * DAY_MS, DAY_MS, 0]

/** The time of the first reminder of a free period ending at `until` that
 * comes after `after`, or null when none is left. Stored as remind_at. */
export function nextReminder(until: string, after: number): string | null {
  for (const threshold of REMINDER_THRESHOLDS) {
    const at = Date.parse(until) - threshold
    if (at > after) return new Date(at).toISOString()
  }
  return null
}

/** Complimentary access for `months` calendar months, without a card. Enrolls
 * the organization on the default plan when it has no subscription yet.
 * Repeating a grant extends it from the current end date, and the restored
 * access stops a deletion that billing started. Refused once a checkout or
 * provider subscription exists, because Polar then owns the terms. Shared by
 * the operator's grant on an existing organization and the grant chosen
 * while creating one. The caller writes the audit row. */
export async function grantComplimentaryMonths(
  ctx: MutationCtx,
  orgId: string,
  months: number,
): Promise<{ until: string; plan_id: string }> {
  if (!Number.isInteger(months) || months < 1 || months > 24)
    throw badRequest('Choose 1–24 calendar months.')
  require(await byId(ctx, 'organizations', orgId), notFound('organization not found'))
  const sub = await enrollOrganization(ctx, orgId)
  require(sub, rule('Create and select a default billing plan first.'))
  require(sub.plan_id !== FREE_PLAN_ID, rule('Free already gives access without an expiry date.'))
  require(!sub.polar_subscription_id && !hasPendingCheckout(sub), rule(
    'Complimentary access must be granted before checkout. Manage an existing paid promotion in Polar.',
  ))
  const now = isoNow()
  const from =
    sub.complimentary_until && sub.complimentary_until > now ? sub.complimentary_until : now
  const until = addCalendarMonths(from, months)
  await ctx.db.patch(sub._id, {
    complimentary_start: sub.complimentary_start ?? now,
    complimentary_until: until,
    ended_at: undefined,
    retention_at: retentionDue({ ...sub, ended_at: undefined, complimentary_until: until }),
    remind_at: nextReminder(until, Date.parse(now)),
    updated_at: now,
    checkout_id: undefined,
    checkout_url: undefined,
    checkout_expires_at: undefined,
    checkout_lock: undefined,
    checkout_lock_until: undefined,
  })
  // Restored access stops a deletion that billing started.
  await syncOrgRemoval(ctx, orgId)
  return { until, plan_id: sub.plan_id }
}

function planBlock(sub: Doc<'billing_subscriptions'> | null) {
  const expiry = sub?.checkout_id ? sub.checkout_expires_at : undefined
  if (sub?.polar_subscription_id)
    return { reason: 'subscription', ...(expiry ? { expires_at: expiry } : {}) } as const
  if (!hasPendingCheckout(sub)) return null
  if (sub?.checkout_id) return { reason: 'checkout', expires_at: expiry ?? null } as const
  return { reason: 'preparing' } as const
}

/** Both billing pages read the roster once and get no account names.
 * Only the operator console may show the block and checkout expiry. */
export async function billingDetailsWithBlock(ctx: QueryCtx, orgId: string) {
  const roster = await rosterCounts(ctx, orgId)
  const org = await byId(ctx, 'organizations', orgId)
  require(org, notFound('organization not found'))
  const sub = await subscriptionFor(ctx, orgId)
  const removal = await orgRemovalFor(ctx, orgId)
  const plan = sub ? await byId(ctx, 'billing_plans', sub.plan_id) : await defaultPlan(ctx)
  const free = sub?.plan_id === FREE_PLAN_ID
  const next = free ? 0 : Math.max(plan?.minimum_seats ?? 5, roster.billable)
  const complimentary =
    !!sub?.complimentary_until && Date.parse(sub.complimentary_until) > Date.now()
  const providerConfigured = polarConfigured()
  const configured = providerConfigured && !!plan?.polar_product_id
  const enabled = billingEnabled()
  const canEndFree =
    enabled && providerConfigured && !removal && roster.billable <= LIMITS.billingSeats.max
  // Internal identifiers and provider IDs are omitted from customer-facing terms.
  const safePlan = plan ? planRow(plan) : null
  if (safePlan) {
    delete safePlan.polar_product_id
    delete safePlan.api_meter_id
    delete safePlan.storage_meter_id
  }
  const block = planBlock(sub)
  const details: BillingDetails = {
    enabled,
    configured,
    plan: safePlan,
    plan_assigned: !!sub,
    can_assign_plan: !block && (!free || canEndFree),
    can_grant_complimentary: !free && !!plan && !block,
    status: free
      ? 'free'
      : complimentary
        ? 'complimentary'
        : (sub?.status ?? (enabled ? 'pending' : 'unconfigured')),
    writable: subscriptionWritable(sub) && !removal,
    active_users: roster.active,
    inactive_users: roster.inactive,
    invited_users_with_own_billing: roster.ownBilling,
    billable_users: roster.billable,
    billed_seats: sub?.billed_seats ?? 0,
    next_seats: next,
    next_seat_amount_cents: next * (plan?.seat_price_cents ?? 100),
    current_period_start: sub?.current_period_start ?? null,
    current_period_end: sub?.current_period_end ?? null,
    complimentary_until: sub?.complimentary_until ?? null,
    cancel_at_period_end: sub?.cancel_at_period_end ?? false,
    checkout_available:
      enabled &&
      configured &&
      !complimentary &&
      (!sub?.polar_subscription_id || sub.status === 'canceled'),
    portal_available: enabled && configured && !!sub?.polar_customer_id,
    // Cancelling keeps access until the period ends, so it is offered only
    // while the organization is paid up and its subscription still renews.
    cancel_available:
      enabled &&
      providerConfigured &&
      !!sub?.polar_subscription_id &&
      ['active', 'trialing'].includes(sub.status) &&
      !sub.cancel_at_period_end &&
      !removal,
    checkout_due_at: checkoutDeadline(sub),
    last_export_confirmed_at: org.last_export_confirmed_at ?? null,
    deletion: removal ? { reason: removal.reason, delete_after: removal.delete_after } : null,
    sync_pending: !!sub?.polar_subscription_id && next !== sub.next_seats,
    sync_error: sub?.sync_error ?? null,
  }
  return { details, block }
}

export async function billingDetailsOf(ctx: QueryCtx, orgId: string): Promise<BillingDetails> {
  const { details } = await billingDetailsWithBlock(ctx, orgId)
  return details.status === 'free' ? { ...details, enabled: false } : details
}

/** The plan usage allowances follow (the subscription's priced plan, else
 * the default before enrollment, else none), the seats they are sized by and the API
 * calls they include. The Billing and API access pages both use it, so their
 * allowances agree. A subscription's billed seats decide both figures, so
 * it counts the billable users (getBillableUsers, a walk of the public roster)
 * only without them: before enrollment, and while a subscription has
 * billed no seat yet. */
export async function usageAllowance(
  ctx: QueryCtx,
  orgId: string,
  sub: Doc<'billing_subscriptions'> | null,
) {
  if (sub?.plan_id === FREE_PLAN_ID) return { plan: null, seats: 0, includedCalls: null }
  const plan = sub ? await byId(ctx, 'billing_plans', sub.plan_id) : await defaultPlan(ctx)
  // Included calls are the allowance recordApiCall charges against.
  if (sub?.billed_seats) {
    const includedCalls = plan ? includedApiCalls(plan, allowanceSeats(sub)) : null
    return { plan, seats: sub.billed_seats, includedCalls }
  }
  const count = await getBillableUsers(ctx, orgId)
  const seats = Math.max(plan?.minimum_seats ?? 5, count.total)
  // Before enrollment there is no subscription, so the preview counts members.
  const includedCalls = plan
    ? includedApiCalls(plan, sub ? allowanceSeats(sub) : count.total)
    : null
  return { plan, seats, includedCalls }
}

/** The bucket Billing shows for organization `orgId` and what it has
 * recorded, without its calls: the same bucket the API-call writer is
 * filling now (`usagePeriod`), the live paid period, the pending interval
 * after it, or the current UTC calendar month, with its key, which API
 * calls by account reads and View credentials hands to API access.
 * Allowances come from the subscription's plan, or the default plan before
 * enrollment, and are null without a priced plan (usageAllowance). A
 * calendar month and a pending interval are always waived. It reads every
 * billing_events row of the bucket for the recorded charges, one row per
 * started block of API overage and per storage charge. `sub` is the
 * organization's subscription. */
async function periodHead(
  ctx: QueryCtx,
  orgId: string,
  sub: Doc<'billing_subscriptions'> | null,
): Promise<BillingPeriodHead> {
  const { plan, seats, includedCalls } = await usageAllowance(ctx, orgId, sub)
  const now = Date.now()
  const period = usagePeriod(sub, now)
  const includedBytes = plan
    ? Math.max(plan.minimum_storage_gb, seats * plan.storage_gb_per_seat) * GB
    : null
  // A calendar month never has billing events, so this finds none for it.
  const events = await ctx.db
    .query('billing_events')
    .withIndex('by_org_period', (q) => q.eq('org_id', orgId).eq('period_start', period.key))
    .collect()
  const apiBlocks = events
    .filter((event) => event.kind === 'api' && (!event.abandoned_at || event.attempts > 0))
    .reduce((total, event) => total + event.units, 0)
  const storageBlocks = events
    .filter((event) => event.kind === 'storage' && (!event.abandoned_at || event.attempts > 0))
    .reduce((total, event) => total + event.units, 0)
  // recordApiCall never charges a calendar month or a pending interval.
  const waived =
    period.kind !== 'paid' ||
    !billingEnabled() ||
    !sub?.polar_subscription_id ||
    (!!sub.complimentary_until && Date.parse(sub.complimentary_until) > now)
  return {
    period_kind: period.kind,
    period_key: period.key,
    period_start: period.start,
    period_end: period.end,
    included_calls: includedCalls,
    included_storage_bytes: includedBytes,
    api_overage_cents: apiBlocks * (plan?.api_block_price_cents ?? 100),
    storage_overage_cents: storageBlocks * (plan?.storage_block_price_cents ?? 100),
    waived,
    delivery_unconfirmed: events.some((event) => !!event.abandoned_at && event.attempts > 0),
  }
}

/** The open daily periods of every organization that end at or before
 * `until`, an ISO time, by their end, that is the periods on the daily
 * basis that are neither recorded nor stopped (schema.ts billing_periods
 * by_storage_open). period_end is an ISO time from toISOString, so its
 * order is the time's. billingSync.ts finalizeDue pages it. */
export const openDailyPeriods = (ctx: QueryCtx, until: string) =>
  ctx.db
    .query('billing_periods')
    .withIndex('by_storage_open', (q) =>
      q
        .eq('storage_basis', 'daily')
        .eq('storage_finalized_at', undefined)
        .eq('storage_failed_at', undefined)
        .lte('period_end', until),
    )

/** The first open daily period that ends at or before `until`, or null.
 * It is one indexed read of at most one row, which the daily samples'
 * triggers read before they schedule billingSync.ts finalizeDue
 * (storageSamples.ts). */
export const openDailyPeriodBy = (ctx: QueryCtx, until: string) =>
  openDailyPeriods(ctx, until).first()

/* The parts of Billing's usage figures about the current paid period's
 * storage. */
type PeriodStorage = Pick<
  BillingUsageFigures,
  'sampled_storage_bytes' | 'sampled_storage_at' | 'storage_basis' | 'storage_average'
>

/* The counts the average answers for a daily period's recorded days, its
 * resolved days split into measured and estimated, and how many estimates
 * took an earlier day's reading at the cutoff. */
function averageOf(
  days: readonly StorageDay[],
): Omit<NonNullable<BillingUsageFigures['storage_average']>, 'bytes' | 'days' | 'final'> {
  const estimates = days.filter((day) => day.from !== undefined)
  return {
    measured: days.filter((day) => day.bytes !== undefined && day.from === undefined).length,
    estimated: estimates.length,
    estimated_earlier: estimates.filter((day) => (day.from ?? '') < day.day).length,
  }
}

/** The storage of the paid period `head` for organization `orgId`, whose
 * subscription is `sub`, as its billing_periods row holds it, found by the
 * provider subscription id and the period's start. Everything is null for
 * a calendar month or a pending interval, a subscription without a
 * provider id, and a period without a row or of another organization.
 *
 * A period sampled at its start (billingSync.ts storageStep) answers
 * storage_basis 'start' and its sample, the bytes the period's storage
 * charge uses, the organization's stored-byte totals when the sample read
 * them, files in Deleted items included, and when it read them. Both are
 * null while the sample runs or after it stopped, and the time is null for
 * a sample an earlier release finished, which measured the period's start.
 * That is one read.
 *
 * A daily period (billingSync.ts finalizeStorage) answers storage_basis
 * 'daily', both sample fields null, and its average. Once recorded, the
 * average, null for one recorded as unavailable, and its days come from
 * the row. While open, it is the average so far of its days up to today
 * without the cutoff's fallback (model/storageSamples.ts periodAverage), so
 * a day with no later reading yet, today's before its sample included, is
 * left out, never 0, and that reads the organization's samples of those
 * days, at most 31 more documents in one range. */
async function periodStorage(
  ctx: QueryCtx,
  orgId: string,
  sub: Doc<'billing_subscriptions'> | null,
  head: Pick<BillingPeriodHead, 'period_kind' | 'period_key'>,
): Promise<PeriodStorage> {
  const none: PeriodStorage = {
    sampled_storage_bytes: null,
    sampled_storage_at: null,
    storage_basis: null,
    storage_average: null,
  }
  const subscriptionId = sub?.polar_subscription_id
  if (head.period_kind !== 'paid' || !subscriptionId) return none
  const period = await ctx.db
    .query('billing_periods')
    .withIndex('by_subscription_period', (q) =>
      q.eq('subscription_id', subscriptionId).eq('period_start', head.period_key),
    )
    .unique()
  if (period?.org_id !== orgId) return none
  if (period.storage_basis !== 'daily') {
    const sampled = period.storage_bytes !== undefined
    return {
      ...none,
      storage_basis: 'start',
      sampled_storage_bytes: period.storage_bytes ?? null,
      sampled_storage_at: sampled ? (period.storage_sampled_at ?? null) : null,
    }
  }
  const days = periodDays(period.period_start, period.period_end)
  if (period.storage_finalized_at !== undefined) {
    const recorded = period.storage_days ?? []
    return {
      ...none,
      storage_basis: 'daily',
      storage_average: {
        bytes: period.storage_unavailable ? null : (period.storage_bytes ?? null),
        days: period.storage_days?.length ?? days.length,
        ...averageOf(recorded),
        final: true,
      },
    }
  }
  const today = utcDate(Date.now())
  const sofar = days.filter((day) => day <= today)
  const readings =
    sofar.length === 0
      ? new Map<string, number>()
      : await samplesOfDays(ctx, orgId, sofar[0], sofar[sofar.length - 1])
  const average = periodAverage(sofar, readings, { final: false })
  return {
    ...none,
    storage_basis: 'daily',
    storage_average: {
      bytes: average.bytes,
      days: days.length,
      measured: average.measured,
      estimated: average.estimated,
      estimated_earlier: average.estimated_earlier,
      final: false,
    },
  }
}

/** Billing's usage figures for organization `orgId`
 * (billing.usageFigures): the bucket and what it recorded (periodHead),
 * its calls from its aggregates (model/billingUsage.ts periodCalls), the
 * figure API access shows, or null while they are not complete, never 0
 * in their place, current storage from the stored-byte totals, files in
 * Deleted items included until they are deleted for good, or null while
 * they are not complete, and the current paid period's storage basis with,
 * for a period sampled at its start, the bytes its sample measured from
 * the same totals, normally at the period's start, with when it measured
 * them, or for a daily period its average (periodStorage).
 * It reads at most one usage row (the ranked check), the month's shards or
 * the bucket's totals row, two single reads, for a daily period that is
 * open the organization's samples of its days so far, at most 31, and no
 * account, profile beyond the allowance's or attachment row. */
export async function usageFiguresOf(ctx: QueryCtx, orgId: string): Promise<BillingUsageFigures> {
  const sub = await subscriptionFor(ctx, orgId)
  const head = await periodHead(ctx, orgId, sub)
  const totals = await storageTotalsOf(ctx, orgId)
  return {
    ...head,
    calls: await periodCalls(ctx, orgId, head.period_key),
    storage_bytes: totals?.bytes ?? null,
    ...(await periodStorage(ctx, orgId, sub, head)),
  }
}

export function validatePlan(plan: Omit<BillingPlan, 'id' | 'archived' | 'created_at'>) {
  if (!limitedText(LIMITS.planName, plan.name)) throw badRequest('Add a plan name.')
  if (!PLAN_CURRENCIES.some((c) => c === plan.currency)) throw rule(PLAN_CURRENCY)
  for (const key of [
    'seat_price_cents',
    'minimum_seats',
    'api_calls_per_seat',
    'api_block_size',
    'storage_block_price_cents',
    'api_block_price_cents',
  ] as const) {
    if (!Number.isSafeInteger(plan[key]) || plan[key] < 1 || plan[key] > 1_000_000_000)
      throw badRequest(`${key} must be a positive whole number.`)
  }
  if (plan.minimum_seats > LIMITS.billingSeats.max)
    throw badRequest(
      `Polar supports at most ${grouped(LIMITS.billingSeats.max)} seats per subscription.`,
    )
  for (const key of ['storage_gb_per_seat', 'minimum_storage_gb'] as const)
    if (!Number.isSafeInteger(plan[key]) || plan[key] < 0 || plan[key] > 1_000_000)
      throw badRequest(`${key} must be a nonnegative whole number.`)
  if (plan.polar_product_id && (!plan.api_meter_id || !plan.storage_meter_id))
    throw badRequest('A paid plan needs both API and storage overage meters.')
}
