/* Roster identity, invitation address, role and weekly capacity controls.
   Each control shows the person as the page showed them (ShownPerson): the
   store's profile while the store holds it, so this session's writes show
   at once, else the server's answer. Every write goes through P.updateUser
   with what the page showed, which decides its refusals, its organization
   and its `expected` from it, whether or not the store holds the person.
   `waiting` keeps the writes off with "Loading this person…" (WAITING)
   only where the page's own read is not current, as on the phone's user
   page. `onAccepted` hears the values the server accepted, by the row's
   field names, for a list whose kept rows no paint or read brings them to
   (UsersSettings.tsx). */
import { ConvexError } from 'convex/values'
import React, { useEffect as useEffectS, useRef as useRefS, useState as useStateS } from 'react'
import { flushSync } from 'react-dom'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { HoverTooltip } from '@/components/ui/tooltip'
import { convex } from '@/lib/convex'
import { ORG_ROLE_LABELS } from '@/lib/orgRoles'
import { useLatest } from '@/lib/useLatest'
import { cn } from '@/lib/utils'
import { api } from '../../../convex/_generated/api'
import { asciiEmail, cleanEmail } from '../../../convex/lib/email'
import { LIMITS } from '../../../convex/lib/limits'
import { projectRightAfterUpdate } from '../../../convex/lib/projectCreators'
import type { SignInMethod } from '../../../convex/lib/signInPolicy'
import { LimitedInput } from '../../components/LimitedField'
import { fmtTime } from '../../lib/dates'
import { DEMO_MODE } from '../../lib/demoMode'
import { cleanName, limitSentence, overLimit, wholeIn } from '../../lib/fieldLimits'
import { restoreFocus } from '../../lib/focusVisibility'
import {
  INVITE_UNCHECKED,
  type InviteDelivery,
  type InviteDeliveryRow,
  inviteLabel,
  useInviteDeliveries,
  useInviteRows,
  useRenderAt,
} from '../../lib/inviteDeliveries'
import { projectRightBox } from '../../lib/projectCreators'
import { EMAIL, PERSON_NAME, useSavedDraft, wholeNumber } from '../../lib/savedDraft'
import { DEFAULT_PLANNABLE_HOURS } from '../../lib/workload'
import type { FieldSave, PersonShown, SettingsPersonRow, UserPatch } from '../../store/planner'
import { P } from '../../store/planner'
import { DraftConflictLine } from './controls'
import { useAccessFocus } from './useAccessFocus'
import { type InviteDomains, sameRecipient, useInvitationCheck } from './useInvitationCheck'

/** What a control says while its page's read of the person is not
    current. */
export const WAITING = 'Loading this person…'

/** A person as a Settings row showed them, with their id: what every
    control shows and each write sends (store/planner.ts PersonShown). */
export type ShownPerson = PersonShown & { id: string }

/** Hears the values the server accepted for a person's row, by the row's
    field names, as sent. */
type OnAccepted = (fields: Partial<SettingsPersonRow>) => void

/** `save`, which also tells `onAccepted` of `fields` once the server
    accepted it, after the save's own `accepted`. */
const learning = (
  save: FieldSave,
  fields: Partial<SettingsPersonRow>,
  onAccepted: OnAccepted | undefined,
): FieldSave =>
  onAccepted
    ? {
        ...save,
        accepted: () => {
          save.accepted?.()
          onAccepted(fields)
        },
      }
    : save

/** Tells `onUnsaved` whether a field holds its row, as that changes, and
    false when the field goes, so a list can keep the row on screen while a
    search or a page move would hide it. A field holds its row while its
    draft is unresolved and while a save it sent waits for the server. The
    store paints a sent save at once, which reads as saved, so without the
    wait a refusal would find no field to bring the typed text and its
    conflict back in. Its `send` makes a save through `write`
    with `save` and counts it until the server answers it (FieldSave
    onSettled), or at once when the store refused it before sending. */
function useHeldRow(
  id: string,
  unresolved: boolean,
  onUnsaved: ((id: string, unsaved: boolean, saving: boolean) => void) | undefined,
) {
  // the saves sent and not answered yet
  const [sending, setSending] = useStateS(0)
  const saving = sending > 0
  const held = unresolved || saving
  React.useLayoutEffect(() => onUnsaved?.(id, held, saving), [id, held, saving])
  React.useLayoutEffect(() => () => onUnsaved?.(id, false, false), [id])
  const send = (save: FieldSave, write: (save: FieldSave) => boolean): boolean => {
    let open = true
    const settle = () => {
      if (!open) return
      open = false
      setSending((n) => n - 1)
    }
    setSending((n) => n + 1)
    const sent = write({ ...save, onSettled: settle })
    if (!sent) settle()
    return sent
  }
  return { send, held, sending: saving }
}

