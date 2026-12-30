/* Settings → Organization → Users, the home organization's people, agents
   and guests, read from the server a page at a time, with their roles,
   hours and an agent's keys, and the form that adds a person or an agent.

   The list is people.settingsPage, 25 records a page across the people and
   agents and then the guests, in name order, with a search over names and
   addresses on the server and Previous and Next (lib/pagedList.ts
   usePagedPages). A row shows the store's profile while the store holds
   it, so this session's writes show at once, else the answer's values, and
   every write sends what the row showed (UserControls.tsx ShownPerson,
   store/planner.ts PersonShown) with its `expected` from it, whether or
   not the store holds the person, so no control waits for the store. Each
   row's face is P.person's, its picture editor included, and the page
   names the people of its rows and kept rows (usePeople). A removal
   hides its row while it is on its way and after the server accepted it,
   and a refused one shows it again. The last-admin lock follows the
   server's count of active admins, never the rows on screen. An agent's key line and its key panel read tokens.agentKeys
   once, for the agents on screen, and again after a key write and when
   the tab shows again, never as a subscription, and a key line says
   Checking keys… while its read waits. A row whose name, address or hours
   are being typed or wait for the server's answer to their save, an agent
   whose key panel or picture picker is open and a person added on this visit stay on screen
   through a search or a page move. Such a kept row shows the row it last
   showed with, a page's answer or what the add sent, with the values the
   server accepted for it since laid over, as no paint or read brings them,
   so its next write sends what it shows.
   Leaving the page drops every answer; the page remembers only its search
   and page starts (usersKept). */
import type { FunctionReturnType } from 'convex/server'
import { ConvexError } from 'convex/values'
import React, { useEffect as useEffectS, useRef as useRefS, useState as useStateS } from 'react'
import { InviteMethod, InviteMethodError } from '@/components/InviteMethod'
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
import { NativeSelect } from '@/components/ui/native-select'
import { HoverTooltip } from '@/components/ui/tooltip'
import { useCurrentLocale, useText } from '@/i18n/text'
import { readOnlyRefusal } from '@/lib/billingDisplay'
import { useClosingWords } from '@/lib/closingWords'
import { convex } from '@/lib/convex'
import { restoreFocus } from '@/lib/focusVisibility'
import { personalMethod, useInviteDomains } from '@/lib/inviteMethods'
import { ORG_ROLE_LABELS } from '@/lib/orgRoles'
import { cn } from '@/lib/utils'
import { useWorkSignIn, type WorkMethod } from '@/lib/workSignIn'
import { api } from '../../../convex/_generated/api'
import { asciiEmail, emailRefusal } from '../../../convex/lib/email'
import type { Refusal } from '../../../convex/lib/functions'
import { LIMITS } from '../../../convex/lib/limits'
import type { SignInMethod } from '../../../convex/lib/signInPolicy'
import { CopyValue } from '../../components/CopyValue'
import { FilterSearch } from '../../components/FilterSearch'
import { LimitedInput } from '../../components/LimitedField'
import { PageFold } from '../../components/pageFold'
import { pagesState, useMoveFocus } from '../../components/pageMoves'
import { Avatar, Icon, Seg } from '../../components/qivo'
import { FieldHint, PageTitle, SettingsGroup, SettingsSection } from '../../components/settingsPage'
import { usePeople } from '../../components/usePeople'
import { organizationKeyRevoke } from '../../lib/apiAccess'
import { type Contact, pasteIntoEmail, pasteIntoName } from '../../lib/contactPaste'
import { DEMO_MODE } from '../../lib/demoMode'
import { cleanName, limitSentence, overLimit, wholeIn } from '../../lib/fieldLimits'
import { focusAround, useFocusWhenGone } from '../../lib/focusWhenGone'
import { type InviteReads, InviteRows, useInviteDeliveries } from '../../lib/inviteDeliveries'
import { isSubmitEnter } from '../../lib/isSubmitEnter'
import { holdUnsaved, useUnsaved } from '../../lib/leaveGuard'
import { nameList } from '../../lib/nameList'
import { pageEnd, usePagedPages, useSettledSearch } from '../../lib/pagedList'
import { useUpdateBlocker } from '../../lib/updateSafety'
import { useConfirmArm } from '../../lib/useConfirmArm'
import { useViewVisibility } from '../../lib/viewVisibility'
import type {
  AddedPerson,
  AgentKeysRow,
  NewUserInput,
  PeoplePageAnswer,
  SettingsPersonRow,
  UserVM,
} from '../../store/planner'
import { P, personShownOf } from '../../store/planner'
import { AgentPictureButton, AgentPictureDialog, type PictureEdit } from './AgentPicture'
import { BackLink, DemoCapabilityNotice } from './controls'
import { AvatarPicker } from './ProfileControls'
import { RevokeWindow } from './RevokeWindow'
import { type ChosenTeam, TeamsSelect } from './TeamsSelect'
import {
  type AddressChange,
  InviteLabel,
  PLANNABLE_HOURS_HINT,
  PlannableHoursInput,
  ProjectRightCell,
  ProjectRightHeader,
  type ShownPerson,
  UserEmail,
  UserName,
  UserRoleSelect,
  WAITING,
} from './UserControls'
import { useAccessFocus } from './useAccessFocus'
import { agentEditAccess, useAgentAccess } from './useAgentAccess'
import {
  type InviteDomains,
  invitationAccessChanged,
  sameRecipient,
  useInvitationCheck,
} from './useInvitationCheck'
import type { PersonSettingsRead } from './usePersonSettings'

/* How long typing pauses before the Add row says why an address is refused. */
const EMAIL_NOTE_DELAY_MS = 500
const USER_LIST_AVATAR_SIZE = 40

const agentKeyFingerprint = (stored: string) =>
  stored.includes('...') || stored.includes('…') ? stored : `${stored}…`

type PageReady = Extract<PeoplePageAnswer, { state: 'ready' }>

/* ------------------------------------------------------------- the rows */

/** The store's profile of `id` in the home organization, or undefined,
    which a row paints over the answer so this session's writes show at
    once. The store holds only the signed-in person's own seats, so for
    anyone else a row shows the page's answer. */
const held = (id: string): UserVM | undefined => {
  const user = P.user(id)
  return user && user.org === P.homeOrg ? user : undefined
}

/** `answer` as the row shows it and its writes send it. */
const shownOf = (answer: SettingsPersonRow): ShownPerson => ({
  id: answer.id,
  orgId: P.homeOrg,
  name: answer.name,
  orgRole: answer.org_role,
  active: answer.active,
  isAgent: answer.kind === 'agent',
  email: answer.email,
  signInMethod: answer.pending ? personalMethod(answer) : undefined,
  pending: answer.pending,
  plannableHours: answer.plannable_hours,
  canCreateProjects: answer.can_create_projects,
})

/** Person `id` as the row shows them: the store's profile while it holds
    them, else the answer, or null with neither. */
const rowShown = (id: string, answer: SettingsPersonRow | null): ShownPerson | null => {
  const vm = held(id)
  return vm ? { id, ...personShownOf(vm) } : answer ? shownOf(answer) : null
}

/** A row's face, P.person's, with the picture editor for an admin. In a
    div, so the row's name block stays its second div, as the phone layout
    reads it. */
function RowFace({ id, pictures }: { id: string; pictures?: RowContext['pictures'] }) {
  const person = P.person(id, P.homeOrg) ?? { state: 'loading', id }
  const agent =
    person.state === 'ok' && person.kind === 'agent' && !person.personalOwnerId
      ? P.agentPicture(id)
      : undefined
  return (
    <div className="flex shrink-0">
      {pictures && agent && person.state === 'ok' ? (
        <AgentPictureButton
          agent={{ ...agent, label: person.name, initials: person.initials }}
          readOnly={pictures.readOnly}
          open={pictures.open === id}
          onOpen={pictures.edit}
          fallback={() => pictures.focus(id)}
        >
          <Avatar id={id} size={USER_LIST_AVATAR_SIZE} />
        </AgentPictureButton>
      ) : (
        <AvatarPicker person={person} size={USER_LIST_AVATAR_SIZE} />
      )}
    </div>
  )
}

/** The note a kept row carries, for a person added on this visit or a
    row the page on screen does not hold. */
type KeptNote = 'added' | 'notOnPage'

/** An agent's key line state, from the page's one-shot key reads. */
type KeyLine = AgentKeysRow | 'failed' | 'gone' | undefined

/** The words of an agent's key line (`data-agent-keyline`). "no key" only
    from an answer that holds every key of the agent. */
function KeyLineText({ line }: { line: KeyLine }) {
  const t = useText('people')
  if (DEMO_MODE) return t('noKey')
  if (line === undefined) return t('checkingKeys')
  if (line === 'failed' || line === 'gone') return t('checkKeysFailed')
  const active = line.keys.filter((k) => !k.revokedAt)
  const shown = active[0]
  if (!shown) return line.more ? t('noActiveKey') : t('noKey')
  const count = active.length - 1
  const prefix = agentKeyFingerprint(shown.prefix)
  if (count > 0) return t(line.more ? 'atLeastKeys' : 'moreKeys', { prefix, count })
  return line.more ? t('maybeMoreKeys', { prefix }) : prefix
}

/* One agent's keys, opened from its row. A key is the agent's login, so this
   is the closest thing the app has to a password field, and the secret is
   shown exactly once, at creation, because only its SHA-256 and safe display
   fingerprint are stored. The panel reads the agent's keys once when it
   opens, again after each of its writes (P.agentKeys), which it tells the
   page so the key lines read again too, and again when the tab shows
   again (`shownAt`), as the page's key lines do. A read keeps the typed
   name and a fresh secret. */
