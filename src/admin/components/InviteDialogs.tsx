import { Plus, X } from 'lucide-react'
import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { InviteMethod, InviteMethodError } from '@/components/InviteMethod'
import { LimitedInput } from '@/components/LimitedField'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { billingDate, billingUserPrice, FREE_PLAN_TERMS } from '@/lib/billingDisplay'
import { pasteIntoEmail, pasteIntoName } from '@/lib/contactPaste'
import { overLimit } from '@/lib/fieldLimits'
import { restoreFocus } from '@/lib/focusVisibility'
import { useFocusWhenGone } from '@/lib/focusWhenGone'
import { personalMethod, useInviteDomains } from '@/lib/inviteMethods'
import { beginUpdateBlock, useUpdateBlocker } from '@/lib/updateSafety'
import { cn } from '@/lib/utils'
import { FREE_PLAN_ID } from '../../../convex/lib/billingAccess'
import { LIMITS } from '../../../convex/lib/limits'
import type { SignInMethod } from '../../../convex/lib/signInPolicy'
import {
  type BillingPlans,
  checkAddress,
  checkPeople,
  createOrganization,
  editInvite,
  invitationAccess,
  invitePeople,
  listPlans,
  type OrgMember,
  type PeopleCheck,
  suggestAddress,
} from '../api'
import { beginChange } from '../convex'
import {
  addressIssue,
  addressMessage,
  asciiEmail,
  cleanAddress,
  cleanEmail,
  cleanName,
  conflictMessage,
  createLabel,
  emailProblem,
  FREE_MONTHS,
  freeUntil,
  isBlankRow,
  isCompleteRow,
  nameProblem,
  type PeopleReview,
  type PersonDraft,
  reviewPeople,
  sendLabel,
} from '../invites'
import { LockedRole, RoleSelect } from './RoleControls'

/* A field name over its control, as FieldLabel draws it on settings pages. */
const LABEL = 'mb-2 block text-sm leading-5 text-text-1'
const HINT = 'text-sm text-text-2'
const ERROR = 'text-sm text-danger'
const ROW =
  'grid grid-cols-[minmax(0,1fr)_2rem] items-center gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_10rem_9rem_2rem]'

/* Email fields are plain text with the email keyboard, so the browser's
   own email check never stops the form with its own message.
   cleanEmail (convex/lib/email.ts) is the only rule, the dialog shows its
   sentence, and it writes a Unicode domain as punycode, the form the server
   stores. */
const EMAIL_INPUT = {
  type: 'text',
  inputMode: 'email',
  autoComplete: 'off',
  autoCapitalize: 'off',
  spellCheck: false,
} as const

type Plan = BillingPlans['plans'][number]

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const planLabel = (plan: Plan) =>
  `${plan.name}, ${billingUserPrice(plan)}, ${plan.minimum_seats}-user minimum`

/* `value`, once it has stopped changing for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

const byEmail = (list: PeopleCheck[]): ReadonlyMap<string, PeopleCheck> =>
  new Map(list.map((check) => [check.email, check]))

/* The ids a field's aria-describedby lists for its FieldNote. */
const noteIds = (id: string) => `${id}-error ${id}-hint`

/* The line under a field. An error takes the hint's place. Errors often come
   from a check that finishes after typing stops, so the error slot is a live
   region that is always present, and a screen reader hears each one. */
function FieldNote({
  id,
  error,
  hint,
  className,
}: {
  id: string
  error: string
  hint?: string
  className?: string
}) {
  return (
    <>
      <div id={`${id}-error`} aria-live="polite">
        {error && <p className={cn(ERROR, className)}>{error}</p>}
      </div>
      {!error && hint && (
        <p id={`${id}-hint`} className={cn(HINT, className)}>
          {hint}
        </p>
      )}
    </>
  )
}

/* ------------------------------------------------------------- person rows */

/* The rows of a people dialog, their review and the live address checks.
   `adminFirst` locks row 1 to Org admin. Omit orgId for an organization that
   does not exist yet. */
