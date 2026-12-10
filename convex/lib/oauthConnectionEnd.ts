import { components } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'

/** Revokes the provider refresh tokens of `connection`, which has ended for
 * good, so that the nightly cleanup deletes them (authRetention.ts
 * expireTokens). Every path that revokes or deletes a connection runs it:
 * a refresh token never expires on its own (lib/oauthAdapter.ts), so the
 * newest one of an ended connection would otherwise stay. Answers how many
 * it revoked. */
export async function revokeConnectionTokens(
  ctx: MutationCtx,
  connection: Doc<'oauth_connections'>,
): Promise<number> {
  return await ctx.runMutation(components.betterAuth.oauth.revokeConnectionRefreshTokens, {
    clientId: connection.client_id,
    referenceId: connection.id,
    userId: connection.auth_user_id,
    now: Date.now(),
  })
}