function AgentKeyPanel({
  agent,
  shownAt,
  onKeysChanged,
}: {
  agent: Pick<UserVM, 'id' | 'name' | 'active'>
  /** when the tab or window last showed (lib/viewVisibility.ts) */
  shownAt: number
  onKeysChanged: () => void
}) {
  const t = useText('people')
  const [name, setName] = useStateS('')
  const [fresh, setFresh] = useStateS<{ secret: string } | null>(null)
  const [busy, setBusy] = useStateS(false)
  const [read, setRead] = useStateS<
    { state: 'loading' } | { state: 'failed' } | { state: 'ok'; row: AgentKeysRow | null }
  >({ state: 'loading' })
  const [attempt, setAttempt] = useStateS(0)
  const confirm = useConfirmArm<string>()
  const [revoking, setRevoking] = useStateS<AgentKeysRow['keys'][number] | null>(null)
  const panelId = React.useId()
  const revokeId = (id: string) => `${panelId}-revoke-${id}`
  const nameField = useRefS<HTMLInputElement>(null)
  useUpdateBlocker(!!name || !!fresh || busy)
  useUnsaved(!!name.trim(), 'name')
  useEffectS(() => {
    let live = true
    setRead({ state: 'loading' })
    void P.agentKeys(P.homeOrg, [agent.id]).then((answer) => {
      if (!live) return
      if (!answer) {
        setRead({ state: 'failed' })
        return
      }
      const row = answer.agents.find((a) => a.agent_id === agent.id) ?? null
      setRead({ state: 'ok', row })
      setRevoking((current) =>
        current && row?.keys.some((k) => k.id === current.id && !k.revokedAt) ? current : null,
      )
    })
    return () => {
      live = false
    }
  }, [agent.id, attempt, shownAt])
  const reload = () => {
    setAttempt((n) => n + 1)
    onKeysChanged()
  }
  const gone = read.state === 'ok' && read.row === null
  const mine = read.state === 'ok' ? (read.row?.keys ?? []) : []
  const mint = async () => {
    // a paused create keeps the typed name and says why
    if (busy || gone || overLimit(LIMITS.keyName, name) || P.refusePausedEdit()) return
    setBusy(true)
    const res = await P.createAgentKey(agent.id, name.trim() || 'Key')
    setBusy(false)
    if (!res) {
      window.showToast?.(t('createKeyFailed'), 'error')
      return
    }
    setFresh({ secret: res.secret })
    setName('')
    reload()
  }
  const note = 'text-sm text-text-2 italic'
  return (
    <div
      data-agent-keys={agent.id}
      data-agent-keys-state={read.state}
      className="[margin:0_0_6px_38px] [padding:8px] [border-radius:var(--r-md)] [border:1px_solid_var(--border)] [background:var(--surface-2)]"
    >
      {fresh && (
        <div className="[margin-bottom:8px] [border:1px_solid_var(--primary)] [border-radius:var(--r-md)] [padding:20px] [background:var(--accent-soft)]">
          <div className="[font-size:var(--fs-sm)] [color:var(--text-2)] [margin-bottom:8px]">
            {t('copyNow')}
          </div>
          <div className="flex items-center gap-2">
            {/* on a phone, mobile-settings.css gives [data-fresh-key] its own row */}
            <div data-fresh-key className="min-w-0 flex-1">
              <CopyValue value={fresh.secret} label={t('copyKey')} />
            </div>
            <Button
              type="button"
              variant="ghost"
              data-credential-done
              onClick={() => setFresh(null)}
            >
              {t('done')}
            </Button>
          </div>
        </div>
      )}
      <div className="[display:flex] [flex-direction:column] [gap:8px] mb-6">
        {read.state === 'loading' && (
          <div className={note} role="status">
            {t('loadingKeys')}
          </div>
        )}
        {read.state === 'failed' && (
          <div role="alert" className="flex items-center gap-2 text-sm text-danger">
            {t('loadKeysFailed')}
            <Button
              type="button"
              variant="ghost"
              className="h-control-sm text-sm"
              data-agent-keys-retry
              onClick={() => setAttempt((n) => n + 1)}
            >
              {t('retry')}
            </Button>
          </div>
        )}
        {gone && <div className={note}>{t('agentGone')}</div>}
        {read.state === 'ok' && !gone && mine.length === 0 && (
          <div className={note}>{t('noKeys')}</div>
        )}
        {mine.map((k) => {
          const prefix = agentKeyFingerprint(k.prefix)
          const created = P.fmtDate(new Date(k.createdAt))
          const arm = !!k.revokedAt && confirm.armed === k.id
          const action = k.revokedAt
            ? arm
              ? t('confirmDeleteKey')
              : t('deleteRevokedKey')
            : t('revokeKey', { name: k.name })
          return (
            <div
              key={k.id}
              data-agent-key
              style={{ opacity: k.revokedAt ? 0.55 : 1 }}
              className="[display:flex] [align-items:center] [gap:8px]"
            >
              <Icon name="zap" size={16} color="var(--text-2)" />
              <div className="[flex:1] [min-width:0]">
                <div className="[font-size:var(--fs-sm)] [font-weight:600] [overflow-wrap:anywhere]">
                  {k.name}
                  {k.revokedAt && (
                    <span
                      data-credential-revoked
                      className="[margin-left:6px] [font-size:var(--fs-xs)] [font-weight:700] [color:var(--danger)]"
                    >
                      {t('revoked')}
                    </span>
                  )}
                </div>
                <div className="[font-size:var(--fs-xs)] [color:var(--text-2)] !font-mono [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]">
                  {k.lastUsedAt
                    ? t('keyDates', { prefix, created, used: P.fmtDate(new Date(k.lastUsedAt)) })
                    : t('keyNeverUsed', { prefix, created })}
                </div>
              </div>
              <Button
                id={k.revokedAt ? undefined : revokeId(k.id)}
                type="button"
                variant="ghost"
                size={k.revokedAt ? (arm ? 'sm' : 'icon-sm') : 'default'}
                className={cn('shrink-0', arm && 'text-danger')}
                aria-label={action}
                data-credential-action={k.revokedAt ? (arm ? 'confirm' : 'delete') : 'revoke'}
                title={k.revokedAt ? action : undefined}
                onClick={() => {
                  if (!k.revokedAt) {
                    confirm.disarm()
                    setRevoking(k)
                    return
                  }
                  confirm.press(k.id, async () => {
                    if (await P.deleteAgentKey(k.id)) window.showToast?.(t('keyDeleted'))
                    else window.showToast?.(t('actionFailed'), 'error')
                    reload()
                  })
                }}
              >
                {k.revokedAt ? <Icon name="trash" size={16} /> : t('revoke')}
                {arm && t('confirmDelete')}
              </Button>
            </div>
          )
        })}
        {read.state === 'ok' && read.row?.more && (
          <div data-agent-keys-more className="text-xs text-text-2">
            {t('newestKeys')}
          </div>
        )}
      </div>
      <div className="[display:flex] [gap:8px] [align-items:center]">
        <LimitedInput
          ref={nameField}
          data-agent-key-name
          limit={LIMITS.keyName}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('keyName')}
          onKeyDown={(e) => {
            if (isSubmitEnter(e)) mint()
          }}
          wrapperClassName="[flex:1]"
          className="h-control w-full bg-surface-1 px-2.5 text-base font-sans [font-size:var(--fs-sm)]"
        />
        <Button
          type="button"
          data-new-agent-key={agent.id}
          disabled={busy || gone || overLimit(LIMITS.keyName, name)}
          onClick={mint}
        >
          <Icon name="plus" size={16} />
          {t('newKey')}
        </Button>
      </div>
      {revoking && (
        <RevokeWindow
          name={revoking.name}
          kind="agent_keys"
          prefix={agentKeyFingerprint(revoking.prefix)}
          message={organizationKeyRevoke(agent.name, agent.active)}
          revoke={() => P.revokeAgentKey(revoking.id)}
          focusAfterClose={() =>
            document.getElementById(revokeId(revoking.id)) ?? nameField.current
          }
          onClose={(attempted) => {
            setRevoking((current) => (current === revoking ? null : current))
            if (attempted) {
              setRead({ state: 'loading' })
              reload()
            }
          }}
        />
      )}
    </div>
  )
}

/** What the page tells a row, and what a row tells the page. */
type RowContext = {
  domains: InviteDomains
  pictures: {
    open?: string
    edit: (edit: PictureEdit) => void
    readOnly: boolean
    focus: (id: string) => HTMLElement | null
  }
  /** the organization's active admins as the server counted them, or
      null while no current answer holds the count, which locks */
  admins: number | null
  rightColumn: boolean
  confirm: ReturnType<typeof useConfirmArm<string>>
  keyLine: (id: string) => KeyLine
  /** when the tab last showed, after which an open key panel reads its
      keys again, as the key lines do */
  shownAt: number
  openKeys: string | null
  setOpenKeys: (id: string | null) => void
  onKeysChanged: () => void
  onUnsaved: (field: string) => (id: string, unsaved: boolean) => void
  addressHeld: (id: string) => boolean
  /** Hides person `id`'s row while their removal `removal` is on its way
      and once the server accepted it, then runs `done`; a refused one
      shows the row again. */
  onRemove: (id: string, removal: Promise<boolean>, focusSearch: boolean, done: () => void) => void
  /** Keeps `fields`, the values the server accepted for person `id`, for
      the row a kept row shows (UserControls.tsx OnAccepted). */
  learn: (id: string, fields: Partial<SettingsPersonRow>) => void
}

