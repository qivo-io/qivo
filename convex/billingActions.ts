import { makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, internalQuery } from './_generated/server'
import { PAYMENT_POLL_MS, subscriptionPayload } from './billingSync'
import { getBillableUsers } from './lib/billableUsers'
import { billingEnabled, subscriptionFor } from './lib/billingAccess'
import { billingPlanFields } from './lib/billingTypes'
import { badRequest, notFound, orgAction, platformAction, require, rule } from './lib/functions'
import { LIMITS } from './lib/limits'
import {
  CANCELABLE_POLAR_STATUSES,
  cancelPolarSubscription,
  createPolarCheckout,
  createPolarPortal,
  ensurePolarCustomer,
  ensurePolarOwner,
  getPolarCheckout,
  LIVE_POLAR_STATUSES,
  listPolarSubscriptions,
  PolarError,
  polarConfigured,
  validatePolarProduct,
} from './lib/polar'
import { enrollOrganization, isoNow, paidPlanById, validatePlan } from './model/billing'
import { newUuid } from './model/orgs'

type PlanInput = Omit<
  Doc<'billing_plans'>,
  '_id' | '_creationTime' | 'id' | 'archived' | 'created_at'
>
const planRef = makeFunctionReference<'query', { plan_id: string }, Doc<'billing_plans'>>(
  'billingActions:planForOperator',
)
const insertRef = makeFunctionReference<
  'mutation',
  { plan: PlanInput; actor: string; email: string },
  string
>('adminBilling:insertPlan')
const connectRef = makeFunctionReference<
  'mutation',
  {
    plan_id: string
    polar_product_id: string
    api_meter_id: string
    storage_meter_id: string
    actor: string
    email: string
  },
  null
>('adminBilling:connectPlan')

export const planForOperator = internalQuery({
  args: { plan_id: v.string() },
  handler: async (ctx, { plan_id }) => {
    const plan = await paidPlanById(ctx, plan_id)
    require(plan, notFound('plan not found'))
    return plan
  },
})

async function validateProduct(plan: PlanInput) {
  validatePlan(plan)
  if (!plan.polar_product_id) return
  require(plan.api_meter_id && plan.storage_meter_id, badRequest('Configure both overage meters.'))
  await validatePolarProduct(plan.polar_product_id, {
    unitAmount: plan.seat_price_cents,
    currency: plan.currency,
    minimumSeats: plan.minimum_seats,
    meters: [
      {
        id: plan.api_meter_id,
        unitAmount: plan.api_block_price_cents,
        eventName: 'qivo_api_overage',
      },
      {
        id: plan.storage_meter_id,
        unitAmount: plan.storage_block_price_cents,
        eventName: 'qivo_storage_overage',
      },
    ],
  })
}

export const createPlan = platformAction({
  args: { plan: v.object(billingPlanFields) },
  handler: async (ctx, { plan }): Promise<string> => {
    await validateProduct(plan)
    return await ctx.runMutation(insertRef, {
      plan,
      actor: ctx.operator.auth_user_id,
      email: ctx.operator.email,
    })
  },
})

export const connectPlan = platformAction({
  args: {
    plan_id: v.string(),
    polar_product_id: v.string(),
    api_meter_id: v.string(),
    storage_meter_id: v.string(),
  },
  handler: async (ctx, args): Promise<null> => {
    const plan = await ctx.runQuery(planRef, { plan_id: args.plan_id })
    require(!plan.polar_product_id, rule('This plan is already connected.'))
    await validateProduct({ ...plan, ...args })
    return await ctx.runMutation(connectRef, {
      ...args,
      actor: ctx.operator.auth_user_id,
      email: ctx.operator.email,
    })
  },
})

export const assignRecoveryPlan = platformAction({
  args: { org_id: v.string(), plan_id: v.string(), confirm_end_free: v.boolean() },
  handler: async (ctx, args): Promise<null> => {
    const { plan, version } = await ctx.runQuery(internal.adminBilling.readRecoveryPlan, args)
    try {
      await validateProduct(plan)
    } catch (error) {
      if (error instanceof PolarError) throw rule(error.message)
      throw error
    }
    return await ctx.runMutation(internal.adminBilling.applyRecoveryPlan, { ...args, version })
  },
})