function usePeopleRows({
  adminFirst,
  orgId,
  adminMethod,
}: {
  adminFirst: boolean
  orgId?: string
  adminMethod?: SignInMethod
}) {
  const domains = useInviteDomains(orgId, true)
  const nextId = useRef(1)
  const [rows, setRows] = useState<PersonDraft[]>(() => [
    { id: 0, name: '', email: '', role: adminFirst ? 'admin' : 'user' },
  ])
  const [touched, setTouched] = useState<ReadonlySet<number>>(() => new Set())
  const [addedId, setAddedId] = useState<number | null>(null)
  const [checks, setChecks] = useState<ReadonlyMap<string, PeopleCheck>>(() => new Map())

  const emails = [
    ...new Set(rows.map((row) => cleanEmail(row.email)).filter((e) => e !== null)),
  ].sort()
  const settled = useSettled(emails.join('\n'), 300)
  useEffect(() => {
    if (settled === '') {
      setChecks(new Map())
      return
    }
    let active = true
    checkPeople(settled.split('\n'), orgId)
      .then((list) => {
        if (active) setChecks(byEmail(list))
      })
      // The check before sending repeats this and reports its own failure.
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [settled, orgId])

  const required = (row: PersonDraft) =>
    row.role === 'admin' && adminMethod ? adminMethod : domains.required(row.email)
  const drafts = rows.map((row) => (required(row) ? { ...row, sign_in_method: undefined } : row))
  const review = reviewPeople(drafts, { adminFirst, checks })
  return {
    rows,
    required,
    adminMethod,
    domains,
    review,
    touched,
    addedId,
    dirty: rows.length > 1 || rows.some((row) => !isBlankRow(row) || !!row.sign_in_method),
    update(id: number, patch: Partial<Omit<PersonDraft, 'id'>>) {
      setRows((all) => all.map((row) => (row.id === id ? { ...row, ...patch } : row)))
    },
    add() {
      const id = nextId.current++
      setRows((all) => [...all, { id, name: '', email: '', role: 'user' }])
      setAddedId(id)
    },
    remove(id: number) {
      setRows((all) => all.filter((row) => row.id !== id))
    },
    /* The operator left the row or pressed Enter in it, so an incomplete
       row may say what it is missing. */
    leave(id: number) {
      setTouched((all) => (all.has(id) ? all : new Set(all).add(id)))
    },
    /* Checks the addresses again right before sending, so a conflict that
       arose since the live check reads the same way under its row. */
    async recheck(): Promise<PeopleReview> {
      if (emails.length === 0) return review
      const fresh = byEmail(await checkPeople(emails, orgId))
      setChecks(fresh)
      return reviewPeople(drafts, { adminFirst, checks: fresh })
    },
  }
}

type PeopleRowsState = ReturnType<typeof usePeopleRows>

function PeopleRows({
  people,
  lockFirst,
  disabled,
}: {
  people: PeopleRowsState
  lockFirst: boolean
  disabled: boolean
}) {
  const ids = useId()
  const { rows, review } = people
  const firstReady = isCompleteRow(rows[0])
  const firstHint = [
    lockFirst ? 'The first person must be an org admin.' : '',
    firstReady ? '' : 'Fill in this row to add more people.',
  ]
    .filter(Boolean)
    .join(' ')
  const fieldId = (field: 'name' | 'email' | 'method', id: number) => `${ids}-${field}-${id}`

  /* Removing a row takes its focused button away, so focus moves to the row
     above, or to the row that takes the first row's place. */
  const remove = (index: number) => {
    const above = rows[index - 1]
    const below = rows[index + 1]
    const next = above ? fieldId('email', above.id) : below ? fieldId('name', below.id) : null
    if (next) document.getElementById(next)?.focus()
    people.remove(rows[index].id)
  }

  return (
    <div>
      <div aria-hidden="true" className={cn(ROW, 'mb-2 hidden text-sm text-text-1 md:grid')}>
        <span>Name</span>
        <span>Email address</span>
        <span>Role</span>
        <span>Sign-in method</span>
        <span />
      </div>
      <div className="space-y-3">
        {rows.map((row, i) => {
          const issue = review.issues[i]
          const shown = issue && (!issue.incomplete || people.touched.has(row.id)) ? issue : null
          const noteId = `${ids}-note-${row.id}`
          const locked = lockFirst && i === 0
          const method = people.required(row)
          const person = `person ${i + 1}`
          return (
            <div
              key={row.id}
              data-person-row=""
              className="border-border max-md:not-first:border-t max-md:not-first:pt-3"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) people.leave(row.id)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
                  people.leave(row.id)
              }}
            >
              <div className={ROW}>
                <LimitedInput
                  limit={LIMITS.personName}
                  clean={cleanName}
                  id={fieldId('name', row.id)}
                  value={row.name}
                  onChange={(event) => people.update(row.id, { name: event.target.value })}
                  onPaste={(event) =>
                    pasteIntoName(event, row.email, (patch) => people.update(row.id, patch))
                  }
                  placeholder="Full name"
                  aria-label={`Name, ${person}`}
                  aria-invalid={shown?.field === 'name' ? true : undefined}
                  aria-describedby={noteIds(noteId)}
                  autoFocus={row.id === people.addedId}
                  disabled={disabled}
                  wrapperClassName="col-span-2 md:col-span-1"
                  className="bg-surface-1"
                />
                <Input
                  {...EMAIL_INPUT}
                  id={fieldId('email', row.id)}
                  value={row.email}
                  onChange={(event) => people.update(row.id, { email: event.target.value })}
                  onPaste={(event) =>
                    pasteIntoEmail(event, row.name, (patch) => people.update(row.id, patch))
                  }
                  placeholder="Email address"
                  aria-label={`Email address, ${person}`}
                  aria-invalid={shown?.field === 'email' ? true : undefined}
                  aria-describedby={noteIds(noteId)}
                  disabled={disabled}
                  className="col-span-2 bg-surface-1 md:col-span-1"
                />
                {locked ? (
                  <LockedRole className="col-span-2 md:col-span-1" />
                ) : (
                  <RoleSelect
                    className="col-span-2 md:col-span-1"
                    aria-label={`Role, ${person}`}
                    value={row.role}
                    disabled={disabled}
                    onChange={(role) => people.update(row.id, { role })}
                  />
                )}
                <label
                  htmlFor={fieldId('method', row.id)}
                  className="flex min-w-0 items-center gap-2 text-sm max-md:flex-col max-md:items-start"
                >
                  <span className="shrink-0 md:hidden">Sign-in method</span>
                  <InviteMethod
                    id={fieldId('method', row.id)}
                    label={`Sign-in method, ${person}`}
                    value={method ?? row.sign_in_method ?? 'any'}
                    disabled={disabled || !people.domains.ready}
                    locked={
                      method &&
                      (people.adminMethod
                        ? 'Set for all initial org admins.'
                        : 'Required by the email domain.')
                    }
                    onChange={(sign_in_method) => people.update(row.id, { sign_in_method })}
                  />
                </label>
                {locked || rows.length === 1 ? (
                  <span />
                ) : (
                  <Button
                    type="button"
                    variant="quiet"
                    size="icon"
                    aria-label={`Remove ${person}`}
                    disabled={disabled}
                    onClick={() => remove(i)}
                  >
                    <X />
                  </Button>
                )}
              </div>
              <FieldNote
                id={noteId}
                error={shown?.message ?? ''}
                hint={i === 0 ? firstHint : undefined}
                className="mt-1.5"
              />
            </div>
          )
        })}
      </div>
      <InviteMethodError retry={people.domains.retry} />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mt-2 -ml-2.5"
        disabled={disabled || !firstReady || rows.length >= LIMITS.invitePeople.max}
        onClick={people.add}
      >
        <Plus />
        Add person
      </Button>
    </div>
  )
}

