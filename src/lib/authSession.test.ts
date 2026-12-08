import { oauthProviderClient } from '@better-auth/oauth-provider/client'
import type { ConvexClient } from 'convex/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAuthSession, NO_QUERY } from './authSession'
import { oauthConnectRequest } from './oauthConnection'
import { redeemProviderReturn, SIGN_IN_PARAM, startProviderSignIn } from './providerSignIn'

const SITE_URL = 'https://auth-session-test.convex.site'
const APP_PREFIX = 'better-auth'
const ADMIN_PREFIX = 'qivo-admin'
type AuthSession = ReturnType<typeof createAuthSession>

/* What the server answers a sign-out with: its session, session cache,
 * remember-me and Convex token cookies, each cleared. */
const SIGNED_OUT_COOKIES = ['session_token', 'session_data', 'dont_remember', 'convex_jwt']
  .map((name) => `better-auth.${name}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`)
  .join(', ')
type SocketFetcher = Parameters<ConvexClient['setAuth']>[0]
type AuthChange = Parameters<ConvexClient['setAuth']>[1]

function socket() {
  let fetcher: SocketFetcher
  let onChange: AuthChange
  // whether Convex holds a token; the first confirmed answer gives it one
  let held = false
  const clearAuth = vi.fn(() => {
    held = false
  })
  const setAuth = vi.fn<ConvexClient['setAuth']>((nextFetcher, nextOnChange) => {
    fetcher = nextFetcher
    onChange = nextOnChange
  })
  // Only the network socket is replaced; the auth client, plugins, request
  // headers, cookie parsing, and session cache all use the installed SDK.
  const client = {
    setAuth,
    client: { clearAuth, hasAuth: () => held },
  } as unknown as ConvexClient
  return {
    client,
    setAuth,
    clearAuth,
    /** A refresh, or with `false` the first fetch of an arm. */
    token: (forceRefreshToken = true) => fetcher({ forceRefreshToken }),
    settle: (authenticated: boolean) => {
      held = authenticated
      onChange?.(authenticated)
    },
  }
}

function sharedStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() {
      return values.size
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => {
      values.set(key, String(value))
    },
  }
}

/** The consent page the server resumes the signed request `oauthQuery` at. */
const consentPage = (oauthQuery: string) => {
  const signed = new URLSearchParams(oauthQuery)
  signed.set('sig', 'consent-signature')
  return `https://app.example.test/app/~/connect?${signed}`
}

function authService(baseURL = SITE_URL) {
  const base = new URL(baseURL)
  const sessions = new Map<string, { email: string; id: string }>()
  const revoked: string[] = []
  const requests: { path: string; cookie: string; credentials: RequestCredentials }[] = []
  const oauthQueries: (string | undefined)[] = []
  const socialRequests: Record<string, unknown>[] = []
  let serial = 0
  let failPath: string | undefined
  let failStatus: number | 'hang' | 'stall' | undefined
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    expect(url.origin).toBe(base.origin)
    const path = url.pathname.replace(`${base.pathname.replace(/\/$/, '')}/api/auth`, '')
    const cookie = request.headers.get('Better-Auth-Cookie') ?? ''
    requests.push({ path, cookie, credentials: request.credentials })
    // Browser cookies must never supplement either explicitly scoped jar.
    expect(request.credentials).toBe('omit')
    expect(request.headers.has('Cookie')).toBe(false)
    if (path === failPath) {
      if (failStatus === 'hang')
        return new Promise<Response>((_, reject) =>
          request.signal.addEventListener('abort', () =>
            reject(new DOMException('Simulated request that never answers', 'AbortError')),
          ),
        )
      // headers at once, and a body that ends only when the request is
      // aborted, as fetch reads it
      if (failStatus === 'stall')
        return new Response(
          new ReadableStream({
            start(body) {
              body.enqueue(new TextEncoder().encode('{'))
              request.signal.addEventListener('abort', () => body.error(request.signal.reason))
            },
          }),
          { headers: { 'Content-Type': 'application/json' } },
        )
      if (failStatus) return Response.json({ message: 'Unavailable' }, { status: failStatus })
      throw new TypeError('Simulated offline request')
    }
    const token = cookie.match(/(?:^|; )better-auth\.session_token=([^;]+)/)?.[1]
    const session = sessions.get(token)
    const user = (email: string) => ({
      id: email,
      email,
      name: email.split('@')[0],
      emailVerified: true,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    })
    if (path === '/sign-in/anonymous') {
      expect(request.method).toBe('POST')
      const nextToken = `session-${++serial}`
      const email = `demo-${serial}@qivo.invalid`
      sessions.set(nextToken, { email, id: `id-${serial}` })
      return Response.json(
        { token: nextToken, user: { ...user(email), isAnonymous: true } },
        {
          headers: {
            'set-better-auth-cookie': `better-auth.session_token=${nextToken}; Path=/; Max-Age=86400; HttpOnly; Secure`,
          },
        },
      )
    }
    if (path === '/sign-in/email') {
      expect(request.method).toBe('POST')
      const body = (await request.json()) as {
        email: string
        password: string
        oauth_query?: string
      }
      oauthQueries.push(body.oauth_query)
      if (body.password !== 'test-password') {
        return Response.json(
          { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid login' },
          { status: 401 },
        )
      }
      const nextToken = `session-${++serial}`
      sessions.set(nextToken, { email: body.email, id: `id-${serial}` })
      return Response.json(
        { redirect: false, token: nextToken, user: user(body.email) },
        {
          headers: {
            'set-better-auth-cookie': `better-auth.session_token=${nextToken}; Path=/; Max-Age=3600; HttpOnly; Secure`,
          },
        },
      )
    }
    if (path === '/get-session') {
      expect(request.method).toBe('GET')
      return Response.json(
        session
          ? {
              session: {
                id: session.id,
                token,
                userId: session.email,
                expiresAt: '2030-01-01T00:00:00.000Z',
                createdAt: '2026-09-01T00:00:00.000Z',
                updatedAt: '2026-09-01T00:00:00.000Z',
              },
              user: user(session.email),
            }
          : null,
      )
    }
    /* The server answers as convex/tests/authData.test.ts shows it does: the
       provider's page, and after it a return to the callbackURL with `ott`
       added, also from the connection page. Redeeming the token with the
       page's signed request resumes the authorization at the consent page,
       whose request the server signs anew. */
    if (path === '/sign-in/social') {
      const body = (await request.json()) as Record<string, unknown>
      socialRequests.push(body)
      // the signed state cookie Better Auth sets for 5 minutes (state.mjs)
      return Response.json(
        { redirect: !body.disableRedirect, url: 'https://provider.example.test/authorize' },
        {
          headers: {
            'set-better-auth-cookie':
              'better-auth.state=signed-state; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Lax',
          },
        },
      )
    }
    if (path === '/cross-domain/one-time-token/verify') {
      const body = (await request.json()) as { token: string; oauth_query?: string }
      if (body.token === 'spent-return-token')
        return Response.json({ message: 'Invalid token' }, { status: 400 })
      expect(body.token).toBe('private-return-token')
      oauthQueries.push(body.oauth_query)
      const nextToken = `session-${++serial}`
      const email = 'nora@example.test'
      sessions.set(nextToken, { email, id: `id-${serial}` })
      const headers = {
        'set-better-auth-cookie': `better-auth.session_token=${nextToken}; Path=/; Max-Age=3600; HttpOnly; Secure`,
      }
      if (body.oauth_query)
        return Response.json({ redirect: true, url: consentPage(body.oauth_query) }, { headers })
      return Response.json(
        {
          session: {
            id: `id-${serial}`,
            token: nextToken,
            userId: email,
            expiresAt: '2030-01-01T00:00:00.000Z',
            createdAt: '2026-09-01T00:00:00.000Z',
            updatedAt: '2026-09-01T00:00:00.000Z',
          },
          user: user(email),
        },
        { headers },
      )
    }
    if (path === '/convex/token') {
      expect(request.method).toBe('GET')
      return session
        ? Response.json({ token: `jwt:${token}:${session.email}` })
        : Response.json({ code: 'UNAUTHORIZED', message: 'Session missing' }, { status: 401 })
    }
    if (path === '/sign-out') {
      expect(request.method).toBe('POST')
      if (session) {
        sessions.delete(token)
        revoked.push(token)
      }
      // Better Auth clears its cookies in the answer, whether or not a
      // session ended, and the cross-domain plugin moves them into this
      // header (convex/tests/authHttp.test.ts pins the four of them).
      return Response.json(
        { success: true },
        { headers: { 'set-better-auth-cookie': SIGNED_OUT_COOKIES } },
      )
    }
    throw new Error(`Unexpected auth request: ${path}`)
  })
  return {
    fetch,
    sessions,
    revoked,
    requests,
    oauthQueries,
    socialRequests,
    /** Fails every request to `path`: offline, with `status`, with no
        answer, or with a body that does not end, until the request is
        aborted. */
    fail: (path: string, status?: number | 'hang' | 'stall') => {
      failPath = path
      failStatus = status
    },
    recover: () => {
      failPath = undefined
    },
  }
}

