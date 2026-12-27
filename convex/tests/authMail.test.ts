/* Run the real auth HTTP handler through its mail and link consumption. Only
 * Lettermint's network boundary is mocked. No hosted data is touched. */
/// <reference types="vite/client" />
import { getCookie, getSetCookie } from '@convex-dev/better-auth/client/plugins'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { components, internal } from '../_generated/api'
import authSchema from '../betterAuth/schema'
import { asciiEmail, cleanEmail } from '../lib/email'
import { newT, plantSeat, runInAuth, withOrg } from './helpers.setup'

const APP = 'http://localhost:5199'
const SITE = 'https://some.convex.site'
const PASSWORD = 'Test-only original password 314159!'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const accepted = () => ({ ok: true, json: async () => ({ message_id: 'test-only-message' }) })
// a final refusal, such as a suppressed recipient: nothing was sent
const refused = () => ({
  ok: false,
  status: 422,
  headers: { get: () => null },
  json: async () => ({}),
})
// a server error: the letter may or may not have gone out
const failing = () => ({
  ok: false,
  status: 500,
  headers: { get: () => null },
  json: async () => ({}),
})

/** An auth backend over convex-test. `mail` false leaves Lettermint
 * unconfigured. The provider mock answers every send. */
function backend(mail = true) {
  vi.stubEnv('SITE_URL', APP)
  vi.stubEnv('CONVEX_SITE_URL', SITE)
  vi.stubEnv('BETTER_AUTH_SECRET', 'test-only-auth-mail-secret-at-least-32-characters')
  vi.stubEnv('LETTERMINT_API_KEY', mail ? 'test-only-project-token' : '')
  vi.stubEnv('MAIL_FROM', mail ? 'no-reply@qivo.io' : '')
  vi.stubEnv('APP_MODE', '')
  vi.stubEnv('QIVO_ALLOW_LOCAL_AUTH_EMAIL_LOG', '')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const provider = vi.fn().mockImplementation(async () => accepted())
  vi.stubGlobal('fetch', provider)
  const t = newT()
  t.registerComponent('betterAuth', authSchema, import.meta.glob('../betterAuth/**/*.*s'))
  // the app's client sends this header, empty before a session exists
  const post = (path: string, input: Record<string, string>, cookie = '') =>
    t.fetch(`/api/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: APP, 'better-auth-cookie': cookie },
      body: JSON.stringify(input),
    })
  const signUp = (email: string, password = PASSWORD) =>
    post('sign-up/email', { email, password, name: 'Mail test' })
  const letters = () => provider.mock.calls.map(([, init]) => JSON.parse(init.body))
  const link = (letter: { text: string }) => new URL(letter.text.match(/https?:\/\/\S+/)![0])
  /** Signs up and follows the verification link. */
  const confirmed = async (email: string) => {
    provider.mockClear()
    const signup = await post('sign-up/email', {
      email,
      password: PASSWORD,
      name: 'Mail test',
      callbackURL: `${APP}/app#verify`,
    })
    expect(signup.status).toBe(200)
    const url = link(letters()[0])
    const verified = await t.fetch(`/api/auth/verify-email?${url.hash.slice('#verify?'.length)}`, {
      headers: { Origin: APP, 'better-auth-cookie': cookies(signup) },
    })
    expect(await json(verified)).toEqual({ status: true, user: { email } })
    provider.mockClear()
  }
  return { t, provider, post, signUp, letters, link, confirmed }
}

// convex's tsconfig declares a Response without json()
const json = async (response: Response) => JSON.parse(await response.text())

const answer = async (response: Response) => ({
  status: response.status,
  body: await response.text(),
})

const cookies = (response: Response) =>
  getCookie(getSetCookie(response.headers.get('set-better-auth-cookie') ?? ''))

