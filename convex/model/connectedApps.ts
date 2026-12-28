/* A connection belongs to the login that approved it, so even a login
 * without a seat can list its connections. The list reads one range of
 * oauth_connections by_auth_user_approved and names a connection's
 * seat and organization, or "Removed member" and "Removed organization"
 * once they are gone.
 *
 * The list reads through the shared name-ordered reader
 * (lib/namedPages.ts) in descending order, keyed by approved_at with the
 * tie [_creationTime, _id], Convex's implicit last fields, so equal
 * approval times come newest row first. Every range starts above an
 * approved_at of '', so the unfinished authorizations every opened connect
 * page leaves are never read. An approval whose app has not collected its
 * access yet is read and left out (lib/oauth.ts connectionCollected) until
 * the app does, or until the nightly cleanup deletes the request
 * (oauthRegistrations.ts sweepRequests). ensure (oauthConnections.ts) sets
 * approved_at once, so a connection never moves in the list. A cursor is
 * sealed to the list, login, search's name key and agent filter. A batch
 * reads under a read share of its own (CONNECTED_APPS) and answers
 * `stopped` where the share ended it.
 *
 * This module and connectedApps.ts load no Better Auth package and not
 * auth.ts, so the list's first call on a fresh isolate pays no load of
 * them (convex/tests/authTriggers.test.ts). Whether an app's OAuth client
 * still exists is one indexed read of the Better Auth component
 * (lib/access.ts findOAuthClient), which loads no Better Auth either. */

import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { findOAuthClient } from '../lib/access'
import type { ReadCeiling } from '../lib/archivedTasks'
import { byId } from '../lib/db'
import { refuseDemoFeature } from '../lib/demo'
import { badRequest } from '../lib/functions'
import { limitedText } from '../lib/limitRules'
import { LIMITS, LIST_BATCH } from '../lib/limits'
import {
  indexAfter,
  type ListBatch,
  listBatch,
  NAMED_READ,
  type NamedAt,
  type NamedIndex,
  namedCeiling,
  openNamedCursor,
  type ReadGuard,
} from '../lib/namedPages'
import { nameKey, nameSuffixes } from '../lib/nameKey'
import { connectionCollected } from '../lib/oauth'
import { isPersonalAgent, isPersonalAgentOwner, personalAgentsOf } from '../lib/personalAgents'
import { allWordsMatcher } from '../lib/search'
import { seatAccess } from '../lib/signInPolicy'

/** What one batch of connected apps may read past what the call read
 * before it, NAMED_READ's share of 2,000 index ranges, 8,000 documents and
 * 4 MiB. A connection row holds a few uuids, a client name of at most 80
 * characters, its scopes and a few ISO times, under 2 KB, and each kept
 * row reads its seat, chosen agent and organization once a call, each under 1
 * KB. For matching connections to active agents, the call also reads
 * up to LIMITS.personalAgents.max agents once per seat to distinguish
 * names even when the other agent has no connection.
 * convex/tests/personalCredentialLists.test.ts ("reads everyday batches")
 * logs what the reader alone reads for a first batch over 26 approved
 * connections interleaved with 26 deleted ones. Past the share the batch
 * answers `stopped` and Load more goes on. Tests lower it. */
export const CONNECTED_APPS: { reads: ReadCeiling } = { reads: { ...NAMED_READ } }

/** The list's name, which seals its cursors (lib/namedPages.ts namedCursor). */
export const CONNECTED_APPS_LIST = 'connectedApps.list'

/** The refusal of a cursor that is not one of this list for the same login
 * and filters. */
export const NOT_APPS_CURSOR =
  'cursor must come from an earlier answer of your connected apps, with the same search and agent filter; start the list again'

/** The seat's name a connected app shows once its seat is gone or no
 * longer the login's. */
export const REMOVED_MEMBER = 'Removed member'

/** The organization's name a connected app shows once its organization is
 * gone. */
export const REMOVED_ORGANIZATION = 'Removed organization'

type ConnectionAgent =
  | { state: 'active' | 'retired'; name: string; suffix?: string }
  | { state: 'inactive' | 'unavailable' }

export async function connectionAgent(
  row: Doc<'oauth_connections'>,
  owner: Doc<'profiles'> | null,
  profile: (id: string) => Promise<Doc<'profiles'> | null>,
): Promise<ConnectionAgent | undefined> {
  if (row.personal_agent_id === undefined)
    return row.created_personal_agent ? { state: 'unavailable' } : undefined
  if (
    !owner ||
    owner.id !== row.profile_id ||
    owner.org_id !== row.org_id ||
    owner.auth_user_id !== row.auth_user_id
  )
    return { state: 'unavailable' }
  if (!owner.active) return { state: 'inactive' }
  if (!isPersonalAgentOwner(owner)) return { state: 'unavailable' }
  const agent = await profile(row.personal_agent_id)
  if (
    !agent ||
    !isPersonalAgent(agent) ||
    agent.personal_owner_id !== owner.id ||
    agent.org_id !== row.org_id
  )
    return { state: 'unavailable' }
  return { state: agent.active ? 'active' : 'retired', name: agent.name }
}

