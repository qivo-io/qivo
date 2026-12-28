import {
  type AuthEndpointContext,
  getCurrentAuthContext,
  tryGetCurrentAuthEndpointContext,
} from '@better-auth/core/context'
import { oauthProviderAuthServerMetadata } from '@better-auth/oauth-provider'
import { type AuthFunctions, createClient, type GenericCtx } from '@convex-dev/better-auth'
import { convex, crossDomain } from '@convex-dev/better-auth/plugins'
import { isRunMutationCtx, requireRunMutationCtx } from '@convex-dev/better-auth/utils'
import { type BetterAuthOptions, betterAuth } from 'better-auth/minimal'
import { admin } from 'better-auth/plugins'
import { anonymous } from 'better-auth/plugins/anonymous'
import { makeFunctionReference } from 'convex/server'
import { api, components, internal } from './_generated/api'
import type { DataModel } from './_generated/dataModel'
import authConfig from './auth.config'
import { authTriggers } from './authTriggers'
import authSchema from './betterAuth/schema'
import {
  fieldsSetTo,
  holdsAny,
  PROVIDER_TOKEN_FIELDS,
  SESSION_REQUEST_FIELDS,
  USER_PROFILE_FIELDS,
} from './lib/authData'
import { type AuthMailState, authMailPlugin, RESEND, recordAuthMail } from './lib/authMail'
import { servedAuthRoutes, serveOnly } from './lib/authRoutes'
import { stopValidationEarly } from './lib/authValidation'
import { DEMO_TTL_MS, demoRefusal, isDemoDeployment, requireDemoDeployment } from './lib/demo'
import {
  appOrigins,
  deploymentEnvironment,
  requireSiteUrl,
  SCHEMA_ONLY_ORIGIN,
} from './lib/deployment'
import { firstSignIn } from './lib/firstSignIn'
import { rekeyMicrosoftAccount } from './lib/microsoftAccounts'
import { microsoftLink, microsoftLinkReturn } from './lib/microsoftLink'
import { oauthAdapter } from './lib/oauthAdapter'
import {
  oauthHooks,
  qivoOAuthProvider,
  registerOAuthCode,
  servedServerMetadata,
} from './lib/oauthProvider'
import type { PersonMailMetric } from './lib/usage'
import { type AuthLetterIntent, sendAuthLetter } from './mail'

/* The endpoint a mail callback runs in, or null outside one (a direct call). */
const currentEndpoint = () => getCurrentAuthContext().catch(() => null)

/* A provider sign-in that registers a login whose address the provider did
 * not confirm. Its first confirmation link is sent by the app's confirm
 * screen (AuthGate), where a failed send can be shown, rather than here,
 * where the redirect back to the app could not carry it. */
const registersThroughProvider = (path: string | undefined) =>
  path === '/sign-in/social' || path?.startsWith('/callback/') === true

function googleHostedDomain(profile: { iss: string; email_verified: boolean; hd?: string }) {
  if (profile.iss !== 'https://accounts.google.com' && profile.iss !== 'accounts.google.com')
    return null
  if (profile.email_verified !== true || typeof profile.hd !== 'string') return null
  const domain = profile.hd.toLowerCase()
  if (domain === 'gmail.com' || domain === 'googlemail.com' || domain.length > 253) return null
  const labels = domain.split('.')
  return labels.length > 1 && labels.every((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))
    ? domain
    : null
}

/** The user claims the Convex plugin puts in a token by default: every user
    field but its id and image. */
const userClaims = (user: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(user).filter(([key]) => key !== 'id' && key !== 'image'))

/* The usage metric of each authentication letter. These letters belong to a
 * person, so they count without an organization (usage.ts). */
const AUTH_MAIL_METRIC = {
  verify: 'mail_verification',
  reset: 'mail_password_reset',
  existing: 'mail_account_notes',
  unknown: 'mail_account_notes',
} as const satisfies Record<AuthLetterIntent, PersonMailMetric>

/** Counts one authentication letter the provider accepted. A count that
 * fails is logged and never fails the request whose letter went out. */
async function countAuthMail(ctx: GenericCtx<DataModel>, intent: AuthLetterIntent) {
  if (!isRunMutationCtx(ctx)) return
  try {
    await ctx.runMutation(internal.usage.countPersonMail, { metric: AUTH_MAIL_METRIC[intent] })
  } catch (e) {
    console.error('[usage] authentication letter not counted', {
      intent,
      name: (e as Error)?.name ?? 'error',
    })
  }
}

/* Every token gets its own `jti`. Two tokens minted for one session in the
   same second are otherwise the same bytes, and the Convex client, which
   then sees no new sign-in, never schedules the next refresh. The app asks
   twice at boot, so that is common. The rest is the plugin's own payload,
   every user field but its id and image, with expiry capped at the end of
   the session. A demo token also ends with the demo and omits the user. */
