/* Sign-in gate for the platform-operator area. Independent browser session
   using the same Better Auth accounts (password only). The door opens for accounts in
   platform_admins (checked via api.admin.isOperator — every platform*
   wrapper re-checks on the server, so this gate is UX, not security).
   Non-operators get a flat "no access". */
import type { ParseKeys } from 'i18next'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AuthFailure } from '@/components/AuthFailure'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Wordmark } from '@/components/Wordmark'
import { api } from '../../convex/_generated/api'
import { asciiEmail } from '../../convex/lib/email'
import { LanguageSelect } from '../i18n/LanguageSelect'
import { useLanguageAccount } from '../i18n/useLanguageAccount'
import { NO_QUERY } from '../lib/authSession'
import { convex } from '../lib/convex'
import { pageLeaving } from '../lib/leaveGuard'
import { useUpdateBlocker } from '../lib/updateSafety'
import { AdminApp } from './AdminApp'
import { armConvexAuth, authClient, signOutAndReload } from './auth'

type Phase = 'loading' | 'signedOut' | 'denied' | 'ready'

type SignInError = ParseKeys<'auth'> | AuthFailure

export function AdminGate() {
  const { t } = useTranslation('auth')
  const [accountId, setAccountId] = useState<string | null>(null)
  const { signedIn, languageStartup } = useLanguageAccount(accountId)
  const [phase, setPhase] = useState<Phase>('loading')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<SignInError | null>(null)
  const [busy, setBusy] = useState(false)
  useUpdateBlocker(phase === 'loading' || busy || (phase === 'signedOut' && !!(email || password)))

  /* Arm the Convex socket with the fresh session BEFORE the probe, or
     isOperator lands on an anonymous connection (lib/authSession.ts). A
     session that gets no Convex token, because it ended on the server or
     the token request failed, is no answer about access, so the gate shows
     the sign-in form and says so. Any throw reads as denied — the gate
     never surfaces a console error. lib/authSession.ts arms a sign-in
     Convex drops later again while the session lasts. Once it reports the
     sign-in lost, the gate returns to an empty sign-in form, since every
     operator query and change would be refused from then on. */
  async function gate(id: string | undefined) {
    try {
      if (!(await armConvexAuth(lost))) {
        setPassword('')
        setError('admin.notConfirmed')
        setPhase('signedOut')
        return
      }
      setAccountId(id ?? null)
      const ok = await convex.query(api.admin.isOperator, {})
      setPhase(ok === true ? 'ready' : 'denied')
    } catch {
      setPhase('denied')
    }
  }

  /* The session ended, or the server kept refusing its tokens, so the
     words name neither. The password typed earlier never comes back with
     the form. */
  function lost() {
    setPassword('')
    setAccountId(null)
    setError('admin.lost')
    setPhase('signedOut')
  }

  useEffect(() => {
    /* The same hole the app's gate had, in a second place: getSession REJECTS
       on a network-level failure instead of returning {error}, and with no
       catch the console sat on "Loading…" for good. Ending on the sign-in
       form is the actionable terminal state — the operator can read what
       happened and retry by signing in. */
    void authClient
      .getSession(NO_QUERY)
      .then(({ data }) => {
        if (!data?.session) {
          setPhase('signedOut')
          return
        }
        void gate(data.user?.id)
      })
      .catch((e) => {
        // a session read the page's own next load cut off is expected
        if (!pageLeaving()) console.error('[admin] could not establish the session', e)
        setError('admin.unavailable')
        setPhase('signedOut')
      })
  }, [])

  async function signIn(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    // the account's address as stored (lib/email.ts), so a Unicode domain
    // signs in as the punycode one the account was created with
    const { data, error } = await authClient.signIn.email({ email: asciiEmail(email), password })
    if (error) {
      setError({ action: 'admin', code: error.code, message: error.message })
      setBusy(false)
      return
    }
    setPassword('')
    signedIn(data?.user?.id)
    await gate(data?.user?.id)
    setBusy(false)
  }

  if (phase === 'ready') return languageStartup ?? <AdminApp />

  const shell = (inner: React.ReactNode) => (
    <div className="grid min-h-screen place-items-center bg-[var(--bg)] px-5 py-6">
      <Card className="animate-in fade-in slide-in-from-bottom-1 w-full min-w-0 max-w-[400px] [overflow-wrap:anywhere] gap-0 rounded-lg bg-surface-1 p-6 shadow-pop">
        <header className="mb-7">
          <div className="text-lg font-semibold text-text-1">
            <Wordmark /> Admin
          </div>
          <div className="text-sm text-text-2">{t('admin.operations')}</div>
        </header>
        {inner}
      </Card>
    </div>
  )

  if (phase === 'loading')
    return shell(<div className="text-base text-text-2">{t('form.loading')}</div>)

  if (phase === 'denied') {
    return shell(
      <section aria-labelledby="admin-denied-title">
        <h1 id="admin-denied-title" className="mb-2 text-xl font-semibold text-text-1">
          {t('admin.denied')}
        </h1>
        <p className="mb-6 text-base leading-normal text-text-2">{t('admin.notAdmin')}</p>
        <Button
          className="h-auto! min-h-control max-w-full whitespace-normal py-1"
          type="button"
          disabled={busy}
          onClick={() => {
            // the sign-out ends in a reload, so the button stays held
            setBusy(true)
            setAccountId(null)
            void signOutAndReload()
          }}
        >
          {busy ? t('form.signingOut') : t('form.anotherAccount')}
        </Button>
      </section>,
    )
  }

  return shell(
    <section aria-labelledby="admin-sign-in-title">
      <div className="mb-6">
        <h1 id="admin-sign-in-title" className="text-xl font-semibold text-text-1">
          {t('admin.title')}
        </h1>
        <p className="mt-2 text-sm leading-normal text-text-2">{t('admin.description')}</p>
      </div>
      <form onSubmit={signIn} aria-busy={busy}>
        <div className="mb-6">
          <LanguageSelect />
        </div>
        <div className="mb-6">
          <Label htmlFor="admin-email" className="text-sm font-normal text-text-1">
            {t('form.email')}
          </Label>
          <Input
            id="admin-email"
            className="mt-2 h-control bg-surface-2 text-base text-text-1"
            type="email"
            autoComplete="username"
            value={email}
            autoFocus
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="mb-6">
          <Label htmlFor="admin-password" className="text-sm font-normal text-text-1">
            {t('form.password')}
          </Label>
          <Input
            id="admin-password"
            className="mt-2 h-control bg-surface-2 text-base text-text-1"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        {error && (
          <div role="alert" className="mb-6 text-sm text-danger">
            {typeof error === 'string' ? t(error) : <AuthFailure {...error} />}
          </div>
        )}
        <Button
          variant="primary"
          className="h-auto! min-h-control w-full whitespace-normal py-1"
          disabled={busy || !email.trim() || !password}
          type="submit"
        >
          {busy ? t('form.signingIn') : t('form.signIn')}
        </Button>
      </form>
    </section>,
  )
}