function appSignup() {
  const { t, post, letters, link, confirmed, provider } = backend()
  const email = 'newcomer@example.test'
  const register = async ({
    callbackURL = `${APP}/app#verify`,
    cookie = '',
    address = email,
  } = {}) => {
    const response = await post(
      'sign-up/email',
      { email: address, password: PASSWORD, name: 'Mail test', callbackURL },
      cookie,
    )
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({
      token: null,
      user: { email: address, emailVerified: false },
    })
    return cookies(response)
  }
  const get = (path: string, cookie: string) =>
    t.fetch(`/api/auth/${path}`, { headers: { Origin: APP, 'better-auth-cookie': cookie } })
  const firstToken = () =>
    new URLSearchParams(link(letters()[0]).hash.slice('#verify?'.length)).get('token')!
  const verifyResponse = (cookie: string, token?: string) =>
    get(`verify-email?token=${token ?? firstToken()}`, cookie)
  const verify = async (cookie: string, token?: string) => {
    const response = await verifyResponse(cookie, token)
    expect(response.status, await response.text()).toBe(200)
    return cookies(response)
  }
  const session = async (cookie: string) => json(await get('get-session', cookie))
  const replace = async (callbackURL = `${APP}/app#verify`, cookie = '') => {
    const response = await post('sign-in/email', { email, password: PASSWORD, callbackURL }, cookie)
    expect(response.status).toBe(200)
    expect(await json(response)).toEqual({ token: null, user: { email, emailVerified: false } })
    const url = link(letters().at(-1))
    expect(url.href.split('#')[0]).toBe(`${APP}/app`)
    expect(url.hash).toMatch(/^#verify\?token=[\w.-]+(&invite=[a-f0-9]+)?$/)
    const params = new URLSearchParams(url.hash.slice('#verify?'.length))
    return { cookie: cookies(response), token: params.get('token')!, invite: params.get('invite') }
  }
  return {
    t,
    post,
    letters,
    link,
    confirmed,
    email,
    register,
    provider,
    firstToken,
    verify,
    verifyResponse,
    session,
    replace,
  }
}

describe('the first password sign-in', () => {
  it('signs the signup browser in once and returns to the invitation', async () => {
    const { email, register, letters, link, verify, session } = appSignup()
    const signup = await register({ callbackURL: `${APP}/app#verify?invite=facade12` })
    const letter = letters()[0]
    expect(letter.html).toContain('>Verify email</a>')
    const url = link(letter)
    expect(url.origin + url.pathname + url.search).toBe(`${APP}/app`)
    expect(url.hash).toMatch(/^#verify\?token=[\w.-]+&invite=facade12$/)
    expect(await session(signup)).toBeNull()
    expect(await session(await verify(signup))).toMatchObject({
      user: { email, emailVerified: true },
    })
    expect(await verify(signup)).not.toContain('.session_token=')
  })

  it('leaves the login inactive in every browser until the link and password are used together', async () => {
    const { email, register, post, verifyResponse, session, letters, link, firstToken } =
      appSignup()
    const callback = `${APP}/app/~/connect?client_id=client&sig=abc%2Bdef`
    const signup = await register({ callbackURL: `${callback}#verify` })
    expect(link(letters()[0]).href.split('#')[0]).toBe(callback)
    const challenge = await verifyResponse('')
    expect(challenge.status).toBe(200)
    expect(challenge.headers.get('cache-control')).toBe('no-store')
    expect(cookies(challenge)).not.toContain('.session_token=')
    expect(await json(challenge)).toEqual({
      status: false,
      passwordRequired: true,
      user: { email },
    })
    const body = { email, verificationToken: firstToken(), callbackURL: `${APP}/app#verify` }
    const wrong = await post('sign-in/email', { ...body, password: 'wrong' })
    expect((await json(wrong)).code).toBe('INVALID_EMAIL_OR_PASSWORD')
    expect(cookies(wrong)).not.toContain('.session_token=')
    expect(letters()).toHaveLength(1)
    const other = await post('sign-in/email', { email, password: PASSWORD }, signup)
    expect((await json(other)).code).toBe('EMAIL_NOT_VERIFIED')
    expect(cookies(other)).not.toContain('.session_token=')
    const signedIn = await post('sign-in/email', { ...body, password: PASSWORD })
    expect(signedIn.status).toBe(200)
    expect(signedIn.headers.get('cache-control')).toBe('no-store')
    expect(await json(signedIn)).toMatchObject({
      redirect: false,
      user: { email, emailVerified: true },
    })
    expect(await session(cookies(signedIn))).toMatchObject({ user: { email, emailVerified: true } })
    expect(letters()).toHaveLength(2)
    const replay = await verifyResponse(signup)
    expect(await json(replay)).toEqual({ status: true, user: { email } })
    expect(cookies(replay)).not.toContain('.session_token=')
  })

  it('refuses invalid, mismatched and expired proof at password entry without sending a replacement', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { register, firstToken, email, post, letters, verifyResponse } = appSignup()
    await register()
    const verificationToken = firstToken()
    const other = 'another@example.test'
    await register({ address: other })
    const complete = (address: string, token: string) =>
      post('sign-in/email', { email: address, password: PASSWORD, verificationToken: token })
    expect((await json(await complete(other, verificationToken))).code).toBe('INVALID_TOKEN')
    expect((await json(await complete(email, 'broken'))).code).toBe('INVALID_TOKEN')
    expect((await json(await verifyResponse(''))).passwordRequired).toBe(true)
    vi.setSystemTime(Date.now() + 3_601_000)
    const expired = await complete(email, verificationToken)
    expect(expired.status).toBe(401)
    expect((await json(expired)).code).toBe('INVALID_TOKEN')
    expect(cookies(expired)).not.toContain('.session_token=')
    expect(letters()).toHaveLength(2)
    expect((await json(await post('sign-in/email', { email, password: PASSWORD }))).code).toBe(
      'EMAIL_NOT_VERIFIED',
    )
  })

  it('does not activate a signup through a callback or without its browser binding', async () => {
    const { t, email, register, firstToken, post, verifyResponse } = appSignup()
    const signup = await register()
    const response = await t.fetch(`/api/auth/verify-email?token=${firstToken()}&callbackURL=%2F`)
    expect(response.headers.get('location')).toBe(`${APP}/app#verify?token=${firstToken()}`)
    expect(response.headers.get('cache-control')).toBe('no-store')
    await runInAuth(t, async (ctx) => {
      for (const row of await ctx.db.query('verification').collect()) await ctx.db.delete(row._id)
    })
    const challenge = await verifyResponse(signup)
    expect(await json(challenge)).toEqual({
      status: false,
      passwordRequired: true,
      user: { email },
    })
    expect((await json(await post('sign-in/email', { email, password: PASSWORD }))).code).toBe(
      'EMAIL_NOT_VERIFIED',
    )
  })

  it('keeps a different session when the link and password are supplied in that browser', async () => {
    const { register, firstToken, post, confirmed, email, session, verifyResponse } = appSignup()
    const other = 'other@example.test'
    await confirmed(other)
    const cookie = cookies(await post('sign-in/email', { email: other, password: PASSWORD }))
    await register()
    const body = { email, password: PASSWORD, verificationToken: firstToken() }
    const refused = await post('sign-in/email', body, cookie)
    expect(refused.status).toBe(403)
    expect((await json(refused)).code).toBe('ACCOUNT_MISMATCH')
    expect(cookies(refused)).not.toContain('.session_token=')
    expect(await session(cookie)).toMatchObject({ user: { email: other } })
    expect((await json(await verifyResponse(''))).passwordRequired).toBe(true)
  })

  it('does not activate the account on a rejected sign-in request', async () => {
    const { email, register, firstToken, post, verifyResponse } = appSignup()
    await register()
    const body = { email, password: PASSWORD, verificationToken: firstToken(), rememberMe: 'yes' }
    const refused = await post('sign-in/email', body)
    expect(refused.status).toBe(400)
    expect((await json(await verifyResponse(''))).passwordRequired).toBe(true)
  })

  it('gives a duplicate signup the same cookie format but no right to sign in', async () => {
    const { register, verify, letters } = appSignup()
    const first = await register()
    const duplicate = await register()
    expect(letters()[1].subject).toBe('Your Qivo account')
    expect(duplicate).not.toBe(first)
    const format = (cookies: string) => cookies.replace(/=[^;]*/g, (value) => `=${value.length}`)
    expect(format(duplicate)).toBe(format(first))
    expect(await verify(duplicate)).not.toContain('.session_token=')
  })

  it('keeps only a current invitation for the same address in a duplicate signup reminder', async () => {
    const { t, email, register, letters, link } = appSignup()
    const { org } = await withOrg(t)
    const seat = await plantSeat(t, { org_id: org.id, email })
    await t.action(internal.invites.sendFromApp, { invites: [{ profile_id: seat.id }] })
    const invitation = link(letters()[0])
    const token = new URLSearchParams(invitation.hash.slice('#signup?'.length)).get('invite')
    expect(token).toMatch(/^[a-f0-9]+$/)
    const callbackURL = `${APP}/app#verify?invite=${token}`
    await register({ callbackURL })
    await register({ callbackURL })
    const reminder = letters().at(-1)
    expect(reminder.subject).toBe('Your Qivo account')
    expect(link(reminder).href).toBe(`${APP}/app#signin?invite=${token}`)

    const other = 'other@example.test'
    await register({ address: other })
    await register({ address: other, callbackURL })
    await register({ callbackURL: `${callbackURL}00` })
    await t.run((ctx) => ctx.db.patch(seat._id, { active: false }))
    await register({ callbackURL })
    const generic = letters().slice(-3)
    expect(generic.map((letter) => letter.to)).toEqual([[other], [email], [email]])
    for (const letter of generic) expect(link(letter).href).toBe(`${APP}/app`)
  })

  it('still signs in from the first letter after a retry and another signup in that browser', async () => {
    const { register, verify, session, email } = appSignup()
    const initial = await register()
    const retry = await register({ cookie: initial })
    const latest = await register({ cookie: retry, address: 'another@example.test' })
    expect(await session(await verify(latest))).toMatchObject({
      user: { email, emailVerified: true },
    })
  })

  it('does not let two browsers choose a shared signup cookie', async () => {
    const { register, verify, letters, link } = appSignup()
    const sample = await register({ address: 'another@example.test' })
    const cookie = sample.replace(/=[^;]+/g, '=untrusted')
    await register({ cookie })
    const duplicate = await register({ cookie })
    const params = new URLSearchParams(link(letters()[1]).hash.slice('#verify?'.length))
    expect(await verify(duplicate, params.get('token')!)).not.toContain('.session_token=')
  })

  it('returns only the verified address and keeps an existing session for a different account', async () => {
    const { register, post, confirmed, verifyResponse, session, email: verified } = appSignup()
    const email = 'other@example.test'
    await confirmed(email)
    const signup = await register()
    const signedIn = cookies(await post('sign-in/email', { email, password: PASSWORD }))
    const response = await verifyResponse(`${signup}; ${signedIn}`)
    expect(await json(response)).toEqual({ status: true, user: { email: verified } })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(cookies(response)).not.toContain('.session_token=')
    expect(await session(signedIn)).toMatchObject({ user: { email } })
  })

  it('refuses the first session for a login banned before verification', async () => {
    const { t, register, verifyResponse, email } = appSignup()
    const signup = await register()
    await t.mutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: 'user',
        where: [{ field: 'email', value: email }],
        update: { banned: true },
      },
    })
    const response = await verifyResponse(signup)
    expect(response.status).toBe(403)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect((await json(response)).code).toBe('BANNED_USER')
    expect(cookies(response)).not.toContain('.session_token=')
  })

  it('keeps a callback outside the app on the ordinary verification flow', async () => {
    const { register, letters, link, email, post } = appSignup()
    const callback = `${APP}/admin#verify`
    await register({ callbackURL: callback })
    const url = link(letters()[0])
    expect(url.origin).toBe(SITE)
    expect(url.searchParams.get('callbackURL')).toBe(callback)
    const foreign = await post('sign-in/email', {
      email,
      password: PASSWORD,
      callbackURL: 'https://other.example.test/app#verify',
    })
    expect(foreign.status).toBe(403)
    expect(cookies(foreign)).not.toContain('.signup=')
    expect(
      letters()
        .slice(1)
        .map((letter) => link(letter).origin),
    ).not.toContain('https://other.example.test')
  })

  it('lets an existing unverified account finish sign-in with its first app link', async () => {
    const { register, replace, verify, session, email } = appSignup()
    await register({ callbackURL: `${APP}/app` })
    const { cookie, token } = await replace()
    expect(await session(await verify(cookie, token))).toMatchObject({
      user: { email, emailVerified: true },
    })
  })

  it('keeps the session when a signed-in user verifies a replacement link', async () => {
    const { t, email, confirmed, post, replace, verifyResponse, session, letters, link } =
      appSignup()
    await confirmed(email)
    const signedIn = cookies(await post('sign-in/email', { email, password: PASSWORD }))
    await t.mutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: 'user',
        where: [{ field: 'email', value: email }],
        update: { emailVerified: false },
      },
    })
    expect(await session(signedIn)).toMatchObject({ user: { email, emailVerified: false } })
    expect((await post('send-verification-email', { email }, signedIn)).status).toBe(200)
    const unbound = await verifyResponse('', link(letters()[0]).searchParams.get('token')!)
    expect((await json(unbound)).passwordRequired).toBe(true)
    expect(await session(signedIn)).toMatchObject({ user: { email, emailVerified: false } })
    const { cookie, token } = await replace(`${APP}/app#verify`, signedIn)
    const response = await verifyResponse(`${signedIn}; ${cookie}`, token)
    expect(await json(response)).toEqual({ status: true, user: { email } })
    expect(cookies(response)).not.toContain('.session_token=')
    expect(await session(signedIn)).toMatchObject({ user: { email, emailVerified: true } })
  })

  it('replaces an expired link for an invitation and signs in once in the requesting browser', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { register, verifyResponse, replace, session, email } = appSignup()
    const original = await register()
    vi.setSystemTime(Date.now() + 3_601_000)
    const expired = await verifyResponse(original)
    expect((await json(expired)).code).toBe('TOKEN_EXPIRED')
    expect(expired.headers.get('cache-control')).toBe('no-store')
    const { cookie, token, invite } = await replace(`${APP}/app#verify?invite=facade12`)
    expect(invite).toBe('facade12')
    expect(await session(cookie)).toBeNull()
    const response = await verifyResponse(cookie, token)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await json(response)).toEqual({ status: true, user: { email } })
    expect(await session(cookies(response))).toMatchObject({ user: { email, emailVerified: true } })
    const replay = await verifyResponse(cookies(response), token)
    expect(await json(replay)).toEqual({ status: true, user: { email } })
    expect(replay.headers.get('cache-control')).toBe('no-store')
    expect(cookies(replay)).not.toContain('.session_token=')
    const withoutSession = await verifyResponse(cookie, token)
    expect(await json(withoutSession)).toEqual({ status: true, user: { email } })
    expect(cookies(withoutSession)).not.toContain('.session_token=')
  })

  it('signs in with the latest replacement even when several links were sent together', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { register, replace, verify, session, email } = appSignup()
    await register()
    const earlier = await replace()
    const latest = await replace(`${APP}/app#verify`, earlier.cookie)
    expect(latest.token).not.toBe(earlier.token)
    expect(await session(await verify(latest.cookie, latest.token))).toMatchObject({
      user: { email, emailVerified: true },
    })
    expect(await verify(earlier.cookie, earlier.token)).not.toContain('.session_token=')
  })

  it('keeps automatic sign-in for the requesting browser when another opens its replacement', async () => {
    const { register, replace, verify, verifyResponse, session, email } = appSignup()
    const signup = await register()
    const { cookie, token } = await replace()
    expect((await json(await verifyResponse(signup, token))).passwordRequired).toBe(true)
    expect(await session(await verify(cookie, token))).toMatchObject({
      user: { email, emailVerified: true },
    })
    expect(await verify(signup)).not.toContain('.session_token=')
    expect(await session(cookie)).toBeNull()
  })

  it('does not let a new browser sign in with a previous replacement for the same address', async () => {
    const { register, replace, verify, verifyResponse } = appSignup()
    await register()
    const first = await replace()
    const second = await replace()
    expect((await json(await verifyResponse(second.cookie, first.token))).passwordRequired).toBe(
      true,
    )
    expect(await verify(second.cookie, second.token)).toContain('.session_token=')
  })

  it('keeps verified sign-in in place and still checks the password', async () => {
    const { email, post, confirmed, session, letters } = appSignup()
    await confirmed(email)
    const callbackURL = `${APP}/app#verify?invite=facade12`
    const wrong = await post('sign-in/email', { email, password: 'wrong', callbackURL })
    expect(wrong.status).toBe(401)
    const login = await post('sign-in/email', { email, password: PASSWORD, callbackURL })
    expect((await json(login)).redirect).toBe(false)
    expect(login.headers.get('location')).toBeNull()
    expect(await session(cookies(login))).toMatchObject({ user: { email, emailVerified: true } })
    expect(letters()).toHaveLength(0)
  })

  it('never signs in with an unmarked replacement even if it is sent in the same second', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { email, register, post, verifyResponse, letters, link } = appSignup()
    const signup = await register()
    expect((await post('sign-in/email', { email, password: PASSWORD })).status).toBe(403)
    const replacement = link(letters()[1])
    expect(replacement.origin).toBe(SITE)
    const result = await verifyResponse(signup, replacement.searchParams.get('token')!)
    expect(cookies(result)).not.toContain('.session_token=')
    expect(await json(result)).toEqual({ status: false, passwordRequired: true, user: { email } })
  })
})