type Reservation = {
  token: string
  plan: Doc<'billing_plans'>
  seats: number
  url?: string
  checkout_id?: string
  never_subscribed: boolean
}
const reserveRef = makeFunctionReference<'mutation', { org_id: string }, Reservation>(
  'billingActions:reserveCheckout',
)
const finishRef = makeFunctionReference<
  'mutation',
  { org_id: string; token: string; checkout_id?: string; url?: string; expires_at?: string },
  null
>('billingActions:finishCheckout')
const clearEndedRef = makeFunctionReference<
  'mutation',
  { org_id: string; checkout_id: string },
  null
>('billingActions:clearEndedCheckout')
const requestSyncRef = makeFunctionReference<'mutation', { org_id: string }, null>(
  'billingSync:requestSync',
)

export const reserveCheckout = internalMutation({
  args: { org_id: v.string() },
  handler: async (ctx, { org_id }): Promise<Reservation> => {
    require(billingEnabled() && polarConfigured(), rule('Billing is not available yet.'))
    const sub = await enrollOrganization(ctx, org_id)
    require(sub, rule('No billing plan has been configured.'))
    const plan = await paidPlanById(ctx, sub.plan_id)
    require(plan?.polar_product_id, rule('This plan is not connected to checkout yet.'))
    const now = isoNow()
    require(!sub.complimentary_until || sub.complimentary_until <= now, rule(
      'Your complimentary access is still active. Subscribe when it ends.',
    ))
    require(!sub.polar_subscription_id || sub.status === 'canceled', rule(
      'This organization already has a subscription. Use Manage billing.',
    ))
    const seats = Math.max(plan.minimum_seats, (await getBillableUsers(ctx, org_id)).total)
    require(seats <= LIMITS.billingSeats.max, rule(LIMITS.billingSeats.refusal))
    const never_subscribed = !sub.polar_subscription_id
    if (
      sub.checkout_id &&
      sub.checkout_url &&
      sub.checkout_expires_at &&
      sub.checkout_expires_at > now
    )
      return {
        token: '',
        plan,
        seats,
        url: sub.checkout_url,
        checkout_id: sub.checkout_id,
        never_subscribed,
      }
    require(!sub.checkout_lock_until || sub.checkout_lock_until <= now, rule(
      'Checkout is being prepared. Try again in a moment.',
    ))
    const token = newUuid()
    await ctx.db.patch(sub._id, {
      checkout_lock: token,
      checkout_lock_until: new Date(Date.now() + 60_000).toISOString(),
    })
    return { token, plan, seats, never_subscribed }
  },
})

export const finishCheckout = internalMutation({
  args: {
    org_id: v.string(),
    token: v.string(),
    checkout_id: v.optional(v.string()),
    url: v.optional(v.string()),
    expires_at: v.optional(v.string()),
  },
  handler: async (ctx, { org_id, token, checkout_id, url, expires_at }) => {
    const sub = await subscriptionFor(ctx, org_id)
    require(sub?.checkout_lock === token, rule('Checkout preparation expired. Try again.'))
    const poll = new Date(Date.now() + PAYMENT_POLL_MS).toISOString()
    await ctx.db.patch(sub._id, {
      checkout_lock: undefined,
      checkout_lock_until: undefined,
      // A saved checkout is reconciled every PAYMENT_POLL_MS until Polar
      // reports its subscription or its end, even if no webhook arrives.
      ...(checkout_id && url && expires_at
        ? {
            checkout_id,
            checkout_url: url,
            checkout_expires_at: expires_at,
            sync_due_at: sub.sync_due_at && sub.sync_due_at < poll ? sub.sync_due_at : poll,
            sync_safety: undefined,
          }
        : {}),
    })
    return null
  },
})

