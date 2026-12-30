import type { FunctionReturnType } from 'convex/server'
import { ConvexError } from 'convex/values'
import { ChevronDown, Eye, RefreshCw, TriangleAlert } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useText } from '@/i18n/text'
import type { api } from '../../convex/_generated/api'
import { LIMITS } from '../../convex/lib/limits'
import { nameSuffixes } from '../../convex/lib/nameKey'
import { authClient } from '../lib/auth'
import { cleanName, limitSentence, overLimit } from '../lib/fieldLimits'
import {
  connectionDetail,
  connectionScopeLabel,
  connectionScopes,
  consentFailure,
} from '../lib/oauthConnection'
import { useUpdateBlocker } from '../lib/updateSafety'
import { P } from '../store/planner'
import { LegalLinks } from './LegalLink'
import { LimitedInput } from './LimitedField'
import { Wordmark } from './Wordmark'
import './OAuthConnect.css'

type Context = FunctionReturnType<typeof api.oauthConnections.getContext>
type Identity = 'me' | 'create' | NonNullable<Context['personalAgents']>[number]

function ConnectionPage({ clientName, children }: { clientName?: string; children: ReactNode }) {
  const t = useText('access')
  return (
    <div className="flex h-[calc(100dvh/var(--app-scale,1))] items-start justify-center overflow-y-auto p-3 max-[450px]:bg-surface-1 max-[450px]:p-0">
      <main
        data-floating-surface
        data-oauth-consent={clientName !== undefined || undefined}
        aria-labelledby="oauth-title"
        className="oauth-connect my-auto w-full max-w-[482px] min-w-0 rounded-xl border border-border bg-surface-1 px-6 pt-5 pb-2 text-md leading-[22px] [overflow-wrap:anywhere] max-[450px]:rounded-none max-[450px]:border-0 max-[450px]:px-5"
      >
        <div className="flex items-center justify-between gap-3">
          <h1
            id="oauth-title"
            className="min-w-0 text-2xl leading-[30px] font-[650] tracking-[-0.025em] text-balance max-[450px]:text-xl max-[450px]:leading-[26px]"
          >
            {clientName === undefined ? t('connectApp') : t('connectTitle', { app: clientName })}
          </h1>
          <div className="flex shrink-0" aria-hidden="true">
            <Wordmark />
          </div>
        </div>
        {children}
        <LegalLinks className="mt-2 justify-center" />
      </main>
    </div>
  )
}

function approvalHeader(context: Context, identity: Identity, name: string) {
  const choice =
    identity === 'me'
      ? { kind: 'me' }
      : identity === 'create'
        ? { kind: 'create', name }
        : { kind: 'agent', agentId: identity.id, name: identity.name }
  return encodeURIComponent(
    JSON.stringify({ profileId: context.profileId, orgId: context.orgId, ...choice }),
  )
}

