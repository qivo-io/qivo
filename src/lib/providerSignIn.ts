import { parseSetCookieHeader } from 'better-auth/cookies'
import { type createAuthSession, NO_QUERY, withinRequestBudget } from './authSession'

/* The server finds a provider return's one-time token by its value alone and
   cannot tell which browser asked for it, so a return opened in another
   browser would sign that browser in to the account that signed in. Each
   browser therefore redeems only the return of a sign-in it started. */

// Not an OAuth parameter such as `state` or `nonce`, which a signed
// authorization request on the connection page can hold.
export const SIGN_IN_PARAM = 'qivo_sign_in'
const PENDING_KEY = 'qivo:provider-sign-in'
const DISPLAY_KEY = 'qivo:required-sign-in-display'
const LINK_KEY = 'qivo:microsoft-link'
/** How long a provider sign-in this browser started waits for its return. */
export const PROVIDER_SIGN_IN_MS = 10 * 60_000

type Provider = 'azure' | 'google'
export type WorkAttempt = 'linkMicrosoft' | 'google' | 'microsoft'
export type WorkDisplay = { org_name: string; email: string }
type Pending = {
  value: string
  at: number
  provider?: Provider
  work?: WorkAttempt
  switchTicket?: string
  requiredOrgId?: string
}
type AuthClient = ReturnType<typeof createAuthSession>['authClient']
const attemptId = (pending: Pending) => pending.value.slice(0, 32)

function forgetDisplay() {
  try {
    sessionStorage.removeItem(DISPLAY_KEY)
  } catch {
    // The sign-in still works when the tab cannot store its retry heading.
  }
}

function readDisplay(pending: Pending): WorkDisplay | undefined {
  const age = Date.now() - pending.at
  if (
    pending.work !== 'google' ||
    pending.provider !== 'google' ||
    !pending.requiredOrgId ||
    pending.switchTicket ||
    age < 0 ||
    age > PROVIDER_SIGN_IN_MS
  )
    return
  try {
    const raw = sessionStorage.getItem(DISPLAY_KEY)
    if (!raw) return
    const saved: unknown = JSON.parse(raw)
    if (
      saved &&
      typeof saved === 'object' &&
      'value' in saved &&
      saved.value === pending.value &&
      'orgId' in saved &&
      saved.orgId === pending.requiredOrgId &&
      'org_name' in saved &&
      typeof saved.org_name === 'string' &&
      'email' in saved &&
      typeof saved.email === 'string'
    )
      return { org_name: saved.org_name, email: saved.email }
  } catch {
    return
  }
}

/** Starts a Google or Microsoft sign-in in this browser, in place of any
    earlier one, and answers the address its return goes to. In the desktop
    app that is `returnURL` unchanged, because the shell checks the return by
    its own state and loads it into the window without the value. `provider`
    names the sign-in when it ends early (endProviderSignIn). Throws when the
    browser refuses the pending sign-in in local storage. */
export function startProviderSignIn(
  returnURL: string,
  provider?: Provider,
  work?: WorkAttempt,
  switchTicket?: string,
  requiredOrgId?: string,
  display?: WorkDisplay,
  sessionId?: string,
  onStarted?: (attempt: string) => void,
): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const pending: Pending = {
    value: Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    at: Date.now(),
    provider,
    work,
    switchTicket,
    requiredOrgId,
  }
  forgetDisplay()
  localStorage.setItem(PENDING_KEY, JSON.stringify(pending))
  onStarted?.(attemptId(pending))
  if (!window.qivoDesktop && work === 'linkMicrosoft' && sessionId) {
    try {
      sessionStorage.setItem(LINK_KEY, JSON.stringify([pending.value, sessionId]))
    } catch {
      // Only the local expiry notice needs this tab's record.
    }
  }
  if (display && requiredOrgId && work === 'google' && provider === 'google' && !switchTicket) {
    const { org_name, email } = display
    try {
      sessionStorage.setItem(
        DISPLAY_KEY,
        JSON.stringify({ value: pending.value, orgId: requiredOrgId, org_name, email }),
      )
    } catch {
      // Only the display is optional. The pending sign-in above is required.
    }
  }
  if (window.qivoDesktop) return returnURL
  const url = new URL(returnURL)
  url.searchParams.set(SIGN_IN_PARAM, pending.value)
  return url.href
}

function readPending(): Pending | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY)
    const pending: unknown = raw ? JSON.parse(raw) : null
    return pending &&
      typeof pending === 'object' &&
      'value' in pending &&
      typeof pending.value === 'string' &&
      'at' in pending &&
      typeof pending.at === 'number'
      ? {
          value: pending.value,
          at: pending.at,
          requiredOrgId:
            'requiredOrgId' in pending && typeof pending.requiredOrgId === 'string'
              ? pending.requiredOrgId
              : undefined,
          switchTicket:
            'switchTicket' in pending && typeof pending.switchTicket === 'string'
              ? pending.switchTicket
              : undefined,
          work:
            'work' in pending &&
            (pending.work === 'linkMicrosoft' ||
              pending.work === 'google' ||
              pending.work === 'microsoft')
              ? pending.work
              : undefined,
          provider:
            'provider' in pending && (pending.provider === 'azure' || pending.provider === 'google')
              ? pending.provider
              : undefined,
        }
      : null
  } catch {
    return null
  }
}

export function returningWorkSignIn(params: URLSearchParams) {
  const pending = readPending()
  const carried = params.get(SIGN_IN_PARAM)
  if (!pending?.work || carried !== (window.qivoDesktop ? null : pending.value)) {
    forgetDisplay()
    return
  }
  return {
    work: pending.work,
    switchTicket: pending.switchTicket,
    requiredOrgId: pending.requiredOrgId,
    display: readDisplay(pending),
  }
}