export const tokenPayload =
  (ctx: GenericCtx<DataModel>, demo: boolean) =>
  async ({
    user,
    session,
  }: {
    user: { id: string } & Record<string, unknown>
    session: { expiresAt: Date }
  }) => {
    const jti = crypto.randomUUID()
    const expiresAt = new Date(session.expiresAt).getTime()
    if (!demo) {
      const expiry = expiresAt < Date.now() + 900_000 ? { exp: Math.floor(expiresAt / 1_000) } : {}
      return { ...userClaims(user), ...expiry, jti }
    }
    if (!('runQuery' in ctx)) throw demoRefusal()
    const deadline = await ctx.runQuery(
      makeFunctionReference<'query', { auth_user_id: string }, number>('demo:tokenDeadline'),
      { auth_user_id: user.id },
    )
    return {
      exp: Math.floor(Math.min(Date.now() + 900_000, expiresAt, deadline) / 1_000),
      jti,
    }
  }

// The triggers live in authTriggers.ts, which loads none of Better Auth.
const authFunctions = {
  onCreate: makeFunctionReference('authTriggers:onCreate'),
  onDelete: makeFunctionReference('authTriggers:onDelete'),
} as unknown as AuthFunctions

export const authComponent = createClient<DataModel, typeof authSchema>(components.betterAuth, {
  local: { schema: authSchema },
  authFunctions,
  triggers: authTriggers,
})

export type RecoveryCapture = { url: string | null; user_id?: string }

/* Split from createAuth so betterAuth/adapter.ts (createApi) and the schema
 * generator can consume the options. They and the tests build the options
 * with `{}` as ctx, so ctx must only be dereferenced inside callbacks and
 * the lazy adapter.
 *
 * Every authentication letter is sent while its request waits, and `mail`
 * holds how it went for lib/authMail.ts to report. One options object serves
 * one request, because every HTTP request (http.ts) and every action builds
 * a fresh instance. `recovery` is the operator's recovery-link capture
 * (createCaptureAuth). */
