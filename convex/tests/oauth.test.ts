/* Exercise the real Better Auth HTTP handler, local component adapter, OAuth
 * provider and MCP dispatcher together. Secrets are test-only and no cloud
 * deployment is contacted. This catches integration failures that a planted
 * access-token row or mocked introspection result would conceal. */
/// <reference types="vite/client" />
import { hashPassword } from 'better-auth/crypto'
import { generateCodeChallenge } from 'better-auth/oauth2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, components, internal } from '../_generated/api'
import type { Doc, TableNames } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import { createAuth } from '../auth'
import * as adapter from '../betterAuth/adapter'
import authSchema from '../betterAuth/schema'
import { LIMITS, NAME_MAX } from '../lib/limits'
import { NO_ORGANIZATION, ORGANIZATION_GONE } from '../lib/oauth'
import { REFRESH_WAIT } from '../lib/oauthProvider'
import { OAUTH_UNUSED_CLIENT_TTL_MS } from '../lib/oauthRegistration'
import { sha256hex } from '../machine/auth'
import { TOOLS } from '../machine/mcp'
import { BODY_MAX_BYTES } from '../machine/shared'
import { REMOVAL_BUDGET } from '../model/cascade'
import { notifyIssueUpdate } from '../model/messages'
import { deleteOrgStep } from '../model/orgDeletion'
import { touch as touchConnection } from '../oauthAccess'
import { CONNECTION_END } from '../oauthConnectionEnd'
import * as oauthConnections from '../oauthConnections'
import { REQUEST_CLEANUP } from '../oauthRegistrations'
import schema from '../schema'
import {
  expectRefusal,
  flushWebhookEvents,
  newT,
  plantIssue,
  plantSeat,
  runInAuth,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'
import { keyOrg } from './nameKeys.setup'
import { withReach } from './projectReach.setup'

declare class URLSearchParams {
  constructor(input?: string | Record<string, string>)
  get(name: string): string | null
  set(name: string, value: string): void
  append(name: string, value: string): void
  delete(name: string): void
  toString(): string
}
declare class URL {
  constructor(url: string)
  readonly origin: string
  readonly pathname: string
  readonly search: string
  readonly searchParams: URLSearchParams
}

const SITE = 'https://some.convex.site' // convex-test's actual HTTP request origin
const APP = 'http://localhost:5199'
const RESOURCE = `${SITE}/mcp`
const REDIRECT = 'https://client.example.test/callback'
const READ = 'qivo:read offline_access'
const WRITE = 'qivo:read qivo:write offline_access'
const PASSWORD = 'Hermetic OAuth password 314159!'
// Every fixture stores this hash in a fresh database and signs in for real,
// which checks the password against it with scrypt. Hashing it once saves the
// file a scrypt run per fixture.
let passwordHash: Promise<string> | undefined
const storedPassword = () => (passwordHash ??= hashPassword(PASSWORD))
process.env.SITE_URL = APP
process.env.CONVEX_SITE_URL = SITE
process.env.BETTER_AUTH_SECRET = 'oauth-hermetic-secret-not-a-real-deployment-314159'

type Json = Record<string, unknown>
type FetchInit = { method?: string; headers?: Record<string, string>; body?: string }
declare function btoa(value: string): string
const http = (t: T, path: string, init?: FetchInit): Promise<Response> =>
  (t as unknown as { fetch(path: string, init?: FetchInit): Promise<Response> }).fetch(path, init)
const json = async (response: Response): Promise<Json> => JSON.parse(await response.text())
const form = (values: Record<string, string>) => new URLSearchParams(values).toString()
const body = (values: Json) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(values),
})

async function fixture(role: 'user' | 'viewer' = 'user') {
  const t = newT()
  t.registerComponent('betterAuth', authSchema, import.meta.glob('../betterAuth/**/*.*s'))
  const f = await withOrg(t)
  // every profile holds its name key, which the workload's name order
  // needs, and every organization its reach rows,
  // which the project list reads
  await keyOrg(t, f.org.id)
  await withReach(t)
  const profile = f[role]
  const now = Date.now()
  // the fixture's real Better Auth login, given a password to sign in with
  const user = { _id: profile.auth_user_id! }
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: 'account',
      data: {
        accountId: user._id,
        userId: user._id,
        providerId: 'credential',
        password: await storedPassword(),
        createdAt: now,
        updatedAt: now,
      },
    },
  })
  const response = await http(t, '/api/auth/sign-in/email', {
    ...body({ email: profile.email, password: PASSWORD }),
    headers: {
      'Content-Type': 'application/json',
      Origin: APP,
      'better-auth-cookie': '',
    },
  })
  const login = await json(response)
  expect(response.status, JSON.stringify(login)).toBe(200)
  const setCookie = response.headers.get('set-better-auth-cookie')
  const cookie = setCookie?.match(/(?:^|,\s*)([^=;,]*session_token=[^;]+)/)?.[1]
  expect(cookie).toBeTruthy()
  const sessionResponse = await http(t, '/api/auth/get-session', {
    headers: { Origin: APP, 'better-auth-cookie': cookie! },
  })
  const session = await json(sessionResponse)
  const sessionId = (session.session as Json).id as string
  expect((session.user as Json).id).toBe(user._id)
  return {
    t,
    ...f,
    profile,
    userId: user._id as string,
    sessionId,
    cookie: cookie!,
    as: t.withIdentity({ subject: user._id as string, sessionId }),
  }
}
type Fx = Awaited<ReturnType<typeof fixture>>

/** The connected apps MCP access lists for `caller`, its first batch
 * (connectedApps.list), which holds every connection these cases make. */
async function connectedApps(caller: Pick<Fx['as'], 'query'>) {
  const batch = await caller.query(api.connectedApps.list, {})
  expect(batch.next).toBeNull()
  return batch.rows
}

async function register(
  f: Fx,
  scope = WRITE,
  clientName = 'Hermetic MCP client',
  redirect = REDIRECT,
) {
  const response = await http(
    f.t,
    '/api/auth/oauth2/register',
    body({
      client_name: clientName,
      redirect_uris: [redirect],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope,
    }),
  )
  const client = await json(response)
  expect(response.status, JSON.stringify(client)).toBe(201)
  expect(client.client_id).toBeTypeOf('string')
  expect(client.client_secret).toBeUndefined()
  expect(client.token_endpoint_auth_method).toBe('none')
  return client.client_id as string
}

async function authorization(f: Fx, clientId: string, scope = WRITE, redirect = REDIRECT) {
  const verifier = `${uuid()}${uuid()}`
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope,
    state: uuid(),
    code_challenge: await generateCodeChallenge(verifier),
    code_challenge_method: 'S256',
    resource: RESOURCE,
    prompt: 'consent',
  })
  return { f, clientId, scope, verifier, query }
}
type Authorization = Awaited<ReturnType<typeof authorization>>

function authorize(request: Authorization, authenticated = true) {
  return http(request.f.t, `/api/auth/oauth2/authorize?${request.query}`, {
    headers: {
      Accept: 'application/json',
      ...(authenticated ? { Origin: APP, 'better-auth-cookie': request.f.cookie } : {}),
    },
  })
}

async function consentPage(request: Authorization) {
  const response = await authorize(request)
  const result = await json(response)
  expect(response.status, JSON.stringify(result)).toBe(200)
  expect(result.redirect).toBe(true)
  const url = new URL(result.url as string)
  expect(url.origin).toBe(APP)
  expect(url.searchParams.get('sig')).toBeTruthy()
  return url.search.slice(1)
}

async function consent(
  request: Authorization,
  oauthQuery: string,
  accept = true,
  scope?: string,
  choice?: string,
) {
  return http(request.f.t, '/api/auth/oauth2/consent', {
    ...body({ accept, oauth_query: oauthQuery, ...(scope === undefined ? {} : { scope }) }),
    headers: {
      'Content-Type': 'application/json',
      Origin: APP,
      'better-auth-cookie': request.f.cookie,
      ...(choice === undefined ? {} : { 'X-Qivo-Connection': choice }),
    },
  })
}

async function codeFor(request: Authorization) {
  const oauthQuery = await consentPage(request)
  await request.f.as.mutation(api.oauthConnections.getContext, { oauth_query: oauthQuery })
  const response = await consent(request, oauthQuery)
  const result = await json(response)
  expect(response.status, JSON.stringify(result)).toBe(200)
  const url = new URL(result.url as string)
  expect(`${url.origin}${url.pathname}`).toBe(REDIRECT)
  expect(url.searchParams.get('state')).toBe(request.query.get('state'))
  expect(url.searchParams.get('error')).toBeNull()
  const code = url.searchParams.get('code')
  expect(code).toBeTruthy()
  return code!
}

function tokenRequest(t: T, values: Record<string, string> | string) {
  return http(t, '/api/auth/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: typeof values === 'string' ? values : form(values),
  })
}

function exchange(request: Authorization, code: string, overrides: Record<string, string> = {}) {
  return tokenRequest(request.f.t, {
    grant_type: 'authorization_code',
    client_id: request.clientId,
    code,
    code_verifier: request.verifier,
    redirect_uri: REDIRECT,
    resource: RESOURCE,
    ...overrides,
  })
}

type Tokens = { access_token: string; refresh_token: string; scope: string; expires_in: number }
async function tokens(response: Response): Promise<Tokens> {
  const result = await json(response)
  expect(response.status, JSON.stringify(result)).toBe(200)
  expect(result.access_token).toMatch(/^qvo_/)
  expect(result.refresh_token).toBeTypeOf('string')
  expect(result.token_type).toBe('Bearer')
  expect(result.expires_in).toBeGreaterThan(0)
  return result as Tokens
}

async function connect(f: Fx, scope = WRITE, clientId?: string) {
  const request = await authorization(f, clientId ?? (await register(f)), scope)
  const issued = await tokens(await exchange(request, await codeFor(request)))
  return { request, ...issued }
}

function refresh(f: Fx, clientId: string, token: string, overrides: Record<string, string> = {}) {
  return tokenRequest(f.t, {
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: token,
    resource: RESOURCE,
    ...overrides,
  })
}

async function oauthRefusal(response: Response, errors: string[]) {
  const result = await json(response)
  expect(response.status, JSON.stringify(result)).toBeGreaterThanOrEqual(400)
  expect(response.status, JSON.stringify(result)).toBeLessThan(500)
  expect(errors, JSON.stringify(result)).toContain(result.error)
  expect(result.access_token).toBeUndefined()
  expect(result.refresh_token).toBeUndefined()
}

async function authorizationRefusal(response: Response, errors: string[]) {
  const result = await json(response)
  if (response.status === 200) {
    expect(result.redirect).toBe(true)
    const redirect = new URL(result.url as string)
    expect(errors, JSON.stringify(result)).toContain(redirect.searchParams.get('error'))
    expect(redirect.searchParams.get('code')).toBeNull()
  } else {
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(response.status).toBeLessThan(500)
    expect(errors, JSON.stringify(result)).toContain(result.error)
  }
}

function mcp(f: Fx, token: string, name: string, args: Json = {}, modern = false) {
  return http(f.t, '/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(modern
        ? {
            'MCP-Protocol-Version': '2026-07-28',
            'Mcp-Method': 'tools/call',
            'Mcp-Name': name,
          }
        : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name,
        arguments: args,
        ...(modern
          ? {
              _meta: {
                'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                'io.modelcontextprotocol/clientInfo': { name: 'oauth-test', version: '1' },
                'io.modelcontextprotocol/clientCapabilities': {},
              },
            }
          : {}),
      },
    }),
  })
}

async function toolResult(response: Response): Promise<Json> {
  const text = await response.text()
  expect(response.status, text).toBe(200)
  const parsed = JSON.parse(
    text.startsWith('event: message\ndata: ')
      ? text.slice('event: message\ndata: '.length).trim()
      : text,
  ) as Json
  expect(parsed.error).toBeUndefined()
  return parsed.result as Json
}

async function toolData(response: Response): Promise<unknown> {
  const result = await toolResult(response)
  expect(result.isError).not.toBe(true)
  return JSON.parse((result.content as { text: string }[])[0].text)
}

/* The rows of a list_projects answer, a page `{next_cursor, projects}`. */
async function projectRows(response: Response): Promise<Json[]> {
  const page = (await toolData(response)) as { next_cursor: unknown; projects: Json[] }
  expect(Object.keys(page)).toEqual(['next_cursor', 'projects'])
  return page.projects
}

async function deniedAccess(f: Fx, accessToken: string) {
  const response = await mcp(f, accessToken, 'list_projects')
  const result = await json(response)
  expect(response.status, JSON.stringify(result)).toBe(401)
  expect(result.error).toBeTypeOf('string')
  expect(response.headers.get('www-authenticate')).toContain('resource_metadata=')
}

/** The connection that access token `accessToken` acts for. */
async function connectionOf(f: Fx, accessToken: string) {
  const grant = await f.t.query(internal.oauthAccess.lookupAccess, {
    tokenHash: await sha256hex(accessToken.slice(4)),
    resource: RESOURCE,
  })
  if (!grant) throw new Error('the access token acts for no connection')
  return grant.connectionId
}

/** Runs `step` 61 seconds from now, past the grace period of every refresh
 * token used so far, which ends 60 seconds after its first use. */
async function pastGrace<R>(step: () => Promise<R>): Promise<R> {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(Date.now() + 61_000)
    return await step()
  } finally {
    vi.useRealTimers()
  }
}

function signOut(f: Fx, body: Json = {}) {
  return http(f.t, '/api/auth/sign-out', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: APP, 'better-auth-cookie': f.cookie },
    body: JSON.stringify(body),
  })
}

/** Removes every resource link of a client, as a client registered before
 * links existed would have none. */
function unlink(f: Fx, clientId: string) {
  return runInAuth(f.t, async (ctx) => {
    for (const link of await ctx.db
      .query('oauthClientResource')
      .withIndex('clientId_resourceId', (q) => q.eq('clientId', clientId))
      .collect())
      await ctx.db.delete(link._id)
  })
}

/** Disables a client, as an operator can in Better Auth. */
function disable(f: Fx, clientId: string) {
  return runInAuth(f.t, async (ctx) => {
    const client = await ctx.db
      .query('oauthClient')
      .withIndex('clientId', (q) => q.eq('clientId', clientId))
      .unique()
    if (client) await ctx.db.patch(client._id, { disabled: true })
  })
}

/** Begins the organization's deletion, which no scheduled step runs. */
function beginDeletion(f: Fx) {
  const now = new Date().toISOString()
  return f.t.run((ctx) =>
    ctx.db.insert('org_removals', {
      org_id: f.org.id,
      reason: 'requested',
      ended_at: now,
      delete_after: now,
      phase: 'profiles',
      created_at: now,
    }),
  )
}

async function advanceDeletion(f: Fx, done: () => Promise<boolean>) {
  REMOVAL_BUDGET.rows = 4
  try {
    for (let i = 0; i < 50 && !(await done()); i++)
      await f.t.run(async (ctx) => {
        const removal = await ctx.db
          .query('org_removals')
          .withIndex('by_org', (q) => q.eq('org_id', f.org.id))
          .unique()
        if (removal) await deleteOrgStep(ctx, removal)
      })
  } finally {
    REMOVAL_BUDGET.rows = 256
  }
  expect(await done()).toBe(true)
}

async function deleteGrants(f: Fx) {
  await advanceDeletion(f, async () => {
    const grant = await f.t.run((ctx) =>
      ctx.db
        .query('oauth_connections')
        .withIndex('by_profile', (q) => q.eq('profile_id', f.profile.id))
        .first(),
    )
    return grant === null
  })
}

/** A DPoP proof (RFC 9449) for a token request, signed with a new P-256 key. */
async function dpopProof() {
  const base64url = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
  const part = (value: Json) => base64url(new TextEncoder().encode(JSON.stringify(value)))
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', keys.publicKey)
  const input = `${part({ typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } })}.${part({
    jti: uuid(),
    htm: 'POST',
    htu: `${SITE}/api/auth/oauth2/token`,
    iat: Math.floor(Date.now() / 1000),
  })}`
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keys.privateKey,
    new TextEncoder().encode(input),
  )
  return `${input}.${base64url(new Uint8Array(signature))}`
}

async function initialScopes(t: T) {
  const response = await http(
    t,
    '/mcp',
    body({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    }),
  )
  const result = await json(response)
  expect(response.status, JSON.stringify(result)).toBe(401)
  const challenge = response.headers.get('www-authenticate')
  expect(challenge).toBe(
    `Bearer resource_metadata="${SITE}/.well-known/oauth-protected-resource/mcp", scope="qivo:read qivo:write offline_access"`,
  )
  return challenge!.match(/\bscope="([^"]+)"/)![1]
}

async function insufficientScope(response: Response, required: 'qivo:read' | 'qivo:write') {
  const result = await json(response)
  expect(response.status, JSON.stringify(result)).toBe(403)
  expect(result.error).toBe('insufficient_scope')
  const challenge = response.headers.get('www-authenticate')
  expect(challenge).toContain('error="insufficient_scope"')
  const scopes = challenge?.match(/\bscope="([^"]+)"/)?.[1].split(' ')
  expect(scopes).toEqual(required === 'qivo:write' ? ['qivo:read', 'qivo:write'] : ['qivo:read'])
  expect(challenge).toContain(
    `resource_metadata="${SITE}/.well-known/oauth-protected-resource/mcp"`,
  )
}

