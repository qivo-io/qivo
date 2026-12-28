/* Better Auth keeps none of the personal data lib/authData.ts lists, and
 * neither a provider's return nor an authorization the browser opens sets a
 * cookie in the browser. A Google sign-in on the connection page returns to
 * that page's own address, whose value the app checks before it redeems the
 * return. The sign-in cases drive the real auth HTTP handler through Google's
 * and Microsoft's code flows, with only the providers' network boundary
 * mocked, and read the component's raw rows, where an absent field stays
 * absent. */
/// <reference types="vite/client" />

import { createEmailVerificationToken } from 'better-auth/api'
import { hashPassword } from 'better-auth/crypto'
import { generateCodeChallenge } from 'better-auth/oauth2'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, components } from '../_generated/api'
import { createAuthOptions } from '../auth'
import { PROVIDER_TOKEN_FIELDS } from '../lib/authData'
import { mcpResource } from '../lib/oauth'
import { expectRefusal, newT, plantSeat, runInAuth, type T, withOrg } from './helpers.setup'

declare function btoa(value: string): string

const APP = 'http://localhost:5199'
const AUTH_SECRET = 'test-only-auth-data-secret-at-least-32-characters'
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0 Safari/537.36'
const ASSISTANT = 'https://assistant.example.test/callback'
const DAY_MS = 86_400_000
const MICROSOFT_TENANT = '72f988bf-86f1-41af-91ab-2d7cd011db47'
/* Bo's object id in the tenant's directory, which Better Auth 1.7 keys the
 * account by, and the app-specific `sub` that 1.6 keyed it by. */
const MICROSOFT_OID = '00000000-0000-4000-8000-0000000000b0'
const MICROSOFT_SUB = 'microsoft-bo'
const otherMicrosoft = {
  sub: 'second-directory-bo',
  oid: '00000000-0000-4000-8000-0000000000b1',
  tid: '21212121-aaaa-4444-8888-0123456789ab',
  iss: 'https://login.microsoftonline.com/21212121-aaaa-4444-8888-0123456789ab/v2.0',
}

const base64url = (value: object) =>
  btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/* An ID token as the code flow receives it. better-auth decodes it without
 * checking the signature, because it came straight from the token endpoint. */
const idToken = (claims: Record<string, unknown>) =>
  `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url(claims)}.signature`

const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })

/* The providers' side of both code flows. Each token endpoint answers with
 * every credential a provider can return, and Graph answers the photo
 * request, so anything left out of the rows was left out by Qivo. */
function providerNetwork(
  microsoft: Record<string, unknown> = {},
  google: Record<string, unknown> = {},
) {
  return vi.fn(async (input: unknown) => {
    const url = String(input)
    if (url === 'https://oauth2.googleapis.com/token')
      return json({
        token_type: 'Bearer',
        access_token: 'google-access-token',
        refresh_token: 'google-refresh-token',
        expires_in: 3599,
        refresh_token_expires_in: 86_400,
        scope: 'openid https://www.googleapis.com/auth/userinfo.email',
        id_token: idToken({
          sub: 'google-ana',
          iss: 'https://accounts.google.com',
          email: 'ana@example.test',
          email_verified: true,
          name: 'Ana Example',
          picture: 'https://lh3.googleusercontent.com/a/ana-photo',
          ...google,
        }),
      })
    if (url === 'https://login.microsoftonline.com/common/oauth2/v2.0/token')
      return json({
        token_type: 'Bearer',
        access_token: 'microsoft-access-token',
        refresh_token: 'microsoft-refresh-token',
        expires_in: 3599,
        scope: 'openid profile email',
        id_token: idToken({
          sub: MICROSOFT_SUB,
          oid: MICROSOFT_OID,
          tid: MICROSOFT_TENANT,
          iss: `https://login.microsoftonline.com/${MICROSOFT_TENANT}/v2.0`,
          email: 'bo@example.test',
          // verified here only so the sign-up mails nothing
          email_verified: true,
          name: 'Bo Example',
          ...microsoft,
        }),
      })
    if (url.startsWith('https://graph.microsoft.com/'))
      return new Response('jpeg-bytes', { headers: { 'Content-Type': 'image/jpeg' } })
    return new Response('unexpected request', { status: 500 })
  })
}

/* Every raw row of the three tables the hooks guard. */
const authRows = (t: T) =>
  runInAuth(t, async (ctx) => ({
    users: await ctx.db.query('user').collect(),
    sessions: await ctx.db.query('session').collect(),
    accounts: await ctx.db.query('account').collect(),
  }))

/* Signs in through `provider`'s code flow as a browser does, and answers the
 * authorization URL the browser was sent to and the answer to its return. */
async function signIn(
  t: T,
  provider: 'google' | 'microsoft',
): Promise<{ authorization: URL; callback: Response }> {
  const start = await t.fetch('/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: APP, 'User-Agent': BROWSER },
    body: JSON.stringify({ provider, callbackURL: `${APP}/app` }),
  })
  expect(start.status, await start.clone().text()).toBe(200)
  const authorization = new URL((JSON.parse(await start.text()) as { url: string }).url)
  const state = encodeURIComponent(authorization.searchParams.get('state') ?? '')
  const callback = await t.fetch(`/api/auth/callback/${provider}?code=test-code&state=${state}`, {
    headers: { 'User-Agent': BROWSER, 'X-Forwarded-For': '192.0.2.44' },
  })
  expect(callback.status).toBe(302)
  expect(callback.headers.get('location')).not.toMatch(/error/)
  return { authorization, callback }
}

/* Redeems the one-time token the return's redirect carries, as the app does. */
const redeem = (t: T, callback: Response, cookie = '') =>
  t.fetch('/api/auth/cross-domain/one-time-token/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: APP, 'Better-Auth-Cookie': cookie },
    body: JSON.stringify({
      token: new URL(callback.headers.get('location') ?? '').searchParams.get('ott'),
    }),
  })