export const createAuthOptions = (
  ctx: GenericCtx<DataModel>,
  opts?: { schemaOnly?: boolean; recovery?: RecoveryCapture },
) => {
  const siteUrl = opts?.schemaOnly ? SCHEMA_ONLY_ORIGIN : requireSiteUrl()
  const environment = opts?.schemaOnly ? undefined : deploymentEnvironment()
  if (environment && environment !== 'development' && !siteUrl.startsWith('https://')) {
    throw new Error('Hosted authentication requires an HTTPS SITE_URL')
  }
  const demo = !opts?.schemaOnly && isDemoDeployment()
  if (environment === 'demo' && !demo)
    throw new Error('The demo environment requires APP_MODE=demo')
  if (demo) requireDemoDeployment()
  const origins = appOrigins(opts)
  const mail: AuthMailState = { outcome: null }
  const firstLogin = firstSignIn(origins, mail)
  const deliver = async (intent: AuthLetterIntent, to: string, url: string) => {
    const outcome = await sendAuthLetter({ intent, to, url })
    recordAuthMail(mail, outcome)
    // A letter only logged for local development is not counted.
    if (outcome === 'sent' && process.env.LETTERMINT_API_KEY) await countAuthMail(ctx, intent)
  }
  const recovery = opts?.recovery
  type ProviderSignIn = {
    providerId: 'microsoft' | 'google'
    accountId: string
    company: string | null
  }
  const providerSignIns = new WeakMap<AuthEndpointContext, ProviderSignIn>()
  const rememberSignIn = (signIn: ProviderSignIn | null) => {
    const endpoint = tryGetCurrentAuthEndpointContext()
    if (endpoint && signIn) providerSignIns.set(endpoint, signIn)
  }
  const recordCompany = async (account: { id: string; providerId: string; accountId: string }) => {
    const endpoint = tryGetCurrentAuthEndpointContext()
    const signIn = endpoint && providerSignIns.get(endpoint)
    if (!signIn || !('runMutation' in ctx)) return
    if (account.providerId !== signIn.providerId || account.accountId !== signIn.accountId) return
    await ctx.runMutation(components.betterAuth.accounts.setCompany, { id: account.id, ...signIn })
  }
  return {
    baseURL: process.env.CONVEX_SITE_URL,
    /* crossDomain does not feed ctx.trustedOrigins — must be explicit or
     * originCheck rejects OAuth/reset redirects back to the app. */
    trustedOrigins: origins,
    database: oauthAdapter(authComponent.adapter(ctx)),
    hooks: demo ? {} : oauthHooks(ctx),
    session: demo ? { expiresIn: DEMO_TTL_MS / 1_000, disableSessionRefresh: true } : undefined,
    /* No write stores the personal data lib/authData.ts lists. A create
     * leaves those fields out. An update that carries a provider token or a
     * picture writes null instead, which also clears what an older row held.
     * Writes without one, such as a password change or a ban, pass through
     * unchanged. The OAuth provider's own tables are other models and keep
     * what MCP connections need. */
    databaseHooks: {
      session: {
        create: {
          before: async (session) => ({
            data: { ...session, ...fieldsSetTo(SESSION_REQUEST_FIELDS, undefined) },
          }),
          after: async (session, endpoint) => {
            if (!endpoint?.path?.startsWith('/callback/') || !('runMutation' in ctx)) return
            const signIn = providerSignIns.get(endpoint)
            providerSignIns.delete(endpoint)
            if (!signIn?.company) return
            await ctx.runMutation(components.betterAuth.sessions.attestWorkIdentity, {
              sessionId: session.id,
              userId: session.userId,
              providerId: signIn.providerId,
              accountId: signIn.accountId,
              company: signIn.company,
            })
          },
        },
      },
      account: {
        create: {
          before: async (account) =>
            holdsAny(account, PROVIDER_TOKEN_FIELDS)
              ? { data: { ...account, ...fieldsSetTo(PROVIDER_TOKEN_FIELDS, undefined) } }
              : undefined,
          after: recordCompany,
        },
        update: {
          before: async (update) =>
            holdsAny(update, PROVIDER_TOKEN_FIELDS)
              ? { data: { ...update, ...fieldsSetTo(PROVIDER_TOKEN_FIELDS, null) } }
              : undefined,
          after: recordCompany,
        },
      },
      verification: { create: { after: (verification) => registerOAuthCode(ctx, verification) } },
      user: {
        create: {
          before: async (user) =>
            holdsAny(user, USER_PROFILE_FIELDS)
              ? { data: { ...user, ...fieldsSetTo(USER_PROFILE_FIELDS, undefined) } }
              : undefined,
        },
        update: {
          before: async (update) =>
            holdsAny(update, USER_PROFILE_FIELDS)
              ? { data: { ...update, ...fieldsSetTo(USER_PROFILE_FIELDS, null) } }
              : undefined,
        },
        delete: {
          after: async (user) => {
            const runner = requireRunMutationCtx(ctx)
            await runner.runMutation(internal.appearance.clearForDeletedLogin, {
              auth_user_id: user.id,
            })
            await runner.runMutation(internal.usage.forgetLogin, { auth_user_id: user.id })
            await runner.runMutation(internal.notifications.forgetLogin, { auth_user_id: user.id })
          },
        },
      },
    },
    emailAndPassword: {
      enabled: !demo,
      requireEmailVerification: true,
      /* A reset, also from the operator's recovery link, ends no session,
       * so the access tokens issued in them, OAuth connections, personal
       * tokens and agent keys keep working (most resets are a forgotten
       * password, not a stolen one). Signing out, a ban and deleting the
       * login still end sessions as before. */
      revokeSessionsOnPasswordReset: false,
      sendResetPassword: async ({ user, url }) => {
        // The operator's recovery link is returned, never mailed.
        if (recovery) Object.assign(recovery, { url, user_id: user.id })
        else await deliver('reset', user.email, url)
      },
      /* Every sign-up sends one letter so mail failures cannot reveal
       * whether the address already has an account (lib/authMail.ts). */
      onExistingUserSignUp: async ({ user }) => {
        const token = firstLogin.invitationToken()
        const invitation = token
          ? await ctx.runQuery(api.invites.landing, { token }).catch(() => null)
          : null
        const hash = invitation?.email === user.email ? `#signin?invite=${token}` : ''
        await deliver('existing', user.email, `${siteUrl}/app${hash}`)
      },
    },
    emailVerification: {
      /* A confirmation link nobody can re-request is a dead end, and the token
       * lives an hour. sendOnSignUp mails a password registration's link,
       * standing in for the `?? requireEmailVerification` fallback
       * better-auth reads otherwise. A provider registration (Microsoft does
       * not verify its mutable email claim, so Entra logins arrive
       * unverified) also reaches the callback, which leaves that first link
       * to the app's confirm screen. sendOnSignIn mails a fresh link when an
       * unverified password login tries again — better-auth never re-sends
       * on its own. */
      sendOnSignUp: !demo,
      sendOnSignIn: !demo,
      beforeEmailVerification: firstLogin.beforeEmailVerification,
      afterEmailVerification: firstLogin.afterEmailVerification,
      sendVerificationEmail: async ({ user, url, token }) => {
        const endpoint = await currentEndpoint()
        if (registersThroughProvider(endpoint?.path)) return
        // a resend without a session is refused for every address (lib/authMail.ts)
        if (endpoint?.path === RESEND && !endpoint.context.session) return
        const link = endpoint && (await firstLogin.verificationLink(endpoint, user, token))
        await deliver('verify', user.email, link ?? url)
      },
    },
    /* Each provider joins only once its OAuth app is registered and its env
     * vars are set — the password flow must work before that. */
    socialProviders: {
      ...(!demo && process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET
        ? {
            microsoft: {
              clientId: process.env.MICROSOFT_CLIENT_ID,
              clientSecret: process.env.MICROSOFT_CLIENT_SECRET,
              tenantId: 'common',
              prompt: 'select_account' as const,
              /* better-auth reads the id, name and email from the ID token,
               * so sign-in needs only the OpenID scopes. The defaults also
               * asked for User.Read, used only to fetch the profile photo,
               * and offline_access, a refresh token Qivo never stores.
               * better-auth still requests the photo with the access token,
               * and Microsoft may still grant User.Read to people or tenants
               * that consented earlier, so disableProfilePhoto is what keeps
               * the photo out of user.image. */
              disableDefaultScope: true,
              scope: ['openid', 'profile', 'email'],
              disableProfilePhoto: true,
              /* Changes no user field. Better Auth calls it with the ID
               * token before it looks the account up, which is when an
               * account Better Auth 1.6 keyed by `sub` moves to `oid`. The
               * account hooks record the token's tenant beside it. */
              mapProfileToUser: async (profile) => {
                const signIn = await rekeyMicrosoftAccount(ctx, profile)
                await microsoftLinkReturn(origins, profile.email, signIn)
                rememberSignIn(signIn)
                return {}
              },
            },
          }
        : {}),
      ...(!demo && process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: process.env.GOOGLE_CLIENT_ID,
              clientSecret: process.env.GOOGLE_CLIENT_SECRET,
              prompt: 'select_account' as const,
              mapProfileToUser: (profile) => {
                rememberSignIn({
                  providerId: 'google',
                  accountId: profile.sub,
                  company: googleHostedDomain(profile),
                })
                return {}
              },
            },
          }
        : {}),
    },
    plugins: [
      convex({
        authConfig,
        jwt: { definePayload: tokenPayload(ctx, demo) },
      }),
      ...(!demo ? [qivoOAuthProvider(ctx, siteUrl, opts?.schemaOnly)] : []),
      firstLogin.plugin,
      ...(!demo ? [microsoftLink(ctx)] : []),
      crossDomain({ siteUrl }),
      ...(recovery
        ? []
        : [authMailPlugin(mail, (email) => deliver('unknown', email, `${siteUrl}/app#signup`))]),
      admin(),
      anonymous({ emailDomainName: 'demo.qivo.invalid', generateName: () => 'Nora' }),
    ],
  } satisfies BetterAuthOptions
}

