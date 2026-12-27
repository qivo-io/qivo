import type { AuthEndpointContext } from '@better-auth/core/context'
import type { BetterAuthPlugin, User } from 'better-auth'
import { createAuthMiddleware, createEmailVerificationToken, isAPIError } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { verifyJWT } from 'better-auth/crypto'
import { sha256hex } from '../machine/auth'
import type { AuthMailState } from './authMail'

const LIFETIME = 3600
const COOKIE = 'signup'
const identifier = (user: User) => `qivo-signup:${user.id}`
const binding = (proof: string, token: string) => sha256hex(`${proof}:${token}`)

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
            const body = ctx.body as { callbackURL?: unknown; oauth_query?: unknown } | undefined
            if (!body) return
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
            if (isAPIError(result)) return
            const query = ctx.query as { token?: unknown; callbackURL?: unknown } | undefined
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
            const adapter = ctx.context.internalAdapter
            const record = await adapter.consumeVerificationValue(identifier(verified))
            const cookie = ctx.context.createAuthCookie(COOKIE, { maxAge: LIFETIME })
            const presented = await ctx.getSignedCookie(
              cookie.name,
              `qivo-signup:${ctx.context.secret}`,
            )
            if (
              record &&
              presented &&
              typeof query?.token === 'string' &&
              !ctx.getCookie(ctx.context.authCookies.sessionToken.name) &&
              record.value === (await binding(presented, query.token))
            ) {
              const session = await adapter.createSession(verified.id)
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
  return { plugin, verificationLink, afterEmailVerification, invitationToken }
}
