import type { FunctionReturnType } from 'convex/server'
import { ConvexError } from 'convex/values'
import type { ParseKeys } from 'i18next'
import { Fragment, Suspense, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { api } from '../convex/_generated/api'
import { CONNECTION_REQUEST_INVALID } from '../convex/lib/connectionRequest'
import { asciiEmail } from '../convex/lib/email'
import type { Refusal } from '../convex/lib/functions'
import { LIMITS, SLUG_SHAPE } from '../convex/lib/limits'
import type { Seatless } from '../convex/lib/workspaceJoin'
import { AppearanceProvider } from './AppearanceProvider'
import { AuthFailure } from './components/AuthFailure'
import { LegalLink, LegalLinks } from './components/LegalLink'
import { LimitedInput } from './components/LimitedField'
import { OAuthConnect } from './components/OAuthConnect'
import { Icon } from './components/qivo'
import { Wordmark } from './components/Wordmark'
import { LanguageSelect } from './i18n/LanguageSelect'
import { useLanguageAccount } from './i18n/useLanguageAccount'
import {
  armConvexAuth,
  authClient,
  signOut as authSignOut,
  handleOAuthReturn,
  signOutIfHeld,
} from './lib/auth'
import { type AuthLanding, emailLink, INVITE_TOKEN } from './lib/authLanding'
import { NO_QUERY, refusesSession, withinRequestBudget } from './lib/authSession'
import { billingError, billingMoney, readOnlyRefusal } from './lib/billingDisplay'
import { noteCheckoutFailure, noteCheckoutReturn } from './lib/checkoutLanding'
import { convex } from './lib/convex'
import { overLimit } from './lib/fieldLimits'
import { lazyFromModule } from './lib/lazyModule'
import { leaveDeliberately, pageLeaving, useUnsaved } from './lib/leaveGuard'
import { watchLive } from './lib/liveView'
import { LOAD_FAULT_TEXT, loadFailureText } from './lib/loadFailure'
import { oauthConnectRequest, oauthNeedsLogin } from './lib/oauthConnection'
import { reloadPage } from './lib/pageHistory'
import {
  connectionRedirect,
  endProviderSignIn,
  expiredMicrosoftLink,
  PROVIDER_SIGN_IN_MS,
  type ProviderReturn,
  returningWorkSignIn,
  startProviderSignIn,
  type WorkAttempt,
  type WorkDisplay,
} from './lib/providerSignIn'
import { addressedTask, myViewBookmark } from './lib/router'
import { unconfirmedNote } from './lib/unconfirmedNote'
import { beginUpdateBlock, isUpdateBlocked, useUpdateBlocker } from './lib/updateSafety'
import { type WorkMethod, WorkSignInContext } from './lib/workSignIn'
import { loadWorkspace, preloadWorkspacePage } from './lib/workspacePreload'
import { discardRevokedWorkspace, ISSUE_PREFIX, initStore, P } from './store/planner'

const App = lazyFromModule(loadWorkspace, (module) => module.default)

function signInPath(path: string, hash: string): string {
  if (path === '/app/~/settings/account-notifications') return path
  const task = addressedTask(path, '')
  if (
    task &&
    task.slug.length <= LIMITS.slug.max &&
    SLUG_SHAPE.test(task.slug) &&
    task.ref.startsWith(`${ISSUE_PREFIX}-`) &&
    path === `/app/${task.slug}/tasks/${task.ref.toLowerCase()}`
  )
    return path
  return myViewBookmark(path, hash) ?? '/app'
}

function desktopOAuthHandoff(params: URLSearchParams) {
  // The hosted callback runs in the user's system browser. It must not
  // exchange the one-time token there: hand it back to the waiting desktop
  // shell through its registered protocol instead.
  if (window.qivoDesktop || !params.has('desktop_auth')) return null
  const state = params.get('desktop_auth') || ''
  const ott = params.get('ott') || ''
  const error = params.get('error') || ''
  if (!/^[a-zA-Z0-9_-]{32,128}$/.test(state)) return null
  if (!ott && !error) return null
  if (ott && !/^[a-zA-Z0-9._~-]{8,2048}$/.test(ott)) return null
  if (error && !/^[A-Z0-9_:-]{1,128}$/i.test(error)) return null
  const callback = new URL('qivo://auth')
  callback.searchParams.set('state', state)
  if (ott) callback.searchParams.set('ott', ott)
  if (error) callback.searchParams.set('error', error)
  return () => {
    try {
      window.location.replace(callback.href)
    } catch {
      // A refused launch must leave the retry available without logging the callback.
    }
  }
}

type AuthKey = ParseKeys<'auth'>
type AuthMessage =
  | AuthKey
  | AuthFailure
  | { text: string; refusal?: Refusal }
  | { code: string }
  | { ended: NonNullable<ReturnType<typeof endProviderSignIn>> }

function AuthText({
  message,
  parts,
}: {
  message: AuthKey
  parts: Record<string, React.ReactNode>
}) {
  const { t } = useTranslation('auth')
  const template = t(message, { skipInterpolation: true })
  return template.split(/\{\{\s*(\w+)\s*\}\}/).map((part, index) => {
    if (index % 2 === 0) return part
    return Object.hasOwn(parts, part) ? <Fragment key={part}>{parts[part]}</Fragment> : null
  })
}

const COMPANY_FEEDBACK = {
  match: 'company.noInvite',
  returningGuest: 'company.noAccess',
  incomplete: 'company.notFound',
} as const

type Phase =
  | 'loading'
  | { openDesktop: () => void }
  | 'signedOut'
  | 'inbox'
  | 'accountChoice'
  | 'sessionChanged'
  | 'linkExpired'
  | 'invitationFailed'
  | 'invitationInactive'
  | 'unverified'
  | 'workSignIn'
  | 'switchFailed'
  | { company: keyof typeof COMPANY_FEEDBACK }
  | 'noProfile'
  | 'sessionFailed'
  | 'workspaceFailed'
  | 'workspaceCodeFailed'
  | 'ready'

type CompanyChoice = 'checkInvitation' | 'startSeparate' | 'createSeparate' | 'refresh'
type AccountChoice = 'switch' | 'stay'

function workError(code: string, returned?: ProviderReturn): AuthMessage {
  if (returned === 'expired') return 'errors.expired'
  if (returned === 'unanswered') return 'errors.connection'
  if (returned === 'notFresh') return 'errors.freshSession'
  if (returned === 'linkFailed') return 'errors.workLink'
  switch (code.toUpperCase()) {
    case 'ACCESS_DENIED':
      return 'errors.cancelled'
    case 'EMAIL_DOES_NOT_MATCH':
      return 'errors.workEmail'
    case 'UNABLE_TO_LINK_ACCOUNT':
      return 'errors.workLink'
    case 'PROVIDER_NOT_FOUND':
      return 'errors.unavailable'
    case 'SESSION_NOT_FRESH':
      return 'errors.freshSession'
    default:
      return authErrorMessage({ code }, 'errors.complete')
  }
}

function unansweredRequest(error: unknown) {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name))
  )
}

/** What the seatless screen says to a login whose seats an organization
    deletion holds, by when the server lets it create an organization
    (convex/lib/billingAccess.ts OrgCreate). `blocked` then means that
    another organization, which is not being deleted, deactivated the
    login's member seat there. */
const SEATS_DELETING: Record<Seatless['create'], AuthKey> = {
  now: 'organization.createNow',
  confirm_guest: 'organization.createNow',
  after_deletion: 'organization.createLater',
  blocked: 'organization.blocked',
}

type SessionResult = Awaited<ReturnType<typeof authClient.getSession>>
type Invitation = NonNullable<FunctionReturnType<typeof api.invites.landing>> & { token: string }
type Requirements = FunctionReturnType<typeof api.identity.requiredSignIns>

function canCreateSeparately(seatless = P.seatless()) {
  return !seatless || seatless.create === 'now' || seatless.create === 'confirm_guest'
}

function openWorkSignIn(method: WorkMethod | 'required') {
  location.assign(`/app?work_sign_in=${method}`)
}

function OrganizationHeading({ name, invited }: { name: string; invited: boolean }) {
  return (
    <h1 className="mb-3 text-base leading-snug text-text-2">
      <AuthText
        message={invited ? 'invite.join' : 'invite.signIn'}
        parts={{
          organization: (
            <bdi className="mt-1 block text-xl font-semibold text-text-1 [overflow-wrap:anywhere]">
              {name}
            </bdi>
          ),
        }}
      />
    </h1>
  )
}

type Verification = {
  email: string | null
  verificationToken?: string
  verifiedLinkToken?: string
  error?: AuthMessage
  expired?: boolean
}
type PasswordVerification = { email: string; verificationToken: string }

function rememberInvite(token: string | null, signup = false) {
  if (token && INVITE_TOKEN.test(token)) {
    history.replaceState({ qivoInvite: { token, signup } }, '')
  } else if (history.state?.qivoInvite) {
    history.replaceState(null, '')
  }
}

function sessionCookie() {
  return /(?:^|; )[^=;]*\.session_token=([^;]+)/.exec(authClient.getCookie())?.[1]
}

/** The price a new organization subscribes at, or null when creating one
    opens no checkout (convex/billing.ts newOrganizationPrice). */
type NewOrgPrice = FunctionReturnType<typeof api.billing.newOrganizationPrice>

/** How long a browser that started to leave for checkout waits before it
    goes on to Billing, should it still be here. */
const CHECKOUT_LEAVE_MS = 20_000

/* Resolves when a page that started to leave for checkout is still here
   after CHECKOUT_LEAVE_MS, as when the person stopped the load, or shows
   again from the back-forward cache after Back. A page that left never
   resolves it. */
function stillHereAfterLeaving() {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      window.removeEventListener('pageshow', onShow)
      resolve()
    }
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) done()
    }
    const timer = setTimeout(done, CHECKOUT_LEAVE_MS)
    window.addEventListener('pageshow', onShow)
  })
}

function AuthShell({ children, legal = true }: { children: React.ReactNode; legal?: boolean }) {
  return (
    <div className="h-[calc(100dvh/var(--app-scale,1))] overflow-y-auto">
      <div className="min-h-full px-5 py-6 [display:grid] [place-items:center]">
        <div
          data-floating-surface
          className="animate-in fade-in slide-in-from-bottom-1 w-full min-w-0 max-w-[340px] p-5 [overflow-wrap:anywhere] [&_button[data-size=default]]:h-auto [&_button[data-size=default]]:min-h-control [&_button[data-size=default]]:whitespace-normal [&_button[data-size=default]]:py-1 [border-radius:var(--r-lg)] [background:var(--surface-1)] [border:1px_solid_var(--border)] [box-shadow:var(--qivo-shadow-pop)]"
        >
          <div className="[font-size:var(--fs-xl)] [margin-bottom:24px]">
            <Wordmark />
          </div>
          {children}
          {legal && <LegalLinks className="mt-6 justify-center" />}
        </div>
      </div>
    </div>
  )
}

/* The address of the login a seatless screen acts for, beside its Use
   another account, so that nobody creates an organization under a login
   that a shared browser kept without seeing whose it is. */
function SignedInAddress({ email }: { email: string }) {
  return (
    <div className="[display:flex] [align-items:center] [gap:8px] [margin-bottom:8px] [font-size:var(--fs-base)] [color:var(--text-1)]">
      <Icon name="mail" size={16} />
      <span data-signed-in-address className="[overflow-wrap:anywhere]">
        {email}
      </span>
    </div>
  )
}

function DesktopSignIn({ openDesktop }: { openDesktop: () => void }) {
  const { t } = useTranslation('common')
  return (
    <AuthShell legal={false}>
      <p className="mb-4 text-pretty text-base leading-normal text-text-1">
        {t('desktopSignIn.continue')}
      </p>
      <Button
        type="button"
        data-auth-open-desktop
        variant="primary"
        className="w-full"
        onClick={openDesktop}
      >
        {t('desktopSignIn.open')}
      </Button>
    </AuthShell>
  )
}

function LoadingScreen() {
  const { t } = useTranslation('auth')
  return (
    <AuthShell legal={false}>
      <div
        data-workspace-loading
        role="status"
        className="[color:var(--text-2)] [font-size:var(--fs-base)]"
      >
        {t('form.loading')}
      </div>
    </AuthShell>
  )
}

/** Keep the loading card over the same background while the workspace loads.
 * Appearance assets continue independently once the planner is ready. */
function WorkspaceStartup({ ready }: { ready: boolean }) {
  /* Background preferences and images are deliberately independent of the
     planner snapshot. They continue loading behind the app, so a slow image
     service can never add an arbitrary two-second blank screen to a login. */
  return ready ? (
    <Suspense fallback={<LoadingScreen />}>
      <App />
    </Suspense>
  ) : (
    <LoadingScreen />
  )
}