// The action calls this only after fetching an expired/failed session from
// Polar. Compare the ID so a stale action cannot clear a newer checkout.
export const clearEndedCheckout = internalMutation({
  args: { org_id: v.string(), checkout_id: v.string() },
  handler: async (ctx, { org_id, checkout_id }) => {
    const sub = await subscriptionFor(ctx, org_id)
    if (sub?.checkout_id !== checkout_id) return null
    await ctx.db.patch(sub._id, {
      checkout_id: undefined,
      checkout_url: undefined,
      checkout_expires_at: undefined,
    })
    return null
  },
})

function workspaceUrl(slug: string): string {
  const base = process.env.SITE_URL
  if (!base) throw rule('Billing is not configured.')
  const url = new URL(base)
  if (
    url.origin !== base.replace(/\/$/, '') ||
    (!base.startsWith('https://') && !base.startsWith('http://localhost:'))
  )
    throw badRequest('Invalid billing return origin.')
  return `${url.origin}/app/${encodeURIComponent(slug)}`
}

const billingUrl = (slug: string) => `${workspaceUrl(slug)}/settings/org-billing`

/** Opens Polar checkout for the organization and answers its address, with
 * the organization's slug, so the app can make Billing the page that Back
 * from checkout opens. */
export const checkout = orgAction({
  args: {},
  handler: async (ctx): Promise<{ url: string; slug: string }> => {
    require(ctx.email, rule(
      'Your profile has no email address for checkout. Contact support@qivo.io so we can help.',
    ))
    let reservation = await ctx.runMutation(reserveRef, { org_id: ctx.orgId })
    try {
      if (reservation.checkout_id) {
        const session = await getPolarCheckout(reservation.checkout_id)
        require(session.externalCustomerId === ctx.orgId &&
          session.productId === reservation.plan.polar_product_id, badRequest(
          'Checkout ownership mismatch.',
        ))
        if (session.status === 'expired' || session.status === 'failed') {
          await ctx.runMutation(clearEndedRef, { org_id: ctx.orgId, checkout_id: session.id })
          reservation = await ctx.runMutation(reserveRef, { org_id: ctx.orgId })
          require(!reservation.checkout_id, rule(
            'Checkout is being prepared. Try again in a moment.',
          ))
        } else {
          require(session.status === 'open' && session.expiresAt > Date.now(), rule(
            'Checkout is already processing or has ended. Refresh Billing in a moment.',
          ))
          require(session.seats === reservation.seats, rule(
            'The organization user count changed after checkout opened. Let this checkout expire, then subscribe again.',
          ))
          if (session.customerId !== undefined && reservation.never_subscribed)
            await ensurePolarOwner({ externalCustomerId: ctx.orgId, email: ctx.email })
          return { url: session.url, slug: ctx.org_slug }
        }
      }
      // Recover a successful checkout whose webhook was delayed before allowing
      // another purchase. The external customer ID is the authenticated org UUID.
      const existing = await listPolarSubscriptions(ctx.orgId)
      if (existing.some((s) => LIVE_POLAR_STATUSES.includes(s.status))) {
        // Billing has not applied it yet, so a refresh soon shows it.
        await ctx.runMutation(requestSyncRef, { org_id: ctx.orgId })
        throw rule(
          'This organization already has a subscription. Refresh Billing or use Manage billing.',
        )
      }
      await validateProduct(reservation.plan)
      require(reservation.plan.polar_product_id, rule(
        'This plan is not connected to checkout yet.',
      ))
      const created = await ensurePolarCustomer({
        externalCustomerId: ctx.orgId,
        name: ctx.org_name,
        ownerEmail: ctx.email,
      })
      if (!created && reservation.never_subscribed && existing.length === 0)
        await ensurePolarOwner({ externalCustomerId: ctx.orgId, email: ctx.email })
      const session = await createPolarCheckout({
        externalCustomerId: ctx.orgId,
        customerEmail: ctx.email,
        customerName: ctx.org_name,
        productId: reservation.plan.polar_product_id,
        seats: reservation.seats,
        // the app's banner waits there for the subscription and confirms it
        // (src/components/BillingNotice.tsx)
        successUrl: `${workspaceUrl(ctx.org_slug)}?checkout=complete`,
        returnUrl: billingUrl(ctx.org_slug),
      })
      await ctx.runMutation(finishRef, {
        org_id: ctx.orgId,
        token: reservation.token,
        checkout_id: session.id,
        url: session.url,
        expires_at: new Date(session.expiresAt).toISOString(),
      })
      return { url: session.url, slug: ctx.org_slug }
    } catch (error) {
      if (error instanceof PolarError)
        console.error('[billing] Polar did not open checkout', {
          code: error.code,
          status: error.status,
        })
      if (reservation.token)
        await ctx
          .runMutation(finishRef, { org_id: ctx.orgId, token: reservation.token })
          .catch(() => {})
      if (error instanceof PolarError && error.code === 'invalid_product')
        throw rule(
          'Checkout is unavailable for this plan. Email support@qivo.io now. Export your data before any scheduled deletion date.',
        )
      throw error
    }
  },
})

