import type { Doc } from '../_generated/dataModel'
import { CONNECTION_REQUEST_INVALID } from './connectionRequest'
import { badRequest, forbidden } from './functions'
import { cutText, NAME_MAX } from './limits'

export const OAUTH_SCOPES = ['qivo:read', 'qivo:write', 'offline_access']
/** How long an OAuth access token lasts, as Better Auth's default. An ended
 * session's record lasts as long (lib/sessionEnd.ts endSessionAccess). */
export const OAUTH_ACCESS_TOKEN_TTL_SECONDS = 3_600
/** How long an OAuth refresh token lasts from its issue: 100 years, because
 * Better Auth 1.7 has no setting for one that never expires, and a
 * connection that nobody uses must keep renewing until someone deletes it.
 * The adapter (lib/oauthAdapter.ts) gives a refresh token stored with a
 * shorter expiry this lifetime too. */
export const OAUTH_REFRESH_TOKEN_TTL_SECONDS = 100 * 365 * 86_400
/** How long after a refresh token's first use a request that presents it
 * again gets the tokens that use issued instead of ending the connection
 * (oauthConnections.ts revokeReplay): long enough for a client to retry a
 * refresh whose answer it lost, as Claude, which waits up to 30 seconds for
 * one, and to send two refreshes at once. Within it, a stolen refresh token
 * that its thief presents too does not end the connection. */
export const OAUTH_REFRESH_GRACE_MS = 60_000
/** How long a refresh token presented again inside its grace period waits
 * for the tokens of its rotation, counted from when Qivo first judged that
 * request (lib/oauthProvider.ts oauthHooks), before it is refused. The
 * provider stores them in two writes right after the rotation; 15 seconds
 * leaves room for those writes to queue under load and keeps a waiting
 * request inside the 30 seconds Claude waits for an answer. */
export const OAUTH_REFRESH_STORE_MS = 15_000

/** How long a connection request lasts at most from when Qivo stores it:
 * the 10 minutes for which Better Auth signs the request it sends to the
 * connect page (codeExpiresIn, left at its default). */
export const OAUTH_REQUEST_MS = 10 * 60_000

/** The end Qivo stores for a connection request at `now` (ms), as ISO-8601:
 * the time `exp` names, in seconds as an authorization request's `exp`
 * parameter holds it, but no later than OAUTH_REQUEST_MS after `now`, and
 * that bound when `exp` is missing or names no time. On the authorize path
 * `exp` comes unchecked from the client's own request. */
export function oauthRequestEnd(exp: string | null | undefined, now: number): string {
  const most = now + OAUTH_REQUEST_MS
  const end = new Date(Math.min(exp ? Number(exp) * 1000 : most, most))
  return (Number.isNaN(end.getTime()) ? new Date(most) : end).toISOString()
}

/** Whether an app has collected connection `row`'s access by exchanging its
 * authorization code. Qivo issues no token before that (oauthConnections.ts
 * claimIssuance), so a connection without it gives access to nothing.
 * Connected apps and API access list only a collected connection, and the
 * nightly cleanup of connection requests deletes only the others
 * (oauthRegistrations.ts sweepRequests). */
export const connectionCollected = (row: Pick<Doc<'oauth_connections'>, 'code_used_at'>) =>
  row.code_used_at !== undefined

/** `scopes` with offline_access added when it is missing. Every connection
 * renews, whatever its client requested: the authorize and token hooks
 * (lib/oauthProvider.ts oauthHooks) add it to a request, and the adapter
 * (lib/oauthAdapter.ts) to a client registration or a refresh token stored
 * without it. */
export const withRenewal = (scopes: readonly string[]): string[] =>
  scopes.includes('offline_access') ? [...scopes] : [...scopes, 'offline_access']