let network: ReturnType<typeof providerNetwork>
beforeEach(() => {
  vi.stubEnv('SITE_URL', APP)
  vi.stubEnv('BETTER_AUTH_SECRET', AUTH_SECRET)
  vi.stubEnv('APP_MODE', '')
  vi.stubEnv('GOOGLE_CLIENT_ID', 'test-google-client')
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'test-google-secret')
  vi.stubEnv('MICROSOFT_CLIENT_ID', 'test-microsoft-client')
  vi.stubEnv('MICROSOFT_CLIENT_SECRET', 'test-microsoft-secret')
  network = providerNetwork()
  vi.stubGlobal('fetch', network)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/* The session cookie an answer gives the app's own cookie jar. */
const sessionCookie = (answer: Response) => {
  const cookie = answer.headers
    .get('set-better-auth-cookie')
    ?.match(/__Secure-better-auth\.session_token=[^;]+/)?.[0]
  if (!cookie) throw new Error('the answer gave no session cookie')
  return cookie
}

/* An assistant, registered as MCP clients register. */
async function registerAssistant(t: T) {
  const registered = await t.fetch('/api/auth/oauth2/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Assistant',
      redirect_uris: [ASSISTANT],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  })
  return ((await registered.json()) as { client_id: string }).client_id
}

/* The assistant's authorization request, as the address it opens. */
const assistantRequest = async (client_id: string, extra: Record<string, string> = {}) =>
  new URLSearchParams({
    client_id,
    redirect_uri: ASSISTANT,
    response_type: 'code',
    scope: 'qivo:read',
    state: 'assistant-state',
    code_challenge: await generateCodeChallenge('assistant-verifier-'.repeat(3)),
    code_challenge_method: 'S256',
    resource: mcpResource(),
    ...extra,
  })