it('delivers verification and reset links through the mail provider and consumes both links', async () => {
  const { t, provider, post, letters, link } = backend()
  const email = 'auth-flow@example.test'
  const signup = await post('sign-up/email', {
    email,
    password: PASSWORD,
    name: 'Mail test',
    callbackURL: `${APP}/app`,
  })
  expect(signup.status, await signup.text()).toBe(200)
  expect(provider).toHaveBeenCalledOnce()
  const verification = letters()[0]
  expect(verification.reply_to).toEqual(['support@qivo.io'])
  const verifyUrl = link(verification)
  expect(verifyUrl.origin).toBe(SITE)
  expect(verifyUrl.searchParams.get('callbackURL')).toBe(`${APP}/app`)
  const verified = await t.fetch(`${verifyUrl.pathname}${verifyUrl.search}`)
  expect(verified.status).toBe(302)
  expect(verified.headers.get('cache-control')).toBe('no-store')
  const verificationToken = verifyUrl.searchParams.get('token')!
  expect(verified.headers.get('location')).toBe(`${APP}/app#verify?token=${verificationToken}`)
  const completed = await post('sign-in/email', { email, password: PASSWORD, verificationToken })
  expect(completed.status).toBe(200)
  expect((await json(completed)).user).toMatchObject({ email, emailVerified: true })

  provider.mockClear()
  const reset = await post('request-password-reset', { email, redirectTo: `${APP}/app?reset=1` })
  expect(reset.status, await reset.text()).toBe(200)
  expect(provider).toHaveBeenCalledOnce()
  const message = letters()[0]
  expect(message.reply_to).toEqual(['support@qivo.io'])
  const resetUrl = link(message)
  expect(resetUrl.origin).toBe(SITE)
  const landing = await t.fetch(`${resetUrl.pathname}${resetUrl.search}`)
  expect(landing.status).toBe(302)
  const destination = new URL(landing.headers.get('location')!)
  expect(destination.origin).toBe(APP)
  expect(destination.pathname).toBe('/app')
  expect(destination.searchParams.get('reset')).toBe('1')
  const newPassword = 'Test-only replacement password 271828!'
  const token = destination.searchParams.get('token')!
  expect(token).toBeTruthy()
  expect((await post('reset-password', { token, newPassword })).status).toBe(200)
  expect((await post('sign-in/email', { email, password: newPassword })).status).toBe(200)
  expect((await post('sign-in/email', { email, password: PASSWORD })).status).not.toBe(200)
  expect((await post('reset-password', { token, newPassword: PASSWORD })).status).not.toBe(200)
  expect(provider.mock.calls[0][0]).toBe('https://api.lettermint.co/v1/send')
})