type MethodChange = {
  method: SignInMethod
  expected: SignInMethod
  email: string
  user: ShownPerson
  address?: AddressChange & {
    required?: WorkMethod
    destination?: WorkMethod
    pickMethod: boolean
    transfer: boolean
  }
}

function TransferDetails({ from, to }: { from: string; to: string }) {
  const t = useText('people')
  const parts = t('transferDetails', { from: '\uE000', to: '\uE001' }).split(/([\uE000\uE001])/)
  return parts.map((part) => {
    if (part === '\uE000')
      return (
        <bdi key="from" className="font-semibold">
          {from || t('invitationFallback')}
        </bdi>
      )
    if (part === '\uE001')
      return (
        <bdi key="to" className="font-semibold">
          {to}
        </bdi>
      )
    return part
  })
}

function PersonSignIn({
  user,
  answer,
  waiting,
  ctx,
  addressCheck,
}: {
  user: ShownPerson
  answer: SettingsPersonRow | null
  waiting: boolean
  ctx: RowContext
  addressCheck?: ReturnType<typeof useInvitationCheck>
}) {
  const t = useText('people')
  const start = useWorkSignIn()
  const [change, setChange] = useStateS<MethodChange>()
  const [saving, setSaving] = useStateS(false)
  const [error, setError] = useStateS<Refusal | { key: 'saveMethodFailed' | 'startFailed' }>()
  const methodId = React.useId()
  const current = user.pending ? user.signInMethod : answer?.sign_in_method
  const email = user.email ?? answer?.email ?? ''
  const required = ctx.domains.required(email)
  const addressHeld = ctx.addressHeld(user.id)
  const methodDisabled = waiting || saving || addressHeld || !ctx.domains.ready
  const focus = useAccessFocus(methodDisabled || !!required)
  const invitation = useInvitationCheck(user, ctx.domains)
  const self = user.id === P.CURRENT_USER
  const stale =
    change &&
    (current !== change.expected ||
      email !== change.email ||
      user.pending !== change.user.pending ||
      (change.user.pending && invitationAccessChanged(change.user, user)) ||
      required !== change.address?.required ||
      (change.address && ctx.domains.required(change.address.email) !== change.address.destination))
  const blocked = !change
    ? null
    : waiting || !ctx.domains.ready
      ? t('waitSignIn')
      : stale
        ? change.user.pending
          ? t('invitationChanged')
          : t('methodChanged')
        : self && change.method !== 'any' && !start
          ? t('verifyEmail')
          : P.cannotSaveText()
  useUpdateBlocker(!!change)
  const cancel = useRefS<HTMLButtonElement>(null)
  useFocusWhenGone(!blocked || saving, () => cancel.current)
  const shown = useClosingWords(!!change, {
    change,
    saving,
    error:
      blocked ||
      (error && ('key' in error ? t(error.key) : (readOnlyRefusal(error) ?? error.message))),
  })
  const question = shown.change
  const transfer = question?.address?.transfer

  function beforeSave(address: AddressChange) {
    if (!current) {
      window.showToast?.(t('waitAndRetry'), 'error')
      return
    }
    const method = current === 'any' ? required : current
    const destination = ctx.domains.required(address.email)
    const pickMethod = !!method && !destination
    if (!pickMethod && address.access === null) return address.save()
    setError(undefined)
    setChange({
      method: destination ?? method ?? current,
      expected: current,
      email,
      user,
      address: { ...address, required, destination, pickMethod, transfer: !pickMethod },
    })
  }

  const emailField = addressCheck && user.orgRole !== 'guest' && (
    <UserEmail
      user={user}
      domains={ctx.domains}
      invitation={addressCheck}
      waiting={waiting}
      beforeSave={beforeSave}
      onUnsaved={ctx.onUnsaved('email')}
      onAccepted={(fields) => ctx.learn(user.id, fields)}
    />
  )
  if (!current || DEMO_MODE || !P.isAdmin()) return emailField

  function choose(method: SignInMethod) {
    if (!current || method === current || required || methodDisabled) return
    if (!invitation.current()) return
    if (!user.pending || method === 'any') {
      setError(undefined)
      setChange({ method, expected: current, email, user })
      return
    }
    updateInvitation(method)
  }

  function updateInvitation(method: SignInMethod) {
    setSaving(true)
    const sent = P.updateUser(
      user.id,
      { signInMethod: method },
      {
        accepted: () =>
          ctx.learn(user.id, {
            sign_in_method: method,
            sign_in_locked: undefined,
            sign_in_fallback: undefined,
          }),
        onSettled: () => {
          setSaving(false)
          setChange(undefined)
        },
      },
      user,
      ctx.domains.required,
    )
    if (!sent) setSaving(false)
  }

  async function save() {
    if (!change || saving || blocked || P.refusePausedEdit()) return
    const { method, expected, address } = change
    if (address) {
      if (address.access !== null && !address.transfer) {
        setChange({ ...change, address: { ...address, transfer: true } })
        restoreFocus(cancel.current)
        return
      }
      address.save(
        address.pickMethod ? { method, expected: address.required ?? expected } : undefined,
        address.access ?? undefined,
      )
      setChange(undefined)
      return
    }
    if (change.user.pending) return updateInvitation(method)
    setSaving(true)
    setError(undefined)
    let result: FunctionReturnType<typeof api.signIn.setIndividual>
    const release = holdUnsaved()
    try {
      result = await convex.mutation(api.signIn.setIndividual, {
        org_id: user.orgId,
        profile_id: user.id,
        method,
        expected,
      })
    } catch (cause) {
      const data = cause instanceof ConvexError ? cause.data : null
      setError(typeof data?.message === 'string' ? data : { key: 'saveMethodFailed' })
      return
    } finally {
      release()
      setSaving(false)
    }
    if (result === null) {
      ctx.learn(user.id, { sign_in_method: method })
      window.showToast?.(t('methodUpdated'))
    } else if (self && method !== 'any' && start) {
      start(method, result.ticket)
    } else {
      setError({ key: 'startFailed' })
      return
    }
    setChange(undefined)
  }

  const provider = question?.method === 'google' ? 'Google' : 'Microsoft'
  const recipient = question?.address?.email || question?.email || user.name
  const allowAny = question?.method === 'any'
  return (
    <>
      {emailField}
      <label
        htmlFor={methodId}
        {...focus}
        {...invitation.menu}
        className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-1.5 text-xs text-text-2"
      >
        {t('signInMethod')}
        <InviteMethod
          id={methodId}
          label={t('signInFor', { name: user.name })}
          value={required ?? current}
          locked={required && t('requiredByDomain')}
          disabled={methodDisabled}
          className="h-control-sm w-36 max-w-full"
          onChange={choose}
        />
      </label>
      {question && (
        <AlertDialog
          open={!!change}
          onOpenChange={(open) => {
            if (!open && !saving) {
              change?.address?.cancel()
              setChange(undefined)
            }
          }}
        >
          <AlertDialogContent
            className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]"
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              const field = question.address?.field ?? document.getElementById(methodId)
              const enabled = field?.isConnected && field.matches(':enabled')
              restoreFocus(enabled ? field : ctx.pictures.focus(user.id))
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                {transfer
                  ? t('transferQuestion')
                  : allowAny
                    ? t('allowAnyFor', { name: recipient })
                    : t('requireFor', { provider, name: recipient })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {transfer && question.address ? (
                  <TransferDetails from={question.email} to={question.address.email} />
                ) : question.user.pending ? (
                  <>
                    {question.user.active ? t('sendNewInvitation') : t('noInactiveInvitation')}{' '}
                    {allowAny
                      ? t('recipientPassword')
                      : question.method === 'google'
                        ? t('recipientGoogle')
                        : t('recipientMicrosoft')}
                  </>
                ) : allowAny ? (
                  t('allowPassword')
                ) : (
                  <>
                    {self && (
                      <>{question.method === 'google' ? t('selfGoogle') : t('selfMicrosoft')} </>
                    )}
                    {t('invalidated')}
                  </>
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {question.address && !transfer && (
              <label htmlFor={`${methodId}-address`} className="grid gap-1.5 text-sm">
                {t('signInMethod')}
                <InviteMethod
                  id={`${methodId}-address`}
                  value={question.method}
                  disabled={!!blocked || shown.saving}
                  onChange={(method) => {
                    if (change && !blocked && !saving) setChange({ ...change, method })
                  }}
                />
              </label>
            )}
            {!shown.saving && shown.error && (
              <p role="alert" className="text-sm text-danger">
                {shown.error}
              </p>
            )}
            <AlertDialogFooter className="sm:flex-wrap">
              <AlertDialogCancel ref={cancel} disabled={shown.saving}>
                {t('cancel')}
              </AlertDialogCancel>
              <AlertDialogAction
                className="h-auto! min-h-control max-w-full whitespace-normal!"
                disabled={!!blocked && !shown.saving}
                aria-disabled={shown.saving || undefined}
                onClick={(event) => {
                  event.preventDefault()
                  void save()
                }}
              >
                {shown.saving
                  ? t('saving')
                  : transfer
                    ? t('transferAccess')
                    : allowAny
                      ? t('allowAny')
                      : self
                        ? t('signInWith', { provider })
                        : t('requireProvider', { provider })}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  )
}

function RemoveUserButton({
  user,
  ctx,
  blocked,
}: {
  user: ShownPerson
  ctx: RowContext
  blocked?: string
}) {
  const t = useText('people')
  const { id, pending, email, name } = user
  const guest = user.orgRole === 'guest'
  const { armed, disarm, press } = ctx.confirm
  const key = JSON.stringify([user.orgId, id, guest, pending, pending ? email : null])
  const previous = useRefS(key)
  React.useLayoutEffect(() => {
    if (armed === previous.current && (armed !== key || blocked)) disarm()
    previous.current = key
  }, [armed, blocked, disarm, key])
  const arm = armed === key && !blocked
  const label =
    blocked ??
    (guest
      ? arm
        ? t('confirmGuestRemoval')
        : t('removeGuest')
      : arm
        ? t('confirmRemoval')
        : t('removeUser'))
  return (
    <Button
      type="button"
      variant="ghost"
      size={arm ? 'sm' : 'icon-sm'}
      disabled={!!blocked}
      style={{ color: arm ? 'var(--danger)' : undefined, opacity: blocked ? 0.35 : 1 }}
      className="[flex-shrink:0]"
      aria-label={label}
      data-user-remove={arm ? 'confirm' : 'remove'}
      title={label}
      onClick={(event) => {
        if (blocked) return
        press(key, () => {
          const focusSearch = event.detail === 0 && document.activeElement === event.currentTarget
          ctx.onRemove(id, P.removeUser(id, user), focusSearch, () =>
            window.showToast?.(
              guest ? t('accessLost', { name: email || name }) : t('userRemoved', { name }),
            ),
          )
        })
      }}
    >
      <Icon name="trash" size={16} />
      {arm && t('confirmDelete')}
    </Button>
  )
}

/* One person or agent of the list, by id. While the store holds the
   profile, the row paints it and every control writes; otherwise it shows
   `answer` read-only and its controls wait (WAITING). `note` marks a kept
   row. `labelled` is the phone's user page, one row with a labelled
   project right; `forceWaiting` keeps the writes off there while its read
   is not current. The key panel renders inside the row, so a kept row
   that moves keeps the panel's fresh secret and typed name. */
function UserRow({
  id,
  answer,
  note,
  labelled = false,
  forceWaiting = false,
  pageRow = false,
  ctx,
}: {
  id: string
  answer: SettingsPersonRow | null
  note: KeptNote | null
  labelled?: boolean
  forceWaiting?: boolean
  pageRow?: boolean
  ctx: RowContext
}) {
  const t = useText('people')
  const u = rowShown(id, answer)
  const addressCheck = useInvitationCheck(u, ctx.domains)
  const [projectRight, setProjectRight] = useStateS<{ on: boolean; user: ShownPerson } | null>(null)
  if (!u) return null
  const access =
    projectRight && sameRecipient(projectRight.user, u)
      ? { ...u, canCreateProjects: projectRight.on }
      : u
  const sendingRight = (on: boolean) => {
    const sent = { on, user: u }
    setProjectRight(sent)
    return () => setProjectRight((latest) => (latest === sent ? null : latest))
  }
  const waiting = forceWaiting
  const isSelf = id === P.CURRENT_USER
  const lastAdmin = u.orgRole === 'admin' && u.active && (ctx.admins === null || ctx.admins <= 1)
  const removeBlocked = waiting
    ? t(WAITING)
    : isSelf
      ? t('cannotRemoveSelf')
      : lastAdmin
        ? t('addAdminFirst')
        : ctx.addressHeld(id)
          ? t('finishAddress')
          : undefined
  const open = ctx.openKeys === id
  const learn = (fields: Partial<SettingsPersonRow>) => ctx.learn(id, fields)
  const learnAccess = (fields: Partial<SettingsPersonRow>) => {
    if (fields.active === false) addressCheck.acceptedReduction('active')
    if (!fields.org_role && fields.can_create_projects === false)
      addressCheck.acceptedReduction('canCreateProjects')
    learn(fields)
  }
  return (
    <>
      <div
        data-user-row={id}
        {...(pageRow ? { 'data-users-page-row': '' } : {})}
        {...(note ? { 'data-user-kept': note === 'added' ? 'added' : 'kept' } : {})}
        style={{ opacity: u.active ? 1 : 0.62 }}
        className="[display:flex] [align-items:center] [gap:8px] [padding:8px] [border-radius:var(--r-md)] [border:1px_solid_var(--border)] [background:var(--surface-1)]"
      >
        <RowFace id={id} pictures={ctx.pictures} />
        <div className="[flex:1] [min-width:0]">
          <UserName
            user={u}
            isSelf={isSelf}
            waiting={waiting}
            onUnsaved={ctx.onUnsaved('name')}
            onAccepted={learn}
          />
          {/* an agent has no address to show or edit; what stands in its
              place is the thing it actually signs in with */}
          {u.isAgent ? (
            <div
              data-agent-keyline={id}
              className="[padding-left:6px] [font-size:var(--fs-xs)] [color:var(--text-2)] !font-mono [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]"
            >
              <KeyLineText line={ctx.keyLine(id)} />
            </div>
          ) : (
            <PersonSignIn
              key={id}
              user={u}
              answer={answer}
              waiting={waiting}
              ctx={ctx}
              addressCheck={addressCheck}
            />
          )}
          {note && (
            <div data-kept-note className="pl-1.5 text-xs text-text-2 italic">
              {t(note)}
            </div>
          )}
        </div>
        {/* Org admins may edit each person's planning capacity. */}
        <PlannableHoursInput
          user={u}
          canEdit={!waiting}
          waiting={waiting}
          onUnsaved={ctx.onUnsaved('hours')}
          onAccepted={learn}
        />
        {u.isAgent && !DEMO_MODE && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            style={{ background: open ? 'var(--accent-soft)' : undefined }}
            className="w-control-sm h-control-sm [flex-shrink:0]"
            aria-label={open ? t('hideKeys') : t('manageKeys')}
            data-agent-keys-toggle
            title={open ? t('hideKeys') : t('manageKeys')}
            onClick={() => ctx.setOpenKeys(open ? null : id)}
          >
            <Icon name="zap" size={16} />
          </Button>
        )}
        {ctx.rightColumn && (
          <ProjectRightCell
            user={access}
            sending={sendingRight}
            domains={ctx.domains}
            addressHeld={ctx.addressHeld(id)}
            labelled={labelled}
            waiting={waiting}
            onAccepted={learnAccess}
          />
        )}
        <UserRoleSelect
          user={access}
          domains={ctx.domains}
          addressHeld={ctx.addressHeld(id)}
          isSelf={isSelf}
          lastAdmin={lastAdmin}
          waiting={waiting}
          onAccepted={learnAccess}
        />
        <RemoveUserButton user={u} ctx={ctx} blocked={removeBlocked} />
      </div>
      {u.isAgent && !DEMO_MODE && open && (
        <AgentKeyPanel agent={u} shownAt={ctx.shownAt} onKeysChanged={ctx.onKeysChanged} />
      )}
    </>
  )
}

/* One guest of the list, by id, with the address, the invitation's state,
   the first projects the server listed and the hours, and a two-press
   Remove. Like UserRow, it paints the store's profile while the store
   holds it, else the answer, and writes with what it showed;
   `forceWaiting` keeps the writes off on the phone's user page while its
   read is not current. */
function GuestRow({
  id,
  answer,
  note,
  ctx,
  forceWaiting = false,
  pageRow = false,
}: {
  id: string
  answer: SettingsPersonRow | null
  note: KeptNote | null
  ctx: RowContext
  forceWaiting?: boolean
  pageRow?: boolean
}) {
  const t = useText('people')
  const locale = useCurrentLocale()
  const u = rowShown(id, answer)
  if (!u) return null
  const waiting = forceWaiting
  const projects = answer?.guest ?? null
  const projectNames = projects?.projects.map(({ level, name }) =>
    t(level === 'lead' ? 'projectLead' : level === 'viewer' ? 'projectViewer' : 'projectUser', {
      project: name,
    }),
  )
  const names = projectNames?.length ? nameList(projectNames, locale) : ''
  return (
    <div
      data-guest-row={u.email || id}
      data-user-row={id}
      {...(pageRow ? { 'data-users-page-row': '' } : {})}
      {...(note ? { 'data-user-kept': note === 'added' ? 'added' : 'kept' } : {})}
      className="[display:flex] [align-items:center] [gap:8px] [padding:8px] [border-radius:var(--r-md)] [border:1px_solid_var(--border)] [background:var(--surface-1)]"
    >
      <RowFace id={id} />
      <div className="[flex:1] [min-width:0]">
        {/* the address gives way to a long line, never the invitation's
            state and its Send invitation */}
        <div className="[display:flex] [align-items:baseline] [min-width:0] [font-size:var(--fs-base)] [font-weight:600] [white-space:nowrap]">
          <span className="[min-width:0] [overflow:hidden] [text-overflow:ellipsis]">
            {u.email || u.name}
          </span>
          {u.pending && (
            <InviteLabel user={u} waiting={waiting} className="[margin-left:6px] [flex-shrink:0]" />
          )}
        </div>
        <div
          data-guest-projects
          className="[font-size:var(--fs-xs)] [color:var(--text-2)] [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]"
        >
          {projects === null
            ? t('checkingProjects')
            : names
              ? projects.more
                ? t('moreProjects', { projects: names })
                : names
              : projects.more
                ? t('projectsNotListed')
                : t('noSharedProjects')}
        </div>
        <PersonSignIn key={id} user={u} answer={answer} waiting={waiting} ctx={ctx} />
        {note && (
          <div data-kept-note className="pl-0 text-xs text-text-2 italic">
            {t(note)}
          </div>
        )}
      </div>
      <PlannableHoursInput
        user={u}
        canEdit={!waiting}
        waiting={waiting}
        onUnsaved={ctx.onUnsaved('hours')}
        onAccepted={(fields) => ctx.learn(id, fields)}
      />
      <RemoveUserButton user={u} ctx={ctx} blocked={waiting ? t(WAITING) : undefined} />
    </div>
  )
}

/* A phone row of the list, a link to the person's page with the name,
   "Agent" or the address, and the role or Inactive. */
function PhoneRow({
  id,
  answer,
  note,
  setPage,
  pageRow,
}: {
  id: string
  answer: SettingsPersonRow | null
  note: KeptNote | null
  setPage: (page: string) => void
  pageRow: boolean
}) {
  const t = useText('people')
  const u = rowShown(id, answer)
  if (!u) return null
  return (
    <Button
      variant="unstyled"
      className="settings-mobile-menu-row"
      data-user-row={id}
      data-settings-open-user={id}
      {...(pageRow ? { 'data-users-page-row': '' } : {})}
      {...(note ? { 'data-user-kept': note === 'added' ? 'added' : 'kept' } : {})}
      aria-label={t('managePerson', { name: u.name })}
      onClick={() => setPage(`user:${id}`)}
    >
      <Avatar id={id} size={USER_LIST_AVATAR_SIZE} />
      <span className="settings-mobile-menu-copy">
        <span>
          {u.name}
          {id === P.CURRENT_USER ? ` ${t('you')}` : ''}
          {note ? ` · ${t(note)}` : ''}
        </span>
        <span>
          {u.isAgent ? t('agent') : u.email || t('noEmail')} ·{' '}
          {u.active ? ORG_ROLE_LABELS[u.orgRole] : t('inactive')}
        </span>
      </span>
      <Icon name="chevronRight" size={16} />
    </Button>
  )
}

/** The line a page shows while a read of its invitation rows failed,
    with Try again, which reads them all afresh. Meanwhile the labels of
    those seats say Qivo couldn't check them, never "Invited". */
function InviteReadsFailed({ reads }: { reads: InviteReads }) {
  const t = useText('people')
  if (reads.failed.size === 0) return null
  return (
    <p role="alert" data-invites-failed className="flex items-center gap-2 text-sm text-danger">
      {t('emailCheckFailed')}
      <Button
        type="button"
        variant="ghost"
        className="h-control-sm text-sm"
        data-invites-retry
        onClick={reads.retry}
      >
        {t('tryAgain')}
      </Button>
    </p>
  )
}

/* ------------------------------------------------------------ the page */

/* What Settings › Users keeps for the browser session, so Back from a
   person's page lands on the page it came from, read again. It keeps the
   settled search and the page starts, for the login that left them, and
   never an answer. */
let usersKept: { login: string; search: string; starts: readonly (string | null)[] } | null = null
const loginNow = () => P.myProfileIds.join(',')

/** The arguments of one page of people.settingsPage, in a fixed key order
    with empty fields left out. */
const usersArgs = (org: string, search: string, after: string | null) => ({
  org_id: org,
  ...(search === '' ? {} : { search }),
  ...(after === null ? {} : { after }),
})

const readyPage = (answer: PeoplePageAnswer): PageReady | null =>
  answer.state === 'ready' ? answer : null

/** The Settings → Organization → Users page. On a narrow screen the list
    becomes a list of links, and a `user:<id>` page (`person`, Settings'
    read of that person) shows one member's controls with a link back to
    the list. */
export function OrgUsersPage({
  narrow = false,
  person = null,
  setPage,
  onBackPage = setPage,
}: {
  narrow?: boolean
  /** the read of a `user:` page's person (usePersonSettings), null on the
      list */
  person?: PersonSettingsRead | null
  setPage: (page: string) => void
  onBackPage?: (page: string) => void
}) {
  const t = useText('people')
  const [addName, setAddName] = useStateS('')
  const [addEmail, setAddEmail] = useStateS('')
  const [addMethod, setAddMethod] = useStateS<SignInMethod>('any')
  const addMethodId = React.useId()
  const [addRole, setAddRole] = useStateS<NewUserInput['orgRole']>('user')
  const [addKind, setAddKind] = useStateS<NonNullable<NewUserInput['kind']>>('person')
  // the typed hours, or null to follow the organization's default
  const [addHours, setAddHours] = useStateS<string | null>(null)
  // text the hours field cannot read, such as 2e, which it reports as ''
  const [hoursUnreadable, setHoursUnreadable] = useStateS(false)
  const [addTeams, setAddTeams] = useStateS<readonly ChosenTeam[]>([])
  const confirm = useConfirmArm<string>()
  const [openKeys, setOpenKeys] = useStateS<string | null>(null)
  const [picture, setPicture] = useStateS<PictureEdit>()
  const [freshAgent, setFreshAgent] = useStateS<{ name: string; secret: string } | null>(null)
  useUpdateBlocker(
    !!addName ||
      !!addEmail ||
      addMethod !== 'any' ||
      addRole !== 'user' ||
      addHours !== null ||
      addTeams.length > 0 ||
      !!freshAgent,
  )
  useUnsaved(!!addName.trim(), 'name')
  useUnsaved(!!addEmail.trim(), 'email')
  // the per-person project-creation right only counts under Selected users
  const rightColumn = P.org.projectCreators === 'selected'
  const admin = P.isAdmin()
  const personPage = narrow && person !== null

  /* ---- the list ---- */
  const kept = usersKept?.login === loginNow() ? usersKept : null
  const [text, setText] = useStateS(kept?.search ?? '')
  const search = useSettledSearch(text, LIMITS.search)
  const searchBox = useRefS<HTMLInputElement>(null)
  const org = P.homeOrg
  const domains = useInviteDomains(admin && !DEMO_MODE ? org : undefined)
  // a seat that is not an admin reads nothing; the server refuses it too
  const listKey =
    admin && org && !personPage ? JSON.stringify(usersArgs(org, search.settled, null)) : null
  const page = usePagedPages({
    key: listKey,
    query: api.people.settingsPage,
    args: (after) => usersArgs(org, search.settled, after),
    batch: readyPage,
    starts: kept && kept.search === search.settled ? kept.starts : undefined,
  })
  useEffectS(() => {
    if (listKey !== null)
      usersKept = { login: loginNow(), search: search.settled, starts: page.starts }
  })
  // the count of active admins, from the page on screen while its answer
  // is current; unknown, and so locked, while it loads, holds no rows,
  // failed or refreshes
  const pageAnswer =
    (page.phase === 'ready' || page.phase === 'moving') &&
    !page.refreshing &&
    page.answer?.state === 'ready'
      ? page.answer
      : null
  const admins = personPage
    ? person?.state === 'ok'
      ? (person.answer?.admins ?? null)
      : null
    : (pageAnswer?.admins ?? null)

  /* ---- the rows kept on screen ---- */
  // the people this visit added, each as the page sent them (P.addUser's
  // row) with whether the server created them yet. One shows from that
  // row while the create is on its way and after the server accepted it,
  // until a page holds them, the page is left, or, once created, the
  // server says they are gone (P.person); a refused create leaves at once
  const [added, setAdded] = useStateS<ReadonlyMap<string, { row: AddedPerson; saved: boolean }>>(
    () => new Map(),
  )
  const [adding, setAdding] = useStateS(false)
  // the fields that hold their row until a draft is resolved or the row
  // shows its accepted address (UserControls.tsx useHeldRow), by person
  const [drafts, setDrafts] = useStateS<ReadonlyMap<string, ReadonlySet<string>>>(() => new Map())
  // the people removed here, hidden while the removal is on its way and
  // once the server accepted it; a refused one comes back
  const [removed, setRemoved] = useStateS<ReadonlySet<string>>(() => new Set())
  // the row that holds focus, which stays while a person edits it, so a
  // kept row does not leave under the cursor as its text passes through
  // the saved value or empty
  const [focused, setFocused] = useStateS<string | null>(null)
  // the answer row each person last showed with, for the rows kept
  const known = useRefS(new Map<string, SettingsPersonRow>())
  const pageRows = page.rows
  for (const row of pageRows) known.current.set(row.id, row)
  const onPage = new Set(pageRows.map((r) => r.id))
  for (const [id, entry] of added) if (!onPage.has(id)) known.current.set(id, entry.row)
  // the values the server accepted for people a kept row shows, by id,
  // which no paint or read brings to its row; a page that holds the
  // person shows its own answer, which holds them, instead
  const [learned, setLearned] = useStateS<ReadonlyMap<string, Partial<SettingsPersonRow>>>(
    () => new Map(),
  )
  /** The row kept person `id` shows, the one they last showed with and
      what the server accepted for them since. */
  const keptRow = (id: string): SettingsPersonRow | null => {
    const row = known.current.get(id)
    if (!row) return null
    const over = learned.get(id)
    return over ? { ...row, ...over } : row
  }
  useEffectS(() => {
    const seen = [...added]
      .filter(
        ([id, entry]) =>
          onPage.has(id) || (entry.saved && P.person(id, P.homeOrg)?.state === 'gone'),
      )
      .map(([id]) => id)
    if (seen.length > 0)
      setAdded((was) => {
        const next = new Map(was)
        for (const id of seen) next.delete(id)
        return next
      })
  })
  const onUnsaved = React.useCallback(
    (field: string) => (id: string, unsaved: boolean) =>
      setDrafts((was) => {
        const fields = was.get(id)
        if (unsaved === !!fields?.has(field)) return was
        const next = new Map(was)
        const now = new Set(fields)
        if (unsaved) now.add(field)
        else now.delete(field)
        if (now.size > 0) next.set(id, now)
        else next.delete(id)
        return next
      }),
    [],
  )
  const keptIds: { id: string; note: KeptNote }[] = []
  const keep = (id: string, note: KeptNote) => {
    if (onPage.has(id) || keptIds.some((k) => k.id === id)) return
    if (removed.has(id)) return
    keptIds.push({ id, note })
  }
  if (!personPage) {
    for (const id of added.keys()) keep(id, 'added')
    for (const id of drafts.keys()) keep(id, 'notOnPage')
    if (focused !== null && known.current.has(focused)) keep(focused, 'notOnPage')
    if (openKeys !== null) keep(openKeys, 'notOnPage')
    if (picture && known.current.has(picture.agent.id)) keep(picture.agent.id, 'notOnPage')
  }
  // forget the answers of rows neither the page nor a kept row shows
  for (const id of known.current.keys())
    if (!onPage.has(id) && !keptIds.some((k) => k.id === id)) known.current.delete(id)
  // and what was accepted for a person a page holds or no row shows
  useEffectS(() => {
    const done = [...learned.keys()].filter((id) => onPage.has(id) || !known.current.has(id))
    if (done.length > 0)
      setLearned((was) => {
        const next = new Map(was)
        for (const id of done) next.delete(id)
        return next
      })
  })
  const named = personPage
    ? person?.answer
      ? [person.answer.person.id]
      : []
    : [...keptIds.map((k) => k.id), ...pageRows.map((r) => r.id)]
  if (picture && !named.includes(picture.agent.id)) named.push(picture.agent.id)
  usePeople(named.map((id) => ({ org: P.homeOrg, id })))

  /* ---- the key lines ---- */
  const { visible, shownAt } = useViewVisibility()
  const [keyEpoch, setKeyEpoch] = useStateS(0)
  // the answer of the last key read that landed, for the agents it named
  // alone, with the read it answers (keyRead)
  const [keyAnswer, setKeyAnswer] = useStateS<{
    read: string
    lines: ReadonlyMap<string, KeyLine>
  } | null>(null)
  // the agents whose default key is being made, whose line waits for it
  const [minting, setMinting] = useStateS<ReadonlySet<string>>(() => new Set())
  const shownAgents = new Set<string>()
  const isAgentRow = (id: string) => {
    const vm = held(id)
    return vm ? vm.isAgent : known.current.get(id)?.kind === 'agent'
  }
  // the phone's list shows no key line, so only its person page reads
  // keys, for the person the store holds or, while it does not, as the
  // page's answer has them
  const pagePerson = personPage ? (person?.answer?.person ?? null) : null
  if (personPage) {
    if (pagePerson && (held(pagePerson.id)?.isAgent ?? pagePerson.kind === 'agent'))
      shownAgents.add(pagePerson.id)
  } else if (!narrow) {
    for (const row of pageRows)
      if (row.kind === 'agent' && !removed.has(row.id)) shownAgents.add(row.id)
    for (const k of keptIds) if (isAgentRow(k.id)) shownAgents.add(k.id)
  }
  const agentIds = [...shownAgents].filter((id) => !minting.has(id)).sort()
  const agentsKey = agentIds.join(',')
  const keyRead = `${keyEpoch}:${agentsKey}`
  // a line shows only the answer of the read for the agents on screen now,
  // so while a read waits its agents say Checking keys, never an earlier
  // answer, from the first frame after a page move or a key write
  const keyLines = keyAnswer?.read === keyRead ? keyAnswer.lines : null
  // one read each time the agents shown change, after a key write and when
  // the tab or window shows again, the list's and the phone's user page
  // alike, since a key may have been revoked meanwhile. Each run first
  // drops the answer before it, so the same agents shown again after a
  // page without agents, or after the tab hid, say Checking keys until
  // their new answer lands, and no answer stays for an agent off screen.
  useEffectS(() => {
    setKeyAnswer(null)
    if (DEMO_MODE || !visible || agentIds.length === 0) return
    let live = true
    void P.agentKeys(P.homeOrg, agentIds).then((answer) => {
      if (!live) return
      const lines = new Map<string, KeyLine>()
      for (const id of agentIds)
        lines.set(
          id,
          answer === null ? 'failed' : (answer.agents.find((a) => a.agent_id === id) ?? 'gone'),
        )
      setKeyAnswer({ read: keyRead, lines })
    })
    return () => {
      live = false
    }
  }, [keyRead, visible])
  const onKeysChanged = React.useCallback(() => setKeyEpoch((n) => n + 1), [])

  /* ---- invitation labels, for the pending rows on screen ---- */
  const pendingIds: string[] = []
  const pendingOf = (id: string) => {
    const vm = held(id)
    return vm ? vm.pending : !!known.current.get(id)?.pending
  }
  // a phone row shows no invitation label and only a guest's row does, so
  // the phone's list reads the pending guests alone
  const labelled = (id: string) =>
    !narrow || (held(id)?.orgRole ?? known.current.get(id)?.org_role) === 'guest'
  if (personPage) {
    if (pagePerson && (held(pagePerson.id)?.pending ?? pagePerson.pending))
      pendingIds.push(pagePerson.id)
  } else
    for (const id of [...onPage, ...keptIds.map((k) => k.id)])
      if (pendingOf(id) && labelled(id)) pendingIds.push(id)
  const inviteRows = useInviteDeliveries(org, pendingIds)

  const billing = useAgentAccess(admin && (shownAgents.size || picture) ? org : null)
  const access = agentEditAccess(billing, personPage ? person : null)
  const pictureFocus = (id: string) =>
    focusAround(
      'data-user-row',
      id,
      (row) =>
        row.matches('button')
          ? row
          : row.querySelector<HTMLElement>('[data-avatar-pick], input:enabled, button:enabled'),
      () => searchBox.current ?? document.querySelector<HTMLElement>('[data-person-retry]'),
    )()
  useFocusWhenGone(billing.state === 'failed', () => pictureFocus(pagePerson?.id ?? ''))
  const pictureEditor = picture && (
    <AgentPictureDialog
      {...picture}
      access={admin && P.agentPicture(picture.agent.id) ? access : { state: 'unavailable' }}
      onClose={() => setPicture(undefined)}
    />
  )
  const pictureNotice = billing.state === 'failed' && (
    <p role="alert" className="flex items-center gap-2 text-sm text-danger">
      {t('pictureCheckFailed')}
      <Button type="button" size="sm" onClick={billing.retry}>
        {t('retry')}
      </Button>
    </p>
  )

  const ctx: RowContext = {
    domains,
    pictures: {
      open: picture?.agent.id,
      edit: setPicture,
      readOnly: access.state !== 'writable',
      focus: pictureFocus,
    },
    admins,
    rightColumn,
    confirm,
    keyLine: (id) => (minting.has(id) ? undefined : keyLines?.get(id)),
    shownAt,
    openKeys,
    setOpenKeys,
    onKeysChanged,
    onUnsaved,
    addressHeld: (id) => drafts.get(id)?.has('email') ?? false,
    onRemove: (id, removal, focusSearch, done) => {
      if (focusSearch) restoreFocus(searchBox.current)
      setRemoved((was) => new Set(was).add(id))
      void removal.then((accepted) => {
        if (accepted) return done()
        setRemoved((was) => {
          const next = new Set(was)
          next.delete(id)
          return next
        })
      })
    },
    learn: (id, fields) => setLearned((was) => new Map(was).set(id, { ...was.get(id), ...fields })),
  }

  /* ---- the add form ---- */
  const agentMode = addKind === 'agent'
  const requiredMethod = domains.required(addEmail)
  // People need a claimable email: empty disables Add, malformed also marks
  // the field invalid. Agents have no email, so both checks must be bypassed.
  const emailMissing = !agentMode && !addEmail.trim()
  const emailBad = !agentMode && !emailMissing && !P.emailLooksValid(addEmail)
  // a well-formed address can still be longer than the server stores, or
  // one a password login cannot use
  const emailRefused = emailRefusal(addEmail)
  const emailWhy =
    emailRefused === null
      ? t('invalidEmail')
      : overLimit(LIMITS.email, asciiEmail(addEmail))
        ? limitSentence(LIMITS.email)
        : t('passwordAddress')
  // A whole address the server refuses says why under the row: the tooltip
  // shows when the field gains focus, before the typed address is refused.
  // It first waits until typing pauses, so an address on its way to .com,
  // refused at bo@example.c, never flashes it. Once shown it stays while
  // the address stays refused, so editing it neither blinks nor repeats it.
  const [settledEmail, setSettledEmail] = useStateS(addEmail)
  useEffectS(() => {
    const timer = setTimeout(() => setSettledEmail(addEmail), EMAIL_NOTE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [addEmail])
  const emailNote =
    !agentMode && emailRefused !== null && emailRefusal(settledEmail) !== null ? emailWhy : null
  const emailNoteId = React.useId()
  // counted as the server stores it, with whitespace runs collapsed
  const nameTooLong = overLimit(LIMITS.personName, cleanName(addName))
  // an emptied field goes back to the default on blur, and adds with it
  const hoursText = addHours ?? String(P.org.defaultPlannableHours)
  const hoursTyped = addHours !== null && addHours.trim() !== ''
  const hours = hoursTyped ? wholeIn(LIMITS.plannableHours, addHours) : null
  const hoursBad = !agentMode && (hoursUnreadable || (hoursTyped && hours === null))
  // whether a press on the Person or Agent switch blurred the hours field,
  // which then says nothing of the hours. Safari does not focus a clicked
  // button, so the blur's relatedTarget cannot tell.
  const kindPressed = useRefS(false)
  const hoursId = React.useId()
  const hoursWhyId = React.useId()
  const addBlocked =
    !addName.trim() ||
    nameTooLong ||
    emailBad ||
    emailMissing ||
    hoursBad ||
    adding ||
    (!agentMode && !domains.ready)
  // the add form as it reads now, for a create that answers after the
  // person typed on
  const form = {
    name: addName,
    email: addEmail,
    method: addMethod,
    role: addRole,
    hours: addHours,
    hoursUnreadable,
    teams: addTeams,
  }
  const formNow = useRefS(form)
  formNow.current = form
  const fillAdd = (patch: Partial<Contact>) => {
    if (patch.name !== undefined) setAddName(patch.name)
    if (patch.email !== undefined) setAddEmail(patch.email)
  }
  const addUser = async () => {
    if (addBlocked) return
    const submitted = form
    const teams = addTeams.map((team) => team.id)
    const made = P.addUser(
      agentMode
        ? { name: cleanName(addName), kind: 'agent', orgRole: addRole, teams }
        : {
            name: cleanName(addName),
            email: addEmail,
            signInMethod: requiredMethod || addMethod === 'any' ? undefined : addMethod,
            orgRole: addRole,
            teams,
            ...(hours === null ? {} : { plannableHours: hours }),
          },
    )
    if (!made) return
    const name = cleanName(addName)
    // shown at the top from what the page sent until a page holds them
    setAdded((was) => new Map(was).set(made.id, { row: made.row, saved: false }))
    setAdding(true)
    const saved = await made.saved
    setAdding(false)
    // a refusal, such as an address that already has a seat, which the
    // server checks over the whole organization, is toasted with its
    // sentence; the entered fields stay so it can be sent again
    setAdded((was) => {
      if (!was.has(made.id)) return was
      const next = new Map(was)
      if (saved) next.set(made.id, { row: made.row, saved: true })
      else next.delete(made.id)
      return next
    })
    // the refusal of a team that is gone asks for the teams again
    if (!saved) {
      if ((await made.teamGone) && formNow.current.teams === submitted.teams) setAddTeams([])
      return
    }
    // the fields that still hold the person just added clear; a next
    // person typed while the create waited stays, with the role, hours and
    // teams on screen
    const now = formNow.current
    const typedOn = now.name !== submitted.name || now.email !== submitted.email
    if (now.name === submitted.name) setAddName('')
    if (now.email === submitted.email) setAddEmail('')
    if (now.method === submitted.method) setAddMethod('any')
    if (!typedOn && now.role === submitted.role) setAddRole('user')
    if (
      !typedOn &&
      now.hours === submitted.hours &&
      now.hoursUnreadable === submitted.hoursUnreadable
    )
      setAddHours(null)
    if (!typedOn && now.teams === submitted.teams) setAddTeams([])
    if (!agentMode) {
      window.showToast?.(t('personAdded', { name }))
      return
    }
    // An agent with no key cannot sign in, so creating one is a single act:
    // the agent AND the key it authenticates with, revealed once, here.
    setMinting((was) => new Set(was).add(made.id))
    const res = await P.createAgentKey(made.id, 'Default key')
    setMinting((was) => {
      const next = new Set(was)
      next.delete(made.id)
      return next
    })
    onKeysChanged()
    if (!res) {
      window.showToast?.(t('agentKeyFailed', { name }), 'error')
      setOpenKeys(made.id)
      return
    }
    setFreshAgent({ name, secret: res.secret })
  }

  // focus after Previous and Next goes to the page's first row's name
  // field, or on the phone its first link, else to the search box
  const move = useMoveFocus(
    page,
    'users',
    () =>
      narrow
        ? document.querySelector<HTMLElement>('[data-org-users] button[data-users-page-row]')
        : (document.querySelector<HTMLElement>(
            '[data-org-users] [data-users-page-row] input[data-user-name]',
          ) ??
          document.querySelector<HTMLElement>('[data-org-users] [data-users-page-row] button')),
    () => searchBox.current,
  )

  /* ---- the phone's user page ---- */
  if (personPage && person) {
    const answer = person.answer
    const name = answer?.person.name ?? held(answer?.person.id ?? '')?.name
    const id = answer?.person.id ?? null
    return (
      <InviteRows.Provider value={inviteRows}>
        {pictureEditor}
        <div data-settings-user-detail={id ?? ''} data-person-state={person.state}>
          <BackLink to={t('users')} onClick={() => onBackPage('org-users')} />
          <PageTitle>{name ?? t('user')}</PageTitle>
          <InviteMethodError retry={domains.retry} />
          {pictureNotice}
          {answer === null && person.state !== 'failed' && (
            <p className="text-sm text-text-2" role="status" data-person-loading>
              {t('loadingPerson')}
            </p>
          )}
          {/* also beside a row kept from an earlier answer, whose
              controls wait until a read is current again */}
          {person.state === 'failed' && (
            <p
              role="alert"
              className="flex items-center gap-2 text-sm text-danger"
              data-person-failed
            >
              {answer === null ? t('loadPersonFailed') : t('refreshPersonFailed')}
              <Button
                type="button"
                variant="ghost"
                className="h-control-sm text-sm"
                data-person-retry
                onClick={person.retry}
              >
                {t('tryAgain')}
              </Button>
            </p>
          )}
          <InviteReadsFailed reads={inviteRows} />
          {answer !== null && id !== null && (
            <SettingsSection>
              <div className="[display:flex] [flex-direction:column] [gap:6px]">
                {answer.person.org_role === 'guest' ? (
                  <GuestRow
                    id={id}
                    answer={answer.person}
                    note={null}
                    forceWaiting={person.state !== 'ok'}
                    ctx={ctx}
                  />
                ) : (
                  <UserRow
                    key={id}
                    id={id}
                    answer={answer.person}
                    note={null}
                    labelled
                    forceWaiting={person.state !== 'ok'}
                    ctx={ctx}
                  />
                )}
              </div>
            </SettingsSection>
          )}
        </div>
      </InviteRows.Provider>
    )
  }

  /* ---- the list's rows: one keyed array ---- */
  const searching = search.settled !== ''
  const end = pageEnd(page, searching)
  const state = pagesState(page)
  const rowFor = (
    id: string,
    answer: SettingsPersonRow | null,
    note: KeptNote | null,
    pageRow: boolean,
  ) => {
    if (removed.has(id)) return null
    const role = held(id)?.orgRole ?? answer?.org_role
    if (role === 'guest')
      return <GuestRow key={id} id={id} answer={answer} note={note} ctx={ctx} pageRow={pageRow} />
    if (narrow)
      return (
        <PhoneRow
          key={id}
          id={id}
          answer={answer}
          note={note}
          setPage={setPage}
          pageRow={pageRow}
        />
      )
    return <UserRow key={id} id={id} answer={answer} note={note} ctx={ctx} pageRow={pageRow} />
  }
  const pagePeople = pageRows.filter((r) => r.org_role !== 'guest')
  const pageGuests = pageRows.filter((r) => r.org_role === 'guest')
  const items: React.ReactNode[] = []
  if (rightColumn && !narrow) items.push(<ProjectRightHeader key="project-right-header" />)
  for (const k of keptIds) items.push(rowFor(k.id, keptRow(k.id), k.note, false))
  for (const row of pagePeople) items.push(rowFor(row.id, row, null, true))
  if (pageGuests.length > 0) {
    items.push(
      <div key="guests-heading" data-org-guests className="pt-4">
        <div className="text-sm font-semibold text-text-1">{t('guests')}</div>
        <p className="m-0 text-sm text-text-2">{t('guestHours')}</p>
      </div>,
    )
    for (const row of pageGuests) items.push(rowFor(row.id, row, null, true))
  }
  items.push(
    <PageFold
      key="fold"
      page={page}
      end={end}
      hook="users"
      tooLong={search.tooLong}
      focus={move}
      held={() => ({
        line: t('peopleNotReady'),
        retry: false,
      })}
      words={{
        loading: t('loadingPeople'),
        failed: t('loadPeopleFailed'),
        none: t('noPeopleMatch'),
        empty: t('noPeople'),
        nomore: t('noMorePeople'),
      }}
    />,
  )

  return (
    <InviteRows.Provider value={inviteRows}>
      {pictureEditor}
      <div>
        <PageTitle>{t('users')}</PageTitle>
        {pictureNotice}

        {freshAgent && (
          <div
            data-fresh-agent
            className="[max-width:640px] [border:1px_solid_var(--primary)] [border-radius:var(--r-md)] [padding:20px] [background:var(--accent-soft)]"
          >
            <div className="[font-size:var(--fs-base)] [font-weight:600] [margin-bottom:8px]">
              {t('agentCreated', { name: freshAgent.name })}
            </div>
            <div className="[font-size:var(--fs-sm)] [color:var(--text-2)] [margin-bottom:8px]">
              {t('copySignInKey')}
            </div>
            <div className="flex items-center gap-2">
              {/* on a phone, mobile-settings.css gives [data-fresh-key] its own row */}
              <div data-fresh-key className="min-w-0 flex-1">
                <CopyValue value={freshAgent.secret} label={t('copyKey')} />
              </div>
              <Button
                type="button"
                variant="ghost"
                data-credential-done
                onClick={() => setFreshAgent(null)}
              >
                {t('done')}
              </Button>
            </div>
            <FieldHint>{t('giveAccess')}</FieldHint>
          </div>
        )}

        <SettingsSection title={narrow ? undefined : t('users')}>
          <FilterSearch
            limited
            ref={searchBox}
            aria-label={t('searchPeople')}
            placeholder={t('searchHint')}
            data-users-search=""
            value={text}
            onValue={setText}
            className="mb-2"
          />
          <InviteReadsFailed reads={inviteRows} />
          <div
            data-org-users=""
            onFocus={(e) => {
              const row = e.target.closest<HTMLElement>('[data-user-row]')
              setFocused(row?.dataset.userRow ?? null)
            }}
            onBlur={(e) => {
              const next = e.relatedTarget instanceof Element ? e.relatedTarget : null
              const row = next?.closest<HTMLElement>('[data-user-row]')
              setFocused(row?.dataset.userRow ?? null)
            }}
            data-users-state={state}
            aria-busy={state === 'loading' || state === 'refreshing' || undefined}
            className="[display:flex] [flex-direction:column] [gap:6px]"
          >
            {items}
          </div>

          {DEMO_MODE && <DemoCapabilityNotice>{t('demoPeople')}</DemoCapabilityNotice>}
          {!DEMO_MODE && (
            <SettingsGroup legend={t('addPersonOrAgent')}>
              {!agentMode && P.org.name && (
                <p className="mb-2 text-lg font-semibold [overflow-wrap:anywhere]">{P.org.name}</p>
              )}
              {/* Person or agent is the FIRST choice, because it decides what the rest
            of the form even means: a person is an address to sign in with, an
            agent is a key to hand to a machine. */}
              <div
                className="mb-2"
                onPointerDown={(e) => {
                  // only a press on the kind that is not chosen changes the form
                  kindPressed.current =
                    e.target instanceof Element &&
                    e.target.closest('button[data-state="off"]') !== null
                }}
                onPointerCancel={() => {
                  kindPressed.current = false
                }}
              >
                <Seg
                  value={addKind}
                  // Clear person-only state when switching to an agent: admin
                  // is forbidden and the hidden email must not affect validation.
                  onChange={(next) => {
                    setAddKind(next)
                    setAddEmail('')
                    setAddMethod('any')
                    if (next === 'agent' && addRole === 'admin') setAddRole('user')
                    // the hours field unmounts, and its unreadable text with it
                    if (hoursUnreadable) {
                      setHoursUnreadable(false)
                      setAddHours(null)
                    }
                  }}
                  options={[
                    { value: 'person', label: t('person'), icon: 'user' },
                    { value: 'agent', label: t('agent'), icon: 'zap' },
                  ]}
                />
              </div>
              <div className="settings-add-user-form grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                <LimitedInput
                  limit={LIMITS.personName}
                  clean={cleanName}
                  data-add-name={addKind}
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  onPaste={agentMode ? undefined : (e) => pasteIntoName(e, addEmail, fillAdd)}
                  placeholder={agentMode ? t('agentName') : t('fullName')}
                  aria-label={agentMode ? t('newAgentName') : t('newPersonName')}
                  onKeyDown={(e) => {
                    if (isSubmitEnter(e)) addUser()
                  }}
                  wrapperClassName="col-start-1 row-start-1"
                  className="h-control w-full bg-surface-1 px-2.5 text-base font-sans"
                />
                {!agentMode && (
                  <Input
                    value={addEmail}
                    onChange={(e) => setAddEmail(e.target.value)}
                    onPaste={(e) => pasteIntoEmail(e, addName, fillAdd)}
                    placeholder={t('emailAddress')}
                    data-add-email
                    aria-label={t('newPersonAddress')}
                    type="email"
                    required
                    spellCheck={false}
                    autoCapitalize="off"
                    title={emailBad ? emailWhy : t('signInAddress')}
                    onKeyDown={(e) => {
                      if (isSubmitEnter(e)) addUser()
                    }}
                    aria-invalid={emailBad}
                    // an absent key, not undefined, keeps the tooltip's description
                    {...(emailNote ? { 'aria-describedby': emailNoteId } : {})}
                    className="col-start-1 row-start-2 h-control w-full bg-surface-1 px-2.5 text-base font-sans"
                  />
                )}
                <div
                  data-add-line="hours"
                  className="col-start-2 row-start-1 flex flex-wrap items-center justify-between gap-2"
                >
                  {agentMode ? (
                    <span
                      data-add-unbounded
                      className="[font-size:var(--fs-xs)] [color:var(--text-2)] [font-style:italic]"
                    >
                      {t('noWeeklyLimit')}
                    </span>
                  ) : (
                    <HoverTooltip content={t(PLANNABLE_HOURS_HINT)}>
                      {/* the field is the Tab stop; the tooltip shows on its focus too */}
                      <label
                        htmlFor={hoursId}
                        tabIndex={-1}
                        className="flex shrink-0 cursor-text items-center gap-2 text-xs text-text-2"
                      >
                        <Input
                          id={hoursId}
                          type="number"
                          min={LIMITS.plannableHours.min}
                          max={LIMITS.plannableHours.max}
                          step={1}
                          data-add-hours
                          aria-label={t('newPersonHours')}
                          aria-invalid={hoursBad || undefined}
                          {...(hoursBad ? { 'aria-describedby': hoursWhyId } : {})}
                          value={hoursText}
                          onChange={(e) => setAddHours(e.target.value)}
                          // an edit of unreadable text keeps the value '', on which
                          // React fires no change
                          onInput={(e) => setHoursUnreadable(e.currentTarget.validity.badInput)}
                          onFocus={() => (kindPressed.current = false)}
                          onBlur={() => {
                            if (!hoursUnreadable && addHours !== null && addHours.trim() === '')
                              setAddHours(null)
                            if (hoursBad && !kindPressed.current)
                              window.showToast?.(limitSentence(LIMITS.plannableHours), 'error')
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') addUser()
                          }}
                          className="h-control w-12 bg-surface-1 px-1.5 text-right text-sm font-sans text-text-1"
                        />
                        {t('hoursUnit')}
                        {hoursBad && (
                          <span id={hoursWhyId} className="sr-only">
                            {limitSentence(LIMITS.plannableHours)}
                          </span>
                        )}
                      </label>
                    </HoverTooltip>
                  )}
                  {/* Agents may be read-only but cannot be org admins. */}
                  <NativeSelect
                    data-add-role
                    aria-label={t('newUserRole')}
                    value={addRole}
                    onChange={(e) => setAddRole(e.target.value as NewUserInput['orgRole'])}
                    className="h-control w-[132px] shrink-0 bg-surface-1 font-sans text-sm"
                  >
                    <option value="user">{ORG_ROLE_LABELS.user}</option>
                    <option value="viewer">{ORG_ROLE_LABELS.viewer}</option>
                    {!agentMode && <option value="admin">{ORG_ROLE_LABELS.admin}</option>}
                  </NativeSelect>
                </div>
                {!agentMode && (
                  <label
                    htmlFor={addMethodId}
                    className="col-start-2 row-start-2 flex items-center gap-2 text-sm text-text-1 max-sm:flex-col max-sm:items-start"
                  >
                    <span className="shrink-0">{t('signInMethod')}</span>
                    <InviteMethod
                      id={addMethodId}
                      label={t('newPersonMethod')}
                      value={requiredMethod ?? addMethod}
                      disabled={!domains.ready}
                      locked={requiredMethod && t('requiredByDomain')}
                      onChange={setAddMethod}
                    />
                  </label>
                )}
                <div
                  data-add-line="teams"
                  className={cn(
                    'col-span-2 col-start-1 flex items-center gap-2',
                    agentMode ? 'row-start-2' : 'row-start-3',
                  )}
                >
                  {/* no width of its own, so a long team name never widens
                      the column and narrows the name and address */}
                  <div className="w-0 min-w-0 flex-1">
                    <TeamsSelect chosen={addTeams} setChosen={setAddTeams} />
                  </div>
                  <Button
                    type="button"
                    data-add-user
                    disabled={addBlocked}
                    aria-busy={adding || undefined}
                    title={
                      emailBad
                        ? emailWhy
                        : emailMissing
                          ? t('emailRequired')
                          : hoursBad
                            ? limitSentence(LIMITS.plannableHours)
                            : agentMode
                              ? t('createAgentKey')
                              : undefined
                    }
                    onClick={addUser}
                    className="shrink-0"
                  >
                    <Icon name="plus" size={16} />
                    {agentMode ? t('addAgent') : t('add')}
                  </Button>
                </div>
              </div>
              {!agentMode && <InviteMethodError retry={domains.retry} />}
              {/* always present, so a screen reader hears the note when it appears */}
              <div aria-live="polite">
                {emailNote && (
                  <p
                    id={emailNoteId}
                    data-add-email-refusal
                    className="mt-2 text-sm leading-normal text-danger"
                  >
                    {emailNote}
                  </p>
                )}
              </div>
              <FieldHint>{t('paidPlans')}</FieldHint>
              {agentMode && <FieldHint>{t('stopKeys')}</FieldHint>}
            </SettingsGroup>
          )}
        </SettingsSection>
      </div>
    </InviteRows.Provider>
  )
}