describe('OAuth provider and MCP integration', () => {
  it('marks issued credentials as uncacheable', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    const response = await exchange(request, await codeFor(request))
    await tokens(response)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('pragma')).toBe('no-cache')
  })

  it('discovers the canonical resource and authorization server without a credential', async () => {
    const t = newT()
    await initialScopes(t)
    const response = await http(t, '/.well-known/oauth-protected-resource/mcp')
    const metadata = await json(response)
    expect(response.status).toBe(200)
    expect(metadata.resource).toBe(RESOURCE)
    expect(metadata.scopes_supported).toEqual(expect.arrayContaining(['qivo:read', 'qivo:write']))
    const issuer = (metadata.authorization_servers as string[])[0]
    const issuerUrl = new URL(issuer)
    expect(issuerUrl.origin).toBe(SITE)
    const discovery = await http(
      t,
      `/.well-known/oauth-authorization-server${issuerUrl.pathname === '/' ? '' : issuerUrl.pathname}`,
    )
    const server = await json(discovery)
    expect(discovery.status).toBe(200)
    expect(server.issuer).toBe(issuer)
    expect(server.code_challenge_methods_supported).toEqual(['S256'])
    expect(server.registration_endpoint).toBe(`${SITE}/api/auth/oauth2/register`)
    expect(server.token_endpoint).toBe(`${SITE}/api/auth/oauth2/token`)
  })

  it('advertises no DPoP, issues Bearer tokens to a client that sends a proof, and refuses bound tokens', async () => {
    const f = await fixture()
    for (const path of [
      '/.well-known/oauth-authorization-server/api/auth',
      '/api/auth/.well-known/oauth-authorization-server',
    ]) {
      const response = await http(f.t, path)
      const server = await json(response)
      expect(response.status, path).toBe(200)
      expect(server.token_endpoint).toBe(`${SITE}/api/auth/oauth2/token`)
      expect(server, path).not.toHaveProperty('dpop_signing_alg_values_supported')
    }
    const registered = await http(
      f.t,
      '/api/auth/oauth2/register',
      body({
        client_name: 'DPoP client',
        redirect_uris: [REDIRECT],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: WRITE,
        dpop_bound_access_tokens: true,
      }),
    )
    const client = await json(registered)
    expect(registered.status, JSON.stringify(client)).toBe(201)
    expect(client.dpop_bound_access_tokens).not.toBe(true)
    const clientId = client.client_id as string
    const keyBound = await authorization(f, clientId)
    keyBound.query.set('dpop_jkt', '0ZcOCORZNYy-DWpqq30jZyJGHTN0d2HglBV3uiguA4I')
    await authorizationRefusal(await authorize(keyBound), ['invalid_request'])
    const request = await authorization(f, clientId)
    const code = await codeFor(request)
    const issued = await tokens(
      await http(f.t, '/api/auth/oauth2/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          DPoP: await dpopProof(),
        },
        body: form({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          code_verifier: request.verifier,
          redirect_uri: REDIRECT,
          resource: RESOURCE,
        }),
      }),
    )
    expect(await projectRows(await mcp(f, issued.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    // A token bound to a key, which Qivo never issues, is refused.
    await runInAuth(f.t, async (ctx) => {
      for (const token of await ctx.db
        .query('oauthAccessToken')
        .withIndex('clientId', (q) => q.eq('clientId', clientId))
        .collect())
        await ctx.db.patch(token._id, { confirmation: JSON.stringify({ jkt: 'bound-key' }) })
    })
    await deniedAccess(f, issued.access_token)
  })

  it('advertises only public clients and no introspection on every metadata path, as the endpoints answer', async () => {
    const f = await fixture()
    for (const path of [
      '/.well-known/oauth-authorization-server',
      '/.well-known/oauth-authorization-server/api/auth',
      '/api/auth/.well-known/oauth-authorization-server',
    ]) {
      const response = await http(f.t, path)
      const server = await json(response)
      expect(response.status, path).toBe(200)
      expect(server.token_endpoint_auth_methods_supported, path).toEqual(['none'])
      expect(server.revocation_endpoint, path).toBe(`${SITE}/api/auth/oauth2/revoke`)
      expect(server.revocation_endpoint_auth_methods_supported, path).toEqual(['none'])
      for (const field of [
        'introspection_endpoint',
        'introspection_endpoint_auth_methods_supported',
        'introspection_endpoint_auth_signing_alg_values_supported',
        'token_endpoint_auth_signing_alg_values_supported',
        'revocation_endpoint_auth_signing_alg_values_supported',
      ])
        expect(server, path).not.toHaveProperty(field)
    }
    // A registration that asks for a secret gets a public client.
    const registered = await http(
      f.t,
      '/api/auth/oauth2/register',
      body({
        client_name: 'Secret seeker',
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'client_secret_basic',
        scope: WRITE,
      }),
    )
    const asked = await json(registered)
    expect(registered.status, JSON.stringify(asked)).toBe(201)
    expect(asked.token_endpoint_auth_method).toBe('none')
    expect(asked.client_secret).toBeUndefined()
    // Even a confidential client, which only the server API can create, is
    // refused when it authenticates with its secret, by either method.
    const confidential: Json = {
      ...(await f.t.run((ctx) =>
        createAuth(ctx).api.createOAuthClient({
          body: {
            client_name: 'Confidential client',
            redirect_uris: [REDIRECT],
            token_endpoint_auth_method: 'client_secret_basic',
            scope: WRITE,
            grant_types: ['authorization_code', 'refresh_token'],
          },
          headers: new Headers({ cookie: f.cookie }),
        }),
      )),
    }
    expect(confidential.client_secret).toBeTypeOf('string')
    const basic = `Basic ${btoa(`${confidential.client_id}:${confidential.client_secret}`)}`
    const c = await connect(f)
    const authenticated = (path: string, values: Record<string, string>, authorization?: string) =>
      http(f.t, path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(authorization ? { Authorization: authorization } : {}),
        },
        body: form(values),
      })
    for (const [path, values] of [
      [
        '/api/auth/oauth2/token',
        { grant_type: 'refresh_token', refresh_token: 'qvr_unknown', resource: RESOURCE },
      ],
      ['/api/auth/oauth2/revoke', { token: c.access_token, token_type_hint: 'access_token' }],
    ] as const) {
      for (const [extra, authorization] of [
        [{}, basic],
        [
          {
            client_id: confidential.client_id as string,
            client_secret: confidential.client_secret as string,
          },
          undefined,
        ],
      ] as const) {
        const response = await authenticated(path, { ...values, ...extra }, authorization)
        const result = await json(response)
        // A client that tried Basic gets its challenge (RFC 6749 section 5.2).
        expect(response.status, `${path} ${JSON.stringify(result)}`).toBe(authorization ? 401 : 400)
        expect(response.headers.get('www-authenticate'), path).toBe(authorization ? 'Basic' : null)
        expect(result.error, path).toBe('invalid_client')
      }
    }
    expect(await projectRows(await mcp(f, c.access_token, 'list_projects'))).toBeInstanceOf(Array)
    // The public client revokes its own token with its client_id alone.
    const revoked = await authenticated('/api/auth/oauth2/revoke', {
      client_id: c.request.clientId,
      token: c.access_token,
      token_type_hint: 'access_token',
    })
    expect(revoked.status, await revoked.clone().text()).toBe(200)
    await deniedAccess(f, c.access_token)
    // Qivo serves no introspection endpoint.
    const introspected = await authenticated('/api/auth/oauth2/introspect', {
      client_id: c.request.clientId,
      token: c.refresh_token,
    })
    expect(introspected.status).toBe(404)
  })

  it('refuses every other client authentication at token and revoke, and reads empty values as none', async () => {
    const f = await fixture()
    const c = await connect(f)
    const post = (path: string, values: Record<string, string>, authorization?: string) =>
      http(f.t, path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(authorization === undefined ? {} : { Authorization: authorization }),
        },
        body: form(values),
      })
    const revoke = { client_id: c.request.clientId, token: c.access_token }
    for (const path of ['/api/auth/oauth2/token', '/api/auth/oauth2/revoke']) {
      const values =
        path === '/api/auth/oauth2/token'
          ? {
              grant_type: 'refresh_token',
              refresh_token: 'qvr_unknown',
              client_id: c.request.clientId,
            }
          : revoke
      const bearer = await post(path, values, 'Bearer some-token')
      expect(bearer.status, path).toBe(401)
      expect(bearer.headers.get('www-authenticate'), path).toBe('Bearer')
      expect((await json(bearer)).error, path).toBe('invalid_client')
      const malformed = await post(path, values, '=abc def')
      expect(malformed.status, path).toBe(400)
      expect(malformed.headers.get('www-authenticate'), path).toBeNull()
      expect((await json(malformed)).error, path).toBe('invalid_request')
      const assertion = await post(path, {
        ...values,
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: 'a.b.c',
      })
      expect(assertion.status, path).toBe(400)
      expect((await json(assertion)).error, path).toBe('invalid_client')
    }
    // An empty header and an empty secret send no authentication.
    const revoked = await post('/api/auth/oauth2/revoke', { ...revoke, client_secret: '' }, '')
    expect(revoked.status, await revoked.clone().text()).toBe(200)
    await deniedAccess(f, c.access_token)
  })

  it('uses discovered scopes for DCR, S256 consent, task planning and rotating refresh', async () => {
    const f = await fixture()
    // A client follows the initial challenge; hard-coding WRITE here would
    // conceal a discovery default that silently creates read-only connections.
    const scopes = await initialScopes(f.t)
    const c = await connect(f, scopes, await register(f, scopes))
    expect(c.scope.split(' ').sort()).toEqual(scopes.split(' ').sort())
    const connections = await connectedApps(f.as)
    expect(connections).toHaveLength(1)
    for (const model of ['oauthAccessToken', 'oauthRefreshToken'] as const) {
      const stored = await f.t.query(components.betterAuth.adapter.findOne, {
        model,
        where: [{ field: 'clientId', value: c.request.clientId }],
      })
      expect(stored?.referenceId).toBe(connections[0].id)
      expect(stored?.token).toBeTypeOf('string')
      expect(stored?.token?.length).toBeGreaterThan(0)
      expect(c.access_token).not.toContain(stored!.token)
      expect(c.refresh_token).not.toContain(stored!.token)
    }
    let plannedTaskId = ''
    for (const modern of [false, true]) {
      const created = (await toolData(
        await mcp(
          f,
          c.access_token,
          'create_task',
          {
            project: f.sub.id,
            title: `OAuth ${modern ? 'modern' : 'legacy'} task`,
          },
          modern,
        ),
      )) as { id: string; key: string }
      expect(created.id).toBeTruthy()
      const found = (await toolData(
        await mcp(f, c.access_token, 'get_task', { ref: created.id }, modern),
      )) as Json
      expect(found.title).toBe(`OAuth ${modern ? 'modern' : 'legacy'} task`)
      const plan = {
        status: 'progress',
        priority: 'high',
        assignee_id: f.profile.id,
        due_date: '2026-09-30',
        remaining_hours: 5.5,
      }
      await toolData(
        await mcp(f, c.access_token, 'update_task', { ref: created.id, ...plan }, modern),
      )
      const planned = await toolData(
        await mcp(f, c.access_token, 'get_task', { ref: created.id }, modern),
      )
      expect(planned).toMatchObject(plan)
      plannedTaskId = created.id
    }
    const renewed = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    expect(renewed.access_token).not.toBe(c.access_token)
    expect(renewed.refresh_token).not.toBe(c.refresh_token)
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    await toolData(
      await mcp(f, renewed.access_token, 'update_task', { ref: plannedTaskId, remaining_hours: 3 }),
    )
    expect(
      await toolData(await mcp(f, renewed.access_token, 'get_task', { ref: plannedTaskId })),
    ).toMatchObject({ remaining_hours: 3 })
  })

  it('rejects read-only writes on both MCP protocols and OAuth credentials on REST', async () => {
    const f = await fixture()
    const task = await plantIssue(f.t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      title: 'Unchanged',
    })
    const c = await connect(f, READ)
    // Every tool whose flag is not exactly 'read', so this list and the read
    // tools of the next test together cover every tool. Valid arguments make
    // a missed challenge visible in the unchanged task below. The challenge
    // comes before argument checks, so a tool missing here is called with none.
    const valid: Record<string, Json> = {
      create_task: { project: f.sub.id, title: 'Forbidden' },
      update_task: { ref: task.id, title: 'Forbidden' },
      delete_task: { ref: task.id },
      add_comment: { ref: task.id, body: 'Forbidden' },
      update_user: { user_id: f.profile.id, plannable_hours: 1 },
    }
    const writes: [string, Json][] = TOOLS.filter((tool) => tool.access !== 'read').map((tool) => [
      tool.def.name,
      valid[tool.def.name] ?? {},
    ])
    expect(writes.length).toBeGreaterThan(0)
    for (const modern of [false, true]) {
      expect(
        (
          (await toolData(
            await mcp(f, c.access_token, 'get_task', { ref: task.id }, modern),
          )) as Json
        ).title,
      ).toBe('Unchanged')
      for (const [name, args] of writes) {
        await insufficientScope(await mcp(f, c.access_token, name, args, modern), 'qivo:write')
      }
    }
    const after = await f.t.run(async (ctx) => ({
      task: await ctx.db.get(task._id),
      comments: await ctx.db.query('comments').collect(),
    }))
    expect(after.task?.title).toBe('Unchanged')
    expect(after.comments).toEqual([])
    const rest = await http(f.t, '/v1/tasks', {
      headers: { Authorization: `Bearer ${c.access_token}` },
    })
    expect(rest.status).toBe(401)
    expect((await json(rest)).error).toMatch(/missing agent key/)
  })

  it('lets a read-only grant call every read tool on both MCP protocols', async () => {
    const f = await fixture()
    const task = await plantIssue(f.t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      title: 'Readable',
    })
    const c = await connect(f, READ)
    const args: Record<string, Json> = {
      list_project_users: { project: f.sub.id },
      get_project: { project: f.sub.id },
      list_project_related: { project: f.sub.id, list: 'milestones' },
      get_task: { ref: task.id },
      list_task_related: { ref: task.id, list: 'subtasks' },
      list_comments: { ref: task.id },
      list_task_activity: { ref: task.id },
      list_team_members: { team_id: f.team.id },
    }
    const reads = TOOLS.filter((tool) => tool.access === 'read')
    expect(reads.length).toBeGreaterThan(0)
    for (const modern of [false, true]) {
      for (const tool of reads) {
        // toolData fails on the 403 challenge and on an isError scope refusal
        await toolData(
          await mcp(f, c.access_token, tool.def.name, args[tool.def.name] ?? {}, modern),
        )
      }
    }
  })

  it('requests read scope for MCP discovery and catches write calls inside batches', async () => {
    const f = await fixture()
    const c = await connect(f, READ)
    const request = (messages: unknown, extra: Record<string, string> = {}) =>
      http(f.t, '/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${c.access_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...extra,
        },
        body: JSON.stringify(messages),
      })
    await insufficientScope(
      await request([
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_projects', arguments: {} },
        },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'create_task',
            arguments: { project: f.sub.id, title: 'Forbidden batch write' },
          },
        },
      ]),
      'qivo:write',
    )
    // A persisted token can have less scope than its original consent. Auth
    // must challenge discovery too, rather than assuming every known qvo_ has read.
    await f.t.mutation(components.betterAuth.adapter.updateMany, {
      input: {
        model: 'oauthAccessToken',
        where: [{ field: 'clientId', value: c.request.clientId }],
        update: { scopes: ['offline_access'] },
      },
      paginationOpts: { numItems: 100, cursor: null },
    })
    for (const modern of [false, true]) {
      await insufficientScope(
        await request(
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/list',
            params: modern
              ? {
                  _meta: {
                    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
                    'io.modelcontextprotocol/clientInfo': { name: 'oauth-test', version: '1' },
                    'io.modelcontextprotocol/clientCapabilities': {},
                  },
                }
              : {},
          },
          modern ? { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/list' } : {},
        ),
        'qivo:read',
      )
    }
  })

  it('rejects scope expansion, keeping the connection, and preserves current project permissions', async () => {
    const f = await fixture('viewer')
    const c = await connect(f, READ)
    for (const scope of [WRITE, 'qivo:read qivo:write'])
      await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token, { scope }), [
        'invalid_scope',
      ])
    const renewed = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    expect(renewed.scope.split(' ').sort()).toEqual(READ.split(' ').sort())
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    const writeGrant = await connect(f, WRITE)
    const result = await toolResult(
      await mcp(f, writeGrant.access_token, 'create_task', {
        project: f.sub.id,
        title: 'Viewer write',
      }),
    )
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toMatch(/write|viewer/i)
    const hidden = await toolResult(
      await mcp(f, writeGrant.access_token, 'list_tasks', { project: f.hidden.id }),
    )
    expect(hidden.isError).toBe(true)
    expect(JSON.stringify(hidden.content)).toMatch(/not found|not visible/i)
  })
})

