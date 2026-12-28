/* OAuth connections, with the consent screen, which calls Better Auth's
 * API, deletion from the login's connected apps and the checks of token
 * issuance. MCP access lists the connected apps a batch at a time through
 * connectedApps.ts, and the check that each MCP and REST call with an
 * access token runs is in oauthAccess.ts, neither of which loads Better
 * Auth. */

import { type Infer, v } from 'convex/values'
import { components } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import { createAuth } from './auth'
import {
  credentialSignInCurrent,
  findAuthUser,
  loginBanned,
  oauthActor,
  oauthClientLive,
} from './lib/access'
import { assertOrgWritable, deletionBegun, orgWriteBlock } from './lib/billingAccess'
import { CONNECTION_REQUEST_INVALID, returnPlace } from './lib/connectionRequest'
import { byId } from './lib/db'
import { refuseDemoFeature } from './lib/demo'
import { authedMutation, badRequest, forbidden, notFound } from './lib/functions'
import { cleanName, LIMITS } from './lib/limits'
import { nameKey } from './lib/nameKey'
import {
  canonicalOAuthQuery,
  clientDisplayName,
  findHomeProfile,
  homeProfile,
  mcpResource,
  OAUTH_REFRESH_GRACE_MS,
  OAUTH_REQUEST_MS,
  ORGANIZATION_GONE,
  oauthRequestEnd,
  validateOAuthQuery,
} from './lib/oauth'
import { authorizationHash, connectionChoice } from './lib/oauthProvider'
import { isPersonalAgentOwner, ownedPersonalAgent, personalAgentsOf } from './lib/personalAgents'
import { seatAccess } from './lib/signInPolicy'
import { newUuid } from './model/orgs'
import { forgetStagingRunUsage } from './model/stagingRunUsage'
import { revokeConnectionTokens, revokeConnectionTokensAndRecheck } from './oauthConnectionEnd'
import { createPersonalAgent } from './personalAgents'

/** A new connection's client name as stored, with its key (schema.ts
 * oauth_connections name_key). */
const clientNamed = (name: string | undefined) => {
  const client_name = clientDisplayName(name)
  return { client_name, name_key: nameKey(client_name) }
}

async function savedRequest(ctx: QueryCtx, hash: string, refuse: typeof badRequest) {
  const connection = await ctx.db
    .query('oauth_connections')
    .withIndex('by_authorization', (q) => q.eq('authorization_hash', hash))
    .unique()
  if (connection) {
    if (!connection.revoked_at && requestExpired(connection, Date.now()))
      throw badRequest(CONNECTION_REQUEST_INVALID)
    return connection
  }
  const cancelled = await ctx.db
    .query('oauth_cancelled_requests')
    .withIndex('by_authorization', (q) => q.eq('authorization_hash', hash))
    .first()
  if (cancelled) throw refuse(ORGANIZATION_GONE)
  return null
}

function requestExpired(row: Doc<'oauth_connections'>, at: number) {
  return (
    row.authorization_expires_at <= new Date(at).toISOString() ||
    row._creationTime + OAUTH_REQUEST_MS <= at
  )
}

