import { v } from 'convex/values'
import { internalMutation, internalQuery, type MutationCtx } from './_generated/server'
import { FREE_PLAN_ID } from './lib/billingAccess'
import { billingPlanFields } from './lib/billingTypes'
import { refuseDemoFeature } from './lib/demo'
import {
  badRequest,
  loadOperator,
  notFound,
  platformMutation,
  platformQuery,
  require,
  rule,
} from './lib/functions'
import { audit } from './model/admin'
import {
  assignOrganizationPlan,
  billingDetailsWithBlock,
  defaultPlan,
  grantComplimentaryMonths,
  isoNow,
  paidPlanById,
  planRow,
  recoveryPlan,
  validatePlan,
} from './model/billing'
import { newUuid } from './model/orgs'

export const listPlans = platformQuery({
  args: {},
  handler: async (ctx) => ({
    plans: (await ctx.db.query('billing_plans').collect())
      .filter((plan) => plan.id !== FREE_PLAN_ID)
      .map(planRow),
    default_plan_id: (await defaultPlan(ctx))?.id ?? null,
  }),
})

export const orgBilling = platformQuery({
  args: { org_id: v.string() },
  handler: async (ctx, { org_id }) => {
    const { details, block } = await billingDetailsWithBlock(ctx, org_id)
    return { ...details, ...(block ? { grant_block: block } : {}) }
  },
})

// Called only after the platform action validates the provider's actual terms.
// Billing is refused on a demo deployment, and so are the plan writers,
// because the dashboard and deploy keys can run them without the action.
export const insertPlan = internalMutation({
  args: { plan: v.object(billingPlanFields), actor: v.string(), email: v.string() },
  handler: async (ctx, { plan, actor, email }) => {
    refuseDemoFeature()
    validatePlan(plan)
    if (plan.name.trim().toLowerCase() === 'free') throw badRequest('Free is a reserved plan name.')
    const id = newUuid()
    await ctx.db.insert('billing_plans', {
      id,
      ...plan,
      name: plan.name.trim(),
      archived: false,
      created_at: isoNow(),
    })
    await audit(ctx, {
      actor_auth_id: actor,
      actor_email: email,
      action: 'billing.create_plan',
      detail: { plan_id: id, name: plan.name },
    })
    return id
  },
})

export const connectPlan = internalMutation({
  args: {
    plan_id: v.string(),
    polar_product_id: v.string(),
    api_meter_id: v.string(),
    storage_meter_id: v.string(),
    actor: v.string(),
    email: v.string(),
  },
  handler: async (ctx, { plan_id, actor, email, ...ids }) => {
    refuseDemoFeature()
    const plan = await paidPlanById(ctx, plan_id)
    require(plan && !plan.archived, notFound('plan not found'))
    require(!plan.polar_product_id, rule(
      'This plan is already connected. Create a new plan version to change its product.',
    ))
    await ctx.db.patch(plan._id, ids)
    await audit(ctx, {
      actor_auth_id: actor,
      actor_email: email,
      action: 'billing.connect_plan',
      detail: { plan_id, ...ids },
    })
    return null
  },
})

export const setDefaultPlan = platformMutation({
  args: { plan_id: v.string() },
  handler: async (ctx, { plan_id }) => {
    const plan = await paidPlanById(ctx, plan_id)
    require(plan && !plan.archived, notFound('plan not found'))
    const settings = await ctx.db
      .query('billing_settings')
      .withIndex('by_key', (q) => q.eq('key', 'default'))
      .unique()
    if (settings) await ctx.db.patch(settings._id, { default_plan_id: plan_id })
    else await ctx.db.insert('billing_settings', { key: 'default', default_plan_id: plan_id })
    await audit(ctx, {
      actor_auth_id: ctx.authUserId,
      actor_email: 'operator',
      action: 'billing.set_default_plan',
      detail: { plan_id },
    })
    return null
  },
})

async function assignAndAudit(
  ctx: MutationCtx,
  actor: string,
  org_id: string,
  plan_id: string,
  checked?: { confirm_end_free: boolean; version: string },
) {
  const previous_plan_id = await assignOrganizationPlan(ctx, org_id, plan_id, checked)
  await audit(ctx, {
    actor_auth_id: actor,
    actor_email: 'operator',
    action: 'billing.assign_plan',
    target_org_id: org_id,
    detail: { plan_id, previous_plan_id },
  })
  return null
}

export const assignPlan = platformMutation({
  args: { org_id: v.string(), plan_id: v.string() },
  handler: async (ctx, { org_id, plan_id }) =>
    await assignAndAudit(ctx, ctx.authUserId, org_id, plan_id),
})

const recoveryArgs = { org_id: v.string(), plan_id: v.string(), confirm_end_free: v.boolean() }

export const readRecoveryPlan = internalQuery({
  args: recoveryArgs,
  handler: async (ctx, { org_id, plan_id, confirm_end_free }) => {
    const { plan, version } = await recoveryPlan(ctx, org_id, plan_id, confirm_end_free)
    return { plan, version }
  },
})

export const applyRecoveryPlan = internalMutation({
  args: { ...recoveryArgs, version: v.string() },
  handler: async (ctx, { org_id, plan_id, ...checked }): Promise<null> => {
    const { authUserId } = await loadOperator(ctx)
    return await assignAndAudit(ctx, authUserId, org_id, plan_id, checked)
  },
})

export const grantComplimentary = platformMutation({
  args: { org_id: v.string(), months: v.number() },
  handler: async (ctx, { org_id, months }) => {
    const { until, plan_id } = await grantComplimentaryMonths(ctx, org_id, months)
    await audit(ctx, {
      actor_auth_id: ctx.authUserId,
      actor_email: 'operator',
      action: 'billing.grant_complimentary',
      target_org_id: org_id,
      detail: { months, until, plan_id },
    })
    return null
  },
})
