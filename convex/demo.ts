/* Anonymous demo startup and lifecycle. Only the auth component creates an
 * ownership receipt. Neither public browser function accepts an owner or
 * tenant identifier, and provisioning never resets an existing copy. */
import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { internalMutation, internalQuery } from './_generated/server'
import { MARKETING_DEMO_VERSION } from './internal/marketingDemoData'
import { liveAuthUser } from './lib/authUser'
import { byId } from './lib/db'
import {
  demoAdmissionOpen,
  demoForAuth,
  demoRefusal,
  isDemoDeployment,
  requireActiveDemo,
  requireDemoDeployment,
} from './lib/demo'
import { DEMO_UNAVAILABLE } from './lib/demoRefusals'
import { demoBootstrapMutation, demoConfigurationQuery, demoLifecycleQuery } from './lib/functions'
import { recordDemoCreated, utcDate } from './model/demoMetrics'
import {
  bindPreparedDemo,
  demoMonday,
  PUBLIC_DEMO_LAYOUT,
  PUBLIC_DEMO_STEPS,
  provisionPublicDemoStep,
} from './model/demoSeed'

declare const crypto: { randomUUID(): string }

type DemoCurrent = {
  mode: 'demo'
  status: 'unprovisioned' | 'ready' | 'deleting' | 'expired' | 'missing'
  expiresAt: number | null
  orgId: string | null
  orgSlug: string | null
  /** While the demo is unprovisioned, the provisioning steps done so far
   * and how many there are; null otherwise. */
  progress: { step: number; steps: number } | null
  serverNow: number
}

async function publicReceipt(
  ctx: QueryCtx,
  receipt: Doc<'demo_sessions'> | null,
): Promise<DemoCurrent> {
  const now = Date.now()
  const status = !receipt ? 'missing' : receipt.expires_at <= now ? 'expired' : receipt.status
  const org =
    status === 'ready' && receipt?.org_id ? await byId(ctx, 'organizations', receipt.org_id) : null
  return {
    mode: 'demo',
    status,
    expiresAt: receipt?.expires_at ?? null,
    orgId: org?.id ?? null,
    orgSlug: org?.slug ?? null,
    // A demo begun before a deploy that changed the calls cannot finish, as
    // its next call refuses it (provisionPublicDemoStep), so it shows none
    // of its steps done, never a bar that looks finished.
    progress:
      status === 'unprovisioned'
        ? {
            step: receipt?.provision?.layout === PUBLIC_DEMO_LAYOUT ? receipt.provision.step : 0,
            steps: PUBLIC_DEMO_STEPS,
          }
        : null,
    serverNow: now,
  }
}

export const configuration = demoConfigurationQuery({
  args: {},
  handler: async (): Promise<{ mode: 'demo' | 'normal'; admissionOpen: boolean }> => {
    if (isDemoDeployment()) requireDemoDeployment()
    return { mode: isDemoDeployment() ? 'demo' : 'normal', admissionOpen: demoAdmissionOpen() }
  },
})

export const current = demoLifecycleQuery({
  args: {},
  handler: async (ctx): Promise<DemoCurrent> =>
    publicReceipt(ctx, await demoForAuth(ctx, ctx.authUserId)),
})

// Bump when a change to the rows a seed writes would make an unused
// copy unsuitable for a new visitor. PUBLIC_DEMO_LAYOUT covers the data
// and steps, but cannot detect changes to the helpers that write them.
const PREPARATION_WRITER_VERSION = 2
const PREPARATION_LAYOUT = `${PUBLIC_DEMO_LAYOUT}:${PREPARATION_WRITER_VERSION}`

const preparationFor = (ctx: QueryCtx, status: 'building' | 'ready') =>
  ctx.db
    .query('demo_preparations')
    .withIndex('by_status_progress', (q) => q.eq('status', status))
    .unique()

function currentPreparation(preparation: Doc<'demo_preparations'>): boolean {
  const now = Date.now()
  if (
    preparation.layout !== PREPARATION_LAYOUT ||
    utcDate(preparation.created_at) !== utcDate(now) ||
    preparation.anchor !== demoMonday(now) ||
    preparation.org_id === undefined
  )
    return false
  const progress = preparation.provision
  if (preparation.status === 'ready') return progress === undefined
  return (
    progress?.layout === PUBLIC_DEMO_LAYOUT &&
    Number.isInteger(progress.step) &&
    progress.step > 0 &&
    progress.step < PUBLIC_DEMO_STEPS
  )
}

async function retirePreparation(ctx: MutationCtx, preparation: Doc<'demo_preparations'>) {
  const cleanup_scheduled_id = await ctx.scheduler.runAfter(
    0,
    internal.internal.demoCleanup.purgePreparation,
    { demo_id: preparation.id },
  )
  await ctx.db.patch(preparation._id, {
    status: 'deleting',
    cleanup_progress_at: Date.now(),
    cleanup_scheduled_id,
  })
  if (demoAdmissionOpen()) await ctx.scheduler.runAfter(0, internal.demo.prepare, {})
}

