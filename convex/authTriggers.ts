/* The Better Auth component's row triggers. auth.ts hands authTriggers to
 * the component client and names onCreate and onDelete as its trigger
 * functions. The component calls one as a nested function in the
 * transaction of the row's write, once for each row, so Better Auth's bulk
 * session delete, such as a ban, runs onDelete up to 200 times in one
 * transaction (the adapter's deleteMany, @convex-dev/better-auth).
 *
 * A nested call loads the imports of its module again, so this module
 * imports none of Better Auth. A trigger in a module that loads auth.ts
 * pays for that load for each session before it does anything, so a ban of
 * 200 sessions can fail on Convex's time limit for one transaction. */

import type { Triggers } from '@convex-dev/better-auth'
import { v } from 'convex/values'
import type { DataModel } from './_generated/dataModel'
import type { MutationCtx } from './_generated/server'
import { internalMutation } from './_generated/server'
import type authSchema from './betterAuth/schema'
import { clampDemoSession, expireDeletedDemoUser, registerDemoUser } from './lib/demo'
import { endSession } from './lib/sessionEnd'
import { clearPreferences } from './model/preferences'

/** Revokes every grant of OAuth client `clientId`, which Better Auth is
 * deleting. Nothing in Qivo restores a client, so they can never act again:
 * API access and Connected apps list them as revoked, and their webhook
 * subscriptions give back their quota at the organization's next
 * registration (model/webhookOwners.ts). */
async function revokeClientGrants(ctx: MutationCtx, clientId: string): Promise<void> {
  const now = new Date().toISOString()
  const grants = await ctx.db
    .query('oauth_connections')
    .withIndex('by_client', (q) => q.eq('client_id', clientId))
    .collect()
  for (const grant of grants)
    if (grant.revoked_at === undefined)
      await ctx.db.patch(grant._id, { revoked_at: now, revocation_reason: 'client_deleted' })
}

export const authTriggers: Triggers<DataModel, typeof authSchema> = {
  user: {
    onCreate: registerDemoUser,
    onDelete: async (ctx, user) => {
      await clearPreferences(ctx, user._id)
      await expireDeletedDemoUser(ctx, user._id)
    },
  },
  session: {
    onCreate: clampDemoSession,
    // A sign-out, a ban or any other delete ends the session now, also one
    // that expired before, so it ends every access token issued in it.
    onDelete: async (ctx, session) => endSession(ctx, session, Date.now()),
  },
  // Every delete of a client through Better Auth, such as its
  // /oauth2/delete-client route if Qivo ever serves it, ends the client's
  // grants. The component's own deletes (betterAuth/oauth.ts deleteClients)
  // run no trigger, so their callers end the grants first.
  oauthClient: {
    onDelete: async (ctx, client) => revokeClientGrants(ctx, client.clientId),
  },
}

const triggerArgs = { doc: v.any(), model: v.string() }
type Model = keyof typeof authTriggers

/** Runs the create trigger of the component row `doc` of `model`. */
export const onCreate = internalMutation({
  args: triggerArgs,
  handler: async (ctx, { doc, model }): Promise<null> => {
    await authTriggers[model as Model]?.onCreate?.(ctx, doc)
    return null
  },
})

/** Runs the delete trigger of the component row `doc` of `model`. */
export const onDelete = internalMutation({
  args: triggerArgs,
  handler: async (ctx, { doc, model }): Promise<null> => {
    await authTriggers[model as Model]?.onDelete?.(ctx, doc)
    return null
  },
})

/** The session delete trigger of the nightly cleanup of expired sessions
 * (authRetention.ts). A session that expired ended at its expiry: a code
 * exchange needs a live session, so only a refresh issues a token in it
 * afterwards, and a refresh token could issue that token again anyway. So
 * the cleanup ends the tokens issued before the expiry, and none for a
 * session that expired longer ago than an access token lasts. */
export const onExpiredDelete = internalMutation({
  args: triggerArgs,
  handler: async (ctx, { doc, model }): Promise<null> => {
    if (model === 'session') await endSession(ctx, doc, Math.min(doc.expiresAt, Date.now()))
    return null
  },
})