export const getContext = authedMutation({
  args: { oauth_query: v.string() },
  handler: async (ctx, args) => {
    refuseDemoFeature()
    let oauthQuery: string
    let client: { client_name?: string }
    try {
      oauthQuery = canonicalOAuthQuery(args.oauth_query)
      const query = new URLSearchParams(oauthQuery)
      validateOAuthQuery(query)
      client = await createAuth(ctx).api.getOAuthClientPublicPrelogin({
        body: { client_id: query.get('client_id') || '', oauth_query: oauthQuery },
      })
    } catch {
      throw badRequest(CONNECTION_REQUEST_INVALID)
    }
    const query = new URLSearchParams(oauthQuery)
    const hash = await authorizationHash(ctx.authUserId, query)
    const connection = await savedRequest(ctx, hash, badRequest)
    if (connection?.revoked_at)
      throw badRequest('This connection was disconnected. Reconnect from your app.')
    const profile = connection
      ? await byId(ctx, 'profiles', connection.profile_id)
      : await newConnectionProfile(ctx, ctx.authUserId)
    if (
      !profile?.active ||
      profile.kind !== 'person' ||
      profile.auth_user_id !== ctx.authUserId ||
      (connection && connection.org_id !== profile.org_id) ||
      (await deletionBegun(ctx, profile.org_id))
    )
      throw badRequest(ORGANIZATION_GONE)
    await requireConnectionSignIn(ctx, profile, ctx.authUserId, connection)
    const org = await byId(ctx, 'organizations', profile.org_id)
    if (!org) throw badRequest('This organization is no longer available.')
    const now = Date.now()
    if (!connection)
      await ctx.db.insert('oauth_connections', {
        id: newUuid(),
        authorization_hash: hash,
        auth_user_id: ctx.authUserId,
        profile_id: profile.id,
        org_id: org.id,
        client_id: query.get('client_id') || '',
        ...clientNamed(client.client_name),
        resource: mcpResource(),
        requested_scopes: (query.get('scope') || '').split(' ').filter(Boolean),
        scopes: [],
        created_at: new Date(now).toISOString(),
        authorization_expires_at: oauthRequestEnd(query.get('exp'), now),
      })
    const agents = isPersonalAgentOwner(profile) ? await personalAgentsOf(ctx, profile) : undefined
    const organizationReadOnly = agents !== undefined && !!(await orgWriteBlock(ctx, org.id))
    return {
      oauthQuery,
      clientId: query.get('client_id') || '',
      clientName: clientDisplayName(client.client_name),
      redirectOrigin: returnPlace(query.get('redirect_uri') || ''),
      profileId: profile.id,
      profileName: profile.name,
      orgId: org.id,
      orgName: org.name,
      orgRole: profile.org_role,
      ...(agents && {
        personalAgents: agents.map(({ id, name }) => ({ id, name })),
        organizationReadOnly,
        canCreatePersonalAgent: agents.length < LIMITS.personalAgents.max && !organizationReadOnly,
      }),
      scopes: (query.get('scope') || '').split(' ').filter(Boolean),
      resource: mcpResource(),
    }
  },
})

export const revoke = authedMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const connection = await byId(ctx, 'oauth_connections', id)
    if (!connection || connection.auth_user_id !== ctx.authUserId)
      throw notFound('Connection not found.')
    const seat = await byId(ctx, 'profiles', connection.profile_id)
    if (
      seat?.auth_user_id === ctx.authUserId &&
      !(await seatAccess(ctx, seat, ctx.authUserId)).allowed
    )
      throw notFound('Connection not found.')
    await forgetStagingRunUsage(ctx, { table: 'oauth_connections', row: connection })
    // Delete from the person's list, retaining the grant and replay hashes so
    // previously approved consent and issued credentials cannot revive it.
    await ctx.db.patch(connection._id, {
      revoked_at: connection.revoked_at ?? new Date().toISOString(),
      revocation_reason: 'deleted',
    })
    await revokeConnectionTokens(ctx, connection)
    return true
  },
})

function loginProfiles(ctx: QueryCtx, authUserId: string) {
  return ctx.db
    .query('profiles')
    .withIndex('by_auth', (q) => q.eq('auth_user_id', authUserId))
    .collect()
}

async function newConnectionProfile(ctx: QueryCtx, authUserId: string) {
  const profiles = await loginProfiles(ctx, authUserId)
  const available = []
  let deleting = false
  for (const profile of profiles) {
    if (await deletionBegun(ctx, profile.org_id)) deleting = true
    else if (profile.active) available.push(profile)
  }
  if (!available.length && deleting) throw forbidden(ORGANIZATION_GONE)
  return homeProfile(available)
}

