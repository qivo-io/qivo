/* An organization's People card. It lists everyone with a seat, signed in or
   invited, with role changes, invitation actions and the signed-in rescue
   actions. Guests get access from project settings, so their rows have no
   role control and no invitation actions. A signed-in guest keeps Recovery
   link and Ban. */
import { UserPlus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { messages, useText } from '@/i18n/text'
import { restoreFocus } from '@/lib/focusVisibility'
import { ORG_ROLE_LABELS } from '@/lib/orgRoles'
import { beginUpdateBlock, useUpdateBlocker } from '@/lib/updateSafety'
import { UserActions } from '../actions'
import {
  cancelInvite,
  fmtWhen,
  type InviteRole,
  inviteLink,
  isBanned,
  type OrgMember,
  resendInvite,
  roleTarget,
  setMemberRole,
} from '../api'
import type { BeginRecoveryLink } from '../recoveryLink'
import { Badge, ConfirmAction, StableLabel } from '../ui'
import { useLinkCopy } from '../useLinkCopy'
import { EditInviteDialog, InvitePeopleDialog } from './InviteDialogs'
import { LockedRole, RoleSelect } from './RoleControls'

const inviteText = messages('adminOrgs')

export type PeopleError = string | { key: 'copyError' }

export function OrgPeople({
  orgId,
  orgName,
  members,
  onChanged,
  beginLink,
  error,
  setError,
}: {
  orgId: string
  orgName: string
  members: OrgMember[]
  /* Reloads the organization. Resolves once the page shows the change. */
  onChanged: () => Promise<void>
  beginLink: BeginRecoveryLink
  /* The section's refusal, which the page also clears when the operator
     starts break-glass access. */
  error: PeopleError
  setError: (message: PeopleError) => void
}) {
  const t = useText('adminOrgs')
  const [inviting, setInviting] = useState(false)
  const [editing, setEditing] = useState<OrgMember | null>(null)
  const admins = members.filter((m) => m.org_role === 'admin' && m.active)
  /* The only active org admin keeps the role, and their invitation stays
     while anyone else is in the organization (convex/adminOrgs.ts). */
  const soleAdmin = admins.length === 1 ? admins[0].profile_id : null
  /* An earlier refusal no longer applies once the operator starts on
     something else. */
  const openInvite = () => {
    setError('')
    setInviting(true)
  }
  const openEdit = (member: OrgMember) => {
    setError('')
    setEditing(member)
  }

  return (
    <Card data-org-people="" className="min-w-0 gap-0 overflow-hidden py-0 shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border py-2.5 pr-2.5 pl-3">
        <h2 className="text-md font-semibold">{t('people')}</h2>
        <Button type="button" size="sm" onClick={openInvite}>
          <UserPlus />
          {t('invitePeople')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="border-b border-border px-3 py-2.5 text-sm text-danger">
          {typeof error === 'string' ? error : t(error.key)}
        </p>
      )}
      <Table className="min-w-[900px]">
        <TableHeader>
          <TableRow>
            <TableHead>{t('name')}</TableHead>
            <TableHead>{t('email')}</TableHead>
            <TableHead>{t('role')}</TableHead>
            <TableHead>{t('status')}</TableHead>
            <TableHead>
              <span className="sr-only">{t('actions')}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="py-8 text-center text-sm text-text-2">
                {t('noPeople')}
              </TableCell>
            </TableRow>
          )}
          {members.map((m) => (
            <PersonRow
              key={m.profile_id}
              member={m}
              soleAdmin={m.profile_id === soleAdmin}
              alone={members.length === 1}
              onChanged={onChanged}
              onEdit={() => openEdit(m)}
              beginLink={beginLink}
              onError={setError}
            />
          ))}
        </TableBody>
      </Table>
      {inviting && (
        <InvitePeopleDialog
          orgId={orgId}
          orgName={orgName}
          adminFirst={admins.length === 0}
          onClose={() => setInviting(false)}
          onInvited={async () => {
            await onChanged()
            setInviting(false)
          }}
        />
      )}
      {editing && (
        <EditInviteDialog
          orgId={orgId}
          orgName={orgName}
          member={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            await onChanged()
            setEditing(null)
          }}
        />
      )}
    </Card>
  )
}