describe('OAuth consent and resource binding', () => {
  it('runs the public-client prelogin for the consent page in-process only', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    const oauthQuery = await consentPage(request)
    // The provider refuses this call unless allowPublicClientPrelogin is on.
    const context = await f.as.mutation(api.oauthConnections.getContext, {
      oauth_query: oauthQuery,
    })
    expect(context.resource).toBe(RESOURCE)
    // the unfinished authorization it stores has its client name's key
    const stored = await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())
    expect(stored.map((row) => [row.client_name, row.name_key, row.approved_at])).toEqual([
      ['Hermetic MCP client', 'hermetic mcp client', undefined],
    ])
    const response = await http(f.t, '/api/auth/oauth2/public-client-prelogin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: APP },
      body: JSON.stringify({ client_id: request.clientId, oauth_query: oauthQuery }),
    })
    expect(response.status).toBe(404)
  })

  it('defaults an omitted resource to the same canonical MCP grant throughout authorization and refresh', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    request.query.delete('resource')
    const oauthQuery = await consentPage(request)
    const context = await f.as.mutation(api.oauthConnections.getContext, {
      oauth_query: oauthQuery,
    })
    expect(context.resource).toBe(RESOURCE)
    const consentResult = await json(await consent(request, oauthQuery))
    const issued = await tokens(
      await tokenRequest(f.t, {
        grant_type: 'authorization_code',
        client_id: request.clientId,
        code: new URL(consentResult.url as string).searchParams.get('code')!,
        code_verifier: request.verifier,
        redirect_uri: REDIRECT,
      }),
    )
    const renewed = await tokens(
      await tokenRequest(f.t, {
        grant_type: 'refresh_token',
        client_id: request.clientId,
        refresh_token: issued.refresh_token,
      }),
    )
    const grants = await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())
    expect(grants).toHaveLength(1)
    expect(grants[0].resource).toBe(RESOURCE)
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    await oauthRefusal(
      await refresh(f, request.clientId, renewed.refresh_token, {
        resource: 'https://foreign.example.test/mcp',
      }),
      ['invalid_target', 'invalid_request', 'invalid_grant'],
    )
  })

  it('continues password login to signed consent using the real cross-domain cookie transport', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    const loginResult = await json(await authorize(request, false))
    const loginUrl = new URL(loginResult.url as string)
    expect(loginUrl.origin).toBe(APP)
    expect(loginUrl.searchParams.get('sig')).toBeTruthy()
    const response = await http(f.t, '/api/auth/sign-in/email', {
      ...body({
        email: f.profile.email,
        password: PASSWORD,
        callbackURL: `${loginResult.url}#verify`,
        oauth_query: loginUrl.search.slice(1),
      }),
      headers: { 'Content-Type': 'application/json', Origin: APP, 'better-auth-cookie': '' },
    })
    const result = await json(response)
    expect(response.status, JSON.stringify(result)).toBe(200)
    expect(result.redirect).toBe(true)
    const consentUrl = new URL(result.url as string)
    expect(consentUrl.origin).toBe(APP)
    expect(consentUrl.searchParams.get('sig')).toBeTruthy()
    const cookie = response.headers
      .get('set-better-auth-cookie')
      ?.match(/(?:^|,\s*)([^=;,]*session_token=[^;]+)/)?.[1]
    expect(cookie).toBeTruthy()
    f.cookie = cookie!
    await f.as.mutation(api.oauthConnections.getContext, {
      oauth_query: consentUrl.search.slice(1),
    })
    const approved = await json(await consent(request, consentUrl.search.slice(1)))
    const issued = await tokens(
      await exchange(request, new URL(approved.url as string).searchParams.get('code')!),
    )
    expect(await projectRows(await mcp(f, issued.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
  })

  it('rejects foreign or repeated resources before authorization parameters can be stripped by the provider', async () => {
    const f = await fixture()
    const clientId = await register(f)
    for (const resources of [
      ['https://foreign.example.test/mcp'],
      [RESOURCE, 'https://foreign.example.test/mcp'],
      [RESOURCE, RESOURCE],
    ]) {
      const request = await authorization(f, clientId)
      request.query.delete('resource')
      for (const resource of resources) request.query.append('resource', resource)
      await authorizationRefusal(await authorize(request), ['invalid_target', 'invalid_request'])
    }
    expect(await connectedApps(f.as)).toEqual([])
  })

  it('rejects substituted and duplicated resources during code exchange', async () => {
    const f = await fixture()
    const clientId = await register(f)
    for (const resources of [
      ['https://foreign.example.test/mcp'],
      [RESOURCE, 'https://foreign.example.test/mcp'],
      [RESOURCE, RESOURCE],
    ]) {
      const request = await authorization(f, clientId)
      const code = await codeFor(request)
      const values = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        code_verifier: request.verifier,
        redirect_uri: REDIRECT,
      })
      for (const resource of resources) values.append('resource', resource)
      await oauthRefusal(await tokenRequest(f.t, values.toString()), [
        'invalid_target',
        'invalid_request',
        'invalid_grant',
      ])
    }
  })

  it('rejects substituted and duplicated resources during refresh', async () => {
    const f = await fixture()
    for (const resources of [
      ['https://foreign.example.test/mcp'],
      [RESOURCE, 'https://foreign.example.test/mcp'],
      [RESOURCE, RESOURCE],
    ]) {
      const c = await connect(f)
      const values = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: c.request.clientId,
        refresh_token: c.refresh_token,
      })
      for (const resource of resources) values.append('resource', resource)
      await oauthRefusal(await tokenRequest(f.t, values.toString()), [
        'invalid_target',
        'invalid_request',
        'invalid_grant',
      ])
    }
  })

  it('refuses a client without its resource link, and every other resource for a linked one', async () => {
    const f = await fixture()
    // A second resource Better Auth knows, which no client is linked to.
    const OTHER = 'https://other.example.test/api'
    await runInAuth(f.t, (ctx) =>
      ctx.db.insert('oauthResource', { identifier: OTHER, name: 'Other service' }),
    )
    const linked = await connect(f)
    const clientId = linked.request.clientId
    const foreign = await authorization(f, clientId)
    foreign.query.set('resource', OTHER)
    await authorizationRefusal(await authorize(foreign), ['invalid_target', 'invalid_request'])
    const request = await authorization(f, clientId)
    const code = await codeFor(request)
    await oauthRefusal(await exchange(request, code, { resource: OTHER }), [
      'invalid_target',
      'invalid_request',
      'invalid_grant',
    ])
    await oauthRefusal(await refresh(f, clientId, linked.refresh_token, { resource: OTHER }), [
      'invalid_target',
      'invalid_request',
      'invalid_grant',
    ])
    // The refusals consumed nothing: the grant still renews for the MCP resource.
    const renewed = await tokens(await refresh(f, clientId, linked.refresh_token))
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    // Without its link, the same client may not authorize, exchange a code
    // or refresh for the MCP resource.
    const pending = await authorization(f, clientId)
    const pendingCode = await codeFor(pending)
    await unlink(f, clientId)
    await authorizationRefusal(await authorize(await authorization(f, clientId)), [
      'invalid_target',
    ])
    // Leaving out the resource means the MCP resource, so it is refused too.
    const omitted = await authorization(f, clientId)
    omitted.query.delete('resource')
    await authorizationRefusal(await authorize(omitted), ['invalid_target'])
    await oauthRefusal(await exchange(pending, pendingCode), ['invalid_target'])
    await oauthRefusal(await refresh(f, clientId, renewed.refresh_token), ['invalid_target'])
  })

  it('refuses an access token at once when its client loses the resource link', async () => {
    const f = await fixture()
    const linked = await connect(f)
    const clientId = linked.request.clientId
    expect(await projectRows(await mcp(f, linked.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    await unlink(f, clientId)
    await deniedAccess(f, linked.access_token)
    // a link to another resource does not stand in for the MCP one
    await runInAuth(f.t, (ctx) =>
      ctx.db.insert('oauthClientResource', {
        clientId,
        resourceId: 'https://other.example.test/api',
      }),
    )
    await deniedAccess(f, linked.access_token)
  })

  it.each([
    ['its client loses the resource link', 'link', 'Credential is no longer valid'],
    ['its client is disabled', 'disable', 'Credential is no longer valid'],
    ['its organization deletion begins', 'deletion', 'this organization is being deleted'],
  ] as const)(
    "stops a grant's webhook ownership, deliveries and events when %s",
    async (_, how, refusal) => {
      const f = await fixture()
      const c = await connect(f, READ)
      const grant = await f.t.query(internal.oauthAccess.lookupAccess, {
        tokenHash: await sha256hex(c.access_token.slice(4)),
        resource: RESOURCE,
      })
      const owner = {
        profile_id: grant!.profileId,
        credential_table: 'oauth_connections' as const,
        credential_id: grant!.connectionId,
        credential_row_id: grant!.connectionRowId,
      }
      await f.t.mutation(internal.webhooks.save, {
        owner,
        id: uuid(),
        name: 'task.updated',
        filters: {},
        url: 'https://receiver.example/events',
        encrypted_secret: 'encrypted-test-key',
      })
      const issue = await plantIssue(f.t, { org_id: f.org.id, project_id: f.sub.id })
      const retitle = async (title: string) => {
        await f.t.run(async (ctx) => {
          const before = (await ctx.db.get(issue._id))!
          await ctx.db.patch(issue._id, { title })
          const after = (await ctx.db.get(issue._id))!
          await notifyIssueUpdate(ctx, {
            before,
            after,
            actor: f.admin,
            now: new Date().toISOString(),
          })
        })
        await flushWebhookEvents(f.t)
      }
      const deliveries = () => f.t.run((ctx) => ctx.db.query('webhook_deliveries').collect())
      await retitle('Queued while linked')
      const [queued] = await deliveries()
      expect(queued?.status).toBe('pending')

      if (how === 'link') await unlink(f, c.request.clientId)
      else if (how === 'disable') await disable(f, c.request.clientId)
      else await beginDeletion(f)
      // subscribing and listing (eventOwner), delivery and each event's
      // fan-out (eventOwnerProfile) all refuse the grant, as /mcp does
      if (how !== 'deletion') await deniedAccess(f, c.access_token)
      const listed = await f.t.query(internal.webhooks.list, { owner }).then(
        () => 'listed',
        (error: unknown) => (error as { data?: { message?: string } }).data?.message,
      )
      const claimed = await f.t.mutation(internal.webhooks.claim, { id: queued.id })
      await retitle('Changed after that')
      expect({ listed, claimed, deliveries: (await deliveries()).map((d) => d.status) }).toEqual({
        listed: refusal,
        claimed: null,
        deliveries: ['failed'],
      })
    },
  )

  it('refuses a grant its organization deletion deleted with the deletion, on MCP and REST', async () => {
    const f = await fixture()
    const c = await connect(f, READ)
    await beginDeletion(f)
    await deleteGrants(f)
    const deleting = [403, { error: 'this organization is being deleted' }]
    const viaMcp = await mcp(f, c.access_token, 'list_projects')
    expect([viaMcp.status, await json(viaMcp)]).toEqual(deleting)
    const viaRest = await http(f.t, '/v1/webhooks', {
      headers: { Authorization: `Bearer ${c.access_token}` },
    })
    expect([viaRest.status, await json(viaRest)]).toEqual(deleting)
    // a token that never worked stays an invalid one
    await deniedAccess(f, `qvo_${'0'.repeat(40)}`)
  })

  it('says the deletion only to a grant nothing else stopped, before and after the deletion deletes it', async () => {
    const f = await fixture()
    const kept = await connect(f, READ)
    const second = await register(f, READ, 'Second MCP client')
    const disabled = await connect(f, READ, second)
    const deleting = [403, { error: 'this organization is being deleted' }]
    const answer = async (token: string) => {
      const response = await mcp(f, token, 'list_projects')
      return [response.status, await json(response)]
    }
    await beginDeletion(f)
    await disable(f, second)
    // the member was deactivated, which the deletion stops first; the
    // disabled client's grant stays an invalid one
    await f.t.run((ctx) => ctx.db.patch(f.profile._id, { active: false }))
    expect(await answer(kept.access_token)).toEqual(deleting)
    await deniedAccess(f, disabled.access_token)
    await deleteGrants(f)
    expect(await answer(kept.access_token)).toEqual(deleting)
    await deniedAccess(f, disabled.access_token)
    // the browser session that approved it ended, so the deleted grant's
    // token is invalid, as without the deletion
    expect((await signOut(f)).status).toBe(200)
    await deniedAccess(f, kept.access_token)
  })

  it('says the deletion to a grant it deleted between the lookup and the stamp', async () => {
    const f = await fixture()
    const c = await connect(f, READ)
    const again = await connect(f, READ)
    await beginDeletion(f)
    const handler = touchConnection as unknown as {
      _handler: (ctx: MutationCtx, args: { id: string }) => Promise<unknown>
    }
    const original = handler._handler
    // the deletion's step runs between the two, deleting the grant and
    // recording it, or the grant went unrecorded, as at a disconnect
    let record = true
    const stamp = vi.spyOn(handler, '_handler').mockImplementation(async (ctx, args) => {
      const row = await ctx.db
        .query('oauth_connections')
        .withIndex('by_uuid', (q) => q.eq('id', args.id))
        .unique()
      if (row) {
        await ctx.db.delete(row._id)
        if (record)
          await ctx.db.insert('removed_access', {
            org_id: row.org_id,
            kind: 'oauth_connections',
            key: row.id,
          })
      }
      return original(ctx, args)
    })
    try {
      const viaMcp = await mcp(f, c.access_token, 'list_projects')
      expect([viaMcp.status, await json(viaMcp)]).toEqual([
        403,
        { error: 'this organization is being deleted' },
      ])
      record = false
      const viaRest = await http(f.t, '/v1/webhooks', {
        headers: { Authorization: `Bearer ${again.access_token}` },
      })
      expect([viaRest.status, await json(viaRest)]).toEqual([
        401,
        { error: 'OAuth connection is invalid, expired or disconnected' },
      ])
    } finally {
      stamp.mockRestore()
    }
  })

  it('requires S256 PKCE and refuses signed consent query tampering and scope expansion', async () => {
    const f = await fixture()
    const clientId = await register(f)
    const missing = await authorization(f, clientId)
    missing.query.delete('code_challenge')
    missing.query.delete('code_challenge_method')
    await authorizationRefusal(await authorize(missing), ['invalid_request'])
    const plain = await authorization(f, clientId)
    plain.query.set('code_challenge_method', 'plain')
    const plainResponse = await authorize(plain)
    expect(plainResponse.status).toBe(400)
    expect(await plainResponse.text()).toMatch(/S256|invalid_request|validation/i)

    const request = await authorization(f, clientId, READ)
    const oauthQuery = await consentPage(request)
    const tampered = new URLSearchParams(oauthQuery)
    tampered.set('scope', WRITE)
    await oauthRefusal(await consent(request, tampered.toString()), [
      'invalid_signature',
      'invalid_request',
    ])
    await oauthRefusal(await consent(request, oauthQuery, true, WRITE), [
      'invalid_request',
      'invalid_scope',
    ])
    const denied = await consent(request, oauthQuery, false)
    await authorizationRefusal(denied, ['access_denied'])
    expect(await connectedApps(f.as)).toEqual([])
  })

  it('lists a connected app only once the app has collected its access', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    const code = await codeFor(request)
    expect(await connectedApps(f.as)).toEqual([])
    await tokens(await exchange(request, code))
    expect(await connectedApps(f.as)).toHaveLength(1)
  })

  it('lists a connection on API access only once its app has collected its access, and an admin revoke of an earlier one finds nothing', async () => {
    const f = await fixture()
    const admin = f.t.withIdentity({ subject: f.admin.auth_user_id! })
    const listed = async () => {
      const page = await admin.query(api.apiAccess.page, {
        org_id: f.org.id,
        kind: 'oauth_connections',
        state: 'all',
      })
      if (page.state !== 'ready') throw new Error(`API access answered ${page.state}`)
      return page.rows.map((row) => row.id)
    }
    await codeFor(await authorization(f, await register(f)))
    const [approved] = await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())
    expect(approved.approved_at).toBeDefined()
    expect(await listed()).toEqual([])
    await expectRefusal(
      admin.mutation(api.apiAccess.revoke, {
        org_id: f.org.id,
        table: 'oauth_connections',
        id: approved.id,
      }),
      'not_found',
      /^credential not found$/,
    )
    const c = await connect(f)
    expect(await listed()).toEqual([await connectionOf(f, c.access_token)])
  })

  it('stores a connection request that runs out at most 10 minutes after it starts, whatever end the request names', async () => {
    const f = await fixture()
    const clientId = await register(f)
    const far = String(Math.floor(Date.now() / 1000) + 365 * 86_400)
    for (const exp of [far, 'soon']) {
      // without prompt=consent the provider stores the connection at the
      // authorization, from the client's own request
      const request = await authorization(f, clientId)
      request.query.delete('prompt')
      request.query.set('exp', exp)
      const before = Date.now()
      await consentPage(request)
      const after = Date.now()
      const rows = await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())
      const end = Date.parse(rows[rows.length - 1].authorization_expires_at)
      expect(end, exp).toBeGreaterThanOrEqual(before + 10 * 60_000)
      expect(end, exp).toBeLessThanOrEqual(after + 10 * 60_000)
    }
  })

  it('refuses bad code verifiers, client substitutions, redirect substitutions and consumed codes', async () => {
    const f = await fixture()
    const clientId = await register(f)
    const otherClient = await register(f)
    const changes: Record<string, string>[] = [
      { code_verifier: 'incorrect-verifier-with-enough-characters-1234567890' },
      { client_id: otherClient },
      { redirect_uri: 'https://foreign.example.test/callback' },
    ]
    for (const change of changes) {
      const request = await authorization(f, clientId)
      const code = await codeFor(request)
      await oauthRefusal(await exchange(request, code, change), [
        'invalid_grant',
        'invalid_request',
        'invalid_client',
      ])
      // A refused exchange by the code's own client revokes the connection,
      // so the corrected request is refused too (docs/mcp.md).
      if (!change.client_id) await oauthRefusal(await exchange(request, code), ['invalid_grant'])
    }
    const request = await authorization(f, clientId)
    const code = await codeFor(request)
    const issued = await tokens(await exchange(request, code))
    const id = await connectionOf(f, issued.access_token)
    await oauthRefusal(await exchange(request, code), ['invalid_grant'])
    // A consumed code presented again ends its connection at once: the grace
    // period is for refresh tokens only.
    const ended = await f.t.run((ctx) =>
      ctx.db
        .query('oauth_connections')
        .withIndex('by_uuid', (q) => q.eq('id', id))
        .unique(),
    )
    expect(ended?.revocation_reason).toBe('credential_replay')
  })

  it('keeps same-client tabs and home-organization grants independent', async () => {
    const f = await fixture()
    await plantSeat(f.t, {
      org_id: f.otherOrg.id,
      auth_user_id: f.userId,
      org_role: 'guest',
      email: f.profile.email,
    })
    const clientId = await register(f)
    const first = await authorization(f, clientId)
    const second = await authorization(f, clientId)
    const firstQuery = await consentPage(first)
    const secondQuery = await consentPage(second)
    const context = await f.as.mutation(api.oauthConnections.getContext, {
      oauth_query: firstQuery,
    })
    expect(context.profileId).toBe(f.profile.id)
    expect(context.orgId).toBe(f.org.id)
    expect(context.resource).toBe(RESOURCE)
    await f.as.mutation(api.oauthConnections.getContext, { oauth_query: secondQuery })
    // Approve in reverse order, the ordering that exposes "latest pending
    // connection for this user/client" lookups instead of transaction binding.
    const secondResult = await json(await consent(second, secondQuery))
    const firstResult = await json(await consent(first, firstQuery))
    const secondTokens = await tokens(
      await exchange(second, new URL(secondResult.url as string).searchParams.get('code')!),
    )
    const firstTokens = await tokens(
      await exchange(first, new URL(firstResult.url as string).searchParams.get('code')!),
    )
    const connections = await connectedApps(f.as)
    expect(connections).toHaveLength(2)
    expect(new Set(connections.map((connection) => connection.id)).size).toBe(2)
    expect(
      connections.every(
        (connection) => connection.profileId === f.profile.id && connection.orgId === f.org.id,
      ),
    ).toBe(true)
    for (const token of [firstTokens.access_token, secondTokens.access_token]) {
      const projects = await projectRows(await mcp(f, token, 'list_projects'))
      expect(projects.some((project) => project.id === f.otherProject.id)).toBe(false)
    }
  })
})

const storedConnection = (f: Fx, id: string) =>
  f.t.run((ctx) =>
    ctx.db
      .query('oauth_connections')
      .withIndex('by_uuid', (q) => q.eq('id', id))
      .unique(),
  )

