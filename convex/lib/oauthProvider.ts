import { getCurrentAuthContext } from '@better-auth/core/context'
import {
  getOAuthProviderState,
  oauthProvider,
  verifyOAuthQueryParams,
} from '@better-auth/oauth-provider'
import type { GenericCtx } from '@convex-dev/better-auth'
import { requireRunMutationCtx } from '@convex-dev/better-auth/utils'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { type FunctionArgs, makeFunctionReference } from 'convex/server'
import { ConvexError } from 'convex/values'
import type { DataModel } from '../_generated/dataModel'
import { sha256hex } from '../machine/auth'
import { CONNECTION_REQUEST_INVALID } from './connectionRequest'
import {
  clientDisplayName,
  mcpResource,
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  OAUTH_REFRESH_TOKEN_TTL_SECONDS,
  OAUTH_SCOPES,
  validateOAuthQuery,
} from './oauth'
import { clientMetadataTooLarge, OAUTH_CLIENT_METADATA_MAX_BYTES } from './oauthRegistration'

export const authorizationHash = (authUserId: string, query: URLSearchParams) =>
  sha256hex(
    JSON.stringify([
      authUserId,
      query.get('client_id'),
      query.get('redirect_uri'),
      query.get('code_challenge'),
      query.get('state') || '',
    ]),
  )

const ensureRef = makeFunctionReference<
  'mutation',
  {
    authorizationHash: string
    authUserId: string
    clientId: string
    clientName: string
    resource: string
    requestedScopes: string[]
    scopes: string[]
    approve: boolean
    expiresAt: string
  },
  string | null
>('oauthConnections:ensure')
const hasHomeRef = makeFunctionReference<'query', { authUserId: string }, boolean>(
  'oauthConnections:hasHome',
)
const claimRef = makeFunctionReference<
  'mutation',
  {
    id: string
    authUserId: string
    clientId: string
    resource: string
    scopes: string[]
    credentialHash: string
    kind: 'authorization_code' | 'refresh_token'
  },
  boolean
>('oauthConnections:claimIssuance')
const replayRef = makeFunctionReference<
  'mutation',
  {
    kind: 'authorization_code' | 'refresh_token'
    credentialHash: string
    clientId: string
  },
  null
>('oauthConnections:revokeReplay')
const admitRegistrationRef = makeFunctionReference<
  'mutation',
  { address: string | null },
  { admitted: boolean; retryAfter: number }
>('oauthRegistrations:admit')
const registerCodeRef = makeFunctionReference<
  'mutation',
  { id: string; credentialHash: string },
  boolean
>('oauthConnections:registerCode')

export async function registerOAuthCode(
  ctx: GenericCtx<DataModel>,
  verification: { identifier: string; value: string },
) {
  let value: { referenceId?: string; query?: { client_id?: string } }
  try {
    value = JSON.parse(verification.value)
  } catch {
    return
  }
  if (!value.referenceId || !value.query?.client_id) return
  const ok = await requireRunMutationCtx(ctx).runMutation(registerCodeRef, {
    id: value.referenceId,
    credentialHash: verification.identifier,
  })
  if (!ok) throw invalid()
}

const invalid = (description = 'This connection is invalid or has been disconnected.') =>
  new APIError('BAD_REQUEST', { error: 'invalid_grant', error_description: description })

/* Runs oauthConnections:ensure. A refusal it throws, such as a login in no
 * organization (lib/oauth.ts NO_ORGANIZATION), rolls its writes back and
 * answers as Better Auth's access_denied with the refusal's sentence;
 * anything else, a bare 500 otherwise, keeps failing as it is. */
async function ensureConnection(ctx: GenericCtx<DataModel>, args: FunctionArgs<typeof ensureRef>) {
  try {
    return await requireRunMutationCtx(ctx).runMutation(ensureRef, args)
  } catch (error) {
    const data = error instanceof ConvexError ? error.data : null
    if (data?.code === 'forbidden' && typeof data.message === 'string')
      throw new APIError('FORBIDDEN', { error: 'access_denied', error_description: data.message })
    throw error
  }
}

type ProviderSchema = ReturnType<typeof oauthProvider>['schema']