/* ------------------------------------------------------------ dialog frame */

/* Escape and the close button leave unless a write is running, and the close
   button is hidden while one runs. A click outside leaves only an untouched
   dialog, so a stray click keeps the rows. The callers open the dialog
   without a trigger, so it returns focus to whatever had it before. */
function InviteDialog({
  title,
  orgName,
  narrow = false,
  busy,
  dirty,
  onClose,
  children,
}: {
  title: string
  orgName?: string
  narrow?: boolean
  busy: boolean
  dirty: boolean
  onClose: () => void
  children: ReactNode
}) {
  const opener = useRef<HTMLElement | null>(null)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        aria-busy={busy}
        showCloseButton={!busy}
        onOpenAutoFocus={() => {
          if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // After New organization the opener is gone and the new page takes focus.
          if (opener.current?.isConnected) restoreFocus(opener.current)
        }}
        onInteractOutside={(event) => {
          if (dirty || busy) event.preventDefault()
        }}
        className={cn(
          'max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] gap-5 overflow-y-auto p-6',
          narrow ? 'max-w-[480px]' : 'max-w-[880px]',
        )}
      >
        <DialogHeader className="min-w-0 pr-7 [overflow-wrap:anywhere]">
          <DialogTitle>
            {title}
            {orgName && <span className="block text-2xl">{orgName}</span>}
          </DialogTitle>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  )
}