export const portal = orgAction({
  args: {},
  handler: async (ctx): Promise<{ url: string }> => {
    require(!ctx.free_plan, rule('There is no payment to manage on Free.'))
    require(billingEnabled() && polarConfigured(), rule('Billing is not available yet.'))
    try {
      return await createPolarPortal({
        externalCustomerId: ctx.orgId,
        returnUrl: billingUrl(ctx.org_slug),
      })
    } catch (error) {
      if (!(error instanceof PolarError)) throw error
      console.error('[billing] Polar did not open the customer portal', {
        code: error.code,
        status: error.status,
      })
      // No status means that no answer came. Polar answers any other status
      // under 500 the same way each time, except a timeout and a rate limit.
      const passing =
        error.code === 'unavailable' &&
        (error.status === undefined || error.status >= 500 || [408, 429].includes(error.status))
      throw rule(
        passing
          ? 'Polar could not open the customer portal. Try again later.'
          : 'Polar could not open the customer portal. Contact support@qivo.io so we can help.',
      )
    }
  },
})

const applyRef = makeFunctionReference<'mutation', { payload: string }, null>('billingSync:apply')

/** Stops the organization's subscription renewing, as the terms say
 * cancellation does. The organization keeps full access until the paid
 * period ends, without a refund. Polar then ends the subscription, and
 * billingSync starts the read-only period before deletion. A subscription
 * that already ends counts as cancelled. Every live subscription is checked
 * before anything changes, even when Qivo has not heard of it yet. One whose
 * payment Polar reports overdue is refused, because billing pauses editing
 * at once for a past-due subscription set to end (subscriptionWritable).
 * Polar cannot end an unpaid, paused or incomplete one at period end, and
 * those may still bill, so their refusal points elsewhere rather than
 * reporting a cancellation. Answers when access ends. */
export const cancelSubscription = orgAction({
  args: {},
  handler: async (ctx): Promise<{ ends_at: string }> => {
    require(!ctx.free_plan, rule('This organization has no subscription to cancel.'))
    require(billingEnabled() && polarConfigured(), rule('Billing is not available yet.'))
    let endsAt = 0
    try {
      const live = (await listPolarSubscriptions(ctx.orgId)).filter(
        (s) => LIVE_POLAR_STATUSES.includes(s.status) && s.endedAt === undefined,
      )
      require(!live.some((s) => s.status === 'past_due' && !s.cancelAtPeriodEnd), rule(
        'A payment is overdue. Update the payment method in Manage billing, then cancel.',
      ))
      require(live.every((s) => CANCELABLE_POLAR_STATUSES.includes(s.status)), rule(
        'This subscription cannot be cancelled here. Use Manage billing, or delete the organization.',
      ))
      for (const subscription of live) {
        const canceled = subscription.cancelAtPeriodEnd
          ? subscription
          : await cancelPolarSubscription(subscription.id)
        await ctx.runMutation(applyRef, { payload: subscriptionPayload(canceled) })
        endsAt = Math.max(endsAt, canceled.currentPeriodEnd)
      }
    } catch (error) {
      if (error instanceof PolarError)
        throw rule('Polar could not cancel the subscription. Try again later.')
      throw error
    }
    require(endsAt > 0, rule('This organization has no subscription to cancel.'))
    return { ends_at: new Date(endsAt).toISOString() }
  },
})