/** The session token a Better-Auth-Cookie header names, or ''. */
const sessionTokenIn = (cookieHeader: string) =>
  /(?:^|; )better-auth\.session_token=([^;]*)/.exec(cookieHeader)?.[1] ?? ''

async function login(session: AuthSession, email: string) {
  const result = await session.authClient.signIn.email({ email, password: 'test-password' })
  expect(result.error).toBeNull()
  const current = await session.authClient.getSession(NO_QUERY)
  expect(current.error).toBeNull()
  expect(current.data?.user.email).toBe(email)
  return current.data.session.token
}

describe('independent app and admin browser sessions', () => {
  let storage: Storage
  let service: ReturnType<typeof authService>

  beforeEach(() => {
    vi.useFakeTimers()
    // the longest jitter, so every backoff step takes its full 1.25 times
    vi.spyOn(Math, 'random').mockReturnValue(1)
    vi.stubEnv('VITE_CONVEX_SITE_URL', SITE_URL)
    storage = sharedStorage()
    vi.stubGlobal('localStorage', storage)
    const location = new URL('https://app.example.test')
    vi.stubGlobal('window', {
      localStorage: storage,
      location,
      history: {
        replaceState: (_state: unknown, _unused: string, url: URL | string) => {
          location.href = String(url)
        },
      },
    })
    vi.stubGlobal('document', { cookie: 'better-auth.session_token=ambient-browser-session' })
    service = authService()
    vi.stubGlobal('fetch', service.fetch)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  function pair() {
    const appSocket = socket()
    const adminSocket = socket()
    const app = createAuthSession(APP_PREFIX, appSocket.client, oauthProviderClient())
    const admin = createAuthSession(ADMIN_PREFIX, adminSocket.client)
    // Session-isolation cases below exercise already-armed sockets. The boot
    // case separately proves construction and session reads leave them idle.
    void authenticate(app, appSocket)
    void authenticate(admin, adminSocket)
    return { app, admin, appSocket, adminSocket }
  }

  function authenticate(session: AuthSession, target: ReturnType<typeof socket>) {
    const ready = session.armConvexAuth()
    target.settle(true)
    return ready
  }

  function saved(prefix: string) {
    return {
      cookie: storage.getItem(`${prefix}_cookie`),
      cache: storage.getItem(`${prefix}_session_data`),
    }
  }

  it.each([
    { prefix: APP_PREFIX, anonymous: false },
    { prefix: ADMIN_PREFIX, anonymous: false },
    { prefix: 'qivo-demo', anonymous: true },
  ])('waits for the $prefix gate before arming its socket', async ({ prefix, anonymous }) => {
    const target = socket()
    const session = createAuthSession(prefix, target.client, undefined, anonymous)
    expect(target.setAuth).not.toHaveBeenCalled()
    expect(service.requests).toEqual([])
    expect((await session.authClient.getSession(NO_QUERY)).data).toBeNull()
    expect(target.setAuth).not.toHaveBeenCalled()
    if (anonymous) {
      const result = await session.authClient.signIn.anonymous(NO_QUERY)
      expect(result.error).toBeNull()
    } else {
      await login(session, 'nora@example.test')
    }
    expect(target.setAuth).not.toHaveBeenCalled()
    expect(service.requests.some(({ path }) => path === '/convex/token')).toBe(false)
    const ready = session.armConvexAuth()
    expect(target.setAuth).toHaveBeenCalledOnce()
    expect(await target.token()).toMatch(/^jwt:session-/)
    target.settle(true)
    expect(await ready).toBe(true)
    expect(service.requests.filter(({ path }) => path === '/convex/token')).toHaveLength(1)
  })

  it('keeps anonymous sign-in and token requests under the forwarded local auth prefix', async () => {
    vi.stubEnv('DEV', true)
    vi.stubEnv('VITE_APP_MODE', 'demo')
    vi.stubEnv('VITE_CONVEX_URL', 'http://127.0.0.1:3210')
    vi.stubEnv('VITE_CONVEX_SITE_URL', 'http://127.0.0.1:3211')
    window.location.href = 'http://localhost:58955/app'
    service = authService('http://localhost:58955/__qivo_http')
    vi.stubGlobal('fetch', service.fetch)
    const demoSocket = socket()
    const demo = createAuthSession('qivo-demo', demoSocket.client, undefined, true)
    const signedIn = await demo.authClient.signIn.anonymous(NO_QUERY)
    expect(signedIn.error).toBeNull()
    expect(String(service.fetch.mock.calls[0][0])).toBe(
      'http://localhost:58955/__qivo_http/api/auth/sign-in/anonymous',
    )
    await authenticate(demo, demoSocket)
    expect(await demoSocket.token()).toBe(`jwt:${signedIn.data.token}:${signedIn.data.user.email}`)
    expect(service.requests.map(({ path }) => path)).toContain('/convex/token')
  })

  it('creates and clears an anonymous demo without touching app or operator credentials', async () => {
    const { app, admin, appSocket, adminSocket } = pair()
    const appToken = await login(app, 'nora@example.test')
    const adminToken = await login(admin, 'operator@example.test')
    const before = [saved(APP_PREFIX), saved(ADMIN_PREFIX)]
    const demoSocket = socket()
    const demo = createAuthSession('qivo-demo', demoSocket.client, undefined, true)
    const result = await demo.authClient.signIn.anonymous(NO_QUERY)
    expect(result.error).toBeNull()
    await authenticate(demo, demoSocket)
    expect(demo.authClient.getCookie()).toContain('better-auth.session_token=')
    demo.clearLocalSession()
    expect(demo.authClient.getCookie()).toBe('')
    expect(demo.authClient.getSessionData()).toBeNull()
    expect(demoSocket.clearAuth).toHaveBeenCalledOnce()
    expect(await demoSocket.token()).toBeNull()
    expect([saved(APP_PREFIX), saved(ADMIN_PREFIX)]).toEqual(before)
    expect(await appSocket.token()).toBe(`jwt:${appToken}:nora@example.test`)
    expect(await adminSocket.token()).toBe(`jwt:${adminToken}:operator@example.test`)
  })

  it('resumes the signed OAuth request only in the app session, without forwarding callback credentials', async () => {
    const signed = new URLSearchParams([
      ['client_id', 'test-client'],
      ['scope', 'qivo:read offline_access'],
      ['state', 'keep-this-state'],
      ['ba_iat', '1000'],
      ...['client_id', 'scope', 'state', 'ba_iat', 'ba_param'].map((name) => ['ba_param', name]),
      ['sig', 'test-signature'],
    ])
    window.location.href = `https://app.example.test/app/~/connect?${signed}&ott=private-ott`
    const { app, admin, appSocket, adminSocket } = pair()
    const appToken = await login(app, 'nora@example.test')
    const adminToken = await login(admin, 'operator@example.test')
    expect(service.oauthQueries).toEqual([signed.toString(), undefined])
    expect(await appSocket.token()).toBe(`jwt:${appToken}:nora@example.test`)
    expect(await adminSocket.token()).toBe(`jwt:${adminToken}:operator@example.test`)
  })

  /* The address the server sends a provider sign-in back to: its
     `callbackURL` with the one-time token added. */
  const returnTo = (callbackURL: string) => {
    const url = new URL(callbackURL)
    url.searchParams.set('ott', 'private-return-token')
    return url.href
  }

  it.each(['google', 'microsoft'] as const)(
    'returns a %s sign-in to the signed connection, whose request and oauth_query stay without the OTT and the sign-in value',
    async (provider) => {
      const { app, admin, adminSocket } = pair()
      const adminToken = await login(admin, 'operator@example.test')
      const before = saved(ADMIN_PREFIX)
      const signed = new URLSearchParams([
        ['client_id', 'desktop-app'],
        ['scope', 'qivo:read'],
        ['state', 'opaque-state'],
        ['ba_iat', '1000'],
        ...['client_id', 'scope', 'state', 'ba_iat', 'ba_param'].map((name) => ['ba_param', name]),
        ['sig', 'test-signature'],
      ])
      window.location.href = `https://app.example.test/app/~/connect?${signed}&ott=private-ott&error=callback-error`
      const request = oauthConnectRequest(new URL(window.location.href))
      expect(request.returnURL).not.toContain('private-ott')
      expect(request.returnURL).not.toContain('callback-error')
      const callbackURL = startProviderSignIn(request.returnURL)
      const response = await app.authClient.signIn.social({
        provider,
        callbackURL,
        errorCallbackURL: callbackURL,
      })
      expect(response.error).toBeNull()
      expect(service.socialRequests).toEqual([
        expect.objectContaining({
          provider,
          callbackURL,
          errorCallbackURL: callbackURL,
          oauth_query: signed.toString(),
        }),
      ])

      window.location.href = returnTo(callbackURL)
      expect(oauthConnectRequest(new URL(window.location.href))).toEqual(request)
      expect(await redeemProviderReturn(app.authClient, false)).toBe('signedIn')
      expect(service.oauthQueries.at(-1)).toBe(signed.toString())
      // the provider resumed the authorization
      expect(window.location.href).toBe(consentPage(signed.toString()))
      expect(saved(ADMIN_PREFIX)).toEqual(before)
      expect(await adminSocket.token()).toBe(`jwt:${adminToken}:operator@example.test`)
    },
  )

  it('signs in with a provider return in the browser that started the sign-in, 9 minutes later', async () => {
    const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
    const callbackURL = startProviderSignIn('https://app.example.test/app')
    // 256 bits, in characters that need no escaping in an address
    expect(new URL(callbackURL).searchParams.get(SIGN_IN_PARAM)).toMatch(/^[0-9a-f]{64}$/)
    vi.advanceTimersByTime(9 * 60_000)
    window.location.href = returnTo(callbackURL)
    expect(await redeemProviderReturn(app.authClient, false)).toBe('signedIn')
    expect(window.location.href).toBe('https://app.example.test/app')
    const current = await app.authClient.getSession(NO_QUERY)
    expect(current.data?.user.email).toBe('nora@example.test')
  })

  // the return of a sign-in that another browser started
  const othersReturn = () =>
    returnTo(`https://app.example.test/app?${SIGN_IN_PARAM}=${'a'.repeat(64)}`)

  it.each([
    ['reaches a browser that started no sign-in', othersReturn],
    [
      'carries another value than the sign-in this browser started',
      () => {
        startProviderSignIn('https://app.example.test/app')
        return othersReturn()
      },
    ],
  ])(
    'sends nothing and keeps the signed-in session when a provider return %s',
    async (_, returned) => {
      const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
      const token = await login(app, 'ada@example.test')
      window.location.href = returned()
      const asked = service.requests.length
      expect(await redeemProviderReturn(app.authClient, false)).toBe('foreign')
      expect(service.requests).toHaveLength(asked)
      expect(window.location.href).toBe('https://app.example.test/app')
      const current = await app.authClient.getSession(NO_QUERY)
      expect(current.data?.session.token).toBe(token)
      expect(current.data?.user.email).toBe('ada@example.test')
    },
  )

  /* The gate then ends whatever session the browser holds and says the
     sign-in failed (AuthGate), so the person is never left in another login. */
  it.each([
    [
      'comes more than 10 minutes after it started',
      () => {
        const callbackURL = startProviderSignIn('https://app.example.test/app')
        vi.advanceTimersByTime(10 * 60_000 + 1_000)
        return { address: returnTo(callbackURL), refused: false }
      },
    ],
    [
      // the gate has taken the error code out of the address
      'comes back to its error address',
      () => ({ address: startProviderSignIn('https://app.example.test/app'), refused: true }),
    ],
    [
      'comes back with an error code in the desktop app, whose shell loads the code alone',
      () => {
        Object.assign(window, { qivoDesktop: {} })
        startProviderSignIn('https://app.example.test/app?desktop_auth=shell-state')
        return { address: 'https://app.example.test/app', refused: true }
      },
    ],
  ])(
    "answers failed, and sends nothing, when this browser's own provider sign-in %s",
    async (_, returned) => {
      const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
      const { address, refused } = returned()
      window.location.href = address
      expect(await redeemProviderReturn(app.authClient, refused)).toBe('failed')
      expect(service.requests).toEqual([])
      expect(window.location.href).toBe('https://app.example.test/app')
    },
  )

  it.each([
    ['refuses its token', () => 'spent-return-token'],
    [
      'gives no answer for its token',
      () => {
        service.fail('/cross-domain/one-time-token/verify')
        return 'private-return-token'
      },
    ],
  ])(
    "answers failed, and signs nobody in, when the server %s for this browser's own provider sign-in",
    async (_, token) => {
      const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
      const callbackURL = new URL(startProviderSignIn('https://app.example.test/app'))
      callbackURL.searchParams.set('ott', token())
      window.location.href = callbackURL.href
      expect(await redeemProviderReturn(app.authClient, false)).toBe('failed')
      expect(service.requests.map(({ path }) => path)).toEqual([
        '/cross-domain/one-time-token/verify',
      ])
      expect(sessionTokenIn(app.authClient.getCookie())).toBe('')
    },
  )

  it.each([
    ['the token check', '/cross-domain/one-time-token/verify', 'failed'],
    ['the session read after it', '/get-session', 'signedIn'],
  ])(
    "stops waiting for %s 15 seconds after it started, when its answer's body does not end",
    async (_, path, outcome) => {
      const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
      window.location.href = returnTo(startProviderSignIn('https://app.example.test/app'))
      service.fail(path, 'stall')
      let answer = 'pending'
      void redeemProviderReturn(app.authClient, false).then((value) => {
        answer = value
      })
      await vi.advanceTimersByTimeAsync(14_900)
      expect(answer).toBe('pending')
      await vi.advanceTimersByTimeAsync(100)
      expect(answer).toBe(outcome)
    },
  )

  /* A provider press waits for this sign-out before it starts the sign-in. */
  it("ends a sign-out 15 seconds after it started when its answer's body does not end, signed out here", async () => {
    const appSocket = socket()
    const app = createAuthSession(APP_PREFIX, appSocket.client, oauthProviderClient())
    const token = await login(app, 'ada@example.test')
    service.fail('/sign-out', 'stall')
    let cleared: boolean | 'pending' = 'pending'
    void app.signOutIfHeld().then((value) => {
      cleared = value
    })
    await vi.advanceTimersByTimeAsync(14_900)
    expect(cleared).toBe('pending')
    await vi.advanceTimersByTimeAsync(100)
    expect(cleared).toBe(true)
    expect(sessionTokenIn(app.authClient.getCookie())).toBe('')
    expect(appSocket.clearAuth).toHaveBeenCalledOnce()
    // the server did not end the session, which lasts until its expiry
    expect(service.sessions.has(token)).toBe(true)
  })

  it('answers that a session is still stored when another tab stored one while the sign-out ran', async () => {
    let answer = () => {}
    const answered = new Promise<void>((resolve) => (answer = resolve))
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/sign-out')) await answered
      return service.fetch(input, init)
    })
    const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
    await login(app, 'ada@example.test')
    service.fail('/sign-out', 503)
    const signedOut = app.signOutIfHeld()
    await vi.advanceTimersByTimeAsync(0)
    await login(createAuthSession(APP_PREFIX, socket().client), 'bo@example.test')
    answer()
    expect(await signedOut).toBe(false)
  })

  /* Pressing Google or Microsoft ends the session the browser holds first
     (AuthGate), so a sign-in that fails on its way back cannot land in it. */
  it('signs out before a provider sign-in only when the jar holds a session', async () => {
    const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
    const token = await login(app, 'ada@example.test')
    await app.signOutIfHeld()
    expect(service.revoked).toEqual([token])
    expect((await app.authClient.getSession(NO_QUERY)).data).toBeNull()
    // the sign-out's answer left only cleared cookies in the jar
    const asked = service.requests.length
    await app.signOutIfHeld()
    expect(service.requests).toHaveLength(asked)
    // Back from the provider's page leaves the state cookie, and no session
    const callbackURL = startProviderSignIn('https://app.example.test/app')
    await app.authClient.signIn.social({ provider: 'google', callbackURL })
    expect(app.authClient.getCookie()).toContain('better-auth.state=signed-state')
    const started = service.requests.length
    await app.signOutIfHeld()
    expect(service.requests).toHaveLength(started)
  })

  it("keeps this browser's sign-in waiting through another sign-in's return, so its own return still signs in", async () => {
    const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
    const callbackURL = startProviderSignIn('https://app.example.test/app')
    window.location.href = othersReturn()
    expect(await redeemProviderReturn(app.authClient, false)).toBe('foreign')
    window.location.href = returnTo(callbackURL)
    expect(await redeemProviderReturn(app.authClient, false)).toBe('signedIn')
    expect((await app.authClient.getSession(NO_QUERY)).data?.user.email).toBe('nora@example.test')
  })

  it("signs the desktop app's window in with the return its shell loads, only while the window's own sign-in waits", async () => {
    Object.assign(window, { qivoDesktop: {} })
    const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
    // the shell's callback, whose state it checks when the system browser hands the return back
    const shellCallback = 'https://app.example.test/app?desktop_auth=shell-state'
    expect(startProviderSignIn(shellCallback)).toBe(shellCallback)
    // the shell loads the token alone into the window
    window.location.href = returnTo('https://app.example.test/app')
    expect(await redeemProviderReturn(app.authClient, false)).toBe('signedIn')
    const current = await app.authClient.getSession(NO_QUERY)
    expect(current.data?.user.email).toBe('nora@example.test')

    window.location.href = returnTo('https://app.example.test/app')
    const asked = service.requests.length
    expect(await redeemProviderReturn(app.authClient, false)).toBe('foreign')
    expect(service.requests).toHaveLength(asked)
    expect(window.location.href).toBe('https://app.example.test/app')
  })

  it('keeps the new app cookie when an OTT return resumes authorization with a redirect', async () => {
    const { app, admin, appSocket, adminSocket } = pair()
    const adminToken = await login(admin, 'operator@example.test')
    const before = saved(ADMIN_PREFIX)
    const signed = new URLSearchParams([
      ['client_id', 'desktop-app'],
      ['scope', 'qivo:read'],
      ['ba_param', 'client_id'],
      ['ba_param', 'scope'],
      ['ba_param', 'ba_param'],
      ['sig', 'test-signature'],
    ])
    window.location.href = `https://app.example.test/app/~/connect?${signed}`
    const result = await app.authClient.crossDomain.oneTimeToken.verify({
      token: 'private-return-token',
    })
    expect(result.error).toBeNull()
    expect(result.data).toEqual({ redirect: true, url: consentPage(signed.toString()) })
    expect(window.location.href).toBe(consentPage(signed.toString()))
    expect(service.oauthQueries.at(-1)).toBe(signed.toString())
    const current = await app.authClient.getSession(NO_QUERY)
    expect(current.data?.user.email).toBe('nora@example.test')
    expect(await appSocket.token()).toBe(`jwt:${current.data.session.token}:nora@example.test`)
    expect(saved(ADMIN_PREFIX)).toEqual(before)
    expect(await adminSocket.token()).toBe(`jwt:${adminToken}:operator@example.test`)
  })

  it('starts admin anonymously without adopting the existing app jar or cached identity', async () => {
    const appSocket = socket()
    const app = createAuthSession(APP_PREFIX, appSocket.client, oauthProviderClient())
    const appToken = await login(app, 'nora@example.test')
    await authenticate(app, appSocket)
    const before = saved(APP_PREFIX)

    const adminSocket = socket()
    const admin = createAuthSession(ADMIN_PREFIX, adminSocket.client)
    expect(admin.authClient.getCookie()).toBe('')
    expect(admin.authClient.getSessionData()).toBeNull()
    expect(saved(ADMIN_PREFIX)).toEqual({ cookie: null, cache: null })
    expect((await admin.authClient.getSession(NO_QUERY)).data).toBeNull()
    await authenticate(admin, adminSocket)
    expect(await adminSocket.token()).toBeNull()
    expect(service.requests.slice(-2).map((request) => request.cookie)).toEqual(['', ''])
    expect(saved(APP_PREFIX)).toEqual(before)
    expect(await appSocket.token()).toBe(`jwt:${appToken}:nora@example.test`)
  })

  it.each([
    { description: 'the same account', adminEmail: 'nora@example.test' },
    { description: 'different accounts', adminEmail: 'operator@example.test' },
  ])(
    'keeps both credential and session-cache jars separate for $description',
    async ({ adminEmail }) => {
      const { app, admin, appSocket, adminSocket } = pair()
      const appToken = await login(app, 'nora@example.test')
      const appBefore = saved(APP_PREFIX)
      const adminToken = await login(admin, adminEmail)
      expect(adminToken).not.toBe(appToken)
      expect(saved(APP_PREFIX)).toEqual(appBefore)
      expect(app.authClient.getCookie()).toBe(`better-auth.session_token=${appToken}`)
      expect(admin.authClient.getCookie()).toBe(`better-auth.session_token=${adminToken}`)
      expect(app.authClient.getSessionData()).toMatchObject({
        session: { token: appToken },
        user: { email: 'nora@example.test' },
      })
      expect(admin.authClient.getSessionData()).toMatchObject({
        session: { token: adminToken },
        user: { email: adminEmail },
      })
      expect(await appSocket.token()).toBe(`jwt:${appToken}:nora@example.test`)
      expect(await adminSocket.token()).toBe(`jwt:${adminToken}:${adminEmail}`)

      // Changing the app account cannot replace the already-open operator's
      // credentials, including when both pages initially used the same user.
      const adminBefore = saved(ADMIN_PREFIX)
      const replacementAppToken = await login(app, 'another-member@example.test')
      expect(saved(ADMIN_PREFIX)).toEqual(adminBefore)
      expect(await appSocket.token()).toBe(`jwt:${replacementAppToken}:another-member@example.test`)
      expect(await adminSocket.token()).toBe(`jwt:${adminToken}:${adminEmail}`)
      const replacementAppBefore = saved(APP_PREFIX)
      await login(admin, 'another-operator@example.test')
      expect(saved(APP_PREFIX)).toEqual(replacementAppBefore)
    },
  )

  it.each([
    { door: 'app' as const, adminEmail: 'nora@example.test' },
    { door: 'admin' as const, adminEmail: 'nora@example.test' },
    { door: 'app' as const, adminEmail: 'operator@example.test' },
    { door: 'admin' as const, adminEmail: 'operator@example.test' },
  ])(
    'signing out $door revokes only its session (admin account: $adminEmail)',
    async ({ door, adminEmail }) => {
      const { app, admin, appSocket, adminSocket } = pair()
      const appToken = await login(app, 'nora@example.test')
      const adminToken = await login(admin, adminEmail)
      const own = door === 'app' ? app : admin
      const other = door === 'app' ? admin : app
      const ownSocket = door === 'app' ? appSocket : adminSocket
      const otherSocket = door === 'app' ? adminSocket : appSocket
      const ownPrefix = door === 'app' ? APP_PREFIX : ADMIN_PREFIX
      const otherPrefix = door === 'app' ? ADMIN_PREFIX : APP_PREFIX
      const ownToken = door === 'app' ? appToken : adminToken
      const otherToken = door === 'app' ? adminToken : appToken
      const otherEmail = door === 'app' ? adminEmail : 'nora@example.test'
      const otherBefore = saved(otherPrefix)

      await own.signOut()
      expect(service.requests.filter((request) => request.path === '/sign-out')).toEqual([
        { path: '/sign-out', cookie: `better-auth.session_token=${ownToken}`, credentials: 'omit' },
      ])
      expect(service.revoked).toEqual([ownToken])
      expect(service.sessions.has(ownToken)).toBe(false)
      expect(service.sessions.has(otherToken)).toBe(true)
      expect(ownSocket.clearAuth).toHaveBeenCalledOnce()
      expect(otherSocket.clearAuth).not.toHaveBeenCalled()
      // the answer's cleared cookies replace the jar's, so it names no session
      expect(sessionTokenIn(own.authClient.getCookie())).toBe('')
      expect(own.authClient.getSessionData()).toBeNull()
      expect(saved(ownPrefix).cache).toBe('{}')
      expect(saved(otherPrefix)).toEqual(otherBefore)
      expect(other.authClient.getSessionData()).toMatchObject({
        session: { token: otherToken },
        user: { email: otherEmail },
      })
      expect((await other.authClient.getSession(NO_QUERY)).data?.session.token).toBe(otherToken)
      expect(await otherSocket.token()).toBe(`jwt:${otherToken}:${otherEmail}`)
      expect(await ownSocket.token()).toBeNull()
      expect((await own.authClient.getSession(NO_QUERY)).data).toBeNull()
      expect(saved(otherPrefix)).toEqual(otherBefore)
    },
  )

  it('re-arms and settles only the requested socket using its own current session', async () => {
    const { app, admin, appSocket, adminSocket } = pair()
    const appToken = await login(app, 'nora@example.test')
    const adminToken = await login(admin, 'operator@example.test')
    expect(appSocket.setAuth).toHaveBeenCalledTimes(1)
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(1)

    const appReady = app.armConvexAuth()
    expect(appSocket.setAuth).toHaveBeenCalledTimes(2)
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(1)
    const adminReady = admin.armConvexAuth()
    appSocket.settle(true)
    adminSocket.settle(false)
    expect(await appReady).toBe(true)
    expect(await adminReady).toBe(false)
    expect(await appSocket.token()).toBe(`jwt:${appToken}:nora@example.test`)
    expect(await adminSocket.token()).toBe(`jwt:${adminToken}:operator@example.test`)
    // Later notifications do not rewrite the first auth settlement.
    appSocket.settle(false)
    adminSocket.settle(true)
    expect(await appReady).toBe(true)
    expect(await adminReady).toBe(false)
    // the app's later drop arms only the app socket again, its session lasting
    await vi.advanceTimersByTimeAsync(0)
    expect(appSocket.setAuth).toHaveBeenCalledTimes(3)
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(2)
  })

  it('reports a sign-in Convex drops after the first answer once the session is gone', async () => {
    const { admin, adminSocket } = pair()
    const token = await login(admin, 'operator@example.test')
    const lost = vi.fn()
    const ready = admin.armConvexAuth(lost)
    adminSocket.settle(false)
    expect(await ready).toBe(false)
    // the first answer is the promise's, never a loss
    expect(lost).not.toHaveBeenCalled()
    adminSocket.settle(true)
    service.sessions.delete(token)
    adminSocket.settle(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(lost).toHaveBeenCalledOnce()
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(2)
  })

  it('arms a dropped sign-in again while the session lasts, waiting out an outage', async () => {
    const { admin, adminSocket } = pair()
    await login(admin, 'operator@example.test')
    const lost = vi.fn()
    const ready = admin.armConvexAuth(lost)
    adminSocket.settle(true)
    expect(await ready).toBe(true)
    service.fail('/get-session')
    adminSocket.settle(false)
    await vi.advanceTimersByTimeAsync(60_000)
    // a session check that cannot reach the service is no answer
    expect(lost).not.toHaveBeenCalled()
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(2)
    service.recover()
    // the longest backoff step with its jitter is 37.5 s
    await vi.advanceTimersByTimeAsync(40_000)
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(3)
    adminSocket.settle(true)
    expect(lost).not.toHaveBeenCalled()
  })

  it('waits out a token service outage before arming a dropped sign-in again, and says when Convex confirms it', async () => {
    const { admin, adminSocket } = pair()
    await login(admin, 'operator@example.test')
    const lost = vi.fn()
    const confirmed = vi.fn()
    const stopHearing = admin.onSignedIn(confirmed)
    const ready = admin.armConvexAuth(lost)
    adminSocket.settle(true)
    expect(await ready).toBe(true)
    expect(confirmed).toHaveBeenCalledOnce()
    service.fail('/convex/token', 503)
    adminSocket.settle(false)
    await vi.advanceTimersByTimeAsync(180_000)
    // the session lasts, and a service that cannot mint a token is no arm
    expect(lost).not.toHaveBeenCalled()
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(2)
    expect(confirmed).toHaveBeenCalledOnce()
    service.recover()
    // the longest backoff step with its jitter is 37.5 s
    await vi.advanceTimersByTimeAsync(40_000)
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(3)
    // the arm's first fetch gets the token recovery waited for, unasked
    const asked = service.requests.length
    expect(await adminSocket.token(false)).toMatch(/^jwt:session-/)
    expect(service.requests).toHaveLength(asked)
    expect(confirmed).toHaveBeenCalledOnce()
    adminSocket.settle(true)
    expect(lost).not.toHaveBeenCalled()
    // the arm again is confirmed, and a listener that stopped hears no more
    expect(confirmed).toHaveBeenCalledTimes(2)
    stopHearing()
    adminSocket.settle(true)
    expect(confirmed).toHaveBeenCalledTimes(2)
  })

  it('stops arming again when the server keeps refusing a live session', async () => {
    const { admin, adminSocket } = pair()
    await login(admin, 'operator@example.test')
    const lost = vi.fn()
    const ready = admin.armConvexAuth(lost)
    adminSocket.settle(true)
    expect(await ready).toBe(true)
    adminSocket.settle(false)
    for (let arm = 0; arm < 3; arm++) {
      await vi.advanceTimersByTimeAsync(30_000)
      adminSocket.settle(false)
    }
    await vi.advanceTimersByTimeAsync(30_000)
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(5)
    expect(lost).toHaveBeenCalledOnce()
  })

  it('a failed admin login does not overwrite either existing session or cache', async () => {
    const { app, admin, appSocket, adminSocket } = pair()
    const appToken = await login(app, 'nora@example.test')
    const adminToken = await login(admin, 'operator@example.test')
    const before = [saved(APP_PREFIX), saved(ADMIN_PREFIX)]
    const result = await admin.authClient.signIn.email({
      email: 'wrong@example.test',
      password: 'wrong',
    })
    expect(result.error?.status).toBe(401)
    expect([saved(APP_PREFIX), saved(ADMIN_PREFIX)]).toEqual(before)
    expect(await appSocket.token()).toBe(`jwt:${appToken}:nora@example.test`)
    expect(await adminSocket.token()).toBe(`jwt:${adminToken}:operator@example.test`)
  })

  it('an expired admin session cannot fall back to the valid app session', async () => {
    const { app, admin, appSocket, adminSocket } = pair()
    const appToken = await login(app, 'nora@example.test')
    const adminToken = await login(admin, 'operator@example.test')
    const appBefore = saved(APP_PREFIX)
    service.sessions.delete(adminToken)
    expect(await adminSocket.token()).toBeNull()
    expect((await admin.authClient.getSession(NO_QUERY)).data).toBeNull()
    expect(admin.authClient.getCookie()).toBe('')
    expect(admin.authClient.getSessionData()).toBeNull()
    expect(saved(APP_PREFIX)).toEqual(appBefore)
    expect(await appSocket.token()).toBe(`jwt:${appToken}:nora@example.test`)
  })

  it('a token network failure with no sign-in to keep returns null without changing either saved login', async () => {
    const app = createAuthSession(APP_PREFIX, socket().client, oauthProviderClient())
    const adminSocket = socket()
    const admin = createAuthSession(ADMIN_PREFIX, adminSocket.client)
    await login(app, 'nora@example.test')
    await login(admin, 'operator@example.test')
    void admin.armConvexAuth()
    const before = [saved(APP_PREFIX), saved(ADMIN_PREFIX)]
    service.fail('/convex/token')
    // a boot holds no token yet, and an arm's first fetch answers at once
    expect(await adminSocket.token()).toBeNull()
    adminSocket.settle(true)
    expect(await adminSocket.token(false)).toBeNull()
    expect([saved(APP_PREFIX), saved(ADMIN_PREFIX)]).toEqual(before)
  })

  it.each([
    { failure: 'is offline', status: undefined },
    { failure: 'answers 503', status: 503 },
  ])(
    'keeps a refresh waiting while the token service $failure, and resolves once it answers',
    async ({ status }) => {
      const { admin, adminSocket } = pair()
      const token = await login(admin, 'operator@example.test')
      service.fail('/convex/token', status)
      let answer: string | null | undefined = 'pending'
      void adminSocket.token().then((value) => {
        answer = value
      })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(answer).toBe('pending')
      service.recover()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(answer).toBe(`jwt:${token}:operator@example.test`)
    },
  )

  it('asks again as soon as the browser is back online, in one loop for every caller', async () => {
    const events = new EventTarget()
    Object.assign(window, {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    })
    const { admin, adminSocket } = pair()
    const token = await login(admin, 'operator@example.test')
    service.fail('/convex/token')
    const refresh = adminSocket.token()
    const again = adminSocket.token()
    await vi.advanceTimersByTimeAsync(20_000)
    const asked = () => service.requests.filter(({ path }) => path === '/convex/token').length
    const before = asked()
    service.recover()
    events.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(asked()).toBe(before + 1)
    expect(await refresh).toBe(`jwt:${token}:operator@example.test`)
    expect(await again).toBe(`jwt:${token}:operator@example.test`)
  })

  it('asks again at once when Convex asks again while the loop waits', async () => {
    const { admin, adminSocket } = pair()
    const token = await login(admin, 'operator@example.test')
    service.fail('/convex/token')
    const refresh = adminSocket.token()
    await vi.advanceTimersByTimeAsync(20_000)
    const asked = () => service.requests.filter(({ path }) => path === '/convex/token').length
    const before = asked()
    service.recover()
    // what Convex does after the server refuses the expired token
    const again = adminSocket.token()
    await vi.advanceTimersByTimeAsync(0)
    expect(asked()).toBe(before + 1)
    expect(await again).toBe(`jwt:${token}:operator@example.test`)
    expect(await refresh).toBe(`jwt:${token}:operator@example.test`)
  })

  /* Arms the way Convex's setConfig does: the first fetch may use a cached
     token, and a null answer is followed by a forced one. Settles with
     whether either got a token. */
  async function armLikeConvex(session: AuthSession, target: ReturnType<typeof socket>) {
    const ready = session.armConvexAuth()
    await vi.advanceTimersByTimeAsync(0)
    const token = (await target.token(false)) ?? (await target.token(true))
    target.settle(!!token)
    return { token, armed: await ready }
  }

  it('fails a new arm at once when the token service cannot answer, though Convex holds a token', async () => {
    const { admin, adminSocket } = pair()
    await login(admin, 'operator@example.test')
    service.fail('/convex/token', 503)
    // nothing advances the clock, so a wait in the retry loop never ends
    expect(await armLikeConvex(admin, adminSocket)).toEqual({ token: null, armed: false })
  })

  it('ends a refresh waiting in the retry loop before a new arm, so Convex can restart its socket', async () => {
    const { admin, adminSocket } = pair()
    const token = await login(admin, 'operator@example.test')
    service.fail('/convex/token')
    const refresh = adminSocket.token()
    await vi.advanceTimersByTimeAsync(5_000)
    service.recover()
    const ready = admin.armConvexAuth()
    // the arm waits until Convex has the refresh's answer
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(1)
    expect(await refresh).toBeNull()
    await vi.advanceTimersByTimeAsync(0)
    expect(adminSocket.setAuth).toHaveBeenCalledTimes(2)
    expect(await adminSocket.token(false)).toBe(`jwt:${token}:operator@example.test`)
    adminSocket.settle(true)
    expect(await ready).toBe(true)
  })

  it.each([
    { answer: 'a 404 from a proxy', status: 404 },
    { answer: 'a rate limit', status: 429 },
    { answer: 'a captive portal page', status: 200 },
  ])(
    'keeps a refresh waiting after $answer, which says nothing about the session',
    async ({ status }) => {
      const { admin, adminSocket } = pair()
      const token = await login(admin, 'operator@example.test')
      service.fail('/convex/token', status)
      let answer: string | null | undefined = 'pending'
      void adminSocket.token().then((value) => {
        answer = value
      })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(answer).toBe('pending')
      service.recover()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(answer).toBe(`jwt:${token}:operator@example.test`)
    },
  )

  it('answers a refresh null when the server says the session is gone, and when signed out', async () => {
    const { admin, adminSocket } = pair()
    const token = await login(admin, 'operator@example.test')
    service.fail('/convex/token')
    const refresh = adminSocket.token()
    await admin.signOut()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await refresh).toBeNull()
    service.recover()
    adminSocket.settle(true)
    expect(service.sessions.has(token)).toBe(false)
    // the 401 from /convex/token is the one answer that means signed out
    expect(await adminSocket.token()).toBeNull()
  })

  /* Another tab of the console signs in while this tab's sign-out waits for
     its answer. Answers the old token, the new one and the jar afterwards. */
  async function signInDuringSignOut(status?: number) {
    let answer = () => {}
    const answered = new Promise<void>((resolve) => (answer = resolve))
    // The clients take fetch when they are created.
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/sign-out')) await answered
      return service.fetch(input, init)
    })
    const { admin } = pair()
    const oldToken = await login(admin, 'operator@example.test')
    if (status) service.fail('/sign-out', status)
    const signedOut = admin.signOut()
    await vi.advanceTimersByTimeAsync(0)
    const otherTab = createAuthSession(ADMIN_PREFIX, socket().client)
    const newToken = await login(otherTab, 'operator@example.test')
    answer()
    await signedOut
    return { oldToken, newToken, jar: saved(ADMIN_PREFIX).cookie ?? '' }
  }

  it('a sign-out the server could not complete keeps a session another tab stored meanwhile', async () => {
    const { newToken, jar } = await signInDuringSignOut(503)
    expect(service.revoked).toEqual([])
    expect(jar).toContain(newToken)
  })

  /* The plugin applies the cleared cookies of a completed sign-out to the jar
     as it is when the answer arrives, so they also replace a session another
     tab stored while the request ran. That tab signs in again, a known effect
     of the plugin's sign-out (qivo-internal docs/better-auth-upgrade.md). */
  it('a completed sign-out also forgets a session another tab stored meanwhile', async () => {
    const { oldToken, newToken, jar } = await signInDuringSignOut()
    expect(service.revoked).toEqual([oldToken])
    expect(jar).not.toContain(newToken)
    // the server still holds the newer session, until its expiry
    expect(service.sessions.has(newToken)).toBe(true)
  })

  it('a sign-out pressed again while it runs sends one request', async () => {
    const { admin } = pair()
    const token = await login(admin, 'operator@example.test')
    await Promise.all([admin.signOut(), admin.signOut()])
    expect(service.requests.filter((request) => request.path === '/sign-out')).toHaveLength(1)
    expect(service.revoked).toEqual([token])
  })

  it.each([
    ['a failure from the server', 503],
    ['no answer in time', 'hang' as const],
  ])('a sign-out that gets %s still forgets the session here', async (_, failure) => {
    const { admin, adminSocket } = pair()
    const token = await login(admin, 'operator@example.test')
    service.fail('/sign-out', failure)
    const signedOut = admin.signOut()
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(signedOut).resolves.toBeUndefined()
    expect(adminSocket.clearAuth).toHaveBeenCalledOnce()
    expect(saved(ADMIN_PREFIX)).toEqual({ cookie: '{}', cache: '{}' })
    expect(admin.authClient.getCookie()).toBe('')
    // the server did not end the session, which lasts until its expiry
    expect(service.sessions.has(token)).toBe(true)
  })

  it('an offline sign-out still clears only its own local jar and socket', async () => {
    const { app, admin, appSocket, adminSocket } = pair()
    const appToken = await login(app, 'nora@example.test')
    const adminToken = await login(admin, 'operator@example.test')
    const appBefore = saved(APP_PREFIX)
    service.fail('/sign-out')
    await expect(admin.signOut()).resolves.toBeUndefined()
    expect(adminSocket.clearAuth).toHaveBeenCalledOnce()
    expect(appSocket.clearAuth).not.toHaveBeenCalled()
    expect(saved(ADMIN_PREFIX)).toEqual({ cookie: '{}', cache: '{}' })
    expect(saved(APP_PREFIX)).toEqual(appBefore)
    expect(await appSocket.token()).toBe(`jwt:${appToken}:nora@example.test`)
    // A failed HTTP request cannot establish that server revocation happened.
    expect(service.revoked).toEqual([])
    expect(service.sessions.has(adminToken)).toBe(true)
  })
})
