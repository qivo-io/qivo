/* OAuth client registration limits and cleanup. lib/oauthRegistration.ts
 * holds the limits and explains them. The Better Auth hook in
 * lib/oauthProvider.ts calls admit before the provider stores a client; the
 * crons run the three sweeps. */

import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, type MutationCtx, type QueryCtx } from './_generated/server'
import { OAUTH_REQUEST_MS } from './lib/oauth'
import {
  OAUTH_REGISTRATION_SOURCE_PREFIX,
  OAUTH_REGISTRATION_TOTAL_KEY,
  OAUTH_REGISTRATION_WINDOW_MS,
  OAUTH_REGISTRATIONS_TOTAL,
  OAUTH_UNUSED_CLIENT_TTL_MS,
  registrationSourceCounters,
} from './lib/oauthRegistration'

/** Counts one client registration from `address` (null when the backend did
 * not report it) against its source counters and the deployment's counter,
 * each with an hourly limit. When any limit is full it writes nothing and
 * returns the seconds until the window ends. All counters move together, so
 * a refused registration uses no capacity and leaves no counter row behind.
 * It logs once when a counter reaches its limit, without the address, so an
 * operator sees that registrations are being refused. Throws when the
 * counters cannot be read; the caller then refuses the registration. */
export const admit = internalMutation({
  args: { address: v.union(v.string(), v.null()) },
  handler: async (ctx, { address }): Promise<{ admitted: boolean; retryAfter: number }> => {
    const secret = process.env.BETTER_AUTH_SECRET
    if (!secret) throw new Error('BETTER_AUTH_SECRET is not set')
    const now = Date.now()
    const windowStart =
      Math.floor(now / OAUTH_REGISTRATION_WINDOW_MS) * OAUTH_REGISTRATION_WINDOW_MS
    const counters = [
      ...(await registrationSourceCounters(address, secret)),
      { key: OAUTH_REGISTRATION_TOTAL_KEY, limit: OAUTH_REGISTRATIONS_TOTAL },
    ]
    const rows = await Promise.all(
      counters.map(({ key }) =>
        ctx.db
          .query('machine_rate_limits')
          .withIndex('by_key', (q) => q.eq('key', key))
          .unique(),
      ),
    )
    const counts = rows.map((row) => (row?.window_start === windowStart ? row.count : 0))
    if (counters.some(({ limit }, i) => counts[i] >= limit))
      return {
        admitted: false,
        retryAfter: Math.ceil((windowStart + OAUTH_REGISTRATION_WINDOW_MS - now) / 1000),
      }
    for (const [i, { key, limit }] of counters.entries()) {
      const row = rows[i]
      if (row) await ctx.db.patch(row._id, { window_start: windowStart, count: counts[i] + 1 })
      else await ctx.db.insert('machine_rate_limits', { key, window_start: windowStart, count: 1 })
      if (counts[i] + 1 === limit)
        console.warn(
          key === OAUTH_REGISTRATION_TOTAL_KEY
            ? `OAuth client registrations reached the deployment limit of ${limit} for this hour. New registrations are refused until the hour ends.`
            : `One source reached its OAuth client registration limit of ${limit} for this hour.`,
        )
    }
    return { admitted: true, retryAfter: 0 }
  },
})

const CLIENTS_PER_LEG = 100
// Client rows read per leg, in bytes. The leg reads each client again before
// it deletes it, so even with rows near the 1 MiB document limit it stays well
// below Convex's 16 MiB read limit.
const CLIENT_BYTES_PER_LEG = 2 * 1024 * 1024
const COUNTERS_PER_LEG = 500

/** Whether a Qivo connection keeps the client. A connection someone approved
 * keeps it, even after it was revoked, and so does an authorization that is
 * still pending. A pending authorization that expired does not, so opening
 * the consent page without approving keeps no client. */
async function clientConnected(ctx: QueryCtx, clientId: string): Promise<boolean> {
  const approved = await ctx.db
    .query('oauth_connections')
    .withIndex('by_client', (q) => q.eq('client_id', clientId).gt('approved_at', ''))
    .first()
  if (approved) return true
  const pending = await ctx.db
    .query('oauth_connections')
    .withIndex('by_client', (q) =>
      q
        .eq('client_id', clientId)
        .eq('approved_at', undefined)
        .gt('authorization_expires_at', new Date().toISOString()),
    )
    .first()
  return pending !== null
}

/** Deletes OAuth clients older than OAUTH_UNUSED_CLIENT_TTL_MS that no
 * consent, token, approved connection or pending authorization refers to, a
 * page per leg, oldest first. The daily cron starts it with no arguments;
 * each leg schedules the next. The component query, this check and the
 * delete run in one transaction. */
export const sweepClients = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args): Promise<null> => {
    const before = Date.now() - OAUTH_UNUSED_CLIENT_TTL_MS
    const page: { clientIds: string[]; cursor: string | null } = await ctx.runQuery(
      components.betterAuth.oauth.unusedClients,
      {
        cursor: args.cursor ?? null,
        before,
        numItems: CLIENTS_PER_LEG,
        maximumBytesRead: CLIENT_BYTES_PER_LEG,
      },
    )
    const unused: string[] = []
    for (const clientId of page.clientIds)
      if (!(await clientConnected(ctx, clientId))) unused.push(clientId)
    if (unused.length > 0)
      await ctx.runMutation(components.betterAuth.oauth.deleteUnusedClients, {
        clientIds: unused,
        before,
      })
    if (page.cursor !== null)
      await ctx.scheduler.runAfter(0, internal.oauthRegistrations.sweepClients, {
        cursor: page.cursor,
      })
    return null
  },
})