// Roster renames commit on blur and affect this organization only. Account
// name changes use the explicit-save field and update the login's other seats.
// The typed name is a draft against the name it began from (lib/savedDraft.ts):
// a refused save keeps it, and a name changed elsewhere while it is typed
// shows under it, and nothing saves until Use saved or Keep mine. A name over
// the cap stays typed and invalid, with the cap's sentence, until it is
// shortened. `waiting` shows the name read-only while the page's read is
// not current; `onUnsaved` hears whether the field holds its row, with a
// typed name unsaved or a rename the server has not answered (useHeldRow).
export function UserName({
  user,
  isSelf,
  waiting = false,
  onUnsaved,
  onAccepted,
}: {
  user: ShownPerson
  isSelf: boolean
  waiting?: boolean
  onUnsaved?: (id: string, unsaved: boolean) => void
  onAccepted?: OnAccepted
}) {
  const canEdit = P.isAdmin() && !waiting
  const draft = useSavedDraft(`${user.id}:name`, user.name, PERSON_NAME, 'name', !canEdit)
  const { send } = useHeldRow(user.id, draft.unsaved, onUnsaved)
  const v = draft.text
  // Measure the proportional text so adjacent identity chips stay close.
  const mirror = React.useRef<HTMLSpanElement>(null)
  const [w, setW] = useStateS(0)
  useEffectS(() => {
    if (mirror.current) setW(mirror.current.offsetWidth)
  }, [v])
  const nameFace: React.CSSProperties = {
    fontSize: 'var(--fs-base)',
    fontWeight: 600,
    fontFamily: 'var(--sans)',
  }
  const commit = () => {
    const next = cleanName(v)
    if (!next || draft.isSaved(next)) return draft.showSaved()
    if (overLimit(LIMITS.personName, next)) {
      window.showToast?.(limitSentence(LIMITS.personName), 'error')
      return
    }
    // a conflict waits for Use saved or Keep mine; a paused rename keeps it
    if (draft.conflict || P.refusePausedEdit()) return
    send(draft.save(next).as('name'), (save) =>
      P.updateUser(user.id, { name: next }, learning(save, { name: next }, onAccepted), user),
    )
    window.showToast?.(`${(user.isAgent ? 'Agent renamed to “' : 'Renamed to “') + next}”`)
  }
  const chips = (
    <>
      {isSelf && <span className="[color:var(--text-2)] [font-weight:500]"> (you)</span>}
      {user.isAgent && (
        <span
          data-agent-chip
          className="[margin-left:7px] [font-size:var(--fs-xs)] [font-weight:600] [color:var(--text-1)]"
        >
          Agent
        </span>
      )}
      {user.orgRole === 'viewer' && (
        <span
          data-viewer-chip
          className="[margin-left:7px] [font-size:var(--fs-xs)] [font-weight:700] [color:var(--text-2)]"
        >
          {ORG_ROLE_LABELS.viewer}
        </span>
      )}
    </>
  )
  if (!canEdit) {
    const name = (
      <div
        {...(waiting ? { 'data-user-waiting': '' } : {})}
        className="[padding-left:6px] [font-size:var(--fs-base)] [font-weight:600] [overflow:hidden] [text-overflow:ellipsis] [white-space:nowrap]"
      >
        <span data-user-name={user.id}>{user.name}</span>
        {chips}
      </div>
    )
    return waiting ? <HoverTooltip content={WAITING}>{name}</HoverTooltip> : name
  }
  return (
    <div className="min-w-0">
      <div className="[display:flex] [align-items:center] [min-width:0]">
        <span
          ref={mirror}
          aria-hidden="true"
          style={{ ...nameFace }}
          className="[position:absolute] [visibility:hidden] [white-space:pre] [pointer-events:none]"
        >
          {v || ' '}
        </span>
        <LimitedInput
          limit={LIMITS.personName}
          clean={cleanName}
          value={v}
          onChange={(e) => draft.edit(e.target.value)}
          data-user-name={user.id}
          aria-label={`Display name for ${user.name}`}
          {...(draft.conflict ? { 'aria-describedby': draft.conflictId } : {})}
          spellCheck={false}
          title={
            user.isAgent
              ? 'Rename this agent'
              : isSelf
                ? 'Renames you in this organization. Use Account → Profile to change it across organizations.'
                : `Rename ${user.name} in this organization`
          }
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              // rendered before the blur, whose save then finds nothing typed
              flushSync(draft.discard)
              e.currentTarget.blur()
            }
          }}
          style={{ ...nameFace, width: Math.min(320, w + 13) }}
          wrapperClassName="flex-[0_1_auto]"
          // quiet until hovered (a hairline), and the standard active field look
          // from tokens.css once it has focus — like every other text box
          className="h-control-sm min-w-0 border-transparent bg-transparent px-[5px] py-0 text-ellipsis hover:border-border focus:bg-hover"
        />
        <span className="[font-size:var(--fs-base)] [font-weight:600] [white-space:nowrap]">
          {chips}
        </span>
      </div>
      <div className="pl-[5px]">
        <DraftConflictLine draft={draft} text={(name) => name} compact />
      </div>
    </div>
  )
}