export const prepare = internalMutation({
  args: {},
  handler: async (ctx): Promise<null> => {
    if (!isDemoDeployment()) return null
    requireDemoDeployment()
    let active = (await preparationFor(ctx, 'ready')) ?? (await preparationFor(ctx, 'building'))
    if (active && (!demoAdmissionOpen() || !currentPreparation(active))) {
      await retirePreparation(ctx, active)
      return null
    }
    if (!demoAdmissionOpen() || active?.status === 'ready') return null
    if (!active) {
      const id = await ctx.db.insert('demo_preparations', {
        id: crypto.randomUUID(),
        status: 'building',
        created_at: Date.now(),
        layout: PREPARATION_LAYOUT,
      })
      active = await ctx.db.get(id)
      if (!active) throw new Error('Demo preparation could not be created')
    }
    const progress = await provisionPublicDemoStep(ctx, active)
    if (!progress.done) await ctx.scheduler.runAfter(0, internal.demo.prepare, {})
    return null
  },
})

async function claimPreparedDemo(
  ctx: MutationCtx,
  receipt: Doc<'demo_sessions'>,
  visitor: { _id: string; email: string },
): Promise<boolean> {
  if (!demoAdmissionOpen() || receipt.org_id !== undefined || receipt.provision !== undefined)
    return false
  const preparation = await preparationFor(ctx, 'ready')
  if (!preparation) return false
  if (!currentPreparation(preparation) || !(await bindPreparedDemo(ctx, preparation, visitor))) {
    await retirePreparation(ctx, preparation)
    return false
  }
  if (receipt.expiry_scheduled_id) {
    const expiry = await ctx.db.system.get(receipt.expiry_scheduled_id)
    if (expiry?.state.kind === 'pending') await ctx.scheduler.cancel(expiry._id)
  }
  const expiry_scheduled_id = await ctx.scheduler.runAt(receipt.expires_at, internal.demo.expire, {
    id: preparation.id,
  })
  await ctx.db.patch(receipt._id, {
    id: preparation.id,
    org_id: preparation.org_id,
    anchor: preparation.anchor,
    status: 'ready',
    seed_version: MARKETING_DEMO_VERSION,
    expiry_scheduled_id,
  })
  await ctx.db.delete(preparation._id)
  await ctx.scheduler.runAfter(0, internal.demo.prepare, {})
  return true
}

/** The browser repeats this call while the demo is unprovisioned. Once
 * the visitor has begun a build it must finish in the same organization,
 * even if a prepared copy becomes available between calls. */
export const ensureMine = demoBootstrapMutation({
  args: {},
  handler: async (ctx): Promise<DemoCurrent> => {
    // The live session and its login, without loading Better Auth: this
    // runs once for each call of a start (lib/authUser.ts).
    const user = await liveAuthUser(ctx)
    if (!user?.isAnonymous) throw demoRefusal(DEMO_UNAVAILABLE.loginRequired, 'demo_unavailable')
    const receipt = await requireActiveDemo(ctx, ctx.authUserId, { ready: false })
    if (receipt.status === 'ready') {
      const org = receipt.org_id ? await byId(ctx, 'organizations', receipt.org_id) : null
      if (!org) throw demoRefusal()
      await recordDemoCreated(ctx, receipt._id)
      return publicReceipt(ctx, receipt)
    }
    const ready =
      (await claimPreparedDemo(ctx, receipt, user)) ||
      (await provisionPublicDemoStep(ctx, receipt, user)).done
    if (ready) await recordDemoCreated(ctx, receipt._id, Date.now())
    return publicReceipt(ctx, await ctx.db.get(receipt._id))
  },
})

/** Auth HTTP token creation cannot access ctx.db; this query supplies only
 * the already-created receipt's deadline to the server's JWT callback. */
export const tokenDeadline = internalQuery({
  args: { auth_user_id: v.string() },
  handler: async (ctx, { auth_user_id }): Promise<number> =>
    (await requireActiveDemo(ctx, auth_user_id, { ready: false })).expires_at,
})

export const expire = internalMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }): Promise<void> => {
    const receipt = await ctx.db
      .query('demo_sessions')
      .withIndex('by_uuid', (q) => q.eq('id', id))
      .unique()
    if (!receipt) return
    if (receipt.status !== 'deleting' && receipt.expires_at > Date.now()) return
    await ctx.db.patch(receipt._id, { status: 'deleting', cleanup_progress_at: Date.now() })
    // Anonymous visitors have no way to create secondary sessions. Remove a
    // bounded page immediately; the resumable purge drains any remainder.
    await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
      input: { model: 'session', where: [{ field: 'userId', value: receipt.auth_user_id }] },
      paginationOpts: { numItems: 100, cursor: null },
    })
    const cleanup_scheduled_id = await ctx.scheduler.runAfter(
      0,
      internal.internal.demoCleanup.purge,
      { demo_id: receipt.id },
    )
    await ctx.db.patch(receipt._id, { cleanup_scheduled_id })
  },
})