describe('OAuth personal agent approval', () => {
  async function open(f: Fx, clientId?: string) {
    const request = await authorization(f, clientId ?? (await register(f)))
    const oauthQuery = await consentPage(request)
    const context = () =>
      f.as.mutation(api.oauthConnections.getContext, { oauth_query: oauthQuery })
    const { profileId, orgId } = await context()
    const decide = (choice: Json | string, accept = true) =>
      consent(
        request,
        oauthQuery,
        accept,
        READ,
        typeof choice === 'string'
          ? choice
          : encodeURIComponent(JSON.stringify({ profileId, orgId, ...choice })),
      )
    const approve = async (choice: Json) => {
      const response = await decide(choice)
      const result = await json(response)
      expect(response.status, JSON.stringify(result)).toBe(200)
      const code = new URL(result.url as string).searchParams.get('code')
      if (!code) throw new Error('Approval returned no authorization code')
      return code
    }
    return { request, oauthQuery, context, decide, approve }
  }

  it('offers only active agents of the displayed owner and rechecks eligibility at approval', async () => {
    const f = await fixture()
    const org_id = f.org.id
    const own = await f.as.mutation(api.personalAgents.create, { org_id, name: 'Proofreader' })
    const retired = await f.as.mutation(api.personalAgents.create, { org_id, name: 'Translator' })
    await f.as.mutation(api.personalAgents.retire, { org_id, agent_id: retired })
    const another = await f.t
      .withIdentity({ subject: f.admin.auth_user_id! })
      .mutation(api.personalAgents.create, { org_id, name: 'Planner' })
    const page = await open(f)
    expect(await page.context()).toMatchObject({
      personalAgents: [{ id: own, name: 'Proofreader' }],
      canCreatePersonalAgent: true,
    })
    for (const [agentId, name] of [
      [retired, 'Translator'],
      [another, 'Planner'],
      [f.agent.id, f.agent.name],
    ]) {
      const refusal = await json(await page.decide({ kind: 'agent', agentId, name }))
      expect(refusal).toMatchObject({
        error: 'access_denied',
        error_description: expect.stringMatching(/choose/i),
      })
    }
    await f.t.run((ctx) => ctx.db.patch(f.profile._id, { org_role: 'viewer' }))
    expect((await page.context()).personalAgents).toBeUndefined()
    await oauthRefusal(await page.decide({ kind: 'agent', agentId: own, name: 'Proofreader' }), [
      'access_denied',
    ])
    await oauthRefusal(await page.decide({ kind: 'create', name: 'Reviewer' }), ['access_denied'])
    await tokens(await exchange(page.request, await page.approve({ kind: 'me' })))
  })

  it('requires the displayed agent name on approval and retries after a rename', async () => {
    const f = await fixture()
    const org_id = f.org.id
    const agentId = await f.as.mutation(api.personalAgents.create, { org_id, name: 'Editor' })
    const page = await open(f)
    const choice = { kind: 'agent', agentId, name: 'Editor' }
    await f.as.mutation(api.personalAgents.rename, { org_id, agent_id: agentId, name: 'EDITOR' })
    const stale = async () => {
      const response = await page.decide(choice)
      expect(response.status).toBe(403)
      expect(await json(response)).toMatchObject({
        error: 'access_denied',
        error_description: expect.stringMatching(/reload.*check.*name/i),
      })
    }
    await stale()
    await oauthRefusal(await page.decide({ kind: 'agent', agentId }), ['access_denied'])
    expect((await page.context()).personalAgents).toEqual([{ id: agentId, name: 'EDITOR' }])
    await page.approve({ ...choice, name: 'EDITOR' })
    await stale()
  })

  it('refuses to reopen or approve a connection once organization deletion begins', async () => {
    const f = await fixture()
    const page = await open(f)
    await beginDeletion(f)
    await expectRefusal(page.context(), 'bad_request', /organization is no longer available/)
    for (const response of [
      await page.decide({ kind: 'me' }),
      await consent(page.request, page.oauthQuery),
    ]) {
      expect(response.status).toBe(403)
      expect(await json(response)).toMatchObject({
        error: 'access_denied',
        error_description: ORGANIZATION_GONE,
      })
    }
    const [row] = await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())
    expect(row.approved_at).toBeUndefined()
  })

  const addGuestSeat = (f: Fx) =>
    plantSeat(f.t, {
      org_id: f.otherOrg.id,
      auth_user_id: f.userId,
      org_role: 'guest',
      email: f.profile.email,
    })

  async function requireGoogle(f: Fx) {
    return f.t.run((ctx) =>
      ctx.db.insert('sign_in_domains', {
        org_id: f.org.id,
        domain: 'testbed.test',
        requirement: { method: 'google', company: 'testbed.test' },
        version: uuid(),
      }),
    )
  }

  async function attestGoogle(f: Fx) {
    const accountId = uuid()
    const account = { userId: f.userId, providerId: 'google' as const, accountId }
    await runInAuth(f.t, (ctx) =>
      ctx.db.insert('account', { ...account, createdAt: Date.now(), updatedAt: Date.now() }),
    )
    await f.t.mutation(components.betterAuth.sessions.attestWorkIdentity, {
      ...account,
      sessionId: f.sessionId,
      company: 'testbed.test',
    })
  }

  it('requires work sign-in for the home organization even with a guest seat elsewhere', async () => {
    const f = await fixture()
    await addGuestSeat(f)
    await requireGoogle(f)
    const request = await authorization(f, await register(f))
    request.query.delete('prompt')
    const oauth_query = await consentPage(request)
    await expectRefusal(
      f.as.mutation(api.oauthConnections.getContext, { oauth_query }),
      'forbidden',
      /Google/,
    )
    expect(await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())).toEqual([])
    await attestGoogle(f)
    const issued = await connect(f)
    expect(await storedConnection(f, await connectionOf(f, issued.access_token))).toMatchObject({
      org_id: f.org.id,
      profile_id: f.profile.id,
    })
  })

  it('rechecks work sign-in when approving an open authorization with or without a choice', async () => {
    const f = await fixture()
    const page = await open(f)
    await requireGoogle(f)
    await oauthRefusal(await page.decide({ kind: 'create', name: 'Research' }), ['access_denied'])
    await oauthRefusal(await consent(page.request, page.oauthQuery), ['access_denied'])
    await attestGoogle(f)
    expect((await page.context()).personalAgents).toEqual([])
    const code = await page.approve({ kind: 'create', name: 'Research' })
    await tokens(await exchange(page.request, code))
    expect(await connectedApps(f.as)).toMatchObject([{ personalAgent: { name: 'Research' } }])
  })

  it('requires work sign-in to list or remove a restricted connected app', async () => {
    const f = await fixture()
    const page = await open(f)
    const code = await page.approve({ kind: 'create', name: 'Research' })
    await tokens(await exchange(page.request, code))
    const [app] = await connectedApps(f.as)
    await requireGoogle(f)
    expect(await connectedApps(f.as)).toEqual([])
    await expectRefusal(f.as.mutation(api.oauthConnections.revoke, { id: app.id }), 'not_found')
    await attestGoogle(f)
    expect(await connectedApps(f.as)).toMatchObject([{ id: app.id }])
    await f.as.mutation(api.oauthConnections.revoke, { id: app.id })
    expect(await connectedApps(f.as)).toEqual([])
  })

  it('ends access, renewals and unused approvals when work sign-in changes, even after removal', async () => {
    const f = await fixture()
    const first = await connect(f, READ)
    const clientId = first.request.clientId
    const next = await tokens(await refresh(f, clientId, first.refresh_token))
    const pending = await open(f, clientId)
    const choice = { kind: 'create', name: 'Research' }
    const code = await pending.approve(choice)
    const policy = await requireGoogle(f)
    await deniedAccess(f, next.access_token)
    await oauthRefusal(await refresh(f, clientId, first.refresh_token), ['invalid_grant'])
    await oauthRefusal(await refresh(f, clientId, next.refresh_token), ['invalid_grant'])
    await oauthRefusal(await exchange(pending.request, code), ['invalid_grant'])
    await attestGoogle(f)
    await oauthRefusal(await pending.decide(choice), ['access_denied'])
    expect(await connectedApps(f.as)).toMatchObject([{ signInChanged: true }])
    const replacement = await connect(f, READ, clientId)
    await f.t.run((ctx) => ctx.db.patch(policy, { requirement: undefined }))
    await deniedAccess(f, next.access_token)
    const renewed = await tokens(await refresh(f, clientId, replacement.refresh_token))
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    await f.t.run((ctx) => ctx.db.patch(policy, { version: uuid() }))
    await deniedAccess(f, renewed.access_token)
  })

  it('refuses to reopen a consent page during and after deletion of its organization', async () => {
    const f = await fixture()
    const guest = await addGuestSeat(f)
    const page = await open(f)
    const removal = await beginDeletion(f)
    await deleteGrants(f)
    expect(await f.t.run((ctx) => ctx.db.get(f.profile._id))).toMatchObject({ active: true })
    await expectRefusal(page.context(), 'bad_request', /organization is no longer available/)
    await oauthRefusal(await consent(page.request, page.oauthQuery), ['access_denied'])
    await oauthRefusal(await page.decide({ kind: 'me' }), ['access_denied'])
    const seatRemoved = async () => (await f.t.run((ctx) => ctx.db.get(f.profile._id))) === null
    await advanceDeletion(f, seatRemoved)
    await oauthRefusal(await consent(page.request, page.oauthQuery), ['access_denied'])
    await advanceDeletion(f, async () => (await f.t.run((ctx) => ctx.db.get(removal))) === null)
    await expectRefusal(page.context(), 'bad_request', /organization is no longer available/)
    await oauthRefusal(await consent(page.request, page.oauthQuery), ['access_denied'])
    expect(await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())).toEqual([])
    const fresh = await connect(f, READ, page.request.clientId)
    expect(await storedConnection(f, await connectionOf(f, fresh.access_token))).toMatchObject({
      profile_id: guest.id,
      org_id: guest.org_id,
    })
  })

  it('refuses a newly signed page for a request that already ran out', async () => {
    const f = await fixture()
    const page = await open(f)
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 11 * 60_000)
      const oauth_query = await consentPage(page.request)
      await expectRefusal(
        f.as.mutation(api.oauthConnections.getContext, { oauth_query }),
        'bad_request',
        /invalid or expired/,
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a later signed page cancelled through its lifetime and then forgets the request hash', async () => {
    const f = await fixture()
    await addGuestSeat(f)
    vi.useFakeTimers()
    try {
      await connect(f)
      vi.advanceTimersByTime(2 * 60 * 60_000)
      const page = await open(f)
      vi.advanceTimersByTime(9 * 60_000)
      const oauth_query = await consentPage(page.request)
      const context = () => f.as.mutation(api.oauthConnections.getContext, { oauth_query })
      expect(await context()).toMatchObject({ orgId: f.org.id })
      vi.advanceTimersByTime(2 * 60_000)
      await beginDeletion(f)
      await deleteGrants(f)
      vi.advanceTimersByTime(7 * 60_000)
      await f.t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0))
      await expectRefusal(context(), 'bad_request', /organization is no longer available/)
      await oauthRefusal(await consent(page.request, oauth_query), ['access_denied'])
      const cancelled = () => f.t.run((ctx) => ctx.db.query('oauth_cancelled_requests').collect())
      expect(await cancelled()).toEqual([
        {
          _id: expect.any(String),
          _creationTime: expect.any(Number),
          authorization_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
      ])
      vi.advanceTimersByTime(43 * 60_000)
      await f.t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0))
      expect(await cancelled()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses to restart a request without a prompt after profile removal, even past the client expiry', async () => {
    const f = await fixture()
    const guest = await addGuestSeat(f)
    const request = await authorization(f, await register(f))
    request.query.delete('prompt')
    vi.useFakeTimers()
    try {
      request.query.set('exp', String(Math.floor(Date.now() / 1000) + 30))
      const oauth_query = await consentPage(request)
      const context = () => f.as.mutation(api.oauthConnections.getContext, { oauth_query })
      expect(await context()).toMatchObject({ orgId: f.org.id })
      vi.advanceTimersByTime(60_000)
      await expectRefusal(context(), 'bad_request', /invalid or expired/)
      expect(await json(await consent(request, oauth_query))).toMatchObject({
        error: 'invalid_grant',
        error_description:
          'This connection request is invalid or expired. Reconnect from your app.',
      })
      await f.t
        .withIdentity({ subject: f.admin.auth_user_id! })
        .mutation(api.profiles.remove, { org_id: f.org.id, id: f.profile.id })
      await f.t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0))
      expect(await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())).toEqual([])
      request.query.delete('exp')
      await authorizationRefusal(await authorize(request), ['access_denied'])
      await expectRefusal(context(), 'bad_request', /organization is no longer available/)
      await oauthRefusal(await consent(request, oauth_query), ['access_denied'])
      const fresh = await authorization(f, request.clientId)
      fresh.query.delete('prompt')
      const issued = await tokens(await exchange(fresh, await codeFor(fresh)))
      expect(await storedConnection(f, await connectionOf(f, issued.access_token))).toMatchObject({
        profile_id: guest.id,
        org_id: guest.org_id,
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers the remaining guest seat for a fresh request while the home organization is deleting', async () => {
    const f = await fixture()
    const guest = await addGuestSeat(f)
    const request = await authorization(f, await register(f))
    request.query.delete('prompt')
    await beginDeletion(f)
    const oauth_query = await consentPage(request)
    const context = await f.as.mutation(api.oauthConnections.getContext, { oauth_query })
    expect(context).toMatchObject({ profileId: guest.id, orgId: guest.org_id })
    expect(context.personalAgents).toBeUndefined()
    const choice = { kind: 'me', profileId: guest.id, orgId: guest.org_id }
    const approval = await consent(
      request,
      oauth_query,
      true,
      READ,
      encodeURIComponent(JSON.stringify(choice)),
    )
    const code = new URL((await json(approval)).url as string).searchParams.get('code')!
    const issued = await tokens(await exchange(request, code))
    expect(await storedConnection(f, await connectionOf(f, issued.access_token))).toMatchObject({
      profile_id: guest.id,
      org_id: guest.org_id,
    })
  })

  it('refuses a new authorization without a consent prompt during deletion', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    request.query.delete('prompt')
    await beginDeletion(f)
    await authorizationRefusal(await authorize(request), ['access_denied'])
    expect(await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())).toEqual([])
  })

  it('refuses to register a code if deletion starts after approval', async () => {
    const f = await fixture()
    const page = await open(f)
    await page.approve({ kind: 'me' })
    const [row] = await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())
    await beginDeletion(f)
    expect(
      await f.t.mutation(internal.oauthConnections.registerCode, {
        id: row.id,
        credentialHash: await sha256hex(uuid()),
      }),
    ).toBe(false)
  })

  it('stops code exchange, renewal and renewal retries when organization deletion begins', async () => {
    const f = await fixture()
    const first = await connect(f, READ)
    const clientId = first.request.clientId
    const next = await tokens(await refresh(f, clientId, first.refresh_token))
    const pending = await authorization(f, clientId, READ)
    const code = await codeFor(pending)
    await beginDeletion(f)
    await oauthRefusal(await exchange(pending, code), ['invalid_grant'])
    await oauthRefusal(await refresh(f, clientId, first.refresh_token), ['invalid_grant'])
    await oauthRefusal(await refresh(f, clientId, next.refresh_token), ['invalid_grant'])
  })

  it('creates only on approval, without a key, and keeps one agent across retries and competing tabs', async () => {
    const f = await fixture()
    const org_id = f.org.id
    const agents = async () => (await f.as.query(api.personalAgents.list, { org_id })).agents
    const choice = { kind: 'create', name: '  Café   editor ' }
    const cancelled = await open(f)
    await authorizationRefusal(await cancelled.decide(choice, false), ['access_denied'])
    expect(await agents()).toEqual([])
    const page = await open(f, cancelled.request.clientId)
    await page.approve(choice)
    const code = await page.approve(choice)
    const created = await agents()
    expect(created).toMatchObject([{ name: 'Café editor', keys: [] }])
    await oauthRefusal(await page.decide({ kind: 'create', name: 'Other' }), ['access_denied'])
    await oauthRefusal(await page.decide({ kind: 'me' }), ['access_denied'])
    await oauthRefusal(await consent(page.request, page.oauthQuery, true, READ), ['access_denied'])
    const issued = await tokens(await exchange(page.request, code))
    expect(issued.scope).toBe(READ)
    const renewed = await tokens(await refresh(f, page.request.clientId, issued.refresh_token))
    expect(await storedConnection(f, await connectionOf(f, renewed.access_token))).toMatchObject({
      personal_agent_id: created[0].id,
      profile_id: f.user.id,
      auth_user_id: f.userId,
    })
    expect(await agents()).toEqual(created)
  })

  it('refuses a stale account, organization or malformed choice instead of approving as the person', async () => {
    const f = await fixture()
    const page = await open(f)
    for (const choice of [
      '%',
      { kind: 'agent' },
      { kind: 'me', agentId: f.agent.id },
      { kind: 'me', profileId: f.admin.id },
      { kind: 'create', name: 'Writer', orgId: f.otherOrg.id },
    ]) {
      await oauthRefusal(await page.decide(choice), ['access_denied'])
    }
    await page.approve({ kind: 'me' })
    await oauthRefusal(await page.decide({ kind: 'create', name: 'Writer' }), ['access_denied'])
    expect((await f.as.query(api.personalAgents.list, { org_id: f.org.id })).agents).toEqual([])
  })

  it('uses no slot if the app loses access while its consent page is open', async () => {
    const f = await fixture()
    const page = await open(f)
    await disable(f, page.request.clientId)
    const response = await page.decide({ kind: 'create', name: 'Planner' })
    expect((await f.as.query(api.personalAgents.list, { org_id: f.org.id })).agents).toEqual([])
    await oauthRefusal(response, ['access_denied'])
  })

  it('explains duplicate names, read-only access and the three-agent limit without consuming approval', async () => {
    const f = await fixture()
    const org_id = f.org.id
    const add = (name: string) => f.as.mutation(api.personalAgents.create, { org_id, name })
    const agentId = await add('Editor')
    const page = await open(f)
    const refused = async (name: string, reason: RegExp) => {
      const response = await page.decide({ kind: 'create', name })
      expect(await json(response)).toMatchObject({
        error: 'access_denied',
        error_description: expect.stringMatching(reason),
      })
    }
    await refused('EDITOR', /name/i)
    vi.stubEnv('BILLING_ENABLED', 'true')
    try {
      expect((await page.context()).canCreatePersonalAgent).toBe(false)
      await refused('Writer', /read-only/)
    } finally {
      vi.unstubAllEnvs()
    }
    const otherId = await add('Writer')
    await add('Reviewer')
    expect((await page.context()).canCreatePersonalAgent).toBe(false)
    vi.stubEnv('BILLING_ENABLED', 'true')
    try {
      expect(await page.context()).toMatchObject({
        organizationReadOnly: true,
        canCreatePersonalAgent: false,
      })
    } finally {
      vi.unstubAllEnvs()
    }
    await refused('Planner', /3 personal agents/)
    const code = await page.approve({ kind: 'agent', agentId, name: 'Editor' })
    await oauthRefusal(await page.decide({ kind: 'agent', agentId: otherId, name: 'Writer' }), [
      'access_denied',
    ])
    await refused('Editor', /already approved/)
    const issued = await tokens(await exchange(page.request, code))
    expect(await storedConnection(f, await connectionOf(f, issued.access_token))).toMatchObject({
      profile_id: f.user.id,
      personal_agent_id: agentId,
    })
  })

  it('checks the owner at code exchange and the original agent at renewal and grace retries', async () => {
    const f = await fixture()
    const org_id = f.org.id
    const add = () => f.as.mutation(api.personalAgents.create, { org_id, name: 'Writer' })
    const agentId = await add()
    const choice = { kind: 'agent', agentId, name: 'Writer' }
    const first = await open(f)
    const clientId = first.request.clientId
    const issued = await tokens(await exchange(first.request, await first.approve(choice)))
    const next = await tokens(await refresh(f, clientId, issued.refresh_token))
    const second = await open(f, clientId)
    const code = await second.approve(choice)
    await f.t.run((ctx) => ctx.db.patch(f.user._id, { org_role: 'viewer' }))
    await oauthRefusal(await exchange(second.request, code), ['invalid_grant'])
    await f.t.run((ctx) => ctx.db.patch(f.user._id, { org_role: 'user' }))
    await f.as.mutation(api.personalAgents.retire, { org_id, agent_id: agentId })
    await add()
    await oauthRefusal(await refresh(f, clientId, issued.refresh_token), ['invalid_grant'])
    await oauthRefusal(await refresh(f, clientId, next.refresh_token), ['invalid_grant'])
  })
})

describe('OAuth client names and request bodies', () => {
  it('cuts a long registered name to 80 characters on the consent screen and in stored connections', async () => {
    const f = await fixture()
    const clientId = await register(f, WRITE, `  Spoof\n\n${'x'.repeat(5_000)}  `)
    const cut = `Spoof ${'x'.repeat(NAME_MAX - 6)}…`
    expect(cut).toHaveLength(NAME_MAX + 1)
    // the consent page reads the context first, which stores the connection
    const request = await authorization(f, clientId)
    const oauthQuery = await consentPage(request)
    const context = await f.as.mutation(api.oauthConnections.getContext, {
      oauth_query: oauthQuery,
    })
    expect(context.clientName).toBe(cut)
    const approved = await json(await consent(request, oauthQuery))
    await tokens(await exchange(request, new URL(approved.url as string).searchParams.get('code')!))
    const withoutPrompt = await authorization(f, clientId)
    withoutPrompt.query.delete('prompt')
    await tokens(await exchange(withoutPrompt, await codeFor(withoutPrompt)))
    const connections = await connectedApps(f.as)
    expect(connections.map((connection) => connection.clientName)).toEqual([cut, cut])
  })

  it('answers 413 to an OAuth MCP body over 1 MiB, after authentication', async () => {
    const f = await fixture()
    const c = await connect(f)
    const call = (token: string) =>
      http(f.t, '/mcp', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: `{"jsonrpc":"2.0","id":1,"method":"tools/list"}${' '.repeat(BODY_MAX_BYTES)}`,
      })
    const over = await call(c.access_token)
    expect(over.status).toBe(413)
    expect(await json(over)).toEqual({
      jsonrpc: '2.0',
      error: { code: -32600, message: `Bad Request: ${LIMITS.requestBody.refusal}` },
      id: null,
    })
    expect((await call('qvo_unknown')).status).toBe(401)
  })
})

describe('OAuth organization selection', () => {
  it('refuses consent for a person in no organization, naming why and what to do, and stores nothing', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    const oauthQuery = await consentPage(request)
    // the person's only seat goes away before they approve
    await f.t.run((ctx) => ctx.db.patch(f.profile._id, { active: false }))
    const response = await consent(request, oauthQuery)
    const result = await json(response)
    expect(response.status, JSON.stringify(result)).toBe(403)
    expect(result.error).toBe('access_denied')
    expect(result.error_description).toBe(NO_ORGANIZATION)
    expect(result.url).toBeUndefined()
    expect(await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())).toEqual([])
    // the connect page says the same before the person can approve
    await expectRefusal(
      f.as.mutation(api.oauthConnections.getContext, { oauth_query: oauthQuery }),
      'forbidden',
      /belongs to no organization yet\. Create an organization or accept an invitation/,
    )
  })

  it('sends a login in no organization to the connect page, which says why, and stores nothing', async () => {
    const f = await fixture()
    // most apps ask without prompt=consent, so the provider asks for the
    // connection's reference before it looks for an earlier consent
    const request = await authorization(f, await register(f))
    request.query.delete('prompt')
    await f.t.run((ctx) => ctx.db.patch(f.profile._id, { active: false }))
    const loginUrl = new URL((await json(await authorize(request, false))).url as string)
    // a password sign-in on the connect page resumes the authorization
    const response = await http(f.t, '/api/auth/sign-in/email', {
      ...body({
        email: f.profile.email,
        password: PASSWORD,
        oauth_query: loginUrl.search.slice(1),
      }),
      headers: { 'Content-Type': 'application/json', Origin: APP, 'better-auth-cookie': '' },
    })
    const result = await json(response)
    expect(response.status, JSON.stringify(result)).toBe(200)
    expect(result.redirect).toBe(true)
    // so does an app that asks while the login is signed in
    const oauthQuery = await consentPage(request)
    for (const url of [result.url as string, `${APP}/?${oauthQuery}`]) {
      expect(new URL(url).origin).toBe(APP)
      await expectRefusal(
        f.as.mutation(api.oauthConnections.getContext, {
          oauth_query: new URL(url).search.slice(1),
        }),
        'forbidden',
        /belongs to no organization yet\. Create an organization or accept an invitation/,
      )
    }
    const refused = await consent(request, oauthQuery)
    expect(refused.status).toBe(403)
    expect(await json(refused)).toMatchObject({
      error: 'access_denied',
      error_description: NO_ORGANIZATION,
    })
    expect(await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())).toEqual([])
  })

  it('refuses consent once the seat the connect page showed has left, and issues no code', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    const oauthQuery = await consentPage(request)
    // the connect page stores the connection for the seat it shows
    await f.as.mutation(api.oauthConnections.getContext, { oauth_query: oauthQuery })
    await f.t.run((ctx) => ctx.db.patch(f.profile._id, { active: false }))
    const response = await consent(request, oauthQuery)
    const result = await json(response)
    expect(response.status, JSON.stringify(result)).toBe(403)
    expect(result).toMatchObject({ error: 'access_denied', error_description: ORGANIZATION_GONE })
    expect(result.url).toBeUndefined()
    const [row] = await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())
    expect(row.approved_at).toBeUndefined()
    expect(await f.t.run((ctx) => ctx.db.query('oauth_credential_uses').collect())).toEqual([])
  })

  it('names a web address by its origin and an app link by its link type, never its host', async () => {
    const f = await fixture()
    for (const [redirect, place] of [
      ['https://client.example.test/oauth/callback', 'https://client.example.test'],
      ['claude://claude.ai/mcp-auth-callback/sdk', 'an app on this device (claude://)'],
      ['com.example.app:/callback', 'an app on this device (com.example.app:)'],
    ]) {
      const request = await authorization(
        f,
        await register(f, WRITE, redirect, redirect),
        WRITE,
        redirect,
      )
      const context = await f.as.mutation(api.oauthConnections.getContext, {
        oauth_query: await consentPage(request),
      })
      expect(context.redirectOrigin, redirect).toBe(place)
    }
  })

  it('keeps the displayed organization fixed if the home profile changes before approval', async () => {
    const f = await fixture()
    const guest = await plantSeat(f.t, {
      org_id: f.otherOrg.id,
      auth_user_id: f.userId,
      org_role: 'guest',
      email: f.profile.email,
    })
    const request = await authorization(f, await register(f))
    const oauthQuery = await consentPage(request)
    const original = await f.as.mutation(api.oauthConnections.getContext, {
      oauth_query: oauthQuery,
    })
    expect(original.orgId).toBe(f.org.id)
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.profile._id, { org_role: 'guest' })
      await ctx.db.patch(guest._id, { org_role: 'user' })
    })
    const displayed = await f.as.mutation(api.oauthConnections.getContext, {
      oauth_query: oauthQuery,
    })
    expect(displayed.orgId).toBe(original.orgId)
    const approved = await json(await consent(request, oauthQuery))
    await tokens(await exchange(request, new URL(approved.url as string).searchParams.get('code')!))
    const connections = await connectedApps(f.as)
    expect(connections).toHaveLength(1)
    expect(connections[0].orgId).toBe(f.org.id)
    expect(connections[0].profileId).toBe(f.profile.id)
  })
})

