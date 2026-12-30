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
import { useText } from '@/i18n/text'
import { readOnlyRefusal } from '@/lib/billingDisplay'
import { useClosingWords } from '@/lib/closingWords'
import { convex } from '@/lib/convex'
import { restoreFocus } from '@/lib/focusVisibility'
import { holdUnsaved } from '@/lib/leaveGuard'
import { useKeptLiveView } from '@/lib/liveView'
import { useUpdateBlocker } from '@/lib/updateSafety'
import { useWorkSignIn, type WorkMethod } from '@/lib/workSignIn'
import { api } from '../../../convex/_generated/api'
import { cleanEmail } from '../../../convex/lib/email'
import type { Refusal } from '../../../convex/lib/functions'
import type { SignInMethod } from '../../../convex/lib/signInPolicy'
import { P } from '../../store/planner'

type Settings = FunctionReturnType<typeof api.signIn.settings>
type Change = { domain: string; method: WorkMethod; version?: string; keep_own_method?: boolean }
const provider = { google: 'Google', microsoft: 'Microsoft' }

export function SignInSettings({ orgId }: { orgId: string }) {
  const t = useText('people')
  const view = useKeptLiveView<Settings>(api.signIn.settings, JSON.stringify({ org_id: orgId }))
  const settings = view.value
  const methodId = useId()
  return (
    <SettingsSection
      title={t('signIn')}
      aria-busy={view.state === 'refreshing' || view.state === 'loading'}
    >
      {view.state === 'failed' && (
        <p role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-sm text-danger">
          {t('signInLoadFailed')}
          <Button
            id={!settings ? methodId : undefined}
            type="button"
            size="sm"
            onClick={view.retry}
          >
            {t('tryAgain')}
          </Button>
        </p>
      )}
      {view.state === 'loading' && <p role="status">{t('signInLoading')}</p>}
      {view.state === 'refreshing' && <p role="status">{t('signInRefreshing')}</p>}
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
  const t = useText('people')
  const start = useWorkSignIn()
  const [choice, setChoice] = useState<SignInMethod>()
  const [typed, setTyped] = useState<string>()
  const [change, setChange] = useState<Change>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Refusal | { key: 'signInSaveFailed' }>()
  const opener = useRef<HTMLButtonElement>(null)
  useUpdateBlocker(!!change)

  const method = choice ?? settings.suggested ?? 'any'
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
    ? t('waitSignIn')
    : changed
      ? t('signInDomainChanged')
      : P.cannotSaveText()

  function ask(button: HTMLButtonElement, next: Change) {
    opener.current = button
    setChange(next)
    setError(undefined)
  }

  async function save() {
    if (!change || busy || blocked) return
    const { domain, method, version } = change
    setBusy(true)
    setError(undefined)
    const release = holdUnsaved()
    try {
      if (version !== undefined) {
        await convex.mutation(api.signIn.removeDomain, {
          org_id: orgId,
          domain,
          version,
          ...(change.keep_own_method ? { keep_own_method: true } : {}),
        })
        window.showToast?.(t('requirementRemoved', { domain }))
      } else {
        await convex.action(api.signIn.requireMethod, { org_id: orgId, domain, method })
        window.showToast?.(t('providerRequired', { provider: provider[method], domain }))
      }
      opener.current = null
      setChange(undefined)
    } catch (cause) {
      const data = cause instanceof ConvexError ? cause.data : null
      setError(typeof data?.message === 'string' ? data : { key: 'signInSaveFailed' })
    } finally {
      release()
      setBusy(false)
    }
  }

  const shown = useClosingWords(!!change, {
    change,
    busy,
    error:
      blocked ||
      (error && ('key' in error ? t(error.key) : (readOnlyRefusal(error) ?? error.message))),
  })
  const question = shown.change
  const removing = question?.version !== undefined
  return (
    <>
      <p className="mb-3 text-sm text-text-2">
        {settings.domains.length ? t('otherDomains') : t('anyDomains')}
      </p>
      {settings.domains.length > 0 && (
        <ul className="mb-4 divide-y divide-border">
          {settings.domains.map((rule) => (
            <li key={rule.domain} className="flex flex-wrap items-center gap-2 py-1 text-sm">
              <span className="min-w-0 flex-[1_1_10rem] [overflow-wrap:anywhere]">
                {rule.domain}
              </span>
              <span>{t('requiredProvider', { provider: provider[rule.method] })}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={t('removeRequirementFor', { domain: rule.domain })}
                disabled={!current}
                onClick={(event) => ask(event.currentTarget, rule)}
              >
                {t('remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <SettingsField label={t('requireForDomain')} width={600}>
        <div className="flex flex-wrap items-center gap-2">
          <InviteMethod
            id={methodId}
            label={t('signInMethod')}
            value={method}
            onChange={setChoice}
            className="w-36 max-w-full"
          />
          {method !== 'any' &&
            (!signedIn ? (
              <Button
                type="button"
                className="h-auto! min-h-control max-w-full whitespace-normal"
                disabled={!current || !start}
                onClick={() => {
                  if (!P.refusePausedEdit()) start?.(method)
                }}
              >
                {t('signInWith', { provider: provider[method] })}
              </Button>
            ) : (
              <>
                {method === 'microsoft' ? (
                  <Input
                    aria-label={t('emailDomain')}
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
                  {t('requireProvider', { provider: provider[method] })}
                </Button>
              </>
            ))}
        </div>
        {method !== 'any' && (
          <FieldHint>
            {!signedIn
              ? start
                ? method === 'google'
                  ? t('signInGoogle')
                  : t('signInMicrosoft')
                : t('verifyEmail')
              : !domain
                ? t('enterDomain')
                : existing
                  ? t(method === 'microsoft' ? 'alreadyRequiredOther' : 'alreadyRequired', {
                      provider: provider[existing.method],
                    })
                  : method === 'microsoft'
                    ? t('microsoftDomain')
                    : t('googleDomain')}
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
                  ? t('stopRequiring', {
                      provider: provider[question.method],
                      domain: question.domain,
                    })
                  : t('requireDomain', {
                      provider: provider[question.method],
                      domain: question.domain,
                    })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {question.keep_own_method
                  ? t('keepOwnMethod', { provider: provider[question.method] })
                  : removing
                    ? t('individualRequirements')
                    : t('domainConsequences', {
                        domain: question.domain,
                        provider: provider[question.method],
                      })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {!shown.busy && shown.error && (
              <p role="alert" className="text-sm text-danger">
                {shown.error}
              </p>
            )}
            <AlertDialogFooter className="sm:flex-wrap">
              <AlertDialogCancel disabled={shown.busy}>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                className="h-auto! min-h-control max-w-full whitespace-normal!"
                disabled={!!blocked && !shown.busy}
                aria-disabled={shown.busy || undefined}
                onClick={(event) => {
                  event.preventDefault()
                  void save()
                }}
              >
                {shown.busy
                  ? t('saving')
                  : question.keep_own_method
                    ? t('removeKeep', { provider: provider[question.method] })
                    : removing
                      ? t('removeRequirement')
                      : t('requireProvider', { provider: provider[question.method] })}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </>
  )
}
