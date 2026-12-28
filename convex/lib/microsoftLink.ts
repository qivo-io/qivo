import { getCurrentAuthEndpointContext } from '@better-auth/core/context'
import type { GenericCtx } from '@convex-dev/better-auth'
import { JWT_COOKIE_NAME } from '@convex-dev/better-auth/plugins'
import type { BetterAuthPlugin, GenericEndpointContext } from 'better-auth'
import {
  APIError,
  addOAuthServerContext,
  createAuthMiddleware,
  getOAuthState,
  getSession,
  NO_STORE_HEADERS,
} from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { symmetricDecodeJWT, symmetricEncodeJWT } from 'better-auth/crypto'
import { components, internal } from '../_generated/api'
import type { DataModel } from '../_generated/dataModel'
import { digestText } from './archiveCursorSeal'
import { MICROSOFT_GUID, workMicrosoftTenant } from './workMicrosoft'

const PURPOSE = 'qivo-link-microsoft'
const PREFIX = 'mslink.'
const refused = () =>
  new APIError('FORBIDDEN', { code: 'UNABLE_TO_LINK_ACCOUNT' }, NO_STORE_HEADERS)

async function source(ctx: GenericEndpointContext) {
  const cookie = ctx.getHeader('better-auth-cookie')
  if (!cookie) throw refused()
  const login = await getSession()({
    context: ctx.context,
    headers: new Headers({ cookie }),
    query: { disableRefresh: true, disableCookieCache: true },
  })
  if (!login?.user.emailVerified) throw refused()
  return login
}

type Source = Awaited<ReturnType<typeof source>>
const challenge = async (nonce: string, { session, user }: Source) =>
  `${PURPOSE}:${await digestText(JSON.stringify([nonce, session.id, user.id, user.email]))}`
const address = (nonce: string, email: string) =>
  digestText(JSON.stringify([nonce, email.toLowerCase()]))

type Link = { nonce: string; accountId: string; company: string; orgId?: string }

// The provider redirects to Convex without the app's cookie. Only the app
// that started the link can finish it, by redeeming the return in that session.
export async function microsoftLinkReturn(
  origins: string[],
  email: string | undefined,
  signIn: { accountId: string; company: string | null } | null,
) {
  const endpoint = getCurrentAuthEndpointContext()
  const { options } = endpoint.context
  endpoint.context.options = {
    ...options,
    account: {
      ...options.account,
      accountLinking: { ...options.account?.accountLinking, disableImplicitLinking: true },
    },
  }
  if (!endpoint.path?.startsWith('/callback/')) return
  const state = await getOAuthState()
  const nonce = state?.serverContext?.microsoftLink
  if (!state || typeof nonce !== 'string') return
  const url = new URL(state.callbackURL)
  if (!origins.includes(url.origin) || url.username || url.password) throw refused()
  url.searchParams.delete('ott')
  if (
    !signIn?.company ||
    !workMicrosoftTenant(signIn.company) ||
    !MICROSOFT_GUID.test(signIn.accountId)
  ) {
    url.searchParams.set('error', 'unable_to_link_account')
  } else if (!email || (await address(nonce, email)) !== state.serverContext?.microsoftAddress) {
    url.searchParams.set('error', 'email_does_not_match')
  } else {
    const orgId = state.serverContext?.microsoftOrgId
    const link: Link = { nonce, accountId: signIn.accountId, company: signIn.company }
    if (typeof orgId === 'string') link.orgId = orgId
    else if (orgId !== undefined) throw refused()
    const token = await symmetricEncodeJWT(link, endpoint.context.secretConfig, PURPOSE, 180)
    url.searchParams.set('ott', PREFIX + token)
  }
  throw new APIError('FOUND', undefined, { ...NO_STORE_HEADERS, Location: url.href })
}

export function microsoftLink(ctx: GenericCtx<DataModel>) {
  return {
    id: 'qivo-link-microsoft',
    hooks: {
      before: [
        {
          matcher: (endpoint) => endpoint.path === '/sign-in/social',
          handler: createAuthMiddleware(async (endpoint) => {
            const body: unknown = endpoint.body
            if (!body || typeof body !== 'object' || !('additionalData' in body)) return
            const { additionalData } = body
            if (
              !additionalData ||
              typeof additionalData !== 'object' ||
              !('linkMicrosoft' in additionalData) ||
              additionalData.linkMicrosoft !== true
            )
              return
            if (!('provider' in body) || body.provider !== 'microsoft' || 'idToken' in body)
              throw refused()
            const orgId =
              'microsoftOrgId' in additionalData ? additionalData.microsoftOrgId : undefined
            if (orgId !== undefined && (typeof orgId !== 'string' || !orgId || orgId.length > 256))
              throw refused()
            const login = await source(endpoint)
            const nonce = crypto.randomUUID()
            await addOAuthServerContext({
              microsoftLink: nonce,
              ...(orgId && { microsoftOrgId: orgId }),
              microsoftAddress: await address(nonce, login.user.email),
            })
            await endpoint.context.internalAdapter.createVerificationValue({
              identifier: await challenge(nonce, login),
              value: PURPOSE,
              expiresAt: new Date(Date.now() + 600_000),
            })
          }),
        },
        {
          matcher: (endpoint) => endpoint.path === '/cross-domain/one-time-token/verify',
          handler: createAuthMiddleware(async (endpoint) => {
            const body: unknown = endpoint.body
            const token = body && typeof body === 'object' && 'token' in body ? body.token : null
            if (typeof token !== 'string' || !token.startsWith(PREFIX)) return
            if (token.length > 2048 || !('runMutation' in ctx)) throw refused()
            const login = await source(endpoint)
            const link = await symmetricDecodeJWT<Link>(
              token.slice(PREFIX.length),
              endpoint.context.secretConfig,
              PURPOSE,
            )
            if (!link) throw refused()
            const adapter = endpoint.context.internalAdapter
            const proof = await adapter.consumeVerificationValue(await challenge(link.nonce, login))
            if (proof?.value !== PURPOSE) throw refused()
            const { user } = login
            const account = { accountId: link.accountId, company: link.company, userId: user.id }
            const linked = await ctx.runMutation(internal.signIn.linkMicrosoft, {
              ...account,
              orgId: link.orgId,
              sessionId: login.session.id,
              email: user.email,
              freshAge: endpoint.context.sessionConfig.freshAge,
            })
            if (linked === 'stale')
              throw new APIError('FORBIDDEN', { code: 'SESSION_NOT_FRESH' }, NO_STORE_HEADERS)
            if (!linked) throw refused()
            const session = await adapter.createSession(user.id)
            if (!session) throw refused()
            await ctx.runMutation(components.betterAuth.sessions.attestWorkIdentity, {
              ...account,
              sessionId: session.id,
              providerId: 'microsoft',
            })
            await setSessionCookie(endpoint, { session, user })
            const jwt = endpoint.context.createAuthCookie(JWT_COOKIE_NAME, { maxAge: 0 })
            endpoint.setCookie(jwt.name, '', jwt.attributes)
            const cookie = endpoint.responseHeaders.get('set-cookie')
            if (!cookie) throw refused()
            endpoint.responseHeaders.delete('set-cookie')
            endpoint.setHeader('Set-Better-Auth-Cookie', cookie)
            endpoint.setHeader('Cache-Control', 'no-store')
            return endpoint.json({ session, user })
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}