async function requireConnectionSignIn(
  ctx: QueryCtx,
  profile: Doc<'profiles'>,
  authUserId: string,
  connection: Doc<'oauth_connections'> | null,
  sessionId?: string,
) {
  const access = await seatAccess(ctx, profile, authUserId, sessionId)
  if (!access.allowed) {
    const provider = access.method === 'google' ? 'Google Workspace' : 'Microsoft work or school'
    throw forbidden(`Sign in with your ${provider} account, then reconnect from your app.`)
  }
  if (connection?.approved_at && connection.sign_in_version !== access.version)
    throw forbidden('Sign-in requirements changed. Reconnect from your app.')
  return access.version
}

/* Whether a login has a seat a new connection can act as (lib/oauth.ts
 * homeProfile). The provider sends a login without one to the connect page,
 * which says why, rather than answering its authorization with a bare
 * refusal. Consent still refuses such a login on its own. */
export const hasHome = internalQuery({
  args: { authUserId: v.string(), sessionId: v.optional(v.string()) },
  handler: async (ctx, { authUserId, sessionId }) => {
    const home = findHomeProfile(await loginProfiles(ctx, authUserId))
    return home !== undefined && (await seatAccess(ctx, home, authUserId, sessionId)).allowed
  },
})

const ACCOUNT_CHANGED =
  'Your account or organization has changed. Reload this page and check who you are connecting as.'
const ALREADY_APPROVED =
  'This request was already approved with a different choice. Reconnect from your app to change it.'
const AGENT_UNAVAILABLE =
  'That personal agent is no longer available. Choose Me or another personal agent.'

async function approveConnection(
  ctx: MutationCtx,
  row: Doc<'oauth_connections'>,
  owner: Doc<'profiles'>,
  choice: Infer<typeof connectionChoice> | undefined,
  scopes: string[],
  now: string,
  signInVersion: string | undefined,
) {
  if (choice && (choice.profileId !== owner.id || choice.orgId !== row.org_id))
    throw forbidden(ACCOUNT_CHANGED)
  if (choice && choice.kind !== 'me' && !(await oauthClientLive(ctx, row.client_id, row.resource)))
    throw forbidden('This app is no longer available. Reconnect from your app.')
  let agentId: string | undefined
  if (choice?.kind === 'agent') {
    const agent = await ownedPersonalAgent(ctx, owner, choice.agentId)
    if (!agent) throw forbidden(AGENT_UNAVAILABLE)
    if (agent.name !== choice.name)
      throw forbidden('This personal agent was renamed. Reload this page and check the new name.')
    agentId = agent.id
  }
  if (row.approved_at) {
    if (choice?.kind === 'create') {
      if (!row.created_personal_agent || !row.personal_agent_id) throw forbidden(ALREADY_APPROVED)
      const agent = await ownedPersonalAgent(ctx, owner, row.personal_agent_id)
      if (!agent) throw forbidden(AGENT_UNAVAILABLE)
      if (agent.name !== cleanName(choice.name)) throw forbidden(ALREADY_APPROVED)
    } else if (agentId !== row.personal_agent_id) throw forbidden(ALREADY_APPROVED)
    return
  }
  if (choice?.kind === 'create') {
    if (!isPersonalAgentOwner(owner))
      throw forbidden('You can no longer create a personal agent here. Choose Me to connect.')
    await assertOrgWritable(ctx, row.org_id)
    agentId = await createPersonalAgent(ctx, owner, choice.name)
  }
  await ctx.db.patch(row._id, {
    approved_at: now,
    sign_in_version: signInVersion,
    scopes,
    personal_agent_id: agentId,
    created_personal_agent: choice?.kind === 'create' ? true : undefined,
  })
}

