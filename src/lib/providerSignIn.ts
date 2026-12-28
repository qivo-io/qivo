import { type createAuthSession, NO_QUERY, withinRequestBudget } from './authSession'

/* The server finds a provider return's one-time token by its value alone and
   cannot tell which browser asked for it, so a return opened in another
   browser would sign that browser in to the account that signed in. Each
   browser therefore redeems only the return of a sign-in it started. */

// Not an OAuth parameter such as `state` or `nonce`, which a signed
// authorization request on the connection page can hold.
export const SIGN_IN_PARAM = 'qivo_sign_in'
const PENDING_KEY = 'qivo:provider-sign-in'
/** How long a provider sign-in this browser started waits for its return. */
export const PROVIDER_SIGN_IN_MS = 10 * 60_000

type Provider = 'azure' | 'google'
export type WorkAttempt = 'linkMicrosoft' | 'google' | 'microsoft'
type Pending = {
  value: string
  at: number
  provider?: Provider
  work?: WorkAttempt
  switchTicket?: string
  requiredOrgId?: string
}
type AuthClient = ReturnType<typeof createAuthSession>['authClient']

/** Starts a Google or Microsoft sign-in in this browser, in place of any
    earlier one, and answers the address its return goes to. In the desktop
    app that is `returnURL` unchanged, because the shell checks the return by
    its own state and loads it into the window without the value. `provider`
    names the sign-in when it ends early (endProviderSignIn). Throws when the
    browser refuses storage. */
export function startProviderSignIn(
  returnURL: string,
  provider?: Provider,
  work?: WorkAttempt,
  switchTicket?: string,
  requiredOrgId?: string,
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
  localStorage.setItem(PENDING_KEY, JSON.stringify(pending))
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

export function returningWorkSignIn(url: URL) {
  const pending = readPending()
  if (!pending?.work) return
  const carried = url.searchParams.get(SIGN_IN_PARAM)
  if (carried === (window.qivoDesktop ? null : pending.value))
    return {
      work: pending.work,
      switchTicket: pending.switchTicket,
      requiredOrgId: pending.requiredOrgId,
    }
}

function forgetPending() {
  try {
    localStorage.removeItem(PENDING_KEY)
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
  if (!pending) return null
  forgetPending()
  if (Date.now() - pending.at > PROVIDER_SIGN_IN_MS) return null
  return pending.provider ?? ''
}

/** Whose a return carrying `carried` is. `ours` is this browser's pending
    provider sign-in, started less than 10 minutes ago, whose value the
    return carries, or in the desktop app carries none. `late` is that
    sign-in after its 10 minutes, and `foreign` is no sign-in of this
    browser. Forgets the sign-in when the return is ours or late, or when it
    ran out, and keeps it for its own return otherwise. */
export function claimProviderReturn(carried: string | null): 'ours' | 'late' | 'foreign' {
  const pending = readPending()
  if (!pending) return 'foreign'
  const ranOut = Date.now() - pending.at > PROVIDER_SIGN_IN_MS
  if (ranOut) forgetPending()
  if (carried !== (window.qivoDesktop ? null : pending.value)) return 'foreign'
  forgetPending()
  return ranOut ? 'late' : 'ours'
}

/** What a provider return in this page's address came to. `none`: the
    address holds none. `signedIn`: it signed the page in, or resumed a
    connection's authorization. `foreign`: it belongs to no sign-in this
    browser started, so nothing was sent. `failed`: this browser's own
    sign-in came back without signing in, with an error, after its 10
    minutes or with a token the server refused or never answered for.
    `notFresh`: connecting a new Microsoft account needs a recent session. */
export type ProviderReturn = 'none' | 'signedIn' | 'foreign' | 'failed' | 'notFresh'

/** Redeems the one-time token in this page's address when the return belongs
    to this browser's sign-in (claimProviderReturn), and signs the page in.
    Takes the token and the value out of the address first, so a failed
    redemption cannot be repeated from it. `refused` says whether the
    address carried an error code, which is how the desktop shell loads a
    failed return of the window's sign-in. */
export async function redeemProviderReturn(
  authClient: AuthClient,
  refused: boolean,
): Promise<ProviderReturn> {
  const url = new URL(window.location.href)
  const ott = url.searchParams.get('ott')
  const carried = url.searchParams.get(SIGN_IN_PARAM)
  if (ott === null && carried === null && !(refused && window.qivoDesktop)) return 'none'
  url.searchParams.delete('ott')
  url.searchParams.delete(SIGN_IN_PARAM)
  window.history.replaceState({}, '', url)
  const claim = claimProviderReturn(carried)
  if (claim === 'foreign') return 'foreign'
  // An own return without a token is the error address of its sign-in.
  if (claim === 'late' || !ott) return 'failed'
  const result = await withinRequestBudget((signal) =>
    authClient.crossDomain.oneTimeToken.verify({ token: ott, fetchOptions: { signal } }),
  ).catch(() => null)
  if (result?.error?.status === 403 && result.error.code === 'SESSION_NOT_FRESH') return 'notFresh'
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
  return 'signedIn'
}
