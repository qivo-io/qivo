/* Machine-surface authentication (phase 8): the successor to
 * core.ts's `authenticate` (core.ts:157-203). The one step that cannot run as
 * the caller — you need the row to learn who you are — so it is its own
 * internalQuery, called from the surface HTTP actions before dispatch.
 *
 * HTTP ingress first consumes the shared request limit. Then, in order:
 *   1. the action extracts the secret (per-surface header rules), routes the
 *      prefix (classifySecret — a bad prefix is `missing`, WITHOUT hashing or
 *      touching the DB), hashes, and runs lookupCredential
 *   2. touchCredential stamps last_used_at — unconditionally, on EVERY
 *      authenticated request, before any routing/work, even ones that then
 *      404 or 400 (the published contract: "last_used_at on the key updates
 *      on every authenticated request"; the design's 60 s throttle was
 *      rejected by the plan — per-call wins). The same mutation enforces
 *      the profile's shared rate limit and records accepted-request usage.
 *   3. asMachineCaller checks the profile and its owner's sign-in requirement
 *      in the endpoint transaction, since both can change after lookup
 *
 * Minting stays client-side / seed-side (convex/tokens.ts — hash-only
 * inserts); usage and rate counters live outside the planner's tables. */

import { v } from 'convex/values'
import { internal } from '../_generated/api'
import type { ActionCtx } from '../_generated/server'
import { internalMutation, internalQuery } from '../_generated/server'
import {
  credentialAccess,
  credentialSignInCurrent,
  findAuthUser,
  liveCredentialRow,
  loginBanned,
  personalOwnerAccess,
  personalOwnerAllowsAccess,
  tokenExpired,
} from '../lib/access'
import { deletionBegun, removedWithOrg } from '../lib/billingAccess'
import { byId } from '../lib/db'
import { isDemoDeployment } from '../lib/demo'
import type { CredentialAccess } from '../lib/enums'
import { recordApiCall } from '../model/billingUsage'

/* Web Crypto + TextEncoder exist in the Convex isolate; convex/tsconfig's lib
 * is ESNext only, which does not declare the globals (same move as model/orgs). */
declare const crypto: {
  subtle: { digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer> }
}
declare class TextEncoder {
  encode(input: string): Uint8Array
}

export const sha256hex = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/* Failure kinds, in check order (order is observable: a revoked key of a
 * deactivated agent answers "revoked"):
 *   missing     bad/absent prefix — decided in the action, pre-hash
 *   unknown     no row for the hash
 *   revoked     revoked_at set, an outdated sign-in requirement or a
 *               personal token past its expires_at
 *   wrong_kind  missing profile, mismatched credential kind or unclaimed person
 *   inactive    deactivated profile, ineligible personal agent owner or a
 *               missing or banned login for the person or agent owner.
 *               Lifting a ban restores access without issuing a new key. */
type AuthFail = 'missing' | 'unknown' | 'revoked' | 'inactive' | 'wrong_kind'

type MachineCredential = {
  profileId: string
  signInVersion?: string
  orgId: string
  tokenId: string
  rowId: string
  isAgent: boolean
  /** the agent key's own name for qva_ (feeds the REST provenance string
   *  `via the REST API (<keyName>)`); null for qvt_, whose REST writes read
   *  `via the REST API` with no name */
  keyName: string | null
  /** what this credential may do (lib/access.ts credentialAccess), passed to
   *  every machine internal fn */
  access: CredentialAccess
}

/* During organization deletion, otherwise valid credentials keep the
 * deletion's 403 even after their profiles are deactivated or the deletion
 * removes the credential (removed_access). Independent refusals keep 401. */
type AuthResult =
  | { ok: true; cred: MachineCredential }
  | { ok: false; why: AuthFail; isAgent: boolean }
  | { ok: false; why: 'org_deleting'; isAgent: boolean }

/* Prefix routing (core.ts:171-173): `qva_` → agent leg; `qvt_` → person leg
 * (REST and MCP both take persons); anything else → missing. Secret
 * extraction stays in each surface's action: REST honors `Authorization` when
 * it starts with exactly 'Bearer ' (case-sensitive, one space) else falls back
 * to X-Api-Key, for both prefixes; MCP is Bearer-only. */
