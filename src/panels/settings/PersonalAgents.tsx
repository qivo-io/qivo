import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useOrgPeople } from '@/components/usePeople'
import { useText } from '@/i18n/text'
import { LIMITS } from '../../../convex/lib/limits'
import { nameSuffixes } from '../../../convex/lib/nameKey'
import { CopyValue } from '../../components/CopyValue'
import { LimitedInput } from '../../components/LimitedField'
import { Icon } from '../../components/qivo'
import { SettingsGroup } from '../../components/settingsPage'
import { cleanName, limitSentence, overLimit } from '../../lib/fieldLimits'
import { restoreFocus } from '../../lib/focusVisibility'
import { focusAround, useFocusWhenGone } from '../../lib/focusWhenGone'
import { useViewVisibility } from '../../lib/viewVisibility'
import { P } from '../../store/planner'
import { ConnectedApps } from '../ConnectedApps'
import { MField, ModalShell } from '../Modals'
import { AgentPictureButton, AgentPictureDialog, type PictureEdit } from './AgentPicture'
import { RevokeWindow } from './RevokeWindow'
import { type AgentAccess, agentEditAccess, useAgentAccess } from './useAgentAccess'
import { useMcpDialog } from './useMcpDialog'

type List = Awaited<ReturnType<typeof P.personalAgents>>
type Agent = List['agents'][number] & { label: string }
type Action =
  | { kind: 'add' }
  | { kind: 'rename' | 'retire' | 'key'; agent: Agent }
  | { kind: 'revoke'; agent: Agent; key: Agent['keys'][number] }
  | ({ kind: 'picture' } & PictureEdit)

