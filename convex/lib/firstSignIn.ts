import { type AuthEndpointContext, getCurrentAuthEndpointContext } from '@better-auth/core/context'
import { BASE_ERROR_CODES } from '@better-auth/core/error'
import type { BetterAuthPlugin, GenericEndpointContext, User } from 'better-auth'
import {
  APIError,
  createAuthMiddleware,
  createEmailVerificationToken,
  formCsrfMiddleware,
  getSession,
  isAPIError,
  NO_STORE_HEADERS,
  signInEmail,
} from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { verifyJWT } from 'better-auth/crypto'
import { sha256hex } from '../machine/auth'
import type { AuthMailState } from './authMail'

const LIFETIME = 3600
const COOKIE = 'signup'
const identifier = (user: User) => `qivo-signup:${user.id}`
const binding = (proof: string, token: string) => sha256hex(`${proof}:${token}`)

type SignInBody = {
  callbackURL?: unknown
  oauth_query?: unknown
  verificationToken?: unknown
}

const invalidLink = () =>
  new APIError(
    'UNAUTHORIZED',
    {
      code: 'INVALID_TOKEN',
      message: 'This link is invalid or expired. Sign in to get a new link.',
    },
    NO_STORE_HEADERS,
  )

async function completeVerification(ctx: GenericEndpointContext, verificationToken: unknown) {
  // Before hooks run ahead of Better Auth's sign-in validation and form origin check.
  const parsed = signInEmail().options.body.safeParse(ctx.body)
  if (!parsed.success || !ctx.context.options.emailAndPassword?.enabled) return
  await formCsrfMiddleware(ctx)
  const { email, password } = parsed.data
  if (typeof verificationToken !== 'string') throw invalidLink()
  const claims = await verifyJWT<{ email?: unknown; userId?: unknown; updateTo?: unknown }>(
    verificationToken,
    ctx.context.secret,
  )
  if (
    claims?.email !== email.toLowerCase() ||
    typeof claims.userId !== 'string' ||
    claims.updateTo !== undefined
  )
    throw invalidLink()
  const headers = new Headers(ctx.headers)
  const cookie = headers.get('better-auth-cookie')
  if (cookie) headers.append('cookie', cookie)
  const session = await getSession()({
    context: ctx.context,
    headers,
    query: { disableRefresh: true },
  })
  if (session && session.user.id !== claims.userId)
    throw new APIError(
      'FORBIDDEN',
      { code: 'ACCOUNT_MISMATCH', message: 'Sign out of the other account first.' },
      NO_STORE_HEADERS,
    )
  const adapter = ctx.context.internalAdapter
  const record = await adapter.findUserByEmail(claims.email)
  if (record?.user.id !== claims.userId) throw invalidLink()
  if (record.user.emailVerified) return
  const credential = await adapter.findCredentialAccount(record.user.id)
  if (
    !credential?.password ||
    password.length > ctx.context.password.config.maxPasswordLength ||
    !(await ctx.context.password.verify({ hash: credential.password, password }))
  )
    throw new APIError('UNAUTHORIZED', BASE_ERROR_CODES.INVALID_EMAIL_OR_PASSWORD, NO_STORE_HEADERS)
  await adapter.consumeVerificationValue(identifier(record.user))
  await adapter.updateUser(record.user.id, { emailVerified: true })
}

function verificationReturn(callback: unknown, origins: string[]) {
  if (typeof callback !== 'string') return null
  let url: URL
  try {
    url = new URL(callback)
  } catch {
    return null
  }
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    !origins.includes(url.origin) ||
    url.username ||
    url.password
  )
    return null
  const match = /^#verify(?:\?invite=([a-f0-9]{1,2048}))?$/.exec(url.hash)
  if (!match) return null
  const invite = match[1]
  if (callback === `${url.origin}/app${url.hash}`) return { url, invite }
  if (url.pathname !== '/app/~/connect' || invite) return null
  return { url, invite }
}