/** How long after a connection request can last no longer (lib/oauth.ts
 * OAUTH_REQUEST_MS from when Qivo stored it) the nightly cleanup deletes it
 * when no app collected its access. Qivo issues a request's last code before
 * its end (oauthConnections.ts ensure), a code lasts 10 minutes (Better
 * Auth's codeExpiresIn), and the token request that exchanges it is an HTTP
 * action, which may run up to 30 minutes. An hour leaves no exchange that
 * could still succeed. */
export const REQUEST_SETTLE_MS = 60 * 60_000

/** What one leg of the cleanup of connection requests handles at most:
 * `rows` it deletes (requests, their code hashes and their consents) and
 * `bytes` of requests it reads, far below Convex's read limit for one
 * transaction whatever a request's size. Tests lower `rows`. */
export const REQUEST_CLEANUP = { rows: 500, bytes: 2 * 1024 * 1024 }

/** Deletes connection request `request`, which no app completed, with the
 * hashes of its codes and the Better Auth consents that name it, using at
 * most `budget` rows, and answers how many it deleted. The request goes
 * last, once nothing that names it is left, so a leg that runs out of
 * rows first leaves it for the next leg to find again. */
async function deleteRequest(
  ctx: MutationCtx,
  request: Doc<'oauth_connections'>,
  budget: number,
): Promise<number> {
  const uses = await ctx.db
    .query('oauth_credential_uses')
    .withIndex('by_connection', (q) => q.eq('connection_id', request.id))
    .take(budget)
  for (const use of uses) await ctx.db.delete(use._id)
  let spent = uses.length
  if (spent >= budget) return spent
  // Better Auth stores a consent only when the person accepts, after ensure
  // has set approved_at, so a request that was never approved has none.
  if (request.approved_at !== undefined)
    spent += await ctx.runMutation(components.betterAuth.oauth.deleteConsents, {
      clientId: request.client_id,
      referenceId: request.id,
      userId: request.auth_user_id,
      numItems: budget - spent,
    })
  if (spent >= budget) return spent
  await ctx.db.delete(request._id)
  return spent + 1
}

/** One leg of the nightly cleanup of connection requests: deletes the
 * oauth_connections rows whose app never collected its access (lib/oauth.ts
 * connectionCollected) and that Qivo stored more than OAUTH_REQUEST_MS and
 * REQUEST_SETTLE_MS ago, approved or not, revoked or not, each with what
 * deleteRequest deletes. It goes by the time Qivo stored the row and not by
 * the end the row holds, which a row from before OAUTH_REQUEST_MS bounded it
 * took from the client. A leg stops at REQUEST_CLEANUP.rows deleted rows or
 * REQUEST_CLEANUP.bytes of requests read and then schedules the next. A
 * connection an app collected is never read. It writes no audit row. Once a
 * client's requests are gone, sweepClients deletes the client when nothing
 * else refers to it. */
export const sweepRequests = internalMutation({
  args: {},
  handler: async (ctx): Promise<null> => {
    const before = Date.now() - OAUTH_REQUEST_MS - REQUEST_SETTLE_MS
    let left = REQUEST_CLEANUP.rows
    const requests = await ctx.db
      .query('oauth_connections')
      .withIndex('by_code_used', (q) => q.eq('code_used_at', undefined).lt('_creationTime', before))
      .paginate({ cursor: null, numItems: left, maximumBytesRead: REQUEST_CLEANUP.bytes })
    for (const request of requests.page) {
      left -= await deleteRequest(ctx, request, left)
      if (left <= 0) break
    }
    if (left <= 0 || !requests.isDone)
      await ctx.scheduler.runAfter(0, internal.oauthRegistrations.sweepRequests, {})
    return null
  },
})

/** Deletes per-source registration counters from earlier windows, which
 * admit no longer reads. The hourly cron starts it with no arguments; a leg
 * that read a full batch schedules the next after its last key. */
export const sweepCounters = internalMutation({
  args: { after: v.optional(v.string()) },
  handler: async (ctx, args): Promise<null> => {
    const windowStart =
      Math.floor(Date.now() / OAUTH_REGISTRATION_WINDOW_MS) * OAUTH_REGISTRATION_WINDOW_MS
    const rows = await ctx.db
      .query('machine_rate_limits')
      .withIndex('by_key', (q) =>
        q
          .gt('key', args.after ?? OAUTH_REGISTRATION_SOURCE_PREFIX)
          .lt('key', `${OAUTH_REGISTRATION_SOURCE_PREFIX}~`),
      )
      .take(COUNTERS_PER_LEG)
    for (const row of rows) if (row.window_start < windowStart) await ctx.db.delete(row._id)
    if (rows.length === COUNTERS_PER_LEG)
      await ctx.scheduler.runAfter(0, internal.oauthRegistrations.sweepCounters, {
        after: rows[rows.length - 1].key,
      })
    return null
  },
})
