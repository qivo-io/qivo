import type { FunctionReturnType } from 'convex/server'
import { ConvexError } from 'convex/values'
import { useId, useRef, useState } from 'react'
import { InviteMethod } from '@/components/InviteMethod'
import { FieldHint, SettingsField, SettingsSection } from '@/components/settingsPage'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useClosingWords } from '@/lib/closingWords'
import { convex } from '@/lib/convex'
import { restoreFocus } from '@/lib/focusVisibility'
import { holdUnsaved } from '@/lib/leaveGuard'
import { useKeptLiveView } from '@/lib/liveView'
import { useUpdateBlocker } from '@/lib/updateSafety'
import { useWorkSignIn, type WorkMethod } from '@/lib/workSignIn'
import { api } from '../../../convex/_generated/api'
import { cleanEmail } from '../../../convex/lib/email'
import type { SignInMethod } from '../../../convex/lib/signInPolicy'
import { P } from '../../store/planner'

type Settings = FunctionReturnType<typeof api.signIn.settings>
type Change = { domain: string; method: WorkMethod; version?: string; keep_own_method?: boolean }
const provider = { google: 'Google', microsoft: 'Microsoft' }

export function SignInSettings({ orgId }: { orgId: string }) {
  const view = useKeptLiveView<Settings>(api.signIn.settings, JSON.stringify({ org_id: orgId }))
  const settings = view.value
  const methodId = useId()
  return (
    <SettingsSection
      title="Sign-in"
      aria-busy={view.state === 'refreshing' || view.state === 'loading'}
    >
      {view.state === 'failed' && (
        <p role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-sm text-danger">
          Couldn’t load current sign-in settings.
          <Button
            id={!settings ? methodId : undefined}
            type="button"
            size="sm"
            onClick={view.retry}
          >
            Try again
          </Button>
        </p>
      )}
      {view.state === 'loading' && <p role="status">Loading sign-in settings…</p>}
      {view.state === 'refreshing' && <p role="status">Refreshing sign-in settings…</p>}
      {settings?.domains && (
        <DomainRequirements
          orgId={orgId}
          settings={settings}
          current={view.state === 'ok'}
          methodId={methodId}
        />
      )}
    </SettingsSection>
  )
}