/* The first control a keyboard can reach in `scope`. */
const firstControl = (scope: Element | null | undefined) =>
  scope?.querySelector<HTMLElement>(
    'select:not(:disabled), button:not(:disabled), [tabindex="0"]',
  ) ?? null

const focusLost = () => document.activeElement === null || document.activeElement === document.body

/* What the person's seat is doing now. */
function PersonStatus({ member: m }: { member: OrgMember }) {
  const t = useText('adminOrgs')
  let text = t('invited')
  let danger = false
  if (m.kind === 'agent') text = m.active === false ? t('agentInactive') : t('agent')
  else if (!m.active) text = t('inactive')
  else if (m.has_login)
    text = m.last_sign_in_at ? t('signedInAt', { when: fmtWhen(m.last_sign_in_at) }) : t('signedIn')
  else if (m.invite?.sent) text = t('invitedSent', { when: fmtWhen(m.invite.at) })
  else if (m.invite) {
    text = t('invitedNotSent')
    danger = true
  }
  return (
    <span className="inline-flex items-center gap-2 text-sm">
      <span className={danger ? 'text-danger' : 'text-text-1'}>{text}</span>
      {isBanned(m.banned_until) && <Badge kind="danger">{t('bannedBadge')}</Badge>}
    </span>
  )
}