export const classifySecret = (secret: string): { isAgent: boolean } | null =>
  secret.startsWith('qva_')
    ? { isAgent: true }
    : secret.startsWith('qvt_')
      ? { isAgent: false }
      : null

/* `now` (ISO) comes from the action, so the query never reads the clock. */
export const lookupCredential = internalQuery({
  args: { hash: v.string(), isAgent: v.boolean(), now: v.string() },
  handler: async (ctx, { hash, isAgent, now }): Promise<AuthResult> => {
    if (isDemoDeployment()) return { ok: false, why: 'unknown', isAgent }
    const agentKey = isAgent
      ? await ctx.db
          .query('agent_keys')
          .withIndex('by_hash', (q) => q.eq('key_hash', hash))
          .first()
      : null
    const personal = isAgent
      ? null
      : await ctx.db
          .query('mcp_tokens')
          .withIndex('by_hash', (q) => q.eq('token_hash', hash))
          .first()
    const token = agentKey ?? personal
    if (token === null) {
      const removed = await removedWithOrg(ctx, isAgent ? 'agent_keys' : 'mcp_tokens', hash)
      return { ok: false, why: removed ? 'org_deleting' : 'unknown', isAgent }
    }
    if (token.revoked_at !== undefined) return { ok: false, why: 'revoked', isAgent }
    const nowMs = Date.parse(now)
    if (personal !== null && tokenExpired(personal, nowMs)) {
      return { ok: false, why: 'revoked', isAgent }
    }
    const profile = await byId(ctx, 'profiles', token.profile_id)
    const shapeOk =
      profile !== null &&
      (isAgent
        ? profile.kind === 'agent'
        : profile.kind === 'person' &&
          profile.personal_owner_id === undefined &&
          profile.auth_user_id !== undefined)
    if (profile === null || !shapeOk) return { ok: false, why: 'wrong_kind', isAgent }
    const ownerAccess = agentKey && (await personalOwnerAccess(ctx, profile, nowMs, agentKey))
    if (
      ownerAccess === 'revoked' ||
      (personal && !(await credentialSignInCurrent(ctx, personal, profile)))
    )
      return { ok: false, why: 'revoked', isAgent }
    if (ownerAccess === 'denied') return { ok: false, why: 'inactive', isAgent }
    const inactive = !profile.active || ownerAccess === 'deactivated'
    if (
      (inactive || profile.personal_owner_id !== undefined) &&
      (await deletionBegun(ctx, profile.org_id))
    )
      return { ok: false, why: 'org_deleting', isAgent }
    if (inactive) return { ok: false, why: 'inactive', isAgent }
    if (personal !== null && profile.auth_user_id !== undefined) {
      const user = await findAuthUser(ctx, profile.auth_user_id)
      if (user === null || loginBanned(user, nowMs)) return { ok: false, why: 'inactive', isAgent }
    }
    return {
      ok: true,
      cred: {
        profileId: profile.id,
        signInVersion: token.sign_in_version,
        orgId: profile.org_id,
        tokenId: token.id,
        rowId: token._id,
        isAgent,
        keyName: isAgent ? token.name : null,
        access:
          personal !== null
            ? credentialAccess({ table: 'mcp_tokens', token: personal, now: nowMs }, profile)
            : credentialAccess({ table: 'agent_keys' }, profile),
      },
    }
  },
})

/* The action-side composition: route the prefix, hash, look up. The caller
 * then stamps via touchCredential and dispatches. */
export async function authenticateSecret(
  ctx: Pick<ActionCtx, 'runQuery'>,
  secret: string,
): Promise<AuthResult> {
  const leg = classifySecret(secret)
  if (leg === null) return { ok: false, why: 'missing', isAgent: false }
  const hash = await sha256hex(secret)
  return await ctx.runQuery(internal.machine.auth.lookupCredential, {
    hash,
    isAgent: leg.isAgent,
    now: new Date().toISOString(),
  })
}