export const ensure = internalMutation({
  args: {
    authorizationHash: v.string(),
    authUserId: v.string(),
    sessionId: v.optional(v.string()),
    clientId: v.string(),
    clientName: v.string(),
    resource: v.string(),
    requestedScopes: v.array(v.string()),
    scopes: v.array(v.string()),
    approve: v.boolean(),
    choice: v.optional(connectionChoice),
    // the authorization request's `exp` parameter as it came, which a new
    // row's end is taken from (lib/oauth.ts oauthRequestEnd)
    exp: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    refuseDemoFeature()
    const at = Date.now()
    const now = new Date(at).toISOString()
    let row = await savedRequest(ctx, args.authorizationHash, forbidden)
    if (
      row &&
      (row.revoked_at ||
        row.auth_user_id !== args.authUserId ||
        row.client_id !== args.clientId ||
        row.resource !== args.resource)
    )
      return null
    if (!row && args.choice) throw forbidden(ACCOUNT_CHANGED)
    const profile = row
      ? await byId(ctx, 'profiles', row.profile_id)
      : await newConnectionProfile(ctx, args.authUserId)
    if (
      !profile?.active ||
      profile.kind !== 'person' ||
      profile.auth_user_id !== args.authUserId ||
      (row && profile.org_id !== row.org_id) ||
      !(await byId(ctx, 'organizations', profile.org_id)) ||
      (await deletionBegun(ctx, profile.org_id))
    )
      throw forbidden(ORGANIZATION_GONE)
    const version = await requireConnectionSignIn(
      ctx,
      profile,
      args.authUserId,
      row,
      args.sessionId,
    )
    if (!row) {
      // Older pages send no seat ID. Only the saved request proves which
      // organization the person saw before approving.
      if (args.approve) throw forbidden(ACCOUNT_CHANGED)
      const id = await ctx.db.insert('oauth_connections', {
        id: newUuid(),
        authorization_hash: args.authorizationHash,
        auth_user_id: args.authUserId,
        profile_id: profile.id,
        org_id: profile.org_id,
        client_id: args.clientId,
        ...clientNamed(args.clientName),
        resource: args.resource,
        requested_scopes: args.requestedScopes,
        scopes: [],
        created_at: now,
        authorization_expires_at: oauthRequestEnd(args.exp, at),
      })
      row = await ctx.db.get(id)
      if (!row || requestExpired(row, at)) return null
    }
    if (args.approve) {
      if (
        !args.scopes.includes('qivo:read') ||
        args.scopes.some((scope) => !row.requested_scopes.includes(scope))
      )
        return null
      if (
        row.approved_at &&
        (row.scopes.length !== args.scopes.length ||
          args.scopes.some((scope) => !row.scopes.includes(scope)))
      )
        return null
      const user = await findAuthUser(ctx, row.auth_user_id)
      if (!user || loginBanned(user, at)) throw forbidden(ACCOUNT_CHANGED)
      await approveConnection(ctx, row, profile, args.choice, args.scopes, now, version)
    }
    return row.id
  },
})

const kind = v.union(v.literal('authorization_code'), v.literal('refresh_token'))

export const registerCode = internalMutation({
  args: { id: v.string(), credentialHash: v.string() },
  handler: async (ctx, args) => {
    const row = await byId(ctx, 'oauth_connections', args.id)
    if (!row?.approved_at || row.revoked_at || (await deletionBegun(ctx, row.org_id))) return false
    if (!(await credentialSignInCurrent(ctx, row))) return false
    const existing = await ctx.db
      .query('oauth_credential_uses')
      .withIndex('by_hash', (q) =>
        q.eq('kind', 'authorization_code').eq('credential_hash', args.credentialHash),
      )
      .unique()
    if (existing) return false
    await ctx.db.insert('oauth_credential_uses', {
      connection_id: row.id,
      credential_hash: args.credentialHash,
      kind: 'authorization_code',
    })
    return true
  },
})

async function mayIssue(ctx: QueryCtx, row: Doc<'oauth_connections'>) {
  if (!row.approved_at || row.revoked_at) return false
  if (!(await oauthActor(ctx, row))) return false
  if (await deletionBegun(ctx, row.org_id)) return false
  const user = await findAuthUser(ctx, row.auth_user_id)
  return user !== null && !loginBanned(user, Date.now())
}