it('mails an existing sign-up address a note instead of a link, and an unknown reset address one too', async () => {
  const { post, signUp, letters, confirmed } = backend()
  await confirmed('known@example.test')

  expect((await signUp('known@example.test', 'Test-only other password 161803!')).status).toBe(200)
  expect(letters()).toHaveLength(1)
  expect(letters()[0]).toMatchObject({ to: ['known@example.test'], subject: 'Your Qivo account' })
  expect(letters()[0].text).toContain(`${APP}/app`)
  expect(letters()[0].text).not.toContain('token=')

  expect((await post('request-password-reset', { email: 'nobody@example.test' })).status).toBe(200)
  expect(letters()).toHaveLength(2)
  expect(letters()[1]).toMatchObject({
    to: ['nobody@example.test'],
    subject: 'Your Qivo password reset request',
  })
  expect(letters()[1].text).toContain(`${APP}/app#signup`)
})

it('counts each letter the provider accepted for usage under no organization, and no other', async () => {
  const { t, provider, post, signUp, confirmed } = backend()
  const counts = async () =>
    Object.fromEntries(
      (await t.run((ctx) => ctx.db.query('usage_counts').collect()))
        .filter((row) => row.org_id === undefined)
        .map((row) => [row.metric, row.count]),
    )
  await confirmed('counted@example.test')
  expect(await counts()).toEqual({ mail_verification: 1 })
  expect((await post('request-password-reset', { email: 'counted@example.test' })).status).toBe(200)
  expect((await post('request-password-reset', { email: 'nobody@example.test' })).status).toBe(200)
  expect((await signUp('counted@example.test')).status).toBe(200)
  // a letter the provider refused went nowhere
  provider.mockImplementation(async () => refused())
  await post('request-password-reset', { email: 'counted@example.test' })
  await signUp('refused@example.test')
  expect(await counts()).toEqual({
    mail_verification: 1,
    mail_password_reset: 1,
    mail_account_notes: 2,
  })
})