export function expiredMicrosoftLink(sessionId: string) {
  const pending = readPending()
  if (
    !sessionId ||
    pending?.work !== 'linkMicrosoft' ||
    pending.provider !== 'azure' ||
    Date.now() - pending.at <= PROVIDER_SIGN_IN_MS
  )
    return
  try {
    if (sessionStorage.getItem(LINK_KEY) !== JSON.stringify([pending.value, sessionId])) return
    sessionStorage.removeItem(LINK_KEY)
    return pending.switchTicket ? 'switch' : 'link'
  } catch {
    return
  }
}

function forgetPending() {
  forgetDisplay()
  try {
    localStorage.removeItem(PENDING_KEY)
    sessionStorage.removeItem(LINK_KEY)
  } catch {
    // The browser can deny storage access in a private context.
  }
}

/** Ends this browser's pending provider sign-in, so that its return signs
    nobody in (claimProviderReturn answers `foreign`), whatever its age.
    Answers the provider of one that could still finish, '' when its record
    names none, or null when there was none, or only one older than
    PROVIDER_SIGN_IN_MS. */
export function endProviderSignIn(): Provider | '' | null {
  const pending = readPending()
  forgetPending()
  if (!pending || Date.now() - pending.at > PROVIDER_SIGN_IN_MS) return null
  return pending.provider ?? ''
}

/** Whose a return carrying `carried` is. `ours` is this browser's pending
    provider sign-in, started less than 10 minutes ago, whose value the
    return carries, or in the desktop app carries none. `late` is that
    sign-in after its 10 minutes, and `foreign` is no sign-in of this
    browser. Forgets the sign-in when the return is ours or late, or when it
    ran out, and keeps it for its own return otherwise. */
export function claimProviderReturn(carried: string | null): 'ours' | 'late' | 'foreign' {
  return claimPending(readPending(), carried)
}

function claimPending(pending: Pending | null, carried: string | null) {
  if (!pending) return 'foreign'
  const ranOut = Date.now() - pending.at > PROVIDER_SIGN_IN_MS
  const matches = carried === (window.qivoDesktop ? null : pending.value)
  if (ranOut || matches) forgetPending()
  if (!matches) return 'foreign'
  return ranOut ? 'late' : 'ours'
}

/** What a provider return in this page's address came to. `none`: the
    address holds none. `signedIn`: it signed the page in, or resumed a
    connection's authorization. `foreign`: it belongs to no sign-in this
    browser started, so nothing was sent. `failed`: this browser's own
    sign-in came back without signing in, with an error, after its 10
    minutes or with a token the server refused or never answered for.
    Work sign-ins distinguish an expired attempt, an unanswered request,
    a refused Microsoft link and a session that needs a fresh sign-in. */
export type ProviderReturn =
  | 'none'
  | 'signedIn'
  | 'foreign'
  | 'failed'
  | 'notFresh'
  | 'expired'
  | 'unanswered'
  | 'linkFailed'

// A resumed authorization returns only a redirect. Match its new session before
// Better Auth navigates, without changing the signed request or its destination.
export function connectionRedirect(remember: (token: string) => Promise<void>) {
  return async ({ data, response }: { data: unknown; response: Response }) => {
    if (!data || typeof data !== 'object' || !('redirect' in data) || data.redirect !== true) return
    try {
      const cookies = parseSetCookieHeader(response.headers.get('set-better-auth-cookie') ?? '')
      const session =
        cookies.get('__Secure-better-auth.session_token') ??
        cookies.get('better-auth.session_token')
      const token = session?.value.split('.')[0]
      if (token) await remember(token)
    } catch {}
  }
}

export async function redeemProviderReturn(
  authClient: AuthClient,
  params: URLSearchParams,
  onAuthenticated?: (accountId: string, attempt: string) => void,
  onRedirect?: (token: string, attempt: string) => Promise<void>,
): Promise<ProviderReturn> {
  const ott = params.get('ott')
  const carried = params.get(SIGN_IN_PARAM)
  if (ott === null && carried === null && !(params.has('error') && window.qivoDesktop))
    return 'none'
  const pending = readPending()
  const status = claimPending(pending, carried)
  if (!pending || status === 'foreign') return 'foreign'
  if (status === 'late') return pending.work ? 'expired' : 'failed'
  // An own return without a token is the error address of its sign-in.
  if (!ott) return 'failed'
  const attempt = attemptId(pending)
  const result = await withinRequestBudget((signal) =>
    authClient.crossDomain.oneTimeToken.verify({
      token: ott,
      fetchOptions: {
        signal,
        onSuccess: onRedirect && connectionRedirect((token) => onRedirect(token, attempt)),
      },
    }),
  ).catch(() => null)
  if (result?.error?.status === 403 && result.error.code === 'SESSION_NOT_FRESH') return 'notFresh'
  if (pending.work && !result) return 'unanswered'
  if (pending.work === 'linkMicrosoft' && result?.error?.code === 'UNABLE_TO_LINK_ACCOUNT')
    return 'linkFailed'
  if (!result || result.error) return 'failed'
  const session = result.data?.session
  // A connection's return answers a redirect to its authorization instead.
  if (!session) return 'signedIn'
  // The jar already holds the new session, so a read that fails here only
  // leaves the session cache to the gate's own read.
  await withinRequestBudget((signal) =>
    authClient.getSession({
      ...NO_QUERY,
      fetchOptions: { signal, headers: { Authorization: `Bearer ${session.token}` } },
    }),
  ).catch(() => null)
  authClient.updateSession()
  if (session.userId) onAuthenticated?.(session.userId, attempt)
  return 'signedIn'
}