describe('sign-in stores no provider tokens, picture or request metadata', () => {
  it('a Google sign-up keeps the login and leaves the provider data out', async () => {
    const t = newT()
    await signIn(t, 'google')
    expect(network.mock.calls.map(([url]) => String(url))).toContain(
      'https://oauth2.googleapis.com/token',
    )
    const { users, sessions, accounts } = await authRows(t)
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({
      email: 'ana@example.test',
      name: 'Ana Example',
      emailVerified: true,
    })
    expect(users[0]).not.toHaveProperty('image')
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({
      providerId: 'google',
      accountId: 'google-ana',
      userId: users[0]._id,
    })
    for (const field of PROVIDER_TOKEN_FIELDS) expect(accounts[0]).not.toHaveProperty(field)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({ userId: users[0]._id })
    expect(sessions[0]).not.toHaveProperty('ipAddress')
    expect(sessions[0]).not.toHaveProperty('userAgent')
  })

  it.each([
    ['google', 'ana@example.test'],
    ['microsoft', 'bo@example.test'],
  ] as const)(
    'the return from %s sets no browser cookie, and its one-time token signs the app in',
    async (provider, email) => {
      const t = newT()
      const { callback } = await signIn(t, provider)
      expect(callback.headers.get('set-cookie')).toBeNull()
      const app = new URL(callback.headers.get('location') ?? '')
      expect(`${app.origin}${app.pathname}`).toBe(`${APP}/app`)
      const verified = await redeem(t, callback)
      expect(verified.status).toBe(200)
      expect(await verified.json()).toMatchObject({ user: { email } })
    },
  )

  it("an authorization opened with a Google sign-in's cookie, its session refreshed two days ago, sets no cookie", async () => {
    const t = newT()
    const f = await withOrg(t)
    const { callback } = await signIn(t, 'google')
    const verified = await redeem(t, callback)
    const { user } = (await verified.json()) as { user: { id: string } }
    // the session cookie a browser still holds from a return that set one
    const cookie = sessionCookie(verified)
    await plantSeat(t, { org_id: f.org.id, auth_user_id: user.id, email: 'ana@example.test' })
    const client_id = await registerAssistant(t)
    const query = await assistantRequest(client_id)
    // Better Auth renews a session last refreshed more than a day ago
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY_MS })
    const authorized = await t.fetch(`/api/auth/oauth2/authorize?${query}`, {
      headers: { Cookie: cookie, 'User-Agent': BROWSER },
    })
    expect(authorized.status).toBe(302)
    expect(authorized.headers.get('set-cookie')).toBeNull()
    const page = new URL(authorized.headers.get('location') ?? '')
    expect(`${page.origin}${page.pathname}`).toBe(`${APP}/app/~/connect`)
    // only a session read from the cookie makes it store the connection request
    expect(await t.run((ctx) => ctx.db.query('oauth_connections').collect())).toMatchObject([
      { auth_user_id: user.id, client_id },
    ])
  })

  it('a returning Google login clears the tokens an older row still held', async () => {
    const t = newT()
    await signIn(t, 'google')
    await runInAuth(t, async (ctx) => {
      const account = await ctx.db.query('account').first()
      if (account === null) throw new Error('the sign-up made no account')
      await ctx.db.patch(account._id, {
        accessToken: 'stored-access-token',
        refreshToken: 'stored-refresh-token',
        idToken: 'stored-id-token',
        accessTokenExpiresAt: Date.now(),
      })
    })
    await signIn(t, 'google')
    const { users, sessions, accounts } = await authRows(t)
    expect(users).toHaveLength(1)
    expect(accounts).toHaveLength(1)
    for (const field of PROVIDER_TOKEN_FIELDS) expect(accounts[0][field]).toBeNull()
    expect(sessions).toHaveLength(2)
    for (const session of sessions) {
      expect(session).not.toHaveProperty('ipAddress')
      expect(session).not.toHaveProperty('userAgent')
    }
  })

  it('keeps only the current verified Google hosted domain on the account and out of the session', async () => {
    const t = newT()
    const login = async (claims: Record<string, unknown>) => {
      vi.stubGlobal('fetch', providerNetwork({}, claims))
      const { callback } = await signIn(t, 'google')
      const verified = await redeem(t, callback)
      expect(verified.status).toBe(200)
      expect(await verified.text()).not.toContain('work.example')
      const { accounts } = await authRows(t)
      expect(accounts).toHaveLength(1)
      for (const field of PROVIDER_TOKEN_FIELDS) expect(accounts[0][field] ?? null).toBeNull()
      return accounts[0].googleHostedDomain
    }
    expect(await login({ hd: 'WORK.example' })).toBe('work.example')
    expect(await login({ hd: 'other.work.example' })).toBe('other.work.example')
    expect(await login({})).toBeUndefined()
    expect(await login({ hd: 'work.example', iss: 'https://other.example' })).toBeUndefined()
    expect(await login({ hd: 'work.example', email_verified: false })).toBeUndefined()
    expect(await login({ hd: 'work.example', iss: 'accounts.google.com' })).toBe('work.example')
  })

  it('Microsoft asks only for the OpenID scopes and keeps no photo', async () => {
    const t = newT()
    const { authorization } = await signIn(t, 'microsoft')
    expect(authorization.searchParams.get('scope')).toBe('openid profile email')
    expect(createAuthOptions({} as never).socialProviders.microsoft).toMatchObject({
      disableDefaultScope: true,
      disableProfilePhoto: true,
    })
    const { users, accounts } = await authRows(t)
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({ email: 'bo@example.test', name: 'Bo Example' })
    expect(users[0]).not.toHaveProperty('image')
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({
      providerId: 'microsoft',
      accountId: MICROSOFT_OID,
      microsoftTenantId: MICROSOFT_TENANT,
    })
    for (const field of PROVIDER_TOKEN_FIELDS) expect(accounts[0]).not.toHaveProperty(field)
  })

  it('signs in without a tenant when the token names none it can trust, and records none', async () => {
    for (const claims of [
      { tid: undefined },
      { iss: 'https://login.microsoftonline.com/00000000-0000-4000-8000-000000000999/v2.0' },
    ]) {
      const t = newT()
      vi.stubGlobal('fetch', providerNetwork(claims))
      await signIn(t, 'microsoft')
      const { accounts } = await authRows(t)
      expect(accounts).toHaveLength(1)
      expect(accounts[0].accountId).toBe(MICROSOFT_OID)
      expect(accounts[0]).not.toHaveProperty('microsoftTenantId')
    }
  })

  it('keeps the verified Microsoft tenant for the same object when a return omits it', async () => {
    const t = newT()
    await signIn(t, 'microsoft')
    expect((await authRows(t)).accounts[0].microsoftTenantId).toBe(MICROSOFT_TENANT)
    vi.stubGlobal('fetch', providerNetwork({ tid: undefined }))
    await signIn(t, 'microsoft')
    const { accounts } = await authRows(t)
    expect(accounts).toHaveLength(1)
    expect(accounts[0].microsoftTenantId).toBe(MICROSOFT_TENANT)
  })

  /* A user and the Microsoft account Better Auth 1.6 stored for them, keyed by `sub`. */
  const microsoftLogin = (t: T, accountId: string, email = 'bo@example.test') =>
    runInAuth(t, async (ctx) => {
      const at = Date.now()
      const userId = await ctx.db.insert('user', {
        name: 'Bo Example',
        email,
        emailVerified: true,
        createdAt: at,
        updatedAt: at,
      })
      await ctx.db.insert('account', {
        accountId,
        providerId: 'microsoft',
        userId,
        createdAt: at,
        updatedAt: at,
      })
      return userId
    })

  it('moves a Microsoft account from sub to oid at the next sign-in, whatever the email says', async () => {
    const t = newT()
    const userId = await microsoftLogin(t, MICROSOFT_SUB)
    // Entra does not verify the email claim, and this one changed since.
    vi.stubGlobal('fetch', providerNetwork({ email: 'bo.new@example.test', email_verified: false }))
    await signIn(t, 'microsoft')
    const { users, sessions, accounts } = await authRows(t)
    expect(users.map((user) => user._id)).toEqual([userId])
    expect(accounts).toHaveLength(1)
    expect(accounts[0]).toMatchObject({
      accountId: MICROSOFT_OID,
      userId,
      microsoftTenantId: MICROSOFT_TENANT,
    })
    expect(sessions.map((session) => session.userId)).toEqual([userId])
  })

  it('leaves a sub-keyed account alone when another account already has the oid', async () => {
    const t = newT()
    const old = await microsoftLogin(t, MICROSOFT_SUB, 'bo.old@example.test')
    const current = await microsoftLogin(t, MICROSOFT_OID)
    await signIn(t, 'microsoft')
    const { sessions, accounts } = await authRows(t)
    expect(accounts.find((account) => account.userId === old)?.accountId).toBe(MICROSOFT_SUB)
    expect(accounts.find((account) => account.userId === current)?.accountId).toBe(MICROSOFT_OID)
    expect(sessions.map((session) => session.userId)).toEqual([current])
  })

  it('linking Google to a password login leaves the password account as it was', async () => {
    const t = newT()
    const credential = await runInAuth(t, async (ctx) => {
      const at = Date.now()
      const userId = await ctx.db.insert('user', {
        name: 'Ana Example',
        email: 'ana@example.test',
        emailVerified: true,
        createdAt: at,
        updatedAt: at,
      })
      const id = await ctx.db.insert('account', {
        accountId: userId,
        providerId: 'credential',
        userId,
        password: 'salt:test-only-password-hash',
        createdAt: at,
        updatedAt: at,
      })
      return await ctx.db.get(id)
    })
    await signIn(t, 'google')
    const { users, accounts } = await authRows(t)
    expect(users).toHaveLength(1)
    expect(accounts).toHaveLength(2)
    expect(accounts.find((account) => account.providerId === 'credential')).toEqual(credential)
    const google = accounts.find((account) => account.providerId === 'google')
    expect(google).toMatchObject({ accountId: 'google-ana', userId: users[0]._id })
    for (const field of PROVIDER_TOKEN_FIELDS) expect(google).not.toHaveProperty(field)
  })

  it('passes writes that carry no provider data through unchanged', async () => {
    const hooks = createAuthOptions({} as never).databaseHooks
    const at = new Date()
    expect(
      await hooks.account.create.before({
        id: 'account-1',
        accountId: 'user-1',
        providerId: 'credential',
        userId: 'user-1',
        password: 'salt:hash',
        createdAt: at,
        updatedAt: at,
      }),
    ).toBeUndefined()
    // a password change or reset
    expect(
      await hooks.account.update.before({ password: 'salt:new-hash', updatedAt: at }),
    ).toBeUndefined()
    // a ban, an email confirmation
    expect(await hooks.user.update.before({ banned: true, updatedAt: at })).toBeUndefined()
    expect(await hooks.user.update.before({ emailVerified: true })).toBeUndefined()
    // and the writes that do carry some
    expect(await hooks.account.update.before({ accessToken: 'fresh', scope: 'openid' })).toEqual({
      data: {
        accessToken: null,
        refreshToken: null,
        idToken: null,
        accessTokenExpiresAt: null,
        refreshTokenExpiresAt: null,
        scope: 'openid',
      },
    })
    expect(await hooks.user.update.before({ image: 'https://example.test/me.png' })).toEqual({
      data: { image: null },
    })
  })

  it('serves none of the routes that answer from stored provider tokens', async () => {
    const t = newT()
    const request = (path: string, method: string) =>
      t.fetch(`/api/auth${path}`, {
        method,
        headers: { Origin: APP, 'Content-Type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify({ providerId: 'google' }) } : {}),
      })
    expect((await request('/get-access-token', 'POST')).status).toBe(404)
    expect((await request('/refresh-token', 'POST')).status).toBe(404)
    expect((await request('/account-info', 'GET')).status).toBe(404)
    // the session route beside them still answers
    expect((await request('/get-session', 'GET')).status).toBe(200)
  })
})

