import { makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { components } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, type MutationCtx } from './_generated/server'

type ConnectionKey = Pick<Doc<'oauth_connections'>, 'id' | 'client_id' | 'auth_user_id'>

/** Refresh tokens one transaction revokes when a connection ends. Tests
 * lower it. A connection holds one refresh token without a revocation time,
 * and briefly none while a refresh rotates it: the provider's rotation
 * admits each refresh token once, also when claimIssuance lets several
 * requests with it through, and revokes it before it stores the
 * successor. A page is full only if that changes. */
export const CONNECTION_END = { refreshTokens: 100 }

/** How long after a replay ended a connection its refresh tokens are revoked
 * once more (revokeReplayedConnectionTokens): past the 30 minutes an action
 * in the Convex runtime may run, which the token endpoint is, so past any
 * token request that was in flight then. */
const REPLAY_SETTLE_MS = 40 * 60_000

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

/** Revokes the provider refresh tokens of `connection`, which a replay has
 * just ended, as revokeConnectionTokens does, and once more REPLAY_SETTLE_MS
 * later. A replay is a second token request with one credential, and the
 * first may still be in flight: the provider stores the successor of the
 * refresh token it rotates in a later mutation than the one that admitted it
 * (oauthConnections.ts claimIssuance), so the successor can arrive after
 * this revocation. A client that is refused here may drop what it holds and
 * never present that successor, which would then stay for good. */
export async function revokeReplayedConnectionTokens(
  ctx: MutationCtx,
  connection: ConnectionKey,
): Promise<number> {
  const revoked = await revokeConnectionTokens(ctx, connection)
  await ctx.scheduler.runAfter(REPLAY_SETTLE_MS, revokeLeftRef, {
    id: connection.id,
    client_id: connection.client_id,
    auth_user_id: connection.auth_user_id,
  })
  return revoked
}

/** Revokes the refresh tokens an ended connection's earlier transaction
 * left (revokeConnectionTokens) or that arrived after a replay ended it
 * (revokeReplayedConnectionTokens), scheduling itself again while a page is
 * full. */
export const revokeTokensLeft = internalMutation({
  args: { id: v.string(), client_id: v.string(), auth_user_id: v.string() },
  handler: async (ctx, args): Promise<null> => {
    await revokeConnectionTokens(ctx, args)
    return null
  },
})
