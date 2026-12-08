import { type createAuthSession, NO_QUERY } from './authSession'

/* The server finds a provider return's one-time token by its value alone and
   cannot tell which browser asked for it, so a return opened in another
   browser would sign that browser in to the account that signed in. Each
   browser therefore redeems only the return of a sign-in it started. */

// Not an OAuth parameter such as `state` or `nonce`, which a signed
// authorization request on the connection page can hold.
export const SIGN_IN_PARAM = 'qivo_sign_in'
const PENDING_KEY = 'qivo:provider-sign-in'
const PENDING_MS = 10 * 60_000

type Pending = { value: string; at: number }
type AuthClient = ReturnType<typeof createAuthSession>['authClient']

/** Starts a Google or Microsoft sign-in in this browser, in place of any
    earlier one, and answers the address its return goes to. In the desktop
    app that is `returnURL` unchanged, because the shell checks the return by
    its own state and loads it into the window without the value. Throws when
    the browser refuses storage. */
export function startProviderSignIn(returnURL: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const pending: Pending = {
    value: Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    at: Date.now(),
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
      ? { value: pending.value, at: pending.at }
      : null
  } catch {
    return null
  }
}

function forgetPending() {
  try {
    localStorage.removeItem(PENDING_KEY)
  } catch {
    // The browser can deny storage access in a private context.
  }
}

/** Answers whether a return carrying `carried` belongs to this browser's
    pending provider sign-in: the sign-in started less than 10 minutes ago,
    and the return carries its value, or in the desktop app carries none.
    Forgets the sign-in when the return belongs to it or it ran out, and
    keeps it for its own return otherwise. */
export function claimProviderReturn(carried: string | null): boolean {
  const pending = readPending()
  if (!pending) return false
  if (Date.now() - pending.at > PENDING_MS) {
    forgetPending()
    return false
  }
  if (carried !== (window.qivoDesktop ? null : pending.value)) return false
  forgetPending()
  return true
}

/** Redeems the one-time token in this page's address when the return belongs
    to this browser's sign-in (claimProviderReturn), and signs the page in.
    Takes the token and the value out of the address first, so a failed
    redemption cannot be repeated from it. Answers whether the address
    carried a token that signed nobody in. */
export async function redeemProviderReturn(authClient: AuthClient): Promise<boolean> {
  const url = new URL(window.location.href)
  const ott = url.searchParams.get('ott')
  const carried = url.searchParams.get(SIGN_IN_PARAM)
  if (ott === null && carried === null) return false
  url.searchParams.delete('ott')
  url.searchParams.delete(SIGN_IN_PARAM)
  window.history.replaceState({}, '', url)
  const ours = claimProviderReturn(carried)
  if (!ott) return false
  if (!ours) return true
  const result = await authClient.crossDomain.oneTimeToken.verify({ token: ott })
  const session = result.data?.session
  // A connection's return answers a redirect to its authorization instead.
  if (!session) return !!result.error
  await authClient.getSession({
    ...NO_QUERY,
    fetchOptions: { headers: { Authorization: `Bearer ${session.token}` } },
  })
  authClient.updateSession()
  return false
}