function PersonRow({
  member: m,
  soleAdmin,
  alone,
  onChanged,
  onEdit,
  beginLink,
  onError,
}: {
  member: OrgMember
  /* The organization's only active org admin. */
  soleAdmin: boolean
  /* Nobody else is in the organization. */
  alone: boolean
  onChanged: () => Promise<void>
  onEdit: () => void
  beginLink: BeginRecoveryLink
  onError: (message: PeopleError) => void
}) {
  const t = useText('adminOrgs')
  const [busy, setBusy] = useState('')
  const [pendingRole, setPendingRole] = useState<InviteRole | null>(null)
  const { profile_id, email } = m
  const at = m.invite?.at
  const getLink = useCallback(async () => {
    if (!email || !at) throw new Error(inviteText('inviteMissing'))
    return inviteLink({ profile_id, email, at })
  }, [profile_id, email, at])
  const { copy, copied } = useLinkCopy(getLink)
  const rowRef = useRef<HTMLTableRowElement>(null)
  const targetKey = JSON.stringify(roleTarget(m))
  const roleHadFocus = useRef(false)
  const roleCell = useCallback((cell: HTMLTableCellElement | null) => {
    if (!cell) return
    if (roleHadFocus.current && focusLost()) {
      restoreFocus(
        firstControl(cell.parentElement) ?? firstControl(cell.closest('[data-org-people]')),
      )
    }
    return () => {
      roleHadFocus.current = cell.contains(document.activeElement)
    }
  }, [])
  /* A write disables the row's controls, which drops keyboard focus. These
     remember the focused control to return to afterwards, and where to go
     when a cancelled invite takes the row away. */
  const returnFocus = useRef<HTMLElement | null>(null)
  const fallbackFocus = useRef<() => HTMLElement | null>(() => null)
  useUpdateBlocker(busy !== '')
  useEffect(() => {
    const target = returnFocus.current
    if (busy !== '' || !target) return
    returnFocus.current = null
    if (focusLost()) restoreFocus(target.isConnected ? target : fallbackFocus.current())
  }, [busy])
  useEffect(
    () => () => {
      if (returnFocus.current && focusLost()) restoreFocus(fallbackFocus.current())
    },
    [],
  )

  const run = (label: string, work: () => Promise<unknown>) => {
    const row = rowRef.current
    // A pick from a select's open list leaves focus on the option.
    const active = document.activeElement?.closest<HTMLElement>('select') ?? document.activeElement
    returnFocus.current = active instanceof HTMLElement && row?.contains(active) ? active : null
    const neighbor = row?.nextElementSibling ?? row?.previousElementSibling
    const card = row?.closest('[data-org-people]')
    fallbackFocus.current = () =>
      firstControl(rowRef.current) ?? firstControl(neighbor) ?? firstControl(card)
    const release = beginUpdateBlock()
    setBusy(label)
    onError('')
    work()
      .then(() => (label === 'copy' ? undefined : onChanged()))
      .catch((cause: Error) => onError(cause.message))
      .finally(() => {
        setBusy('')
        setPendingRole(null)
        release()
      })
  }

  const copyLink = () => {
    run('copy', () => copy(() => onError({ key: 'copyError' })))
  }

  const pending = m.kind === 'person' && !m.has_login && m.active && m.org_role !== 'guest'
  const cancelBlocked = soleAdmin && !alone
  return (
    <TableRow ref={rowRef} data-person={m.email ?? m.profile_id}>
      <TableCell className="font-semibold">{m.name}</TableCell>
      <TableCell className="text-sm text-text-1">{m.email}</TableCell>
      <TableCell key={targetKey} ref={roleCell}>
        {m.org_role === 'guest' ? (
          <Badge kind="muted">{ORG_ROLE_LABELS.guest}</Badge>
        ) : soleAdmin ? (
          <LockedRole title={t('anotherAdmin')} className="w-[148px]" />
        ) : (
          <RoleSelect
            aria-label={t('roleFor', { name: m.name })}
            value={pendingRole ?? m.org_role}
            agent={m.kind === 'agent'}
            disabled={busy !== ''}
            className="w-[148px]"
            onChange={(role) => {
              setPendingRole(role)
              run('role', () => setMemberRole(m, role))
            }}
          />
        )}
      </TableCell>
      <TableCell>
        <PersonStatus member={m} />
      </TableCell>
      <TableCell className="text-right">
        {m.has_login ? (
          <UserActions
            email={m.email}
            profileId={m.profile_id}
            hasLogin={m.has_login}
            banned={isBanned(m.banned_until)}
            ownLogin={m.own_login}
            beginLink={beginLink}
            onChanged={() => void onChanged()}
            onError={onError}
          />
        ) : (
          pending && (
            <span className="inline-flex flex-wrap justify-end gap-2">
              {email && m.invite && !m.invite.sent && (
                <Button
                  type="button"
                  size="sm"
                  className="px-2"
                  disabled={busy !== ''}
                  onClick={copyLink}
                >
                  <StableLabel
                    labels={[t('copyLink'), t('copying'), t('copied')]}
                    current={busy === 'copy' ? t('copying') : copied ? t('copied') : t('copyLink')}
                  />
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                className="px-2"
                disabled={busy !== ''}
                onClick={onEdit}
              >
                {t('edit')}
              </Button>
              {email && (
                <Button
                  type="button"
                  size="sm"
                  className="px-2"
                  disabled={busy !== ''}
                  onClick={() => run('resend', () => resendInvite(profile_id, email))}
                >
                  <StableLabel
                    labels={[t('resend'), t('sending')]}
                    current={busy === 'resend' ? t('sending') : t('resend')}
                  />
                </Button>
              )}
              <ConfirmAction
                confirmKey={targetKey}
                label={t('cancelInvite')}
                confirmLabel={t('confirmCancel')}
                busyLabel={t('cancelling')}
                busy={busy === 'cancel'}
                disabled={busy !== ''}
                blockedReason={cancelBlocked ? t('anotherAdmin') : undefined}
                onConfirm={() => run('cancel', () => cancelInvite(m))}
              />
            </span>
          )
        )}
      </TableCell>
    </TableRow>
  )
}
