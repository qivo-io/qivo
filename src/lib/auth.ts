import { oauthProviderClient } from '@better-auth/oauth-provider/client'
import { createAuthSession } from './authSession'
import { convex } from './convex'
import { DEMO_MODE } from './demoMode'
import { redeemProviderReturn } from './providerSignIn'

/** The app's sign-in storage prefix, under which every tab of a browser
    profile shares one Better Auth session, so the notification leader
    (lib/notificationLeader.ts) names its lock and channel by it. It
    preserves the app's existing namespace so current app logins survive
    the separation; the operator entry point uses ../admin/auth instead. */
export const AUTH_STORAGE_PREFIX = DEMO_MODE ? 'qivo-demo' : 'better-auth'

export const { authClient, armConvexAuth, signOut, signOutIfHeld, clearLocalSession, onSignedIn } =
  createAuthSession(AUTH_STORAGE_PREFIX, convex, oauthProviderClient(), DEMO_MODE)

// Convex's React provider redeems any one-time token in the address, without
// this browser's check, so the app does not use it.
export const handleOAuthReturn = (
  params: URLSearchParams,
  onAuthenticated?: (accountId: string, attempt: string) => void,
  onRedirect?: (token: string, attempt: string) => Promise<void>,
) => redeemProviderReturn(authClient, params, onAuthenticated, onRedirect)