/* What a browser sends when it opens a page. Better Auth answers it with a
 * redirect, and a request from the app's code with JSON. */
const PAGE = {
  'User-Agent': BROWSER,
  Accept: 'text/html,application/xhtml+xml',
  'Sec-Fetch-Mode': 'navigate',
}
/* What the app sends, with its own cookie jar. */
const fromApp = (cookie = '') => ({
  'Content-Type': 'application/json',
  Origin: APP,
  'User-Agent': BROWSER,
  'Better-Auth-Cookie': cookie,
})
const SIGN_IN_VALUE = '0123456789abcdef'.repeat(4)

/* Ana, who signs in with Google, with a seat in an organization. Answers her
 * login and the session cookie of that first sign-in. */
async function anaWithSeat(t: T) {
  const f = await withOrg(t)
  const verified = await redeem(t, (await signIn(t, 'google')).callback)
  const { user } = (await verified.json()) as { user: { id: string } }
  await plantSeat(t, { org_id: f.org.id, auth_user_id: user.id, email: 'ana@example.test' })
  return { userId: user.id, cookie: sessionCookie(verified) }
}

/* The browser opens the assistant's authorization `query`, which sends it to
 * the connection page to sign in, and answers that page's signed request.
 * `cookie` is a session cookie the browser holds for the API's domain. */
async function openAuthorization(t: T, query: URLSearchParams, cookie?: string) {
  const authorized = await t.fetch(`/api/auth/oauth2/authorize?${query}`, {
    headers: { ...PAGE, ...(cookie ? { Cookie: cookie } : {}) },
  })
  expect(authorized.status).toBe(302)
  const page = new URL(authorized.headers.get('location') ?? '')
  expect(where(page)).toBe(`${APP}/app/~/connect`)
  return page.search.slice(1)
}

/* The return address the app gives a sign-in from the connection page whose
 * signed request is `signed`. */
const callbackFor = (signed: string) =>
  new URL(`${APP}/app/~/connect?${signed}&qivo_sign_in=${SIGN_IN_VALUE}`)

/* The connection page whose signed request is `signed` starts a Google
 * sign-in, as the app does. */
function clickGoogle(t: T, signed: string) {
  const callbackURL = callbackFor(signed).href
  return t.fetch('/api/auth/sign-in/social', {
    method: 'POST',
    headers: fromApp(),
    // the app's OAuth client adds the page's signed request to every POST
    body: JSON.stringify({
      provider: 'google',
      callbackURL,
      errorCallbackURL: callbackURL,
      oauth_query: signed,
    }),
  })
}

/* Google sends the browser back from the sign-in that `clicked` started.
 * Answers the address it lands on. */
async function returnFromGoogle(t: T, clicked: Response) {
  expect(clicked.status, await clicked.clone().text()).toBe(200)
  const state = new URL(((await clicked.json()) as { url: string }).url).searchParams.get('state')
  const returned = await t.fetch(
    `/api/auth/callback/google?code=test-code&state=${encodeURIComponent(state ?? '')}`,
    { headers: PAGE },
  )
  expect(returned.status).toBe(302)
  return new URL(returned.headers.get('location') ?? '')
}

/* The app redeems the one-time token at `landing`. It takes the token and the
 * value out of the address, and its OAuth client sends the signed request
 * that remains, or `oauthQuery` in its place. */
function redeemAt(t: T, landing: URL, oauthQuery?: string) {
  const page = new URL(landing)
  page.searchParams.delete('ott')
  page.searchParams.delete('qivo_sign_in')
  return t.fetch('/api/auth/cross-domain/one-time-token/verify', {
    method: 'POST',
    headers: fromApp(),
    body: JSON.stringify({
      token: landing.searchParams.get('ott'),
      oauth_query: oauthQuery ?? page.search.slice(1),
    }),
  })
}