describe('OAuth renewal, which only ends with the connection', () => {
  /** Renews `rounds` times from `token`, each round with the refresh token
   * the round before issued, and lists projects with each access token.
   * Answers the last round's tokens. */
  async function renewals(
    f: Fx,
    clientId: string,
    token: string,
    rounds: number,
    overrides: Record<string, string> = {},
  ) {
    let last: Tokens | undefined
    for (let round = 0; round < rounds; round += 1) {
      last = await tokens(await refresh(f, clientId, last?.refresh_token ?? token, overrides))
      expect(await projectRows(await mcp(f, last.access_token, 'list_projects'))).toBeInstanceOf(
        Array,
      )
    }
    return last!
  }
  const sorted = (scope: string) => scope.split(' ').sort()

  it.each([
    {
      client: 'a client that requests reading and changes',
      requested: 'qivo:read qivo:write',
      stored: undefined,
      granted: WRITE,
    },
    {
      // Better Auth 1.6 stored the scopes a registration named, where 1.7
      // stores every scope Qivo offers.
      client: 'a client registered with reading and changes only',
      requested: 'qivo:read qivo:write',
      stored: ['qivo:read', 'qivo:write'],
      granted: WRITE,
    },
    {
      client: 'a client that requests reading',
      requested: 'qivo:read',
      stored: undefined,
      granted: READ,
    },
  ])(
    'gives $client without offline_access renewal that lasts round after round past sign-out',
    async ({ requested, stored, granted }) => {
      const f = await fixture()
      const clientId = await register(f, requested)
      if (stored)
        await runInAuth(f.t, async (ctx) => {
          const client = await ctx.db
            .query('oauthClient')
            .withIndex('clientId', (q) => q.eq('clientId', clientId))
            .unique()
          if (!client) throw new Error('the client is not stored')
          await ctx.db.patch(client._id, { scopes: stored })
        })
      const request = await authorization(f, clientId, requested)
      const oauthQuery = await consentPage(request)
      // The connect page lists renewal with the access asked for, and approves
      // what it lists.
      const context = await f.as.mutation(api.oauthConnections.getContext, {
        oauth_query: oauthQuery,
      })
      expect(context.scopes.sort()).toEqual(sorted(granted))
      const approved = await consent(request, oauthQuery, true, context.scopes.join(' '))
      const code = new URL((await json(approved)).url as string).searchParams.get('code')
      const c = await tokens(await exchange(request, code!))
      expect(sorted(c.scope)).toEqual(sorted(granted))
      expect((await connectedApps(f.as))[0].scopes.sort()).toEqual(sorted(granted))
      expect((await signOut(f)).status).toBe(200)
      await deniedAccess(f, c.access_token)
      const last = await renewals(f, clientId, c.refresh_token, 3)
      expect(sorted(last.scope)).toEqual(sorted(granted))
      const write = await mcp(f, last.access_token, 'create_task', {
        project: f.sub.id,
        title: 'Renewed write',
      })
      if (granted === WRITE)
        expect(await toolData(write)).toMatchObject({
          id: expect.any(String),
          key: expect.any(String),
        })
      else await insufficientScope(write, 'qivo:write')
    },
  )

  it.each([
    { refreshToken: 'stored with offline_access', stored: undefined },
    {
      // a row a deployment may hold from a refresh whose scope lacked
      // offline_access
      refreshToken: 'stored without offline_access',
      stored: ['qivo:read', 'qivo:write'],
    },
  ])(
    'renews a refresh token $refreshToken through refreshes that name a scope without offline_access, past sign-out, and gives a smaller scope no more than it names',
    async ({ stored }) => {
      const f = await fixture()
      const c = await connect(f)
      const clientId = c.request.clientId
      if (stored)
        await runInAuth(f.t, async (ctx) => {
          const token = await ctx.db.query('oauthRefreshToken').unique()
          if (!token) throw new Error('the connection has no refresh token')
          await ctx.db.patch(token._id, { scopes: stored })
        })
      const scope = { scope: 'qivo:read qivo:write' }
      const before = await renewals(f, clientId, c.refresh_token, 2, scope)
      expect(sorted(before.scope)).toEqual(sorted(WRITE))
      expect((await signOut(f)).status).toBe(200)
      const after = await renewals(f, clientId, before.refresh_token, 2, scope)
      expect(sorted(after.scope)).toEqual(sorted(WRITE))
      // A smaller scope reads only, and the connection keeps it from then on.
      const narrowed = await renewals(f, clientId, after.refresh_token, 2, { scope: 'qivo:read' })
      expect(sorted(narrowed.scope)).toEqual(sorted(READ))
      await insufficientScope(
        await mcp(f, narrowed.access_token, 'create_task', { project: f.sub.id, title: 'No' }),
        'qivo:write',
      )
      const next = await renewals(f, clientId, narrowed.refresh_token, 1)
      expect(sorted(next.scope)).toEqual(sorted(READ))
      await oauthRefusal(await refresh(f, clientId, next.refresh_token, scope), ['invalid_scope'])
    },
  )

  it('renews a refresh token stored without offline_access when the person signs out before the client first uses it', async () => {
    const f = await fixture()
    const c = await connect(f)
    await runInAuth(f.t, async (ctx) => {
      const token = await ctx.db.query('oauthRefreshToken').unique()
      if (!token) throw new Error('the connection has no refresh token')
      await ctx.db.patch(token._id, { scopes: ['qivo:read', 'qivo:write'] })
    })
    expect((await signOut(f)).status).toBe(200)
    await deniedAccess(f, c.access_token)
    const last = await renewals(f, c.request.clientId, c.refresh_token, 2)
    expect(sorted(last.scope)).toEqual(sorted(WRITE))
  })

  it.each([
    { refreshToken: 'issued by this release', expiry: undefined },
    // a row an earlier release stored, which expired 30 days after its issue
    { refreshToken: 'stored with a 30-day expiry', expiry: 30 * 86_400_000 },
  ])(
    'renews a connection that nobody used for a year, with a refresh token $refreshToken, after the nightly cleanups of that time',
    async ({ expiry }) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const f = await fixture()
        const start = Date.now()
        const c = await connect(f)
        if (expiry)
          await runInAuth(f.t, async (ctx) => {
            const token = await ctx.db.query('oauthRefreshToken').unique()
            if (!token?.createdAt) throw new Error('the connection has no refresh token')
            await ctx.db.patch(token._id, { expiresAt: token.createdAt + expiry })
          })
        expect((await signOut(f)).status).toBe(200)
        vi.setSystemTime(start + 365 * 86_400_000)
        await f.t.mutation(internal.authRetention.expireSessions, {})
        await f.t.mutation(internal.authRetention.expireTokens, {})
        await renewals(f, c.request.clientId, c.refresh_token, 2)
      } finally {
        vi.useRealTimers()
      }
    },
  )
})

describe('the refresh tokens of an ended connection', () => {
  /** The stored refresh tokens of connection `id`. */
  const refreshTokensOf = (f: Fx, id: string) =>
    runInAuth(f.t, async (ctx) =>
      (await ctx.db.query('oauthRefreshToken').collect()).filter((row) => row.referenceId === id),
    )
  /** The nightly token cleanup as it runs two hours from now, an hour past
   * what it keeps of a revoked refresh token. */
  async function nightlyCleanup(f: Fx) {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 2 * 3_600_000)
      await f.t.mutation(internal.authRetention.expireTokens, {})
    } finally {
      vi.useRealTimers()
    }
  }

  it.each([
    {
      ending: 'deleted in Settings',
      end: (f: Fx, id: string) => f.as.mutation(api.oauthConnections.revoke, { id }),
    },
    {
      ending: 'revoked by an administrator',
      end: (f: Fx, id: string) =>
        f.t
          .withIdentity({ subject: f.admin.auth_user_id! })
          .mutation(api.apiAccess.revoke, { org_id: f.org.id, table: 'oauth_connections', id }),
    },
    {
      ending: 'ended by the reuse of a used refresh token',
      end: async (f: Fx, _: string, c: Awaited<ReturnType<typeof connect>>) => {
        await tokens(await refresh(f, c.request.clientId, c.refresh_token))
        await pastGrace(async () =>
          oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant']),
        )
      },
    },
  ])(
    'lets the nightly cleanup delete the refresh tokens of a connection $ending, and another connection of the same person and client keeps renewing',
    async ({ end }) => {
      const f = await fixture()
      const ended = await connect(f)
      const kept = await connect(f, WRITE, ended.request.clientId)
      const id = await connectionOf(f, ended.access_token)
      expect(await refreshTokensOf(f, id)).toHaveLength(1)
      await end(f, id, ended)
      // before the client presents a token, which revokes what is left too
      expect(await unrevokedOf(f, id)).toEqual([])
      await oauthRefusal(await refresh(f, ended.request.clientId, ended.refresh_token), [
        'invalid_grant',
      ])
      await nightlyCleanup(f)
      expect(await refreshTokensOf(f, id)).toEqual([])
      const renewed = await tokens(await refresh(f, kept.request.clientId, kept.refresh_token))
      expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
        Array,
      )
    },
  )

  it.each([
    {
      ending: 'removes the person from the organization',
      end: async (f: Fx) => {
        await f.t
          .withIdentity({ subject: f.admin.auth_user_id! })
          .mutation(api.profiles.remove, { org_id: f.org.id, id: f.profile.id })
        await f.t.finishAllScheduledFunctions(() => {})
      },
    },
    {
      ending: 'deletes the organization',
      end: async (f: Fx) => {
        await beginDeletion(f)
        await deleteGrants(f)
      },
    },
  ])(
    'lets the nightly cleanup delete the refresh tokens of the connections it deletes when Qivo $ending',
    async ({ end }) => {
      const f = await fixture()
      const c = await connect(f)
      const id = await connectionOf(f, c.access_token)
      expect(await refreshTokensOf(f, id)).toHaveLength(1)
      await end(f)
      await nightlyCleanup(f)
      expect(await refreshTokensOf(f, id)).toEqual([])
    },
  )

  /** The stored refresh tokens of connection `id` without a revocation time. */
  const unrevokedOf = async (f: Fx, id: string) =>
    (await refreshTokensOf(f, id)).filter((row) => row.revoked == null)
  /** Refreshes `rounds` times from the refresh token of `c`, and answers the
   * last refresh token. */
  async function rotate(f: Fx, c: Awaited<ReturnType<typeof connect>>, rounds: number) {
    let token = c.refresh_token
    for (let round = 0; round < rounds; round += 1)
      token = (await tokens(await refresh(f, c.request.clientId, token))).refresh_token
    return token
  }

  it('deletes a connection in Settings with the same reads however many refresh tokens its rotations revoked', async () => {
    const f = await fixture()
    const fresh = await connect(f)
    const rotated = await connect(f, WRITE, fresh.request.clientId)
    const freshId = await connectionOf(f, fresh.access_token)
    const rotatedId = await connectionOf(f, rotated.access_token)
    await rotate(f, rotated, 12)
    expect(await refreshTokensOf(f, rotatedId)).toHaveLength(13)
    /** The documents the deletion of connection `id` in Settings reads. */
    const reads = (id: string) =>
      f.as.run(async (ctx) => {
        await ctx.runMutation(api.oauthConnections.revoke, { id })
        return (await ctx.meta.getTransactionMetrics()).documentsRead.used
      })
    expect(await reads(rotatedId)).toBe(await reads(freshId))
    expect(await unrevokedOf(f, rotatedId)).toEqual([])
  })

  it('revokes every refresh token without a revocation time of a connection deleted in Settings, older ones too, a page per transaction', async () => {
    const f = await fixture()
    const c = await connect(f)
    const id = await connectionOf(f, c.access_token)
    await rotate(f, c, 3)
    // A rotation whose answer never reached the client leaves its successor
    // without a revocation time, older than the tokens of later rotations.
    // Convex may also hold null for no revocation time.
    await runInAuth(f.t, async (ctx) => {
      const rows = (await ctx.db.query('oauthRefreshToken').collect()).filter(
        (row) => row.referenceId === id && row.revoked != null,
      )
      expect(rows).toHaveLength(3)
      await ctx.db.patch(rows[0]._id, { revoked: undefined })
      await ctx.db.patch(rows[1]._id, { revoked: null })
    })
    expect(await unrevokedOf(f, id)).toHaveLength(3)
    const page = CONNECTION_END.refreshTokens
    CONNECTION_END.refreshTokens = 1
    try {
      await f.as.mutation(api.oauthConnections.revoke, { id })
      expect(await unrevokedOf(f, id)).toHaveLength(2)
      await f.t.finishAllScheduledFunctions(() => {})
    } finally {
      CONNECTION_END.refreshTokens = page
    }
    expect(await unrevokedOf(f, id)).toEqual([])
    await nightlyCleanup(f)
    expect(await refreshTokensOf(f, id)).toEqual([])
  })

  it('revokes the refresh tokens of a connection that a replay ended once more later, which reaches a successor that a refresh in flight stored afterwards', async () => {
    const f = await fixture()
    const c = await connect(f)
    const id = await connectionOf(f, c.access_token)
    await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    // on the clock the replay was refused on
    const refused = await pastGrace(async () => {
      await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
      return Date.now()
    })
    expect(await unrevokedOf(f, id)).toEqual([])
    // The first refresh stores its successor after the replay revoked the
    // connection's refresh tokens, and its client never presents it.
    await runInAuth(f.t, async (ctx) => {
      const rows = (await ctx.db.query('oauthRefreshToken').collect()).filter(
        (row) => row.referenceId === id,
      )
      await ctx.db.patch(rows[rows.length - 1]._id, { revoked: undefined })
    })
    expect(await unrevokedOf(f, id)).toHaveLength(1)
    const jobs = (
      await f.t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())
    ).filter((job) => job.name === 'oauthConnectionEnd:revokeTokensLeft')
    expect(jobs).toHaveLength(1)
    // more than the 30 minutes a token request can run, as a Convex action,
    // counted from after the replay was refused
    expect(jobs[0].scheduledTime).toBeGreaterThan(refused + 30 * 60_000)
    expect(jobs[0].scheduledTime).toBeLessThanOrEqual(refused + 60 * 60_000)
    const [key] = jobs[0].args
    await f.t.mutation(internal.oauthConnectionEnd.revokeTokensLeft, key)
    expect(await unrevokedOf(f, id)).toEqual([])
    await nightlyCleanup(f)
    expect(await refreshTokensOf(f, id)).toEqual([])
  })

  it.each([
    {
      ending: 'revoked',
      end: (ctx: MutationCtx, row: Doc<'oauth_connections'>) =>
        ctx.db.patch(row._id, {
          revoked_at: new Date().toISOString(),
          revocation_reason: 'deleted',
        }),
    },
    {
      // as a profile removal does
      ending: 'deleted',
      end: (ctx: MutationCtx, row: Doc<'oauth_connections'>) => ctx.db.delete(row._id),
    },
  ])(
    'revokes a refresh token stored after its connection was $ending once the client presents it, so that the nightly cleanup deletes it',
    async ({ end }) => {
      const f = await fixture()
      const c = await connect(f)
      const id = await connectionOf(f, c.access_token)
      const successor = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      // The end of the connection commits after the refresh claimed issuance
      // and before it stored the successor, so it revokes no successor.
      await f.t.run(async (ctx) => {
        const row = await ctx.db
          .query('oauth_connections')
          .withIndex('by_uuid', (q) => q.eq('id', id))
          .unique()
        if (!row) throw new Error('the connection is not stored')
        await end(ctx, row)
      })
      expect(await unrevokedOf(f, id)).toHaveLength(1)
      for (let attempt = 0; attempt < 2; attempt += 1)
        await oauthRefusal(await refresh(f, c.request.clientId, successor.refresh_token), [
          'invalid_grant',
        ])
      expect(await unrevokedOf(f, id)).toEqual([])
      await nightlyCleanup(f)
      expect(await refreshTokensOf(f, id)).toEqual([])
    },
  )
})