export const oauthIssuer = () => {
  const origin = process.env.CONVEX_SITE_URL
  if (!origin) throw new Error('CONVEX_SITE_URL is not set')
  return `${origin.replace(/\/$/, '')}/api/auth`
}
export const mcpResource = () => {
  const value = process.env.MCP_RESOURCE_URL || `${oauthIssuer().slice(0, -9)}/mcp`
  const url = new URL(value)
  if (!/^https?:\/\//.test(value) || value !== `${url.origin}/mcp`) {
    throw new Error('MCP_RESOURCE_URL must be an exact http(s) origin followed by /mcp')
  }
  return value
}
export const mcpResourceMetadata = () =>
  `${new URL(mcpResource()).origin}/.well-known/oauth-protected-resource/mcp`

/** `name` cut to its first NAME_MAX characters (UTF-16 code units, an emoji
 * kept whole) followed by "…" when it is longer. Cutting the result again
 * changes nothing. */
function cutName(name: string): string {
  if (name.length <= NAME_MAX) return name
  return `${cutText(name, NAME_MAX).trimEnd()}…`
}

/** An OAuth client's name as Qivo shows and stores it: whitespace runs
 * folded to one space, trimmed, cut to NAME_MAX characters with "…", and
 * 'Unnamed app' when nothing is left. Dynamic client registration takes any
 * name from an unauthenticated caller, so the name is cut rather than
 * refused; the person approving the connection did not choose it. */
export function clientDisplayName(raw: string | null | undefined): string {
  const name = cutName((raw ?? '').replace(/\s+/g, ' ').trim())
  return name === '' ? 'Unnamed app' : name
}

/** The refusal of a connection for a login with no active seat. */
export const NO_ORGANIZATION =
  'Your Qivo account belongs to no organization yet. Create an organization or accept an invitation, then connect your app again.'

/** The refusal of a connection whose organization seat is no longer an
 * active person seat of the login. */
export const ORGANIZATION_GONE =
  'This organization is no longer available. Reconnect from your app.'

/** The profile a new connection acts as: the login's first active member
 * seat, else its first active guest seat. Refuses (forbidden,
 * NO_ORGANIZATION) when the login has no active seat. */
export function homeProfile(profiles: Doc<'profiles'>[]): Doc<'profiles'> {
  const home = findHomeProfile(profiles)
  if (!home) throw forbidden(NO_ORGANIZATION)
  return home
}

/** homeProfile's seat, or undefined for a login in no organization. */
export function findHomeProfile(profiles: Doc<'profiles'>[]): Doc<'profiles'> | undefined {
  const active = profiles.filter((p) => p.active && p.kind === 'person' && p.auth_user_id)
  return active.find((p) => ['admin', 'user', 'viewer'].includes(p.org_role)) || active[0]
}

// Social sign-in adds an unsigned one-time cookie token to the callback URL.
// Retain exactly the parameter names covered by the provider's signature.
export function canonicalOAuthQuery(raw: string): string {
  const params = new URLSearchParams(raw)
  const names = new Set(params.getAll('ba_param'))
  if (params.getAll('sig').length !== 1 || names.size === 0) {
    throw badRequest(CONNECTION_REQUEST_INVALID)
  }
  const signed = new URLSearchParams()
  for (const [key, value] of params) {
    if (key === 'sig' || key === 'ba_param' || names.has(key)) signed.append(key, value)
  }
  return signed.toString()
}

export function validateOAuthQuery(params: URLSearchParams): void {
  for (const key of ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method']) {
    if (params.getAll(key).length !== 1 || !params.get(key))
      throw badRequest(`Missing or repeated ${key}.`)
  }
  if (
    params.get('code_challenge_method') !== 'S256' ||
    !/^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') || '')
  ) {
    throw badRequest('This app must use PKCE with S256.')
  }
  const resources = params.getAll('resource')
  if (resources.length > 1 || resources.some((resource) => resource !== mcpResource())) {
    throw badRequest('This authorization is only valid for the Qivo MCP resource.')
  }
  if (params.getAll('state').length > 1 || params.getAll('scope').length > 1)
    throw badRequest('Repeated OAuth parameter.')
  const scopes = (params.get('scope') || '').split(' ').filter(Boolean)
  if (!scopes.includes('qivo:read') || scopes.some((scope) => !OAUTH_SCOPES.includes(scope))) {
    throw badRequest('Request qivo:read and only supported Qivo scopes.')
  }
}