/** A pending seat's marker. It says "Invited", or that the invitation email
    did not go out, with the reason on hover (lib/inviteDeliveries), and
    offers SendAgain when it can go again. It says "Invited" until the
    seat's read answers and that it couldn't check if the read failed or
    returned a delivery for a different address. `waiting`
    turns SendAgain off with WAITING while the page's read is not current. */
export function InviteLabel({
  user,
  className,
  waiting = false,
  addressHeld = false,
}: {
  user: Pick<ShownPerson, 'id' | 'orgId' | 'email'>
  className?: string
  waiting?: boolean
  addressHeld?: boolean
}) {
  const reads = useInviteRows()
  const delivery = reads?.rows.get(user.id)
  const email = asciiEmail(user.email ?? '')
  const row = email && delivery?.email === email ? delivery : undefined
  const mismatch = delivery && !row
  const unchecked = mismatch || reads?.failed.has(user.id) === true
  const state = row?.state
  useRenderAt(row?.free_at ? Date.parse(row.free_at) : 0)
  const label = unchecked ? INVITE_UNCHECKED : inviteLabel(state, row?.free_at)
  return (
    <>
      <HoverTooltip
        content={
          mismatch ? 'The invitation address changed. Check the saved address.' : label.detail
        }
      >
        <span
          data-invite-for={user.id}
          data-invite-state={unchecked ? 'unchecked' : (state ?? 'none')}
          className={cn(
            '[font-weight:700] [font-size:var(--fs-xs)]',
            label.failed ? '[color:var(--danger)]' : '[color:var(--warn)]',
            className,
          )}
        >
          {label.text}
        </span>
      </HoverTooltip>
      <SendAgain
        orgId={user.orgId}
        seat={user.id}
        email={email}
        row={row}
        waiting={waiting}
        addressHeld={addressHeld}
      />
    </>
  )
}

/** Send invitation, for a pending seat whose newest invitation email the
    hourly cap held back or that failed. It counts against the same cap, so
    until the hour frees a send it reads "Send after HH:MM" and is disabled,
    and unlocks by itself. Nothing for any other seat. The server lets only
    an org admin or whoever caused the send use it (invites.sendAgain), the
    people who see the seat's row. `waiting` disables it with WAITING, for
    a row whose page's read is not current. */
