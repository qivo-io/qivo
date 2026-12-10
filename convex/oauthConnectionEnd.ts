import { makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { components } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, type MutationCtx } from './_generated/server'

type ConnectionKey = Pick<Doc<'oauth_connections'>, 'id' | 'client_id' | 'auth_user_id'>

/** Refresh tokens one transaction revokes when a connection ends. Tests
 * lower it. A connection holds one refresh token without a revocation time,
 * and briefly none while a refresh rotates it: claimIssuance admits each
 * credential once, and the provider revokes the refresh token it rotates
 * before it stores the successor. A page is full only if that changes. */
export const CONNECTION_END = { refreshTokens: 100 }

const revokeLeftRef = makeFunctionReference<'mutation', ConnectionKey, null>(
  'oauthConnectionEnd:revokeTokensLeft',
)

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

/** Revokes the refresh tokens an ended connection's earlier transaction
 * left (revokeConnectionTokens), scheduling itself again while a page is
 * full. */
export const revokeTokensLeft = internalMutation({
  args: { id: v.string(), client_id: v.string(), auth_user_id: v.string() },
  handler: async (ctx, args): Promise<null> => {
    await revokeConnectionTokens(ctx, args)
    return null
  },
})