export function OAuthConnect({
  oauthQuery,
  onUseAnotherAccount,
}: {
  oauthQuery: string
  /** Signs out to use another account, then reloads the page. */
  onUseAnotherAccount: () => void
}) {
  const t = useText('access')
  const [context, setContext] = useState<Context | null>(null)
  const [identity, setIdentity] = useState<Identity>('me')
  const [draft, setDraft] = useState('')
  const name = cleanName(draft)
  const nameTooLong = overLimit(LIMITS.personName, name)
  const invalidName = identity === 'create' && (!name || nameTooLong)
  const [allowChanges, setAllowChanges] = useState(true)
  const [failure, setError] = useState<
    'networkError' | 'checkFailed' | '' | { text: string } | { consent: object | null | undefined }
  >('')
  const error = !failure
    ? ''
    : typeof failure === 'string'
      ? t(failure)
      : 'text' in failure
        ? failure.text
        : consentFailure(failure.consent)
  const [pending, setPending] = useState<'connect' | 'cancel' | null>(null)
  const [signingOut, setSigningOut] = useState(false)
  // a decision or a sign-out under way holds every control
  const locked = pending !== null || signingOut
  const [returning, setReturning] = useState(false)
  const [finished, setFinished] = useState<'approved' | 'declined' | 'failed' | null>(null)
  const finishedRef = useRef<HTMLDivElement>(null)
  const errorRef = useRef<HTMLParagraphElement>(null)
  useUpdateBlocker(true)

  useEffect(() => {
    if (finished) finishedRef.current?.focus()
    else if (error) errorRef.current?.focus()
  }, [finished, error])

  useEffect(() => {
    let active = true
    void P.getOAuthConnectionContext(oauthQuery).then(
      (result) => {
        if (active) setContext(result)
      },
      (failure) => {
        if (!active) return
        const data = failure instanceof ConvexError ? failure.data : null
        setError(
          data && typeof data === 'object' && typeof data.message === 'string'
            ? { text: data.message }
            : 'checkFailed',
        )
      },
    )
    return () => {
      active = false
    }
  }, [oauthQuery])

  const decide = async (accept: boolean) => {
    if (!context || locked || (accept && invalidName)) return
    setPending(accept ? 'connect' : 'cancel')
    setError('')
    try {
      const result = await authClient.oauth2.consent({
        accept,
        scope: connectionScopes(context.scopes, allowChanges).join(' '),
        oauth_query: context.oauthQuery,
        fetchOptions: accept
          ? { headers: { 'X-Qivo-Connection': approvalHeader(context, identity, name) } }
          : undefined,
      })
      if (result.error || !result.data?.url || !result.data.redirect) {
        setError({ consent: result.error })
        setPending(null)
        return
      }
      // Better Auth follows the server-validated callback. Never navigate to
      // a redirect_uri copied from the page query ourselves.
      const callback = new URL(result.data.url)
      if (callback.protocol === 'http:' || callback.protocol === 'https:') setReturning(true)
      else if (!accept) setFinished('declined')
      else {
        // An app can register a callback with a query of its own. The provider
        // sets the code in it and appends an error to it, so the callback holds
        // a code after an approval, and one more error than the app registered
        // after a failure.
        const registered = new URL(
          new URLSearchParams(context.oauthQuery).get('redirect_uri') ?? callback,
        ).searchParams
        const errorAdded =
          callback.searchParams.getAll('error').length > registered.getAll('error').length
        setFinished(callback.searchParams.has('code') && !errorAdded ? 'approved' : 'failed')
      }
    } catch {
      setError('networkError')
      setPending(null)
    }
  }

  // The sign-out ends in a reload, so the controls stay held from here on.
  const switchAccount = () => {
    setSigningOut(true)
    setError('')
    onUseAnotherAccount()
  }

  if (!context) {
    return (
      <ConnectionPage>
        {error ? (
          <>
            <p role="alert" className="mt-3 text-sm text-danger">
              {error}
            </p>
            <a className="mt-5 inline-block text-sm text-primary underline" href="/app">
              {t('openQivo')}
            </a>
          </>
        ) : (
          <p role="status" className="mt-3 text-sm text-text-2">
            {t('checking')}
          </p>
        )}
      </ConnectionPage>
    )
  }

  const wantsChanges = context.scopes.includes('qivo:write')
  const scopes = connectionScopes(context.scopes, allowChanges)
  const hasAccess = scopes.includes('qivo:read') || scopes.includes('qivo:write')
  const connectLabel = identity === 'create' ? t('createConnect') : t('connect')
  const agents = context.personalAgents ?? []
  const suffixes = nameSuffixes(agents)
  const agentName = (agent: (typeof agents)[number]) => agent.name + (suffixes.get(agent.id) ?? '')
  const selectedName =
    identity === 'me' ? context.profileName : identity === 'create' ? name : identity.name
  const identityHint =
    identity === 'me'
      ? t('ownHistory')
      : !selectedName
        ? t('enterName')
        : invalidName
          ? limitSentence(LIMITS.personName)
          : t('agentHistory', { name: selectedName })
  const full = agents.length >= LIMITS.personalAgents.max
  const identities: Identity[] = ['me', ...agents]
  if (context.canCreatePersonalAgent && !full) identities.push('create')
  const deleteHint = (
    <p className="text-base leading-5 text-pretty text-text-2">
      {t(identity === 'me' ? 'disconnectMe' : 'disconnectAgent')}
    </p>
  )

  if (finished)
    return (
      <ConnectionPage clientName={context.clientName}>
        <div ref={finishedRef} tabIndex={-1} data-oauth-finished className="mt-2 outline-none">
          <p className="break-words text-base font-medium text-text-1">
            {finished === 'approved'
              ? t('approved', { app: context.clientName })
              : finished === 'declined'
                ? t('declined')
                : consentFailure(null)}
          </p>
          <p className="mt-1 break-words text-sm text-text-2">
            {finished === 'approved'
              ? t('closeApproved', { app: context.clientName })
              : t('closeTab')}
          </p>
        </div>
        {finished === 'approved' && (
          <>
            <p className="mt-2 mb-4 text-sm text-text-2">
              {t('organization')}{' '}
              <strong data-oauth-organization className="text-base font-semibold text-text-1">
                {context.orgName}
              </strong>
            </p>
            <p className="mb-3 text-sm">
              {connectionDetail(
                (name) => t(identity === 'create' ? 'createdAs' : 'approvedAs', { name }),
                <strong>
                  {identity === 'me'
                    ? selectedName
                    : t('agentIdentity', {
                        name: identity === 'create' ? selectedName : agentName(identity),
                      })}
                </strong>,
              )}
            </p>
            <ul className="mb-5 list-disc space-y-2 pl-5 text-sm text-text-2">
              {scopes.map((scope) => (
                <li key={scope}>{connectionScopeLabel(scope)}</li>
              ))}
            </ul>
            {deleteHint}
          </>
        )}
      </ConnectionPage>
    )

  return (
    <ConnectionPage clientName={context.clientName}>
      <p className="mt-1 text-base leading-[22px] text-text-2">
        {connectionDetail(
          (origin) => t('returnsTo', { origin }),
          <span className="text-text-1 tabular-nums">{context.redirectOrigin}</span>,
        )}
      </p>
      <div className="mt-3 flex gap-3 text-base leading-5 text-pretty text-text-2 max-[365px]:gap-2">
        <TriangleAlert
          size={17}
          strokeWidth={1.75}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-warning"
        />
        <p>
          <strong className="block font-semibold text-text-1">{t('trust')}</strong> {t('appNames')}
        </p>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-3 border-y border-border py-3 max-[450px]:gap-x-2 max-[450px]:text-base max-[365px]:flex-col max-[365px]:items-start">
        <dl className="grid min-w-0 max-w-full grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 max-[400px]:gap-x-2 max-[400px]:gap-y-0.5">
          <dt className="text-text-2">{t('signedIn')}</dt>
          <dd className="font-semibold">{context.profileName}</dd>
          <dt className="text-text-2">{t('organization')}</dt>
          <dd data-oauth-organization className="font-semibold">
            {context.orgName}
          </dd>
        </dl>
        <Button
          type="button"
          variant="unstyled"
          className="oauth-switch font-semibold disabled:cursor-not-allowed disabled:opacity-55 max-[365px]:-mb-2"
          disabled={locked}
          onClick={switchAccount}
        >
          {signingOut ? t('signingOut') : t('switchAccount')}
        </Button>
      </div>
      <fieldset className="mt-4 min-w-0">
        <legend className="mb-2">{t('connectAs')}</legend>
        <div className="divide-y divide-border overflow-clip rounded-md border border-border">
          {identities.map((option) => (
            <div key={typeof option === 'string' ? option : option.id} className="oauth-option">
              <Label className="min-h-11 cursor-pointer gap-3 px-3 py-2 text-md leading-[22px] font-normal">
                <Input
                  type="radio"
                  name="oauth-identity"
                  checked={identity === option}
                  aria-describedby={identity === option ? 'oauth-identity-help' : undefined}
                  disabled={locked}
                  onChange={() => {
                    setIdentity(option)
                    setError('')
                  }}
                />
                {option === 'create' ? (
                  <strong className="font-semibold">{t('createAgent')}</strong>
                ) : (
                  <span>
                    <strong className="font-semibold">
                      {option === 'me' ? t('me') : agentName(option)}
                    </strong>{' '}
                    <span className="ml-1 text-text-2">
                      ({option === 'me' ? context.profileName : t('personalAgent')})
                    </span>
                  </span>
                )}
              </Label>
              {identity === option && (
                <div className="mr-3 ml-10 pb-3">
                  {option === 'create' && (
                    <div className="mb-2 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 max-[340px]:grid-cols-1 max-[340px]:gap-2">
                      <Label htmlFor="oauth-agent-name" className="text-md">
                        {t('agentName')}
                      </Label>
                      <LimitedInput
                        id="oauth-agent-name"
                        className="bg-surface-1 px-3 text-[16px] font-semibold"
                        limit={LIMITS.personName}
                        clean={cleanName}
                        value={draft}
                        disabled={locked}
                        required
                        autoComplete="off"
                        aria-invalid={!!draft && invalidName}
                        aria-describedby={nameTooLong ? undefined : 'oauth-identity-help'}
                        onChange={(e) => {
                          setDraft(e.target.value)
                          setError('')
                        }}
                      />
                    </div>
                  )}
                  <p
                    id="oauth-identity-help"
                    className="text-base leading-5 text-pretty text-text-2"
                  >
                    {identityHint}
                  </p>
                </div>
              )}
            </div>
          ))}
        </div>
        {full && (
          <p className="mt-1 text-sm text-text-2">
            {t('agentLimit', { limit: LIMITS.personalAgents.max })}
          </p>
        )}
        {context.organizationReadOnly && (
          <p className="mt-1 text-sm text-text-2">{t('readOnlyOrg')}</p>
        )}
      </fieldset>
      <section className="mt-5" aria-labelledby="oauth-permissions">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
          <h2 id="oauth-permissions">{t('permissions')}</h2>
          <p className="text-base leading-5 text-text-2">
            {t('projectAccess', { app: context.clientName })}
          </p>
        </div>
        <ul className="mt-2 grid gap-2">
          {context.scopes
            .filter((scope) => scope !== 'qivo:write')
            .map((scope) => {
              const Icon = scope === 'offline_access' ? RefreshCw : Eye
              return (
                <li key={scope} className="flex gap-3 text-pretty">
                  <Icon
                    size={16}
                    aria-hidden="true"
                    strokeWidth={1.75}
                    className="mt-[3px] shrink-0 text-text-2"
                  />
                  <span>{connectionScopeLabel(scope)}</span>
                </li>
              )
            })}
        </ul>
        {wantsChanges && (
          <Label
            htmlFor="oauth-allow-changes"
            className="cursor-pointer items-start gap-3 pt-3 text-md leading-[22px] font-normal"
          >
            <Checkbox
              id="oauth-allow-changes"
              data-oauth-allow-changes
              className="mt-[3px]"
              checked={allowChanges}
              disabled={locked}
              aria-labelledby="oauth-changes-label"
              aria-describedby="oauth-changes-detail"
              onCheckedChange={(checked) => setAllowChanges(checked === true)}
            />
            <span>
              <strong id="oauth-changes-label" className="font-semibold">
                {t('allowChanges')}
              </strong>{' '}
              <span className="ml-1 text-base text-text-2">{t('optional')}</span>
              <span
                id="oauth-changes-detail"
                className="mt-0.5 block text-base leading-5 text-pretty text-text-2"
              >
                {allowChanges ? connectionScopeLabel('qivo:write') : t('readOnlyConnection')}
              </span>
            </span>
          </Label>
        )}
      </section>
      {error && (
        <p ref={errorRef} tabIndex={-1} role="alert" className="mt-4 text-base text-danger">
          {error}
        </p>
      )}
      {returning && (
        <p role="status" className="mt-4 text-base text-text-2">
          {t('returning', { app: context.clientName })}
        </p>
      )}
      <footer className="mt-5 grid grid-cols-[minmax(0,1fr)_auto] gap-2 border-t border-border pt-4 max-[450px]:grid-cols-1 max-[450px]:pt-2">
        <details className="group self-center open:col-span-full">
          <summary className="flex min-h-[38px] w-fit cursor-pointer list-none items-center gap-2 text-base font-medium text-text-2 hover:text-text-1 [&::-webkit-details-marker]:hidden">
            {t('disconnect')}
            <ChevronDown size={14} className="shrink-0 group-open:rotate-180" aria-hidden="true" />
          </summary>
          {deleteHint}
        </details>
        <div className="oauth-actions [&_button]:whitespace-normal [&_button]:break-words max-[400px]:[&:not(:lang(en))]:grid-cols-1!">
          <Button
            type="button"
            variant="ghost"
            data-oauth-decision="cancel"
            disabled={locked}
            onClick={() => void decide(false)}
          >
            {pending === 'cancel' ? t('cancelling') : t('cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            data-oauth-decision={identity === 'create' ? 'create' : 'connect'}
            disabled={locked || !hasAccess || invalidName}
            onClick={() => void decide(true)}
          >
            {pending === 'connect' ? t('connecting') : connectLabel}
          </Button>
        </div>
      </footer>
    </ConnectionPage>
  )
}