it('refuses an address the sender would never mail before creating anything', async () => {
  const { post, signUp, provider } = backend()
  // Better Auth takes a domain label that ends in a hyphen; the sender does not
  const unmailable = 'anna@exam-.test'
  for (const answer of [
    await signUp(unmailable),
    await post('request-password-reset', { email: unmailable }),
  ]) {
    expect(answer.status).toBe(400)
    expect(await json(answer)).toEqual({
      code: 'UNMAILABLE_EMAIL',
      message: 'Qivo cannot send email to that address. Use another one.',
    })
  }
  expect(provider).not.toHaveBeenCalled()
  // no account was created: sign-in finds none
  expect((await post('sign-in/email', { email: unmailable, password: PASSWORD })).status).toBe(401)
})

it('lets every address Qivo stores sign up with a password, and stores none that cannot', async () => {
  const { signUp } = backend()
  for (const raw of ['anna@bücher.de', "Sean.O'Brien@Company.com"]) {
    const email = cleanEmail(raw)
    expect(email, raw).not.toBeNull()
    expect((await signUp(email ?? '')).status, raw).toBe(200)
  }
  // Better Auth refuses these on sign-up, so no invitation may name them
  for (const raw of ['ivan@правительство.рф', 'jørn@example.no']) {
    expect(cleanEmail(raw), raw).toBeNull()
    expect((await signUp(asciiEmail(raw))).status, raw).toBe(400)
  }
})