function SendAgain({
  orgId,
  seat,
  email,
  row,
  waiting = false,
  addressHeld = false,
}: {
  orgId: string
  seat: string
  email: string
  row: InviteDeliveryRow | undefined
  waiting?: boolean
  addressHeld?: boolean
}) {
  const shown = row?.state === 'held' || row?.state === 'unsent'
  // a failed send waits for the hour too, since it counts against the same cap
  const freeAt = row?.free_at ? Date.parse(row.free_at) : 0
  const now = useRenderAt(freeAt)
  const [sending, setSending] = useStateS(false)
  const capped = freeAt > now
  const disabled = !shown || waiting || addressHeld || capped || sending
  const focused = useRefS<{ button: HTMLButtonElement; group: Element } | null>(null)
  React.useLayoutEffect(() => {
    if (!disabled || !focused.current) return
    const { button, group } = focused.current
    focused.current = null
    if (document.activeElement !== button && document.activeElement !== document.body) return
    restoreFocus(
      group.querySelector<HTMLInputElement>(
        'input[data-user-email]:enabled, input[data-invite-email]:enabled',
      ) ??
        group.querySelector<HTMLInputElement>(
          'input[data-user-name]:enabled, input[data-plannable-for]:enabled',
        ) ??
        group.closest('.settings-shell')?.querySelector<HTMLElement>('[data-settings-back]'),
    )
  }, [disabled])
  if (!shown) return null
  return (
    <HoverTooltip
      content={
        waiting
          ? WAITING
          : addressHeld
            ? 'Check the invitation address first.'
            : capped
              ? `Available after ${fmtTime(new Date(freeAt))}`
              : 'Email the invitation again'
      }
    >
      <Button
        type="button"
        variant="unstyled"
        data-invite-again={seat}
        {...(waiting ? { 'data-user-waiting': '' } : {})}
        disabled={disabled}
        onFocusCapture={(event) => {
          const button = event.currentTarget
          const group = button.closest('[data-user-row], .settings-project-invite')
          if (group) focused.current = { button, group }
        }}
        onBlurCapture={(event) => {
          if (!event.currentTarget.disabled) focused.current = null
        }}
        onClick={(event) => {
          if (waiting || addressHeld) return
          if (event.detail > 0) focused.current = null
          setSending(true)
          void P.sendInvitationAgain(orgId, seat, email).finally(() => setSending(false))
        }}
        className="[margin-left:6px] [flex-shrink:0] [font-size:var(--fs-xs)] [font-weight:600] [color:var(--primary)] [background:none] [border:none] [padding:0] [cursor:pointer] disabled:[color:var(--text-3)] disabled:[cursor:not-allowed]"
      >
        {capped ? `Send after ${fmtTime(new Date(freeAt))}` : 'Send invitation'}
      </Button>
    </HoverTooltip>
  )
}

/** Under an invite form: the invitation email to the seat just created,
    live. Only the send to `email`, compared in its stored form, counts, so a
    correction made elsewhere is not reported as this one. A send that went
    out is toasted once, and nothing shows while one is on its way. A send
    that could not go, was held back or may not have arrived shows as a
    sentence, with Send invitation where it can go again; when the seat
    stops being pending (claimed or cancelled), the last sentence seen
    stays. It reads that one seat's row, and stops while the tab is hidden.
    Key it by seat. */
export function InviteOutcome({
  orgId,
  seat,
  email,
}: {
  orgId: string
  seat: string
  email: string
}) {
  const reads = useInviteDeliveries(orgId, [seat])
  const row = reads.rows.get(seat)
  // the row holds the address as stored (asciiEmail), so Anna@Bücher.DE
  // matches anna@xn--bcher-kva.de
  const address = asciiEmail(email)
  const ours = row?.email === address ? row : undefined
  const current = ours?.state
  const [last, setLast] = useStateS<InviteDelivery>()
  useEffectS(() => {
    if (current !== undefined) setLast(current)
  }, [current])
  // the send toasted last, by when it was reserved, which a Send invitation
  // after it changes
  const toasted = useRefS<string | null>(null)
  const sentSince = current === 'sent' ? ours?.since : undefined
  useEffectS(() => {
    if (sentSince === undefined || toasted.current === sentSince) return
    toasted.current = sentSince
    window.showToast?.(`Invitation email sent to ${email}.`)
  }, [sentSince])
  const state = current ?? last
  const freeAt = current === 'held' ? row?.free_at : undefined
  useRenderAt(freeAt ? Date.parse(freeAt) : 0)
  const label =
    state === undefined || state === 'sending' || state === 'sent'
      ? null
      : inviteLabel(state, freeAt)
  // The region is on the page before a failure's sentence arrives, empty
  // until then, so a screen reader reads the sentence (lib/announce.ts).
  return (
    <div
      data-invite-outcome={label ? state : undefined}
      role="status"
      className={cn('[font-size:var(--fs-sm)] [color:var(--danger)]', label && '[margin-top:8px]')}
    >
      {label && `${email}: ${label.detail ?? label.text}`}
      <SendAgain orgId={orgId} seat={seat} email={address} row={ours} />
    </div>
  )
}

type AddressMethod = { method: SignInMethod; expected: SignInMethod }

export type AddressChange = {
  email: string
  field: HTMLInputElement
  access: string | null
  save: (choice?: AddressMethod, accessConfirmation?: string) => void
  cancel: () => void
}

