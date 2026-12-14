import { v } from 'convex/values'
import { stream } from 'convex-helpers/server/stream'
import { mutation, query } from './_generated/server'
import schema from './schema'

/* Better Auth 1.6 keyed a Microsoft account by the ID token's `sub`, which
 * Microsoft makes different for every app. 1.7 keys it by `oid`, the user's
 * object id in their organization's directory, which is a GUID. Qivo keeps
 * no ID tokens and serves people from any organization, so no stored data
 * maps one to the other. The next Microsoft sign-in carries both, and
 * lib/microsoftAccounts.ts moves the account to `oid` then. */

/** A Microsoft object id: a GUID, which a `sub` never is. */
const OBJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Moves the Microsoft account keyed by `sub` to `oid`, both from one ID token.
 * Answers 'rekeyed', 'none' when no account has that `sub`, or 'conflict'
 * when another account already has that `oid`; it changes nothing then, so
 * the sign-in goes on with the account that has it. */
export const rekeyMicrosoftAccount = mutation({
  args: { sub: v.string(), oid: v.string() },
  handler: async (ctx, { sub, oid }) => {
    if (!sub || !OBJECT_ID.test(oid) || sub === oid) return 'none' as const
    const byKey = (accountId: string) =>
      ctx.db
        .query('account')
        .withIndex('accountId_providerId', (q) =>
          q.eq('accountId', accountId).eq('providerId', 'microsoft'),
        )
        .unique()
    const account = await byKey(sub)
    if (!account) return 'none' as const
    if (await byKey(oid)) return 'conflict' as const
    await ctx.db.patch(account._id, { accountId: oid, updatedAt: Date.now() })
    return 'rekeyed' as const
  },
})

const companyField = { google: 'googleHostedDomain', microsoft: 'microsoftTenantId' } as const

export const setCompany = mutation({
  args: {
    id: v.string(),
    providerId: v.union(v.literal('google'), v.literal('microsoft')),
    accountId: v.string(),
    company: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { id, providerId, accountId, company }) => {
    const key = ctx.db.normalizeId('account', id)
    const account = key ? await ctx.db.get(key) : null
    if (account?.providerId !== providerId || account.accountId !== accountId) return null
    if (providerId === 'microsoft' && company === null) return null
    const field = companyField[providerId]
    if (account[field] !== (company ?? undefined))
      await ctx.db.patch(account._id, { [field]: company ?? undefined })
    return null
  },
})

const PERSONAL_MICROSOFT_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad'

export const companyLogins = query({
  args: { userId: v.string() },
  returns: v.object({ logins: v.array(v.string()), complete: v.boolean() }),
  handler: async (ctx, { userId }) => {
    const logins = new Set<string>()
    // Share one read budget across linked accounts, leaving the rest of
    // the transaction for the admin lookup. Only a proven match warns.
    const { documentsRead } = await ctx.meta.getTransactionMetrics()
    let remaining = Math.min(4_000, Math.floor(documentsRead.remaining / 4))
    const accounts = ctx.db.query('account').withIndex('userId', (q) => q.eq('userId', userId))
    for await (const account of accounts) {
      if (--remaining <= 0) break
      const { providerId } = account
      if (providerId !== 'google' && providerId !== 'microsoft') continue
      const field = companyField[providerId]
      const company = account[field]
      if (!company) continue
      if (
        providerId === 'microsoft' &&
        (!OBJECT_ID.test(company) || company.toLowerCase() === PERSONAL_MICROSOFT_TENANT)
      )
        continue
      const peers = await ctx.db
        .query('account')
        .withIndex(`providerId_${field}`, (q) => q.eq('providerId', providerId).eq(field, company))
        .take(remaining)
      remaining -= peers.length
      for (const peer of peers) if (peer.userId !== userId) logins.add(peer.userId)
      if (remaining === 0) break
    }
    return { logins: [...logins].sort(), complete: remaining > 0 }
  },
})

/** One page of the Microsoft accounts: how many there are, how many still
 * have the `sub` key of Better Auth 1.6 rather than an `oid`, and how many
 * have no tenant recorded. It reads only and returns counts. Pass `cursor`
 * back until `done`. */
export const microsoftAccountKeys = query({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const page = await stream(ctx.db, schema)
      .query('account')
      .withIndex('providerId_userId', (q) => q.eq('providerId', 'microsoft'))
      .paginate({ cursor, numItems: 500 })
    const sub = page.page.filter((account) => !OBJECT_ID.test(account.accountId)).length
    return {
      accounts: page.page.length,
      sub,
      oid: page.page.length - sub,
      noTenant: page.page.filter((account) => !account.microsoftTenantId).length,
      cursor: page.continueCursor,
      done: page.isDone,
    }
  },
})

/** Which of `ids` name a login that exists (`live`), and which are no login
 * id at all (`invalid`), such as a string a write outside the app left. The
 * orphan sweep (files.ts reapOrphans) clears the appearance of the others,
 * whose login was removed, and keeps the invalid ones. Reads one login per
 * valid id. */
export const liveLogins = query({
  args: { ids: v.array(v.string()) },
  handler: async (ctx, { ids }) => {
    const live: string[] = []
    const invalid: string[] = []
    for (const id of ids) {
      const userId = ctx.db.normalizeId('user', id)
      if (userId === null) invalid.push(id)
      else if (await ctx.db.get(userId)) live.push(id)
    }
    return { live, invalid }
  },
})
