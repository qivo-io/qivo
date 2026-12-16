import { makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { components } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import { internalMutation, type MutationCtx } from './_generated/server'
import { OAUTH_REQUEST_MS } from './lib/oauth'

type ConnectionKey = Pick<Doc<'oauth_connections'>, 'id' | 'client_id' | 'auth_user_id'>

/** A connection holds one refresh token without a revocation time,
 * and briefly none while a refresh rotates it: the provider's rotation
 * admits each refresh token once, also when claimIssuance lets several
 * requests with it through, and revokes it before it stores the
 * successor. Retirement processes ten connections at a time so even ten
 * full pages of tokens fit beside the agent's keys and subscriptions. */
export const CONNECTION_END = { refreshTokens: 100, agentConnections: 10 }

/** Past the 30 minutes a consent or token request can run as a Convex action. */
const OAUTH_ACTION_SETTLE_MS = 40 * 60_000

const revokeLeftRef = makeFunctionReference<'mutation', ConnectionKey, null>(
  'oauthConnectionEnd:revokeTokensLeft',
)

const forgetCancelledRef = makeFunctionReference<
  'mutation',
  { id: Id<'oauth_cancelled_requests'> },
  null
>('oauthConnectionEnd:forgetCancelledRequest')

/** Run in the transaction that deletes the connection. A page opened just
 * before getContext stops showing the saved request can carry a fresh
 * ten-minute signature. A consent it submits can still be in flight after
 * that. The client's exp on an authorization without a prompt can be earlier
 * than either, so count both windows from the server's creation time. */
export async function endRemovedConnection(ctx: MutationCtx, connection: Doc<'oauth_connections'>) {
  const revoked = await revokeConnectionTokens(ctx, connection)
  const forgetAt = connection._creationTime + 2 * OAUTH_REQUEST_MS + OAUTH_ACTION_SETTLE_MS
  if (forgetAt <= Date.now()) return revoked
  const id = await ctx.db.insert('oauth_cancelled_requests', {
    authorization_hash: connection.authorization_hash,
  })
  await ctx.scheduler.runAt(forgetAt, forgetCancelledRef, { id })
  return revoked + 1
}

export const forgetCancelledRequest = internalMutation({
  args: { id: v.id('oauth_cancelled_requests') },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id)
  },
})

/** Revokes the provider refresh tokens of `connection`, which has ended for
 * good, so that the nightly cleanup deletes them (authRetention.ts
 * expireTokens). A refresh token never expires on its own
 * (lib/oauthAdapter.ts), so a path that ends a connection and does not
 * delete its refresh tokens itself runs this, or the newest one would stay.
 * A refused issuance for a connection that ended or is gone runs it too
 * (oauthConnections.ts claimIssuance). Revokes at most
 * CONNECTION_END.refreshTokens in the caller's transaction and schedules the
 * rest. Answers how many it revoked there, which is also how many token rows
 * it read. */
export async function revokeConnectionTokens(
  ctx: MutationCtx,
  connection: ConnectionKey,
): Promise<number> {
  const numItems = CONNECTION_END.refreshTokens
  const revoked = await ctx.runMutation(components.betterAuth.oauth.revokeConnectionRefreshTokens, {
    clientId: connection.client_id,
    referenceId: connection.id,
    userId: connection.auth_user_id,
    now: Date.now(),
    numItems,
  })
  if (revoked === numItems)
    await ctx.scheduler.runAfter(0, revokeLeftRef, {
      id: connection.id,
      client_id: connection.client_id,
      auth_user_id: connection.auth_user_id,
    })
  return revoked
}

/** A request admitted before replay or retirement can still store a new
 * refresh token after revocation. The client may never present it, so
 * revoke again once every such request has finished. */
export async function revokeConnectionTokensAndRecheck(
  ctx: MutationCtx,
  connection: ConnectionKey,
): Promise<number> {
  const revoked = await revokeConnectionTokens(ctx, connection)
  await ctx.scheduler.runAfter(OAUTH_ACTION_SETTLE_MS, revokeLeftRef, {
    id: connection.id,
    client_id: connection.client_id,
    auth_user_id: connection.auth_user_id,
  })
  return revoked
}

export const revokeTokensLeft = internalMutation({
  args: { id: v.string(), client_id: v.string(), auth_user_id: v.string() },
  handler: async (ctx, args): Promise<null> => {
    await revokeConnectionTokens(ctx, args)
    return null
  },
})