/** The provider's tables, with the index of a client's link to a resource,
 * (clientId, resourceId), kept but no longer declared unique. The Convex
 * adapter refuses a schema that declares a unique index of several fields,
 * because it cannot enforce one, and this is the provider's only such index
 * (tests/betterAuthSchema.test.ts fails when a release adds another).
 *
 * Nothing in Qivo can store a pair twice. The provider writes a link only
 * when it registers a client, for a client id it made in that request. Two
 * registrations can name one client only when the client id is a metadata
 * document's URL, which the provider stores only with its client discovery
 * extension (@better-auth/cimd), which Qivo does not install
 * (tests/oauth.test.ts), and the provider's routes that link a client
 * afterwards are not served (lib/authRoutes.ts). A second row
 * would also change no answer: the provider and Qivo (betterAuth/lookups.ts
 * clientLinked) ask only whether a link exists, and a client's delete removes
 * every link (betterAuth/oauth.ts). Serving either of those needs the pair
 * kept unique some other way first. */
const withOrdinaryLinkIndex = (schema: ProviderSchema) => ({
  ...schema,
  oauthClientResource: {
    ...schema.oauthClientResource,
    indexes: schema.oauthClientResource.indexes.map((index) => ({ ...index, unique: false })),
  },
})

export function qivoOAuthProvider(ctx: GenericCtx<DataModel>, siteUrl: string, schemaOnly = false) {
  const resource = schemaOnly ? 'http://schema-only.invalid/mcp' : mcpResource()
  /* The provider stores each configured resource as an oauthResource row
   * when an auth instance starts, even one that serves no OAuth request. An
   * instance that cannot write, such as the one http.ts builds without a
   * context to register the routes, or one in a query, configures none, so it
   * does not try. Every OAuth request runs in an HTTP action or a mutation. */
  const seeded = schemaOnly || !('runMutation' in ctx) ? [] : [resource]
  const provider = oauthProvider({
    disableJwtPlugin: true,
    loginPage: `${siteUrl}/app/~/connect`,
    consentPage: `${siteUrl}/app/~/connect`,
    scopes: OAUTH_SCOPES,
    grantTypes: ['authorization_code', 'refresh_token'],
    accessTokenExpiresIn: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenExpiresIn: OAUTH_REFRESH_TOKEN_TTL_SECONDS,
    /* Qivo serves one protected resource, the MCP endpoint. Every client is
     * linked to it at registration, Better Auth 1.7 refuses a client that asks
     * for a resource it is not linked to (invalid_target), and binds each
     * grant to it. Qivo's own checks also refuse any resource but
     * mcpResource() for every client: the authorize hook and
     * validateOAuthQuery, the token endpoint's onRequest and before hook,
     * customTokenResponseFields and the grant's stored resource
     * (oauthConnections.ts claimIssuance, oauthAccess.ts lookupAccess). A
     * second resource needs every client linked only to what it may use, and
     * those single-resource checks replaced
     * (qivo-internal docs/better-auth-upgrade.md). */
    resources: seeded,
    clientRegistrationDefaultResources: seeded,
    enforcePerClientResources: true,
    // MCP clients often redirect to a loopback or private-use URI, which a
    // "web" client may not register.
    clientRegistrationDefaultApplicationType: 'infer',
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    /* oauthConnections.getContext calls getOAuthClientPublicPrelogin through
     * auth.api, which runs in-process, and Better Auth refuses that call when
     * this is off. Its HTTP route stays unserved (lib/authRoutes.ts), so this
     * opens nothing to the network. */
    allowPublicClientPrelogin: true,
    clientRegistrationDefaultScopes: OAUTH_SCOPES,
    storeTokens: { hash: sha256hex },
    prefix: { opaqueAccessToken: 'qvo_', refreshToken: 'qvr_' },
    postLogin: {
      page: `${siteUrl}/app/~/connect`,
      // A login in no organization goes to the connect page, which names the
      // reason and the next step. Answering the authorization or the sign-in
      // that resumes it with consentReferenceId's refusal would show a bare
      // error page or "Sign-in failed". Consent refuses the login anyway.
      shouldRedirect: async ({ user }) =>
        !(await ctx.runQuery(hasHomeRef, { authUserId: user.id })),
      consentReferenceId: async ({ user, scopes }) => {
        const endpoint = await getCurrentAuthContext()
        const state = await getOAuthProviderState()
        // On consent the provider validates and loads the signed query before
        // invoking us, but does not copy it into endpoint.query until later.
        const query = state?.query
          ? new URLSearchParams(state.query)
          : new URLSearchParams(
              Object.entries(endpoint.query || {})
                .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
                .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
                .join('&'),
            )
        try {
          validateOAuthQuery(query)
        } catch {
          throw invalid('PKCE S256 and the Qivo MCP resource are required.')
        }
        const clientId = query.get('client_id') || ''
        const client = await endpoint.context.adapter.findOne<{ name?: string }>({
          model: 'oauthClient',
          where: [{ field: 'clientId', value: clientId }],
        })
        const id = await ensureConnection(ctx, {
          authorizationHash: await authorizationHash(user.id, query),
          authUserId: user.id,
          clientId,
          clientName: clientDisplayName(client?.name),
          resource,
          requestedScopes: (query.get('scope') || '').split(' ').filter(Boolean),
          scopes,
          approve: endpoint.path === '/oauth2/consent' && endpoint.body?.accept === true,
          expiresAt: new Date(
            Number(query.get('exp') || Math.floor(Date.now() / 1000) + 600) * 1000,
          ).toISOString(),
        })
        if (!id) throw invalid()
        return id
      },
    },
    customTokenResponseFields: async ({ grantType: granted, user, scopes, verificationValue }) => {
      const endpoint = await getCurrentAuthContext()
      const grantType = (['authorization_code', 'refresh_token'] as const).find(
        (kind) => kind === granted,
      )
      if (!user || !grantType) throw invalid()
      const raw =
        grantType === 'authorization_code' ? endpoint.body?.code : endpoint.body?.refresh_token
      if (
        typeof raw !== 'string' ||
        !raw ||
        (grantType === 'refresh_token' && !raw.startsWith('qvr_'))
      )
        throw invalid()
      const hash = await sha256hex(grantType === 'refresh_token' ? raw.slice(4) : raw)
      const refresh =
        grantType === 'refresh_token'
          ? await endpoint.context.adapter.findOne<{ referenceId?: string; clientId: string }>({
              model: 'oauthRefreshToken',
              where: [{ field: 'token', value: hash }],
            })
          : null
      const id = verificationValue?.referenceId || refresh?.referenceId
      const clientId = verificationValue?.query.client_id || refresh?.clientId
      if (!id || !clientId || endpoint.body?.resource !== resource) throw invalid()
      const ok = await requireRunMutationCtx(ctx).runMutation(claimRef, {
        id,
        authUserId: user.id,
        clientId,
        resource,
        scopes,
        credentialHash: hash,
        kind: grantType,
      })
      if (!ok) throw invalid()
      return {}
    },
  })
  return {
    ...provider,
    schema: withOrdinaryLinkIndex(provider.schema),
    onRequest: async (request: Request, context: Parameters<typeof provider.onRequest>[1]) => {
      const url = new URL(request.url)
      if (url.pathname.endsWith('/.well-known/oauth-authorization-server')) {
        const result = await provider.onRequest(request, context)
        return result && 'response' in result
          ? { response: await servedServerMetadata(result.response) }
          : result
      }
      if (url.pathname.endsWith('/oauth2/token') && request.method === 'POST') {
        // OAuth token requests are form encoded. Inspect the raw form before
        // Better Call can collapse repeated values while parsing its schema.
        const contentType = request.headers.get('content-type') || ''
        if (!contentType.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
          return {
            response: new Response(
              JSON.stringify({
                error: 'invalid_request',
                error_description: 'Use an application/x-www-form-urlencoded token request.',
              }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            ),
          }
        }
        const form = new URLSearchParams(await request.clone().text())
        if (
          ['resource', 'client_id', 'grant_type', 'code', 'refresh_token'].some(
            (key) => form.getAll(key).length > 1,
          ) ||
          form.getAll('resource').some((value) => value !== resource)
        ) {
          return {
            response: new Response(
              JSON.stringify({
                error: 'invalid_target',
                error_description: 'Use the single canonical Qivo MCP resource.',
              }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            ),
          }
        }
        /* Qivo does not support DPoP (RFC 9449): the MCP endpoint checks no
         * proof, and Qivo has not tested the proof reservations Better Auth
         * makes with the Convex adapter. A server without DPoP ignores the
         * header and issues a Bearer token, whose token_type tells the client
         * (RFC 9449 section 5), so the header is dropped before the provider
         * sees it. */
        if (request.headers.has('DPoP')) {
          const headers = new Headers(request.headers)
          headers.delete('DPoP')
          const bearer = new Request(request, { headers })
          return (await provider.onRequest(bearer, context)) ?? { request: bearer }
        }
      }
      return provider.onRequest(request, context)
    },
  }
}

/** Authorization server metadata that names only what Qivo serves. Every
 * client registers as public (oauthHooks), and the token and revocation
 * endpoints refuse any client authentication, so `none` is the one method
 * each lists. Better Auth 1.7 also lists the secret and `private_key_jwt`
 * methods, their signing algorithms, an introspection endpoint, which Qivo
 * does not serve (lib/authRoutes.ts), and DPoP algorithms, which Qivo does
 * not support (qivoOAuthProvider onRequest). Any other response passes
 * unchanged. Its two callers are qivoOAuthProvider's onRequest, for the
 * metadata after the issuer's path (/api/auth/.well-known/...), and auth.ts
 * authServerMetadata, for the root paths http.ts serves. */
export async function servedServerMetadata(response: Response): Promise<Response> {
  if (!response.ok || !response.body) return response
  const metadata: Record<string, unknown> = JSON.parse(await response.text())
  for (const field of [
    'dpop_signing_alg_values_supported',
    'introspection_endpoint',
    'introspection_endpoint_auth_methods_supported',
    'introspection_endpoint_auth_signing_alg_values_supported',
    'token_endpoint_auth_signing_alg_values_supported',
    'revocation_endpoint_auth_signing_alg_values_supported',
  ])
    delete metadata[field]
  metadata.token_endpoint_auth_methods_supported = ['none']
  metadata.revocation_endpoint_auth_methods_supported = ['none']
  const headers = new Headers(response.headers)
  headers.delete('Content-Length')
  return new Response(JSON.stringify(metadata), { status: response.status, headers })
}

/** The client address the backend reports for the current HTTP request, or
 * null when it reports none, as the test runtime (convex-test 0.0.76) does
 * unless a test sets one. Every such request then shares one source counter,
 * which only makes the per-source limit stricter. */
async function requestAddress(ctx: GenericCtx<DataModel>): Promise<string | null> {
  if (!('getRequestMetadata' in ctx.meta)) return null
  try {
    // The type says string or null; a backend that omits the field must not
    // turn every registration into a validation failure.
    return (await ctx.meta.getRequestMetadata()).ip || null
  } catch {
    return null
  }
}

/** Refuses a client registration whose metadata is too large or that is over
 * the hourly limits (oauthRegistrations.ts admit), before the provider stores
 * a client. When the limits cannot be read, it refuses the registration, so
 * it fails closed. */
async function admitClientRegistration(ctx: GenericCtx<DataModel>, body: unknown) {
  if (clientMetadataTooLarge(body))
    throw new APIError('BAD_REQUEST', {
      error: 'invalid_client_metadata',
      error_description: `Client metadata must be at most ${OAUTH_CLIENT_METADATA_MAX_BYTES} bytes of JSON.`,
    })
  let result: { admitted: boolean; retryAfter: number }
  try {
    result = await requireRunMutationCtx(ctx).runMutation(admitRegistrationRef, {
      address: await requestAddress(ctx),
    })
  } catch {
    throw new APIError(
      'SERVICE_UNAVAILABLE',
      {
        error: 'temporarily_unavailable',
        error_description: 'Client registration is unavailable. Try again later.',
      },
      { 'Retry-After': '60' },
    )
  }
  if (!result.admitted)
    throw new APIError(
      'TOO_MANY_REQUESTS',
      {
        error: 'too_many_requests',
        error_description: `Too many client registrations. Try again in ${result.retryAfter} seconds.`,
      },
      { 'Retry-After': String(result.retryAfter) },
    )
}

/** Whether `body` carries no signed authorization request (`oauth_query`),
 * or one that passes the provider's own check of its signature and time. */
async function signedRequestHolds(body: Record<string, unknown> | undefined, secret: string) {
  const query = body?.oauth_query
  return !query || (typeof query === 'string' && (await verifyOAuthQueryParams(query, secret)))
}

/* The steps of a connection that refuse a signed request that does not hold
 * with the sentence the connection page shows for it. The provider would
 * refuse them with a bare invalid_signature, which the app could only answer
 * with its general failure. A Google or Microsoft sign-in is refused here,
 * before the trip to the provider. */
const REFUSES_STALE_REQUEST = new Set([
  '/sign-in/email',
  '/sign-up/email',
  '/sign-in/social',
  '/oauth2/consent',
])

/* The routes that resume no authorization, from which the signed request is
 * dropped, so that the provider does not refuse them once it runs out. A
 * sign-out, a password reset and a confirmation email work whatever the
 * request's state; a reset link opened on the connection page usually
 * arrives after it ran out. A Google or Microsoft sign-in that kept it would
 * resume the authorization at the provider's return, which would land on a
 * new consent address instead of the callbackURL, without the value the app
 * checks before it redeems the return (src/lib/providerSignIn.ts). The
 * redemption, /cross-domain/one-time-token/verify, keeps a request that
 * holds and resumes the authorization there. It drops one that does not
 * hold, such as one that ran out during the trip to the provider, so the
 * person who signed in is signed in and the connection page then says the
 * request is invalid or expired. */
const DROPS_REQUEST = new Set([
  '/sign-out',
  '/sign-in/social',
  '/request-password-reset',
  '/reset-password',
  '/send-verification-email',
])

/** An HTTP authentication scheme (RFC 9110 section 11.1, a token). */
const AUTH_SCHEME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

/** Better Auth hooks for the OAuth provider. They limit client registration,
 * check authorize and token requests before the provider handles them, and
 * revoke a grant whose code or refresh token is replayed. */
export function oauthHooks(ctx: GenericCtx<DataModel>) {
  const requestBody = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  return {
    before: createAuthMiddleware(async (endpoint) => {
      // The only client creation endpoint Qivo serves (lib/authRoutes.ts).
      if (endpoint.path === '/oauth2/register') {
        await admitClientRegistration(ctx, endpoint.body)
        // Every registration is a public client that uses PKCE and gets no
        // secret, as Better Auth 1.6 made every unauthenticated one. 1.7
        // would make a registration without this field a confidential
        // client_secret_basic client.
        const body = requestBody(endpoint.body)
        if (body) {
          body.token_endpoint_auth_method = 'none'
          // Qivo issues Bearer tokens only (qivoOAuthProvider onRequest).
          delete body.dpop_bound_access_tokens
        }
      }
      // The app's OAuth client adds the connection page's signed
      // authorization request (oauth_query) to every POST from that page.
      const signed = requestBody(endpoint.body)
      if (
        REFUSES_STALE_REQUEST.has(endpoint.path) &&
        !(await signedRequestHolds(signed, endpoint.context.secret))
      )
        throw new APIError('BAD_REQUEST', {
          error: 'invalid_request',
          error_description: CONNECTION_REQUEST_INVALID,
        })
      if (
        signed &&
        (DROPS_REQUEST.has(endpoint.path) ||
          (endpoint.path === '/cross-domain/one-time-token/verify' &&
            !(await signedRequestHolds(signed, endpoint.context.secret))))
      )
        delete signed.oauth_query
      if (endpoint.path === '/oauth2/authorize') {
        // Provider 1.6 drops `resource` from its parsed authorize schema. Read
        // the actual URL before that loss, including repeated parameters.
        const query =
          endpoint.request && new URL(endpoint.request.url).pathname.endsWith('/oauth2/authorize')
            ? new URL(endpoint.request.url).searchParams
            : new URLSearchParams(
                Object.entries(endpoint.query || {})
                  .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
                  .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
                  .join('&'),
              )
        // A DPoP key bound here would make the token request need a proof,
        // and Qivo does not support DPoP (qivoOAuthProvider onRequest).
        if (query.has('dpop_jkt'))
          throw new APIError('BAD_REQUEST', {
            error: 'invalid_request',
            error_description: 'Qivo does not support DPoP. Leave out dpop_jkt.',
          })
        try {
          validateOAuthQuery(query)
        } catch {
          throw new APIError('BAD_REQUEST', {
            error: 'invalid_request',
            error_description: 'Use PKCE S256, qivo:read and the canonical Qivo MCP resource.',
          })
        }
        // Single-resource server: omission means this same resource, as at
        // the token endpoint below. The provider checks the client's link to
        // a resource only when the request names one.
        const parsed = requestBody(endpoint.query)
        if (parsed && !query.has('resource')) parsed.resource = mcpResource()
      }
      if (endpoint.path === '/oauth2/token' || endpoint.path === '/oauth2/revoke') {
        // Every client is public (registration above), so a request that
        // authenticates a client is refused, as the metadata says
        // (servedServerMetadata): with 401 and the challenge of the header
        // scheme it tried, or with 400 for a secret or an assertion in the
        // body (RFC 6749 section 5.2). Empty values send nothing, as Better
        // Auth reads them.
        const scheme = endpoint.headers?.get('authorization')?.trim().split(/\s+/)[0] || undefined
        if (scheme !== undefined && !AUTH_SCHEME.test(scheme))
          throw new APIError('BAD_REQUEST', {
            error: 'invalid_request',
            error_description: 'The Authorization header is malformed.',
          })
        const body = requestBody(endpoint.body)
        if (
          scheme !== undefined ||
          ['client_secret', 'client_assertion', 'client_assertion_type'].some(
            (field) => body?.[field] !== undefined && body[field] !== '',
          )
        )
          throw new APIError(
            scheme ? 'UNAUTHORIZED' : 'BAD_REQUEST',
            {
              error: 'invalid_client',
              error_description: 'Qivo clients are public. Send only client_id, without a secret.',
            },
            scheme ? { 'WWW-Authenticate': scheme } : undefined,
          )
      }
      if (endpoint.path === '/oauth2/token') {
        const body = requestBody(endpoint.body)
        if (!body) throw new APIError('BAD_REQUEST', { error: 'invalid_request' })
        const resource = body.resource
        if (resource !== undefined && resource !== mcpResource()) {
          throw new APIError('BAD_REQUEST', {
            error: 'invalid_target',
            error_description: 'This token is only valid for the Qivo MCP resource.',
          })
        }
        // Single-resource server: omission always means this same resource,
        // including refresh. The immutable grant is checked before issuance.
        body.resource = mcpResource()
      }
    }),
    after: createAuthMiddleware(async (endpoint) => {
      if (endpoint.path !== '/oauth2/token') return
      endpoint.setHeader('Cache-Control', 'no-store')
      endpoint.setHeader('Pragma', 'no-cache')
      const returned = endpoint.context.returned
      if (!(returned instanceof APIError) || returned.body?.error !== 'invalid_grant') return
      const body = requestBody(endpoint.body)
      const kind = body?.grant_type
      const raw = kind === 'authorization_code' ? body?.code : body?.refresh_token
      if (
        (kind !== 'authorization_code' && kind !== 'refresh_token') ||
        typeof raw !== 'string' ||
        !raw ||
        (kind === 'refresh_token' && !raw.startsWith('qvr_'))
      )
        return
      // Replays may be rejected by the provider before the issuance callback.
      // Hash tombstones survive its family cleanup and close its mint/delete race.
      // Every client is public, so the form's client_id names it.
      const clientId = body?.client_id
      if (typeof clientId !== 'string') return
      await requireRunMutationCtx(ctx).runMutation(replayRef, {
        kind,
        credentialHash: await sha256hex(kind === 'refresh_token' ? raw.slice(4) : raw),
        clientId,
      })
    }),
  }
}