describe('OAuth revocation, replay and live account checks', () => {
  it('ends the access token of a connection with the browser session it was granted in, and renews it', async () => {
    const f = await fixture()
    const c = await connect(f)
    expect(await projectRows(await mcp(f, c.access_token, 'list_projects'))).toBeInstanceOf(Array)
    expect((await signOut(f)).status).toBe(200)
    await deniedAccess(f, c.access_token)
    // The session's record goes once its access tokens have expired.
    const [ended] = await f.t.run((ctx) => ctx.db.query('oauth_ended_sessions').collect())
    const cleanup = await f.t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())
    expect(
      cleanup.filter((job) => job.name === 'oauthConnections:forgetEndedSession'),
    ).toMatchObject([
      { args: [{ id: ended._id }], scheduledTime: ended.ended_at + (3_600 + 60) * 1_000 },
    ])
    // An offline_access refresh token outlives the session, so the client
    // renews without a new approval.
    const renewed = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
  })

  it('ends the newest access token at sign-out after more than 100 refreshes in the session', async () => {
    const f = await fixture()
    // What 120 earlier refreshes left in the session: expired, never revoked.
    await runInAuth(f.t, async (ctx) => {
      const session = await ctx.db.query('session').unique()
      if (!session) throw new Error('the session is gone')
      for (let index = 0; index < 120; index += 1)
        await ctx.db.insert('oauthAccessToken', {
          token: `expired-${index}`,
          clientId: 'earlier-client',
          sessionId: session._id,
          userId: f.userId,
          scopes: ['qivo:read'],
          expiresAt: Date.now() - 60_000,
        })
    })
    const c = await connect(f)
    expect((await signOut(f)).status).toBe(200)
    await deniedAccess(f, c.access_token)
  })

  it('ends the access tokens of every session when one call ends more than 100', async () => {
    const f = await fixture()
    const c = await connect(f)
    // 120 more sessions of the login, each with a live access token of the
    // connection. The last one's token is known, as a client would hold it.
    const lastToken = 'planted-access-of-the-last-session'
    await runInAuth(f.t, async (ctx) => {
      const issued = await ctx.db.query('oauthAccessToken').unique()
      if (!issued) throw new Error('the connection has no access token')
      const { _id, _creationTime, ...fields } = issued
      for (let index = 0; index < 120; index += 1) {
        const now = Date.now()
        const sessionId = await ctx.db.insert('session', {
          token: `planted-session-${index}`,
          userId: f.userId,
          expiresAt: now + 86_400_000,
          createdAt: now,
          updatedAt: now,
        })
        await ctx.db.insert('oauthAccessToken', {
          ...fields,
          token: index === 119 ? await sha256hex(lastToken) : `planted-access-${index}`,
          sessionId,
        })
      }
    })
    expect(await projectRows(await mcp(f, `qvo_${lastToken}`, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    // Ending every session of a login, as a ban does.
    await f.t.run((ctx) =>
      createAuth(ctx).api.revokeSessions({ headers: new Headers({ cookie: f.cookie }) }),
    )
    const left = await runInAuth(f.t, async (ctx) => await ctx.db.query('session').collect())
    expect(left).toEqual([])
    const ended = await f.t.run((ctx) => ctx.db.query('oauth_ended_sessions').collect())
    expect(ended).toHaveLength(121)
    await deniedAccess(f, c.access_token)
    await deniedAccess(f, `qvo_${lastToken}`)
  })

  it('ends an expired session at its expiry when the nightly cleanup deletes it', async () => {
    const f = await fixture()
    const c = await connect(f)
    // The session expires just after its access token was issued. Only a
    // refresh can issue one after then.
    await runInAuth(f.t, async (ctx) => {
      const issued = await ctx.db.query('oauthAccessToken').unique()
      const session = await ctx.db.query('session').unique()
      if (!issued || !session) throw new Error('the connection has no session or token')
      await ctx.db.patch(session._id, { expiresAt: issued._creationTime + 1 })
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const renewed = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    await f.t.mutation(internal.authRetention.expireSessions, {})
    expect(await runInAuth(f.t, (ctx) => ctx.db.query('session').collect())).toEqual([])
    await deniedAccess(f, c.access_token)
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
  })

  it('ends every access token of an expired session that a ban ends, also one a refresh issued after the expiry', async () => {
    const f = await fixture()
    const c = await connect(f)
    await runInAuth(f.t, async (ctx) => {
      const issued = await ctx.db.query('oauthAccessToken').unique()
      const session = await ctx.db.query('session').unique()
      if (!issued || !session) throw new Error('the connection has no session or token')
      await ctx.db.patch(session._id, { expiresAt: issued._creationTime + 1 })
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    const renewed = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    // A ban, as adminAuth.ts setBan runs it: Better Auth ends every session
    // of the login, through the delete trigger that every one of its deletes
    // runs, and revokeLoginAccess revokes the tokens that name no session.
    await f.t.run(async (ctx) =>
      (await createAuth(ctx).$context).internalAdapter.deleteUserSessions(f.userId),
    )
    expect(await runInAuth(f.t, (ctx) => ctx.db.query('session').collect())).toEqual([])
    await deniedAccess(f, c.access_token)
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    expect(
      await f.t.mutation(components.betterAuth.oauth.revokeAccessTokens, {
        userId: f.userId,
        now: Date.now(),
        cursor: null,
        numItems: 500,
      }),
    ).toBeNull()
    await deniedAccess(f, renewed.access_token)
  })

  it('keeps a connection and its replay check when the nightly cleanup deletes its spent tokens', async () => {
    const f = await fixture()
    const c = await connect(f)
    const rotated = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    const rows = () =>
      runInAuth(f.t, async (ctx) => ({
        access: (await ctx.db.query('oauthAccessToken').collect()).length,
        refresh: (await ctx.db.query('oauthRefreshToken').collect()).length,
      }))
    expect(await rows()).toEqual({ access: 2, refresh: 2 })
    // The cleanup as it runs once the first access token has expired and an
    // hour after the refresh revoked the first refresh token.
    await runInAuth(f.t, async (ctx) => {
      const first = (await ctx.db.query('oauthAccessToken').collect())[0]
      await ctx.db.patch(first._id, { expiresAt: Date.now() - 1 })
    })
    const deleted = await f.t.mutation(components.betterAuth.oauth.deleteSpentTokens, {
      expiredBefore: Date.now(),
      revokedBefore: Date.now() + 1,
      numItems: 100,
    })
    expect(deleted).toBe(2)
    expect(await rows()).toEqual({ access: 1, refresh: 1 })
    expect(await projectRows(await mcp(f, rotated.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    // A replay of the deleted refresh token after its grace period still
    // ends the whole grant, through the hash Qivo keeps of every used one.
    await pastGrace(async () =>
      oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant']),
    )
    await deniedAccess(f, rotated.access_token)
    await oauthRefusal(await refresh(f, c.request.clientId, rotated.refresh_token), [
      'invalid_grant',
    ])
  })

  it("keeps a used refresh token's hash for 31 days after its use, and the nightly cleanup deletes it then", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const f = await fixture()
      const start = Date.now()
      const day = 86_400_000
      const c = await connect(f)
      // the first refresh token is used at once, the second two minutes
      // later, and the third after 29 days
      const second = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      vi.setSystemTime(start + 2 * 60_000)
      const third = await tokens(await refresh(f, c.request.clientId, second.refresh_token))
      vi.setSystemTime(start + 29 * day)
      const fourth = await tokens(await refresh(f, c.request.clientId, third.refresh_token))
      // the night 31 days and a minute after the first use
      vi.setSystemTime(start + 31 * day + 60_000)
      await f.t.mutation(internal.authRetention.expireTokens, {})
      const hashes = await f.t.run((ctx) => ctx.db.query('oauth_credential_uses').collect())
      expect(hashes.map((row) => [row.kind, row.used_at])).toEqual([
        ['authorization_code', new Date(start).toISOString()],
        ['refresh_token', new Date(start + 2 * 60_000).toISOString()],
        ['refresh_token', new Date(start + 29 * day).toISOString()],
      ])
      // The first token's hash is gone: its replay is refused, and the grant
      // goes on.
      await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
      const fifth = await tokens(await refresh(f, c.request.clientId, fourth.refresh_token))
      expect(await projectRows(await mcp(f, fifth.access_token, 'list_projects'))).toBeInstanceOf(
        Array,
      )
      // The second was used 31 days ago less a minute, so its hash is kept:
      // its replay still ends the whole grant.
      await oauthRefusal(await refresh(f, c.request.clientId, second.refresh_token), [
        'invalid_grant',
      ])
      await deniedAccess(f, fifth.access_token)
      await oauthRefusal(await refresh(f, c.request.clientId, fifth.refresh_token), [
        'invalid_grant',
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  // A reset ends no session, connection or token, since most resets are a
  // forgotten password, not a stolen one.
  it('keeps every session, the OAuth connection and a personal token working at a password reset', async () => {
    const f = await fixture()
    const c = await connect(f)
    // a second browser of the same login
    const other = await http(f.t, '/api/auth/sign-in/email', {
      ...body({ email: f.profile.email, password: PASSWORD }),
      headers: { 'Content-Type': 'application/json', Origin: APP, 'better-auth-cookie': '' },
    })
    expect(other.status).toBe(200)
    const otherCookie = other.headers
      .get('set-better-auth-cookie')
      ?.match(/(?:^|,\s*)([^=;,]*session_token=[^;]+)/)?.[1]
    expect(otherCookie).toBeTruthy()
    // a personal token of the same person
    const personal = `qvt_${'keep'.repeat(10)}`
    await f.t.run(async (ctx) => {
      await ctx.db.insert('mcp_tokens', {
        id: uuid(),
        profile_id: f.profile.id,
        name: 'Laptop',
        token_prefix: personal.slice(0, 11),
        token_hash: await sha256hex(personal),
        access: 'write',
        created_at: new Date().toISOString(),
      })
    })
    const sessions = () => runInAuth(f.t, async (ctx) => await ctx.db.query('session').collect())
    expect(await sessions()).toHaveLength(2)
    // the operator's recovery link, which a reset request mails too
    const operator = await f.t.mutation(components.betterAuth.adapter.create, {
      input: {
        model: 'user',
        data: {
          name: 'Operator',
          email: 'operator@test.local',
          emailVerified: true,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    })
    await f.t.run(async (ctx) => {
      await ctx.db.insert('platform_admins', {
        auth_user_id: operator._id as string,
        note: 'test operator',
        created_at: new Date().toISOString(),
      })
    })
    const { link } = await f.t
      .withIdentity({ subject: operator._id as string })
      .action(api.adminAuth.recoveryLink, { email: f.profile.email as string })
    const url = new URL(link)
    const landing = await http(f.t, `${url.pathname}${url.search}`)
    expect(landing.status).toBe(302)
    const token = new URL(landing.headers.get('location') as string).searchParams.get('token')
    const reset = await http(f.t, '/api/auth/reset-password', {
      ...body({ token, newPassword: 'Hermetic OAuth replacement 271828!' }),
      headers: { 'Content-Type': 'application/json', Origin: APP },
    })
    expect(reset.status, await reset.clone().text()).toBe(200)
    // both browser sessions stay, and the other one still signs its browser in
    expect(await sessions()).toHaveLength(2)
    const still = await http(f.t, '/api/auth/get-session', {
      headers: { Origin: APP, 'better-auth-cookie': otherCookie! },
    })
    const session = (await json(still)) as { user?: Json } | null
    expect(session?.user?.id).toBe(f.userId)
    // the access token issued in the approving session, its refresh token
    // and the personal token keep working
    expect(await projectRows(await mcp(f, c.access_token, 'list_projects'))).toBeInstanceOf(Array)
    const renewed = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    expect(await projectRows(await mcp(f, personal, 'list_projects'))).toBeInstanceOf(Array)
  })

  it('signs out from a connect page whose signed request has expired', async () => {
    const f = await fixture()
    const c = await connect(f)
    // What the app's OAuth client plugin adds to a POST from the connect page.
    const expired = `client_id=${c.request.clientId}&exp=1&sig=expired`
    const answer = await signOut(f, { oauth_query: expired })
    expect(answer.status, await answer.clone().text()).toBe(200)
    await deniedAccess(f, c.access_token)
  })

  it('refuses a token issued before its session ended and passes one issued after', async () => {
    const f = await fixture()
    const c = await connect(f)
    const issued = await runInAuth(
      f.t,
      async (ctx) => await ctx.db.query('oauthAccessToken').unique(),
    )
    if (!issued?.sessionId) throw new Error('the token has no session')
    const end = (endedAt: number) =>
      f.t.run(async (ctx) => {
        for (const row of await ctx.db.query('oauth_ended_sessions').collect())
          await ctx.db.delete(row._id)
        await ctx.db.insert('oauth_ended_sessions', {
          session_id: issued.sessionId as string,
          ended_at: endedAt,
        })
      })
    await end(issued._creationTime - 1)
    expect(await projectRows(await mcp(f, c.access_token, 'list_projects'))).toBeInstanceOf(Array)
    await end(issued._creationTime)
    await deniedAccess(f, c.access_token)
    // The cleanup removes the record once the tokens it refuses have expired.
    const [record] = await f.t.run((ctx) => ctx.db.query('oauth_ended_sessions').collect())
    await f.t.mutation(internal.oauthConnections.forgetEndedSession, { id: record._id })
    expect(await f.t.run((ctx) => ctx.db.query('oauth_ended_sessions').collect())).toEqual([])
  })

  it('refuses refresh under another client without consuming the legitimate refresh token', async () => {
    const f = await fixture()
    const c = await connect(f)
    await oauthRefusal(await refresh(f, await register(f), c.refresh_token), [
      'invalid_grant',
      'invalid_client',
    ])
    const renewed = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
  })

  it('refuses an expired access token and renews it with the refresh token', async () => {
    const f = await fixture()
    const c = await connect(f)
    await f.t.mutation(components.betterAuth.adapter.updateMany, {
      input: {
        model: 'oauthAccessToken',
        where: [{ field: 'clientId', value: c.request.clientId }],
        update: { expiresAt: Date.now() - 1 },
      },
      paginationOpts: { numItems: 100, cursor: null },
    })
    await deniedAccess(f, c.access_token)
    const renewed = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    expect(await projectRows(await mcp(f, renewed.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
  })

  it('limits deletion to the owner, removes the connection from the list and requires a new grant to reconnect', async () => {
    const f = await fixture()
    const first = await connect(f)
    const second = await connect(f)
    const rows = await connectedApps(f.as)
    expect(rows).toHaveLength(2)
    expect(JSON.stringify(rows)).not.toContain(first.access_token)
    expect(JSON.stringify(rows)).not.toContain(first.refresh_token)
    const row = rows.find((connection) => connection.clientId === first.request.clientId)!
    const stranger = f.t.withIdentity({ subject: f.otherAdmin.auth_user_id! })
    expect(await connectedApps(stranger)).toEqual([])
    await expectRefusal(stranger.mutation(api.oauthConnections.revoke, { id: row.id }), 'not_found')
    expect(await f.as.mutation(api.oauthConnections.revoke, { id: row.id })).toBe(true)
    expect(await connectedApps(f.as)).toEqual(rows.filter((connection) => connection.id !== row.id))
    // Retrying deletion is safe; it must not restore a hidden connection.
    expect(await f.as.mutation(api.oauthConnections.revoke, { id: row.id })).toBe(true)
    await deniedAccess(f, first.access_token)
    await oauthRefusal(await refresh(f, first.request.clientId, first.refresh_token), [
      'invalid_grant',
    ])
    expect(await projectRows(await mcp(f, second.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    const replacement = await connect(f, WRITE, first.request.clientId)
    const after = await connectedApps(f.as)
    expect(after).toHaveLength(2)
    expect(after.some((connection) => connection.id === row.id)).toBe(false)
    const reconnected = after.find(
      (connection) =>
        connection.clientId === first.request.clientId && connection.revokedAt === null,
    )!
    expect(reconnected.id).not.toBe(row.id)
    await deniedAccess(f, first.access_token)
    await oauthRefusal(await refresh(f, first.request.clientId, first.refresh_token), [
      'invalid_grant',
    ])
    expect(
      await projectRows(await mcp(f, replacement.access_token, 'list_projects')),
    ).toBeInstanceOf(Array)
  })

  it('can delete previously disconnected connections without restoring credentials', async () => {
    const f = await fixture()
    const c = await connect(f)
    const row = (await connectedApps(f.as))[0]
    await f.t.run(async (ctx) => {
      const grant = await ctx.db
        .query('oauth_connections')
        .withIndex('by_uuid', (q) => q.eq('id', row.id))
        .unique()
      await ctx.db.patch(grant!._id, {
        revoked_at: new Date().toISOString(),
        revocation_reason: 'disconnected',
      })
    })
    expect(await connectedApps(f.as)).toHaveLength(1)
    expect(await f.as.mutation(api.oauthConnections.revoke, { id: row.id })).toBe(true)
    expect(await connectedApps(f.as)).toEqual([])
    await deniedAccess(f, c.access_token)
    await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
  })

  it('refuses the unused code and signed consent of a connection deleted before its app collected it', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    const oauthQuery = await consentPage(request)
    await f.as.mutation(api.oauthConnections.getContext, { oauth_query: oauthQuery })
    const approval = await json(await consent(request, oauthQuery))
    const code = new URL(approval.url as string).searchParams.get('code')!
    // the list shows no connection before its app collects it, so the id
    // comes from the stored row
    const [row] = await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())
    await f.as.mutation(api.oauthConnections.revoke, { id: row.id })
    await expectRefusal(
      f.as.mutation(api.oauthConnections.getContext, { oauth_query: oauthQuery }),
      'bad_request',
      /disconnected/,
    )
    await oauthRefusal(await consent(request, oauthQuery), ['invalid_grant'])
    await oauthRefusal(await exchange(request, code), ['invalid_grant'])
    expect(await connectedApps(f.as)).toEqual([])
  })

  it('invalidates the complete grant after refresh-token replay past its grace period, including rotated access tokens', async () => {
    const f = await fixture()
    const c = await connect(f)
    const rotated = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    await pastGrace(async () =>
      oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant']),
    )
    await deniedAccess(f, c.access_token)
    await deniedAccess(f, rotated.access_token)
    await oauthRefusal(await refresh(f, c.request.clientId, rotated.refresh_token), [
      'invalid_grant',
    ])
  })

  it('allows only one concurrent authorization-code exchange', async () => {
    const f = await fixture()
    const request = await authorization(f, await register(f))
    const code = await codeFor(request)
    const responses = await Promise.all([exchange(request, code), exchange(request, code)])
    expect(responses.filter((response) => response.status === 200).length).toBeLessThanOrEqual(1)
    for (const response of responses) {
      if (response.status === 200) await tokens(response)
      else await oauthRefusal(response, ['invalid_grant'])
    }
  })

  it('checks current profile activation and login ownership on access and refresh', async () => {
    for (const change of [{ active: false }, { auth_user_id: 'different-login' }]) {
      const f = await fixture()
      const c = await connect(f)
      await f.t.run((ctx) => ctx.db.patch(f.profile._id, change))
      await deniedAccess(f, c.access_token)
      await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
    }
  })

  it('refuses access and webhook ownership while a platform ban is in force, until its banExpires', async () => {
    const f = await fixture()
    const c = await connect(f)
    const grant = await f.t.query(internal.oauthAccess.lookupAccess, {
      tokenHash: await sha256hex(c.access_token.slice(4)),
      resource: RESOURCE,
    })
    const owner = {
      profile_id: grant!.profileId,
      credential_table: 'oauth_connections' as const,
      credential_id: grant!.connectionId,
      credential_row_id: grant!.connectionRowId,
    }
    for (const [banned, banExpires, allowed] of [
      [true, null, false],
      [true, Date.now() + 60_000, false],
      // Better Auth clears an expired ban only at the next sign-in
      [true, Date.now() - 1, true],
      [false, null, true],
    ] as const) {
      await f.t.mutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: 'user',
          where: [{ field: '_id', value: f.userId }],
          update: { banned, banExpires },
        },
      })
      if (allowed) {
        expect(await projectRows(await mcp(f, c.access_token, 'list_projects'))).toBeInstanceOf(
          Array,
        )
        expect(await f.t.query(internal.webhooks.list, { owner })).toEqual([])
      } else {
        await deniedAccess(f, c.access_token)
        await expectRefusal(
          f.t.query(internal.webhooks.list, { owner }),
          'forbidden',
          /Credential is no longer valid/,
        )
      }
    }
  })

  it('refuses to refresh tokens for a banned login', async () => {
    const f = await fixture()
    const c = await connect(f)
    await f.t.mutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: 'user',
        where: [{ field: '_id', value: f.userId }],
        update: { banned: true, banExpires: null },
      },
    })
    await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
    await deniedAccess(f, c.access_token)
  })
})

describe('a refresh token presented again within a minute of its first use', () => {
  /** Sends `token` to the revocation endpoint as client `clientId`, and
   * answers the response. */
  const revokeRequest = (f: Fx, clientId: string, token: string) =>
    http(f.t, '/api/auth/oauth2/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form({ client_id: clientId, token }),
    })
  /** Takes the stored rows of refresh token and access token `issued` out of
   * the database, as before a refresh in flight stores them, and answers a
   * function that puts them back. */
  const unstore = async (f: Fx, issued: Tokens) => {
    const hashes = [
      await sha256hex(issued.refresh_token.slice(4)),
      await sha256hex(issued.access_token.slice(4)),
    ]
    const rows = await runInAuth(f.t, async (ctx) => {
      const refresh = (await ctx.db.query('oauthRefreshToken').collect()).filter(
        (row) => row.token === hashes[0],
      )
      const access = (await ctx.db.query('oauthAccessToken').collect()).filter(
        (row) => row.token === hashes[1],
      )
      for (const row of [...refresh, ...access]) await ctx.db.delete(row._id)
      return { refresh, access }
    })
    expect([rows.refresh.length, rows.access.length]).toEqual([1, 1])
    return () =>
      runInAuth(f.t, async (ctx) => {
        const { _id, _creationTime, ...refresh } = rows.refresh[0]
        const refreshId = await ctx.db.insert('oauthRefreshToken', refresh)
        for (const { _id, _creationTime, ...access } of rows.access)
          await ctx.db.insert('oauthAccessToken', { ...access, refreshId })
      })
  }
  /** Watches the reads of a refresh token presented again that waits for
   * the tokens of its first use: `reads` counts them, `waiting` settles at
   * the first, and `onRead` runs with each one's number before it reads. */
  function watchWaits(onRead: (read: number) => void = () => {}) {
    const query = oauthConnections.refreshAgainState as unknown as {
      _handler: (...args: unknown[]) => unknown
    }
    const read = query._handler
    let reading!: () => void
    const waiting = new Promise<void>((resolve) => {
      reading = resolve
    })
    const spy = vi.spyOn(query, '_handler').mockImplementation((...args) => {
      onRead(spy.mock.calls.length)
      reading()
      return read(...args)
    })
    return { waiting, reads: () => spy.mock.calls.length, stop: () => spy.mockRestore() }
  }
  /** Runs `step` with REFRESH_WAIT at `tries` reads, 1 ms apart. */
  async function waitingOnly<R>(tries: number, step: () => Promise<R>) {
    const wait = { ...REFRESH_WAIT }
    Object.assign(REFRESH_WAIT, { ms: 1, tries })
    try {
      return await step()
    } finally {
      Object.assign(REFRESH_WAIT, wait)
    }
  }
  const OAUTH_TOKEN = /^[A-Za-z]{32}$/

  it('gives a refresh sent again after its answer was lost the first answer field by field, with less time left, and keeps the connection', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const f = await fixture()
      const c = await connect(f)
      const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      vi.setSystemTime(Date.now() + 20_000)
      const again = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      expect(again).toEqual({ ...first, expires_in: first.expires_in - 20 })
      expect(await projectRows(await mcp(f, again.access_token, 'list_projects'))).toBeInstanceOf(
        Array,
      )
      const next = await tokens(await refresh(f, c.request.clientId, again.refresh_token))
      expect(await projectRows(await mcp(f, next.access_token, 'list_projects'))).toBeInstanceOf(
        Array,
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('issues on a refresh a refresh token and an access token of the usual shape that differ from each other, from the refresh token sent and from those of another refresh token', async () => {
    const f = await fixture()
    const clientId = await register(f)
    const one = await connect(f, WRITE, clientId)
    const other = await connect(f, WRITE, clientId)
    const a = await tokens(await refresh(f, clientId, one.refresh_token))
    const b = await tokens(await refresh(f, clientId, other.refresh_token))
    for (const issued of [a, b]) {
      expect(issued.refresh_token.slice(0, 4)).toBe('qvr_')
      expect(issued.access_token.slice(0, 4)).toBe('qvo_')
      expect(issued.refresh_token.slice(4)).toMatch(OAUTH_TOKEN)
      expect(issued.access_token.slice(4)).toMatch(OAUTH_TOKEN)
      expect(issued.access_token.slice(4)).not.toBe(issued.refresh_token.slice(4))
    }
    expect(a.refresh_token).not.toBe(one.refresh_token)
    expect(new Set([a.refresh_token, a.access_token, b.refresh_token, b.access_token]).size).toBe(4)
  })

  it('issues unrelated tokens of the usual shape on two code exchanges', async () => {
    const f = await fixture()
    const clientId = await register(f)
    const one = await connect(f, WRITE, clientId)
    const other = await connect(f, WRITE, clientId)
    for (const issued of [one, other]) {
      expect(issued.refresh_token.slice(4)).toMatch(OAUTH_TOKEN)
      expect(issued.access_token.slice(4)).toMatch(OAUTH_TOKEN)
    }
    expect(
      new Set([one.refresh_token, one.access_token, other.refresh_token, other.access_token]).size,
    ).toBe(4)
  })

  it('gives two refreshes sent at once with one refresh token the same tokens, and keeps the connection', async () => {
    const f = await fixture()
    const c = await connect(f)
    const [one, other] = await Promise.all([
      refresh(f, c.request.clientId, c.refresh_token),
      refresh(f, c.request.clientId, c.refresh_token),
    ])
    const issued = await tokens(one)
    const twin = await tokens(other)
    expect([twin.access_token, twin.refresh_token]).toEqual([
      issued.access_token,
      issued.refresh_token,
    ])
    expect(await projectRows(await mcp(f, issued.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    const next = await tokens(await refresh(f, c.request.clientId, issued.refresh_token))
    expect(await projectRows(await mcp(f, next.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
  })

  it('makes a refresh token sent again wait while its first use stores its tokens, and gives them when they arrive', async () => {
    const f = await fixture()
    const c = await connect(f)
    const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    const store = await unstore(f, first)
    const watch = watchWaits()
    try {
      const retried = refresh(f, c.request.clientId, c.refresh_token)
      await watch.waiting
      await store()
      expect(await tokens(await retried)).toEqual({ ...first, expires_in: expect.any(Number) })
    } finally {
      watch.stop()
    }
  })

  it('makes a request wait for the tokens of a rotation that came 30 seconds after an earlier request admitted the token and failed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const f = await fixture()
      const c = await connect(f)
      const id = await connectionOf(f, c.access_token)
      const start = Date.now()
      // A request admitted the token and failed before the provider rotated it.
      const credential_hash = await sha256hex(c.refresh_token.slice(4))
      await f.t.run((ctx) =>
        ctx.db.insert('oauth_credential_uses', {
          connection_id: id,
          credential_hash,
          kind: 'refresh_token',
          used_at: new Date(start).toISOString(),
        }),
      )
      // 30 seconds later two requests with it are sent at once. One rotates
      // the token, and the other finds its tokens not stored yet.
      vi.setSystemTime(start + 30_000)
      const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      const store = await unstore(f, first)
      const watch = watchWaits()
      try {
        const other = refresh(f, c.request.clientId, c.refresh_token)
        await watch.waiting
        await store()
        expect(await tokens(await other)).toEqual(first)
      } finally {
        watch.stop()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    { stored: 'stored at second 61, which it gets', stores: true },
    { stored: 'never stored, and it is refused at the end of its wait', stores: false },
  ])(
    'keeps the connection while a request waits past the end of the 60 seconds for tokens $stored',
    async ({ stores }) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const f = await fixture()
        const c = await connect(f)
        const id = await connectionOf(f, c.access_token)
        const start = Date.now()
        // A request admitted the token at second 0 and failed before the
        // rotation.
        const credential_hash = await sha256hex(c.refresh_token.slice(4))
        await f.t.run((ctx) =>
          ctx.db.insert('oauth_credential_uses', {
            connection_id: id,
            credential_hash,
            kind: 'refresh_token',
            used_at: new Date(start).toISOString(),
          }),
        )
        // At second 55 another request rotates the token, and a duplicate
        // starts waiting for its tokens.
        vi.setSystemTime(start + 55_000)
        const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
        const store = await unstore(f, first)
        // its first read comes at second 61
        const watch = watchWaits((read) => {
          if (read === 1) vi.setSystemTime(start + 61_000)
        })
        try {
          const duplicate = waitingOnly(stores ? 1_000 : 3, async () => {
            const sent = refresh(f, c.request.clientId, c.refresh_token)
            await watch.waiting
            if (stores) await store()
            return sent
          })
          if (stores)
            expect(await tokens(await duplicate)).toEqual({
              ...first,
              expires_in: first.expires_in - 6,
            })
          else await oauthRefusal(await duplicate, ['invalid_grant'])
        } finally {
          watch.stop()
        }
        expect((await storedConnection(f, id))?.revoked_at).toBeUndefined()
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('refuses a refresh token sent again whose rotation stored no tokens 15 seconds after that request arrived, with no advice to retry, and leaves the connection to the reuse rule', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const f = await fixture()
      const c = await connect(f)
      const id = await connectionOf(f, c.access_token)
      const start = Date.now()
      const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      // the first refresh rotated the token and failed before it stored its tokens
      await unstore(f, first)
      // The request arrives 20 seconds later; its first read comes 14.999
      // seconds after that and its second 15 seconds after.
      const arrived = start + 20_000
      vi.setSystemTime(arrived)
      const watch = watchWaits((read) => {
        if (read === 1) vi.setSystemTime(arrived + 14_999)
        if (read === 2) vi.setSystemTime(arrived + 15_000)
      })
      try {
        const response = await waitingOnly(10, () =>
          refresh(f, c.request.clientId, c.refresh_token),
        )
        expect(response.headers.get('retry-after')).toBeNull()
        await oauthRefusal(response, ['invalid_grant'])
        expect(watch.reads()).toBe(2)
      } finally {
        watch.stop()
      }
      expect((await storedConnection(f, id))?.revoked_at).toBeUndefined()
      vi.setSystemTime(start + 60_000)
      await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
      expect((await storedConnection(f, id))?.revocation_reason).toBe('credential_replay')
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives a request the tokens of a rotation that stores them 14 seconds after the request arrived', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const f = await fixture()
      const c = await connect(f)
      const start = Date.now()
      const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      const store = await unstore(f, first)
      // The duplicate arrives 10 seconds after the rotation. Its second read,
      // 14 seconds after it arrived, still finds no tokens, and they arrive
      // after that read.
      vi.setSystemTime(start + 10_000)
      let secondRead!: () => void
      const readTwice = new Promise<void>((resolve) => {
        secondRead = resolve
      })
      const watch = watchWaits((read) => {
        if (read === 1) vi.setSystemTime(start + 24_000)
        if (read === 2) secondRead()
      })
      try {
        const duplicate = waitingOnly(1_000, async () => {
          const sent = refresh(f, c.request.clientId, c.refresh_token)
          await readTwice
          await store()
          return sent
        })
        expect(await tokens(await duplicate)).toEqual({
          ...first,
          expires_in: first.expires_in - 24,
        })
      } finally {
        watch.stop()
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends the connection when a refresh token comes back after the refresh token of its answer was used, also while that refresh is in flight', async () => {
    const f = await fixture()
    const clientId = await register(f)
    // Someone holding a copy of the client's refresh token refreshes with
    // it and then with its successor. The client's retry with its own token
    // then ends the connection, and the other party's tokens stop.
    const c = await connect(f, WRITE, clientId)
    const id = await connectionOf(f, c.access_token)
    const first = await tokens(await refresh(f, clientId, c.refresh_token))
    const second = await tokens(await refresh(f, clientId, first.refresh_token))
    await oauthRefusal(await refresh(f, clientId, c.refresh_token), ['invalid_grant'])
    expect((await storedConnection(f, id))?.revocation_reason).toBe('credential_replay')
    await deniedAccess(f, second.access_token)
    await oauthRefusal(await refresh(f, clientId, second.refresh_token), ['invalid_grant'])
    // A refresh with the answer's refresh token admitted it and has not
    // rotated it yet.
    const other = await connect(f, WRITE, clientId)
    const answer = await tokens(await refresh(f, clientId, other.refresh_token))
    const otherId = await connectionOf(f, answer.access_token)
    const credential_hash = await sha256hex(answer.refresh_token.slice(4))
    await f.t.run((ctx) =>
      ctx.db.insert('oauth_credential_uses', {
        connection_id: otherId,
        credential_hash,
        kind: 'refresh_token',
        used_at: new Date().toISOString(),
      }),
    )
    await oauthRefusal(await refresh(f, clientId, other.refresh_token), ['invalid_grant'])
    expect((await storedConnection(f, otherId))?.revocation_reason).toBe('credential_replay')
  })

  it('answers a used refresh token for 60 seconds from its first use, and ends the connection when it comes back after that', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const f = await fixture()
      const c = await connect(f)
      const start = Date.now()
      const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      vi.setSystemTime(start + 59_999)
      const again = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      expect(again.refresh_token).toBe(first.refresh_token)
      vi.setSystemTime(start + 60_000)
      await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
      await deniedAccess(f, first.access_token)
      await oauthRefusal(await refresh(f, c.request.clientId, first.refresh_token), [
        'invalid_grant',
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives the tokens to no other client and to no connection that ended', async () => {
    const f = await fixture()
    const c = await connect(f)
    const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    await oauthRefusal(await refresh(f, await register(f), c.refresh_token), [
      'invalid_grant',
      'invalid_client',
    ])
    expect(await projectRows(await mcp(f, first.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    // The connection ends without its tokens being revoked, as when the end
    // commits after a refresh claimed the token and before it stored them.
    const id = await connectionOf(f, first.access_token)
    await f.t.run(async (ctx) => {
      const row = await ctx.db
        .query('oauth_connections')
        .withIndex('by_uuid', (q) => q.eq('id', id))
        .unique()
      if (row) await ctx.db.patch(row._id, { revoked_at: new Date().toISOString() })
    })
    await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
  })

  it('refuses a used refresh token sent again after the client revoked the refresh token of its answer, and keeps the connection', async () => {
    const f = await fixture()
    const c = await connect(f)
    const id = await connectionOf(f, c.access_token)
    const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    expect((await revokeRequest(f, c.request.clientId, first.refresh_token)).status).toBe(200)
    // refused at once, without waiting for tokens that are no longer stored
    const watch = watchWaits()
    try {
      await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
      expect(watch.reads()).toBe(0)
    } finally {
      watch.stop()
    }
    expect((await storedConnection(f, id))?.revoked_at).toBeUndefined()
  })

  it('keeps a connection renewing while its client revokes each refresh token it just replaced, and gives a second worker that sends the old one the same tokens', async () => {
    const f = await fixture()
    const c = await connect(f)
    const id = await connectionOf(f, c.access_token)
    let held = c.refresh_token
    for (let round = 0; round < 3; round += 1) {
      const next = await tokens(await refresh(f, c.request.clientId, held))
      await revokeRequest(f, c.request.clientId, held)
      // another worker of the client still sends the replaced token
      const again = await tokens(await refresh(f, c.request.clientId, held))
      expect([again.access_token, again.refresh_token]).toEqual([
        next.access_token,
        next.refresh_token,
      ])
      expect(await projectRows(await mcp(f, next.access_token, 'list_projects'))).toBeInstanceOf(
        Array,
      )
      held = next.refresh_token
    }
    await tokens(await refresh(f, c.request.clientId, held))
    expect((await storedConnection(f, id))?.revoked_at).toBeUndefined()
  })

  it('ends the connection when the refresh token of the first answer is used while a reuse waits for that answer', async () => {
    const f = await fixture()
    const c = await connect(f)
    const id = await connectionOf(f, c.access_token)
    const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    await unstore(f, first)
    const watch = watchWaits()
    try {
      const retried = refresh(f, c.request.clientId, c.refresh_token)
      await watch.waiting
      // a refresh with the answer's refresh token admits it meanwhile
      const credential_hash = await sha256hex(first.refresh_token.slice(4))
      await f.t.run((ctx) =>
        ctx.db.insert('oauth_credential_uses', {
          connection_id: id,
          credential_hash,
          kind: 'refresh_token',
          used_at: new Date().toISOString(),
        }),
      )
      await oauthRefusal(await retried, ['invalid_grant'])
    } finally {
      watch.stop()
    }
    expect((await storedConnection(f, id))?.revocation_reason).toBe('credential_replay')
  })

  it('keeps the first use of a refresh token that a second request claims inside its grace period', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const f = await fixture()
      const c = await connect(f)
      const id = await connectionOf(f, c.access_token)
      const start = Date.now()
      // A request admitted the token and is still in flight when a second
      // request with it claims it ten seconds later and rotates it.
      const credential_hash = await sha256hex(c.refresh_token.slice(4))
      await f.t.run((ctx) =>
        ctx.db.insert('oauth_credential_uses', {
          connection_id: id,
          credential_hash,
          kind: 'refresh_token',
          used_at: new Date(start).toISOString(),
        }),
      )
      vi.setSystemTime(start + 10_000)
      const issued = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      // the grace period ends 60 seconds after the first claim
      vi.setSystemTime(start + 60_000)
      await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])
      await deniedAccess(f, issued.access_token)
    } finally {
      vi.useRealTimers()
    }
  })

  it('issues to a refresh whose token an earlier request admitted but never rotated, however long ago, and starts the grace period at that refresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const f = await fixture()
      const c = await connect(f)
      const id = await connectionOf(f, c.access_token)
      // A request admitted the refresh token ten minutes ago and failed
      // before the provider rotated it.
      const credential_hash = await sha256hex(c.refresh_token.slice(4))
      await f.t.run((ctx) =>
        ctx.db.insert('oauth_credential_uses', {
          connection_id: id,
          credential_hash,
          kind: 'refresh_token',
          used_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        }),
      )
      const issued = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      expect(await projectRows(await mcp(f, issued.access_token, 'list_projects'))).toBeInstanceOf(
        Array,
      )
      vi.setSystemTime(Date.now() + 30_000)
      const again = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
      expect(again.refresh_token).toBe(issued.refresh_token)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives the tokens again only to a request that names their scope, in any order, or none, and refuses another scope without ending anything', async () => {
    const f = await fixture()
    const c = await connect(f)
    const first = await tokens(
      await refresh(f, c.request.clientId, c.refresh_token, { scope: 'qivo:read qivo:write' }),
    )
    expect(first.scope).toBe('qivo:read qivo:write offline_access')
    const narrower = await refresh(f, c.request.clientId, c.refresh_token, { scope: 'qivo:read' })
    expect(narrower.status).toBe(400)
    await oauthRefusal(narrower, ['invalid_scope'])
    expect(await projectRows(await mcp(f, first.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
    const reordered = await tokens(
      await refresh(f, c.request.clientId, c.refresh_token, {
        scope: 'offline_access qivo:write qivo:read',
      }),
    )
    expect(reordered.refresh_token).toBe(first.refresh_token)
    const unnamed = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    expect(unnamed.refresh_token).toBe(first.refresh_token)
  })

  it('stores none of the tokens of a refresh and its retry, nor the refresh token sent, in any table', async () => {
    const f = await fixture()
    const c = await connect(f)
    /** Every stored document, of Qivo's tables and Better Auth's, as JSON. */
    const stored = async () =>
      JSON.stringify([
        await f.t.run(async (ctx) => {
          const rows: unknown[] = []
          for (const table of Object.keys(schema.tables) as TableNames[])
            rows.push(await ctx.db.query(table).collect())
          return rows
        }),
        await runInAuth(f.t, async (ctx) => {
          const rows: unknown[] = []
          for (const table of Object.keys(authSchema.tables) as (keyof typeof authSchema.tables)[])
            rows.push(await ctx.db.query(table).collect())
          return rows
        }),
      ])
    const first = await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    const raw = [c.refresh_token, first.refresh_token, first.access_token].map((token) =>
      token.slice(4),
    )
    for (const token of raw) expect(await stored()).not.toContain(token)
    await tokens(await refresh(f, c.request.clientId, c.refresh_token))
    for (const token of raw) expect(await stored()).not.toContain(token)
  })
})

describe('the access check of every machine call, without the adapter', () => {
  /** How many times a function of the component's adapter ran while `run`
   * ran. Each loads Better Auth, so the checks of every MCP and REST call
   * read their rows through betterAuth/lookups.ts instead. */
  async function adapterCalls(run: () => Promise<unknown>) {
    const spies = Object.values(adapter).map((fn) =>
      vi.spyOn(fn as unknown as { _handler: (...args: never[]) => unknown }, '_handler'),
    )
    try {
      await run()
      return spies.reduce((calls, spy) => calls + spy.mock.calls.length, 0)
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  }

  it('counts a call of any adapter function', async () => {
    const f = await fixture()
    const where = [{ field: '_id', value: f.userId }]
    const calls = () =>
      Promise.all([
        f.t.query(components.betterAuth.adapter.findOne, { model: 'user', where }),
        f.t.query(components.betterAuth.adapter.findMany, {
          model: 'user',
          where,
          paginationOpts: { cursor: null, numItems: 1 },
        }),
      ])
    expect(await adapterCalls(calls)).toBe(2)
  })

  const deleteRow = (f: Fx, table: 'oauthClient' | 'user', id: string) =>
    runInAuth(f.t, async (ctx) => {
      const row =
        table === 'user'
          ? await ctx.db.get(ctx.db.normalizeId('user', id)!)
          : await ctx.db
              .query('oauthClient')
              .withIndex('clientId', (q) => q.eq('clientId', id))
              .unique()
      await ctx.db.delete(row!._id)
    })
  const LIVE = { grant: true, deleting: false, mcp: 200 }
  const INVALID = { grant: false, deleting: false, mcp: 401 }
  it.each([
    ['passes a live grant', async () => {}, LIVE],
    [
      'refuses a grant its person disconnected',
      async (f: Fx, connectionId: string) =>
        f.as.mutation(api.oauthConnections.revoke, { id: connectionId }),
      INVALID,
    ],
    [
      // only the token's own column, which a ban sets on a token whose
      // session had already ended (adminAuth.ts revokeLoginAccess), so that
      // it stays refused after an unban
      'refuses a token Better Auth marked revoked',
      (f: Fx, _: string, __: string, tokenHash: string) =>
        runInAuth(f.t, async (ctx) => {
          const token = await ctx.db
            .query('oauthAccessToken')
            .withIndex('token', (q) => q.eq('token', tokenHash))
            .unique()
          await ctx.db.patch(token!._id, { revoked: Date.now() })
        }),
      INVALID,
    ],
    [
      'refuses a grant whose client Better Auth deleted',
      (f: Fx, _: string, clientId: string) => deleteRow(f, 'oauthClient', clientId),
      INVALID,
    ],
    [
      'refuses a grant whose client was disabled',
      (f: Fx, _: string, clientId: string) => disable(f, clientId),
      INVALID,
    ],
    [
      'refuses a grant whose client lost its resource link',
      (f: Fx, _: string, clientId: string) => unlink(f, clientId),
      INVALID,
    ],
    [
      "says the deletion to a grant its organization's deletion deleted",
      async (f: Fx) => {
        await beginDeletion(f)
        await deleteGrants(f)
      },
      { grant: false, deleting: true, mcp: 403 },
    ],
    [
      'refuses a grant whose seat was removed',
      (f: Fx) => f.t.run((ctx) => ctx.db.delete(f.profile._id)),
      INVALID,
    ],
    [
      'refuses a grant whose seat was deactivated',
      (f: Fx) => f.t.run((ctx) => ctx.db.patch(f.profile._id, { active: false })),
      INVALID,
    ],
    [
      'refuses a grant whose browser session ended',
      // Ending a session schedules usage.ts keepSignIn, which reads the login
      // through the adapter and is no part of a machine call, so it runs first.
      async (f: Fx) => {
        await signOut(f)
        await f.t.finishAllScheduledFunctions(() => {})
      },
      INVALID,
    ],
    ['refuses a grant whose login was deleted', (f: Fx) => deleteRow(f, 'user', f.userId), INVALID],
    [
      'refuses a grant whose login is banned',
      (f: Fx) =>
        runInAuth(f.t, (ctx) =>
          ctx.db.patch(ctx.db.normalizeId('user', f.userId)!, { banned: true }),
        ),
      INVALID,
    ],
  ] as const)('%s', async (_, change, expected) => {
    const f = await fixture()
    const c = await connect(f, READ)
    const args = { tokenHash: await sha256hex(c.access_token.slice(4)), resource: RESOURCE }
    const live = await f.t.query(internal.oauthAccess.lookupAccess, args)
    await change(f, live!.connectionId, c.request.clientId, args.tokenHash)
    let answer = {}
    const calls = await adapterCalls(async () => {
      const grant = await f.t.query(internal.oauthAccess.lookupAccess, args)
      const deleting = await f.t.query(internal.oauthAccess.refusedForDeletion, args)
      const response = await mcp(f, c.access_token, 'list_projects')
      answer = { grant: grant !== null, deleting, mcp: response.status }
    })
    expect({ ...answer, calls }).toEqual({ ...expected, calls: 0 })
  })

  it("reads a personal token's login, and its ban, without the adapter", async () => {
    const f = await fixture()
    const secret = `qvt_${uuid().replace(/-/g, '')}${'0'.repeat(16)}`
    await f.t.run(async (ctx) =>
      ctx.db.insert('mcp_tokens', {
        id: uuid(),
        profile_id: f.profile.id,
        name: 'Personal key',
        token_prefix: 'qvt_1...11111',
        token_hash: await sha256hex(secret),
        access: 'read',
        created_at: new Date().toISOString(),
      }),
    )
    const me = () => http(f.t, '/v1/me', { headers: { Authorization: `Bearer ${secret}` } })
    let status = 0
    expect(await adapterCalls(async () => (status = (await me()).status))).toBe(0)
    expect(status).toBe(200)
    await runInAuth(f.t, (ctx) =>
      ctx.db.patch(ctx.db.normalizeId('user', f.userId)!, { banned: true }),
    )
    expect(await adapterCalls(async () => (status = (await me()).status))).toBe(0)
    expect(status).toBe(401)
  })

  it('finds no login for an id of another table, or for a string that is no id', async () => {
    const f = await fixture()
    const ban = (userId: string) => f.t.query(components.betterAuth.lookups.userBan, { userId })
    const session = await runInAuth(f.t, async (ctx) => await ctx.db.query('session').first())
    expect(await ban(f.userId)).not.toBeNull()
    expect(await ban(session!._id)).toBeNull()
    expect(await ban('not an id')).toBeNull()
  })
})

describe('Convex refresh-token compare-and-set adapter', () => {
  it('stores no client for a client id that is a metadata document URL', async () => {
    const f = await fixture()
    const clientId = 'https://client.example.test/oauth/client.json'
    // The document a provider with client discovery would fetch and accept,
    // so that a refusal here means it was never asked for.
    const fetched = vi.fn(async () =>
      Response.json({
        client_id: clientId,
        client_name: 'Metadata document client',
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: WRITE,
      }),
    )
    vi.stubGlobal('fetch', fetched)
    try {
      const response = await authorize(await authorization(f, clientId))
      expect(JSON.stringify(await json(response))).toContain('invalid_client')
    } finally {
      vi.unstubAllGlobals()
    }
    expect(fetched).not.toHaveBeenCalled()
    const stored = await runInAuth(f.t, async (ctx) => ({
      clients: await ctx.db.query('oauthClient').collect(),
      links: await ctx.db.query('oauthClientResource').collect(),
    }))
    expect(stored).toEqual({ clients: [], links: [] })
    // and the server's metadata offers no such clients
    const metadata = await json(
      await http(f.t, '/.well-known/oauth-authorization-server', { headers: { Origin: APP } }),
    )
    expect(metadata.client_id_metadata_document_supported).toBeUndefined()
  })

  it('revokes a refresh token, and ends the connection when a rotation claimed the token first', async () => {
    const f = await fixture()
    const revoke = (clientId: string, token: string) =>
      http(f.t, '/api/auth/oauth2/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form({ client_id: clientId, token, token_type_hint: 'refresh_token' }),
      })
    const c = await connect(f)
    const revoked = await revoke(c.request.clientId, c.refresh_token)
    expect(revoked.status, await revoked.clone().text()).toBe(200)
    await oauthRefusal(await refresh(f, c.request.clientId, c.refresh_token), ['invalid_grant'])

    // A rotation that claims the token between the revocation's read and its
    // own claim makes the provider delete the tokens of the client and login,
    // which Qivo narrows to this connection (lib/oauthAdapter.ts). Those
    // deletes read through indexes of convex/betterAuth/schema.ts, or the
    // scan check of env.setup.ts fails this case.
    const other = await connect(f)
    const claim = vi
      .spyOn(adapter.incrementOne as unknown as { _handler: () => Promise<null> }, '_handler')
      .mockResolvedValueOnce(null)
    const raced = await revoke(other.request.clientId, other.refresh_token)
    claim.mockRestore()
    expect(raced.status, await raced.clone().text()).toBeLessThan(500)
    const left = await runInAuth(f.t, async (ctx) => ({
      refresh: await ctx.db
        .query('oauthRefreshToken')
        .withIndex('clientId', (q) => q.eq('clientId', other.request.clientId))
        .collect(),
      access: await ctx.db
        .query('oauthAccessToken')
        .withIndex('clientId', (q) => q.eq('clientId', other.request.clientId))
        .collect(),
    }))
    expect(left).toEqual({ refresh: [], access: [] })
    await deniedAccess(f, other.access_token)
  })

  it('retains additional token/client predicates and allows only one concurrent claim of an absent revoked field', async () => {
    const f = await fixture()
    const row = await f.t.mutation(components.betterAuth.adapter.create, {
      input: {
        model: 'oauthRefreshToken',
        data: {
          token: 'stored-hash',
          clientId: 'client-a',
          userId: f.userId,
          referenceId: 'grant-a',
          scopes: ['qivo:read'],
          expiresAt: Date.now() + 60_000,
        },
      },
    })
    expect(row.revoked).toBeUndefined()
    // The where clause and the writes of Better Auth 1.7's rotation
    // (oauth-provider createRefreshToken), with Qivo's own predicates.
    const guards = [
      { field: '_id' as const, value: row._id as string },
      { field: 'revoked' as const, operator: 'eq' as const, value: null },
      { field: 'userId' as const, value: f.userId },
      { field: 'referenceId' as const, value: 'grant-a' },
    ]
    const claim = (extra: { field: 'token' | 'clientId'; value: string }[]) => {
      const now = Date.now()
      return f.t.mutation(components.betterAuth.adapter.incrementOne, {
        input: {
          model: 'oauthRefreshToken',
          where: [...guards, ...extra],
          increment: {},
          set: { revoked: now, rotatedAt: now },
        },
      })
    }
    for (const wrong of [
      { field: 'token' as const, value: 'wrong-hash' },
      { field: 'clientId' as const, value: 'client-b' },
    ]) {
      // A null result is the provider's cue to answer invalid_grant.
      expect(await claim([wrong])).toBeNull()
      const unchanged = await f.t.query(components.betterAuth.adapter.findOne, {
        model: 'oauthRefreshToken',
        where: [{ field: '_id', value: row._id as string }],
      })
      expect(unchanged?.revoked).toBeUndefined()
    }
    const right = [
      { field: 'token' as const, value: 'stored-hash' },
      { field: 'clientId' as const, value: 'client-a' },
    ]
    const outcomes = await Promise.all([claim(right), claim(right)])
    expect(outcomes.filter((outcome) => outcome !== null)).toHaveLength(1)
    const claimed = await f.t.query(components.betterAuth.adapter.findOne, {
      model: 'oauthRefreshToken',
      where: [{ field: '_id', value: row._id as string }],
    })
    expect(claimed?.revoked).toBeTypeOf('number')
    expect(claimed?.rotatedAt).toBe(claimed?.revoked)
    // A claimed token is not claimed again.
    expect(await claim(right)).toBeNull()
  })
})

describe('OAuth smoke cleanup', () => {
  it('refuses production, mismatched deployments, names and client ownership without deleting connections', async () => {
    const f = await fixture()
    const name = `Qivo OAuth smoke ${uuid()}`
    const own = await connect(f, WRITE, await register(f, WRITE, name))
    const other = await connect(f)
    const args = { expected_site_url: APP, client_id: own.request.clientId, client_name: name }
    await expectRefusal(
      f.t.mutation(internal.internal.oauthSmoke.cleanup, {
        ...args,
        expected_site_url: 'http://localhost:5198',
      }),
      'rule',
      /exact localhost/,
    )
    await expectRefusal(
      f.t.mutation(internal.internal.oauthSmoke.cleanup, {
        ...args,
        client_name: 'Ordinary client',
      }),
      'rule',
      /uniquely named/,
    )
    await expectRefusal(
      f.t.mutation(internal.internal.oauthSmoke.cleanup, {
        ...args,
        client_id: other.request.clientId,
      }),
      'rule',
      /does not match/,
    )
    process.env.SITE_URL = 'https://qivo.io'
    try {
      await expectRefusal(
        f.t.mutation(internal.internal.oauthSmoke.cleanup, {
          ...args,
          expected_site_url: 'https://qivo.io',
        }),
        'rule',
        /exact localhost/,
      )
    } finally {
      process.env.SITE_URL = APP
    }
    expect(await connectedApps(f.as)).toHaveLength(2)
    expect(await projectRows(await mcp(f, own.access_token, 'list_projects'))).toBeInstanceOf(Array)
  })

  it('takes an app served at the IPv6 loopback address and no other host', async () => {
    const t = newT()
    const cleanup = (site: string) => {
      process.env.SITE_URL = site
      return t.mutation(internal.internal.oauthSmoke.cleanup, {
        expected_site_url: site,
        client_id: 'client-a',
        client_name: 'Ordinary client',
      })
    }
    try {
      // past the site check, the name check refuses the ordinary client
      await expectRefusal(cleanup('http://[::1]:5241'), 'rule', /uniquely named/)
      for (const site of [
        'http://localhost.example.com:5241',
        'http://203.0.113.7:5241',
        'http://[2001:db8::1]:5241',
      ])
        await expectRefusal(cleanup(site), 'rule', /exact localhost/)
    } finally {
      process.env.SITE_URL = APP
    }
  })

  it('deletes only the named smoke client and its credentials and preserves another connected app', async () => {
    const f = await fixture()
    const name = `Qivo OAuth smoke ${uuid()}`
    const own = await connect(f, WRITE, await register(f, WRITE, name))
    const other = await connect(f)
    expect(
      await f.t.mutation(internal.internal.oauthSmoke.cleanup, {
        expected_site_url: APP,
        client_id: own.request.clientId,
        client_name: name,
      }),
    ).toBe(true)
    const connections = await connectedApps(f.as)
    expect(connections).toHaveLength(1)
    expect(connections[0].clientId).toBe(other.request.clientId)
    for (const model of [
      'oauthClient',
      'oauthAccessToken',
      'oauthRefreshToken',
      'oauthConsent',
    ] as const) {
      const removed = await f.t.query(components.betterAuth.adapter.findOne, {
        model,
        where: [{ field: 'clientId', value: own.request.clientId }],
      })
      expect(removed).toBeNull()
    }
    const uses = await f.t.run((ctx) => ctx.db.query('oauth_credential_uses').collect())
    expect(uses.every((use) => use.connection_id === connections[0].id)).toBe(true)
    await deniedAccess(f, own.access_token)
    expect(await projectRows(await mcp(f, other.access_token, 'list_projects'))).toBeInstanceOf(
      Array,
    )
  })
})

/* The nightly cleanup of connection requests that no app completed
 * (oauthRegistrations.ts sweepRequests), and the client cleanup after it. */
describe('the nightly cleanup of connection requests', () => {
  const DEFAULTS = { ...REQUEST_CLEANUP }
  afterEach(() => {
    vi.useRealTimers()
    Object.assign(REQUEST_CLEANUP, DEFAULTS)
  })
  /** Sets the clock to `ms` after `start`. */
  const clockAt = (start: number, ms: number) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start + ms)
  }
  /** The id of the connection stored last. */
  const newest = async (f: Fx) => {
    const rows = await f.t.run((ctx) => ctx.db.query('oauth_connections').collect())
    return rows[rows.length - 1].id
  }
  /** The stored connections' ids, and the connection of each code or
   * refresh token hash. */
  const stored = (f: Fx) =>
    f.t.run(async (ctx) => ({
      connections: (await ctx.db.query('oauth_connections').collect()).map((row) => row.id).sort(),
      uses: (await ctx.db.query('oauth_credential_uses').collect()).map((use) => use.connection_id),
    }))
  /** The connection each Better Auth consent names. */
  const consents = (f: Fx) =>
    runInAuth(f.t, async (ctx) =>
      (await ctx.db.query('oauthConsent').collect()).map((consent) => consent.referenceId).sort(),
    )
  const clients = (f: Fx) =>
    runInAuth(f.t, async (ctx) =>
      (await ctx.db.query('oauthClient').collect()).map((client) => client.clientId).sort(),
    )
  /** One run of the cleanup, every leg of it. */
  const cleanup = async (f: Fx) => {
    await f.t.mutation(internal.oauthRegistrations.sweepRequests, {})
    await f.t.finishAllScheduledFunctions(() => {})
  }

  it('deletes a request no app completed an hour after it ran out, approved or only opened, with its code hashes and consent, and keeps every connection an app collected', async () => {
    const f = await fixture()
    const start = Date.now()
    // approved, and its app never exchanged the code
    await codeFor(await authorization(f, await register(f)))
    const approved = await newest(f)
    // the connect page opened, and nobody chose Connect
    const opened = await authorization(f, await register(f))
    await f.as.mutation(api.oauthConnections.getContext, { oauth_query: await consentPage(opened) })
    const kept = await connect(f)
    const keptId = await connectionOf(f, kept.access_token)
    const ended = await connect(f)
    const endedId = await connectionOf(f, ended.access_token)
    await f.as.mutation(api.oauthConnections.revoke, { id: endedId })
    expect((await stored(f)).connections).toHaveLength(4)
    expect(await consents(f)).toEqual([approved, keptId, endedId].sort())
    // approved 50 minutes on, so it can still finish at the run
    clockAt(start, 50 * 60_000)
    await codeFor(await authorization(f, await register(f)))
    const recent = await newest(f)
    clockAt(start, 75 * 60_000)
    await cleanup(f)
    const after = await stored(f)
    expect(after.connections).toEqual([keptId, endedId, recent].sort())
    expect(new Set(after.uses)).toEqual(new Set([keptId, endedId, recent]))
    expect(await consents(f)).toEqual([keptId, endedId, recent].sort())
    // the client cleanup then deletes every client no app connected through
    clockAt(start, OAUTH_UNUSED_CLIENT_TTL_MS + 2 * 3_600_000)
    await cleanup(f)
    await f.t.mutation(internal.oauthRegistrations.sweepClients, {})
    await f.t.finishAllScheduledFunctions(() => {})
    expect(await clients(f)).toEqual([kept.request.clientId, ended.request.clientId].sort())
  })

  it('deletes a backlog larger than a leg over several legs', async () => {
    const f = await fixture()
    const start = Date.now()
    // each request holds itself, one code hash and one consent
    for (let n = 0; n < 2; n++) await codeFor(await authorization(f, await register(f)))
    REQUEST_CLEANUP.rows = 2
    clockAt(start, 75 * 60_000)
    await f.t.mutation(internal.oauthRegistrations.sweepRequests, {})
    expect((await stored(f)).connections).toHaveLength(2)
    await f.t.finishAllScheduledFunctions(() => {})
    expect(await stored(f)).toEqual({ connections: [], uses: [] })
    expect(await consents(f)).toEqual([])
  })

  it('deletes a backlog of more requests than a leg may read over several legs', async () => {
    const f = await fixture()
    const start = Date.now()
    for (let n = 0; n < 2; n++) await codeFor(await authorization(f, await register(f)))
    // less than one request, so a leg reads one and stops
    REQUEST_CLEANUP.bytes = 1
    clockAt(start, 75 * 60_000)
    await f.t.mutation(internal.oauthRegistrations.sweepRequests, {})
    expect((await stored(f)).connections).toHaveLength(1)
    await f.t.finishAllScheduledFunctions(() => {})
    expect(await stored(f)).toEqual({ connections: [], uses: [] })
  })
})

/* An assistant's connection request runs out 10 minutes after it was
 * signed. The steps of a connection taken from a page whose request ran out
 * are refused in the app's words for it, and what a person can do on that
 * page without the request still works. */
describe('a connection request that runs out', () => {
  const REQUEST_INVALID = 'This connection request is invalid or expired. Reconnect from your app.'
  const RUN_OUT_MS = 11 * 60_000

  // Lettermint's network boundary, so the reset and confirmation links go out
  let mail: ReturnType<typeof vi.fn<(input: unknown, init?: { body?: string }) => Promise<unknown>>>
  beforeEach(() => {
    vi.stubEnv('LETTERMINT_API_KEY', 'test-only-project-token')
    vi.stubEnv('MAIL_FROM', 'no-reply@qivo.io')
    mail = vi.fn(async () => ({
      ok: true,
      json: async () => ({ message_id: 'test-only-message' }),
    }))
    vi.stubGlobal('fetch', mail)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  /* The signed requests of the connection page a signed-out browser is sent
   * to, and of the approval screen. */
  async function connectionPages(f: Fx) {
    const request = await authorization(f, await register(f))
    const consent = await consentPage(request)
    await f.as.mutation(api.oauthConnections.getContext, { oauth_query: consent })
    const signIn = new URL((await json(await authorize(request, false))).url as string).search
    return { signIn: signIn.slice(1), consent }
  }
  type Pages = Awaited<ReturnType<typeof connectionPages>>

  /* POSTs `values` to `path` as the app does from the connection page, whose
   * OAuth client adds the page's signed request, with the session `cookie`. */
  const fromConnectPage = (f: Fx, path: string, values: Json, cookie = '') =>
    http(f.t, `/api/auth${path}`, {
      ...body(values),
      headers: { 'Content-Type': 'application/json', Origin: APP, 'better-auth-cookie': cookie },
    })

  /* Runs `send` 11 minutes after the requests were signed. */
  async function afterTheyRanOut<R>(send: () => Promise<R>): Promise<R> {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + RUN_OUT_MS })
    try {
      return await send()
    } finally {
      vi.useRealTimers()
    }
  }

  const steps = [
    {
      step: 'a password sign-in',
      send: (f: Fx, pages: Pages) =>
        fromConnectPage(f, '/sign-in/email', {
          email: f.profile.email,
          password: PASSWORD,
          oauth_query: pages.signIn,
        }),
      // resumes the authorization at the approval screen
      inTime: (result: Json) =>
        expect(new URL(result.url as string).pathname).toBe('/app/~/connect'),
    },
    {
      step: 'creating an account',
      send: (f: Fx, pages: Pages) =>
        fromConnectPage(f, '/sign-up/email', {
          email: 'new.person@example.test',
          password: PASSWORD,
          name: 'New Person',
          callbackURL: `${APP}/app/~/connect?${pages.signIn}`,
          oauth_query: pages.signIn,
        }),
      inTime: (result: Json) => expect((result.user as Json).email).toBe('new.person@example.test'),
    },
    {
      step: 'Connect on the approval screen',
      send: (f: Fx, pages: Pages) =>
        fromConnectPage(
          f,
          '/oauth2/consent',
          { accept: true, oauth_query: pages.consent },
          f.cookie,
        ),
      inTime: (result: Json) => {
        const granted = new URL(result.url as string)
        expect(`${granted.origin}${granted.pathname}`).toBe(REDIRECT)
        expect(granted.searchParams.get('code')).toBeTruthy()
      },
    },
  ]

  it.each(steps)(
    'refuses $step from a request that ran out, in the words for an invalid or expired request',
    async ({ send }) => {
      const f = await fixture()
      const pages = await connectionPages(f)
      const answer = await afterTheyRanOut(() => send(f, pages))
      expect(answer.status).toBe(400)
      expect(answer.headers.get('set-better-auth-cookie')).toBeNull()
      expect(await json(answer)).toEqual({
        error: 'invalid_request',
        error_description: REQUEST_INVALID,
      })
    },
  )

  it.each(steps)('takes $step from a request in time as before', async ({ send, inTime }) => {
    const f = await fixture()
    const answer = await send(f, await connectionPages(f))
    const result = await json(answer)
    expect(answer.status, JSON.stringify(result)).toBe(200)
    inTime(result)
  })

  it('sets a new password from a reset link asked for and opened on a connection page whose request ran out', async () => {
    const f = await fixture()
    const pages = await connectionPages(f)
    const newPassword = 'Hermetic replacement password 271828!'
    await afterTheyRanOut(async () => {
      const asked = await fromConnectPage(f, '/request-password-reset', {
        email: f.profile.email,
        redirectTo: `${APP}/app/~/connect?${pages.signIn}&reset=1`,
        oauth_query: pages.signIn,
      })
      expect(asked.status, await asked.clone().text()).toBe(200)
      const letter = JSON.parse(String(mail.mock.lastCall?.[1]?.body)) as { text: string }
      const link = new URL(letter.text.match(/https?:\/\/\S+/)![0])
      const landing = await http(f.t, `${link.pathname}${link.search}`)
      const page = new URL(landing.headers.get('location')!)
      expect(page.pathname).toBe('/app/~/connect')
      const reset = await fromConnectPage(f, '/reset-password', {
        newPassword,
        token: page.searchParams.get('token')!,
        oauth_query: pages.signIn,
      })
      expect(reset.status, await reset.clone().text()).toBe(200)
    })
    const signedIn = await fromConnectPage(f, '/sign-in/email', {
      email: f.profile.email,
      password: newPassword,
    })
    expect(signedIn.status).toBe(200)
  })

  it('verifies a signup with the password after the connection expires without resuming it', async () => {
    const f = await fixture()
    const { signIn } = await connectionPages(f)
    const email = 'new.person@example.test'
    const page = `${APP}/app/~/connect?${signIn}`
    const details = { email, callbackURL: `${page}#verify`, oauth_query: signIn }
    const signup = await fromConnectPage(f, '/sign-up/email', {
      ...details,
      password: PASSWORD,
      name: 'New Person',
    })
    expect(signup.status).toBe(200)
    const letter = JSON.parse(String(mail.mock.lastCall?.[1]?.body)) as { text: string }
    const [url, verificationToken] = letter.text.match(/https?:\/\/\S+/)![0].split('#verify?token=')
    expect(url).toBe(page)
    await afterTheyRanOut(async () => {
      const verify = () => http(f.t, `/api/auth/verify-email?token=${verificationToken}`)
      const complete = (password: string) =>
        fromConnectPage(f, '/sign-in/email', { ...details, password, verificationToken })
      expect(await json(await verify())).toMatchObject({ passwordRequired: true, user: { email } })
      const wrong = await complete('wrong password')
      expect.soft((await json(wrong)).code).toBe('INVALID_EMAIL_OR_PASSWORD')
      expect(wrong.headers.get('set-better-auth-cookie')).toBeNull()
      expect((await json(await verify())).passwordRequired).toBe(true)
      const signedIn = await complete(PASSWORD)
      expect(signedIn.status).toBe(200)
      expect(signedIn.headers.get('set-better-auth-cookie')).toContain('.session_token=')
      expect(signedIn.headers.get('location')).toBeNull()
      const result = await json(signedIn)
      expect(result).toMatchObject({ redirect: false, user: { email, emailVerified: true } })
      expect(result.url).toBeUndefined()
      expect(mail).toHaveBeenCalledOnce()
    })
  })

  it('resumes the signed connection after verifying a replacement with the password', async () => {
    const f = await fixture()
    const { signIn } = await connectionPages(f)
    await f.t.mutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: 'user',
        where: [{ field: '_id', value: f.userId }],
        update: { emailVerified: false },
      },
    })
    const page = `${APP}/app/~/connect?${signIn}`
    const response = await fromConnectPage(f, '/sign-in/email', {
      email: f.profile.email,
      password: PASSWORD,
      callbackURL: `${page}#verify`,
      oauth_query: signIn,
    })
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({
      token: null,
      user: { email: f.profile.email, emailVerified: false },
    })
    const letter = JSON.parse(String(mail.mock.lastCall?.[1]?.body)) as { text: string }
    const [url, fragment] = letter.text.match(/https?:\/\/\S+/)![0].split('#')
    expect(url).toBe(page)
    expect(fragment).toMatch(/^verify\?token=[\w.-]+$/)
    const signedIn = await fromConnectPage(f, '/sign-in/email', {
      email: f.profile.email,
      password: PASSWORD,
      callbackURL: `${page}#verify`,
      oauth_query: signIn,
      verificationToken: fragment.slice('verify?token='.length),
    })
    expect(signedIn.status).toBe(200)
    expect(signedIn.headers.get('set-better-auth-cookie')).toContain('.session_token=')
    expect(new URL((await json(signedIn)).url as string).pathname).toBe('/app/~/connect')
    expect(mail).toHaveBeenCalledOnce()
  })

  it('sends a confirmation email asked for on a connection page whose request ran out', async () => {
    const f = await fixture()
    const pages = await connectionPages(f)
    // the confirm screen is for a login whose address is not confirmed yet
    await f.t.mutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: 'user',
        where: [{ field: '_id', value: f.userId }],
        update: { emailVerified: false },
      },
    })
    const sent = await afterTheyRanOut(() =>
      fromConnectPage(
        f,
        '/send-verification-email',
        {
          email: f.profile.email,
          callbackURL: `${APP}/app/~/connect?${pages.signIn}`,
          oauth_query: pages.signIn,
        },
        f.cookie,
      ),
    )
    expect(sent.status, await sent.clone().text()).toBe(200)
    const letter = JSON.parse(String(mail.mock.lastCall?.[1]?.body)) as { to: string[] }
    expect(letter.to).toEqual([f.profile.email])
  })
})