/* The whole round trip, in time: the redemption resumes the authorization. */
async function connectWithGoogle(t: T, query: URLSearchParams, cookie?: string) {
  const signed = await openAuthorization(t, query, cookie)
  const returned = await returnFromGoogle(t, await clickGoogle(t, signed))
  const redeemed = await redeemAt(t, returned)
  expect(redeemed.status, await redeemed.clone().text()).toBe(200)
  const resumed = (await redeemed.json()) as { redirect: boolean; url: string }
  expect(resumed.redirect).toBe(true)
  return {
    signed: new URLSearchParams(signed),
    callbackURL: callbackFor(signed),
    returned,
    cookie: sessionCookie(redeemed),
    resumed: new URL(resumed.url),
  }
}

/* Ana approves the request the consent page at `page` shows. */
async function approve(t: T, cookie: string, page: URL) {
  const accepted = await t.fetch('/api/auth/oauth2/consent', {
    method: 'POST',
    headers: fromApp(cookie),
    body: JSON.stringify({ accept: true, oauth_query: page.search.slice(1) }),
  })
  expect(accepted.status, await accepted.clone().text()).toBe(200)
  return new URL(((await accepted.json()) as { url: string }).url)
}

const where = (url: URL) => `${url.origin}${url.pathname}`

/* The app's words for a connection request that is invalid or has run out. */
const REQUEST_INVALID = 'This connection request is invalid or expired. Reconnect from your app.'
const MINUTE = 60_000
/* `signed` with its scope changed, which its signature covers. */
const changed = (signed: string) => {
  const query = new URLSearchParams(signed)
  query.set('scope', 'qivo:read qivo:write')
  return query.toString()
}

/* Every lookup of a sign-in's state deletes the states that ran out, and a
   return whose state is gone has lost the app's own error address. */
describe('a Google return whose sign-in Better Auth no longer holds', () => {
  it("goes to the app's sign-in screen with its error code alone, and sets no cookie", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = newT()
    const callbackURL = `${APP}/app?qivo_sign_in=${SIGN_IN_VALUE}`
    const started = await t.fetch('/api/auth/sign-in/social', {
      method: 'POST',
      headers: fromApp(),
      body: JSON.stringify({ provider: 'google', callbackURL, errorCallbackURL: callbackURL }),
    })
    expect(started.status, await started.clone().text()).toBe(200)
    const state = new URL(((await started.json()) as { url: string }).url).searchParams.get('state')
    vi.setSystemTime(Date.now() + 11 * 60_000)
    await t.fetch('/api/auth/callback/google?code=test-code&state=another-sign-in', {
      headers: PAGE,
    })
    const returned = await t.fetch(
      `/api/auth/callback/google?code=test-code&state=${encodeURIComponent(state ?? '')}`,
      { headers: PAGE },
    )
    expect(returned.status).toBe(302)
    expect(returned.headers.get('location')).toBe(`${APP}/app?error=state_mismatch`)
    expect(returned.headers.get('set-cookie')).toBeNull()
  })
})

describe('a Google sign-in on the connection page', () => {
  it('returns to the connection page with its value, and the redemption resumes the authorization at consent for the person who signed in', async () => {
    const t = newT()
    const { userId } = await anaWithSeat(t)
    const client_id = await registerAssistant(t)
    const { callbackURL, returned, cookie, resumed } = await connectWithGoogle(
      t,
      await assistantRequest(client_id),
    )
    expect(where(returned)).toBe(where(callbackURL))
    expect(returned.searchParams.get('ott')).toMatch(/^[\w-]{32}$/)
    returned.searchParams.delete('ott')
    expect([...returned.searchParams]).toEqual([...callbackURL.searchParams])
    expect(where(resumed)).toBe(`${APP}/app/~/connect`)
    expect(await t.run((ctx) => ctx.db.query('oauth_connections').collect())).toMatchObject([
      { auth_user_id: userId, client_id },
    ])
    const granted = await approve(t, cookie, resumed)
    expect(where(granted)).toBe(ASSISTANT)
    expect(granted.searchParams.get('code')).toMatch(/.+/)
  })

  it('asks a signed-in browser to sign in again, and does not ask again after the Google sign-in', async () => {
    const t = newT()
    const { cookie } = await anaWithSeat(t)
    const { signed, resumed } = await connectWithGoogle(
      t,
      await assistantRequest(await registerAssistant(t), { prompt: 'login' }),
      cookie,
    )
    expect(signed.get('prompt')).toBe('login')
    expect(where(resumed)).toBe(`${APP}/app/~/connect`)
    expect(resumed.searchParams.get('prompt')).toBeNull()
  })

  it.each([
    ['ran out 10 minutes after the assistant opened it', 11, (signed: string) => signed],
    ['was changed', 1, changed],
  ])(
    'refuses a sign-in from a request that %s before the trip to Google, in the words for an invalid or expired request',
    async (_, minutes, request) => {
      const t = newT()
      await anaWithSeat(t)
      const opened = Date.now()
      vi.useFakeTimers({ toFake: ['Date'], now: opened })
      const signed = await openAuthorization(t, await assistantRequest(await registerAssistant(t)))
      vi.setSystemTime(opened + minutes * MINUTE)
      const clicked = await clickGoogle(t, request(signed))
      expect(clicked.status).toBe(400)
      // no address of Google's to go to
      expect(await clicked.json()).toEqual({
        error: 'invalid_request',
        error_description: REQUEST_INVALID,
      })
    },
  )

  it.each([
    ['runs out during the trip to Google', 8, 3, (signed: string) => signed],
    ['was changed when it is redeemed', 1, 1, changed],
  ])(
    'signs in a person whose request %s, resumes nothing, and the connection page then hears that the request is invalid or expired',
    async (_, atClick, atGoogle, request) => {
      const t = newT()
      const { userId } = await anaWithSeat(t)
      const opened = Date.now()
      vi.useFakeTimers({ toFake: ['Date'], now: opened })
      const signed = await openAuthorization(t, await assistantRequest(await registerAssistant(t)))
      vi.setSystemTime(opened + atClick * MINUTE)
      const clicked = await clickGoogle(t, signed)
      vi.setSystemTime(opened + (atClick + atGoogle) * MINUTE)
      const landing = await returnFromGoogle(t, clicked)
      const redeemed = await redeemAt(t, landing, request(signed))
      expect(redeemed.status, await redeemed.clone().text()).toBe(200)
      const signedIn = (await redeemed.json()) as {
        redirect?: boolean
        session: { id: string; userId: string }
      }
      expect(signedIn.redirect).toBeUndefined()
      expect(signedIn.session.userId).toBe(userId)
      expect(await t.run((ctx) => ctx.db.query('oauth_connections').collect())).toEqual([])
      // what the signed-in connection page asks the server
      await expectRefusal(
        t
          .withIdentity({ subject: userId, sessionId: signedIn.session.id })
          .mutation(api.oauthConnections.getContext, { oauth_query: request(signed) }),
        'bad_request',
        new RegExp(`^${REQUEST_INVALID.replace(/\./g, '\\.')}$`),
      )
    },
  )
})