const findUse = (
  ctx: QueryCtx,
  kind: Doc<'oauth_credential_uses'>['kind'],
  credentialHash: string,
) =>
  ctx.db
    .query('oauth_credential_uses')
    .withIndex('by_hash', (q) => q.eq('kind', kind).eq('credential_hash', credentialHash))
    .unique()

/** Whether `used` is a refresh token whose grace period, which starts at its
 * first use, had not ended at time `at` (ms). */
const inGrace = (used: Doc<'oauth_credential_uses'>, at = Date.now()) =>
  used.kind === 'refresh_token' &&
  used.used_at !== undefined &&
  Date.parse(used.used_at) + OAUTH_REFRESH_GRACE_MS > at

/** The hashes of the refresh token and access token that a refresh with a
 * refresh token issues, which lib/oauthProvider.ts derives from that token
 * (successorOf). */
const successor = v.object({ refresh: v.string(), access: v.string() })
type Successor = Infer<typeof successor>

/** What a refresh token presented again inside its grace period gets:
 * `give`, the scopes and expiry of the tokens its rotation issued, which
 * are stored and live; `wait` while they are not stored, which the request
 * does for OAUTH_REFRESH_STORE_MS at most (lib/oauthProvider.ts oauthHooks);
 * or null, a refusal that ends nothing. */
export type RefreshAgain = { give: { scopes: string[]; expiresAt: number } } | { wait: true } | null

/** What a refresh token of connection `row`, presented again inside its
 * grace period, gets (RefreshAgain), given `issued`, what its rotation
 * issued, or 'end' when the refresh token among those has been used: a
 * client that holds the newer token does not send the older one, so its
 * holder is another party, as with a reuse after the grace period. */
async function refreshAgain(
  ctx: QueryCtx,
  row: Doc<'oauth_connections'>,
  issued: Successor,
): Promise<RefreshAgain | 'end'> {
  if (await findUse(ctx, 'refresh_token', issued.refresh)) return 'end'
  if (!(await mayIssue(ctx, row))) return null
  const tokens = await ctx.runQuery(components.betterAuth.oauth.issuedTokens, issued)
  const ours = (token: { clientId: string; referenceId: string | null } | null) =>
    token === null || (token.clientId === row.client_id && token.referenceId === row.id)
  if (
    !ours(tokens.refresh) ||
    !ours(tokens.access) ||
    tokens.refresh?.revoked != null ||
    tokens.access?.revoked != null ||
    (tokens.access && tokens.access.expiresAt <= Date.now())
  )
    return null
  if (tokens.refresh && tokens.access)
    return { give: { scopes: tokens.access.scopes, expiresAt: tokens.access.expiresAt } }
  return { wait: true }
}

/** Credential `credentialHash`, used before, presented again by `clientId`:
 * `end` is the connection the reuse ends, or `again` what a refresh token
 * inside its grace period gets instead, given `issued`, what its first use
 * issued. Neither for an unknown credential, another client's connection or
 * one already revoked. The grace period is judged at `judgedAt`, when Qivo
 * first judged the request, so that a request that waits past its end is
 * not taken for a later one; never later than now. */
async function presentedAgain(
  ctx: QueryCtx,
  args: {
    kind: Doc<'oauth_credential_uses'>['kind']
    credentialHash: string
    clientId: string
    issued?: Successor
    judgedAt?: number
  },
): Promise<{ end?: Doc<'oauth_connections'>; again: RefreshAgain }> {
  const used = await findUse(ctx, args.kind, args.credentialHash)
  if (!used) return { again: null }
  const row = await byId(ctx, 'oauth_connections', used.connection_id)
  if (!row || row.client_id !== args.clientId || row.revoked_at) return { again: null }
  if (!(await credentialSignInCurrent(ctx, row))) return { again: null }
  if (!inGrace(used, Math.min(args.judgedAt ?? Date.now(), Date.now())))
    return { end: row, again: null }
  if (!args.issued) return { again: null }
  const again = await refreshAgain(ctx, row, args.issued)
  return again === 'end' ? { end: row, again: null } : { again }
}

