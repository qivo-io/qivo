import type { AuthEndpointContext } from '@better-auth/core/context'
import type { BetterAuthPlugin, User } from 'better-auth'
import { createAuthMiddleware, createEmailVerificationToken, isAPIError } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { sha256hex } from '../machine/auth'

const LIFETIME = 3600
const COOKIE = 'signup'
const identifier = (user: User) => `qivo-signup:${user.id}`
const binding = (proof: string, token: string) => sha256hex(`${proof}:${token}`)

function signupReturn(body: unknown, origins: string[]) {
  const callback = (body as { callbackURL?: unknown } | undefined)?.callbackURL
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
  if (url.pathname === '/app' && !url.search) return { url, invite }
  if (url.pathname !== '/app/~/connect' || invite) return null
  return { url, invite }
}

export function firstSignIn(origins: string[]) {
  let signup: { user: User; token: string } | undefined
  let verified: User | undefined

  const signupLink = async (endpoint: AuthEndpointContext, user: User, original: string) => {
    const landing = signupReturn(endpoint.body, origins)
    if (!landing) return null
    // A resend in the same second would otherwise have the very same token.
    const token = await createEmailVerificationToken(
      endpoint.context.secret,
      user.email,
      undefined,
      LIFETIME,
      { userId: user.id, jti: crypto.randomUUID() },
    ).catch(() => {
      console.error('[auth] signup could not be bound to the browser')
      return original
    })
    if (token !== original) signup = { user, token }
    const params = new URLSearchParams({ token })
    if (landing.invite) params.set('invite', landing.invite)
    landing.url.hash = `verify?${params}`
    return landing.url.href
  }

  const plugin = {
    id: 'qivo-first-sign-in',
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === '/sign-up/email' || ctx.path === '/verify-email',
          handler: createAuthMiddleware(async (ctx) => {
            if (isAPIError(ctx.context.returned)) return
            const cookie = ctx.context.createAuthCookie(COOKIE, { maxAge: LIFETIME })
            const key = `qivo-signup:${ctx.context.secret}`
            const presented = await ctx.getSignedCookie(cookie.name, key)
            const adapter = ctx.context.internalAdapter
            if (ctx.path === '/sign-up/email') {
              if (!signupReturn(ctx.body, origins)) return
              const proof = presented || crypto.randomUUID()
              await ctx.setSignedCookie(cookie.name, proof, key, cookie.attributes)
              if (signup) {
                try {
                  await adapter.createVerificationValue({
                    identifier: identifier(signup.user),
                    value: await binding(proof, signup.token),
                    expiresAt: new Date(Date.now() + LIFETIME * 1000),
                  })
                } catch {
                  console.error('[auth] signup could not be bound to the browser')
                }
              }
              return
            }
            if (!verified) return
            const pending = await adapter.consumeVerificationValue(identifier(verified))
            const query = ctx.query as { token?: unknown; callbackURL?: unknown } | undefined
            if (
              !pending ||
              !presented ||
              typeof query?.token !== 'string' ||
              query.callbackURL !== undefined ||
              ctx.getCookie(ctx.context.authCookies.sessionToken.name) ||
              pending.value !== (await binding(presented, query.token))
            )
              return
            const session = await adapter.createSession(verified.id)
            if (session) await setSessionCookie(ctx, { session, user: verified })
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
  const afterEmailVerification = async (user: User) => {
    verified = user
  }
  return { plugin, signupLink, afterEmailVerification }
}