const workIdentity = (t: T, session: { id: string; userId: string }) =>
  t.query(components.betterAuth.sessions.workIdentity, {
    sessionId: session.id,
    userId: session.userId,
  })

async function redeemedSession(response: Response) {
  expect(response.status, await response.clone().text()).toBe(200)
  const { session } = (await response.json()) as { session: { id: string; userId: string } }
  return session
}

const password = 'Test-only password for work sign-in'
let passwordHash: Promise<string> | undefined

async function passwordLogin(t: T, email = 'bo@example.test') {
  passwordHash ??= hashPassword(password)
  const hash = await passwordHash
  await runInAuth(t, async (ctx) => {
    const now = Date.now()
    const userId = await ctx.db.insert('user', {
      name: 'Bo',
      email,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await ctx.db.insert('account', {
      userId,
      providerId: 'credential',
      accountId: userId,
      password: hash,
      createdAt: now,
      updatedAt: now,
    })
  })
  return async () => {
    const response = await t.fetch('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: APP, 'Better-Auth-Cookie': '' },
      body: JSON.stringify({ email, password, provider: 'microsoft', company: MICROSOFT_TENANT }),
    })
    expect(response.status).toBe(200)
    return sessionCookie(response)
  }
}

async function startLink(t: T, cookie: string, microsoftOrgId?: string) {
  return t.fetch('/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: APP, 'Better-Auth-Cookie': cookie },
    body: JSON.stringify({
      provider: 'microsoft',
      callbackURL: `${APP}/app`,
      errorCallbackURL: `${APP}/app`,
      additionalData: { linkMicrosoft: true, microsoftOrgId },
    }),
  })
}

async function microsoftReturn(t: T, start: Response) {
  expect(start.status, await start.clone().text()).toBe(200)
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get('state')
  const response = await t.fetch(`/api/auth/callback/microsoft?code=test-code&state=${state}`)
  expect(response.status).toBe(302)
  return response
}