export function PersonalAgents() {
  const t = useText('access')
  const [list, setList] = useState<List | null>()
  const [refreshing, setRefreshing] = useState(false)
  const billing = useAgentAccess(P.homeOrg)
  const [action, setAction] = useState<Action>()
  useMcpDialog(!!action)
  const agentIds = list?.eligible ? list.agents.map((agent) => agent.id) : []
  useOrgPeople(P.homeOrg, agentIds)
  const group = useRef<HTMLDivElement>(null)
  const focusBeforeUpdate = useRef<Element | null>(null)
  const request = useRef(0)
  const { visible } = useViewVisibility()
  const reload = useCallback(async () => {
    const mine = ++request.current
    setRefreshing(true)
    const answer = await P.personalAgents().catch(() => null)
    if (request.current !== mine) return
    const active = document.activeElement
    const section = active?.closest('[data-personal-agents], [data-connected-apps]')
    focusBeforeUpdate.current = section ? active : null
    setList(answer)
    setRefreshing(false)
  }, [])
  useEffect(() => {
    if (!visible) return
    void reload()
    return () => {
      request.current++
    }
  }, [visible, reload])
  const fallback = () =>
    group.current?.querySelector<HTMLButtonElement>('[data-agent-toggle]') ??
    group.current?.querySelector<HTMLButtonElement>('button:enabled') ??
    group.current
  const access = agentEditAccess(billing, {
    state: refreshing || list === undefined ? 'loading' : list === null ? 'failed' : 'ok',
    retry: reload,
  })
  const missingAgent = action && 'agent' in action && !agentIds.includes(action.agent.id)
  const editAccess: AgentAccess =
    list && (!list.eligible || missingAgent) ? { state: 'unavailable' } : access
  const editor = { access: editAccess, reload, onClose: () => setAction(undefined) }
  useFocusWhenGone(list === null || access.state === 'failed', fallback)
  useLayoutEffect(() => {
    const before = focusBeforeUpdate.current
    focusBeforeUpdate.current = null
    if (!before || (before.isConnected && !before.matches(':disabled'))) return
    const active = document.activeElement
    if (active === document.body || active === before) restoreFocus(fallback())
  }, [list])
  const readOnly = access.state !== 'writable'
  const full = list && list.agents.length >= LIMITS.personalAgents.max
  const suffixes = nameSuffixes(list?.agents ?? [])

  const personalAgents = (
    <SettingsGroup legend={t('personalAgents')} data-personal-agents="">
      <div ref={group} tabIndex={-1} className="space-y-3 text-sm text-text-2">
        {list === undefined ? (
          <p role="status">{t('agentsLoading')}</p>
        ) : list === null ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
            {t('agentsFailed')}
            <Button type="button" size="sm" onClick={reload}>
              {t('retry')}
            </Button>
          </div>
        ) : !list.eligible ? (
          <p>{t('eligible')}</p>
        ) : (
          <>
            <p>{t('includedAgents', { limit: LIMITS.personalAgents.max })}</p>
            {list.agents.length > 0 && (
              <p>
                {t('manageAgent')}
                {!readOnly && ` ${t('pickPicture')}`}
              </p>
            )}
            {access.state === 'readOnly' && <p>{t('stillRevoke')}</p>}
            <AccessNotice access={access} />
            {list.agents.map((agent) => (
              <AgentRow
                key={agent.id}
                agent={{ ...agent, label: agent.name + (suffixes.get(agent.id) ?? '') }}
                readOnly={readOnly}
                open={setAction}
                pictureOpen={action?.kind === 'picture' && action.agent.id === agent.id}
                fallback={fallback}
              />
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                disabled={!!full}
                aria-disabled={readOnly || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-55"
                onClick={() => !readOnly && setAction({ kind: 'add' })}
              >
                <Icon name="plus" size={16} />
                {t('addAgent')}
              </Button>
              {full && <span>{t('retireFirst')}</span>}
            </div>
          </>
        )}
      </div>
      {action &&
        (action.kind === 'picture' ? (
          <AgentPictureDialog {...action} {...editor} />
        ) : (
          <AgentDialog action={action} {...editor} fallback={fallback} />
        ))}
    </SettingsGroup>
  )
  return (
    <>
      {personalAgents}
      {list !== undefined && <ConnectedApps excludeAgentIds={agentIds} />}
    </>
  )
}

function AccessNotice({ access }: { access: AgentAccess }) {
  const t = useText('access')
  if (access.state === 'loading') return <p role="status">{t('checkingAccess')}</p>
  if (access.state !== 'failed') return null
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
      {t('accessFailed')}
      <Button type="button" size="sm" onClick={access.retry}>
        {t('retry')}
      </Button>
    </div>
  )
}

function AgentRow({
  agent,
  readOnly,
  open,
  pictureOpen,
  fallback,
}: {
  agent: Agent
  readOnly: boolean
  open: (action: Action) => void
  pictureOpen: boolean
  fallback: () => HTMLElement | null
}) {
  const t = useText('access')
  const [expanded, setExpanded] = useState(false)
  const full = agent.keys.filter((key) => !key.signInChanged).length >= LIMITS.personalAgentKeys.max
  return (
    <fieldset
      data-personal-agent={agent.id}
      aria-label={agent.label}
      className="min-w-0 rounded-md border border-border bg-surface-1 p-2 text-text-1"
    >
      <div className="flex items-center gap-1">
        <AgentPictureButton
          agent={{ ...agent, ...P.agentPicture(agent.id) }}
          readOnly={readOnly}
          open={pictureOpen}
          onOpen={(edit) => open({ kind: 'picture', ...edit })}
          fallback={() =>
            focusAround(
              'data-personal-agent',
              agent.id,
              (row) => row.querySelector<HTMLElement>('[data-avatar-pick], [data-agent-toggle]'),
              fallback,
            )()
          }
        />
        <Button
          type="button"
          variant="ghost"
          data-agent-toggle=""
          aria-expanded={expanded}
          className="h-auto! min-h-9 min-w-0 flex-1 justify-between whitespace-normal py-1 text-left text-base font-semibold has-[>svg]:px-1 [[data-phone]_&]:min-h-11"
          onClick={() => setExpanded(!expanded)}
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">{agent.label}</span>
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={16} color="var(--text-2)" />
        </Button>
      </div>
      {expanded && (
        <div className="pt-2">
          <div className="mb-2 flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-disabled={readOnly || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-55"
              onClick={() => !readOnly && open({ kind: 'rename', agent })}
            >
              {t('rename')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-danger"
              onClick={() => open({ kind: 'retire', agent })}
            >
              {t('retire')}
            </Button>
          </div>
          <ConnectedApps agent={agent} />
          <SettingsGroup
            legend={
              <span className="flex flex-wrap items-center justify-between gap-2">
                {t('manualKeys')}
                <Button
                  type="button"
                  size="sm"
                  disabled={full}
                  aria-disabled={readOnly || undefined}
                  className="aria-disabled:cursor-not-allowed aria-disabled:opacity-55"
                  onClick={() => !readOnly && open({ kind: 'key', agent })}
                >
                  {t('newKey')}
                </Button>
              </span>
            }
            className="mt-4"
          >
            <p className="text-text-2">{t('keyUsage')}</p>
            {full && <p className="mt-2 text-text-2">{limitSentence(LIMITS.personalAgentKeys)}</p>}
            {agent.keys.length > 0 && (
              <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto">
                {agent.keys.map((key) => (
                  <li key={key.id} className="flex items-center gap-2">
                    <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <div>{key.name}</div>
                      {key.signInChanged && (
                        <div className="text-xs text-danger">{t('keySignIn')}</div>
                      )}
                      <div className="font-mono text-xs text-text-2">{key.prefix}</div>
                    </div>
                    {!key.signInChanged && (
                      <Button
                        type="button"
                        variant="ghost"
                        className="shrink-0"
                        aria-label={t('revokeNamed', { name: key.name })}
                        onClick={() => open({ kind: 'revoke', agent, key })}
                      >
                        {t('revoke')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </SettingsGroup>
        </div>
      )}
    </fieldset>
  )
}

function AgentDialog({
  action,
  access,
  reload,
  onClose,
  fallback,
}: {
  action: Exclude<Action, { kind: 'picture' }>
  access: AgentAccess
  reload: () => Promise<void>
  onClose: () => void
  fallback: () => HTMLElement | null
}) {
  const t = useText('access')
  const dialogs = {
    add: { title: t('addAgent'), submit: t('addAgent') },
    rename: { title: t('renameAgent'), submit: t('save') },
    key: { title: t('newKey'), submit: t('createKey') },
    retire: { title: t('retireTitle'), submit: t('retireAgent') },
  }

  const { kind } = action
  const readOnly = access.state !== 'writable'
  const original = kind === 'rename' ? action.agent.name : ''
  const [draft, setDraft] = useState(original)
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ reason: unknown } | null>(null)
  const [opener] = useState(() => document.activeElement)
  const focusAfterClose = () =>
    opener instanceof HTMLButtonElement && opener.isConnected && !opener.disabled
      ? opener
      : fallback()
  const fresh = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const active = document.activeElement
    if (!active || active === document.body || active.matches(':disabled')) input.current?.focus()
  }, [access.state, busy])
  useEffect(() => {
    if (secret) fresh.current?.querySelector('button')?.focus()
  }, [secret])
  if (kind === 'revoke') {
    return (
      <RevokeWindow
        name={action.key.name}
        kind="agent_keys"
        prefix={action.key.prefix}
        message={t('keyWarning', { agent: action.agent.label })}
        revoke={async () => {
          await P.revokePersonalAgentKey(action.agent.id, action.key.id)
          await reload()
          return true
        }}
        onClose={onClose}
        focusAfterClose={focusAfterClose}
      />
    )
  }
  const danger = kind === 'retire'
  const key = kind === 'key'
  const label = key ? t('keyName') : t('agentName')
  const limit = key ? LIMITS.keyName : LIMITS.personName
  const name = key ? draft.trim() : cleanName(draft)
  const canSubmit =
    !busy && (danger || (!readOnly && !!name && name !== original && !overLimit(limit, name)))
  const submit = async () => {
    if (!canSubmit) return
    setBusy(true)
    setError(null)
    try {
      switch (kind) {
        case 'add':
          await P.createPersonalAgent(name)
          break
        case 'rename':
          await P.renamePersonalAgent(action.agent.id, name)
          break
        case 'key':
          setSecret(await P.createPersonalAgentKey(action.agent.id, name))
          void reload()
          return
        case 'retire':
          await P.retirePersonalAgent(action.agent.id)
          break
      }
      await reload()
      onClose()
    } catch (e) {
      setError({ reason: e })
    } finally {
      setBusy(false)
    }
  }
  if (secret) {
    return (
      <ModalShell
        icon="zap"
        title={t('keyCreated')}
        keepOnOutsideClick
        onClose={onClose}
        focusAfterClose={focusAfterClose}
        footer={
          <Button type="button" variant="primary" className="ml-auto" onClick={onClose}>
            {t('done')}
          </Button>
        }
      >
        <div ref={fresh} className="rounded-md border border-primary bg-primary-soft p-5">
          <p className="mb-1 text-sm">{t('copyKeyNow')}</p>
          <CopyValue label={t('copyKey')} value={secret} data-fresh-key="" />
        </div>
      </ModalShell>
    )
  }
  return (
    <ModalShell
      icon={danger ? 'blocked' : 'zap'}
      title={dialogs[kind].title}
      danger={danger}
      onClose={onClose}
      focusAfterClose={focusAfterClose}
      busy={busy}
      unsent={[!danger && name !== original && t(key ? 'draftKey' : 'draftAgent')]}
      onSubmit={submit}
      canSubmit={canSubmit}
      submitLabel={busy ? t('saving') : dialogs[kind].submit}
    >
      <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
        {kind === 'retire' ? (
          <p>
            {t('retireEffect', { agent: action.agent.label })} {t('subscriptionsEnd')}{' '}
            {t('retireHistory')}
          </p>
        ) : (
          <>
            {kind === 'key' && <p>{t('actAs', { agent: action.agent.label })}</p>}
            {kind === 'rename' && action.agent.label !== original && <p>{action.agent.label}</p>}
            <MField label={label}>
              <LimitedInput
                ref={input}
                aria-label={label}
                value={draft}
                limit={limit}
                clean={key ? undefined : cleanName}
                readOnly={busy}
                placeholder={key ? t('exampleKey') : t('exampleAgent')}
                onChange={(e) => {
                  setDraft(e.target.value)
                  setError(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229)
                    void submit()
                }}
                className="h-control w-full bg-surface-1 font-sans text-base"
              />
            </MField>
            {access.state === 'readOnly' && <p>{t('paused')}</p>}
            {access.state === 'unavailable' && <p role="alert">{t('cannotChange')}</p>}
            {!busy && <AccessNotice access={access} />}
          </>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {P.refusalSentence(error.reason)}
          </p>
        )}
      </div>
    </ModalShell>
  )
}