export function firstSignIn(origins: string[], mail: AuthMailState) {
  let landing: ReturnType<typeof verificationReturn> = null
  let pending: { user: User; token: string } | undefined
  let verified: User | undefined
  let needsPassword: string | undefined
  let bound = false

  const beforeEmailVerification = async (user: User) => {
    const ctx = getCurrentAuthEndpointContext()
    const adapter = ctx.context.internalAdapter
    const accounts = await adapter.findAccounts(user.id)
    if (
      accounts.length &&
      accounts.every(({ providerId }) => providerId === 'google' || providerId === 'microsoft')
    )
      return
    const query = ctx.query as { token?: unknown; callbackURL?: unknown }
    if (typeof query.token !== 'string') throw invalidLink()
    if (query.callbackURL === undefined) {
      const cookie = ctx.context.createAuthCookie(COOKIE, { maxAge: LIFETIME })
      const presented = await ctx.getSignedCookie?.(
        cookie.name,
        `qivo-signup:${ctx.context.secret}`,
      )
      if (presented) {
        const id = identifier(user)
        const expected = await binding(presented, query.token)
        if (
          (await adapter.findVerificationValue(id))?.value === expected &&
          (await adapter.consumeVerificationValue(id))?.value === expected
        ) {
          bound = true
          return
        }
      }
    }
    needsPassword = user.email
    throw new APIError('FORBIDDEN', { code: 'PASSWORD_REQUIRED' })
  }

  const verificationLink = async (endpoint: AuthEndpointContext, user: User, original: string) => {
    if (!landing) return null
    // A resend in the same second would otherwise have the very same token.
    const token = await createEmailVerificationToken(
      endpoint.context.secret,
      user.email,
      undefined,
      LIFETIME,
      { userId: user.id, jti: crypto.randomUUID() },
    ).catch(() => {
      console.error('[auth] first sign-in could not be bound to the browser')
      return original
    })
    if (token !== original) pending = { user, token }
    const params = new URLSearchParams({ token })
    if (landing.invite) params.set('invite', landing.invite)
    landing.url.hash = `verify?${params}`
    return landing.url.href
  }

  const plugin = {
    id: 'qivo-first-sign-in',
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === '/sign-up/email' || ctx.path === '/sign-in/email',
          handler: createAuthMiddleware(async (ctx) => {
            const body = ctx.body as SignInBody | undefined
            if (!body) return
            if (ctx.path === '/sign-in/email' && body.verificationToken !== undefined) {
              ctx.setHeader('Cache-Control', 'no-store')
              await completeVerification(ctx, body.verificationToken)
            }
            landing = verificationReturn(body.callbackURL, origins)
            if (ctx.path !== '/sign-in/email' || !landing) return
            if (
              landing.url.pathname === '/app/~/connect' &&
              (!body.oauth_query ||
                body.oauth_query !== landing.url.search.slice(1) ||
                body.callbackURL !== landing.url.href)
            ) {
              landing = null
              return
            }
            delete body.callbackURL
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === '/sign-up/email' || ctx.path === '/sign-in/email',
          handler: createAuthMiddleware(async (ctx) => {
            if (!landing || mail.outcome !== 'sent') return
            const result = ctx.context.returned
            const replacement = ctx.path === '/sign-in/email'
            if (replacement) {
              if (!isAPIError(result) || result.body?.code !== 'EMAIL_NOT_VERIFIED' || !pending)
                return
            } else if (isAPIError(result)) return
            const cookie = ctx.context.createAuthCookie(COOKIE, { maxAge: LIFETIME })
            const key = `qivo-signup:${ctx.context.secret}`
            const presented = await ctx.getSignedCookie(cookie.name, key)
            const proof = presented || crypto.randomUUID()
            await ctx.setSignedCookie(cookie.name, proof, key, cookie.attributes)
            if (!pending) return
            const adapter = ctx.context.internalAdapter
            try {
              const id = identifier(pending.user)
              const data = {
                value: await binding(proof, pending.token),
                expiresAt: new Date(Date.now() + LIFETIME * 1000),
              }
              if (!replacement || !(await adapter.updateVerificationByIdentifier(id, data)))
                await adapter.createVerificationValue({ identifier: id, ...data })
            } catch {
              console.error('[auth] first sign-in could not be bound to the browser')
            }
            if (!replacement) return
            // Better Auth keeps the endpoint's 403 when an after hook returns only JSON.
            return new Response(
              JSON.stringify({
                token: null,
                user: { email: pending.user.email, emailVerified: false },
              }),
              { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
            )
          }),
        },
        {
          matcher: (ctx) => ctx.path === '/verify-email',
          handler: createAuthMiddleware(async (ctx) => {
            ctx.setHeader('Cache-Control', 'no-store')
            const result = ctx.context.returned
            const query = ctx.query as { token?: unknown; callbackURL?: unknown } | undefined
            if (isAPIError(result)) {
              if (!needsPassword || result.body?.code !== 'PASSWORD_REQUIRED') return
              if (query?.callbackURL !== undefined && typeof query.token === 'string')
                return new Response(null, {
                  status: 302,
                  headers: { Location: `${origins[0]}/app#verify?token=${query.token}` },
                })
              return new Response(
                JSON.stringify({
                  status: false,
                  passwordRequired: true,
                  user: { email: needsPassword },
                }),
                { headers: { 'Content-Type': 'application/json' } },
              )
            }
            if (query?.callbackURL !== undefined) return
            if (!verified) {
              const replay = result as { status?: unknown; user?: unknown } | undefined
              if (replay?.status !== true || replay.user !== null) return
              if (typeof query?.token !== 'string') return
              const claims = await verifyJWT<{ email?: unknown; updateTo?: unknown }>(
                query.token,
                ctx.context.secret,
              )
              if (typeof claims?.email !== 'string' || claims.updateTo !== undefined) return
              return ctx.json({ status: true, user: { email: claims.email } })
            }
            if (bound && !ctx.getCookie(ctx.context.authCookies.sessionToken.name)) {
              const session = await ctx.context.internalAdapter.createSession(verified.id)
              if (session) await setSessionCookie(ctx, { session, user: verified })
            }
            return ctx.json({ status: true, user: { email: verified.email } })
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
  const afterEmailVerification = async (user: User) => {
    verified = user
  }
  const invitationToken = () => landing?.invite
  return {
    plugin,
    verificationLink,
    beforeEmailVerification,
    afterEmailVerification,
    invitationToken,
  }
}
