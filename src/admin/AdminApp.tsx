/* Shell for the operator area: slim left nav, scrollable content pane.
   Views own their data fetching; the shell owns navigation and sign-out. */

import {
  BarChart3,
  Building2,
  CreditCard,
  Gauge,
  Images,
  LayoutDashboard,
  LogOut,
  ScrollText,
  UsersRound,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { HoverTooltip } from '@/components/ui/tooltip'
import { Wordmark } from '@/components/Wordmark'
import { LanguageSelect } from '../i18n/LanguageSelect'
import { useText } from '../i18n/text'
import { NO_QUERY } from '../lib/authSession'
import { authClient, signOutAndReload } from './auth'
import { Audit } from './views/Audit'
import { Backgrounds } from './views/Backgrounds'
import { BillingPlans } from './views/BillingPlans'
import { Dashboard } from './views/Dashboard'
import { Demos } from './views/Demos'
import { Orgs } from './views/Orgs'
import { Usage } from './views/Usage'
import { Users } from './views/Users'

type View = 'dashboard' | 'orgs' | 'usage' | 'users' | 'billing' | 'demos' | 'backgrounds' | 'audit'

export function AdminApp() {
  const [view, setView] = useState<View>('dashboard')
  const [operator, setOperator] = useState('')
  // a sign-out under way, which ends in a reload
  const [signingOut, setSigningOut] = useState(false)
  const signOutControl = {
    signingOut,
    onSignOut: () => {
      setSigningOut(true)
      void signOutAndReload()
    },
  }

  useEffect(() => {
    void authClient.getSession(NO_QUERY).then(({ data }) => setOperator(data?.user.email ?? ''))
  }, [])

  return (
    <div
      data-admin-shell
      className="flex h-screen min-h-0 flex-col overflow-hidden bg-[var(--bg)] text-text-1 lg:flex-row"
    >
      <aside className="hidden w-64 shrink-0 flex-col overflow-y-auto border-r border-border bg-[var(--chrome)] lg:flex">
        <AdminBrand />
        <AdminNav view={view} setView={setView} {...signOutControl} />
        <div className="flex-1" />
        <AdminAccount operator={operator} {...signOutControl} />
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-border bg-[var(--chrome)]/95 px-3 py-3 backdrop-blur lg:hidden">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <AdminBrand compact />
            <AdminAccount operator={operator} {...signOutControl} compact />
          </div>
          <div className="mt-3 [&>div]:grid-cols-[auto_minmax(0,1fr)] [&>div]:items-center">
            <LanguageSelect />
          </div>
          <AdminNav view={view} setView={setView} {...signOutControl} mobile />
        </header>
        <main className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-6 sm:px-6 sm:py-8">
          <div
            className="animate-in fade-in slide-in-from-bottom-1 mx-auto w-full max-w-[1280px]"
            key={view}
          >
            {view === 'dashboard' && <Dashboard />}
            {view === 'orgs' && <Orgs />}
            {view === 'usage' && <Usage />}
            {view === 'users' && <Users />}
            {view === 'billing' && <BillingPlans />}
            {view === 'demos' && <Demos />}
            {view === 'backgrounds' && <Backgrounds />}
            {view === 'audit' && <Audit />}
          </div>
        </main>
      </div>
    </div>
  )
}

function AdminBrand({ compact = false }: { compact?: boolean }) {
  const t = useText('auth')
  return (
    <div className={compact ? 'min-w-0' : 'min-w-0 border-b border-border px-6 py-6'}>
      <div className="text-base font-semibold tracking-tight">
        <Wordmark /> Admin
      </div>
      {!compact && <div className="mt-1 text-xs text-text-2">{t('admin.operations')}</div>}
    </div>
  )
}

function AdminNav({
  view,
  setView,
  signingOut,
  onSignOut,
  mobile = false,
}: {
  view: View
  setView: (view: View) => void
  signingOut: boolean
  onSignOut: () => void
  mobile?: boolean
}) {
  const t = useText('adminShell')
  const auth = useText('auth')
  const ops = useText('adminOps')
  const org = useText('adminOrgs')
  const images = useText('adminBackgrounds')
  const nav = [
    { key: 'dashboard', label: t('dashboard'), Icon: LayoutDashboard },
    { key: 'orgs', label: org('orgs'), Icon: Building2 },
    { key: 'usage', label: ops('usage'), Icon: Gauge },
    { key: 'users', label: org('users'), Icon: UsersRound },
    { key: 'billing', label: ops('billingPlans'), Icon: CreditCard },
    { key: 'demos', label: ops('demos'), Icon: BarChart3 },
    { key: 'backgrounds', label: images('backgroundImages'), Icon: Images },
    { key: 'audit', label: ops('audit'), Icon: ScrollText },
  ] as const
  return (
    <nav
      aria-label={t('sections')}
      className={
        mobile ? 'mt-3 flex min-w-0 gap-1 overflow-x-auto pb-0.5' : 'flex flex-col gap-1 px-3 py-5'
      }
    >
      {nav.map(({ key, label, Icon }) => {
        const active = view === key
        return (
          <Button
            type="button"
            key={key}
            data-admin-nav={key}
            aria-current={active ? 'page' : undefined}
            data-on={active ? true : undefined}
            onClick={() => setView(key)}
            variant="ghost"
            className={
              mobile
                ? 'h-9 shrink-0 gap-2 px-3 text-xs'
                : 'h-auto min-h-10 w-full justify-start gap-3 rounded-md px-3 text-left text-sm whitespace-normal'
            }
          >
            <Icon className="size-4" aria-hidden="true" />
            {label}
          </Button>
        )
      })}
      {!mobile && (
        <div className="mt-4 border-t border-border pt-4">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-3 rounded-md border border-border bg-surface-2 px-3 text-sm hover:bg-surface-3"
            disabled={signingOut}
            data-admin-sign-out
            onClick={onSignOut}
          >
            <LogOut className="size-4" aria-hidden="true" />
            <span>{auth(signingOut ? 'form.signingOut' : 'form.signOut')}</span>
          </Button>
        </div>
      )}
    </nav>
  )
}

function AdminAccount({
  operator,
  signingOut,
  onSignOut,
  compact = false,
}: {
  operator: string
  signingOut: boolean
  onSignOut: () => void
  compact?: boolean
}) {
  const auth = useText('auth')
  const signOutLabel = auth(signingOut ? 'form.signingOut' : 'form.signOut')
  return (
    <div
      className={compact ? 'flex min-w-0 items-center gap-1' : 'border-t border-border px-3 py-4'}
    >
      <HoverTooltip content={operator}>
        <div
          className={
            compact
              ? 'max-w-24 truncate px-1 text-xs text-text-2'
              : 'truncate px-3 pb-2 text-xs text-text-2'
          }
        >
          {operator}
        </div>
      </HoverTooltip>
      {!compact && <LanguageSelect />}
      {compact && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={signOutLabel}
          className="shrink-0 gap-2 px-2"
          disabled={signingOut}
          data-admin-sign-out
          onClick={onSignOut}
        >
          <LogOut className="size-4" aria-hidden="true" />
          <span>{signOutLabel}</span>
        </Button>
      )}
    </div>
  )
}