/* Every instance that serves auth answers only the routes Qivo uses
 * (lib/authRoutes.ts) and checks a large request only until its first
 * problem (lib/authValidation.ts). */
export const createAuth = (ctx: GenericCtx<DataModel>) =>
  serveOnly(stopValidationEarly(betterAuth(createAuthOptions(ctx))), servedAuthRoutes())

/** The authorization server metadata the OAuth provider answers to
 * `request`, with `headers` added, as Qivo serves it
 * (lib/oauthProvider.ts servedServerMetadata). http.ts answers its root
 * metadata routes with it, importing this module only then. */
export const authServerMetadata = async (
  ctx: GenericCtx<DataModel>,
  request: Request,
  headers: Record<string, string>,
) =>
  servedServerMetadata(await oauthProviderAuthServerMetadata(createAuth(ctx), { headers })(request))

/* Operator recovery-link capture (adminAuth.ts): a SECOND Better Auth
 * instance over the same options whose sendResetPassword writes the minted
 * URL into the caller's ref instead of mailing it, and which has no mail
 * hooks, so it works while mail is off and mails nobody about an unknown
 * address. requestPasswordReset awaits the callback inline, so the action
 * reads the ref right after the call returns: no table, no read-back, and the
 * console's "it is not stored anywhere" stays literally true. An email with
 * no login never invokes the callback (anti-enumeration), so a still-null ref
 * means user-not-found. `user_id` is the login the link resets. */
export const createCaptureAuth = (ctx: GenericCtx<DataModel>, captured: RecoveryCapture) =>
  serveOnly(
    stopValidationEarly(betterAuth(createAuthOptions(ctx, { recovery: captured }))),
    servedAuthRoutes(),
  )