function SendFooter({
  label,
  busy,
  canSubmit,
  onCancel,
}: {
  label: string
  busy: boolean
  canSubmit: boolean
  onCancel: () => void
}) {
  return (
    <DialogFooter className="border-t border-border pt-5 sm:items-center">
      <p className="text-sm text-text-2 sm:mr-auto">Invites are emailed from no-reply@qivo.io.</p>
      <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" disabled={!canSubmit}>
        {label}
      </Button>
    </DialogFooter>
  )
}

/* -------------------------------------------------------- new organization */

/* The address field's state. It shows the server's suggestion for the name
   until the operator types an address. Emptied again, it sends nothing and
   the server derives the address from the name, which the placeholder
   shows. A typed address is checked once typing pauses. */
function useAddress(name: string) {
  const [typed, setTyped] = useState<string | null>(null)
  const [suggestion, setSuggestion] = useState('')
  const [refusal, setRefusal] = useState<{ slug: string; message: string } | null>(null)
  const following = !typed
  const settledName = useSettled(name.trim(), 250)
  useEffect(() => {
    if (!following) return
    if (settledName === '') {
      setSuggestion('')
      return
    }
    let active = true
    suggestAddress(settledName)
      .then((slug) => {
        if (active) setSuggestion(slug)
      })
      // Only the preview is lost. The server derives the address on create.
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [settledName, following])

  const settledTyped = useSettled(typed ?? '', 300)
  useEffect(() => {
    // one too long is refused here already (addressIssue)
    if (settledTyped === '' || addressIssue(settledTyped)) return
    let active = true
    checkAddress(settledTyped)
      .then((result) => {
        if (!active) return
        setRefusal(
          'reason' in result
            ? { slug: settledTyped, message: addressMessage(result.reason) }
            : null,
        )
      })
      // Create checks the address again and reports a failure there.
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [settledTyped])

  return {
    value: typed ?? suggestion,
    placeholder: suggestion,
    /* The address to send, or '' to let the server derive it. */
    slug: typed ?? '',
    edited: typed !== null,
    issue:
      (typed && addressIssue(typed)) || (typed && refusal?.slug === typed ? refusal.message : ''),
    /* Takes the field's change. The field is lowercased in place, so the
       caret stays where the operator is typing. */
    type(event: ChangeEvent<HTMLInputElement>) {
      const input = event.currentTarget
      const clean = cleanAddress(input.value)
      if (clean !== input.value) {
        const { selectionStart, selectionEnd } = input
        input.value = clean
        input.setSelectionRange(selectionStart, selectionEnd)
      }
      setTyped(clean)
    },
    refuse: (slug: string, reason: string) => setRefusal({ slug, message: addressMessage(reason) }),
  }
}

/* Enter in a field of New organization does nothing. The console cannot
   delete an organization, so only the button creates one. */
function holdEnter(event: KeyboardEvent<HTMLFormElement>) {
  if (
    event.key === 'Enter' &&
    !event.nativeEvent.isComposing &&
    event.target instanceof HTMLInputElement
  )
    event.preventDefault()
}

export function NewOrganizationDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void
  /* Resolves once the new organization's page is ready to open. */
  onCreated: (created: { org_id: string; name: string }) => Promise<void>
}) {
  const ids = useId()
  const [name, setName] = useState('')
  const address = useAddress(name)
  const [plans, setPlans] = useState<Plan[] | null>(null)
  const [planId, setPlanId] = useState('')
  const [defaultPlanId, setDefaultPlanId] = useState('')
  const [grant, setGrant] = useState(false)
  const [adminMethod, setAdminMethod] = useState<SignInMethod>('any')
  const people = usePeopleRows({ adminFirst: true, adminMethod })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dirty =
    name.trim() !== '' ||
    address.edited ||
    planId !== defaultPlanId ||
    grant ||
    people.dirty ||
    adminMethod !== 'any'
  useUpdateBlocker(dirty || busy)

  useEffect(() => {
    let active = true
    listPlans()
      .then((result) => {
        if (!active) return
        const open = result.plans.filter((plan) => !plan.archived)
        const first =
          open.find((plan) => plan.id === result.default_plan_id)?.id ?? open[0]?.id ?? ''
        setPlans(open)
        setPlanId(first)
        setDefaultPlanId(first)
      })
      .catch((cause: unknown) => {
        if (active) setError(errorText(cause))
      })
    return () => {
      active = false
    }
  }, [])
  useEffect(() => setError(''), [name, address.value, people.rows, adminMethod])

  const free = planId === FREE_PLAN_ID
  const count = people.review.people.length
  const canSubmit =
    !busy &&
    name.trim() !== '' &&
    !overLimit(LIMITS.orgName, name) &&
    !address.issue &&
    people.review.ready

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit) return
    const release = beginUpdateBlock()
    setBusy(true)
    setError('')
    try {
      // the checks below read first; the creation must not start on its own
      // after a reconnect the operator did not wait for (../convex.ts)
      const unchanged = beginChange()
      const slug = address.slug
      if (slug !== '') {
        const result = await checkAddress(slug)
        if ('reason' in result) {
          address.refuse(slug, result.reason)
          return
        }
      }
      const review = await people.recheck()
      if (!review.ready) return
      unchanged()
      const created = await createOrganization({
        name: name.trim(),
        ...(adminMethod !== 'any' ? { sign_in_method: adminMethod } : {}),
        ...(slug !== '' ? { slug } : {}),
        ...(planId ? { plan_id: planId } : {}),
        ...(planId && !free && grant ? { complimentary_months: FREE_MONTHS } : {}),
        people: review.people,
      })
      await onCreated({ org_id: created.org_id, name: name.trim() })
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
      release()
    }
  }

  return (
    <InviteDialog title="New organization" busy={busy} dirty={dirty} onClose={onClose}>
      <form className="contents" onSubmit={submit} onKeyDown={holdEnter} data-new-org-form="">
        <div className="space-y-4">
          <div className="min-w-0">
            <label htmlFor={`${ids}-name`} className={LABEL}>
              Organization name
            </label>
            <LimitedInput
              limit={LIMITS.orgName}
              id={`${ids}-name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-describedby={`${ids}-name-hint`}
              disabled={busy}
              className="bg-surface-1"
            />
            <p id={`${ids}-name-hint`} className={cn(HINT, 'mt-2')}>
              The starter team gets the same name.
            </p>
          </div>
          <div className="min-w-0">
            <label htmlFor={`${ids}-address`} className={LABEL}>
              Address
            </label>
            <div
              className={cn(
                'flex h-control w-full min-w-0 overflow-hidden rounded-md border bg-surface-1 shadow-xs',
                address.issue ? 'border-danger' : 'border-input has-[input:focus]:border-primary',
              )}
            >
              <span className="flex shrink-0 items-center border-r border-input px-2.5 font-mono text-base text-text-2 select-none">
                {`${location.host}/app/`}
              </span>
              <LimitedInput
                limit={LIMITS.slug}
                id={`${ids}-address`}
                value={address.value}
                placeholder={address.placeholder}
                onChange={address.type}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                aria-invalid={address.issue ? true : undefined}
                aria-describedby={noteIds(`${ids}-address`)}
                disabled={busy}
                wrapperClassName="h-full flex-1"
                className="h-full rounded-none border-0 bg-transparent !font-mono shadow-none"
              />
            </div>
            <FieldNote id={`${ids}-address`} error={address.issue} className="mt-2" />
          </div>
        </div>
        {plans && (
          <div className="space-y-3 border-t border-border pt-5">
            <div className="min-w-0">
              <label htmlFor={`${ids}-plan`} className={LABEL}>
                Billing plan
              </label>
              <NativeSelect
                id={`${ids}-plan`}
                value={planId}
                onChange={(event) => {
                  setPlanId(event.target.value)
                  if (event.target.value === FREE_PLAN_ID) setGrant(false)
                }}
                aria-describedby={free ? `${ids}-plan-hint` : undefined}
                disabled={busy}
                className="w-full bg-surface-1"
              >
                {plans.length === 0 && <option value="">No plan assigned</option>}
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {planLabel(p)}
                  </option>
                ))}
                <option value={FREE_PLAN_ID}>Free</option>
              </NativeSelect>
            </div>
            {free && (
              <p id={`${ids}-plan-hint`} className={HINT}>
                {FREE_PLAN_TERMS}
              </p>
            )}
            {planId && !free && (
              <div className="min-w-0">
                <div className="flex h-control items-center gap-2">
                  <Checkbox
                    id={`${ids}-grant`}
                    checked={grant}
                    onCheckedChange={(checked) => setGrant(checked === true)}
                    aria-describedby={grant ? `${ids}-grant-hint` : undefined}
                    disabled={busy}
                  />
                  <label htmlFor={`${ids}-grant`} className="text-base text-text-1">
                    Grant six months of complimentary access
                  </label>
                </div>
                {grant && (
                  <p id={`${ids}-grant-hint`} className={cn(HINT, 'pl-6')}>
                    {/* oxlint-disable-next-line react/purity -- six months from today, the day the grant would start */}
                    Complimentary access until {billingDate(freeUntil(new Date()))}.
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        <div className="border-t border-border pt-5">
          <label htmlFor={`${ids}-admin-method`} className={LABEL}>
            Sign-in method for org admins
          </label>
          <InviteMethod
            id={`${ids}-admin-method`}
            value={adminMethod}
            disabled={busy}
            onChange={setAdminMethod}
            className="w-44"
          />
          <p className={cn(HINT, 'mt-2 mb-4')}>
            Applies to org admins invited here and suggests a default for the organization.
          </p>
          <PeopleRows people={people} lockFirst disabled={busy} />
        </div>
        {error && (
          <p role="alert" className={ERROR}>
            {error}
          </p>
        )}
        <SendFooter
          label={busy ? 'Creating…' : createLabel(count)}
          busy={busy}
          canSubmit={canSubmit}
          onCancel={onClose}
        />
      </form>
    </InviteDialog>
  )
}

/* ----------------------------------------------------------- invite people */

/* `adminFirst` when the organization has no active org admin. Row 1 is then
   locked to Org admin, as the server requires. */
export function InvitePeopleDialog({
  orgId,
  orgName,
  adminFirst,
  onClose,
  onInvited,
}: {
  orgId: string
  orgName: string
  adminFirst: boolean
  onClose: () => void
  /* Resolves once the organization page shows the new people. */
  onInvited: () => Promise<void>
}) {
  const people = usePeopleRows({ adminFirst, orgId })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useUpdateBlocker(people.dirty || busy)
  useEffect(() => setError(''), [people.rows])

  const count = people.review.people.length
  const canSubmit = !busy && people.domains.ready && people.review.ready && count > 0

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit) return
    const release = beginUpdateBlock()
    setBusy(true)
    setError('')
    try {
      const unchanged = beginChange()
      const review = await people.recheck()
      if (!review.ready) return
      unchanged()
      await invitePeople(orgId, review.people)
      await onInvited()
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
      release()
    }
  }

  return (
    <InviteDialog
      title="Invite people to"
      orgName={orgName}
      busy={busy}
      dirty={people.dirty}
      onClose={onClose}
    >
      <form className="contents" onSubmit={submit} data-invite-form="">
        <PeopleRows people={people} lockFirst={adminFirst} disabled={busy} />
        {error && (
          <p role="alert" className={ERROR}>
            {error}
          </p>
        )}
        <SendFooter
          label={busy ? 'Sending…' : sendLabel(count)}
          busy={busy}
          canSubmit={canSubmit}
          onCancel={onClose}
        />
      </form>
    </InviteDialog>
  )
}

/* ------------------------------------------------------------- edit invite */

export function EditInviteDialog({
  orgId,
  orgName,
  member,
  onClose,
  onSaved,
}: {
  orgId: string
  orgName: string
  member: OrgMember
  onClose: () => void
  /* Resolves once the organization page shows the change. */
  onSaved: () => Promise<void>
}) {
  const ids = useId()
  const [name, setName] = useState(member.name)
  const [email, setEmail] = useState(member.email ?? '')
  const domains = useInviteDomains(orgId, true)
  const [opened, setOpened] = useState<typeof domains>()
  if (!opened && domains.ready) setOpened(domains)
  const initialMethod = personalMethod(member)
  const [choice, setChoice] = useState<SignInMethod>()
  const originalRule =
    member.sign_in_locked && member.sign_in_method !== 'any'
      ? member.sign_in_method
      : opened?.required(member.email ?? '')
  const method = choice ?? (initialMethod === 'any' ? (originalRule ?? 'any') : initialMethod)
  const required = opened?.required(email)
  const stale =
    domains.ready &&
    (domains.required(member.email ?? '') !== originalRule || domains.required(email) !== required)
  const current = domains.ready && !stale
  const methodChanged = !required && method !== initialMethod
  const allowAny = !required && method === 'any' && (originalRule ?? initialMethod) !== 'any'
  const [emailLeft, setEmailLeft] = useState(false)
  const [check, setCheck] = useState<PeopleCheck | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cleanedName = cleanName(name)
  // the address as the server stores it; checked by shapeIssue
  const cleanedEmail = asciiEmail(email)
  const emailChanged = cleanedEmail !== (member.email ?? '')
  const changed = cleanedName !== member.name || emailChanged || methodChanged
  const nameIssue = nameProblem(name)
  // only a changed address is checked, so an invitation stored before the
  // address rule can still have its name corrected
  const shapeIssue = emailChanged ? emailProblem(email) : ''
  /* A changed, well-formed address, checked once typing pauses. */
  const checkable = emailChanged && shapeIssue === '' ? cleanedEmail : ''
  const settled = useSettled(checkable, 300)
  useEffect(() => {
    if (settled === '') return
    let active = true
    checkPeople([settled], orgId)
      .then(([result]) => {
        if (active && result) setCheck(result)
      })
      // Save checks again and reports a failure there.
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [settled, orgId])
  const conflict = checkable !== '' && check?.email === checkable ? conflictMessage(check) : ''
  const emailIssue = conflict || (emailLeft ? shapeIssue : '')
  useUpdateBlocker(changed || busy)
  const [transfer, setTransfer] = useState<string | null>(null)
  useEffect(() => {
    setError('')
    setTransfer(null)
  }, [name, email, method])
  useEffect(() => {
    if (!current || conflict) setTransfer(null)
  }, [current, conflict])
  const canSave = !busy && current && changed && !nameIssue && !shapeIssue && !conflict
  const submitted = useRef(false)
  const saveButton = useRef<HTMLButtonElement>(null)
  const emailField = () => document.getElementById(`${ids}-email`)
  const rulesCurrent = useRef(false)
  useLayoutEffect(() => {
    const active = document.activeElement
    if (
      rulesCurrent.current &&
      !current &&
      !busy &&
      (active === document.body || active?.matches(':disabled'))
    ) {
      restoreFocus(emailField())
    }
    rulesCurrent.current = current
  }, [current, busy, ids])
  useFocusWhenGone(!!domains.retry, emailField)
  useEffect(() => {
    if (busy || !submitted.current) return
    submitted.current = false
    if (transfer !== null && canSave) saveButton.current?.focus()
    else if (error || conflict || !current)
      restoreFocus(canSave ? saveButton.current : emailField())
  }, [busy, canSave, conflict, current, error, ids, transfer])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (transfer === null) void save()
  }

  async function save(confirmation?: string) {
    if (!canSave) return
    submitted.current = true
    const release = beginUpdateBlock()
    setBusy(true)
    setError('')
    try {
      const unchanged = beginChange()
      if (emailChanged && confirmation === undefined) {
        const [[result], access] = await Promise.all([
          checkPeople([cleanedEmail], orgId),
          invitationAccess({
            org_id: orgId,
            profile_id: member.profile_id,
            email: member.email,
            new_email: cleanedEmail,
          }),
        ])
        if (result) setCheck(result)
        if (conflictMessage(result) || !rulesCurrent.current) return
        if (access !== null) {
          unchanged()
          setTransfer(access)
          return
        }
      }
      unchanged()
      await editInvite({
        profile_id: member.profile_id,
        name: cleanedName,
        email: cleanedEmail,
        ...(confirmation !== undefined && { access_confirmation: confirmation }),
        sign_in_method: methodChanged || allowAny ? method : undefined,
        expected: {
          name: member.name,
          email: member.email,
          org_role: member.org_role,
          active: member.active,
          can_create_projects: member.can_create_projects ?? false,
          sign_in_method: initialMethod,
          original_domain_method: originalRule,
          new_domain_method: required,
        },
      })
      await onSaved()
    } catch (cause) {
      setTransfer(null)
      setError(errorText(cause))
    } finally {
      setBusy(false)
      release()
    }
  }

  return (
    <InviteDialog
      title="Edit invite"
      orgName={orgName}
      narrow
      busy={busy}
      dirty={changed}
      onClose={onClose}
    >
      <form className="contents" onSubmit={submit} data-edit-invite-form="">
        <div className="space-y-4">
          <div className="min-w-0">
            <label htmlFor={`${ids}-name`} className={LABEL}>
              Name
            </label>
            <LimitedInput
              limit={LIMITS.personName}
              clean={cleanName}
              id={`${ids}-name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={nameIssue ? true : undefined}
              aria-describedby={noteIds(`${ids}-name`)}
              disabled={busy}
              className="bg-surface-1"
            />
            <FieldNote id={`${ids}-name`} error={nameIssue} className="mt-2" />
          </div>
          <div className="min-w-0">
            <label htmlFor={`${ids}-email`} className={LABEL}>
              Email address
            </label>
            <Input
              {...EMAIL_INPUT}
              id={`${ids}-email`}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              onBlur={() => setEmailLeft(true)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') setEmailLeft(true)
              }}
              aria-invalid={emailIssue ? true : undefined}
              aria-describedby={noteIds(`${ids}-email`)}
              disabled={busy}
              className="bg-surface-1"
            />
            <FieldNote id={`${ids}-email`} error={emailIssue} className="mt-2" />
          </div>
          <div>
            <label htmlFor={`${ids}-method`} className={LABEL}>
              Sign-in method
            </label>
            <InviteMethod
              id={`${ids}-method`}
              value={required ?? method}
              disabled={busy || !current}
              locked={required && 'Required by the email domain.'}
              onChange={setChoice}
            />
            <InviteMethodError retry={domains.retry} />
            <p className={cn(HINT, 'mt-2')}>
              {allowAny && 'This allows sign-in with a password, even without a work account. '}
              Changing the address or sign-in method sends a new invite.
            </p>
          </div>
        </div>
        {transfer !== null && (
          <p
            id={`${ids}-transfer`}
            className="min-w-0 text-sm text-text-1 [overflow-wrap:anywhere]"
          >
            Transfer existing project access and team memberships from{' '}
            <bdi className="font-semibold">{member.email ?? 'this invitation'}</bdi> to{' '}
            <bdi className="font-semibold">{cleanedEmail}</bdi>? This includes access to projects
            restored from Deleted items. Guests cannot join teams.
          </p>
        )}
        {(stale || error) && (
          <p role="alert" className={cn(ERROR, 'min-w-0 [overflow-wrap:anywhere]')}>
            {stale
              ? 'Sign-in settings changed. Reload the page and check the invitation before editing it again.'
              : error}
          </p>
        )}
        <DialogFooter className="border-t border-border pt-5 sm:items-center">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {transfer !== null ? (
            <Button
              key="transfer"
              ref={saveButton}
              type="button"
              variant="primary"
              aria-describedby={`${ids}-transfer`}
              disabled={!canSave}
              onClick={() => save(transfer)}
            >
              {busy ? 'Saving…' : 'Transfer access'}
            </Button>
          ) : (
            <Button ref={saveButton} type="submit" variant="primary" disabled={!canSave}>
              {busy ? 'Saving…' : allowAny ? 'Allow any method' : 'Save'}
            </Button>
          )}
        </DialogFooter>
      </form>
    </InviteDialog>
  )
}