/* Whether a personal token or agent key that lookupCredential let through,
 * and touchCredential then found gone, went with its organization's
 * deletion, whose step can delete it in between. The surfaces then answer
 * as lookupCredential would now (org_deleting). */
export async function goneWithDeletion(
  ctx: Pick<ActionCtx, 'runQuery'>,
  secret: string,
): Promise<boolean> {
  const again = await authenticateSecret(ctx, secret)
  return again.ok === false && again.why === 'org_deleting'
}

/** False means the shared request limit was reached. The HTTP action returns
 * 429 without charging or dispatching. Null means the credential or its
 * owner lost access between lookup and this mutation. */
export const touchCredential = internalMutation({
  args: {
    table: v.union(v.literal('agent_keys'), v.literal('mcp_tokens')),
    tokenId: v.string(),
    rowId: v.string(),
    profileId: v.string(),
    now: v.string(),
  },
  handler: async (ctx, { table, tokenId, rowId, profileId, now }): Promise<boolean | null> => {
    // Bind to the exact DB record authenticated by lookup, so a replacement
    // that reuses its uuid cannot inherit or pay for it.
    const row = await liveCredentialRow(
      ctx,
      {
        profile_id: profileId,
        credential_table: table,
        credential_id: tokenId,
        credential_row_id: rowId,
      },
      Date.parse(now),
    )
    if (row === null) return null
    if ('key_hash' in row) {
      const profile = await byId(ctx, 'profiles', profileId)
      if (
        profile?.kind !== 'agent' ||
        !(await personalOwnerAllowsAccess(ctx, profile, Date.now(), row))
      )
        return null
    }
    await ctx.db.patch(row._id, { last_used_at: now })
    return await recordApiCall(ctx, {
      profile_id: row.profile_id,
      credential_id: `${table}:${row.id}`,
      credential_name: row.name,
    })
  },
})

/* ------------------------------------------------- the 401 sentence tables
 * VERBATIM per surface — byte-preserved contract, do not unify. Bodies are
 * {"error": <sentence>} with CORS + Content-Type: application/json; MCP 401s
 * additionally carry `WWW-Authenticate: Bearer`. */

/* REST, agent leg, and the sentence for a missing credential, whose leg is
 * unknown. These are pinned agent bytes, so the missing sentence still names
 * only the agent key prefix even though REST also takes personal tokens. */
export const REST_AUTH_401: Record<AuthFail, string> = {
  missing: 'missing agent key (Authorization: Bearer qva_…)',
  unknown: 'unknown agent key',
  revoked: 'this agent key has been revoked',
  inactive: 'this agent has been deactivated',
  wrong_kind: 'unknown agent key', // deliberately identical to unknown
}

/* REST, person leg (a qvt_ personal access token). Like the agent table it
 * names the state, except that an expired token reads as a revoked one
 * (lookupCredential does not tell them apart). */
export const REST_PERSON_AUTH_401: Record<Exclude<AuthFail, 'missing'>, string> = {
  unknown: 'unknown personal access token',
  revoked: 'this personal access token has been revoked or has expired',
  inactive: 'this account has been deactivated',
  wrong_kind: 'unknown personal access token', // deliberately identical to unknown
}

/** The REST 401 sentence for a failed lookup, by its leg. */
export const restAuth401 = (fail: { why: AuthFail; isAgent: boolean }): string =>
  fail.why === 'missing' || fail.isAgent ? REST_AUTH_401[fail.why] : REST_PERSON_AUTH_401[fail.why]

/* MCP: missing is its own sentence; every other failure collapses per
 * LEG — the credential's state is not disclosed. */
export const MCP_AUTH_401 = {
  missing: 'missing credential (Authorization: Bearer qvt_… or qva_…)',
  agent: 'unknown, revoked or deactivated agent key',
  person: 'unknown, expired or revoked MCP token',
} as const

export const mcpAuth401 = (fail: { why: AuthFail; isAgent: boolean }): string =>
  fail.why === 'missing'
    ? MCP_AUTH_401.missing
    : fail.isAgent
      ? MCP_AUTH_401.agent
      : MCP_AUTH_401.person
