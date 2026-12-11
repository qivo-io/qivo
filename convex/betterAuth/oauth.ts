import { v } from 'convex/values'
import { stream } from 'convex-helpers/server/stream'
import type { Doc, Id } from './_generated/dataModel'
import { type MutationCtx, mutation, type QueryCtx, query } from './_generated/server'
import schema from './schema'

/** Deletes a client and the resource links that name it. Better Auth's own
 * delete would remove the links with the client (they cascade); a direct
 * delete must remove them itself, or they outlive the client. A client has
 * one link for each resource, and Qivo has one resource. */
async function deleteClient(ctx: MutationCtx, client: Doc<'oauthClient'>) {
  const links = await ctx.db
    .query('oauthClientResource')
    .withIndex('clientId_resourceId', (q) => q.eq('clientId', client.clientId))
    .collect()
  for (const link of links) await ctx.db.delete(link._id)
  await ctx.db.delete(client._id)
}

/** Whether a consent or a token still refers to the client. */
async function clientInUse(ctx: QueryCtx, clientId: string): Promise<boolean> {
  const consent = await ctx.db
    .query('oauthConsent')
    .withIndex('clientId_userId', (q) => q.eq('clientId', clientId))
    .first()
  if (consent) return true
  const access = await ctx.db
    .query('oauthAccessToken')
    .withIndex('clientId', (q) => q.eq('clientId', clientId))
    .first()
  if (access) return true
  const refresh = await ctx.db
    .query('oauthRefreshToken')
    .withIndex('clientId', (q) => q.eq('clientId', clientId))
    .first()
  return refresh !== null
}

/** One page of the clients registered before `before`, oldest first, keeping
 * only those no consent or token refers to. A page ends after `numItems`
 * clients or after reading about `maximumBytesRead` bytes of client rows,
 * because rows registered before the metadata cap can each approach 1 MiB.
 * `cursor` holds the index key of the last client read, so clients that share
 * a creation time are not skipped; it is null when no older client is left.
 * Components cannot use the built-in `.paginate()`, so convex-helpers pages
 * the index. The app checks its own connections before it deletes any
 * (oauthRegistrations.ts sweepClients). */
export const unusedClients = query({
  args: {
    cursor: v.union(v.string(), v.null()),
    before: v.number(),
    numItems: v.number(),
    maximumBytesRead: v.number(),
  },
  handler: async (ctx, args) => {
    const page = await stream(ctx.db, schema)
      .query('oauthClient')
      .withIndex('by_creation_time', (q) => q.lt('_creationTime', args.before))
      .paginate({
        cursor: args.cursor,
        numItems: args.numItems,
        maximumBytesRead: args.maximumBytesRead,
      })
    const clientIds: string[] = []
    for (const client of page.page)
      if (!(await clientInUse(ctx, client.clientId))) clientIds.push(client.clientId)
    return { clientIds, cursor: page.isDone ? null : page.continueCursor }
  },
})

/** Deletes each named client that was registered before `before` and that no
 * consent or token refers to. Returns how many it deleted. */
export const deleteUnusedClients = mutation({
  args: { clientIds: v.array(v.string()), before: v.number() },
  handler: async (ctx, args) => {
    let deleted = 0
    for (const clientId of args.clientIds) {
      const client = await ctx.db
        .query('oauthClient')
        .withIndex('clientId', (q) => q.eq('clientId', clientId))
        .first()
      if (!client || client._creationTime >= args.before || (await clientInUse(ctx, clientId)))
        continue
      await deleteClient(ctx, client)
      deleted += 1
    }
    return deleted
  },
})

/** Deletes up to `numItems` of the clients with the given `clientId`, or
 * registered by the given `userId`, with their resource links. `isDone` says
 * whether none is left. For the app's own deletes, which Better Auth's
 * delete path does not run, and neither does the app's trigger that revokes
 * a deleted client's grants (authTriggers.ts): a caller deletes or revokes
 * every oauth_connections row of the client first, as oauthSmoke.ts does.
 * The demo purge (internal/demoCleanup.ts) deletes only the purged login's
 * own rows, because the demo serves no OAuth (http.ts), so no other login
 * holds a grant of its clients. */
export const deleteClients = mutation({
  args: {
    field: v.union(v.literal('clientId'), v.literal('userId')),
    value: v.string(),
    numItems: v.number(),
  },
  handler: async (ctx, { field, value, numItems }) => {
    const clients = await ctx.db
      .query('oauthClient')
      .withIndex(field, (q) => q.eq(field, value))
      .take(numItems + 1)
    const deleting = clients.slice(0, numItems)
    for (const client of deleting) await deleteClient(ctx, client)
    return { count: deleting.length, isDone: clients.length <= numItems }
  },
})