/** One connected app as MCP access lists it, with no stored hash,
 * requested scope or name key. `appGone` marks an unrevoked connection
 * whose OAuth client Qivo no longer has, which has ended although nothing
 * revoked it, as when an operator deletes the client's rows by hand
 * (lib/access.ts oauthClientLive). */
export type ConnectedAppRow = {
  id: string
  clientId: string
  clientName: string
  profileId: string
  profileName: string
  profileRemoved?: true
  personalAgent?: ConnectionAgent
  orgId: string
  orgName: string
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
  signInChanged?: true
  /** an organization admin revoked it on API access (apiAccess.ts) */
  revokedByAdmin: boolean
  appGone: boolean
}

/** One batch of the login's connected apps (connectedApps.list). */
export type ConnectedAppBatch = ListBatch<ConnectedAppRow>

/** The tie of a connected app position, the row's _creationTime and _id,
 * Convex's implicit last fields of by_auth_user_approved. */
type AppTie = readonly [created: number, id: string]

/* A connected app position's tie, or null for any other shape. */
function appTieOf(at: NamedAt): AppTie | null {
  const [created, id] = at.tie
  return at.tie.length === 2 && typeof created === 'number' && typeof id === 'string'
    ? [created, id]
    : null
}

/* The position of connection `row`. No range of appIndex hands out a row
 * without approved_at, so one here means the ranges are wrong. */
function approvedAt(row: Doc<'oauth_connections'>): NamedAt<AppTie> {
  if (row.approved_at === undefined)
    throw new Error('an unfinished authorization among the connected apps')
  return { key: row.approved_at, tie: [row._creationTime, row._id] }
}

/** The approved connections of login `authUserId`, newest approval first
 * (oauth_connections by_auth_user_approved read descending, above an
 * approved_at of ''), equal times newest row first. After a position it
 * reads the rest of its instant, leaving out the rows not past it
 * (lib/namedPages.ts indexAfter), the rest of its approval time, then
 * every earlier one. */
function appIndex(ctx: QueryCtx, authUserId: string): NamedIndex<Doc<'oauth_connections'>, AppTie> {
  const rows = () => ctx.db.query('oauth_connections')
  return {
    all: () =>
      rows()
        .withIndex('by_auth_user_approved', (q) =>
          q.eq('auth_user_id', authUserId).gt('approved_at', ''),
        )
        .order('desc'),
    after: ({ key, tie: [created] }) => [
      () =>
        rows()
          .withIndex('by_auth_user_approved', (q) =>
            q.eq('auth_user_id', authUserId).eq('approved_at', key).eq('_creationTime', created),
          )
          .order('desc'),
      () =>
        rows()
          .withIndex('by_auth_user_approved', (q) =>
            q.eq('auth_user_id', authUserId).eq('approved_at', key).lt('_creationTime', created),
          )
          .order('desc'),
      () =>
        rows()
          .withIndex('by_auth_user_approved', (q) =>
            q.eq('auth_user_id', authUserId).gt('approved_at', '').lt('approved_at', key),
          )
          .order('desc'),
    ],
    at: approvedAt,
  }
}

/** What `read` answers for `key`, read once a call, so a later ask for the
 * same key answers the first answer without reading again. */
async function once<V>(seen: Map<string, V>, key: string, read: () => Promise<V>): Promise<V> {
  if (seen.has(key)) return seen.get(key) as V
  const value = await read()
  seen.set(key, value)
  return value
}

/**
 * One batch of login `authUserId`'s connected apps, after `a.cursor` or
 * from the start, matching `a.search` when given (connectedApps.list).
 * Refused in the demo, and a search past LIMITS.search and a cursor of
 * another list, login, search or agent filter are refused before any connection
 * is read.
 *
 * It reads the login's approved connections only, newest approval first,
 * and leaves out each one whose app has not collected its access
 * (lib/oauth.ts connectionCollected) and each one its owner or a profile
 * removal deleted (revocation_reason 'deleted'), which it reads and counts.
 * A seat that requires another sign-in is omitted before matching names.
 * A kept row names its seat when the seat still exists and belongs to the
 * login, else REMOVED_MEMBER, and its organization, else
 * REMOVED_ORGANIZATION, each id looked up once a call. A search keeps the
 * rows whose app, organization, seat or personal agent name, without an
 * added ID, holds every whitespace-separated fragment of it, ignoring case
 * and accents. Only
 * then does it ask the Better Auth component whether an unrevoked row's
 * client still exists, once a client a call, so at most LIST_BATCH asks a
 * batch, and it looks at the read guard again after each ask, since a
 * component's reads may not show in the call's own metrics. A revoked row
 * is never `appGone`.
 */
