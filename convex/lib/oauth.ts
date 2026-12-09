import type { Doc } from '../_generated/dataModel'
import { CONNECTION_REQUEST_INVALID } from './connectionRequest'
import { badRequest, forbidden } from './functions'
import { cutText, NAME_MAX } from './limits'

/** The scopes of the MCP resource, which its 401 challenge and its protected
 * resource metadata name. `offline_access` is not among them. It asks the
 * authorization server for a refresh token, which the resource never
 * requires, and MCP (SEP-2207) has a client add it from the authorization
 * server's own metadata. */
export const MCP_RESOURCE_SCOPES = ['qivo:read', 'qivo:write']
export const OAUTH_SCOPES = [...MCP_RESOURCE_SCOPES, 'offline_access']
/** How long an OAuth access token lasts, as Better Auth's default. An ended
 * session's record lasts as long (lib/sessionEnd.ts endSessionAccess). */
export const OAUTH_ACCESS_TOKEN_TTL_SECONDS = 3_600
/** How long an OAuth refresh token lasts from its issue, as Better Auth's
 * default, named for the hashes Qivo keeps of used ones
 * (authRetention.ts REPLAY_HASH_KEEP_MS). */
export const OAUTH_REFRESH_TOKEN_TTL_SECONDS = 30 * 86_400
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