// Only unclaimed invitations can change email. Claimed seats retain the
// login address; empty or invalid edits restore the saved value, and an
// invalid one says why (P.updateUser). The typed address is a draft against
// the one it began from (lib/savedDraft.ts): the server's refusal keeps it,
// and an address changed elsewhere while it is typed shows under it, and
// nothing saves until Use saved or Keep mine. `waiting` shows the address
// read-only while the page's read is not current; `onUnsaved` hears whether
// the field holds its row until the address on screen matches the row
// and the server has answered the save (useHeldRow).
export function UserEmail({
  user,
  domains,
  invitation,
  waiting = false,
  beforeSave,
  onUnsaved,
  onAccepted,
}: {
  user: ShownPerson
  domains: InviteDomains
  invitation: ReturnType<typeof useInvitationCheck>
  waiting?: boolean
  beforeSave: (change: AddressChange) => void
  onUnsaved?: (id: string, unsaved: boolean) => void
  onAccepted?: OnAccepted
}) {
  const canEdit = !DEMO_MODE && P.isAdmin() && user.pending && !waiting
  const draft = useSavedDraft(`${user.id}:email`, user.email, EMAIL, 'email', !canEdit)
  const unresolved = draft.unsaved || !draft.isSaved(draft.text)
  const { send, held, sending } = useHeldRow(user.id, unresolved, onUnsaved)
  const hintId = React.useId()
  const [checking, setChecking] = useStateS(false)
  const check = useRefS(0)
  const cancelCheck = () => {
    check.current++
    setChecking(false)
  }
  const write = (
    next: string,
    email: string | null,
    choice?: AddressMethod,
    accessConfirmation?: string,
  ) => {
    const save = draft.save(next).as('email')
    const patch: UserPatch = { email: next }
    const fields: Partial<SettingsPersonRow> = { email }
    if (choice) {
      save.seen.sign_in_method = choice.expected
      patch.signInMethod = choice.method
      fields.sign_in_method = choice.method
      fields.sign_in_locked = undefined
      fields.sign_in_fallback = undefined
    }
    if (
      !send(save, (sent) =>
        P.updateUser(
          user.id,
          patch,
          learning(sent, fields, onAccepted),
          user,
          domains.required,
          accessConfirmation,
        ),
      )
    )
      draft.discard()
  }
  const checked = useLatest(
    (field: HTMLInputElement, previous: ShownPerson, email: string, access: string | null) => {
      if (
        !draft.unsaved ||
        draft.conflict ||
        user.email !== previous.email ||
        user.orgId !== previous.orgId ||
        !invitation.current(email) ||
        P.refusePausedEdit()
      )
        return
      beforeSave({
        email,
        field,
        access,
        save: (choice, confirmation) => write(draft.text.trim(), email, choice, confirmation),
        cancel: draft.discard,
      })
    },
  )
  const commit = async (event: React.FocusEvent<HTMLInputElement>) => {
    const next = draft.text.trim()
    if (next === '' || draft.isSaved(next)) return draft.showSaved()
    if (!draft.unsaved || draft.conflict || P.refusePausedEdit()) return
    const email = cleanEmail(next)
    if (!email) return write(next, null)
    if (!invitation.current(email)) return
    const field = event.currentTarget
    const request = ++check.current
    setChecking(true)
    let access: string | null
    try {
      access = await convex.query(api.profiles.invitationAccess, {
        org_id: user.orgId,
        profile_id: user.id,
        email: user.email ?? null,
        new_email: email,
      })
    } catch (cause) {
      if (request !== check.current || !field.isConnected) return
      const message = cause instanceof ConvexError ? cause.data?.message : null
      window.showToast?.(
        typeof message === 'string' ? message : 'Couldn’t check invitation access. Try again.',
        'error',
      )
      if (document.activeElement === document.body) restoreFocus(field)
      return
    } finally {
      if (request === check.current) setChecking(false)
    }
    if (request === check.current && field.isConnected) checked(field, user, email, access)
  }
  if (!canEdit) {
    const line = (
      <div
        data-user-email={user.id}
        {...(waiting ? { 'data-user-waiting': '' } : {})}
        className="[display:flex] [align-items:baseline] [min-width:0] [padding-left:6px] [font-size:var(--fs-xs)] [color:var(--text-2)] [white-space:nowrap]"
      >
        <span className="[min-width:0] [overflow:hidden] [text-overflow:ellipsis]">
          {DEMO_MODE ? 'Fictional teammate' : user.email || 'no email address'}
        </span>
        {user.pending && (
          <InviteLabel
            user={user}
            waiting={waiting}
            className="[margin-left:6px] [flex-shrink:0]"
          />
        )}
      </div>
    )
    return waiting ? <HoverTooltip content={WAITING}>{line}</HoverTooltip> : line
  }
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <Input
          value={draft.text}
          onFocus={cancelCheck}
          onChange={(e) => {
            cancelCheck()
            if (!unresolved) invitation.begin()
            draft.edit(e.target.value)
          }}
          onBlur={commit}
          data-user-email={user.id}
          aria-label={`Email address for ${user.name}`}
          aria-describedby={draft.conflict ? draft.conflictId : held ? hintId : undefined}
          type="email"
          spellCheck={false}
          autoCapitalize="off"
          placeholder="Email address"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              e.currentTarget.blur()
            }
            if (e.key === 'Escape') {
              // rendered before the blur, whose save then finds nothing typed
              flushSync(draft.discard)
              e.currentTarget.blur()
            }
          }}
          className="h-control-xs min-w-0 flex-[1_1_10rem] border-transparent bg-transparent px-[5px] py-0 font-sans text-sm text-text-1 hover:border-border focus:bg-hover"
        />
        <InviteLabel user={user} addressHeld={held} className="min-w-0 pl-1.5 wrap-anywhere" />
      </div>
      <div className="pl-[5px]">
        <DraftConflictLine draft={draft} text={EMAIL.text} compact />
        {held && !draft.conflict && (
          <p id={hintId} className="mt-1 text-xs text-text-2">
            {checking
              ? 'Checking invitation access…'
              : sending || !draft.unsaved
                ? 'Saving address…'
                : 'Save the address or clear the field to restore the saved address.'}
          </p>
        )}
      </div>
    </div>
  )
}