/* A code is a machine token, so it is held to one: anything outside this
   shape is not echoed at all. Better Auth surfaces a failed OAuth round trip
   as ?error=<code> on the redirect back — own words only, never provider
   prose above a password field. */
const safeCode = (v: string) => (/^[a-z0-9_.-]{1,40}$/i.test(v) ? v : '')

/* The sentence a refusal of Qivo's own auth hooks carries, such as the one
   for a connection request that is invalid or has run out
   (convex/lib/oauthProvider.ts), or '' when it carries none. */
function serverSentence(error: unknown): string {
  return error &&
    typeof error === 'object' &&
    'error_description' in error &&
    typeof error.error_description === 'string'
    ? error.error_description
    : ''
}

function authErrorMessage(
  error: { code?: string; message?: string },
  fallback: AuthMessage,
): AuthMessage {
  const code = error.code ?? ''
  if (
    code === 'INVALID_EMAIL_OR_PASSWORD' ||
    code === 'INVALID_PASSWORD' ||
    code === 'USER_NOT_FOUND'
  )
    return 'errors.credentials'
  if (code === 'EMAIL_NOT_VERIFIED') return 'errors.unverified'
  if (code === 'BANNED_USER') return 'errors.banned'
  if (code.toUpperCase() === 'STATE_MISMATCH') return 'errors.stateMismatch'
  if (code.toUpperCase() === 'EMAIL_DOES_NOT_MATCH') return 'errors.emailMismatch'
  if (code.toUpperCase() === 'UNABLE_TO_LINK_ACCOUNT') return 'errors.link'
  if (code.toUpperCase() === 'ACCOUNT_NOT_LINKED') {
    return 'errors.notLinked'
  }
  if (code === 'USER_ALREADY_EXISTS') {
    return 'errors.exists'
  }
  // the reset-password token, spent or past its hour — from the landing
  // redirect (?reset=…&error=INVALID_TOKEN) or the resetPassword call itself
  if (code === 'INVALID_TOKEN' || code === 'TOKEN_EXPIRED') {
    return 'errors.resetExpired'
  }
  if (error.message === CONNECTION_REQUEST_INVALID) return 'errors.invalidRequest'
  const refusal = serverSentence(error)
  return refusal ? serverMessage(refusal) : fallback
}

function formError(error: { code?: string; message?: string }, action: AuthFailure['action']) {
  return authErrorMessage(error, { action, code: error.code, message: error.message })
}

function serverMessage(text: string, refusal?: Refusal): AuthMessage {
  if (text === CONNECTION_REQUEST_INVALID) return 'errors.invalidRequest'
  if (text === LOAD_FAULT_TEXT()) return 'errors.loading'
  return { text, refusal }
}