/** Deletes up to `numItems` consents of login `userId` to client `clientId`
 * that name `referenceId`, an app oauth_connections id, and answers how many
 * it deleted. Fewer than `numItems` means none is left. For a connection
 * request that no app completed (app oauthRegistrations.ts sweepRequests),
 * whose consent would otherwise keep the client from the cleanup of unused
 * clients (unusedClients). */
export const deleteConsents = mutation({
  args: { clientId: v.string(), referenceId: v.string(), userId: v.string(), numItems: v.number() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const consents = await ctx.db
      .query('oauthConsent')
      .withIndex('clientId_referenceId_userId', (q) =>
        q
          .eq('clientId', args.clientId)
          .eq('referenceId', args.referenceId)
          .eq('userId', args.userId),
      )
      .take(args.numItems)
    for (const consent of consents) await ctx.db.delete(consent._id)
    return consents.length
  },
})

/** Deletes up to `numItems` OAuth token rows that protect nothing any more,
 * and answers how many it deleted (app authRetention.ts expireTokens):
 * - An access token that expired before `expiredBefore`. /mcp refuses it
 *   anyway (oauthAccess.ts lookupAccess), and revoking it changes
 *   nothing.
 * - A refresh token revoked before `revokedBefore`, such as one a refresh
 *   rotated or one of a connection that ended (revokeConnectionRefreshTokens).
 *   Qivo's adapter hides a revoked one from Better Auth (lib/oauthAdapter.ts),
 *   and Qivo detects its replay by the hash it keeps of a used one for 31
 *   days after its use (oauth_credential_uses), so the row protects nothing.
 * A refresh token without a revocation time is not deleted here for its
 * stored expiry: Qivo's adapter renews one until its connection ends, also
 * one stored with an earlier release's 30-day expiry. The app looks at the
 * connection of one past that expiry first (expiredRefreshTokens). */
export const deleteSpentTokens = mutation({
  args: { expiredBefore: v.number(), revokedBefore: v.number(), numItems: v.number() },
  handler: async (ctx, args) => {
    let left = args.numItems
    const remove = async (rows: Array<{ _id: Id<'oauthAccessToken' | 'oauthRefreshToken'> }>) => {
      for (const row of rows) await ctx.db.delete(row._id)
      left -= rows.length
    }
    await remove(
      await ctx.db
        .query('oauthAccessToken')
        .withIndex('expiresAt', (q) => q.gt('expiresAt', 0).lt('expiresAt', args.expiredBefore))
        .take(left),
    )
    if (left > 0)
      await remove(
        await ctx.db
          .query('oauthRefreshToken')
          .withIndex('revoked_expiresAt', (q) =>
            q.gt('revoked', 0).lt('revoked', args.revokedBefore),
          )
          .take(left),
      )
    return args.numItems - left
  },
})

/** Up to `numItems` refresh tokens without a revocation time, which `read`
 * takes from an index range that ends in `revoked`. Convex stores a token
 * without one with no `revoked` field, as the provider writes a new one, or
 * with null, which the provider's `revoked eq null` matches as well
 * (@convex-dev/better-auth). */
async function takeUnrevoked(
  numItems: number,
  read: (revoked: undefined | null, numItems: number) => Promise<Doc<'oauthRefreshToken'>[]>,
) {
  const tokens: Doc<'oauthRefreshToken'>[] = []
  for (const revoked of [undefined, null])
    if (tokens.length < numItems) tokens.push(...(await read(revoked, numItems - tokens.length)))
  return tokens
}

/** Revokes, as of `now`, up to `numItems` refresh tokens of one OAuth
 * connection that have no revocation time, so that deleteSpentTokens deletes
 * them, and answers how many it revoked. Fewer than `numItems` means none is
 * left. The app runs it whenever a connection ends
 * (oauthConnectionEnd.ts). It reads only the tokens it revokes, however
 * many the connection's rotations revoked before. A token names its
 * connection as `referenceId`, and the lookup keeps to that one connection:
 * the same login and client may hold others that must keep renewing. */
export const revokeConnectionRefreshTokens = mutation({
  args: {
    clientId: v.string(),
    referenceId: v.string(),
    userId: v.string(),
    now: v.number(),
    numItems: v.number(),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const tokens = await takeUnrevoked(args.numItems, (revoked, numItems) =>
      ctx.db
        .query('oauthRefreshToken')
        .withIndex('clientId_referenceId_userId_revoked', (q) =>
          q
            .eq('clientId', args.clientId)
            .eq('referenceId', args.referenceId)
            .eq('userId', args.userId)
            .eq('revoked', revoked),
        )
        .take(numItems),
    )
    for (const token of tokens) await ctx.db.patch(token._id, { revoked: args.now })
    return tokens.length
  },
})