/** What a plannable hours field's tooltip says to someone who may edit it. */
export const PLANNABLE_HOURS_HINT =
  'Weekly time for project work, excluding meetings and other commitments. Shared across projects.'

/** How the plannable hours field shows and compares hours: a seat that
    stores none plans the default week. */
const HOURS = wholeNumber<number | null>(DEFAULT_PLANNABLE_HOURS)

// Capacity commits whole hours on blur (LIMITS.plannableHours); an empty edit
// restores the saved value, and one outside the range stays typed and invalid
// with the range's sentence. The typed hours are a draft against the hours
// they began from (lib/savedDraft.ts): hours changed elsewhere meanwhile show
// under the field, and nothing saves until Use saved or Keep mine. Team
// leaders may edit this field, not other profile data. `user` is the person
// as the row showed them, which the save sends (P.updateUser) whether or
// not the store holds them; `waiting` keeps it off while the page's read is
// not current, which says so. `onUnsaved` hears
// whether the field holds its row, with unsaved hours or a save the server
// has not answered (useHeldRow), so a list can keep the row on screen while
// a search would hide it.
export function PlannableHoursInput({
  user,
  canEdit,
  readOnly = false,
  waiting = false,
  onUnsaved,
  onAccepted,
}: {
  user: ShownPerson
  canEdit: boolean
  readOnly?: boolean
  waiting?: boolean
  onUnsaved?: (id: string, unsaved: boolean, saving: boolean) => void
  onAccepted?: OnAccepted
}) {
  const draft = useSavedDraft(
    `${user.id}:plannable_hours`,
    user.plannableHours,
    HOURS,
    'plannable hours',
    !canEdit || user.isAgent,
  )
  const { send } = useHeldRow(user.id, draft.unsaved, onUnsaved)
  // a number refused on blur stays typed and marked until it changes, or
  // its draft goes (Use saved, Discard)
  const [refused, setRefused] = useStateS(false)
  // Agents have unlimited capacity and cannot receive a weekly-hour value.
  if (user.isAgent) {
    return (
      <span
        data-plannable-unbounded={user.id}
        className="[flex-shrink:0] [font-size:var(--fs-xs)] [color:var(--text-2)] [font-style:italic]"
      >
        no weekly limit
      </span>
    )
  }
  const inputId = `plannable-hours-${user.id}`
  const commit = () => {
    if (readOnly) return
    const raw = draft.text.trim()
    if (!raw || draft.isSaved(raw)) return draft.showSaved()
    const h = wholeIn(LIMITS.plannableHours, raw)
    if (h === null) {
      setRefused(true)
      window.showToast?.(limitSentence(LIMITS.plannableHours), 'error')
      return
    }
    // a conflict waits for Use saved or Keep mine; a pause keeps the hours
    if (draft.conflict || P.refusePausedEdit()) return
    send(draft.save(h).as('plannable_hours'), (save) =>
      P.updateUser(
        user.id,
        { plannableHours: h },
        learning(save, { plannable_hours: h }, onAccepted),
        user,
      ),
    )
    window.showToast?.(`${user.name} plans ${h} h per week`)
  }
  return (
    <div className="flex max-w-[180px] shrink-0 flex-col items-end">
      <HoverTooltip
        content={
          waiting
            ? WAITING
            : canEdit
              ? PLANNABLE_HOURS_HINT
              : 'Only an organization admin or one of this person’s team leaders can change these hours.'
        }
      >
        <label
          htmlFor={inputId}
          style={{ cursor: canEdit ? 'text' : 'default' }}
          className="[display:flex] [align-items:center] [gap:8px] [flex-shrink:0] [font-size:var(--fs-xs)] [color:var(--text-2)]"
        >
          <Input
            id={inputId}
            type="number"
            min={LIMITS.plannableHours.min}
            max={LIMITS.plannableHours.max}
            step={1}
            data-plannable-for={user.id}
            aria-label={`Plannable hours per week for ${user.name}`}
            aria-invalid={(refused && draft.unsaved) || undefined}
            aria-describedby={draft.conflict ? draft.conflictId : undefined}
            value={draft.text}
            disabled={!canEdit}
            readOnly={readOnly}
            onChange={(e) => {
              setRefused(false)
              draft.edit(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            onBlur={commit}
            style={{ opacity: canEdit ? 1 : 0.55 }}
            className="h-control-sm w-[48px] bg-surface-1 px-1.5 text-right text-sm font-sans text-text-1"
          />
          h/wk
        </label>
      </HoverTooltip>
      <DraftConflictLine draft={draft} text={HOURS.text} compact end />
    </div>
  )
}

/* The roster's "Can create projects" column, shown only while the org's
   setting is Selected users. Every desktop row gets a cell of the same width
   right before the role select, so the column lines up under its one header
   label. An active standard user, person or agent, gets a checkbox in it,
   and an active org admin a ticked one that cannot be changed
   (projectRightBox). The phone's user page shows a single row without the
   header, so there the checkbox carries a visible label and the empty cell
   is left out. `waiting` turns the checkbox off with WAITING while the
   page's read is not current. A click while an earlier one's write waits
   sends the change from what the box showed, so a reversal goes out too,
   checked against the earlier write's value. */
export function ProjectRightCell({
  user,
  domains,
  sending,
  addressHeld,
  labelled,
  waiting = false,
  onAccepted,
}: {
  user: ShownPerson
  domains: InviteDomains
  sending: (on: boolean) => () => void
  addressHeld: boolean
  labelled: boolean
  waiting?: boolean
  onAccepted?: OnAccepted
}) {
  const box = projectRightBox(user, P.org.projectCreators)
  const inputId = `can-create-projects-${user.id}`
  const checked = box === 'locked' || !!user.canCreateProjects
  const grantBlocked = user.pending && (addressHeld || !domains.ready)
  const locked = box === 'locked' || waiting || (!checked && grantBlocked)
  const focus = useAccessFocus(!checked && grantBlocked)
  const invitation = useInvitationCheck(user, domains)
  if (labelled && box === null) return null
  return (
    <div
      data-project-right-cell={user.id}
      className={cn('flex shrink-0 justify-center', !labelled && 'w-[112px]')}
    >
      {box && (
        <label
          htmlFor={inputId}
          {...invitation.menu}
          className={cn(
            'flex items-center gap-1.5 text-sm text-text-2',
            !locked && 'cursor-pointer',
          )}
        >
          <Checkbox
            id={inputId}
            {...focus}
            data-can-create-projects={user.id}
            aria-label={`${user.name} can create projects`}
            checked={checked}
            disabled={locked}
            title={waiting ? WAITING : undefined}
            onCheckedChange={(next) => {
              const on = next === true
              if (waiting || (on && grantBlocked) || P.refusePausedEdit()) return
              if (on ? !invitation.current() : !invitation.currentRecipient()) return
              const settle = sending(on)
              const save = learning({ onSettled: settle }, { can_create_projects: on }, onAccepted)
              const required = on && user.pending ? domains.required : undefined
              if (!P.updateUser(user.id, { canCreateProjects: on }, save, user, required)) settle()
              window.showToast?.(
                on
                  ? `${user.name} can create projects`
                  : `${user.name} can no longer create projects`,
              )
            }}
            className="enabled:cursor-pointer"
          />
          {labelled && 'Can create projects'}
        </label>
      )}
    </div>
  )
}

/* The column's label, one row above the roster. It repeats a row's frame,
   padding and gap and the fixed widths right of the column (the role select
   and the remove button), so the label sits over every row's cell. Each
   checkbox names itself, so the label is hidden from assistive tech. */
export function ProjectRightHeader() {
  return (
    <div
      data-project-creators-header
      aria-hidden="true"
      className="-mb-0.5 flex items-end gap-2 px-[9px]"
    >
      <div className="min-w-0 flex-1" />
      <div className="w-[112px] shrink-0 text-center text-xs leading-none font-semibold text-text-2">
        Can create projects
      </div>
      <div className="w-[132px] shrink-0" />
      <div className="w-control-sm shrink-0" />
    </div>
  )
}

// Role and active status share one selector; deactivation removes access.
// `waiting` shows the role, unchangeable, while the page's read is not
// current. A choice sends only what differs from the row shown, and
// `onAccepted` hears just that once the server accepted it: the role with
// the project right a role change clears (convex/lib/projectCreators.ts
// projectRightAfterUpdate), the reactivation, or both. So a deactivation
// and a role change sent before either answers leave the row inactive
// with the new role, as the server does.
export function UserRoleSelect({
  user,
  domains,
  addressHeld,
  isSelf,
  lastAdmin,
  waiting = false,
  onAccepted,
}: {
  user: ShownPerson
  domains: InviteDomains
  addressHeld: boolean
  isSelf: boolean
  lastAdmin: boolean
  waiting?: boolean
  onAccepted?: OnAccepted
}) {
  const invitation = useInvitationCheck(user, domains)
  const deactivating = useRefS<{ user: ShownPerson; count: number } | null>(null)
  const value = !user.active
    ? 'inactive'
    : user.orgRole === 'admin'
      ? 'admin'
      : user.orgRole === 'viewer'
        ? 'viewer'
        : 'user'
  // Agents can be viewers, but admin access would bypass project grants and
  // is refused by the server.
  const canBeAdmin = !user.isAgent
  const disabled = lastAdmin || waiting || (addressHeld && !user.active)
  const focus = useAccessFocus(addressHeld && !user.active)
  const title = waiting
    ? WAITING
    : lastAdmin
      ? 'Add another organization admin before changing this role.'
      : isSelf
        ? 'You cannot deactivate your own account.'
        : user.isAgent
          ? 'Agents cannot be organization admins.'
          : undefined
  return (
    <NativeSelect
      data-user-role={user.id}
      aria-label={`Organization role for ${user.name}`}
      value={value}
      disabled={disabled}
      title={title}
      {...focus}
      {...invitation.menu}
      onChange={(e) => {
        if (lastAdmin || waiting) return
        const v = e.target.value as UserPatch['orgRole'] | 'inactive'
        // The viewer guard refuses someone who leads a project or a team;
        // the toast names what to hand over first. Reactivation contributes
        // to the billable user count at the next monthly renewal.
        if (v === 'inactive') {
          if (!invitation.currentRecipient()) return
          if (!deactivating.current || !sameRecipient(deactivating.current.user, user)) {
            deactivating.current = { user, count: 0 }
          }
          const sent = deactivating.current
          sent.count++
          const settle = () => {
            sent.count--
            if (!sent.count && deactivating.current === sent) deactivating.current = null
          }
          const save = learning({ onSettled: settle }, { active: false }, onAccepted)
          if (!P.updateUser(user.id, { active: false }, save, user)) settle()
        } else {
          if (addressHeld || !invitation.current()) return
          const patch: UserPatch = {}
          const fields: Partial<SettingsPersonRow> = {}
          if (v !== user.orgRole) {
            patch.orgRole = v
            fields.org_role = v
            fields.can_create_projects =
              projectRightAfterUpdate(
                { org_role: user.orgRole, can_create_projects: user.canCreateProjects },
                { org_role: v },
              ) === true
          }
          if (!user.active) {
            patch.active = true
            fields.active = true
          }
          const expected =
            deactivating.current && sameRecipient(deactivating.current.user, user)
              ? { ...user, active: false }
              : user
          P.updateUser(user.id, patch, learning({}, fields, onAccepted), expected, domains.required)
        }
      }}
      style={{ opacity: disabled ? 0.55 : 1 }}
      className="h-control-sm w-[132px] shrink-0 bg-surface-1 text-sm font-sans"
    >
      {canBeAdmin && (
        <option value="admin" disabled={addressHeld && value !== 'admin'}>
          {ORG_ROLE_LABELS.admin}
        </option>
      )}
      <option value="user" disabled={addressHeld && value !== 'user'}>
        {ORG_ROLE_LABELS.user}
      </option>
      <option value="viewer" disabled={addressHeld && value !== 'viewer'}>
        {ORG_ROLE_LABELS.viewer}
      </option>
      {/* never offered on your own row: it takes effect at once and there is
          nobody left signed in to undo it */}
      {!isSelf && <option value="inactive">Inactive</option>}
    </NativeSelect>
  )
}