/** Ends connection `row` because one of its credentials was used again. */
async function endReplayed(ctx: MutationCtx, row: Doc<'oauth_connections'>) {
  await ctx.db.patch(row._id, {
    revoked_at: new Date().toISOString(),
    revocation_reason: 'credential_replay',
  })
  await revokeConnectionTokensAndRecheck(ctx, row)
}

export const claimIssuance = internalMutation({
  args: {
    id: v.string(),
    authUserId: v.string(),
    clientId: v.string(),
    resource: v.string(),
    scopes: v.array(v.string()),
    credentialHash: v.string(),
    kind,
  },
  handler: async (ctx, args) => {
    const row = await byId(ctx, 'oauth_connections', args.id)
    const now = new Date().toISOString()
    if (!row || row.revoked_at) {
      // A refresh stores the successor of the token it rotates in a later
      // mutation than this one, so a revocation or deletion of the
      // connection between the two finds no successor to revoke. The client
      // presents that successor next, and this revokes it.
      await revokeConnectionTokens(
        ctx,
        row ?? { id: args.id, client_id: args.clientId, auth_user_id: args.authUserId },
      )
      return false
    }
    if (
      row.auth_user_id !== args.authUserId ||
      row.client_id !== args.clientId ||
      row.resource !== args.resource ||
      !args.scopes.includes('qivo:read') ||
      args.scopes.some((scope) => !row.scopes.includes(scope)) ||
      !(await mayIssue(ctx, row))
    )
      return false
    const used = await findUse(ctx, args.kind, args.credentialHash)
    if (args.kind === 'authorization_code' && (used?.used_at || row.code_used_at)) {
      // Return refusal, then throw outside this mutation: throwing here would
      // roll back the revocation and let a concurrent winner survive replay.
      await endReplayed(ctx, row)
      return false
    }
    if (args.kind === 'authorization_code' && (!used || used.connection_id !== row.id)) return false
    // A refresh token reaches this only when the provider found it not yet
    // rotated, so one marked used was admitted by a request that is in flight
    // or failed before the rotation. The provider's rotation, which only one
    // request wins, decides which of them issues. The grace period starts
    // at the first use inside it, or at this use when an earlier request
    // admitted the token longer ago and never rotated it.
    if (used) {
      if (!inGrace(used)) await ctx.db.patch(used._id, { used_at: now })
    } else
      await ctx.db.insert('oauth_credential_uses', {
        connection_id: row.id,
        credential_hash: args.credentialHash,
        kind: args.kind,
        used_at: now,
      })
    if (args.kind === 'authorization_code') await ctx.db.patch(row._id, { code_used_at: now })
    return true
  },
})

/** Runs after the provider refused a code or refresh token with
 * invalid_grant. A credential used before ends its connection, except a
 * refresh token inside its grace period, which gets what refreshAgain says
 * about `issued` instead, and the connection stays. */
export const revokeReplay = internalMutation({
  args: {
    kind,
    credentialHash: v.string(),
    clientId: v.string(),
    issued: v.optional(successor),
    judgedAt: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<RefreshAgain> => {
    const { end, again } = await presentedAgain(ctx, args)
    if (end) await endReplayed(ctx, end)
    return again
  },
})

/** What revokeReplay answers for a refresh token, read again while its
 * first use may still be storing its tokens, with `end` true when
 * revokeReplay would now end the connection, which this does not do. */
export const refreshAgainState = internalQuery({
  args: {
    credentialHash: v.string(),
    clientId: v.string(),
    issued: successor,
    judgedAt: v.number(),
  },
  handler: async (ctx, args): Promise<{ end: boolean; again: RefreshAgain }> => {
    const { end, again } = await presentedAgain(ctx, { kind: 'refresh_token', ...args })
    return { end: end !== undefined, again }
  },
})

/** Deletes an ended session's record once the access tokens issued before
 * it have expired (lib/sessionEnd.ts endSessionAccess). */
export const forgetEndedSession = internalMutation({
  args: { id: v.id('oauth_ended_sessions') },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id)
  },
})