/** Up to `numItems` refresh tokens without a revocation time whose stored
 * expiry is before `expiredBefore`, each with the connection it names
 * (`referenceId`, an app oauth_connections id), or null when it names none.
 * The app decides by the connection whether to keep one
 * (settleExpiredRefreshTokens). */
export const expiredRefreshTokens = query({
  args: { expiredBefore: v.number(), numItems: v.number() },
  returns: v.array(
    v.object({ id: v.id('oauthRefreshToken'), connectionId: v.union(v.string(), v.null()) }),
  ),
  handler: async (ctx, args) => {
    const tokens = await takeUnrevoked(args.numItems, (revoked, numItems) =>
      ctx.db
        .query('oauthRefreshToken')
        .withIndex('revoked_expiresAt', (q) =>
          q.eq('revoked', revoked).gt('expiresAt', 0).lt('expiresAt', args.expiredBefore),
        )
        .take(numItems),
    )
    return tokens.map((token) => ({ id: token._id, connectionId: token.referenceId ?? null }))
  },
})

/** Deletes each refresh token of `ended`, and gives each of `live` the
 * expiry Qivo's adapter already hands the provider (lib/oauthAdapter.ts), its
 * issue plus `lifetime` ms, so that expiredRefreshTokens does not find it
 * again. Either applies only to a token that still has no revocation time
 * and an expiry before `expiredBefore`. Answers how many it deleted. */
export const settleExpiredRefreshTokens = mutation({
  args: {
    ended: v.array(v.id('oauthRefreshToken')),
    live: v.array(v.id('oauthRefreshToken')),
    expiredBefore: v.number(),
    lifetime: v.number(),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const expired = async (id: Id<'oauthRefreshToken'>) => {
      const token = await ctx.db.get(id)
      const expiresAt = token?.expiresAt ?? 0
      return token && token.revoked == null && expiresAt > 0 && expiresAt < args.expiredBefore
        ? token
        : null
    }
    let deleted = 0
    for (const id of args.ended)
      if (await expired(id)) {
        await ctx.db.delete(id)
        deleted += 1
      }
    for (const id of args.live) {
      const token = await expired(id)
      if (token)
        await ctx.db.patch(id, {
          expiresAt: (token.createdAt ?? token._creationTime) + args.lifetime,
        })
    }
    return deleted
  },
})

/** Revokes, as of `now`, the access tokens of login `userId` on one page of
 * its tokens that have neither expired nor been revoked, and answers where
 * the next page starts, or null when no token is left. A ban revokes them
 * all (app adminAuth.ts setBan), also those issued in a session that had
 * already ended, which the session's end does not reach. */
export const revokeAccessTokens = mutation({
  args: {
    userId: v.string(),
    now: v.number(),
    cursor: v.union(v.string(), v.null()),
    numItems: v.number(),
  },
  handler: async (ctx, args) => {
    const page = await stream(ctx.db, schema)
      .query('oauthAccessToken')
      .withIndex('userId', (q) => q.eq('userId', args.userId))
      .paginate({ cursor: args.cursor, numItems: args.numItems })
    for (const token of page.page)
      if (token.revoked == null && (token.expiresAt ?? 0) > args.now)
        await ctx.db.patch(token._id, { revoked: args.now })
    return page.isDone ? null : page.continueCursor
  },
})

/** The refresh token and access token whose stored hashes are `refresh` and
 * `access`, each null when no row holds it, with what the app checks before
 * it gives them to a client again (app oauthConnections.ts refreshAgain). */
export const issuedTokens = query({
  args: { refresh: v.string(), access: v.string() },
  returns: v.object({
    refresh: v.union(
      v.null(),
      v.object({
        clientId: v.string(),
        referenceId: v.union(v.string(), v.null()),
        revoked: v.union(v.number(), v.null()),
      }),
    ),
    access: v.union(
      v.null(),
      v.object({
        clientId: v.string(),
        referenceId: v.union(v.string(), v.null()),
        revoked: v.union(v.number(), v.null()),
        expiresAt: v.number(),
        scopes: v.array(v.string()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const refresh = await ctx.db
      .query('oauthRefreshToken')
      .withIndex('token', (q) => q.eq('token', args.refresh))
      .first()
    const access = await ctx.db
      .query('oauthAccessToken')
      .withIndex('token', (q) => q.eq('token', args.access))
      .first()
    return {
      refresh: refresh && {
        clientId: refresh.clientId,
        referenceId: refresh.referenceId ?? null,
        revoked: refresh.revoked ?? null,
      },
      access: access && {
        clientId: access.clientId,
        referenceId: access.referenceId ?? null,
        revoked: access.revoked ?? null,
        expiresAt: access.expiresAt ?? 0,
        scopes: access.scopes,
      },
    }
  },
})