describe('work identity of the current sign-in', () => {
  it('accepts a work Microsoft session only after confirmation and never reuses a stored tenant', async () => {
    const t = newT()
    const tid = MICROSOFT_TENANT.toUpperCase()
    vi.stubGlobal(
      'fetch',
      providerNetwork({
        tid,
        iss: `https://login.microsoftonline.com/${tid}/v2.0`,
        email_verified: false,
      }),
    )
    const { callback } = await signIn(t, 'microsoft')
    const response = await redeem(t, callback)
    const session = await redeemedSession(response)
    expect(await workIdentity(t, session)).toBeNull()
    const token = await createEmailVerificationToken(AUTH_SECRET, 'bo@example.test')
    const verified = await t.fetch(`/api/auth/verify-email?token=${token}`, {
      headers: { Origin: APP, 'Better-Auth-Cookie': sessionCookie(response) },
    })
    expect(verified.status).toBe(200)
    expect(await workIdentity(t, session)).toEqual({
      provider: 'microsoft',
      company: MICROSOFT_TENANT,
    })
    expect((await redeem(t, callback)).status).toBe(400)
    expect((await authRows(t)).sessions).toHaveLength(1)
    const personal = '9188040D-6C67-4C5B-B112-36A304B66DAD'
    for (const claims of [
      { tid: undefined },
      { tid: personal, iss: `https://login.microsoftonline.com/${personal}/v2.0` },
    ]) {
      vi.stubGlobal('fetch', providerNetwork(claims))
      const next = await redeemedSession(await redeem(t, (await signIn(t, 'microsoft')).callback))
      expect(next.userId).toBe(session.userId)
      expect(await workIdentity(t, next)).toBeNull()
    }
  })

  it('keeps a Workspace sign-in separate from previous and later password and consumer sessions', async () => {
    const t = newT()
    const login = await passwordLogin(t, 'ana@example.test')
    await login()
    vi.stubGlobal('fetch', providerNetwork({}, { hd: 'WORK.Example' }))
    const { callback } = await signIn(t, 'google')
    const work = await redeemedSession(await redeem(t, callback))
    expect(await workIdentity(t, work)).toEqual({ provider: 'google', company: 'work.example' })
    await login()
    vi.stubGlobal('fetch', providerNetwork())
    const consumer = await redeemedSession(await redeem(t, (await signIn(t, 'google')).callback))
    expect(consumer.userId).toBe(work.userId)
    const { sessions } = await authRows(t)
    expect(sessions).toHaveLength(4)
    for (const session of sessions) {
      if (session._id !== work.id)
        expect(await workIdentity(t, { id: session._id, userId: session.userId })).toBeNull()
    }
  })

  it('rejects a foreign, banned, reassigned, changed or expired work session', async () => {
    const t = newT()
    const { callback } = await signIn(t, 'microsoft')
    const session = await redeemedSession(await redeem(t, callback))
    const {
      users: [user],
      sessions: [row],
      accounts: [account],
    } = await authRows(t)
    expect(await workIdentity(t, session)).toEqual({
      provider: 'microsoft',
      company: MICROSOFT_TENANT,
    })
    expect(await workIdentity(t, { ...session, userId: 'another' })).toBeNull()
    await runInAuth(t, (ctx) => ctx.db.patch(user._id, { banned: true }))
    expect(await workIdentity(t, session)).toBeNull()
    await runInAuth(t, (ctx) =>
      ctx.db.patch(user._id, { banned: false, email: 'new@example.test' }),
    )
    expect(await workIdentity(t, session)).toBeNull()
    await runInAuth(t, async (ctx) => {
      await ctx.db.patch(user._id, { email: user.email })
      await ctx.db.patch(account._id, { userId: 'another' })
    })
    expect(await workIdentity(t, session)).toBeNull()
    await runInAuth(t, (ctx) =>
      ctx.db.patch(account._id, { userId: user._id, accountId: 'changed' }),
    )
    expect(await workIdentity(t, session)).toBeNull()
    await runInAuth(t, (ctx) => ctx.db.patch(account._id, { accountId: account.accountId }))
    expect(await workIdentity(t, session)).toEqual({
      provider: 'microsoft',
      company: MICROSOFT_TENANT,
    })
    await runInAuth(t, (ctx) => ctx.db.patch(row._id, { expiresAt: Date.now() }))
    expect(await workIdentity(t, session)).toBeNull()
  })

  it('links Microsoft only on a single return to the verified session that started it', async () => {
    const t = newT()
    const login = await passwordLogin(t)
    const first = await login()
    const second = await login()
    vi.stubGlobal('fetch', providerNetwork({ email_verified: false }))
    const callback = await microsoftReturn(t, await startLink(t, first))
    expect(callback.headers.get('location')).toMatch(/\?ott=/)
    expect((await redeem(t, callback, second)).status).toBe(403)
    expect((await authRows(t)).accounts.map((a) => a.providerId)).toEqual(['credential'])
    const response = await redeem(t, callback, first)
    const session = await redeemedSession(response)
    expect(sessionCookie(response)).not.toBe(first)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('set-better-auth-cookie')).toContain('.convex_jwt=; Max-Age=0')
    expect(await workIdentity(t, session)).toEqual({
      provider: 'microsoft',
      company: MICROSOFT_TENANT,
    })
    expect((await redeem(t, callback, first)).status).toBe(403)
    const { users, sessions, accounts } = await authRows(t)
    expect(users.map((u) => u._id)).toEqual([session.userId])
    expect(sessions).toHaveLength(3)
    expect(accounts.map((a) => a.providerId).sort()).toEqual(['credential', 'microsoft'])
    const returned = await redeemedSession(await redeem(t, (await signIn(t, 'microsoft')).callback))
    expect(returned.userId).toBe(session.userId)
    expect(await workIdentity(t, returned)).toEqual({
      provider: 'microsoft',
      company: MICROSOFT_TENANT,
    })
  })

  it('links a second Microsoft directory and keeps both sign-ins independent', async () => {
    const t = newT()
    const original = await redeem(t, (await signIn(t, 'microsoft')).callback)
    const cookie = sessionCookie(original)
    const first = await redeemedSession(original)
    const { org } = await withOrg(t)
    await plantSeat(t, {
      org_id: org.id,
      org_role: 'admin',
      email: 'bo@example.test',
      auth_user_id: first.userId,
      sign_in_method: 'google',
      sign_in_company: 'example.test',
    })
    const other = { ...otherMicrosoft, email_verified: false }
    vi.stubGlobal('fetch', providerNetwork(other))
    const link = async () =>
      redeem(t, await microsoftReturn(t, await startLink(t, cookie, org.id)), cookie)
    const second = await redeemedSession(await link())
    expect(second.userId).toBe(first.userId)
    expect(await workIdentity(t, second)).toEqual({ provider: 'microsoft', company: other.tid })
    const asBo = t.withIdentity({ subject: second.userId, sessionId: second.id })
    expect(await asBo.query(api.identity.requiredSignIns, {})).toMatchObject([
      { org_id: org.id, method: 'google' },
    ])
    expect(await workIdentity(t, first)).toEqual({
      provider: 'microsoft',
      company: MICROSOFT_TENANT,
    })
    vi.stubGlobal(
      'fetch',
      providerNetwork({ ...other, sub: 'another', oid: '00000000-0000-4000-8000-0000000000b2' }),
    )
    expect((await link()).status).toBe(403)
    for (const [claims, company] of [
      [other, other.tid],
      [{ email_verified: false }, MICROSOFT_TENANT],
    ] as const) {
      vi.stubGlobal('fetch', providerNetwork(claims))
      const { callback } = await signIn(t, 'microsoft')
      const session = await redeemedSession(await redeem(t, callback))
      expect(session.userId).toBe(first.userId)
      expect(await workIdentity(t, session)).toEqual({ provider: 'microsoft', company })
    }
    expect((await authRows(t)).accounts).toHaveLength(2)
  })

  it('checks the selected invitation’s Microsoft directory before saving a link', async () => {
    const t = newT()
    const { org } = await withOrg(t)
    await plantSeat(t, { org_id: org.id, email: 'bo@example.test' })
    const cookie = await (await passwordLogin(t))()
    vi.stubGlobal('fetch', providerNetwork({ email_verified: false }))
    const pending = await microsoftReturn(t, await startLink(t, cookie, org.id))
    const policy = await t.run((ctx) =>
      ctx.db.insert('sign_in_domains', {
        org_id: org.id,
        domain: 'example.test',
        requirement: { method: 'microsoft', company: otherMicrosoft.tid },
        version: 'v1',
      }),
    )
    expect((await redeem(t, pending, cookie)).status).toBe(403)
    expect((await authRows(t)).accounts.filter((a) => a.providerId === 'microsoft')).toEqual([])
    await t.run((ctx) =>
      ctx.db.patch(policy, {
        requirement: { method: 'microsoft', company: MICROSOFT_TENANT },
        version: 'v2',
      }),
    )
    const callback = await microsoftReturn(t, await startLink(t, cookie, org.id))
    const session = await redeemedSession(await redeem(t, callback, cookie))
    const asBo = t.withIdentity({ subject: session.userId, sessionId: session.id })
    expect(await asBo.mutation(api.identity.claimMySeats, {})).toBe(1)
  })

  it('does not silently link a Microsoft account even with a verified address', async () => {
    const t = newT()
    await signIn(t, 'microsoft')
    vi.stubGlobal('fetch', providerNetwork({ ...otherMicrosoft, email_verified: true }))
    const start = await t.fetch('/api/auth/sign-in/social', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: APP },
      body: JSON.stringify({ provider: 'microsoft', callbackURL: `${APP}/app` }),
    })
    const callback = await microsoftReturn(t, start)
    const landing = new URL(callback.headers.get('location') ?? '')
    expect(landing.searchParams.get('error')).toBe('account_not_linked')
    const { accounts, sessions } = await authRows(t)
    expect(accounts.map((a) => a.accountId)).toEqual([MICROSOFT_OID])
    expect(sessions).toHaveLength(1)
  })

  it('does not link a matching unverified Microsoft address from browser-supplied state', async () => {
    const t = newT()
    const cookie = await (await passwordLogin(t))()
    const {
      users: [user],
    } = await authRows(t)
    vi.stubGlobal('fetch', providerNetwork({ email_verified: false }))
    const start = await t.fetch('/api/auth/sign-in/social', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: APP, 'Better-Auth-Cookie': cookie },
      body: JSON.stringify({
        provider: 'microsoft',
        callbackURL: `${APP}/app`,
        errorCallbackURL: `${APP}/app`,
        additionalData: {
          link: { userId: user._id, email: user.email },
          serverContext: { microsoftLink: 'from-browser' },
        },
      }),
    })
    const callback = await microsoftReturn(t, start)
    const landing = new URL(callback.headers.get('location') ?? '')
    expect(landing.searchParams.get('error')).toBe('account_not_linked')
    expect(landing.searchParams.has('ott')).toBe(false)
    const { accounts, sessions } = await authRows(t)
    expect(accounts.map((a) => a.providerId)).toEqual(['credential'])
    expect(sessions).toHaveLength(1)
  })

  it('refuses Microsoft linking without a session, for another address or a personal account', async () => {
    const t = newT()
    const cookie = await (await passwordLogin(t))()
    expect((await startLink(t, '')).status).toBe(403)
    const personal = '9188040d-6c67-4c5b-b112-36a304b66dad'
    for (const [claims, error] of [
      [{ email: 'other@example.test' }, 'email_does_not_match'],
      [
        { tid: personal, iss: `https://login.microsoftonline.com/${personal}/v2.0` },
        'unable_to_link_account',
      ],
    ] as const) {
      vi.stubGlobal('fetch', providerNetwork(claims))
      const callback = await microsoftReturn(t, await startLink(t, cookie))
      expect(callback.headers.get('location')).toBe(`${APP}/app?error=${error}`)
    }
    const { accounts, sessions } = await authRows(t)
    expect(accounts.map((a) => a.providerId)).toEqual(['credential'])
    expect(sessions).toHaveLength(1)
  })

  it('requires a fresh login for a new Microsoft link but lets an existing link sign in again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = newT()
    const login = await passwordLogin(t)
    const old = await login()
    vi.setSystemTime(Date.now() + DAY_MS)
    vi.stubGlobal('fetch', providerNetwork({ email_verified: false }))
    const link = async (cookie: string) =>
      redeem(t, await microsoftReturn(t, await startLink(t, cookie)), cookie)
    const refused = await link(old)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'SESSION_NOT_FRESH' })
    expect((await authRows(t)).accounts.map((a) => a.providerId)).toEqual(['credential'])
    const first = await redeemedSession(await link(await login()))
    const next = await redeemedSession(await link(old))
    expect(next.userId).toBe(first.userId)
    expect(await workIdentity(t, next)).toEqual({
      provider: 'microsoft',
      company: MICROSOFT_TENANT,
    })
  })

  it('refuses an expired Microsoft return and a provider identity already owned by someone else', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = newT()
    const cookie = await (await passwordLogin(t))()
    vi.stubGlobal('fetch', providerNetwork({ email_verified: false }))
    const expired = await microsoftReturn(t, await startLink(t, cookie))
    vi.setSystemTime(Date.now() + 240_000)
    expect((await redeem(t, expired, cookie)).status).toBe(403)
    const pending = await microsoftReturn(t, await startLink(t, cookie))
    vi.stubGlobal('fetch', providerNetwork({ email: 'another@example.test' }))
    const owner = await redeemedSession(await redeem(t, (await signIn(t, 'microsoft')).callback))
    expect((await redeem(t, pending, cookie)).status).toBe(403)
    const accounts = (await authRows(t)).accounts.filter((a) => a.providerId === 'microsoft')
    expect(accounts.map((a) => a.userId)).toEqual([owner.userId])
  })

  it('ends a Convex token at the work session deadline and keeps the company out of its claims', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t = newT()
    const answer = await redeem(t, (await signIn(t, 'microsoft')).callback)
    const {
      sessions: [session],
    } = await authRows(t)
    const expiresAt = Date.now() + 60_000
    await runInAuth(t, (ctx) => ctx.db.patch(session._id, { expiresAt }))
    const response = await t.fetch('/api/auth/convex/token?disableRefresh=true', {
      headers: { Origin: APP, 'Better-Auth-Cookie': sessionCookie(answer) },
    })
    expect(response.status).toBe(200)
    const { token } = (await response.json()) as { token: string }
    const payload = atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))
    expect(JSON.parse(payload)).toMatchObject({
      sessionId: session._id,
      exp: Math.floor(expiresAt / 1000),
    })
    expect(payload).not.toContain(MICROSOFT_TENANT)
  })
})