export async function connectedAppsOf(
  ctx: QueryCtx,
  authUserId: string,
  a: { search?: string; cursor?: string; agentId?: string; excludeAgentIds?: string[] },
): Promise<ConnectedAppBatch> {
  refuseDemoFeature()
  const search = limitedText(LIMITS.search, a.search ?? '')
  const excluded = a.excludeAgentIds ?? []
  if (excluded.length > LIMITS.personalAgents.max || (a.agentId !== undefined && excluded.length))
    throw badRequest(`select one agent or exclude up to ${LIMITS.personalAgents.max} agents`)
  const ids = a.agentId === undefined ? excluded : [a.agentId]
  if (ids.some((id) => id.length > 36)) throw badRequest('an agent id cannot be longer than a UUID')
  const scope = [authUserId, nameKey(search)]
  if (a.agentId !== undefined) scope.push('agent', a.agentId)
  else if (excluded.length) scope.push('exclude', ...[...new Set(excluded)].sort())
  let after: NamedAt<AppTie> | null = null
  if (a.cursor !== undefined) {
    const at = await openNamedCursor(a.cursor, CONNECTED_APPS_LIST, scope)
    const tie = at === null ? null : appTieOf(at)
    if (at === null || tie === null) throw badRequest(NOT_APPS_CURSOR)
    after = { key: at.key, tie }
  }
  const matches = allWordsMatcher(nameKey(search))
  const profiles = new Map<string, Doc<'profiles'> | null>()
  const permissions = new Map<string, Awaited<ReturnType<typeof seatAccess>>>()
  const orgs = new Map<string, Doc<'organizations'> | null>()
  const suffixesByOwner = new Map<string, Map<string, string>>()
  // whether Better Auth still has each client this call asked about
  const clients = new Map<string, boolean>()
  return await listBatch(
    ctx,
    { list: CONNECTED_APPS_LIST, scope, after, through: null },
    {
      stream: indexAfter(appIndex(ctx, authUserId), after, 'desc'),
      keep: async (
        row: Doc<'oauth_connections'>,
        guard: ReadGuard,
      ): Promise<ConnectedAppRow | null> => {
        if (!connectionCollected(row)) return null
        // deleted from the person's list; its grant and hashes stay
        if (row.revocation_reason === 'deleted') return null
        const id = row.personal_agent_id
        if (a.agentId !== undefined && id !== a.agentId) return null
        const profile = (id: string) =>
          once(profiles, id, () => guard.lookup(() => byId(ctx, 'profiles', id)))
        const seat = await profile(row.profile_id)
        const access =
          seat?.auth_user_id === authUserId
            ? await once(permissions, seat.id, async () => {
                const permission = await seatAccess(ctx, seat, authUserId)
                await guard.settle()
                return permission
              })
            : null
        if (access && !access.allowed) return null
        const signInChanged = access && access.version !== row.sign_in_version
        const org = await once(orgs, row.org_id, () =>
          guard.lookup(() => byId(ctx, 'organizations', row.org_id)),
        )
        // a seat never changes login (oauthConnections.ts ensure), so another
        // login's seat here names nothing of this login
        const profileRemoved = seat?.auth_user_id !== authUserId
        const profileName = profileRemoved ? REMOVED_MEMBER : seat.name
        const orgName = org?.name || REMOVED_ORGANIZATION
        const personalAgent = await connectionAgent(row, org ? seat : null, profile)
        if (a.agentId !== undefined && personalAgent?.state !== 'active') return null
        if (personalAgent?.state === 'active' && id !== undefined && excluded.includes(id))
          return null
        const agentName = personalAgent && 'name' in personalAgent ? personalAgent.name : ''
        if (
          search !== '' &&
          !matches([row.client_name, orgName, profileName, agentName].map(nameKey).join('\n'))
        )
          return null
        if (seat && id && personalAgent && 'name' in personalAgent) {
          const suffixes =
            personalAgent.state === 'retired'
              ? nameSuffixes([{ id, name: personalAgent.name, retired: true }])
              : await once(suffixesByOwner, seat.id, async () => {
                  const agents = await personalAgentsOf(ctx, seat)
                  await guard.settle()
                  return nameSuffixes(agents)
                })
          const suffix = suffixes.get(id)
          if (suffix) personalAgent.suffix = suffix
        }
        const live =
          row.revoked_at !== undefined ||
          signInChanged ||
          (await once(clients, row.client_id, async () => {
            const client = await findOAuthClient(ctx, row.client_id)
            await guard.settle()
            return client !== null
          }))
        return {
          id: row.id,
          clientId: row.client_id,
          clientName: row.client_name,
          profileId: row.profile_id,
          profileName,
          ...(profileRemoved && { profileRemoved: true as const }),
          ...(personalAgent && { personalAgent }),
          orgId: row.org_id,
          orgName,
          scopes: row.scopes,
          createdAt: row.created_at,
          lastUsedAt: row.last_used_at ?? null,
          revokedAt: row.revoked_at ?? null,
          ...(signInChanged && row.revoked_at === undefined && { signInChanged: true as const }),
          revokedByAdmin: row.revocation_reason === 'admin',
          appGone: !live,
        }
      },
      limit: LIST_BATCH,
      ceiling: await namedCeiling(ctx, CONNECTED_APPS.reads),
      order: 'desc',
    },
  )
}
