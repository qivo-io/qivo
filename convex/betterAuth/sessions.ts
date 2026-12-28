/* Session lookups for app functions that must not load Better Auth. A
 * nested call loads the imports of its module again, and adapter.ts loads
 * all of Better Auth through auth.ts's options, so this module imports
 * neither (see ../authTriggers.ts and ../lib/authUser.ts). Better Auth
 * upgrades re-check it against the release's session rules
 * (qivo-internal docs/better-auth-upgrade.md). */

import { v } from 'convex/values'
import { digestText } from '../lib/archiveCursorSeal'
import { MICROSOFT_GUID, workMicrosoftTenant } from '../lib/workMicrosoft'
import type { Doc } from './_generated/dataModel'
import { mutation, type QueryCtx, query } from './_generated/server'
import { workProvider } from './schema'

const sessionArgs = { sessionId: v.string(), userId: v.string() }

async function liveSession(ctx: QueryCtx, sessionId: string, userId: string) {
  const sessionKey = ctx.db.normalizeId('session', sessionId)
  const session = sessionKey ? await ctx.db.get(sessionKey) : null
  if (!session || !(session.expiresAt > Date.now()) || session.userId !== userId) return null
  const userKey = ctx.db.normalizeId('user', userId)
  const user = userKey ? await ctx.db.get(userKey) : null
  return user && { session, user }
}

/** The login of session `sessionId`, or null unless that session exists,
 * has not expired and belongs to `userId`, and that login exists. One call
 * proves what the adapter's safeGetAuthUser, which Qivo does not call,
 * proves with two adapter.findOne calls, and also that the session is the
 * login's. An expiry that is not a number refuses, as the adapter's `gt`
 * filter does. */
export const liveSessionUser = query({
  args: sessionArgs,
  returns: v.union(
    v.null(),
    v.object({
      _id: v.string(),
      name: v.string(),
      email: v.string(),
      emailVerified: v.boolean(),
      isAnonymous: v.union(v.boolean(), v.null()),
    }),
  ),
  handler: async (ctx, { sessionId, userId }) => {
    const live = await liveSession(ctx, sessionId, userId)
    if (!live) return null
    const { user } = live
    return {
      _id: user._id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      isAnonymous: user.isAnonymous ?? null,
    }
  },
})

async function eligibleSession(ctx: QueryCtx, sessionId: string, userId: string) {
  const live = await liveSession(ctx, sessionId, userId)
  if (!live || live.session.impersonatedBy || live.user.isAnonymous) return null
  const { banned, banExpires } = live.user
  if (banned && (banExpires == null || banExpires > Date.now())) return null
  return live
}

function binding(session: Doc<'session'>, user: Doc<'user'>, account: Doc<'account'>) {
  return digestText(
    JSON.stringify([
      session._id,
      user._id,
      user.email,
      account._id,
      account.providerId,
      account.accountId,
    ]),
  )
}

export const attestWorkIdentity = mutation({
  args: { ...sessionArgs, providerId: workProvider, accountId: v.string(), company: v.string() },
  returns: v.null(),
  handler: async (ctx, { sessionId, userId, providerId, accountId, company }) => {
    if (
      providerId === 'microsoft' &&
      (!workMicrosoftTenant(company) || !MICROSOFT_GUID.test(accountId))
    )
      return null
    const live = await eligibleSession(ctx, sessionId, userId)
    if (!live || live.session.workSignIn) return null
    const account = await ctx.db
      .query('account')
      .withIndex('accountId_providerId', (q) =>
        q.eq('accountId', accountId).eq('providerId', providerId),
      )
      .unique()
    if (account?.userId !== userId) return null
    await ctx.db.patch(live.session._id, {
      workSignIn: {
        provider: providerId,
        company,
        account: account._id,
        binding: await binding(live.session, live.user, account),
      },
    })
    return null
  },
})

export const workIdentity = query({
  args: { ...sessionArgs, createdAfter: v.optional(v.number()) },
  returns: v.union(v.null(), v.object({ provider: workProvider, company: v.string() })),
  handler: async (ctx, { sessionId, userId, createdAfter }) => {
    const live = await eligibleSession(ctx, sessionId, userId)
    if (!live?.user.emailVerified || !live.session.workSignIn) return null
    if (
      createdAfter !== undefined &&
      !(live.session.createdAt > createdAfter && live.session.createdAt <= Date.now())
    )
      return null
    const proof = live.session.workSignIn
    const account = await ctx.db.get(proof.account)
    if (account?.userId !== userId || account.providerId !== proof.provider) return null
    if ((await binding(live.session, live.user, account)) !== proof.binding) return null
    return { provider: proof.provider, company: proof.company }
  },
})

export const linkMicrosoft = mutation({
  args: {
    ...sessionArgs,
    email: v.string(),
    accountId: v.string(),
    company: v.string(),
    freshAge: v.number(),
  },
  returns: v.union(v.boolean(), v.literal('stale')),
  handler: async (ctx, { sessionId, userId, email, accountId, company, freshAge }) => {
    const live = await eligibleSession(ctx, sessionId, userId)
    if (!live?.user.emailVerified || live.user.email !== email) return false
    if (!workMicrosoftTenant(company) || !MICROSOFT_GUID.test(accountId)) return false
    const owner = await ctx.db
      .query('account')
      .withIndex('accountId_providerId', (q) =>
        q.eq('accountId', accountId).eq('providerId', 'microsoft'),
      )
      .unique()
    if (owner) {
      if (owner.userId !== userId) return false
      if (owner.microsoftTenantId !== undefined) return owner.microsoftTenantId === company
      await ctx.db.patch(owner._id, { microsoftTenantId: company })
      return true
    }
    if (freshAge !== 0 && Date.now() - live.session.createdAt >= freshAge * 1_000)
      return 'stale' as const
    const existing = await ctx.db
      .query('account')
      .withIndex('providerId_userId', (q) => q.eq('providerId', 'microsoft').eq('userId', userId))
      .filter((q) => q.eq(q.field('microsoftTenantId'), company))
      .first()
    if (existing) return false
    const now = Date.now()
    await ctx.db.insert('account', {
      userId,
      providerId: 'microsoft',
      accountId,
      microsoftTenantId: company,
      createdAt: now,
      updatedAt: now,
    })
    return true
  },
})