export function AuthGate({ landing }: { landing: AuthLanding }) {
  const { t } = useTranslation('auth')

  function translate(message: AuthMessage | null) {
    if (!message) return null
    if (typeof message === 'string') return t(message)
    if ('action' in message) return <AuthFailure {...message} />
    if ('text' in message) return readOnlyRefusal(message.refusal) ?? message.text
    if ('code' in message) return t('errors.signInCode', { code: message.code })
    const provider =
      message.ended === 'azure'
        ? 'Microsoft'
        : message.ended === 'google'
          ? 'Google'
          : t('work.eitherProvider')
    return t('work.ended', { provider })
  }

  const [connection] = useState(() => oauthConnectRequest(new URL(location.href)))
  const authReturnURL = connection?.returnURL ?? `${location.origin}/app`
  const [phase, setPhase] = useState<Phase>('loading')
  const handingOff = typeof phase === 'object' && 'openDesktop' in phase
  const loadFailed =
    phase === 'sessionFailed' || phase === 'workspaceFailed' || phase === 'workspaceCodeFailed'
  const [appearanceAccount, setAppearanceAccount] = useState<string | null>(null)
  const loadAttempt = useRef(0)
  // the organization the form created and where it opens, until a load of
  // the workspace succeeds
  const opening = useRef<{
    orgId: string
    landing: 'status' | 'billing' | 'workspace'
  } | null>(null)
  const mounted = useRef(true)
  const signingOut = useRef(false)
  // a sign-out under way, which disables the screen's other controls
  const [signOutPending, setSignOutPending] = useState(false)
  const languageAccount = signOutPending || phase === 'signedOut' ? null : appearanceAccount
  const {
    languageStartup,
    languageStartupFailed,
    signupLanguage,
    signedIn: languageSignedIn,
    awaitingVerification,
    verified,
    providerStarted,
    providerReturned,
    redirecting,
    resumed,
  } = useLanguageAccount(languageAccount)
  /* Who the session belongs to, read from getSession. A ref, not state:
     load() consults it in the same tick the mount effect writes it, and a
     setState would still read the old value there. */
  const account = useRef<{
    id?: string
    sessionId?: string
    email: string
    verified: boolean
  } | null>(null)
  /* Keep the sign-in notice across a session read that got no answer,
     so Try again still says why a link failed. */
  const pendingNotice = useRef<{
    message: AuthMessage
    at: 'form' | 'oauth' | 'note'
    checkLinkExpiry?: boolean
  } | null>(null)
  const autoSent = useRef(false)
  const [link, setLink] = useState(landing.link)
  const pendingInvite = useRef<string | null>(null)
  const pendingVerification = useRef<Verification | null>(null)
  const connectionProof = useRef<Verification | null>(null)
  const pendingChoice = useRef<AccountChoice | undefined>(undefined)
  const [invitation, setInvitation] = useState<Invitation | null>(null)
  const invitedMethod = invitation?.sign_in_method
  const requiredInvite = invitedMethod === 'microsoft' || invitedMethod === 'google'
  const [required, setRequired] = useState<Requirements>([])
  const [hasWorkspace, setHasWorkspace] = useState(false)
  const [workRequest, setWorkRequest] = useState<WorkMethod | 'required' | null>(() => {
    const method = new URL(location.href).searchParams.get('work_sign_in')
    return method === 'microsoft' || method === 'google' || method === 'required' ? method : null
  })
  const [accountRecovery, setAccountRecovery] = useState<'offer' | 'signIn' | null>(() =>
    landing.existing ? 'signIn' : null,
  )
  const [retryWork, setRetryWork] = useState<{
    method: WorkMethod
    requiredOrgId?: string
    display?: WorkDisplay
  } | null>(null)
  const workReturn = useRef<{
    attempt: WorkAttempt
    failed: boolean
    requiredOrgId?: string
  } | null>(null)
  const switchTicket = useRef<string | undefined>(undefined)
  const [heldLogin, setHeldLogin] = useState<{
    id: string
    email: string
    verification: Verification | null
  } | null>(null)
  const [mode, setMode] = useState<'in' | 'up' | 'forgot' | 'reset' | PasswordVerification>(() =>
    location.hash === '#signup' || link?.signup ? 'up' : 'in',
  )
  /* Counts the person's moves between the gate's forms, so that a request
     answered after the person left its form leaves the screen alone. */
  const formVisit = useRef(0)
  // the form on screen, for the desktop wait's end, which runs later
  const shownMode = useRef(mode)
  useEffect(() => {
    shownMode.current = mode
  }, [mode])
  const [enteredEmail, setEmail] = useState('')
  const challenge = typeof mode === 'object' ? mode : null
  const email = challenge?.email ?? invitation?.email ?? enteredEmail
  const [password, setPassword] = useState('')
  const [resetToken, setResetToken] = useState('')
  const [showPw, setShowPw] = useState(false) // never persisted — every visit starts hidden
  const [error, setError] = useState<AuthMessage | null>(null)
  /* The provider's own wording, when there is any. Kept apart from `error`
     because it is rendered apart: quoted, attributed, and in --text-2, never
     in the app's --danger voice. */
  const [errorDetail, setErrorDetail] = useState('')
  /* WHICH control the message belongs under. An OAuth refusal arriving on a
     page load has no keystroke behind it, and rendering it below the password
     fields put it ~150px under the button that caused it, beneath a form the
     visitor never touched. */
  const [errorAt, setErrorAt] = useState<'form' | 'oauth'>('form')
  const [note, setNote] = useState<AuthMessage | null>(null)
  const [orgName, setOrgName] = useState('')
  const [acceptGuest, setAcceptGuest] = useState(false)
  // the organization form's price, read before the form shows
  const [price, setPrice] = useState<NewOrgPrice>(null)
  // whether the form has created the organization, whose name is then saved
  const [created, setCreated] = useState(false)
  const [openingPayment, setOpeningPayment] = useState(false)
  const [busy, setBusy] = useState(false)
  // which provider sign-in is starting, '' for none
  const [oauth, setOauth] = useState<'' | 'azure' | 'google'>('')
  // which provider sign-in the desktop app waits for in the system browser
  const [waiting, setWaiting] = useState<'' | 'azure' | 'google'>('')
  // that wait's end, set exactly while it lasts
  const desktopWait = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Reset and verification tokens exist only in memory once removed from the URL.
  const pending = pendingVerification.current
  useUpdateBlocker(
    phase === 'loading' ||
      handingOff ||
      busy ||
      !!oauth ||
      !!waiting ||
      phase === 'inbox' ||
      phase === 'accountChoice' ||
      phase === 'sessionChanged' ||
      phase === 'invitationFailed' ||
      (loadFailed && !!(pending?.verificationToken || pending?.verifiedLinkToken)) ||
      (phase === 'signedOut' && !!(email || password || resetToken || connectionProof.current)) ||
      (phase === 'noProfile' && !!orgName),
  )
  // the first organization's name, typed and not created yet
  useUnsaved(phase === 'noProfile' && !!orgName.trim() && !created)
  const signInButtons = useRef(new Map<string, HTMLButtonElement>())

  /* Every entry point must record the login because load() uses it to
     decide whether the address still needs verification. */
  type SessionUser = { id?: string; email?: string; emailVerified?: boolean } | null | undefined
  function rememberAccount(user: SessionUser, sessionId?: string) {
    if (!user) return
    account.current = {
      id: user.id,
      sessionId,
      email: user.email || '',
      verified: user.emailVerified !== false,
    }
  }

  function showError(message: AuthMessage, at: 'form' | 'oauth', detail = '') {
    setError(message)
    setErrorDetail(detail)
    setErrorAt(at)
  }

  function clearMessages() {
    setError(null)
    setErrorDetail('')
    setNote(null)
  }

  function failSwitch(reason: AuthMessage) {
    switchTicket.current = undefined
    workReturn.current = null
    setWorkRequest(null)
    setRetryWork(null)
    setOauth('')
    showError(reason, 'oauth')
    setPhase('switchFailed')
  }

  // The person's move to another form, which drops the request of the one
  // they leave.
  function moveToForm(next: typeof mode) {
    formVisit.current++
    if (challenge || connectionProof.current) {
      connectionProof.current = null
      setPassword('')
      setShowPw(false)
    }
    setBusy(false)
    setMode(next)
    clearMessages()
  }

  /** Answers a check that the form shown now is still shown. */
  function formStillShown() {
    const visit = formVisit.current
    return () => visit === formVisit.current
  }

  /* `answered` says whether the server answered, with a fault or a rate
     limit, so that the connection is not blamed for it. */
  function showUnreachable(answered: boolean) {
    showError(answered ? 'errors.loading' : 'errors.connection', 'form')
    setPhase('sessionFailed')
  }

  function sessionUnread(e: unknown) {
    // a session read the page's own next load cut off is expected
    if (!pageLeaving()) console.error('[auth] could not establish the session', e)
    showUnreachable(false)
  }

  /* Reads the session and opens the screen it calls for, with the pending
     notice. Only a refusal (401 or 403) or an answer without a session is
     signed out. Any other failure, such as a fault or a rate limit, says
     nothing about the session, so the card says Qivo could not be reached
     and offers no sign-in. */
  async function openSession(
    isActive: () => boolean,
    choice?: CompanyChoice,
    rechecking = false,
  ): Promise<void> {
    const action = pendingChoice.current
    const cookie =
      pendingInvite.current !== null ||
      pendingVerification.current ||
      invitation ||
      pendingNotice.current?.checkLinkExpiry
        ? sessionCookie()
        : null
    function retryChangedSession() {
      pendingChoice.current = undefined
      if (rechecking) return setPhase('sessionChanged')
      return openSession(isActive, choice, true)
    }
    const sessionResult = await withinRequestBudget((signal) =>
      authClient.getSession({
        query: cookie === null ? NO_QUERY.query : { disableRefresh: true },
        fetchOptions: {
          signal,
          onResponse({ response }) {
            // Even without refresh, an expired session can clear a newer tab's cookie
            // before the cross-domain plugin checks which token the request sent.
            if (cookie === null || !response.headers.has('set-better-auth-cookie')) return
            const readOnly = new Response(response.body, response)
            readOnly.headers.delete('set-better-auth-cookie')
            return readOnly
          },
        },
      }),
    )
    if (!isActive()) return
    if (cookie !== null && sessionCookie() !== cookie) return retryChangedSession()
    const { data, error } = sessionResult
    if (error && !refusesSession(error.status)) {
      console.warn('[auth] could not read the session', error.message || String(error.status))
      showUnreachable(true)
      return
    }
    let session = error ? null : data?.session
    if (session && invitation && asciiEmail(data.user.email) !== invitation.email) {
      pendingInvite.current ??= invitation.token
    }
    const token = pendingInvite.current
    const verification = pendingVerification.current
    let targetInvite = invitation
    if (token !== null || verification) {
      const current = session ? { id: session.id, email: data.user.email, verification } : null
      const same =
        current && heldLogin && current.id === heldLogin.id && current.email === heldLogin.email
      pendingChoice.current = undefined
      if (!same || action !== 'stay') {
        const details =
          token && INVITE_TOKEN.test(token)
            ? await withinRequestBudget(() => convex.query(api.invites.landing, { token })).catch(
                () => undefined,
              )
            : null
        if (!isActive()) return
        if (sessionCookie() !== cookie) return retryChangedSession()
        setHeldLogin(current)
        if (details === undefined) {
          if (same) pendingChoice.current = action
          setPhase('invitationFailed')
          return
        }
        const linkEmail = verification?.email
        const invite =
          details && token && (!linkEmail || linkEmail === details.email)
            ? { ...details, token }
            : null
        setInvitation(invite)
        targetInvite = invite
        const target = linkEmail ?? invite?.email
        const unresolved = verification && !linkEmail
        if (current && (unresolved || (target && asciiEmail(current.email) !== target))) {
          if (same && action === 'switch' && cookie) {
            if (!invite) pendingInvite.current = null
            await signOutIfHeld()
            unconfirmedNote.forgetAll()
            if (isActive()) await openSession(isActive)
            return
          }
          if (
            verification?.expired &&
            !link?.takeVerificationToken &&
            token === null &&
            data?.user.emailVerified === false
          ) {
            rememberAccount(data.user, session?.id)
            await load({ knownSession: sessionResult, confirmIfSeated: true })
            return
          }
          setPhase('accountChoice')
          return
        }
        if (token !== null && !invite && !current && !verification) {
          setPhase('invitationInactive')
          return
        }
        if (verification?.verificationToken && data?.user.emailVerified === false) session = null
        if (!session && verification) {
          connectionProof.current = verification.verifiedLinkToken ? verification : null
          if (linkEmail) setEmail(linkEmail)
          if (linkEmail && verification.verificationToken)
            setMode({ email: linkEmail, verificationToken: verification.verificationToken })
          else if (verification.error) showError(verification.error, 'form')
          else setNote('verification.verified')
          if (!invite) rememberInvite(null)
        }
      } else targetInvite = null
      if (
        session &&
        data.user.emailVerified &&
        verification?.email &&
        !verification.error &&
        !verification.verificationToken &&
        verification.email === asciiEmail(data.user.email)
      ) {
        await verified(data.user.id, data.user.email)
        if (!isActive()) return
        if (sessionCookie() !== cookie) return retryChangedSession()
      }
      pendingInvite.current = null
      pendingVerification.current = null
      setHeldLogin(null)
    }
    if (session) {
      connectionProof.current = null
      setInvitation(targetInvite)
    }
    const notice = pendingNotice.current
    pendingNotice.current = null
    if (notice?.checkLinkExpiry && cookie && session) {
      const expired = expiredMicrosoftLink(session.id)
      if (expired === 'switch') return failSwitch('errors.tabExpired')
      if (expired === 'link') return setPhase('linkExpired')
    }
    if (notice && (!session || workReturn.current?.attempt === 'linkMicrosoft')) {
      if (notice.at === 'note') setNote(notice.message)
      else showError(notice.message, notice.at)
    }
    if (!session) {
      account.current = null
      setPhase('signedOut')
      return
    }
    if (connection && oauthNeedsLogin(connection.oauthQuery, session.createdAt)) {
      setPhase('signedOut')
      return
    }
    if (connection && !landing.scrubbed && session.token) {
      await resumed(data.user.id, session.token)
      if (!isActive()) return
    }
    const sameLogin = account.current?.id && account.current.id === data.user.id
    rememberAccount(data.user, session.id)
    await load({
      knownSession: sessionResult,
      companyChoice: sameLogin ? choice : undefined,
      targetInvite,
    })
  }

  function recheckSession(choice?: CompanyChoice, action?: AccountChoice) {
    if (action) pendingChoice.current = action
    clearMessages()
    setAppearanceAccount(null)
    setPhase('loading')
    const attempt = loadAttempt.current
    const active = () => mounted.current && attempt === loadAttempt.current
    void openSession(active, choice).catch((e) => {
      if (active()) sessionUnread(e)
    })
  }

  async function openInvitationReset(token: string, active: () => boolean) {
    const details = await withinRequestBudget(() =>
      convex.query(api.invites.landing, { token }),
    ).catch(() => undefined)
    if (!active()) return
    if (details === undefined) return setPhase('invitationFailed')
    if (details && details.sign_in_method !== 'any' && accountRecovery !== 'signIn') {
      setResetToken('')
      await openSession(active)
      return
    }
    if (details) setInvitation({ ...details, token })
    setMode('reset')
    setPhase('signedOut')
  }

  const watchAccess =
    phase === 'ready' ||
    phase === 'workSignIn' ||
    phase === 'noProfile' ||
    (typeof phase === 'object' && 'company' in phase)
  useEffect(() => {
    if (!watchAccess || !account.current?.verified || signingOut.current) return
    return watchLive<Requirements>(api.identity.requiredSignIns, {}, (result) => {
      if (signingOut.current || 'error' in result) return
      const needs = result.value
      if (needs.some(({ org_id }) => P.seatIn(org_id))) {
        discardRevokedWorkspace()
        recheckSession()
        return
      }
      setRequired(needs)
      if (
        phase === 'workSignIn' &&
        (!workRequest || workRequest === 'required') &&
        (!needs.length ||
          (retryWork?.requiredOrgId && !needs.some((r) => r.org_id === retryWork.requiredOrgId)))
      )
        recheckSession()
      if (
        phase !== 'ready' &&
        phase !== 'workSignIn' &&
        needs.some(
          (need) => !required.some((r) => r.org_id === need.org_id && r.method === need.method),
        )
      )
        recheckSession()
    })
  }, [watchAccess, phase, workRequest, retryWork])

  /* initStore returns null only when this login genuinely holds no seat, and
     THROWS when the load failed. Conflating the two would answer a network
     blip with "create your organization" — an invitation to a duplicate
     tenant for someone who already has one. `landing` says where the new
     organization `createdOrgId` opens. `status` opens Billing when the
     billing status says it needs a subscription, `billing` opens Billing,
     and `workspace` the workspace. */
  async function load({
    createdOrgId,
    knownSession,
    landing = 'status',
    companyChoice,
    confirmIfSeated = false,
    targetInvite = null,
  }: {
    createdOrgId?: string
    knownSession?: SessionResult
    landing?: 'status' | 'billing' | 'workspace'
    companyChoice?: CompanyChoice
    confirmIfSeated?: boolean
    targetInvite?: Invitation | null
  }) {
    if (!mounted.current || signingOut.current) return
    const attempt = ++loadAttempt.current
    setAppearanceAccount(null)
    setAcceptGuest(false)
    setPhase('loading')
    // A load that fails keeps where the new organization opens, for the
    // load that Try again starts.
    if (createdOrgId) opening.current = { orgId: createdOrgId, landing }
    const open = opening.current
    let failure: 'workspaceFailed' | 'workspaceCodeFailed' = 'workspaceFailed'
    try {
      // Download the shell and addressed page while authentication and data
      // loading run. Consent-only visits do not need the planner UI.
      if (!connection) preloadWorkspacePage(location.pathname, location.hash)
      // Finish both attempts before offering Retry. An import failure must not
      // leave an older store initializer running beside the next attempt.
      const [storeResult, workspaceResult] = await Promise.allSettled([
        initStore(
          (accountId) => {
            if (attempt === loadAttempt.current) setAppearanceAccount(accountId)
          },
          knownSession,
          // the task the address names, read with the first parts, so
          // its window shows with the first paint
          { address: addressedTask(location.pathname, location.hash) },
        ),
        connection ? null : loadWorkspace(),
      ])
      if (attempt !== loadAttempt.current) return
      if (workspaceResult.status === 'rejected') {
        failure = 'workspaceCodeFailed'
        throw workspaceResult.reason
      }
      if (storeResult.status === 'rejected') throw storeResult.reason
      const ok = storeResult.value
      if (attempt !== loadAttempt.current) return
      if (confirmIfSeated) {
        if (ok) {
          setAppearanceAccount(null)
          setPhase('accountChoice')
          return
        }
        pendingVerification.current = null
        setHeldLogin(null)
      }
      opening.current = null
      if (open && open.landing !== 'workspace' && P.org.id === open.orgId && !connection) {
        const billing =
          open.landing === 'billing'
            ? null
            : await withinRequestBudget(() =>
                convex.query(api.billing.status, { org_id: open.orgId }),
              ).catch(() => null)
        if (attempt !== loadAttempt.current) return
        if (open.landing === 'billing' || (billing?.enabled && !billing.writable)) {
          history.replaceState(
            null,
            '',
            `/app/${encodeURIComponent(P.org.slug)}/settings/org-billing`,
          )
        }
      }
      /* Seatless AND unverified stops at the verification screen, also on the way
         to an assistant connection: that screen sends a provider login's
         first link, and its link returns to the connection. Checked in this order
         and only here, so a login that DOES hold a seat is never gated on
         verification — the break-glass rescue (adminAuth) claims a seat
         without one. */
      const unverified = account.current !== null && !account.current.verified
      const next = ok ? 'ready' : unverified ? 'unverified' : connection ? 'ready' : 'noProfile'
      setHasWorkspace(!!ok)
      if (next === 'unverified') {
        setPhase(next)
        return
      }
      const needs =
        !ok || targetInvite || workRequest || workReturn.current
          ? await withinRequestBudget(() => convex.query(api.identity.requiredSignIns, {}))
          : []
      if (attempt !== loadAttempt.current) return
      setRequired(needs)
      const invited = targetInvite && needs.some((r) => r.org_id === targetInvite.org_id)
      const { attempt: attempted, failed, requiredOrgId } = workReturn.current ?? {}
      workReturn.current = null
      const method = attempted === 'linkMicrosoft' ? 'microsoft' : attempted
      const target = targetInvite?.org_id ?? requiredOrgId
      const stillBlocked =
        method && needs.find((r) => (target ? r.org_id === target : !ok && r.method === method))
      setRetryWork(
        stillBlocked && requiredOrgId ? { method: stillBlocked.method, requiredOrgId } : null,
      )
      if (stillBlocked && !failed) {
        showError('errors.requirement', 'oauth')
      }
      const linkFailed = attempted === 'linkMicrosoft' && failed && !target
      if (linkFailed && !stillBlocked && ok) setWorkRequest('microsoft')
      const creatingSeparately =
        next === 'noProfile' &&
        (companyChoice === 'startSeparate' || companyChoice === 'createSeparate') &&
        canCreateSeparately()
      if (creatingSeparately) setWorkRequest(null)
      if (!invited || creatingSeparately) {
        rememberInvite(null)
        setInvitation(null)
      }
      if (
        !creatingSeparately &&
        (invited ||
          stillBlocked ||
          (linkFailed && ok) ||
          (needs.length && (!ok || workRequest === 'required')) ||
          (ok && workRequest && workRequest !== 'required'))
      ) {
        setPhase('workSignIn')
        return
      }
      if (next === 'noProfile') {
        const seatless = P.seatless()
        const canCreate = canCreateSeparately(seatless)
        if (canCreate && !seatless?.deleting && knownSession?.data?.user?.emailVerified === true) {
          const status = await withinRequestBudget(() =>
            convex.query(api.identity.companyOrganizationStatus, {}),
          )
          if (attempt !== loadAttempt.current) return
          if (status === 'refresh') {
            if (companyChoice === 'refresh') throw new Error('Membership changed during sign-in')
            await openSession(() => mounted.current && attempt === loadAttempt.current, 'refresh')
            return
          }
          if (status !== 'none' && companyChoice !== 'createSeparate') {
            if (companyChoice === 'checkInvitation') setNote(COMPANY_FEEDBACK[status])
            setPhase({ company: status })
            return
          }
        }
        // The form names the price before it shows, so its button does not
        // change under the person. A failed read shows the form as without
        // billing.
        if (canCreate) {
          const answer = await withinRequestBudget(() =>
            convex.query(api.billing.newOrganizationPrice, {}),
          ).catch(() => null)
          if (attempt !== loadAttempt.current) return
          setPrice(answer)
        }
      }
      setPhase(next)
    } catch (e) {
      if (attempt !== loadAttempt.current) return
      // The raw text, request id included, is for support, not for the card.
      // A failed code download asks for a connection check instead. A load
      // the page's own next load cut off is no failure to report.
      if (!pageLeaving()) console.error('[qivo] workspace load failed:', e)
      setAppearanceAccount(null)
      showError(
        failure === 'workspaceCodeFailed' ? 'errors.connection' : serverMessage(loadFailureText(e)),
        'form',
      )
      setPhase(failure)
    }
  }

  useEffect(() => {
    mounted.current = true
    let active = true
    void (async () => {
      // Let Strict Mode retire the first effect before claiming a one-time return.
      await Promise.resolve()
      if (!active) return
      const params = landing.takeParams()
      const url = new URL(window.location.href)
      if (url.searchParams.has('work_sign_in')) {
        url.searchParams.delete('work_sign_in')
        history.replaceState(history.state, '', url)
      }
      pendingInvite.current = link?.invite ?? null
      pendingVerification.current = null
      pendingChoice.current = undefined
      const openDesktop = desktopOAuthHandoff(params)
      if (openDesktop) {
        setPhase({ openDesktop })
        openDesktop()
        return
      }
      const errorReturned = params.has('error')
      const authError = safeCode(params.get('error') || '')
      /* Polar's return from a finished checkout, which the workspace's
         banner and Billing read from here. The workspace rewrites the
         address, and a reload must not confirm the payment again. */
      const checkoutReturned = url.searchParams.has('checkout')
      if (url.searchParams.get('checkout') === 'complete') {
        const segment = /^\/app\/([^/]+)/.exec(url.pathname)?.[1]
        if (segment) noteCheckoutReturn(segment)
      }
      if (checkoutReturned) {
        url.searchParams.delete('checkout')
        history.replaceState(null, '', url)
      }
      if (params.has('reset')) {
        const resetTok = params.get('token')
        rememberInvite(pendingInvite.current)
        if (resetTok) {
          setResetToken(resetTok)
          if (pendingInvite.current && INVITE_TOKEN.test(pendingInvite.current))
            return openInvitationReset(pendingInvite.current, () => active)
          setMode('reset')
        } else {
          const message = authErrorMessage({ code: authError }, 'errors.resetExpired')
          if (pendingInvite.current !== null) {
            pendingNotice.current = { message, at: 'form' }
            await openSession(() => active)
            return
          }
          showError(message, 'form')
        }
        setPhase('signedOut')
        return
      }
      if (authError) console.warn('[auth] sign-in round-trip failed', { code: authError })
      const {
        work,
        switchTicket: ticket,
        requiredOrgId,
        display,
      } = returningWorkSignIn(params) ?? {}
      const redemption =
        ticket || work === 'linkMicrosoft'
          ? handleOAuthReturn(params)
          : handleOAuthReturn(
              params,
              providerReturned,
              connection ? (token, attempt) => redirecting(token, { attempt }) : undefined,
            )
      if (link) rememberInvite(link.invite, link.signup)
      const returned = await redemption
      if (!active) return
      const failed = returned !== 'signedIn' && returned !== 'none' && returned !== 'foreign'
      // Another browser's error can reveal something about its account.
      const providerFailed =
        work && failed
          ? workError(authError, returned)
          : authError && returned !== 'foreign'
            ? authErrorMessage({ code: authError }, { code: authError })
            : 'errors.signIn'
      if (ticket && failed) {
        if (work !== 'linkMicrosoft') await signOutIfHeld()
        if (active) failSwitch(providerFailed)
        return
      }
      if (ticket && returned === 'signedIn') {
        try {
          const authenticated = await armConvexAuth()
          if (!active) return
          if (!authenticated) return failSwitch('errors.verifySwitch')
          await withinRequestBudget(() => convex.mutation(api.signIn.finishSwitch, { ticket }))
        } catch (error) {
          if (active)
            failSwitch(
              error instanceof ConvexError
                ? serverMessage(loadFailureText(error), error.data)
                : unansweredRequest(error)
                  ? 'errors.connection'
                  : 'errors.confirmSwitch',
            )
          return
        }
        if (!active) return
      }
      workReturn.current =
        !ticket && work && (returned === 'signedIn' || failed)
          ? { attempt: work, failed, requiredOrgId }
          : null
      const token = link?.takeVerificationToken?.()
      if (token != null && returned === 'none' && !errorReturned) {
        const result = token
          ? await withinRequestBudget((signal) =>
              authClient.verifyEmail({ query: { token }, fetchOptions: { signal } }),
            ).catch(() => null)
          : null
        if (!active) return
        const data = result?.data
        const user = data && 'user' in data ? data.user : null
        const email =
          user && typeof user === 'object' && 'email' in user && typeof user.email === 'string'
            ? asciiEmail(user.email)
            : null
        if (data?.status === true && !result.error) {
          pendingVerification.current = {
            email,
            verifiedLinkToken: connection?.oauthQuery && email ? token : undefined,
          }
        } else if (
          data?.status === false &&
          !result.error &&
          'passwordRequired' in data &&
          data.passwordRequired === true &&
          email
        ) {
          pendingVerification.current = { email, verificationToken: token }
        } else {
          const code = result?.error?.code
          const expired = !token || code === 'TOKEN_EXPIRED' || code === 'INVALID_TOKEN'
          pendingVerification.current = {
            email: null,
            expired,
            error: expired
              ? 'errors.verificationExpired'
              : code === 'BANNED_USER'
                ? 'errors.banned'
                : result?.error
                  ? 'errors.verifyLater'
                  : 'errors.verifyConnection',
          }
        }
      }
      if (failed) {
        if (work === 'linkMicrosoft') {
          pendingNotice.current = { message: providerFailed, at: 'oauth' }
          await openSession(() => active)
          return
        }
        if (work && returned === 'failed' && authError.toUpperCase() === 'ACCOUNT_NOT_LINKED')
          setAccountRecovery('offer')
        if (work && pendingInvite.current === null)
          setRetryWork({
            method: work,
            requiredOrgId,
            display: returned === 'expired' ? undefined : display,
          })
        /* This browser's own Google or Microsoft sign-in came back without
           signing in. A session the browser holds now is not the one the
           person chose, and can be another person's, so it ends and the
           sign-in screen says what failed. */
        await signOutIfHeld()
        if (!active) return
        if (pendingInvite.current !== null) {
          pendingNotice.current = { message: providerFailed, at: 'oauth' }
          await openSession(() => active)
          return
        }
        showError(providerFailed, 'oauth')
        setPhase('signedOut')
        return
      }
      const deadLink =
        returned === 'none' && (authError === 'TOKEN_EXPIRED' || authError === 'INVALID_TOKEN')
      if (deadLink)
        pendingVerification.current = {
          email: null,
          expired: true,
          error: 'errors.verificationResend',
        }
      // A return this browser did not start signs nobody in, and says so
      // only to a browser that is signed out.
      else if (returned === 'foreign' || (returned === 'none' && authError))
        pendingNotice.current = {
          message: providerFailed,
          at: 'oauth',
          checkLinkExpiry: returned === 'none' && errorReturned && landing.checkLinkExpiry,
        }
      await openSession(() => active)
    })().catch((e) => {
      if (!active) return
      /* The bootstrap was the one path with no handler of its own: load()'s
         try/catch lives INSIDE it and is never reached when the session fetch
         itself rejects. Better Auth REJECTS on a network-level failure rather
         than returning {error} — an unreachable deployment, a wrong
         VITE_CONVEX_SITE_URL, a CORS refusal — and an unhandled rejection
         here left the gate on "Loading…" for good, with nothing to click and
         nothing in the UI to read. That is exactly the shape a misconfigured
         deployment takes, so it has to end somewhere a person can act. */
      sessionUnread(e)
    })
    return () => {
      active = false
      mounted.current = false
      loadAttempt.current++
    }
  }, [landing, link])

  /* A hash-only navigation does not remount the gate. Follow signup links
     even when the visitor already has the sign-in screen open. */
  useEffect(() => {
    const onHash = () => {
      const next = emailLink(location)
      if (next || (link && phase !== 'ready' && !appearanceAccount)) {
        const signup = next?.signup ?? location.hash === '#signup'
        if (next) history.replaceState(null, '', location.pathname + location.search)
        else rememberInvite(null)
        moveToForm(signup ? 'up' : 'in')
        setEmail('')
        setPassword('')
        setShowPw(false)
        setResetToken('')
        setInvitation(null)
        setRetryWork(null)
        setAccountRecovery(null)
        if (switchTicket.current) leaveProviderSignIn()
        switchTicket.current = undefined
        setWorkRequest(null)
        setHeldLogin(null)
        setAppearanceAccount(null)
        pendingNotice.current = null
        setPhase('loading')
        setLink(next)
      } else if (location.hash === '#signup' || handingOff) {
        moveToForm(location.hash === '#signup' ? 'up' : 'in')
        if (handingOff) recheckSession()
        else if (phase === 'inbox') setPhase('signedOut')
      }
    }
    const onPop = () => {
      if (location.pathname === '/app' && !location.hash && !location.search) onHash()
    }
    window.addEventListener('hashchange', onHash)
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('popstate', onPop)
    }
  }, [phase, link, appearanceAccount, handingOff])

  /* `oauth` disables BOTH provider buttons, and nothing else can clear it —
     the redirect is supposed to be the last thing that happens on this page.
     When it is not, the flag is stranded: a visitor who presses Back or
     Escape mid-flight, or Back from the consent screen (which restores this
     page from bfcache with the heap intact), returns to two dead buttons and
     no way out but a reload. `pageshow` fires on a fresh load AND on a
     bfcache restore, and covers the never-committed navigation too, since the
     page was never hidden. */
  useEffect(() => {
    const onShow = () => {
      if (oauth && (switchTicket.current || retryWork)) {
        leaveProviderSignIn()
        if (switchTicket.current) return failSwitch('errors.cancelled')
        showError('errors.cancelled', 'oauth')
      }
      setOauth('')
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [oauth, retryWork])

  useEffect(
    () => () => {
      if (desktopWait.current) clearTimeout(desktopWait.current)
    },
    [],
  )

  /* Ends the provider sign-in this browser started and has not finished,
     also one that a reload or a new window lost track of. Its return must
     sign nobody in once the person has chosen another way, so the browser
     forgets that sign-in, and the desktop app asks the shell to begin a new
     one in its place, which makes the shell drop the old return. Answers
     endProviderSignIn's answer. */
  function leaveProviderSignIn() {
    if (desktopWait.current) clearTimeout(desktopWait.current)
    desktopWait.current = null
    setWaiting('')
    const ended = endProviderSignIn()
    if (ended !== null) void window.qivoDesktop?.auth.beginOAuth().catch(() => {})
    return ended
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    // A provider sign-in that is starting signs out first, and that
    // sign-out's answer would clear the session this one stores.
    if (oauth || busy) return
    clearMessages()
    if (connection && !connection.oauthQuery) {
      showError('errors.invalidRequest', 'form')
      return
    }
    const shown = formStillShown()
    const ended = leaveProviderSignIn()
    // a failed attempt says so, since the person may still finish that one
    const failed = (message: AuthMessage) => {
      showError(message, 'form')
      if (ended !== null) setNote({ ended })
      setBusy(false)
    }
    setBusy(true)
    const addr = asciiEmail(email)
    const signupChoice = mode === 'up' ? signupLanguage() : undefined
    const callbackURL = `${authReturnURL}#verify${invitation ? `?invite=${invitation.token}` : ''}`
    async function checkInbox() {
      await awaitingVerification(addr, signupChoice)
      if (!mounted.current || !shown()) return
      setEmail(addr)
      setPassword('')
      setPhase('inbox')
      setBusy(false)
    }
    if (mode === 'up') {
      // Better Auth requires a display name at sign-up; the address's local
      // part is the same fallback createOrganization uses server-side, so the
      // name a password sign-up starts with matches what the org creator
      // screen would derive anyway. People rename via Settings (0116). The
      // address goes in the form Qivo stores and mails (lib/email.ts), so a
      // Unicode domain signs up as the punycode one an invitation used.
      const answer = await withinRequestBudget((signal) =>
        authClient.signUp.email({
          email: addr,
          password,
          name: addr.split('@')[0] || addr,
          callbackURL,
          fetchOptions: { signal },
        }),
      ).catch(() => null)
      if (!shown()) return
      setShowPw(false)
      if (!answer) return failed('errors.connection')
      const { data, error } = answer
      if (error) return failed(formError(error, 'signUp'))
      const user = (data as { user?: SessionUser } | null)?.user
      if (!data?.token) return checkInbox()
      languageSignedIn(user?.id, signupChoice)
      setPassword('')
      rememberAccount(user)
    } else {
      const proof =
        mode === 'in' && connectionProof.current?.email === addr ? connectionProof.current : null
      const verificationToken = challenge?.verificationToken ?? proof?.verifiedLinkToken
      const answer = await withinRequestBudget((signal) =>
        authClient.signIn.email({
          email: addr,
          password,
          callbackURL,
          ...(verificationToken && { verificationToken }),
          fetchOptions: {
            signal,
            onSuccess: connection
              ? connectionRedirect((token) =>
                  redirecting(token, verificationToken ? { verifiedEmail: addr } : undefined),
                )
              : undefined,
          },
        }),
      ).catch(() => null)
      if (!shown()) return
      setShowPw(false)
      if (!answer) return failed('errors.connection')
      const { data, error } = answer
      if (verificationToken && error?.status === 403 && error.code === 'ACCOUNT_MISMATCH') {
        pendingVerification.current = challenge ?? proof
        pendingInvite.current = invitation?.token ?? null
        moveToForm('in')
        recheckSession()
        return
      }
      if (
        verificationToken &&
        (error?.code === 'TOKEN_EXPIRED' || error?.code === 'INVALID_TOKEN')
      ) {
        if (requiredInvite) setAccountRecovery('signIn')
        moveToForm('in')
        return failed(proof ? 'errors.verificationReconnect' : 'errors.verificationExpired')
      }
      if (error) return failed(formError(error, 'signIn'))
      connectionProof.current = null
      if (verificationToken) {
        setPhase('loading')
        setMode('in')
        setPassword('')
      }
      const login = data as { token?: string | null; user?: SessionUser } | null
      // The OAuth provider resumes authorization after password login. Its
      // client follows that validated redirect; do not mount the planner meanwhile.
      if (connection && data?.redirect && data.url) return
      if (login?.token === null && login.user?.emailVerified === false) return checkInbox()
      languageSignedIn(login?.user?.id)
      if (verificationToken) {
        pendingVerification.current = { email: addr }
        pendingInvite.current = invitation?.token ?? null
      }
      rememberAccount(login?.user)
    }
    // the session read gets the request deadline and ends on the card
    await openSession(() => mounted.current && shown()).catch((e) => {
      if (mounted.current && shown()) sessionUnread(e)
    })
    if (shown()) setBusy(false)
  }

  function requestWorkSignIn(method: WorkMethod | 'required', ticket?: string) {
    if (!ticket) return openWorkSignIn(method)
    switchTicket.current = ticket
    clearMessages()
    setWorkRequest(method)
    setPhase('workSignIn')
  }

  /* Social sign-in. On success the client follows the provider redirect and
     this page unloads; the return leg is the mount effect's handleOAuthReturn
     (?ott=) or the ?error= scrub. Only a refusal comes back here — surface it
     under the buttons in our own words, quote the server in the attributed
     slot, and hand focus back to the button that lost it (flushSync so the
     re-enable has reached the DOM before .focus() — a disabled button
     swallows it). */
  async function social(provider: 'azure' | 'google', work?: WorkMethod, orgId?: string) {
    if (oauth || busy) return
    function focusButton() {
      const buttons = signInButtons.current
      const button = buttons.get(orgId ?? provider) ?? buttons.get(provider)
      button?.focus()
    }
    function focusIfLost() {
      const active = document.activeElement
      if (!active || active === document.body) focusButton()
    }
    // A connection page whose address holds no signed request can connect
    // nothing, so it says so before a trip to the provider.
    clearMessages()
    if (work) setAccountRecovery(null)
    if (connection && !connection.oauthQuery) {
      showError('errors.invalidRequest', 'oauth')
      return
    }
    leaveProviderSignIn()
    connectionProof.current = null
    setOauth(provider)
    const signupChoice = mode === 'up' && (!work || invitation) ? signupLanguage() : undefined
    const linkMicrosoft =
      work === 'microsoft' && phase === 'workSignIn' && account.current?.verified
    const ticket =
      work && work === workRequest && phase === 'workSignIn' ? switchTicket.current : undefined
    const requiredOrgId =
      !ticket && work && (work !== workRequest || work === 'google') ? orgId : undefined
    let display: WorkDisplay | undefined
    if (work === 'google' && requiredOrgId && !invitation) {
      if (phase === 'workSignIn') {
        display =
          hasWorkspace && workRequest === work && P.org.id === requiredOrgId && account.current
            ? { org_name: P.org.name, email: account.current.email }
            : required.find((row) => row.org_id === requiredOrgId && row.method === work)
      } else if (retryWork?.requiredOrgId === requiredOrgId) display = retryWork.display
    }
    try {
      // Connecting Microsoft requires the original session at both ends of the trip.
      if (!linkMicrosoft && !(await signOutIfHeld())) {
        if (ticket) return failSwitch('errors.sessionChanged')
        // another tab stored a session while the sign-out ran
        flushSync(() => {
          setOauth('')
          showError('errors.signIn', 'oauth')
        })
        focusButton()
        return
      }
      if (work && !linkMicrosoft && phase === 'workSignIn') {
        account.current = null
        if (hasWorkspace) discardRevokedWorkspace()
        setHasWorkspace(false)
        setRetryWork({ method: work, requiredOrgId, display })
        setPhase('signedOut')
      }
      const desktop = window.qivoDesktop
      const returnURL = desktop
        ? (await desktop.auth.beginOAuth()).callbackURL
        : invitation
          ? `${authReturnURL}#${!work && mode === 'up' ? 'signup' : 'signin'}?invite=${invitation.token}`
          : !connection && (mode === 'in' || work)
            ? `${location.origin}${signInPath(location.pathname, location.hash)}`
            : authReturnURL
      const callbackURL = startProviderSignIn(
        returnURL,
        provider,
        linkMicrosoft ? 'linkMicrosoft' : work,
        ticket,
        requiredOrgId,
        display,
        linkMicrosoft ? account.current?.sessionId : undefined,
        phase === 'signedOut' ? (attempt) => providerStarted(attempt, signupChoice) : undefined,
      )
      const { data, error } = await withinRequestBudget((signal) =>
        authClient.signIn.social({
          provider: provider === 'azure' ? 'microsoft' : 'google',
          ...(linkMicrosoft && { additionalData: { linkMicrosoft: true, microsoftOrgId: orgId } }),
          callbackURL,
          /* A refused round trip redirects to errorCallbackURL, and unset it is
           * Better Auth's OWN error page on the convex.site origin — a raw code
           * on a page with no route back to Qivo. Bring it home, where the mount
           * effect turns the code into a sentence under these buttons. */
          errorCallbackURL: callbackURL,
          // Electron hands the provider URL to the system browser. The hosted
          // callback then returns its one-time token through qivo://.
          disableRedirect: Boolean(desktop),
          fetchOptions: { signal },
        }),
      )
      if (error) throw error
      if (!data?.url) throw new Error('The sign-in provider could not be opened.')
      if (desktop) {
        const opened = await desktop.auth.openOAuth(data.url)
        if (!opened) throw new Error('The sign-in provider could not be opened.')
        // The window stays usable while it waits, so the person can sign in
        // another way.
        flushSync(() => {
          setOauth('')
          setWaiting(provider)
        })
        focusIfLost()
        /* The shell drops a return that comes after its 10 minutes and tells
           the window nothing, so the window stops waiting by itself. It says
           so on a form with the provider buttons, not on a reset form. */
        desktopWait.current = setTimeout(() => {
          desktopWait.current = null
          if (!mounted.current) return
          if (ticket) {
            leaveProviderSignIn()
            return failSwitch('errors.expired')
          }
          if (work) endProviderSignIn()
          if (shownMode.current !== 'in' && shownMode.current !== 'up') return setWaiting('')
          flushSync(() => {
            setWaiting('')
            if (work && !linkMicrosoft && !invitation) setRetryWork({ method: work, requiredOrgId })
            showError(work ? 'errors.expired' : 'errors.signIn', 'oauth')
          })
          focusIfLost()
        }, PROVIDER_SIGN_IN_MS)
      }
    } catch (error) {
      // a sign-in that did not start leaves no record to end later
      endProviderSignIn()
      const unanswered = unansweredRequest(error)
      const code =
        error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code
          : ''
      if (ticket) return failSwitch(unanswered ? 'errors.connection' : workError(code))
      // Only a server's answer carries a status, so only its words are quoted.
      const detail =
        error && typeof error === 'object' && 'status' in error && 'message' in error
          ? String(error.message)
          : ''
      // a connection request the server refused before the trip to the provider
      const refusal = serverSentence(error)
      flushSync(() => {
        setOauth('')
        if (linkMicrosoft && requiredOrgId && !invitation)
          setRetryWork({ method: 'microsoft', requiredOrgId })
        if (work && code === 'PROVIDER_NOT_FOUND') showError('errors.workUnavailable', 'oauth')
        else if (work && code) showError(workError(code), 'oauth')
        else if (refusal) showError(serverMessage(refusal), 'oauth')
        else if (unanswered) showError('errors.connection', 'oauth')
        else showError('errors.signIn', 'oauth', detail)
      })
      focusButton()
    }
  }

  /* Forgot password, step 1: mail the link. The success copy is uniform on
     purpose — the server answers status:true whether or not the address has
     an account (anti-enumeration), and the client must not reintroduce the
     oracle it withholds. */
  async function requestReset(e: React.FormEvent) {
    e.preventDefault()
    const shown = formStillShown()
    setBusy(true)
    clearMessages()
    const returnURL = new URL(authReturnURL)
    returnURL.searchParams.set('reset', requiredInvite ? 'existing' : '1')
    if (invitation) returnURL.hash = `signin?invite=${invitation.token}`
    const answer = await withinRequestBudget((signal) =>
      authClient.requestPasswordReset({
        email: asciiEmail(email),
        redirectTo: returnURL.href,
        fetchOptions: { signal },
      }),
    ).catch(() => null)
    if (!shown()) return
    setBusy(false)
    if (!answer) {
      showError('errors.connection', 'form')
      return
    }
    const { error } = answer
    if (error) {
      showError(formError(error, 'reset'), 'form')
      return
    }
    setNote('reset.sent')
    setMode('in')
  }

  // Forgot password, step 2: the landing form spends the token. Back to
  // sign-in on success — the reset never signs anyone in by itself.
  async function applyReset(e: React.FormEvent) {
    e.preventDefault()
    const shown = formStillShown()
    setBusy(true)
    clearMessages()
    const answer = await withinRequestBudget((signal) =>
      authClient.resetPassword({
        newPassword: password,
        token: resetToken,
        fetchOptions: { signal },
      }),
    ).catch(() => null)
    if (!shown()) return
    setShowPw(false)
    setBusy(false)
    if (!answer) {
      showError('errors.connection', 'form')
      return
    }
    const { error } = answer
    if (error) {
      showError(formError(error, 'updatePassword'), 'form')
      return
    }
    finishReset('reset.updated')
  }

  function finishReset(message?: AuthMessage) {
    setPassword('')
    setResetToken('')
    moveToForm('in')
    if (pendingInvite.current !== null) {
      if (message) pendingNotice.current = { message, at: 'note' }
      recheckSession()
    } else if (message) setNote(message)
  }

  /* The verification screen sends the link itself, on arrival and on the button.
     A provider registration does not mail one (convex/auth.ts), so that a
     failed send is said here, where the person is, and a returning
     unverified login would otherwise sit in front of a link that has expired
     (an hour) with no way to ask for another. */
  async function sendVerification(manual: boolean) {
    const addr = account.current?.email || ''
    if (!addr) return
    // One send at a time, also the one on arrival, so a slow send's answer
    // cannot follow a later send's and one press sends one email.
    setBusy(true)
    if (manual) clearMessages()
    const releaseUpdateBlock = beginUpdateBlock()
    const answer = await withinRequestBudget((signal) =>
      authClient.sendVerificationEmail({
        email: addr,
        // without it the link's own callbackURL defaults to the marketing root
        callbackURL: invitation
          ? `${authReturnURL}#signin?invite=${invitation.token}`
          : authReturnURL,
        fetchOptions: { signal },
      }),
    )
      .catch(() => null)
      .finally(releaseUpdateBlock)
    setBusy(false)
    if (!answer) {
      showError('errors.connection', 'form')
      return
    }
    const { error } = answer
    if (error) {
      showError(formError(error, 'resend'), 'form')
      return
    }
    setNote('verification.sent')
  }

  useEffect(() => {
    if (phase !== 'unverified' || autoSent.current) return
    autoSent.current = true
    void sendVerification(false)
  }, [phase])

  async function createOrg(e: React.FormEvent) {
    e.preventDefault()
    const seatless = P.seatless()
    const confirmGuest = seatless?.create === 'confirm_guest'
    if (!canCreateSeparately(seatless) || (confirmGuest && !acceptGuest)) return
    if (overLimit(LIMITS.orgName, orgName)) return
    setBusy(true)
    clearMessages()
    let createdOrgId: string
    try {
      createdOrgId = await convex.mutation(api.identity.createOrganization, {
        name: orgName.trim(),
        ...(confirmGuest && { accept_guest: true }),
      })
    } catch (err) {
      const data = err instanceof ConvexError ? err.data : null
      const msg =
        data && typeof data === 'object' && 'message' in data && data.message
          ? String(data.message)
          : null
      showError(
        msg
          ? serverMessage(msg.charAt(0).toUpperCase() + msg.slice(1))
          : 'errors.createOrganization',
        'form',
      )
      setBusy(false)
      return
    }
    // the name is saved now, so leaving for checkout asks nothing
    flushSync(() => setCreated(true))
    // nothing goes on for a login that a sign-out under way leaves
    if (signingOut.current) return
    /* The price shows only where creating an organization goes on to
       payment, and createOrganization enrolls it on that plan with no
       subscription yet (model/billing.ts enrollOrganization), so it needs
       one. The checkout action refuses whatever should not open. */
    if (price) {
      await openCheckout(createdOrgId)
      setOpeningPayment(false)
    } else await load({ createdOrgId })
    setBusy(false)
  }

  /* Sends the browser to the checkout of the organization `orgId` the form
     created, keeping the form busy until the page leaves. Whenever it does
     not leave, the workspace opens on Billing, which says why when checkout
     refused or did not answer. The desktop app opens checkout in the system
     browser and stays, so it opens the workspace, whose banner says editing
     waits for the subscription. */
  async function openCheckout(orgId: string) {
    setOpeningPayment(true)
    let opened: FunctionReturnType<typeof api.billingActions.checkout>
    try {
      opened = await withinRequestBudget(() =>
        convex.action(api.billingActions.checkout, { org_id: orgId }),
      )
    } catch (cause) {
      if (signingOut.current) return
      // A refusal of Qivo's own says why; anything else, such as Polar
      // failing, reaches the app as a bare server error. A checkout that
      // answers after the deadline saves its session, which Subscribe on
      // Billing opens.
      noteCheckoutFailure(
        orgId,
        cause instanceof DOMException && cause.name === 'TimeoutError'
          ? t('errors.connection')
          : cause instanceof ConvexError
            ? billingError(cause)
            : t('errors.retrySoon'),
      )
      await load({ createdOrgId: orgId, landing: 'billing' })
      return
    }
    // never the checkout of the login a sign-out under way leaves
    if (signingOut.current) return
    const desktop = !!window.qivoDesktop
    // Back from checkout opens Billing, also where the browser loads this
    // page anew instead of restoring it
    if (!desktop)
      history.replaceState(null, '', `/app/${encodeURIComponent(opened.slug)}/settings/org-billing`)
    location.assign(opened.url)
    if (!desktop) await stillHereAfterLeaving()
    await load({ createdOrgId: orgId, landing: desktop ? 'workspace' : 'billing' })
  }

  /* Signs out and reloads. The sign-out holds in this browser whatever the
     server answers (lib/authSession.ts signOut), so the screen's controls
     stay disabled until the reload. */
  const signOutAndReload = async () => {
    switchTicket.current = undefined
    signingOut.current = true
    setSignOutPending(true)
    await authSignOut()
    // a sign-out clears the crash note too (lib/unconfirmedNote), and the
    // person chose to leave, so the reload does not ask about text typed here
    unconfirmedNote.forgetAll()
    leaveDeliberately()
    loadAttempt.current++
    setAppearanceAccount(null)
    setPhase('loading')
    reloadPage()
  }

  // The connection URL carries the signed authorization request. Keep this
  // route outside App, whose normal URL synchronization owns planner paths.
  if (connection && phase === 'ready') {
    if (languageStartup) return languageStartup
    return (
      <OAuthConnect oauthQuery={connection.oauthQuery} onUseAnotherAccount={signOutAndReload} />
    )
  }

  if (appearanceAccount && (phase === 'loading' || phase === 'ready'))
    return (
      <AppearanceProvider key={appearanceAccount} accountId={appearanceAccount}>
        <WorkSignInContext.Provider
          value={
            account.current?.verified
              ? { required: required.length > 0, start: requestWorkSignIn }
              : null
          }
        >
          {phase === 'ready' && languageStartup ? (
            languageStartup
          ) : (
            <WorkspaceStartup ready={phase === 'ready'} />
          )}
        </WorkSignInContext.Provider>
      </AppearanceProvider>
    )

  const shell = (inner: React.ReactNode, legal = true) => (
    <AuthShell legal={legal}>{inner}</AuthShell>
  )

  if (phase === 'loading' || phase === 'ready') return <LoadingScreen />
  if (handingOff) return <DesktopSignIn openDesktop={phase.openDesktop} />

  const languageSelect = (
    <div className="mb-6">
      <LanguageSelect />
    </div>
  )
  const invitationHeading = invitation && <OrganizationHeading name={invitation.org_name} invited />

  if (phase === 'inbox') {
    return shell(
      <div role="status" className="text-base leading-normal text-text-1">
        <h1 className="mb-3 text-lg font-semibold">{t('verification.inbox')}</h1>
        {invitation && (
          <bdi className="mb-3 block text-xl font-semibold text-text-1 [overflow-wrap:anywhere]">
            {invitation.org_name}
          </bdi>
        )}
        <p>
          <AuthText
            message="verification.lookForEmail"
            parts={{ email: <strong className="[overflow-wrap:anywhere]">{email}</strong> }}
          />
        </p>
        <p className="mt-3">
          <AuthText
            message="verification.instructions"
            parts={{ verify: <strong>{t('verification.verify')}</strong> }}
          />
        </p>
        {mode === 'up' && <p className="mt-4 text-sm text-text-2">{t('verification.reminder')}</p>}
      </div>,
    )
  }

  const accountButton = (action: AccountChoice, primary: boolean) => (
    <Button
      variant={primary ? 'primary' : 'ghost'}
      className={primary ? 'w-full justify-center' : 'mt-2 w-full justify-center'}
      onClick={() => recheckSession(undefined, action)}
    >
      {action === 'stay' ? t('account.stay') : t('account.switch')}
    </Button>
  )

  if (phase === 'accountChoice' && heldLogin) {
    const verification = heldLogin.verification
    const unresolved = verification && !verification.email
    return shell(
      <div>
        {invitationHeading ?? (
          <h1 className="mb-2 text-pretty text-lg font-semibold leading-snug">
            {verification?.error || verification?.verificationToken
              ? t('account.verificationLink')
              : t('account.verified')}
          </h1>
        )}
        {verification?.error && (
          <p role="alert" className="mb-3 text-base leading-normal text-danger">
            {verification.expired ? t('errors.verificationInvalid') : translate(verification.error)}
          </p>
        )}
        <p className="mb-5 text-base leading-normal text-text-2 [overflow-wrap:anywhere]">
          {invitation ? (
            <>
              <AuthText
                message="account.invited"
                parts={{ email: <strong className="text-text-1">{invitation.email}</strong> }}
              />{' '}
            </>
          ) : verification?.email ? (
            <>
              <AuthText
                message={
                  verification.verificationToken ? 'account.link' : 'account.verifiedAddress'
                }
                parts={{ email: <strong className="text-text-1">{verification.email}</strong> }}
              />{' '}
            </>
          ) : null}
          <AuthText
            message="account.signedIn"
            parts={{ email: <strong className="text-text-1">{heldLogin.email}</strong> }}
          />
          {verification?.expired
            ? ` ${t('account.switchForLink')}`
            : verification && !verification.email && !verification.error
              ? ` ${t('account.switchAfterVerification')}`
              : null}
        </p>
        {accountButton(unresolved ? 'stay' : 'switch', true)}
        {accountButton(unresolved ? 'switch' : 'stay', false)}
      </div>,
    )
  }

  if (phase === 'sessionChanged' || phase === 'linkExpired') {
    const expired = phase === 'linkExpired'
    return shell(
      <div>
        <h1 className="mb-2 text-pretty text-md font-semibold">
          {expired ? t('account.stillSignedIn') : t('account.changed')}
        </h1>
        <p
          role={expired ? 'alert' : undefined}
          className="mb-6 text-base leading-normal text-text-2"
        >
          {expired ? t('account.expired') : t('account.check')}
        </p>
        <Button
          variant="primary"
          className="w-full justify-center"
          onClick={() => recheckSession()}
        >
          {expired ? t('form.continue') : t('form.retry')}
        </Button>
      </div>,
    )
  }

  if (phase === 'invitationFailed' || phase === 'invitationInactive') {
    const retry = phase === 'invitationFailed'
    return shell(
      <div>
        <h1 className="mb-2 text-pretty text-md font-semibold">
          {retry ? t('invite.failed') : t('invite.inactive')}
        </h1>
        <p className="mb-6 text-base leading-normal text-text-2">
          {retry ? t('errors.connection') : t('invite.requestNew')}
        </p>
        <Button
          variant="primary"
          className="w-full justify-center"
          onClick={() => {
            if (retry && resetToken && pendingInvite.current) {
              const active = formStillShown()
              setPhase('loading')
              void openInvitationReset(pendingInvite.current, active).catch((e) => {
                if (active()) sessionUnread(e)
              })
              return
            }
            if (retry) return recheckSession()
            rememberInvite(null)
            moveToForm('in')
            setPhase('loading')
            setLink(null)
          }}
        >
          {retry ? t('form.retry') : t('invite.goToSignIn')}
        </Button>
        {heldLogin && accountButton('stay', false)}
      </div>,
    )
  }

  if (phase === 'switchFailed' || loadFailed) {
    return shell(
      <div>
        <div className="[font-size:var(--fs-md)] [font-weight:600] [margin-bottom:8px]">
          {phase === 'switchFailed'
            ? t('work.switchFailed')
            : phase === 'sessionFailed'
              ? t('errors.reach')
              : t('errors.workspace')}
        </div>
        {phase === 'switchFailed' ? (
          <p role="alert" className="mb-4 text-sm text-text-2">
            <span className="mb-2 block text-danger">{translate(error)}</span>
            {t('work.checkMethod')}
          </p>
        ) : (
          error && (
            <div className="[color:var(--danger)] [font-size:var(--fs-sm)] [margin-bottom:24px]">
              {translate(error)}
            </div>
          )
        )}
        <Button
          type="button"
          variant="primary"
          className="[width:100%] [justify-content:center]"
          data-workspace-retry={phase === 'workspaceCodeFailed' ? '' : undefined}
          disabled={signOutPending}
          onClick={() => {
            // Browsers can retain a failed module import for this document.
            // A fresh document can request the repaired workspace code again.
            if (phase === 'workspaceCodeFailed') {
              if (!isUpdateBlocked()) reloadPage()
              return
            }
            recheckSession()
          }}
        >
          {phase === 'switchFailed' ? t('form.continue') : t('form.retry')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="[width:100%] [justify-content:center] [margin-top:8px]"
          disabled={signOutPending}
          onClick={() => void signOutAndReload()}
        >
          {signOutPending ? t('form.signingOut') : t('form.signOut')}
        </Button>
      </div>,
    )
  }

  const signOutButton = (
    <Button
      type="button"
      variant="ghost"
      className="mt-2 w-full"
      disabled={!!oauth || signOutPending}
      onClick={() => {
        if (phase === 'workSignIn') {
          leaveProviderSignIn()
          rememberInvite(null)
        }
        void signOutAndReload()
      }}
    >
      {signOutPending ? t('form.signingOut') : t('form.signOut')}
    </Button>
  )

  if (languageAccount && languageStartup) {
    if (!languageStartupFailed) return languageStartup
    return shell(
      <>
        {account.current?.email && <SignedInAddress email={account.current.email} />}
        {languageStartup}
        {signOutButton}
      </>,
      false,
    )
  }

  /* Everything the provider buttons look like lives in `.tbtn.provider`
     (tokens.css), because a variant needs :hover and :disabled and an inline
     style object can express neither — and would outrank both. Only the
     per-call-site layout stays here, which is what the rest of this file does
     too. */
  /* The separator between sign-in methods has lighter styling than field
     labels so "or" does not read as a heading for the email field. */
  /* A navigation between screens of the gate, not an action of button weight —
     the same demotion the mode toggle got when the button ladder grew. */
  const fieldClass = 'mt-2 h-control bg-surface-2 px-2.5 text-base'
  const labelClass = 'text-sm font-normal text-text-1'
  const textLinkClass =
    'h-auto p-0 text-sm font-medium text-text-1 underline underline-offset-4 hover:bg-transparent hover:text-text-1'

  /* One error line, rendered under whichever control produced it. `role`
     announces it, which matters most on the one path with no keystroke behind
     it — an auth error that arrives as a page load. */
  const errorLine = () => (
    <div role="alert" className="[margin-bottom:24px]">
      <div className="[color:var(--danger)] [font-size:var(--fs-sm)]">{translate(error)}</div>
      {errorDetail && (
        <div className="[color:var(--text-2)] [font-size:var(--fs-xs)] [margin-top:4px] [line-height:1.45]">
          {t('errors.provider', { detail: errorDetail })}
        </div>
      )}
    </div>
  )

  /* Signed in, seatless, and unverified. The organization form below is
     what this used to be, and it could only ever be filled in and refused —
     so it is replaced until the address is proven, rather than dressed with a
     warning. Reload rather than a re-check: the link is usually opened on a
     phone, and this tab's session must be refetched, not re-read. */
  if (phase === 'unverified') {
    return shell(
      <div>
        {invitationHeading}
        <div className="[font-size:var(--fs-md)] [font-weight:600] [margin-bottom:8px]">
          {t('verification.title')}
        </div>
        {account.current?.email && <SignedInAddress email={account.current.email} />}
        <div className="[color:var(--text-2)] [font-size:var(--fs-base)] [line-height:1.5] [margin-bottom:24px]">
          {t('verification.expires')}
        </div>
        {error && errorLine()}
        {note && (
          <div className="[color:var(--text-2)] [font-size:var(--fs-sm)] [margin-bottom:24px]">
            {translate(note)}
          </div>
        )}
        <Button
          type="button"
          variant="primary"
          data-auth-resend
          className="[width:100%] [justify-content:center]"
          disabled={busy || signOutPending}
          onClick={() => void sendVerification(true)}
        >
          {busy ? t('form.sending') : t('verification.resend')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="[width:100%] [justify-content:center] [margin-top:8px]"
          disabled={signOutPending}
          onClick={() => void signOutAndReload()}
        >
          {signOutPending ? t('form.signingOut') : t('form.anotherAccount')}
        </Button>
        <div className="[margin-top:24px] [text-align:center]">
          <Button
            type="button"
            data-auth-recheck
            className={textLinkClass}
            disabled={signOutPending}
            onClick={() => reloadPage()}
            variant="unstyled"
          >
            {t('verification.reload')}
          </Button>
        </div>
      </div>,
    )
  }

  if (typeof phase === 'object') {
    return shell(
      <div>
        <h1 className="mb-2 text-pretty text-md font-semibold">
          {phase.company === 'incomplete' ? t('company.unknown') : t('company.found')}
        </h1>
        {account.current?.email && <SignedInAddress email={account.current.email} />}
        <p className="mb-3 text-base leading-normal text-text-2">{t(`company.${phase.company}`)}</p>
        <p className="mb-6 text-pretty text-base leading-normal text-text-2">
          {t('company.separate')}
        </p>
        {note && (
          <p
            id="invitation-result"
            role="status"
            className="mb-3 text-sm leading-normal text-text-2"
          >
            {translate(note)}
          </p>
        )}
        <Button
          type="button"
          variant="primary"
          className="w-full border-primary/85 bg-primary/85 hover:border-primary hover:bg-primary/82"
          aria-describedby={note ? 'invitation-result' : undefined}
          disabled={signOutPending}
          autoFocus
          onClick={() => recheckSession('checkInvitation')}
        >
          {t('company.check')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="mt-2 w-full"
          disabled={signOutPending}
          onClick={() => recheckSession('createSeparate')}
        >
          {t('company.createSeparate')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="mt-2 w-full"
          disabled={signOutPending}
          onClick={() => void signOutAndReload()}
        >
          {signOutPending ? t('form.signingOut') : t('form.anotherAccount')}
        </Button>
      </div>,
    )
  }

  if (phase === 'noProfile') {
    const seatless = P.seatless()
    const create = seatless ? seatless.create : 'now'
    const canCreate = canCreateSeparately(seatless)
    const confirmGuest = create === 'confirm_guest'
    const deleting = seatless?.deleting === true
    const deactivated = seatless?.deleting === false && !canCreate
    return shell(
      <form onSubmit={createOrg}>
        <div
          className="[font-size:var(--fs-md)] [font-weight:600] [margin-bottom:8px]"
          data-seats-deleting={deleting ? create : undefined}
          data-seatless={deactivated ? 'deactivated' : undefined}
        >
          {deleting
            ? t('organization.deleting')
            : deactivated
              ? t('organization.accessLost')
              : t('organization.title')}
        </div>
        {account.current?.email && <SignedInAddress email={account.current.email} />}
        <div className="[color:var(--text-2)] [font-size:var(--fs-base)] [line-height:1.5] [margin-bottom:24px]">
          {deleting
            ? t(SEATS_DELETING[create])
            : deactivated
              ? t('organization.deactivated')
              : t('organization.intro')}
        </div>
        {canCreate && (
          <div className="[margin-bottom:24px]">
            <Label htmlFor="organization-name" className={labelClass}>
              {t('organization.name')}
            </Label>
            <LimitedInput
              limit={LIMITS.orgName}
              id="organization-name"
              // the wrapper holds the counter, so it takes the label's gap
              wrapperClassName="mt-2"
              className="h-control bg-surface-2 px-2.5 text-base"
              value={orgName}
              autoFocus
              data-create-org
              onChange={(e) => setOrgName(e.target.value)}
            />
          </div>
        )}
        {confirmGuest && (
          <Label
            htmlFor="accept-guest"
            className="mb-6 cursor-pointer items-start text-base font-normal leading-normal text-text-1"
          >
            <Checkbox
              id="accept-guest"
              required
              checked={acceptGuest}
              disabled={busy || signOutPending}
              className="mt-0.5"
              onCheckedChange={(checked) => setAcceptGuest(checked === true)}
            />
            {t('organization.guest')}
          </Label>
        )}
        {canCreate && price && (
          <p data-org-price className="[margin-bottom:24px] text-sm leading-normal text-text-2">
            {t('organization.price', {
              price: billingMoney(price.seat_price_cents, price.currency),
              minimum: price.minimum_seats,
            })}
          </p>
        )}
        {error && (
          <div className="[color:var(--danger)] [font-size:var(--fs-sm)] [margin-bottom:24px]">
            {translate(error)}
          </div>
        )}
        {canCreate ? (
          <>
            <Button
              variant="primary"
              className="[width:100%] [justify-content:center]"
              disabled={
                busy ||
                signOutPending ||
                (confirmGuest && !acceptGuest) ||
                !orgName.trim() ||
                overLimit(LIMITS.orgName, orgName)
              }
              type="submit"
            >
              {busy
                ? openingPayment
                  ? t('organization.openingPayment')
                  : t('form.creating')
                : price
                  ? t('organization.payment')
                  : t('organization.create')}
            </Button>
            <p
              data-org-terms
              className="mt-3 mb-4 text-balance text-center text-xs leading-normal text-text-2"
            >
              <AuthText
                message="organization.legal"
                parts={{ terms: <LegalLink page="terms" /> }}
              />
            </p>
          </>
        ) : (
          // the screen follows neither the deletion nor an admin's
          // reactivation or removal: a reload asks again, and shows the
          // workspace, the form once the seat is gone, or the sign-in once
          // the session ended. The desktop app has no reload of its own. It
          // takes focus, as the name field does on the form.
          <Button
            type="button"
            variant="primary"
            className="[width:100%] [justify-content:center]"
            disabled={signOutPending}
            autoFocus
            onClick={() => reloadPage()}
          >
            {t('organization.checkAgain')}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          className="[width:100%] [justify-content:center] [margin-top:8px]"
          disabled={signOutPending}
          onClick={() => void signOutAndReload()}
        >
          {signOutPending ? t('form.signingOut') : t('form.anotherAccount')}
        </Button>
        {!deleting && !deactivated && !confirmGuest && (
          <p
            data-org-invitation
            className="mt-3 text-balance text-center text-xs leading-normal text-text-2"
          >
            {t('organization.invited')}
          </p>
        )}
      </form>,
    )
  }

  // forgot password, step 1: ask for the link. Its submit button exists only
  // in this mode, so the drive scripts' first-button[type=submit] contract on
  // the default card is untouched.
  if (mode === 'forgot') {
    return shell(
      <form onSubmit={requestReset}>
        {languageSelect}
        {invitationHeading}
        <div className="[font-size:var(--fs-md)] [font-weight:600] [margin-bottom:8px]">
          {t('reset.title')}
        </div>
        <div className="[margin-bottom:24px]">
          <Label htmlFor="reset-email" className={labelClass}>
            {t('form.email')}
          </Label>
          <Input
            id="reset-email"
            className={fieldClass}
            type="email"
            value={email}
            autoFocus
            data-auth-reset-email
            readOnly={!!invitation}
            onChange={invitation ? undefined : (e) => setEmail(e.target.value)}
          />
        </div>
        {error && errorLine()}
        <Button
          variant="primary"
          className="[width:100%] [justify-content:center]"
          disabled={busy || !email.trim()}
          type="submit"
        >
          {busy ? t('form.sending') : t('reset.send')}
        </Button>
        <div className="[margin-top:24px] [text-align:center]">
          <Button
            type="button"
            className={textLinkClass}
            onClick={() => moveToForm('in')}
            variant="unstyled"
          >
            {t('form.backToSignIn')}
          </Button>
        </div>
      </form>,
    )
  }

  if (mode === 'reset') {
    return shell(
      <form onSubmit={applyReset}>
        {languageSelect}
        {invitationHeading}
        <div className="[font-size:var(--fs-md)] [font-weight:600] [margin-bottom:8px]">
          {t('reset.choose')}
        </div>
        <div className="[margin-bottom:24px]">
          <Label htmlFor="new-password" className={labelClass}>
            {t('reset.password')}
          </Label>
          <div className="[position:relative]">
            <Input
              id="new-password"
              className={`${fieldClass} pr-10`}
              type={showPw ? 'text' : 'password'}
              value={password}
              autoFocus
              data-auth-reset-password
              onChange={(e) => setPassword(e.target.value)}
            />
            <Button
              type="button"
              onClick={() => setShowPw((v) => !v)}
              title={showPw ? t('form.hidePassword') : t('form.showPassword')}
              aria-label={showPw ? t('form.hidePassword') : t('form.showPassword')}
              className="[position:absolute] right-px top-2 size-8 [display:grid] [place-items:center] [background:none] [border:none] [cursor:pointer] [color:var(--text-1)] [padding:0]"
              variant="unstyled"
            >
              <Icon name={showPw ? 'eyeOff' : 'eye'} size={16} />
            </Button>
          </div>
        </div>
        {error && errorLine()}
        <Button
          variant="primary"
          className="[width:100%] [justify-content:center]"
          disabled={busy || !password}
          type="submit"
        >
          {busy ? t('reset.saving') : t('reset.save')}
        </Button>
        <div className="[margin-top:24px] [text-align:center]">
          <Button
            type="button"
            className={textLinkClass}
            onClick={() => finishReset()}
            variant="unstyled"
          >
            {t('form.backToSignIn')}
          </Button>
        </div>
      </form>,
    )
  }

  const providerButton = (
    provider: 'azure' | 'google',
    name: string,
    mark: React.ReactNode,
    extraClass?: string,
    work?: WorkMethod,
    orgId?: string,
  ) => (
    <Button
      type="button"
      ref={(button) => {
        const key = orgId ?? provider
        if (button) signInButtons.current.set(key, button)
        else signInButtons.current.delete(key)
      }}
      variant="provider"
      size="lg"
      /* The hook says `azure` while the label says Microsoft, on purpose:
         `azure` was the legacy provider id and is the fact the existing
         drives key on; the Better Auth provider id (`microsoft`) lives only
         in social()'s mapping. Kept at the phase-6 rewire — renaming the hook
         buys nothing and breaks every drive that keys on it. */
      {...{ [`data-oauth-${provider}`]: true }}
      className={`h-auto! min-h-control-lg w-full justify-center whitespace-normal py-1 ${extraClass ?? ''}`}
      disabled={oauth !== '' || busy || signOutPending || (!!waiting && !!switchTicket.current)}
      aria-busy={oauth === provider}
      onClick={() => void social(provider, work, orgId)}
    >
      {mark}
      {t(!work && mode === 'up' ? 'form.signUpWith' : 'form.signInWith', { provider: name })}
    </Button>
  )

  const providerWait = waiting && (
    <p role="status" data-oauth-waiting className="mt-2 text-sm text-text-2">
      {t('work.waiting', { provider: waiting === 'azure' ? 'Microsoft' : 'Google' })}
    </p>
  )

  const workOnly = requiredInvite || !!retryWork
  const recovering = workOnly && accountRecovery === 'signIn' && mode === 'in'
  if (phase === 'workSignIn' || (workOnly && !challenge && !recovering)) {
    const selected = required.filter(
      (row) => row.org_id === (invitation?.org_id ?? retryWork?.requiredOrgId),
    )
    const signedIn = phase === 'workSignIn'
    const requested = workRequest === 'google' || workRequest === 'microsoft' ? workRequest : null
    const options = signedIn
      ? selected.length
        ? selected
        : requested && hasWorkspace
          ? [
              {
                org_id: P.org.id,
                org_name: P.org.name,
                email: account.current?.email,
                method: requested,
              },
            ]
          : required
      : [
          {
            org_id: invitation?.org_id ?? retryWork?.requiredOrgId,
            org_name: invitation?.org_name ?? retryWork?.display?.org_name,
            email: invitation?.email ?? retryWork?.display?.email,
            method: requiredInvite ? invitedMethod : retryWork?.method,
          },
        ]
    return shell(
      <div>
        {!signedIn && languageSelect}
        {error && accountRecovery !== 'offer' && errorLine()}
        {accountRecovery === 'offer' && (
          <p role="alert" className="mb-4 text-base leading-normal text-danger">
            {t('work.existingFirst')}
          </p>
        )}
        {options.map(({ org_id, org_name, email, method }) => (
          <div key={org_id ?? method} className="mb-5 last:mb-0">
            {org_name && (
              <OrganizationHeading
                name={org_name}
                invited={!!invitation && invitation.org_id === org_id}
              />
            )}
            {email && <SignedInAddress email={email} />}
            <p className="mb-4 text-base leading-normal text-text-2">
              {method === 'microsoft' ? t('work.microsoft') : t('work.google')}
              {method === 'microsoft' && signedIn && ` ${t('work.connect')}`}
              {method === 'google' && signedIn && ` ${t('work.endSession')}`}
            </p>
            {method === 'microsoft'
              ? providerButton('azure', 'Microsoft', <MicrosoftMark />, undefined, method, org_id)
              : providerButton('google', 'Google', <GoogleMark />, undefined, 'google', org_id)}
          </div>
        ))}
        {providerWait}
        {signedIn && (
          <>
            {!invitation && selected.length > 0 && required.length > selected.length && (
              <Button
                type="button"
                className="mb-2 w-full"
                variant="ghost"
                disabled={!!oauth || signOutPending}
                onClick={() => {
                  if (waiting) leaveProviderSignIn()
                  flushSync(() => {
                    setRetryWork(null)
                    clearMessages()
                  })
                  signInButtons.current.get(selected[0].org_id)?.focus()
                }}
              >
                {t('work.viewAll')}
              </Button>
            )}
            {hasWorkspace ? (
              <Button
                type="button"
                className="w-full"
                variant="ghost"
                disabled={!!oauth || signOutPending}
                onClick={() => {
                  leaveProviderSignIn()
                  switchTicket.current = undefined
                  setWorkRequest(null)
                  setRetryWork(null)
                  setInvitation(null)
                  rememberInvite(null)
                  clearMessages()
                  setPhase('ready')
                }}
              >
                {t('work.workspace')}
              </Button>
            ) : canCreateSeparately() ? (
              <Button
                type="button"
                className="w-full"
                variant="ghost"
                disabled={!!oauth || signOutPending}
                onClick={() => {
                  leaveProviderSignIn()
                  recheckSession('startSeparate')
                }}
              >
                {t('company.createSeparate')}
              </Button>
            ) : null}
            {signOutButton}
          </>
        )}
        {!signedIn && (accountRecovery === 'offer' || !invitation) && (
          <Button
            type="button"
            className="mt-2 w-full"
            variant="ghost"
            disabled={!!oauth}
            onClick={() => {
              leaveProviderSignIn()
              if (accountRecovery === 'offer') {
                setAccountRecovery('signIn')
                if (!invitation) setWorkRequest('required')
                moveToForm('in')
                return
              }
              openWorkSignIn('required')
            }}
          >
            {accountRecovery === 'offer' ? t('work.signInExisting') : t('form.backToSignIn')}
          </Button>
        )}
      </div>,
    )
  }

  const providers = (
    <>
      {/* Microsoft first: Entra is the identity most of the people this is
          sold to already sign in with every morning.
          `type="button"` on both, and it is not decoration — a <button> with
          no type submits, and thirty-six drive scripts sign in on this screen
          by clicking `button[type=submit]`, taking the FIRST match on the page
          (37 files match repo-wide; the extra one is the operator console's
          own AdminGate, a different screen). An untyped button here would
          swallow every one of them.
          The email and password form below stays mounted and unhidden on
          the default render — never behind a disclosure. See the drive
          count above. */}
      {error && errorAt === 'oauth' && errorLine()}
      {providerButton('azure', 'Microsoft', <MicrosoftMark />)}
      {providerButton('google', 'Google', <GoogleMark />, 'mt-2')}
      {providerWait}
      <div className="[display:flex] [align-items:center] [gap:8px] [margin:24px_0]">
        <span className="[flex:1] [height:1px] [background:var(--border)]" />
        <span className="text-xs text-text-2">{t('form.or')}</span>
        <span className="[flex:1] [height:1px] [background:var(--border)]" />
      </div>
    </>
  )

  const fixedEmail = !!(invitation || challenge)
  return shell(
    <form onSubmit={submit}>
      {languageSelect}
      {invitationHeading}
      {challenge ? (
        <p className="mb-5 text-base leading-normal text-text-1">{t('verification.challenge')}</p>
      ) : (
        <>
          {invitation && (
            <p className="mb-5 text-base leading-normal text-text-2 [overflow-wrap:anywhere]">
              <AuthText
                message="invite.useAccount"
                parts={{ email: <strong className="font-medium text-text-1">{email}</strong> }}
              />
            </p>
          )}
          {providers}
        </>
      )}
      <div className="[margin-bottom:24px]">
        <Label htmlFor="auth-email" className={labelClass}>
          {t('form.email')}
        </Label>
        <Input
          id="auth-email"
          className={fieldClass}
          type="email"
          value={email}
          readOnly={fixedEmail}
          onChange={fixedEmail ? undefined : (e) => setEmail(e.target.value)}
        />
      </div>
      <div className="[margin-bottom:24px]">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
          <Label htmlFor="auth-password" className={labelClass}>
            {t('form.password')}
          </Label>
          {(mode === 'in' || challenge) && (
            <Button
              type="button"
              data-auth-forgot
              // a sign-in that runs keeps its form, as the mode toggle does
              disabled={busy || !!oauth}
              onClick={() => {
                if (requiredInvite) setAccountRecovery('signIn')
                moveToForm('forgot')
              }}
              className={textLinkClass}
              variant="unstyled"
            >
              {t('form.forgotPassword')}
            </Button>
          )}
        </div>
        <div className="[position:relative]">
          <Input
            id="auth-password"
            autoFocus={!!challenge || (recovering && fixedEmail)}
            className={`${fieldClass} pr-10`}
            type={showPw ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <Button
            type="button"
            onClick={() => setShowPw((v) => !v)}
            title={showPw ? t('form.hidePassword') : t('form.showPassword')}
            aria-label={showPw ? t('form.hidePassword') : t('form.showPassword')}
            className="[position:absolute] right-px top-2 size-8 [display:grid] [place-items:center] [background:none] [border:none] [cursor:pointer] [color:var(--text-1)] [padding:0]"
            variant="unstyled"
          >
            <Icon name={showPw ? 'eyeOff' : 'eye'} size={16} />
          </Button>
        </div>
      </div>
      {error && errorAt === 'form' && errorLine()}
      {note && (
        <div className="[color:var(--text-2)] [font-size:var(--fs-sm)] [margin-bottom:24px]">
          {translate(note)}
        </div>
      )}
      <Button
        variant="primary"
        className="[width:100%] [justify-content:center]"
        disabled={busy || !!oauth || !email.trim() || !password}
        data-auth-submit={mode}
        type="submit"
      >
        {busy
          ? mode === 'up'
            ? t('form.creating')
            : t('form.signingIn')
          : mode === 'up'
            ? t('form.createAccount')
            : challenge
              ? t('verification.submit')
              : t('form.signIn')}
      </Button>
      <p
        data-auth-terms
        className="mt-3 text-balance text-center text-xs leading-normal text-text-2"
      >
        <AuthText
          message="form.legal"
          parts={{
            terms: <LegalLink page="terms" />,
            privacy: <LegalLink page="privacy" />,
          }}
        />
      </p>
      <div className="[margin-top:24px] [text-align:center]">
        <Button
          type="button"
          data-auth-toggle={challenge || recovering ? undefined : true}
          disabled={busy || !!oauth}
          onClick={() => {
            if (challenge) return moveToForm('in')
            if (recovering) {
              setAccountRecovery(null)
              setPassword('')
              setShowPw(false)
              return moveToForm('in')
            }
            const nextMode = mode === 'up' ? 'in' : 'up'
            moveToForm(nextMode)
            if (invitation) return rememberInvite(invitation.token, nextMode === 'up')
            const url = new URL(location.href)
            url.hash = nextMode === 'up' ? 'signup' : ''
            history.replaceState(null, '', url)
          }}
          className={textLinkClass}
          variant="unstyled"
        >
          {challenge || recovering
            ? t('form.backToSignIn')
            : mode === 'up'
              ? t('form.switchToSignIn')
              : t('form.switchToSignUp')}
        </Button>
      </div>
    </form>,
    // the sentence under the button links both pages
    false,
  )
}

/* The two provider marks, hand-written here rather than added to ICON_PATHS.
   That registry's contract is one Lucide-style line glyph per name — 24-grid,
   1.75 stroke, currentColor — and these are filled, four-coloured, and on
   grids of their own. They are also trademarks: the hexes are the brands' own
   and are the one place on this screen where a literal colour is correct, the
   same exemption AVATAR_COLORS holds. Do not tokenise
   them, do not recolour them, and do not fetch them from a CDN — a login
   screen should not beacon a third party, and an inlined mark still works when
   the CDN does not.

   ONE size for both, or a later edit moves one mark and not the other. 16
   sits under Google's published 18px minimum and Microsoft's 21px — the same
   deliberate house deviation `.tbtn.provider` records for the button chrome,
   made once and in one place. They stay in this file rather than moving to
   `src/components`: this is the only screen that renders them today, and the
   comment above is the part worth keeping next to them. Phase 2's Settings ›
   Access page (§5.8) is the moment to export them, not before. */
const MARK = 16

function MicrosoftMark() {
  return (
    <svg
      width={MARK}
      height={MARK}
      viewBox="0 0 23 23"
      className="[flex-shrink:0] [display:block]"
      aria-hidden="true"
    >
      <path fill="#f25022" d="M1 1h10v10H1z" />
      <path fill="#7fba00" d="M12 1h10v10H12z" />
      <path fill="#00a4ef" d="M1 12h10v10H1z" />
      <path fill="#ffb900" d="M12 12h10v10H12z" />
    </svg>
  )
}

function GoogleMark() {
  return (
    <svg
      width={MARK}
      height={MARK}
      viewBox="0 0 48 48"
      className="[flex-shrink:0] [display:block]"
      aria-hidden="true"
    >
      <path
        fill="#ea4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285f4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#fbbc05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.28-3.14.76-4.59l-7.97-6.19C.92 16.46 0 20.12 0 24s.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34a853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  )
}