function DomainRequirements({
  orgId,
  settings,
  current,
  methodId,
}: {
  orgId: string
  settings: Settings
  current: boolean
  methodId: string
}) {
  const start = useWorkSignIn()
  const [choice, setChoice] = useState<SignInMethod>()
  const [typed, setTyped] = useState<string>()
  const [change, setChange] = useState<Change>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const opener = useRef<HTMLButtonElement>(null)
  useUpdateBlocker(!!change)

  const method = choice ?? settings.suggested ?? settings.signed_in_with ?? 'any'
  const microsoft = typed ?? settings.email_domain ?? ''
  const domain =
    method === 'microsoft'
      ? cleanEmail(`a@${microsoft.trim()}`)?.split('@')[1]
      : settings.google_domain
  const signedIn = settings.signed_in_with === method && (method !== 'google' || !!domain)
  const existing = settings.domains.find((rule) => rule.domain === domain)
  const changed =
    change &&
    (change.version !== undefined
      ? !settings.domains.some(
          (rule) =>
            rule.domain === change.domain &&
            rule.version === change.version &&
            rule.keep_own_method === change.keep_own_method,
        )
      : !signedIn || method !== change.method || domain !== change.domain || !!existing)
  const blocked = !current
    ? 'Wait for current sign-in settings or cancel and try again.'
    : changed
      ? 'Sign-in settings changed. Cancel and check the domain again.'
      : P.cannotSaveText()

  function ask(button: HTMLButtonElement, next: Change) {
    opener.current = button
    setChange(next)
    setError('')
  }

  async function save() {
    if (!change || busy || blocked) return
    const { domain, method, version } = change
    setBusy(true)
    setError('')
    const release = holdUnsaved()
    try {
      if (version !== undefined) {
        await convex.mutation(api.signIn.removeDomain, {
          org_id: orgId,
          domain,
          version,
          ...(change.keep_own_method ? { keep_own_method: true } : {}),
        })
        window.showToast?.(`Sign-in requirement removed for ${domain}`)
      } else {
        await convex.action(api.signIn.requireMethod, { org_id: orgId, domain, method })
        window.showToast?.(`${provider[method]} is now required for ${domain}`)
      }
      opener.current = null
      setChange(undefined)
    } catch (cause) {
      const message = cause instanceof ConvexError ? cause.data?.message : null
      setError(typeof message === 'string' ? message : 'Couldn’t save sign-in settings. Try again.')
    } finally {
      release()
      setBusy(false)
    }
  }

  const shown = useClosingWords(!!change, { change, busy, error: blocked || error })
  const question = shown.change
  const removing = question?.version !== undefined
  return (
    <>
      <p className="mb-3 text-sm text-text-2">
        {settings.domains.length
          ? 'For other domains, people can use any method unless you require one for them individually.'
          : 'People can use any method unless you require one for them individually.'}
      </p>
      {settings.domains.length > 0 && (
        <ul className="mb-4 divide-y divide-border">
          {settings.domains.map((rule) => (
            <li key={rule.domain} className="flex flex-wrap items-center gap-2 py-1 text-sm">
              <span className="min-w-0 flex-[1_1_10rem] [overflow-wrap:anywhere]">
                {rule.domain}
              </span>
              <span>{provider[rule.method]} required</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={`Remove requirement for ${rule.domain}`}
                disabled={!current}
                onClick={(event) => ask(event.currentTarget, rule)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <SettingsField label="Require a method for an email domain" width={600}>
        <div className="flex flex-wrap items-center gap-2">
          <InviteMethod
            id={methodId}
            label="Sign-in method"
            value={method}
            onChange={setChoice}
            className="w-36 max-w-full"
          />
          {method !== 'any' &&
            (!signedIn ? (
              <Button
                type="button"
                disabled={!current || !start}
                onClick={() => {
                  if (!P.refusePausedEdit()) start?.(method)
                }}
              >
                Sign in with {provider[method]}
              </Button>
            ) : (
              <>
                {method === 'microsoft' ? (
                  <Input
                    aria-label="Email domain"
                    value={microsoft}
                    autoCapitalize="off"
                    autoComplete="off"
                    aria-invalid={!domain || undefined}
                    placeholder="example.com"
                    spellCheck={false}
                    onChange={(event) => setTyped(event.target.value)}
                    className="h-control min-w-0 flex-[1_1_12rem] bg-surface-1 text-base"
                  />
                ) : (
                  <span className="text-sm [overflow-wrap:anywhere]">{domain}</span>
                )}
                <Button
                  type="button"
                  disabled={!current || !domain || !!existing}
                  onClick={(event) => domain && ask(event.currentTarget, { method, domain })}
                >
                  Require {provider[method]}
                </Button>
              </>
            ))}
        </div>
        {method !== 'any' && (
          <FieldHint>
            {!signedIn
              ? start
                ? `First sign in with your ${method === 'google' ? 'Google Workspace' : 'Microsoft work'} account.`
                : 'Verify your email address first.'
              : !domain
                ? 'Enter a domain such as example.com, without the @ sign.'
                : existing
                  ? `${provider[existing.method]} is already required for this domain.${method === 'microsoft' ? ' Enter another verified domain to add a requirement.' : ''}`
                  : method === 'microsoft'
                    ? 'Enter an email domain verified by your Microsoft organization.'
                    : 'Use the domain of your Google Workspace account.'}
          </FieldHint>
        )}
      </SettingsField>
      <AlertDialog
        open={!!change}
        onOpenChange={(open) => {
          if (!open && !busy) setChange(undefined)
        }}
      >
        {question && (
          <AlertDialogContent
            className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const button = opener.current
              restoreFocus(
                button?.isConnected && !button.disabled
                  ? button
                  : document.getElementById(methodId),
              )
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                {removing
                  ? `Stop requiring ${provider[question.method]} for ${question.domain}?`
                  : `Require ${provider[question.method]} for ${question.domain}?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {question.keep_own_method
                  ? `To avoid locking you out, Qivo will replace your previous sign-in requirement with your current ${provider[question.method]} work account. Everyone else’s individual requirements will apply again. You’ll need to replace your personal tokens and personal agent keys and reconnect your assistants. Anyone switching work accounts must do the same.`
                  : removing
                    ? 'Individual sign-in requirements will apply again. People who need a different work account must replace personal tokens and personal agent keys and reconnect their assistants. Everyone else can keep using their current credentials.'
                    : `Current members and future invitees with an address ending in @${question.domain} must sign in with ${provider[question.method]}. Current members at this domain will need to replace personal tokens and personal agent keys and reconnect their assistants. People still need an invitation to join.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {!shown.busy && shown.error && (
              <p role="alert" className="text-sm text-danger">
                {shown.error}
              </p>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={shown.busy}>Cancel</AlertDialogCancel>
              <AlertDialogAction
                disabled={!!blocked && !shown.busy}
                aria-disabled={shown.busy || undefined}
                onClick={(event) => {
                  event.preventDefault()
                  void save()
                }}
              >
                {shown.busy
                  ? 'Saving…'
                  : question.keep_own_method
                    ? `Remove and keep ${provider[question.method]}`
                    : removing
                      ? 'Remove requirement'
                      : `Require ${provider[question.method]}`}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </>
  )
}