it('mails nothing for a reset request that fails validation', async () => {
  const { t, provider, confirmed } = backend()
  await confirmed('known@example.test')
  const reset = await t.fetch('/api/auth/request-password-reset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: APP, 'better-auth-cookie': '' },
    body: JSON.stringify({ email: 'known@example.test', redirectTo: null }),
  })
  expect(reset.status).toBe(400)
  expect(provider).not.toHaveBeenCalled()
})

describe('a person is told when their email could not be sent', () => {
  it('refuses sign-up, reset and resend before anything is created while mail is off', async () => {
    const { post, signUp, provider } = backend(false)
    const signup = await signUp('off@example.test')
    expect(signup.status).toBe(503)
    expect(await json(signup)).toEqual({
      code: 'AUTH_MAIL_UNAVAILABLE',
      message:
        'Qivo cannot send email right now, so it cannot verify a new account. Try again later.',
    })
    for (const email of ['off@example.test', 'nobody@example.test']) {
      const reset = await post('request-password-reset', { email })
      expect(reset.status).toBe(503)
      expect((await json(reset)).code).toBe('AUTH_MAIL_UNAVAILABLE')
      expect((await post('send-verification-email', { email })).status).toBe(503)
    }
    // no account was left behind that could never be confirmed: once mail
    // works, the same address signs up as new and gets a verification link
    vi.stubEnv('LETTERMINT_API_KEY', 'test-only-project-token')
    vi.stubEnv('MAIL_FROM', 'no-reply@qivo.io')
    expect((await signUp('off@example.test')).status).toBe(200)
    expect(provider).toHaveBeenCalledOnce()
    expect(JSON.parse(provider.mock.calls[0][1].body).subject).toBe(
      'Verify your email address on Qivo',
    )
  })

  it('tells an unconfirmed sign-in that no new link went out while mail is off', async () => {
    const { post, signUp } = backend()
    expect((await signUp('later@example.test')).status).toBe(200)
    vi.stubEnv('LETTERMINT_API_KEY', '')
    const signin = await post('sign-in/email', { email: 'later@example.test', password: PASSWORD })
    expect(signin.status).toBe(403)
    expect(await json(signin)).toEqual({
      code: 'AUTH_MAIL_UNAVAILABLE',
      message:
        'Verify your email first. Qivo cannot send email right now, so no new link was sent. Try again later.',
    })
    // a wrong password is still only a wrong password
    const wrong = await post('sign-in/email', {
      email: 'later@example.test',
      password: 'Test-only wrong password 000000!',
    })
    expect(wrong.status).toBe(401)
  })

  it('reports a refused sign-up the same way for a new and an existing address', async () => {
    const { post, signUp, provider, confirmed } = backend()
    await confirmed('known@example.test')
    provider.mockImplementation(async () => refused())
    const fresh = await answer(await signUp('new@example.test'))
    const existing = await answer(await signUp('known@example.test'))
    expect(fresh).toEqual(existing)
    expect(fresh.status).toBe(503)
    expect(JSON.parse(fresh.body)).toEqual({
      code: 'AUTH_MAIL_NOT_SENT',
      message:
        'We could not send the verification email. Wait a few minutes, then sign in to get a new one.',
    })
    expect(provider).toHaveBeenCalledTimes(2)

    // signing in later mails the fresh link the sentence promises
    provider.mockImplementation(async () => accepted())
    provider.mockClear()
    const signin = await post('sign-in/email', { email: 'new@example.test', password: PASSWORD })
    expect(signin.status).toBe(403)
    expect((await json(signin)).code).toBe('EMAIL_NOT_VERIFIED')
    expect(JSON.parse(provider.mock.calls[0][1].body).subject).toBe(
      'Verify your email address on Qivo',
    )
  })

  it('reports a refused reset the same way for a known and an unknown address', async () => {
    const { post, provider, confirmed } = backend()
    await confirmed('known@example.test')
    provider.mockImplementation(async () => refused())
    const known = await answer(
      await post('request-password-reset', { email: 'known@example.test' }),
    )
    const unknown = await answer(
      await post('request-password-reset', { email: 'nobody@example.test' }),
    )
    expect(known).toEqual(unknown)
    expect(known.status).toBe(503)
    expect(JSON.parse(known.body)).toEqual({
      code: 'AUTH_MAIL_NOT_SENT',
      message: 'We could not send the email. Try again in a few minutes.',
    })
  })

  it('says a send may not have arrived when the provider kept failing', async () => {
    const { post, provider } = backend()
    provider.mockImplementation(async () => failing())
    const reset = await post('request-password-reset', { email: 'nobody@example.test' })
    expect(reset.status).toBe(503)
    expect(await json(reset)).toEqual({
      code: 'AUTH_MAIL_NOT_SENT',
      message:
        'We could not confirm that the email was sent. If it does not arrive, try again in a few minutes.',
    })
    expect(provider).toHaveBeenCalledTimes(3)
  })

  it('tells an unconfirmed sign-in that its new link could not be sent', async () => {
    const { post, signUp, provider } = backend()
    expect((await signUp('later@example.test')).status).toBe(200)
    provider.mockImplementation(async () => refused())
    const signin = await post('sign-in/email', {
      email: 'later@example.test',
      password: PASSWORD,
      callbackURL: `${APP}/app#verify`,
    })
    expect(signin.status).toBe(403)
    expect(cookies(signin)).not.toContain('.signup=')
    expect(cookies(signin)).not.toContain('.session_token=')
    expect(await json(signin)).toEqual({
      code: 'AUTH_MAIL_NOT_SENT',
      message:
        'Verify your email first. We could not send a new link, so try again in a few minutes.',
    })
  })

  it('refuses a resend without a session for every address and sends nothing', async () => {
    const { post, signUp, provider } = backend()
    expect((await signUp('later@example.test')).status).toBe(200)
    provider.mockClear()
    const unconfirmed = await answer(
      await post('send-verification-email', { email: 'later@example.test' }),
    )
    const unknown = await answer(
      await post('send-verification-email', { email: 'nobody@example.test' }),
    )
    expect(unconfirmed).toEqual(unknown)
    expect(unconfirmed.status).toBe(401)
    expect(JSON.parse(unconfirmed.body).message).toBe('Sign in to get a new verification link.')
    expect(provider).not.toHaveBeenCalled()
  })

  it('lets a provider-only login verify without a password after a failed resend', async () => {
    const { t, post, provider, confirmed, letters, link, session } = appSignup()
    await confirmed('provider-login@example.test')
    const signin = await post('sign-in/email', {
      email: 'provider-login@example.test',
      password: PASSWORD,
    })
    const cookie = signin.headers
      .get('set-better-auth-cookie')
      ?.match(/(?:^|,\s*)([^=;,]*session_token=[^;]+)/)?.[1]
    expect(cookie).toBeTruthy()
    await runInAuth(t, async (ctx) => {
      const user = await ctx.db.query('user').unique()
      const account = await ctx.db.query('account').unique()
      await ctx.db.patch(user!._id, { emailVerified: false })
      await ctx.db.patch(account!._id, {
        providerId: 'microsoft',
        accountId: 'test-provider-id',
        password: undefined,
      })
    })
    provider.mockImplementation(async () => refused())
    const input = { email: 'provider-login@example.test', callbackURL: `${APP}/app` }
    const resend = await post('send-verification-email', input, cookie)
    expect(resend.status).toBe(503)
    expect(await json(resend)).toEqual({
      code: 'AUTH_MAIL_NOT_SENT',
      message: 'We could not send the verification email. Try again in a few minutes.',
    })
    provider.mockImplementation(async () => accepted())
    provider.mockClear()
    const again = await post('send-verification-email', input, cookie)
    expect(again.status, await again.text()).toBe(200)
    expect(provider).toHaveBeenCalledOnce()
    const url = link(letters()[0])
    const verified = await t.fetch(`${url.pathname}${url.search}`)
    expect(verified.headers.get('location')).toBe(input.callbackURL)
    expect(await session(cookie!)).toMatchObject({
      user: { email: input.email, emailVerified: true },
    })
  })
})
