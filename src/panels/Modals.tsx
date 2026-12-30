/* Modals: shared shell + New Issue + New Project (sub-project or program). */
import {
  type ComponentPropsWithoutRef as ComponentPropsM,
  Fragment,
  type ReactNode as ReactNodeM,
  useEffect as useEffectM,
  useId as useIdM,
  useRef as useRefM,
  useState as useStateM,
} from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { hasTooltip } from '@/lib/passEscapeOn'
import { cn } from '@/lib/utils'
import { LIMITS } from '../../convex/lib/limits'
import { projectKeyBase, projectKeyCandidate } from '../../convex/lib/projectKeys'
import { issueKey } from '../../convex/lib/taskRefs'
import { FieldTrigger } from '../components/FieldTrigger'
import { FilterSearch } from '../components/FilterSearch'
import { LegalLink } from '../components/LegalLink'
import { LimitedInput, LimitedTextarea } from '../components/LimitedField'
import { MilestoneSectionPart } from '../components/MilestoneSectionPart'
import { LeadPicker } from '../components/ProjectAccessEditor'
import { type PickedPerson, ProjectAccessSelect } from '../components/ProjectAccessSelect'
import { ChoiceEnd, PickerList, PickerSearch } from '../components/pickerParts'
import { type ChoiceWords, escapeClearsFirst, TARGET_WORDS } from '../components/pickerWords'
import { Avatar, DateSelect, Icon, MenuItem, Popover, ProjectName } from '../components/qivo'
import { waitsForSave as WAITS_FOR_SAVE } from '../components/rowElements'
import { TargetPicker } from '../components/TargetPicker'
import { useOrgPeople, usePeople } from '../components/usePeople'
import { useProjects } from '../components/useProjects'
import { messages, type TextKey, useCurrentLocale, useText } from '../i18n/text'
import { ACCESS_CAPS } from '../lib/accessCaps'
import { readOnlyRefusal } from '../lib/billingDisplay'
import { copyText } from '../lib/clipboard'
import { relativeWeek, weekToISO } from '../lib/dates'
import { closeOrAsk } from '../lib/discardQuestion'
import { limitSentence, overLimit, sentence } from '../lib/fieldLimits'
import { restoreFocus } from '../lib/focusVisibility'
import { useFocusWhenGone } from '../lib/focusWhenGone'
import { isSubmitEnter } from '../lib/isSubmitEnter'
import { isLandscapeRoadmapOpen } from '../lib/landscape'
import { UnsentScopeContext, useTypedUnsaved, useUnsaved, useUnsentScope } from '../lib/leaveGuard'
import {
  type AccessDraft,
  afterAccessChange,
  afterLeadChange,
  creatorNote,
  requestedAccess,
} from '../lib/newProjectAccess'
import { listEnd, usePagedList, useSettledSearch } from '../lib/pagedList'
import { boardControlReturn } from '../lib/taskFocus'
import { useUpdateBlocker } from '../lib/updateSafety'
import { useConfirmArm } from '../lib/useConfirmArm'
import { useLatest } from '../lib/useLatest'
import { useMobile, useMobileBackLayer } from '../lib/useMobile'
import { useViewVisibility } from '../lib/viewVisibility'
import { exactWeekForDate } from '../lib/weekDrafts'
import { PENDING_INVITATION_WARNING } from '../lib/workSignIn'
import {
  type AccessRemoval,
  type IssueVM,
  type MilestoneAnswer,
  type MilestoneRead,
  type MilestoneVM,
  type NewIssueInput,
  type NewProjectInput,
  type NewTaskInit,
  P,
  type ProjectFacts,
  type ProjectRecipientRefusal,
  type ProjectRemovalSummary,
  type ProjectShown,
  REMOVAL_UNCHECKED,
  type ReassignChoice,
  type ReassignChoices,
  type RemovalAnswer,
  type SubProjectParents,
  type TaskFamily,
  type TeamAccessLevel,
  teamNoun,
} from '../store/planner'
import { duplicateNameTags } from '../store/viewModels'
import { useMilestoneSection } from '../views/useMilestoneSection'
import { useViewsNews } from '../views/useViewsNews'
import { type ProjectSettingsRead, useProjectSettings } from './settings/useProjectSettings'

/** A row of the New sub-project dialog's Project list. */
type SubProjectParent = Extract<SubProjectParents, { state: 'ready' }>['rows'][number]

const ctlClass = 'h-control w-full bg-surface-1 text-base font-sans'

const modalText = messages('modals')

function ModalText({
  message,
  parts,
}: {
  message: TextKey<'modals'>
  parts: Record<string, ReactNodeM>
}) {
  const t = useText('modals')
  const markers = Object.fromEntries(Object.keys(parts).map((key) => [key, `[[${key}]]`]))
  return t(message, markers)
    .split(/\[\[(\w+)\]\]/)
    .map((part, index) => {
      if (index % 2 === 0) return part
      return Object.hasOwn(parts, part) ? <Fragment key={part}>{parts[part]}</Fragment> : null
    })
}

function MField({
  label,
  children,
  flex,
  ...rest
}: { label?: ReactNodeM; flex?: boolean } & ComponentPropsM<'div'>) {
  return (
    <div {...rest} className={`mb-6 min-w-0 last:mb-0 ${flex ? 'flex-1' : ''}`}>
      <div className="mb-2 text-sm font-normal text-text-1">{label}</div>
      {children}
    </div>
  )
}

function ModalShell({
  icon,
  title,
  badge,
  onClose,
  onSubmit,
  canSubmit,
  submitLabel,
  danger = false,
  dangerSubmit = false,
  width = 500,
  footerLeft,
  footer,
  focusAfterClose,
  keepOnOutsideClick = false,
  savesAsYouGo = false,
  busy = false,
  submitting = false,
  unsent = [],
  children,
}: {
  icon: string
  title: ReactNodeM
  badge?: ReactNodeM
  /** return false to stay open; on a phone the Back step is then restored */
  onClose: () => unknown
  onSubmit?: () => void
  canSubmit?: boolean
  submitLabel?: ReactNodeM
  /** paints the icon, the border and the submit button red, for a submit
   * that cannot be undone (Delete now, revoking a credential) */
  danger?: boolean
  /** paints only the submit button red, for a submit that moves something to
   * Deleted items, where it can still be restored */
  dangerSubmit?: boolean
  width?: number
  /** a status line left of Cancel and the submit button. Its container is a
   * polite live region from the start, so a line that appears as the form
   * changes is announced */
  footerLeft?: ReactNodeM
  /** replaces the Cancel/submit pair; a function gets the shell's close, which
   * asks first while the dialog holds unsent text */
  footer?: ReactNodeM | ((close: () => void) => ReactNodeM)
  focusAfterClose?: () => HTMLElement | null
  /** ignore clicks outside the dialog, for content an accidental close would
   * lose for good (a secret shown once). Close, Escape and the footer still
   * close it */
  keepOnOutsideClick?: boolean
  /** for a dialog whose fields save on their own (Milestones). They hold
   * their own close-warning leases, so typing alone does not count as
   * unsaved until the dialog closes */
  savesAsYouGo?: boolean
  /** refuses every close without asking, for a dialog waiting for the
   * server; a phone keeps its Back step */
  busy?: boolean
  submitting?: boolean
  /** names of the text the dialog's own fields hold unsent, such as "title",
   * with false for a field that holds none. Fields in the children hold
   * their own leases (useUnsaved) */
  unsent?: readonly (string | false)[]
  children?: ReactNodeM
}) {
  // A create/edit dialog also holds non-text draft choices and staged files.
  // Keep its entire editing session intact until it is submitted or closed.
  const t = useText('modals')
  useUpdateBlocker(true)
  // text typed into the dialog is lost if the page closes before it is sent.
  // Closing the dialog itself asks only about the fields' own leases, which
  // know when their text matches what is saved (DiscardPrompt).
  const unsaved = useTypedUnsaved(null)
  const typed = savesAsYouGo ? undefined : unsaved.typed
  const scope = useUnsentScope()
  const mobile = useMobile()
  // Cancel is the person's own choice to drop what they typed, for the one
  // close it starts; a dialog that refuses that close asks again later
  const cancelling = useRefM(false)
  // Every close asks first while a field holds unsent text. The answer comes
  // later, so this close stays open (a phone keeps its Back step) and
  // Discard closes through the layer again, past the then empty question.
  const closeLayer = useMobileBackLayer(
    true,
    (again) => {
      const cancelled = cancelling.current
      cancelling.current = false
      if (busy) return false
      if (cancelled || !scope.held().length) return onClose()
      closeOrAsk([scope], again)
      return false
    },
    mobile || isLandscapeRoadmapOpen(),
    busy,
  )
  const cancel = () => {
    cancelling.current = true
    closeLayer()
  }
  const cancelRef = useRefM<HTMLButtonElement>(null)
  useEffectM(() => {
    if (submitting) cancelRef.current?.focus()
  }, [submitting])
  const returnFocusRef = useRefM<HTMLElement | null>(
    typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null),
  )
  return (
    <Dialog open onOpenChange={(open) => !open && closeLayer()}>
      {/* top-anchored 4vh from the browser edge (IssueDetail matches); the
          card grows with content and caps at 92vh so the 4vh margin also
          holds at the bottom before the body starts scrolling */}
      {/* Dialogs and task windows share the theme's window material and
          backdrop (appearance.css), with borders and shadows separating them
          from the page beneath. */}
      <DialogContent
        data-modal-shell
        showCloseButton={false}
        aria-describedby={undefined}
        overlayClassName="z-[100]"
        className={cn(
          'top-[4%] z-[101] flex max-h-[92%] max-w-[94%] translate-y-0 flex-col gap-0 overflow-hidden rounded-xl bg-background p-0 shadow-pop',
          danger && 'border-[color-mix(in_oklab,var(--danger)_45%,var(--border))]',
        )}
        style={{ width: mobile ? '100%' : width }}
        onInputCapture={typed}
        onOpenAutoFocus={(event) => {
          // Preserve the shell's chosen field instead of Radix's close-button
          // fallback. data-autofocus takes precedence over document order; a
          // window with no field takes focus itself, so it never stays behind.
          event.preventDefault()
          const content = event.currentTarget as HTMLElement
          ;(
            content.querySelector<HTMLElement>('[data-autofocus]') ??
            content.querySelector<HTMLElement>(
              '[autofocus], input:not([type="hidden"]), textarea, select',
            ) ??
            content
          ).focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          restoreFocus(focusAfterClose?.() ?? returnFocusRef.current)
        }}
        onInteractOutside={keepOnOutsideClick ? (event) => event.preventDefault() : undefined}
        onEscapeKeyDown={(event) => {
          // The shell owns this key even when it closes. Without stopping the
          // native event, page-level Escape handlers (Inbox/Settings/task)
          // also run and dismiss the surface underneath it. An element that
          // answers Escape itself (data-escape-owner: the Milestones window's
          // inline editor cancels its edit) keeps the shell open too.
          event.stopPropagation()
          const target = event.target
          if (
            document.querySelector('[data-anchoredpop-backdrop]') ||
            (target instanceof Element &&
              target.closest('.ProseMirror, [data-mdpop], [data-mdtoolbar], [data-escape-owner]'))
          )
            event.preventDefault()
        }}
      >
        {/* No rule under the title and none over the footer, and the footer
            paints nothing of its own — deviation #65 took the drawn lines out
            of the task window and left these two standing only because they
            were the create dialogs' as much as its; #77 finishes the job, so a
            dialog is one unbroken sheet like the window beside it. What parts
            the three zones is space: 24px from the header to the first field and 24px of scrollable
            air before the footer actions, all on the same 20px inset. */}
        <div className="flex shrink-0 items-center gap-2 px-5 pt-4 pb-0">
          <Icon name={icon} size={16} color={danger ? 'var(--danger)' : 'var(--primary)'} />
          <div className="flex max-h-[50dvh] min-w-0 flex-1 flex-wrap items-center gap-2 overflow-y-auto wrap-anywhere">
            <DialogTitle className="text-xl font-semibold text-text-1">{title}</DialogTitle>
            {badge && (
              <span className="rounded-sm border border-border bg-surface-1 px-2 py-px font-mono text-xs text-text-3">
                {badge}
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={closeLayer}
            aria-label={t('close')}
          >
            <Icon name="close" size={16} />
          </Button>
        </div>
        {/* the 24px bottom is INSIDE the scroller on purpose: with no rule and
            no band under it, a body scrolled to its end has to come to rest
            clear of the buttons rather than butting into them */}
        <div data-modal-scroll inert={submitting} className="overflow-y-auto px-5 pt-6 pb-6">
          <UnsentScopeContext.Provider value={scope}>
            {!submitting && unsent.map((what) => what && <HoldUnsent key={what} what={what} />)}
            {children}
          </UnsentScopeContext.Provider>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 pt-0 pb-5">
          {/* a custom footer replaces the Cancel/submit pair — for windows
              with no submit, such as Milestones with its Done button */}
          {footer !== undefined ? (
            typeof footer === 'function' ? (
              footer(closeLayer)
            ) : (
              footer
            )
          ) : (
            <>
              {/* footerLeft takes the room left of the buttons and wraps
                  there, so the buttons keep their row */}
              <div
                className="min-w-0 flex-1"
                role={footerLeft === undefined ? undefined : 'status'}
              >
                {footerLeft}
              </div>
              <Button
                ref={cancelRef}
                data-modal-cancel
                type="button"
                variant="ghost"
                onClick={cancel}
                className="text-text-1"
              >
                {submitting ? t('close') : t('cancel')}
              </Button>
              <Button
                type="button"
                variant={
                  canSubmit ? (danger || dangerSubmit ? 'destructive' : 'primary') : 'default'
                }
                disabled={!canSubmit}
                data-modal-submit
                onClick={onSubmit}
                className="h-auto! min-h-control max-w-full font-semibold whitespace-normal wrap-anywhere"
              >
                {submitLabel}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Holds a lease on `what` while it is mounted, inside the dialog's scope. */
function HoldUnsent({ what }: { what: string }) {
  useUnsaved(true, what)
  return null
}

/**
 * What a dialog says about the sub-project `id` it names, `name` its name,
 * while the project cache has not answered it as a sub-project the person
 * may write in, which the dialog's button waits for: "Opening <name>…"
 * while the cache reads it, a failed read and the access_unchecked
 * refusal's sentence with Retry (`retry`, the dialog's useProjects), which
 * reads it again, the loss where the answer left it out, and `readOnly`
 * for a level without Edit or a project that is no sub-project. Nothing
 * for no id or a writable sub-project. The dialog keeps its draft
 * meanwhile.
 */
function TargetNote({
  id,
  name,
  retry,
  readOnly,
}: {
  id: string | null
  name: string
  retry: () => void
  readOnly: (name: string) => string
}) {
  const t = useText('modals')
  if (!id) return null
  const state = P.projectState(id)
  if (state === 'ok' && P.project(id)?.type === 'project' && P.canWrite(id)) return null
  const text =
    state === 'loading'
      ? t('targetLoading', { name })
      : state === 'failed'
        ? t('targetFailed', { name })
        : state === 'unchecked'
          ? P.writeNote(id)
          : state === 'gone'
            ? t('targetGone', { name })
            : readOnly(name)
  const again = state === 'failed' || state === 'unchecked'
  return (
    <div
      data-target-note={state}
      role="status"
      className="mt-2 flex flex-wrap items-center gap-2 text-sm text-text-2"
    >
      <span>{text}</span>
      {again && (
        <Button
          type="button"
          variant="ghost"
          className="h-control-sm text-sm"
          data-target-retry=""
          onClick={retry}
        >
          {t('retry')}
        </Button>
      )}
    </div>
  )
}

/* ---------- New issue ---------- */
function NewIssueModal({
  init,
  onClose,
  onCreate,
}: {
  init: NewTaskInit
  onClose: () => void
  onCreate: (issue: NewIssueInput) => boolean
}) {
  /* A task is created into the one sub-project the button that opened the
     window named (`init.project`), which the window shows and never
     changes. It names it while it shows, so the project cache reads it,
     and Create waits for the cache to answer it as a sub-project the person
     may write in, which the create reads too (P.addIssue). Anything else,
     a project the cache does not know, has lost, answers read-only or
     answers as a top-level project, keeps Create off, and the note under
     the place says why. Moving an existing task to another sub-project is
     the task window's Move window. */
  const t = useText('modals')
  const projId = init.project
  const [returnToBoard] = useStateM(() => boardControlReturn(document.activeElement))
  const created = useRefM(false)
  const [title, setTitle] = useStateM('')
  const retryTarget = useProjects([projId])
  // the place as the cache names it now, else as it named it at open, so a
  // sub-project that is gone meanwhile keeps its name in the window
  const [openedPlace] = useStateM(() => P.projectPlace(projId))
  const place = P.projectPlace(projId) ?? openedPlace
  const targetReady =
    P.projectState(projId) === 'ok' && P.project(projId)?.type === 'project' && P.canWrite(projId)
  const canSave = targetReady && title.trim().length > 0 && !overLimit(LIMITS.title, title)

  const submit = () => {
    if (!canSave) return
    // Keep the initiating column; the remaining details are edited in the
    // existing task window immediately after creation.
    created.current = onCreate({
      title: title.trim(),
      project: projId,
      status: init.status || 'backlog',
      priority: 'low',
    })
  }

  return (
    <ModalShell
      icon="layers"
      title={t('newTask')}
      onClose={onClose}
      unsent={[!!title.trim() && 'title']}
      onSubmit={submit}
      canSubmit={canSave}
      submitLabel={t('create')}
      width={520}
      focusAfterClose={() =>
        created.current
          ? document.querySelector<HTMLElement>(
              '[data-task-scrim] .task-status-control [data-fieldselect]',
            )
          : (returnToBoard?.() ?? null)
      }
    >
      <MField label={t('subProject')}>
        <div data-new-issue-subproject={projId}>
          {/* wraps rather than truncates, so a long project name never hides
              the sub-project name that tells two siblings apart */}
          {place && (
            <p data-new-issue-place className="text-base [overflow-wrap:anywhere] text-text-1">
              {place.owner && (
                <span className="text-text-2">
                  <ProjectName project={place.owner} wrap />,{' '}
                </span>
              )}
              <span className="font-semibold">
                <ProjectName project={place.project} wrap />
              </span>
            </p>
          )}
          <TargetNote
            id={projId}
            name={place?.project.name ?? t('thisSubProject')}
            retry={retryTarget}
            readOnly={(name) => t('cannotAddTasks', { name })}
          />
        </div>
      </MField>
      <MField label={t('title')}>
        <LimitedInput
          limit={LIMITS.title}
          aria-label={t('title')}
          data-autofocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (isSubmitEnter(e)) submit()
          }}
          className={`${ctlClass} h-control text-base font-medium`}
        />
      </MField>
    </ModalShell>
  )
}

/* ---------- New project & new sub-project ---------- */
// Abbreviations (projects.key) are no longer user-facing anywhere: the DB
// still requires a unique ≤5-char key per org, so creation sends the name's
// first candidate (lib/projectKey.ts). projects.create keeps it while it is
// free and otherwise picks the first free candidate itself
// (convex/model/projects.ts allocateKey), as for REST and MCP, because the
// app holds no project and archived and hidden projects hold keys it never
// sees; the create's answer gives the key it kept.
const firstKey = (name: string) => projectKeyCandidate(projectKeyBase(name), 1)

/* The one line left of a create dialog's Cancel and submit buttons, beside
   the place the creator looks just before saving. Muted when someone else
   will lead the project, warning ink when the creator would not see it. */
function FooterNote({ tone, children }: { tone: 'muted' | 'warn'; children: ReactNodeM }) {
  return (
    <p
      data-footer-note={tone}
      className={cn(
        'flex items-start gap-1.5 pr-3 text-sm leading-snug',
        tone === 'warn' ? 'text-warning' : 'text-text-2',
      )}
    >
      <Icon name="warning" size={14} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </p>
  )
}

/* The footer note of a create dialog (see creatorNote), naming the lead
   the dialog shows, for a project or a sub-project (`kind`). */
function CreatorNote({
  note,
  leadName,
  kind = 'project',
}: {
  note: ReturnType<typeof creatorNote>
  leadName: string
  kind?: 'project' | 'sub-project'
}) {
  const t = useText('modals')
  if (note === 'hidden')
    return (
      <FooterNote tone="warn">
        {kind === 'project' ? t('hiddenProject') : t('hiddenSubProject')}
      </FooterNote>
    )
  if (note === 'lead') {
    return (
      <FooterNote tone="muted">
        {leadName ? t('leadManages', { name: leadName }) : t('unnamedLeadManages')}
      </FooterNote>
    )
  }
  return null
}

function NameRow({ nameRef, name, setName, submit }) {
  const t = useText('modals')
  return (
    <MField label={t('name')}>
      <LimitedInput
        limit={LIMITS.projectName}
        data-project-name
        aria-label={t('name')}
        ref={nameRef}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (isSubmitEnter(e)) submit()
        }}
        className={ctlClass}
      />
    </MField>
  )
}

type LeadPick = { id: string; name: string; invitation_revision?: string }

type ProjectCreationState = {
  creating?: boolean
  changedRecipient?: ProjectRecipientRefusal & { revision: string | null }
  onReselect?: (id: string) => void
}

function leadChanged(lead: LeadPick, changed: ProjectCreationState['changedRecipient']) {
  return changed?.id === lead.id && changed.revision === (lead.invitation_revision ?? null)
    ? changed
    : undefined
}

function RecipientNote({
  name,
  lead = false,
  change: { unavailable, recipientChanged },
}: {
  name: string
  lead?: boolean
  change: ProjectRecipientRefusal
}) {
  const t = useText('modals')
  const note = useRefM<HTMLParagraphElement>(null)
  useEffectM(() => {
    note.current?.parentElement?.querySelector<HTMLElement>('[data-field-trigger]')?.focus()
  }, [])
  return (
    <p ref={note} role="alert" className="mt-2 wrap-anywhere text-sm text-danger">
      {recipientChanged && <>{t('recipientChanged', { name })} </>}
      {unavailable && recipientChanged
        ? lead
          ? t('newLeadUnavailable')
          : t('newRecipientUnavailable')
        : unavailable
          ? lead
            ? t('leadUnavailable', { name })
            : t('recipientUnavailable', { name })
          : lead
            ? t('chooseLeadAgain')
            : t('chooseUserAgain')}
    </p>
  )
}

const leadRecipient = (lead: LeadPick, creator: string): Record<string, string | null> =>
  lead.id === creator ? {} : { [lead.id]: lead.invitation_revision ?? null }

/* New top-level project (program). A project is an organization-wide
   container, so it has a lead but no owning/managing team. Teams can still be
   added through the access picker below; sub-projects use the same model.
   Lead and Project access read the server's choices only while their
   popovers are open (projectSettings.leadCandidates and candidates for a
   new project); the lead starts as the creator, named from their own
   profile, and Create needs no answer, as nothing else can be chosen.
   A creator who picks someone else as lead, an organization admin as
   anyone, is shown in Project access as User, the grant the server gives
   them (lib/newProjectAccess.ts), and the footer says who will manage the
   project, which an admin keeps managing, or that the creator would not
   see it. Of the store it reads the
   creator's own seat and the creator's teams for the footer
   (P.seesNewProject); the key it sends is the name's first candidate
   (firstKey). */
function NewProjectModal({
  init: _init = {},
  creating,
  changedRecipient,
  onReselect,
  onClose,
  onCreate,
}: ProjectCreationState & {
  init?: { team?: string }
  onClose: () => void
  onCreate: (p: NewProjectInput) => void
}) {
  const t = useText('modals')
  const creatorName = P.user(P.CURRENT_USER)?.name ?? ''
  const [name, setName] = useStateM('')
  const [lead, setLead] = useStateM<LeadPick>({ id: P.CURRENT_USER, name: creatorName })
  const [desc, setDesc] = useStateM('')
  const [teamAccess, setTeamAccess] = useStateM<Record<string, TeamAccessLevel>>({})
  const [draft, setDraft] = useStateM<AccessDraft>({ access: {}, self: 'none' })
  const [people, setPeople] = useStateM(new Map<string, PickedPerson>())
  const access = draft.access
  const nameRef = useRefM(null)
  useEffectM(() => {
    nameRef.current?.focus()
  }, [])

  const creator = { id: P.CURRENT_USER, admin: P.isAdmin() }
  const changeLead = (next: LeadPick) => {
    onReselect?.(next.id)
    setLead(next)
    setDraft((current) => afterLeadChange(current, next.id, creator))
  }
  const checkLead = leadChanged(lead, changedRecipient)
  const checkAccess =
    changedRecipient &&
    access[changedRecipient.id] &&
    changedRecipient.revision === (people.get(changedRecipient.id)?.invitation_revision ?? null)
      ? changedRecipient
      : undefined
  const canSave =
    !creating &&
    !checkLead &&
    !checkAccess &&
    name.trim().length > 0 &&
    !overLimit(LIMITS.projectName, name) &&
    !overLimit(LIMITS.projectDescription, desc) &&
    !!lead.id
  const note = creatorNote({
    creator,
    lead: lead.id,
    sees: P.seesNewProject({
      lead: lead.id,
      access: requestedAccess(draft, creator),
      teamAccess,
    }),
  })

  const submit = () => {
    if (!canSave) return
    const expectedRecipients = leadRecipient(lead, creator.id)
    for (const id of Object.keys(access)) {
      if (id !== creator.id) expectedRecipients[id] = people.get(id)?.invitation_revision ?? null
    }
    onCreate({
      key: firstKey(name),
      name: name.trim(),
      type: 'meta',
      lead: lead.id || undefined,
      expectedRecipients,
      description: desc.trim() || undefined,
      teamAccess,
      access: requestedAccess(draft, creator),
    })
  }

  return (
    <ModalShell
      icon="layers"
      title={t('newProject')}
      onClose={onClose}
      unsent={[!!name.trim() && 'name', !!desc.trim() && 'description']}
      onSubmit={submit}
      canSubmit={canSave}
      submitting={creating}
      submitLabel={creating ? t('creating') : t('createProject')}
      width={480}
      footerLeft={<CreatorNote note={note} leadName={lead.name} />}
    >
      <NameRow nameRef={nameRef} name={name} setName={setName} submit={submit} />
      {/* Alone on its row, it keeps MField's 24px below it. As the last
          child of a row of its own, last:mb-0 took that gap away. */}
      <MField label={t('lead')}>
        <LeadPicker
          on={{ org_id: P.homeOrg }}
          lead={lead}
          disabled={!P.homeOrg}
          busy={false}
          modal
          onPick={changeLead}
        />
        {checkLead && <RecipientNote lead name={lead.name} change={checkLead} />}
      </MField>
      <MField label={t('description')}>
        <LimitedInput
          limit={LIMITS.projectDescription}
          data-project-description
          aria-label={t('description')}
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          className={ctlClass}
        />
      </MField>
      <MField label={t('projectAccess')}>
        <ProjectAccessSelect
          on={{ org_id: P.homeOrg, lead_id: lead.id }}
          teamAccess={teamAccess}
          access={access}
          people={people}
          changedRecipient={checkAccess}
          onReselect={onReselect}
          you={P.CURRENT_USER}
          youName={creatorName}
          onTeamChange={(teamId, level) => {
            setTeamAccess((current) => {
              const updated = { ...current }
              if (level) updated[teamId] = level
              else delete updated[teamId]
              return updated
            })
          }}
          onUserChange={(userId, level, picked) => {
            if (picked) setPeople((current) => new Map(current).set(userId, picked))
            setDraft((current) => afterAccessChange(current, userId, level, creator))
          }}
        />
        {checkAccess && (
          <RecipientNote
            name={people.get(checkAccess.id)?.name ?? t('thisPerson')}
            change={checkAccess}
          />
        )}
        <p className="mt-2 text-sm leading-normal text-text-2">{t('teamAccess')}</p>
      </MField>
    </ModalShell>
  )
}

/** A parent the New sub-project dialog may create under: the opener's,
    known by id, or a row its Project list answered, with that row's name,
    number, tag among equal names and organization. */
type ParentPick = { id: string; name?: string; tag?: string; org?: string }

/** The Project list's words (projectSettings.projects with
    sub_project_parents). Its access_unchecked answer is an `unavailable`
    one with the server's sentence, which shows as it is. */
const parentWords = (t: typeof modalText): ChoiceWords => ({
  held: (held) =>
    held?.state === 'not_ready'
      ? t('projectsNotReady')
      : held?.message
        ? held.message
        : t('projectsHeld'),
  failed: t('projectsFailed'),
  stopped: t('projectsStopped'),
  empty: t('projectsEmpty'),
  none: t('projectsNone'),
})

/** The parent check's line under the Project field, for the read of the
    chosen parent's settings (projectSettings.get), or null when the
    parent may take a sub-project. `opener` says the parent is the one the
    dialog opened with. */
function parentNote(
  t: typeof modalText,
  read: ProjectSettingsRead,
  picked: ParentPick,
  opener: boolean,
) {
  const kept = read.answer
  if (read.state === 'loading') return null
  if (read.afterFailure || read.state === 'failed')
    return kept ? t('projectRecheckFailed', { name: kept.project.name }) : t('projectCheckFailed')
  if (read.state === 'archived' && read.archived)
    return t('parentArchived', { name: read.archived.project.name })
  if (read.state === 'unavailable')
    return opener || !picked.name ? t('openerGone') : t('parentGone', { name: picked.name })
  if (kept && !kept.can_create_sub_project)
    return kept.project.type === 'meta' && kept.parent === null
      ? t('parentAccess', { name: kept.project.name })
      : t('parentInvalid', { name: kept.project.name })
  return null
}

export type SubProjectOptions = {
  shown: ProjectShown
  sees: boolean | null
}

/* New sub-project. Every opener names a parent, which the dialog checks on
   the server while it is open (projectSettings.get, useProjectSettings),
   whose answer names the parent's organization and whether the caller may
   create under it (can_create_sub_project, by management). For a parent
   that cannot take one the dialog says why and offers the Project list,
   the server's parents in that organization (projectSettings.projects with
   sub_project_parents), 25 at a time with a search, read only while open,
   equal names tagged as duplicateNameTags tags them; a pick is checked in
   turn. The Project and Lead popovers wait for the check unless the
   workspace holds the parent, the Lead button reading Loading… meanwhile,
   and use the home organization, else the first, only once it answers
   `unavailable` or fails before it answered. The creator is the caller's seat in that organization
   (P.seatIn), never the home seat, and leads until the Lead popover
   (leadCandidates with the parent) offers someone else; a pick is kept
   through a change of parent, which the create checks again. Create needs
   a current answer that the parent may take a sub-project, so it is off
   while the check loads, failed, refreshes after a failure, or answered
   archived, unavailable or no. The create goes to the answer's
   organization (`shown`). The creator sees the sub-project
   as its lead, or by their own level on the parent, which the parent check
   answers without navigation (`accessible`), so an organization admin who
   manages a parent they take no part in and names someone else as lead
   reads "You won't see this sub-project.", and an unknown answer, as from
   a check that stopped, warns of nothing. Of the store it reads the
   caller's seats and their names, the organizations'
   names, the parent's facts in the project cache and the creator's admin
   flag for the footer; no list, choice or right. The key it sends is the
   name's first candidate (firstKey). */
function NewSubProjectModal({
  init = {},
  creating,
  changedRecipient,
  onReselect,
  onClose,
  onCreate,
  focusAfterClose,
}: ProjectCreationState & {
  init?: { parent?: string }
  onClose: () => void
  onCreate: (p: NewProjectInput, opts: SubProjectOptions) => void
  focusAfterClose?: () => HTMLElement | null
}) {
  const t = useText('modals')
  const [name, setName] = useStateM('')
  const [parent, setParent] = useStateM<ParentPick | null>(init.parent ? { id: init.parent } : null)
  const [picked, setPicked] = useStateM<(LeadPick & { org: string }) | null>(null)
  const nameRef = useRefM(null)
  useEffectM(() => {
    nameRef.current?.focus()
  }, [])

  const read = useProjectSettings(parent?.id ?? null)
  const answer = read.answer
  // the parent, named with the project cache while the dialog shows, whose
  // facts give the popovers their organization while the check loads
  useProjects([parent?.id])
  const held = parent ? P.project(parent.id) : undefined
  // the organization the popovers read in and the create goes to: the
  // check's, a picked row's, the project cache's while it knows the parent,
  // and after an `unavailable` answer or a check that failed before it
  // answered the home organization, else the first, so the Project list
  // stays open to another parent while Create waits for a check
  const known =
    answer?.project.org_id ?? read.archived?.project.org_id ?? parent?.org ?? held?.org ?? ''
  const fallback =
    read.state === 'unavailable' || read.state === 'failed' || !parent
      ? P.homeOrg || P.orgs[0]?.id || ''
      : ''
  const org = known || fallback
  const seat = org ? P.seatIn(org) : ''
  const creatorLead = { id: seat, name: P.user(seat)?.name ?? '' }
  const lead = picked && picked.org === org ? picked : creatorLead
  // a current answer, or one kept while the read refreshes after the tab
  // showed again, decides; one kept after a failure does not
  const current = read.state === 'ok' || (read.state === 'refreshing' && !read.afterFailure)
  const mayCreate =
    !!parent &&
    current &&
    !!answer &&
    answer.project.id === parent.id &&
    answer.can_create_sub_project
  const checkLead = leadChanged(lead, changedRecipient)
  const canSave =
    !creating &&
    !checkLead &&
    name.trim().length > 0 &&
    !overLimit(LIMITS.projectName, name) &&
    mayCreate &&
    !!seat &&
    !!lead.id
  const note = parent ? parentNote(t, read, parent, parent.id === init.parent) : null
  const orgName = P.orgs.length > 1 && org ? P.orgs.find((o) => o.id === org)?.name : undefined
  // whether the creator will see the new sub-project: as its lead, or by
  // their own level on the parent, null while that is unknown
  const sees: boolean | null =
    seat && lead.id === seat
      ? true
      : answer && parent && answer.project.id === parent.id
        ? answer.accessible
        : null

  const submit = () => {
    if (!canSave || !parent || !answer) return
    onCreate(
      {
        key: firstKey(name),
        name: name.trim(),
        type: 'project',
        parent: parent.id,
        lead: lead.id,
        expectedRecipients: leadRecipient(lead, seat),
      },
      {
        shown: { orgId: answer.project.org_id },
        sees,
      },
    )
  }

  return (
    <ModalShell
      icon="layers"
      title={t('newSubProject')}
      onClose={onClose}
      focusAfterClose={focusAfterClose}
      unsent={[!!name.trim() && 'name']}
      onSubmit={submit}
      canSubmit={canSave}
      submitting={creating}
      submitLabel={creating ? t('creating') : t('createSubProject')}
      width={480}
      footerLeft={
        <CreatorNote
          note={creatorNote({
            creator: { id: seat, admin: !!seat && P.isAdmin(seat) },
            lead: lead.id,
            sees,
          })}
          leadName={lead.name}
          kind="sub-project"
        />
      }
    >
      <NameRow nameRef={nameRef} name={name} setName={setName} submit={submit} />
      <div className="flex flex-wrap gap-x-2">
        <MField label={t('project')} flex>
          <ParentPicker org={org} parent={parent} read={read} onPick={(row) => setParent(row)} />
          {orgName && (
            <p data-new-subproject-org="" className="mt-1.5 text-sm text-text-2">
              {t('inOrganization', { name: orgName })}
            </p>
          )}
        </MField>
        <MField label={t('lead')} flex>
          <LeadPicker
            on={parent ? { org_id: org, parent_id: parent.id } : { org_id: org }}
            lead={seat ? lead : null}
            emptyLabel={read.state === 'loading' ? t('loading') : undefined}
            disabled={!org || !parent}
            busy={false}
            modal
            onPick={(person) => {
              onReselect?.(person.id)
              setPicked({ ...person, org })
            }}
          />
          {checkLead && <RecipientNote lead name={lead.name} change={checkLead} />}
        </MField>
      </div>
      {note && (
        <div
          role={read.afterFailure || read.state === 'failed' ? 'alert' : 'status'}
          data-new-subproject-parent-note=""
          className={cn(
            'mb-6 flex flex-wrap items-center gap-2 text-sm leading-normal',
            read.afterFailure || read.state === 'failed' ? 'text-danger' : 'text-text-2',
          )}
        >
          {note}
          {(read.afterFailure || read.state === 'failed') && (
            <Button
              type="button"
              variant="ghost"
              className="h-control-sm text-sm"
              onClick={read.retry}
            >
              {t('tryAgain')}
            </Button>
          )}
        </div>
      )}
    </ModalShell>
  )
}

/* The New sub-project dialog's Project field: a button naming the parent
   once the check answered that it may take a sub-project, "Choose a
   project…" otherwise and "Loading…" while it checks, which opens the
   server's parents in organization `org`. Its popover is modal, so its
   list scrolls inside the modal dialog (qivo Popover). While the check
   loads the button is marked disabled but stays focusable, and a press
   opens nothing. A keyboard pick starts a check as the popover closes and
   focus returns to the button, which a disabled one would drop to the
   page. */
function ParentPicker({
  org,
  parent,
  read,
  onPick,
}: {
  org: string
  parent: ParentPick | null
  read: ProjectSettingsRead
  onPick: (row: ParentPick) => void
}) {
  const t = useText('modals')
  const answer = read.answer && parent && read.answer.project.id === parent.id ? read.answer : null
  const loading = read.state === 'loading' && !!parent
  // the parent the check said may take a sub-project, named also while it
  // refreshes or after a failure, when Create waits for a current answer
  const shows = read.state === 'ok' || read.state === 'refreshing' || read.state === 'failed'
  const named =
    answer && shows && answer.can_create_sub_project
      ? `${answer.project.name}${parent?.tag ? ` ${parent.tag}` : ''}`
      : null
  const label = loading ? t('loading') : (named ?? t('chooseProject'))
  return (
    <Popover
      picker
      width={300}
      backLayer
      modal
      onEscapeKeyDown={escapeClearsFirst('data-new-subproject-parent-search')}
      wrapStyle={{ minWidth: 0 }}
      button={(toggle) => (
        <FieldTrigger
          data-new-subproject-parent={named ? (parent?.id ?? '') : ''}
          aria-label={named === null ? t('noProjectChosen') : t('projectChosen', { name: named })}
          aria-busy={loading || undefined}
          aria-disabled={loading || undefined}
          disabled={!loading && !org}
          onClick={(event) => {
            // Radix's trigger opens only when the click is not prevented
            if (loading) event.preventDefault()
            else toggle()
          }}
          className="w-full max-w-full aria-disabled:cursor-progress aria-disabled:opacity-55"
        >
          <span className={named ? 'min-w-0 truncate' : 'min-w-0 truncate text-text-2'}>
            {label}
          </span>
        </FieldTrigger>
      )}
    >
      {(close) => (
        <ParentChoiceList
          org={org}
          chosen={named ? (parent?.id ?? null) : null}
          onPick={(row) => close(() => onPick(row))}
        />
      )}
    </Popover>
  )
}

/* The open Project list: a search and the server's parents with Load
   more, read once a batch, tagged where names are equal among the loaded
   rows. */
function ParentChoiceList({
  org,
  chosen,
  onPick,
}: {
  org: string
  chosen: string | null
  onPick: (row: ParentPick) => void
}) {
  const t = useText('modals')
  const [text, setText] = useStateM('')
  const { tooLong, settled: query } = useSettledSearch(text, LIMITS.search)
  const list = usePagedList({
    key: `${org}|${query}`,
    source: { kind: 'once', read: (at) => P.subProjectParents(org, query, at.after) },
    batch: (answer: SubProjectParents) => (answer.state === 'ready' ? answer : null),
    id: (row: SubProjectParent) => row.id,
    most: ACCESS_CAPS.choices,
  })
  const end = listEnd(list, query !== '')
  const tags = duplicateNameTags(
    list.rows.map((row) => ({ id: row.id, org, parent: undefined, name: row.name, num: row.num })),
  )
  return (
    <div data-new-subproject-parents="" className="flex flex-col gap-1">
      <PickerSearch
        text={text}
        onText={setText}
        label={t('searchProjects')}
        probe="data-new-subproject-parent-search"
      />
      <PickerList className="max-h-[280px] overflow-y-auto">
        {list.rows.map((row) => {
          const tag = tags.get(row.id)
          return (
            <MenuItem
              key={row.id}
              active={chosen === row.id}
              onClick={() => onPick({ id: row.id, name: row.name, tag, org })}
              data-new-subproject-parent-choice={row.id}
            >
              <span className="min-w-0 truncate">{row.name}</span>
              {tag && <span className="shrink-0 text-text-2">{tag}</span>}
            </MenuItem>
          )
        })}
        <ChoiceEnd end={end} tooLong={tooLong} list={list} words={parentWords(t)} />
      </PickerList>
    </div>
  )
}

/** Why a control of the person's own new task that reads the server about
    the task waits until it is saved (components/rowElements.tsx). */
export { WAITS_FOR_SAVE }
/** Why a change to a task the task window shows from its own read waits
    while that read failed or runs again: Qivo cannot tell whether someone
    changed the task meanwhile. */
export const WAITS_FOR_CHECK = () => modalText('waitsForCheck')
/** Why moving, archiving or deleting a task the window shows from its own
    read is off while that read holds no whole list of its subtasks. */
export const FAMILY_UNKNOWN = () => modalText('familyUnknown')

/** Why a task's Move or Archive or delete window cannot act, with no
    family (P.familyOf). The person's new task shown from what its create
    sent waits until it is saved, and one the window shows from its own
    read waits for that read to be current again (P.answerSaveWaits), else
    for its whole subtask list, as the task window's menu says (IssueDetail
    fateTip). */
const familyWait = (it: IssueVM) =>
  P.taskDetail(it.uuid, it.org)?.saving
    ? WAITS_FOR_SAVE()
    : P.answerSaveWaits(it.id)
      ? WAITS_FOR_CHECK()
      : FAMILY_UNKNOWN()

/** What the Move window's list says at its end: no other sub-project the
    person may move the task to. */
const moveTargetWords = (t: typeof modalText): ChoiceWords => ({
  ...TARGET_WORDS,
  empty: t('moveEmpty'),
  none: t('moveNone'),
})

/* ---------- Move issue ----------
   The task is the window's (`task`), shown from its own read. What the
   move takes along and who would lose access come from its family
   (P.familyOf), read on every render, so a family that turns unknown while
   the window is open, as when the window's read fails, shows the reason
   and refuses the move. */
function MoveIssueModal({
  task: it,
  onClose,
  onMove,
  focusAfterClose,
}: {
  task: IssueVM
  onClose: () => void
  onMove: (target: string) => void
  focusAfterClose?: () => HTMLElement | null
}) {
  const t = useText('modals')
  const family = P.familyOf(it)
  // Same-organization destinations with write access, from the server
  // (projectNav.targets in the task's organization, components/
  // TargetPicker.tsx), the task's own sub-project marked current. The
  // server checks access at both ends; a move preserves the task's
  // immutable number. A chosen row seeds its facts into the project cache,
  // and the window names it while it shows, so the move reads whether the
  // person may write there from the cache.
  const [target, setTarget] = useStateM('')
  // the chosen row's name, for the note under the list
  const [targetName, setTargetName] = useStateM('')
  const retryTarget = useProjects([target || null])
  // A subtask stays in its parent's sub-project, so a move to any other
  // sub-project carries the subtasks, archived ones included. Archived
  // tasks are not in this view, so the server answers whether any would
  // move to the chosen sub-project.
  const [asked, setAsked] = useStateM<{ target: string; carries: boolean } | null>(null)
  const crossing = !!target && target !== it.project
  useEffectM(() => {
    if (!crossing) return
    let live = true
    P.moveCarriesSubtasks(it, target).then((carries) => {
      if (live && carries !== null) setAsked({ target, carries })
    })
    return () => {
      live = false
    }
  }, [crossing, it.uuid, target])
  // Move waits for the project cache's answer of the chosen row, one round
  // trip after the pick, as the store moves only into a target it answered
  // writable (P.moveIssue); one it answers gone, as a concurrently deleted
  // one, or with a level without Edit, as after the person's access there
  // was lowered while the window was open, never enables Move, and the note
  // under the list says why
  const targetValid =
    !!target && P.projectState(target) === 'ok' && !!P.project(target) && P.canWrite(target)
  const moving = targetValid && target !== it.project
  // whoever works on the task or its subtasks must keep access after the
  // move: the server checks every one at full scope and refuses the move
  // with a sentence that says what to change, which is toasted and the
  // move taken back (the store holds no one else to name here), as are
  // the refusals of a family too large to move
  const canMove = !!target && moving && !!family
  // a subtask stays in its parent's sub-project, so a move to another
  // sub-project leaves the parent and carries the subtasks along; the
  // dialog says so
  const moved = moving && family ? P.moveFamily(it, target, family) : null
  const carries = !!moved?.carriesSubtasks || (asked?.target === target && asked.carries)
  const parentKey = it.parent ? family?.byId[it.parent]?.key : undefined
  const notes = [
    !family && t('waitNotice', { reason: familyWait(it) }),
    moved?.leavesParent &&
      (parentKey
        ? t('leavesParent', { task: it.key, parent: parentKey })
        : t('leavesFamily', { task: it.key })),
    moving && carries && t('movesSubtasks'),
  ].filter((note): note is string => !!note)
  // no dirty-draft guard any more: the issue's key is org-scoped and
  // immutable (0050), so a move no longer remounts the editor — an open
  // description draft survives the move untouched
  const submit = () => {
    if (!canMove) return
    onMove(target)
  }
  return (
    <ModalShell
      icon="arrowRight"
      title={t('moveTask')}
      badge={it.key}
      onClose={onClose}
      focusAfterClose={focusAfterClose}
      onSubmit={submit}
      canSubmit={canMove}
      submitLabel={t('move')}
      width={440}
    >
      <MField label={t('moveTo')}>
        <TargetPicker
          label={t('moveTo')}
          org={it.org}
          value={target || null}
          current={it.project}
          onChoose={(row) => {
            setTarget(row.id)
            setTargetName(row.name)
          }}
          words={moveTargetWords(t)}
        />
        <TargetNote
          id={target || null}
          name={P.project(target)?.name ?? (targetName || t('thisSubProject'))}
          retry={retryTarget}
          readOnly={(name) => t('cannotMove', { name })}
        />
      </MField>
      {notes.length > 0 && (
        <div
          data-move-notes
          className="[font-size:var(--fs-base)] [color:var(--text-2)] [line-height:1.5] [margin-top:12px] flex flex-col gap-2"
        >
          {notes.map((note) => (
            <p key={note} data-move-note>
              {note}
            </p>
          ))}
        </div>
      )}
    </ModalShell>
  )
}

/* ---------- Removing access from someone who has work ----------
   Shown before access is removed when someone would lose sight of open
   tasks they are assigned to or reviewing: a person's or a team's grant in
   project settings, or a member leaving a team or a team being deleted in
   Team settings. The press asks the server's preview first
   (useAccessRemoval, P.startRemoval), and the window shows that answer
   only: who loses sight, the tasks the caller may read (up to
   LIMITS.reassign.max, with a count of the rest and of those in projects
   the caller cannot see), and whether each choice passes the write's
   rules, never a task or a figure of the store's own.
   Keeping them as Viewers is selected first; reassigning hands every
   listed task to one person the server lists (ReassignPicker), or to
   nobody, and then removes the access. Removing someone whose grant is
   already Viewer leaves only the reassignment. A choice the server refuses
   is disabled with its sentence, and with both refused only Cancel acts.
   The window asks the server again before it saves, with the chosen
   person, so a choice applies only to the tasks the person read. If they
   or the chosen person's eligibility changed meanwhile, the window shows
   the new answer and asks again. It stays open, and keeps the settings
   behind it out of reach, until the server has accepted the removal. A
   check that fails or that the server cannot answer removes nothing and
   says so. If a write is refused the access stays and so does the window,
   with the answer the server gives then. If someone else removed the
   access meanwhile, it closes and says so. During a pause an admin
   can still remove a grant or member, leaving the tasks in place, but
   cannot delete a team. Never retry a refused team grant removal or
   team deletion automatically, even if the choices changed. */

/* What the window compares before it saves: each listed holding, the
   people who lose sight (also of tasks it does not list, whom Keep as
   Viewer grants Viewer), the counts, the Keep targets and what the Keep
   text says each person can still change, and which choices the server
   offers and allows. */
const removalKey = (a: RemovalAnswer): string =>
  JSON.stringify([
    a.items.map((i) => `${i.task_id}:${i.project_id}:${i.role}:${i.holder_id}`).sort(),
    a.people.map((p) => p.id).sort(),
    a.tasks,
    a.hidden,
    a.items_total,
    a.keep.targets,
    a.keep.changers.map((c) => `${c.id}:${c.projects.join(',')}:${c.more}`).sort(),
    a.keep.offered,
    a.keep.allowed,
    a.reassign.allowed,
  ])

/** The person Reassign hands the tasks to, as the picker named them, null
    for Unassigned. */
type Taker = ReassignChoice | null

type RemovalReview = {
  answer: RemovalAnswer
  peopleChanged: boolean
  changed: RemovalAnswer['people']
  replaced: boolean
  taker: Taker
  otherChanges: boolean
  lost?: 'reassignLost' | 'keepLost'
}

function removalNotice(t: typeof modalText, list: Intl.ListFormat, review: RemovalReview) {
  const { answer, peopleChanged, changed, replaced, taker, otherChanges, lost } = review
  const names = changed.map((p) => p.name || t('someone'))
  const lines: string[] = []
  if (peopleChanged) lines.push(t('affectedChanged'))
  if (names.length === 1) lines.push(t('recipientChanged', { name: names[0] }))
  if (names.length > 1) lines.push(t('recipientsChanged', { names: list.format(names) }))
  if (lost || !answer.tasks) {
    if (replaced) lines.push(t('recipientChanged', { name: taker?.name || t('someone') }))
    lines.push(lost ? t(lost) : t('noReassignment'))
    lines.push(
      lost && answer.keep.offered && answer.keep.allowed
        ? t('chooseKeep')
        : answer.leave_only || !answer.tasks
          ? t('cancelAndRestart')
          : t('cancelOnly'),
    )
  } else if (lines.length) lines.push(t('checkTasks'))
  else if (!replaced || otherChanges) lines.push(t('accessChanged'))
  return lines.join(' ')
}

function AccessRemovalModal({
  change,
  answer,
  onRemoved,
  onClose,
  focusAfterClose,
}: {
  change: AccessRemoval
  /** the server's preview that opened the window (P.startRemoval) */
  answer: RemovalAnswer
  /** runs once the access is gone: the server accepted the removal the
      window sent, or said it was gone already */
  onRemoved?: () => void
  onClose: () => void
  /** what takes focus as the window closes, as the removal takes the row
      of the button that opened it away before the server accepts it */
  focusAfterClose?: () => HTMLElement | null
}) {
  const t = useText('modals')
  const [review, setReview] = useStateM<RemovalReview | null>(null)
  const locale = useCurrentLocale()
  const list = new Intl.ListFormat(locale === 'en' ? 'en-GB' : locale)
  const message = review && removalNotice(t, list, review)
  const shown = review?.answer ?? answer
  const readOnly = readOnlyRefusal(shown)
  const names = shown.people.map((p) => p.name || t('someone'))
  const listPeople = names.length > 3
  const notice = useRefM<HTMLDivElement>(null)
  const details = useRefM<HTMLElement>(null)
  useEffectM(() => {
    if (!review) return
    if (listPeople && details.current) details.current.scrollTop = 0
    notice.current?.focus()
  }, [review, listPeople])
  const [saving, setSaving] = useStateM(false)
  const beforeSave = useRefM<HTMLElement | null>(null)
  useFocusWhenGone(saving, () => beforeSave.current)
  const keepOk = shown.keep.offered && shown.keep.allowed
  const reassignOk = shown.reassign.allowed
  const [keep, setKeep] = useStateM(answer.keep.offered && answer.keep.allowed)
  const [to, setTo] = useStateM<Taker>(null)
  const taker = keep ? null : to
  const preview = () => P.previewRemoval(change, taker?.id, taker?.invitation_revision)
  const [dropped, setDropped] = useStateM<{
    taker: Taker
    replaced: boolean
    ineligible: boolean
    single: boolean
  } | null>(null)
  // when the window last asked again: the click right after (a double click,
  // a repeated Enter) must not apply to an answer nobody has read yet
  const askedAt = useRefM(0)
  // answers that arrive after the window closed do nothing
  const open = useRefM(true)
  useEffectM(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
  const count = shown.tasks
  const tasks = t('tasks', { count })
  // the team and the person as the page that pressed showed them (the
  // change's label, and a member's team), the store's team only as a
  // fallback
  const team =
    'teamId' in change
      ? ((change.kind !== 'teamMember' ? change.label : change.team) ??
        P.teamById(change.teamId)?.name)
      : undefined
  const teamName = teamNoun(team)
  const person =
    'userId' in change
      ? shown.people.find((p) => p.id === change.userId)?.name || change.label || t('someone')
      : ''
  const refs = new Map(shown.projects.map((p) => [p.id, p]))
  const places = shown.keep.targets.flatMap((id) => refs.get(id) ?? [])
  const placesShown = places.length > 3 ? places.slice(0, 2) : places
  const more = places.length - placesShown.length
  const projectNames = placesShown.map((p) => P.projectLabel(p))
  if (more) projectNames.push(t('otherProjects', { count: more }))
  let placeIndex = 0
  const projects = []
  for (const { type, value } of list.formatToParts(projectNames)) {
    const project = type === 'element' ? placesShown[placeIndex++] : undefined
    projects.push(
      project ? (
        <b key={project.id} className="text-text-1">
          {value}
        </b>
      ) : (
        value
      ),
    )
  }
  const people = listPeople ? t('people', { count: names.length }) : list.format(names)
  const deleting = change.kind === 'deleteTeam'
  const wholeTeam = deleting || change.kind === 'teamGrant'
  // the distinct tasks listed, the rest the caller may read, and those in
  // projects the caller cannot see, which the list never names
  const listed = new Set(shown.items.map((i) => i.task_id)).size
  const unlisted = count - shown.hidden - listed
  const title =
    change.kind === 'userGrant'
      ? t('removePerson', { person })
      : change.kind === 'teamGrant'
        ? t('removeTeam', { team: teamName })
        : change.kind === 'teamMember'
          ? t('removeMember', { person, team: teamName })
          : t('deleteTeam', { team: teamName })
  const keepLabel =
    change.kind === 'teamMember'
      ? t('keepAndRemove')
      : deleting
        ? shown.people.length === 1
          ? t('keepAndDelete')
          : t('keepAllAndDelete')
        : t('changeToViewer')
  // Reassign waits for a new choice once the chosen person was dropped
  const choosing = keep ? keepOk : reassignOk && dropped === null
  const askAgain = (next: RemovalAnswer, refused?: 'leave' | 'settle') => {
    const seen = new Map(shown.people.map((p) => [p.id, p.invitation_revision]))
    const peopleChanged =
      wholeTeam && (next.people.length !== seen.size || next.people.some((p) => !seen.has(p.id)))
    const changed = next.people.filter(
      (p) => seen.has(p.id) && seen.get(p.id) !== p.invitation_revision,
    )
    const ineligible = taker !== null && !next.reassign.holder_eligible
    const replaced =
      taker !== null &&
      (next.reassign.holder_changed ||
        (!ineligible && taker.invitation_revision !== next.reassign.holder_revision))
    const recipientsChanged = peopleChanged || changed.length > 0 || replaced
    if (!recipientsChanged && (next.leave_only || next.tasks === 0)) {
      if (!refused || (refused === 'settle' && !wholeTeam && next.leave_only)) return false
    }
    const otherChanges = removalKey(next) !== removalKey(shown)
    if (!refused && !recipientsChanged && !ineligible && !otherChanges) return false
    askedAt.current = Date.now()
    beforeSave.current = null
    const nextKeep = next.keep.offered && next.keep.allowed
    setKeep((chosen) =>
      chosen ? nextKeep || !next.reassign.allowed : !next.reassign.allowed && nextKeep,
    )
    const nextReview = { answer: next, peopleChanged, changed, replaced, taker, otherChanges }
    if (next.tasks === 0) {
      setReview(nextReview)
      return true
    }
    if (!next.reassign.allowed && (shown.reassign.allowed || !nextKeep)) {
      setReview({ ...nextReview, lost: shown.reassign.allowed ? 'reassignLost' : 'keepLost' })
      if (to !== null || dropped !== null)
        setDropped({ taker: null, replaced: false, ineligible: false, single: false })
      setTo(null)
      return true
    }
    setReview(nextReview)
    if (ineligible || replaced) {
      setDropped({ taker, replaced, ineligible, single: next.tasks === 1 })
      setTo(null)
    }
    return true
  }
  const finish = (checked: RemovalAnswer) => {
    const target = { to: taker?.id ?? null, expectedRecipient: taker?.invitation_revision ?? null }
    const leave = checked.leave_only || checked.tasks === 0
    const removal = leave
      ? P.removeLeavingTasks(change, checked, shown, target)
      : P.removeAccess(change, keep ? { keep: true } : target, shown)
    void removal.then(async (removed) => {
      if (removed) {
        onRemoved?.()
        return onClose()
      }
      const now = await preview()
      if (!open.current) return
      if (now === null || now.state === 'too_large') return setSaving(false)
      if (now.state === 'refused') return onClose()
      if (now.state === 'unavailable' || !now.pending) {
        onRemoved?.()
        return onClose()
      }
      if (!askAgain(now, leave ? 'leave' : 'settle')) return finish(now)
      setSaving(false)
    })
  }
  const submit = () => {
    if (saving || !choosing || Date.now() - askedAt.current < 1000) return
    if (P.refusePausedEdit()) return
    const active = document.activeElement
    beforeSave.current = active instanceof HTMLElement ? active : null
    setSaving(true)
    void preview().then((now) => {
      if (!open.current) return
      if (now === null) {
        setSaving(false)
        window.showToast?.(REMOVAL_UNCHECKED(), 'error')
        return
      }
      if (now.state === 'unavailable' || (now.state === 'ok' && !now.pending)) {
        // someone else removed this access meanwhile: say so instead of a silent close
        window.showToast?.(`${P.removalGoneText(change)} ${modalText('nothingChanged')}`, 'info')
        onRemoved?.()
        onClose()
        return
      }
      if (now.state === 'refused') {
        window.showToast?.(readOnlyRefusal(now) ?? sentence(now.message), 'error')
        onClose()
        return
      }
      if (now.state === 'too_large') {
        // the check with a chosen person reads more than the press did, so
        // the person may still choose Unassigned or Keep as Viewer
        setSaving(false)
        window.showToast?.(sentence(now.message), 'error')
        return
      }
      if (askAgain(now)) return setSaving(false)
      finish(now)
    })
  }
  if (count === 0) {
    return (
      <ModalShell
        icon="warning"
        title={title}
        onClose={onClose}
        focusAfterClose={focusAfterClose}
        footer={(close) => (
          <Button type="button" variant="ghost" className="ml-auto" onClick={close}>
            {t('cancel')}
          </Button>
        )}
      >
        <div data-access-removal>
          <div
            ref={notice}
            tabIndex={-1}
            role="status"
            data-access-removal-notice
            className="wrap-anywhere text-sm text-danger"
          >
            {message}
          </div>
        </div>
      </ModalShell>
    )
  }
  const option = (selected: boolean, enabled: boolean) =>
    cn(
      'flex flex-col rounded-lg border p-3',
      selected && enabled
        ? '[border-color:var(--primary)] [background:var(--accent-soft)]'
        : 'border-border',
      !enabled && 'opacity-70',
    )
  return (
    <ModalShell
      icon="warning"
      title={title}
      onClose={onClose}
      focusAfterClose={focusAfterClose}
      busy={saving}
      onSubmit={submit}
      canSubmit={!saving && choosing}
      submitLabel={
        saving
          ? t('saving')
          : keep
            ? keepLabel
            : deleting
              ? t('reassignAndDelete')
              : t('reassignAndRemove')
      }
      width={500}
    >
      <div data-access-removal className="flex flex-col gap-3">
        <p className="wrap-anywhere [font-size:var(--fs-base)] [color:var(--text-2)] [line-height:1.5]">
          <ModalText
            message={
              names.length === 1
                ? placesShown.length
                  ? 'assignedPersonIn'
                  : 'assignedPerson'
                : placesShown.length
                  ? 'assignedPeopleIn'
                  : 'assignedPeople'
            }
            parts={{ person: people, people, tasks, projects }}
          />
        </p>
        {/* a live region from the start, so a screen reader reads each
            notice as the window asks again; no gap of its own while empty */}
        <div
          ref={notice}
          tabIndex={-1}
          role="status"
          data-access-removal-notice
          className="-mt-3 wrap-anywhere"
        >
          {message && <p className="mt-3 text-sm [color:var(--danger)]">{message}</p>}
          {reassignOk && dropped !== null && (
            <p className={cn('text-sm text-danger', message ? 'mt-1' : 'mt-3')}>
              {dropped.replaced && (
                <>{t('recipientChanged', { name: dropped.taker?.name || t('someone') })} </>
              )}
              {dropped.ineligible
                ? t(dropped.single ? 'cannotTakeTask' : 'cannotTakeTasks', {
                    name: dropped.taker?.name || t('someone'),
                  })
                : t('chooseAgain')}
            </p>
          )}
        </div>
        <section
          ref={details}
          aria-label={t('affected')}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the list must scroll by keyboard
          tabIndex={0}
          className="max-h-48 overflow-auto rounded-lg border border-border"
        >
          {listPeople && (
            <ul className="wrap-anywhere px-3 py-2 text-sm text-text-1">
              {shown.people.map((p) => (
                <li key={p.id}>{p.name || t('someone')}</li>
              ))}
            </ul>
          )}
          {shown.items.map((i) => {
            const holder = shown.people.find((p) => p.id === i.holder_id)
            const role = i.role === 'reviewer' ? t('reviewer') : t('assignee')
            return (
              <div
                key={`${i.task_id}:${i.role}:${i.holder_id}`}
                data-access-removal-task={i.task_id}
                className="flex items-center gap-2.5 border-t border-border px-3 py-2 text-sm first:border-t-0"
              >
                <span className="w-12 shrink-0 font-mono text-xs text-text-2">
                  {issueKey(i.num)}
                </span>
                <span className="min-w-0 flex-1 truncate text-text-1">{i.title}</span>
                <span className="shrink-0 text-xs text-text-2">
                  {names.length > 1
                    ? t('personRole', { name: (holder?.name || t('someone')).split(' ')[0], role })
                    : role}
                </span>
              </div>
            )
          })}
          {unlisted > 0 && (
            <div className="border-t border-border px-3 py-2 text-sm text-text-2 first:border-t-0">
              {t('moreTasks', { count: unlisted })}
            </div>
          )}
          {shown.hidden > 0 && (
            <div
              data-access-removal-hidden
              className="border-t border-border px-3 py-2 text-sm text-text-2 first:border-t-0"
            >
              {t('hiddenTasks', { count: shown.hidden })}
            </div>
          )}
        </section>
        {shown.keep.offered && (
          <div className={option(keep, keepOk)} data-access-removal-keep>
            <Label
              className={cn(
                'flex items-start gap-2.5 font-normal',
                keepOk ? 'cursor-pointer' : 'cursor-default',
              )}
            >
              <Input
                type="radio"
                name="access-removal"
                checked={keep && keepOk}
                // as the picker, so the choice on screen stays the one saved
                disabled={!keepOk || saving}
                onChange={() => setKeep(true)}
                className="mt-0.5"
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-base font-semibold text-text-1">{t('keepViewer')}</span>
                <span className="text-sm text-text-2">
                  {keepOk
                    ? P.keepText(change, shown)
                    : shown.keep.refusal == null
                      ? t('cannotKeep')
                      : (readOnly ?? sentence(shown.keep.refusal))}
                </span>
              </span>
            </Label>
          </div>
        )}
        <div className={option(!keep, reassignOk)} data-access-removal-reassign>
          <Label
            className={cn(
              'flex items-start gap-2.5 font-normal',
              reassignOk ? 'cursor-pointer' : 'cursor-default',
            )}
          >
            {shown.keep.offered && (
              <Input
                type="radio"
                name="access-removal"
                checked={!keep && reassignOk}
                disabled={!reassignOk || saving}
                onChange={() => setKeep(false)}
                className="mt-0.5"
              />
            )}
            <span className="flex flex-col gap-0.5">
              <span className="text-base font-semibold text-text-1">
                {deleting
                  ? count === 1
                    ? t('reassignTaskDelete')
                    : t('reassignTasksDelete', { tasks })
                  : count === 1
                    ? t('reassignTaskRemove')
                    : t('reassignTasksRemove', { tasks })}
              </span>
              <span className="text-sm text-text-2">
                {reassignOk
                  ? t('reviewersMove')
                  : shown.reassign.refusal == null
                    ? t('cannotReassign')
                    : (readOnly ?? sentence(shown.reassign.refusal))}
              </span>
            </span>
          </Label>
          {/* outside the label, so opening the picker never toggles the radio */}
          <div className={cn('mt-2 min-w-0', shown.keep.offered && 'ml-6.5')}>
            <ReassignPicker
              change={change}
              to={to}
              disabled={!reassignOk || saving}
              onPick={(taker) => {
                setTo(taker)
                setDropped(null)
                setKeep(false)
              }}
            />
          </div>
        </div>
      </div>
    </ModalShell>
  )
}

/** The most people the Reassign picker gathers with Load more, as API
    access's person filter does; past it a search narrows the list. */
const TAKERS_MOST = 500

/* The Reassign picker: a button naming Unassigned or the chosen person
   that opens a list read from the server a batch at a time
   (P.reassignChoices), as API access's person filter does. The chosen
   person stays named on the button through later searches, also when no
   loaded batch holds them, and the window checks them again before it
   saves. */
function ReassignPicker({
  change,
  to,
  disabled,
  onPick,
}: {
  change: AccessRemoval
  to: Taker
  disabled: boolean
  onPick: (taker: Taker) => void
}) {
  const t = useText('modals')
  const label = to?.name ?? t('unassigned')
  // the chosen person, named while the button shows them after the list
  // closes, so their portrait loads
  useOrgPeople(change.orgId ?? P.homeOrg, [to?.id])
  return (
    <Popover
      picker
      width={280}
      backLayer
      onEscapeKeyDown={(event) => {
        // Escape clears the search first (ReassignChoiceList), and closes
        // the list once the search is empty, never the window
        const field = event.target
        if (field instanceof HTMLInputElement && field.matches('[data-reassign-search]'))
          if (field.value !== '') event.preventDefault()
      }}
      wrapStyle={{ minWidth: 0 }}
      button={(toggle) => (
        <FieldTrigger
          data-reassign-to={to?.id ?? ''}
          aria-label={t('newAssignee', { name: label })}
          disabled={disabled}
          onClick={toggle}
          className="max-w-full has-[[data-slot=avatar]]:h-auto has-[[data-slot=avatar]]:min-h-[46px] has-[[data-slot=avatar]]:py-2"
        >
          <span className="flex min-w-0 items-center gap-2">
            {to !== null && <Avatar id={to.id} size={28} />}
            <span className="min-w-0 truncate">{label}</span>
          </span>
        </FieldTrigger>
      )}
    >
      {(close) => (
        <ReassignChoiceList
          change={change}
          to={to}
          onPick={(taker) => close(() => onPick(taker))}
        />
      )}
    </Popover>
  )
}

/* The open Reassign picker: Unassigned, a search, then the people the
   server lists in name order, matching the search once typing rests, with
   Load more. It reads its batches on demand through the shared paged list
   (lib/pagedList.ts), never live, and drops them when it closes. A batch
   the read budget stopped, that failed or that holds no row never reads as
   the end of the list, and one the server answered without rows, the
   first or a Load more, says why. */
function ReassignChoiceList({
  change,
  to,
  onPick,
}: {
  change: AccessRemoval
  to: Taker
  onPick: (taker: Taker) => void
}) {
  const t = useText('modals')
  const [text, setText] = useStateM('')
  const { tooLong, settled: query } = useSettledSearch(text, LIMITS.search)
  const list = usePagedList({
    key: `${JSON.stringify(change)}|${query}`,
    source: { kind: 'once', read: (at) => P.reassignChoices(change, query, at.after) },
    batch: (answer: ReassignChoices) => (answer.state === 'ready' ? answer : null),
    id: (person: ReassignChoice) => person.id,
    most: TAKERS_MOST,
  })
  const end = listEnd(list, query !== '')
  // the picker's people, named while it is open, in the change's
  // organization
  usePeople(list.rows.map((person) => ({ org: change.orgId ?? P.homeOrg, id: person.id })))
  // the answer of a read that holds no rows says why: the first read's, or
  // a Load more's, after which Try again would only ask the same
  const held = end === 'held' ? list.answers[0] : (list.failure ?? undefined)
  const heldLine =
    held === undefined
      ? t('peopleHeld')
      : held.state === 'not_ready'
        ? t('peopleHeld')
        : held.state === 'refused' || held.state === 'too_large'
          ? (readOnlyRefusal(held) ?? sentence(held.message))
          : held.state === 'unavailable'
            ? t('removalGone')
            : null
  return (
    <div data-reassign-people="" className="flex flex-col gap-1">
      <FilterSearch
        limited
        aria-label={t('searchPeople')}
        data-reassign-search=""
        placeholder={t('searchPeople')}
        value={text}
        onValue={setText}
      />
      <PickerList className="max-h-[280px] overflow-y-auto">
        <MenuItem active={to === null} onClick={() => onPick(null)} data-reassign-choice="">
          {t('unassigned')}
        </MenuItem>
        {list.rows.map((person) => (
          <MenuItem
            key={person.id}
            active={to?.id === person.id && to.invitation_revision === person.invitation_revision}
            onClick={() => {
              // a pick outlives the list, so its row is kept as a name
              P.takePeople(change.orgId ?? P.homeOrg, [person])
              onPick(person)
            }}
            data-reassign-choice={person.id}
          >
            <Avatar id={person.id} size={20} />
            <span className="min-w-0 truncate">{person.name}</span>
            {person.kind === 'agent' && (
              <span className="ml-auto text-xs text-text-2">{t('agent')}</span>
            )}
          </MenuItem>
        ))}
        {tooLong ? (
          <p className="px-2 py-1 text-sm text-text-2">{limitSentence(LIMITS.search)}</p>
        ) : end === 'loading' ? (
          <p role="status" className="px-2 py-1 text-sm text-text-2">
            {t('loadingPeople')}
          </p>
        ) : end === 'held' || (end === 'failed' && list.failure !== null) ? (
          <p role="status" data-reassign-held="" className="px-2 py-1 text-sm text-text-2">
            {heldLine}
          </p>
        ) : end === 'failed' ? (
          <div role="alert" className="flex items-center gap-2 px-2 py-1 text-sm text-danger">
            {t('peopleFailed')}
            <Button
              type="button"
              variant="ghost"
              className="h-control-sm text-sm"
              // a failed Load more keeps its place; a failed first batch
              // starts again
              onClick={() => list.retry()}
            >
              {t('tryAgain')}
            </Button>
          </div>
        ) : end === 'full' ? (
          <p className="px-2 py-1 text-sm text-text-2">{t('narrowList')}</p>
        ) : end === 'more' ? (
          <>
            {list.stopped && <p className="px-2 py-1 text-sm text-text-2">{t('peopleStopped')}</p>}
            <MenuItem data-reassign-more="" disabled={list.phase === 'more'} onClick={list.more}>
              {list.phase === 'more' ? t('loading') : t('loadMore')}
            </MenuItem>
          </>
        ) : end === 'none' ? (
          <p className="px-2 py-1 text-sm text-text-2">{t('peopleNone')}</p>
        ) : null}
      </PickerList>
    </div>
  )
}

/* ---------- Archive or delete ----------
   One window for the two ways work leaves the board. Archive puts it away
   where its editors can restore it, and Delete moves it to Deleted items. The
   two choices are radio cards; the arrow keys move between them, and the
   reason typed under them survives a switch. What either choice takes along
   (subtasks, sub-projects) is listed above the cards. */

type Fate = 'archive' | 'delete'

/** One of the window's two radio cards. `extra` sits below the card's label,
    outside it, so a control there never switches cards. */
function FateCard({
  name,
  checked,
  onSelect,
  fate,
  danger = false,
  autoFocus = false,
  extra,
  children,
}: {
  name: string
  checked: boolean
  onSelect: () => void
  fate: Fate
  danger?: boolean
  /** the selected card when the window opens takes the first focus */
  autoFocus?: boolean
  extra?: ReactNodeM
  children: ReactNodeM
}) {
  const t = useText('modals')
  return (
    <div
      data-fate-card={fate}
      className={cn(
        'flex flex-col rounded-lg border p-3',
        !checked
          ? 'border-border'
          : danger
            ? '[border-color:var(--danger)] [background:var(--danger-soft)]'
            : '[border-color:var(--primary)] [background:var(--accent-soft)]',
      )}
    >
      <Label className="flex cursor-pointer items-start gap-2.5 font-normal">
        <Input
          type="radio"
          name={name}
          value={fate}
          checked={checked}
          onChange={onSelect}
          data-autofocus={autoFocus ? '' : undefined}
          className={cn('mt-0.5', danger && 'accent-danger')}
        />
        <span className="flex flex-col gap-0.5">
          <span
            className={cn(
              'text-base font-semibold',
              danger && checked ? 'text-danger' : 'text-text-1',
            )}
          >
            {t(fate)}
          </span>
          <span className="text-sm text-text-2">{children}</span>
        </span>
      </Label>
      {extra && <div className="pl-[26px]">{extra}</div>}
    </div>
  )
}

/** The checkbox in a selected card that takes the subtasks along, with what
    happens to them when it is cleared. */
function SubtaskChoice({
  label,
  checked,
  onChange,
  danger = false,
}: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  danger?: boolean
}) {
  const t = useText('modals')
  return (
    <div className="mt-3">
      <Label className="flex w-fit cursor-pointer items-center gap-2 font-normal text-text-1">
        <Checkbox
          data-subtask-choice
          checked={checked}
          onCheckedChange={(value) => onChange(value === true)}
          className={cn(
            danger &&
              'data-[state=checked]:border-danger data-[state=checked]:bg-danger dark:data-[state=checked]:bg-danger',
          )}
        />
        {label}
      </Label>
      {!checked && (
        <p className="mt-1 pl-6 text-sm leading-normal text-text-2">
          <ModalText
            message="stayTopLevel"
            parts={{ tasks: <span className="whitespace-nowrap">{t('topLevelTasks')}</span> }}
          />
        </p>
      )}
    </div>
  )
}

/** The window's lead sentence, in the style every line above the cards uses. */
function FateLead({ children, ...rest }: ComponentPropsM<'p'>) {
  return (
    <p {...rest} className="mb-3 text-base leading-normal text-text-2">
      {children}
    </p>
  )
}

/** A list above the cards: its heading and its rows in a scrolling box. */
function FateList({
  heading,
  going,
  children,
  ...rest
}: { heading: string; going: boolean } & ComponentPropsM<'div'>) {
  return (
    <div {...rest} className="mb-3">
      <div
        className={cn(
          'mb-2 text-sm leading-[1.45] font-semibold',
          going ? 'text-danger' : 'text-text-1',
        )}
      >
        {heading}
      </div>
      <div className="max-h-40 overflow-y-auto rounded-md border border-border bg-surface-1">
        {children}
      </div>
    </div>
  )
}

const fateRow = 'flex items-baseline gap-2 px-2.5 py-[5px] text-sm leading-[1.4]'

/** `sent`, with a rejection logged and read as a refusal. The callers run
    their own code after the store answers (closing the task window, a toast,
    a page change), and a window that waits on them must never stay saving
    because that code threw. */
const refusedOnThrow = (sent: Promise<boolean>) =>
  sent.catch((error: unknown) => {
    console.error('[qivo] archive or delete failed:', error)
    return false
  })

/** The reason field's limit. An archive's reason is saved as a comment on
    the task (LIMITS.archiveReason); a delete's is shown on its Deleted items
    row (LIMITS.deleteReason). A reason typed for one stays when the person
    switches to the other, and holds it while it is too long. */
const reasonLimit = (archiving: boolean) => (archiving ? LIMITS.archiveReason : LIMITS.deleteReason)
const reasonTooLong = (archiving: boolean, reason: string) =>
  overLimit(reasonLimit(archiving), reason)

/** The reason field under the cards. Archive's is a comment on the task and
    is required, since the field shows for an archive only when work is
    unfinished. Delete's is optional and shown in Deleted items. The hint
    names the limit, and a reason over it says so and holds the archive or
    delete rather than cut what was typed. The field tells assistive
    technology both, and its hint. */
function FateReason({
  archiving,
  value,
  onChange,
}: {
  archiving: boolean
  value: string
  onChange: (value: string) => void
}) {
  const locale = useCurrentLocale()
  const t = useText('modals')
  const hint = useIdM()
  const limit = reasonLimit(archiving)
  const tooLong = reasonTooLong(archiving, value)
  return (
    <MField data-fate-reason-field label={archiving ? t('reasonRequired') : t('reasonOptional')}>
      <LimitedTextarea
        limit={limit}
        data-fate-reason
        aria-label={archiving ? t('archiveReason') : t('deleteReason')}
        aria-required={archiving}
        aria-describedby={hint}
        rows={archiving ? 3 : 2}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          ctlClass,
          'h-auto resize-y px-2.5 py-2 leading-normal',
          archiving ? 'min-h-[72px]' : 'min-h-[56px]',
        )}
      />
      <p
        id={hint}
        className={cn('mt-2 text-sm', tooLong ? '[color:var(--danger)]' : 'text-text-2')}
      >
        {tooLong
          ? limitSentence(limit)
          : t(archiving ? 'archiveReasonHint' : 'deleteReasonHint', {
              limit: limit.max.toLocaleString(locale),
            })}
      </p>
    </MField>
  )
}

/* The subtasks an archive or a delete of a task takes along, in order,
   from its family (P.familyOf), or none while it is unknown. A subtask is
   in its task's own sub-project, so whoever may archive or delete the task
   may take each of them along; the server checks every write again. */
const readRows = (family: TaskFamily | null): IssueVM[] =>
  family
    ? family.root.children.flatMap((key) => {
        const child = family.byId[key]
        return child ? [child] : []
      })
    : []
/* What a choice depends on, to tell whether it changed since the person read it. */
const rowsKey = (rows: IssueVM[]) => rows.map((task) => `${task.id}:${task.project}`).join()

/* ---------- Archive or delete a task ----------
   Opened from the task menu by people who can edit the task, for every task.
   Archive takes it off the board with its subtasks, or alone when the
   subtasks are kept, which become top-level tasks. Unfinished work needs a
   reason, saved as a comment. Delete moves it to Deleted items, with its
   subtasks unless they are kept, which then become top-level tasks. The
   list is taken when the window opens; if it changed by the click, the
   window shows the new list and asks again, ignoring clicks for a second,
   so what leaves is what the person read. Both actions wait for the
   server, the window refuses to close meanwhile, and a refusal leaves it
   open on the list as it is now. The task is the window's (`task`), shown
   from its own read, and its list comes from its family (P.familyOf):
   while that is unknown, also once the window is open, it says why and
   acts on nothing. While its own archive or delete is on its way the
   window shows no task, and nothing here either. */
function ArchiveOrDeleteTaskModal({
  task,
  onClose,
  onArchive,
  onDelete,
  onReasonChange,
  initialReason = '',
  focusAfterClose,
}: {
  /** the task the window shows from its own read, none while its own
      archive or delete is on its way */
  task?: IssueVM
  onClose: () => void
  /** the reason the field starts with, such as one the task window kept */
  initialReason?: string
  /** hears each change of the reason, so the task window can keep it when
      the task leaves the board under the open window */
  onReasonChange?: (reason: string) => void
  /** archive the task, alone when `keepSubtasks`; resolves whether the server
      archived it, and the caller closes the window when it did */
  onArchive: (reason: string, keepSubtasks: boolean) => Promise<boolean>
  /** delete the task and these subtasks (handles); resolves like onArchive */
  onDelete: (subtasks: string[], reason: string) => Promise<boolean>
  focusAfterClose?: () => HTMLElement | null
}) {
  const t = useText('modals')
  const it = task
  const family = it ? P.familyOf(it) : null
  // the family as it is at a click, which a delivery since the last render
  // may have changed: the task as the window shows it now
  const familyNow = () => {
    const now = task ? (P.taskShown(task.id) ?? task) : undefined
    return now ? P.familyOf(now) : null
  }
  const [rows, setRows] = useStateM(() => readRows(family))
  const [fate, setFate] = useStateM<Fate>('archive')
  const [reason, setTypedReason] = useStateM(initialReason)
  const setReason = (value: string) => {
    setTypedReason(value)
    onReasonChange?.(value)
  }
  const [archiveAll, setArchiveAll] = useStateM(true)
  const [deleteAll, setDeleteAll] = useStateM(rows.length > 0)
  const [changed, setChanged] = useStateM(false)
  const [saving, setSaving] = useStateM(false)
  // when the window last asked again: the click right after (a double click,
  // a repeated Enter) must not act on lists nobody has read yet
  const askedAt = useRefM(0)
  if (!it) return null
  const archiving = fate === 'archive'
  const n = rows.length
  const hasSubtasks = n > 0
  // the statuses as they are now; the rows are what the window opened with
  const live = (row: IssueVM) => family?.byId[row.id] ?? row
  const unfinishedRows = rows.filter((task) => !P.isDone(live(task))).length
  const withSubtasks = hasSubtasks && (archiving ? archiveAll : deleteAll)
  // Archiving takes unfinished work off the board when the task itself is
  // unfinished and its subtasks are kept (it is a task of its own then), or
  // when it or any of its subtasks is.
  // a group's Done comes from its whole list (TaskFamily done)
  const unfinished = archiving && (withSubtasks ? !family?.done : it.status !== 'done')
  const showReason = !archiving || unfinished
  const canSubmit =
    !saving &&
    !!family &&
    (archiving
      ? !unfinished || (reason.trim().length > 0 && !reasonTooLong(true, reason))
      : !reasonTooLong(false, reason))
  const status = P.statusOf(it.status)
  // ask again with the list as it is now
  const reask = (now: IssueVM[]) => {
    askedAt.current = Date.now()
    setRows(now)
    setChanged(true)
    if (!now.length) setDeleteAll(false)
  }
  const finish = (sent: Promise<boolean>) => {
    setSaving(true)
    void refusedOnThrow(sent).then((done) => {
      if (done) return // the caller closes the window
      setSaving(false)
      // the list as it is now, also when the task is shown from its own
      // read, whose answer may have changed
      const now = readRows(familyNow())
      if (rowsKey(now) !== rowsKey(rows)) reask(now)
    })
  }
  const submit = () => {
    if (!canSubmit || Date.now() - askedAt.current < 1000) return
    const current = familyNow()
    // the family went unknown since the render: nothing goes
    if (!current) return
    const now = readRows(current)
    const gone = !now.length
    // nothing under it any more: the task alone goes, as the person confirmed
    if (!gone && rowsKey(now) !== rowsKey(rows)) return reask(now)
    if (archiving) finish(onArchive(unfinished ? reason.trim() : '', !gone && !withSubtasks))
    else finish(onDelete(withSubtasks && !gone ? rows.map((t) => t.id) : [], reason.trim()))
  }
  // the list shows what the selected card does to the subtasks
  const heading = withSubtasks
    ? t(archiving ? 'archiveSubtasks' : 'deleteSubtasks', { count: n })
    : t('keepSubtasks', { count: n })
  return (
    <ModalShell
      icon="inbox"
      title={t('taskFate')}
      badge={it.key}
      onClose={onClose}
      busy={saving}
      // a reason on its way to the server goes with the change
      unsent={[!saving && !!reason.trim() && 'reason']}
      onSubmit={submit}
      canSubmit={canSubmit}
      dangerSubmit={!archiving}
      focusAfterClose={focusAfterClose}
      submitLabel={
        archiving
          ? saving
            ? t('archiving')
            : t('archive')
          : saving
            ? t('deleting')
            : withSubtasks
              ? t('deleteTasks', { count: n + 1 })
              : t('deleteTask', { key: it.key })
      }
      width={540}
    >
      <div data-task-fate>
        <FateLead data-fate-lead>
          <ModalText
            message={
              n === 0
                ? 'taskStatus'
                : n === 1
                  ? unfinishedRows
                    ? 'unfinishedSubtask'
                    : 'finishedSubtask'
                  : unfinishedRows
                    ? 'unfinishedSubtasks'
                    : 'finishedSubtasks'
            }
            parts={{
              task: <b className="text-text-1">{it.key}</b>,
              status: <b className="text-text-1">{status ? status.name : it.status}</b>,
              subtasks: t('subtasks', { count: n }),
              unfinished: unfinishedRows,
            }}
          />
        </FateLead>
        {changed && <p className="mb-3 text-sm text-danger">{t('subtasksChanged')}</p>}
        {!family && (
          <p data-fate-family-unknown className="mb-3 text-sm text-text-2">
            {t('waitNotice', { reason: familyWait(it) })}
          </p>
        )}
        {hasSubtasks && (
          <FateList data-fate-subtasks heading={heading} going={withSubtasks}>
            {rows.map((row) => {
              const task = live(row)
              const st = P.statusOf(task.status)
              return (
                <div key={row.id} data-fate-subtask={row.key} className={fateRow}>
                  <span className="shrink-0 font-semibold text-text-3">{row.key}</span>
                  <span className="min-w-0 flex-1 truncate text-text-1">{task.title}</span>
                  {!P.isGroup(task) && (
                    <span
                      className={cn(
                        'shrink-0',
                        withSubtasks && task.status !== 'done' ? 'text-danger' : 'text-text-3',
                      )}
                    >
                      {st ? st.name : task.status}
                    </span>
                  )}
                </div>
              )
            })}
          </FateList>
        )}
        <div
          role="radiogroup"
          aria-label={t('archiveOrDelete')}
          className={cn('mt-5 flex flex-col gap-3', showReason && 'mb-6')}
        >
          <FateCard
            name="task-fate"
            fate="archive"
            checked={archiving}
            autoFocus
            onSelect={() => setFate('archive')}
            extra={
              archiving &&
              hasSubtasks && (
                <SubtaskChoice
                  label={n === 1 ? t('alsoArchiveSubtask') : t('alsoArchiveSubtasks', { count: n })}
                  checked={archiveAll}
                  onChange={setArchiveAll}
                />
              )
            }
          >
            <ModalText
              message="archiveTaskHint"
              parts={{ archived: <span className="whitespace-nowrap">{t('archivedTasks')}</span> }}
            />
          </FateCard>
          <FateCard
            name="task-fate"
            fate="delete"
            danger
            checked={!archiving}
            onSelect={() => setFate('delete')}
            extra={
              !archiving &&
              hasSubtasks && (
                <SubtaskChoice
                  danger
                  label={n === 1 ? t('alsoDeleteSubtask') : t('alsoDeleteSubtasks', { count: n })}
                  checked={deleteAll}
                  onChange={setDeleteAll}
                />
              )
            }
          >
            {t('deleteTaskHint')}
          </FateCard>
        </div>
        {showReason && <FateReason archiving={archiving} value={reason} onChange={setReason} />}
      </div>
    </ModalShell>
  )
}

/* ---------- Archive or delete a project ----------
   Opened by the project's lead from its settings page, or from Archived
   projects with only the delete part (`deleteOnly`, titled Delete “name”?).
   The counts come from the server when the window opens, archived work
   included, because the store holds no archived tasks; until they arrive
   both actions wait, and a failed count offers to try again. Archive acts at
   once (the caller closes the window). Delete waits for the server, the
   window refuses to close meanwhile, and a refusal leaves it open. A project
   that left the board while the window was open (`gone`) is said to be gone
   once no delete of its own is on its way. The window then only says so and
   shows the reason typed in it with Copy reason, as a task window whose
   task left does (IssueDetail.tsx TaskGone). Nothing in it can be sent any
   more, so it has Close rather than Cancel, and every close asks first
   until the reason is copied. */
function ArchiveOrDeleteProjectModal({
  project,
  deleteOnly = false,
  gone = false,
  onClose,
  onArchive,
  onDelete,
  focusAfterClose,
}: {
  /** the project, with its organization when a page that read it from the
      server opened the window (projectSettings.get), so its counts read
      also for a project the workspace does not hold */
  project: Pick<ProjectFacts, 'id' | 'name' | 'type'> & { orgId?: string }
  deleteOnly?: boolean
  /** whether the project left the board while the window was open */
  gone?: boolean
  onClose: () => void
  onArchive?: () => void
  /** resolves whether the server deleted it; the caller closes the window */
  onDelete: (reason: string) => Promise<boolean>
  focusAfterClose?: () => HTMLElement | null
}) {
  const t = useText('modals')
  // undefined while counting, null when the count failed
  const [summary, setSummary] = useStateM<ProjectRemovalSummary | null | undefined>(undefined)
  const [attempt, setAttempt] = useStateM(0)
  const [fate, setFate] = useStateM<Fate>(deleteOnly ? 'delete' : 'archive')
  const [reason, setReason] = useStateM('')
  const [saving, setSaving] = useStateM(false)
  useEffectM(() => {
    let current = true
    setSummary(undefined)
    const shown = project.orgId === undefined ? undefined : { orgId: project.orgId }
    void P.projectRemovalSummary(project.id, shown).then((answer) => {
      if (current) setSummary(answer)
    })
    return () => {
      current = false
    }
    // a new attempt, from Try again, asks once more
  }, [project.id, project.orgId, attempt])
  const archiving = fate === 'archive'
  const main = project.type === 'meta'
  const subs = summary?.sub_projects ?? []
  const tasks = summary ? t(summary.more ? 'moreThanTasks' : 'tasks', { count: summary.tasks }) : ''
  const anyTasks = !!summary && (summary.tasks > 0 || summary.more)
  const deletionHint = () => {
    if (!summary) return t(main ? 'deleteProjectAll' : 'deleteSubProjectAll')
    if (subs.length) {
      if (!anyTasks) return t('deleteProjectTreeEmpty')
      return summary.more ? t('deleteProjectTree') : t('deleteProjectTreeCount', { tasks })
    }
    if (!anyTasks) return t(main ? 'deleteProjectEmpty' : 'deleteSubProjectEmpty')
    if (summary.more) return t(main ? 'deleteProjectTasks' : 'deleteSubProjectTasks')
    if (summary.tasks === 1) return t(main ? 'deleteProjectTask' : 'deleteSubProjectTask')
    return t(main ? 'deleteProjectTasksCount' : 'deleteSubProjectTasksCount', { tasks })
  }
  const deleteText = deletionHint()
  const listed = archiving ? subs.filter((s) => !s.archived) : subs
  // the project went while nothing of this window's own was on its way
  const left = gone && !saving
  const reasonId = useIdM()
  // the text Copy reason put on the clipboard once the project left
  const [copied, setCopied] = useStateM<string | null>(null)
  // the field that had focus goes with the cards, so the notice takes it
  const goneRef = useRefM<HTMLDivElement>(null)
  useEffectM(() => {
    if (!left) return
    const active = document.activeElement
    if (!active || active === document.body) goneRef.current?.focus()
  }, [left])
  const submit = () => {
    if (!summary || saving || left || (!archiving && reasonTooLong(false, reason))) return
    if (archiving) {
      onArchive?.()
      return
    }
    setSaving(true)
    void refusedOnThrow(onDelete(reason.trim())).then((done) => {
      if (!done) setSaving(false) // the caller closes the window when it did
    })
  }
  return (
    <ModalShell
      icon={deleteOnly ? 'warning' : 'archive'}
      title={
        deleteOnly
          ? t('deleteNamedProject', { name: P.projectLabel(project) })
          : t(main ? 'projectFate' : 'subProjectFate')
      }
      onClose={onClose}
      busy={saving}
      unsent={[!saving && !!reason.trim() && !(left && copied === reason) && 'reason']}
      onSubmit={submit}
      canSubmit={!!summary && !saving && !left && (archiving || !reasonTooLong(false, reason))}
      dangerSubmit={!archiving}
      focusAfterClose={focusAfterClose}
      footer={
        left
          ? (close) => (
              <>
                <div className="flex-1" />
                <Button type="button" onClick={close} className="font-semibold">
                  {t('close')}
                </Button>
              </>
            )
          : undefined
      }
      submitLabel={
        archiving
          ? t('archive')
          : saving
            ? t('deleting')
            : anyTasks
              ? t(main ? 'deleteProjectWithTasks' : 'deleteSubProjectWithTasks', { tasks })
              : t(main ? 'deleteProject' : 'deleteSubProject')
      }
      width={540}
    >
      <div data-project-fate>
        {left ? (
          <div ref={goneRef} tabIndex={-1} className="outline-none">
            <FateLead
              role="status"
              data-fate-gone
              aria-describedby={reason.trim() ? reasonId : undefined}
            >
              <ModalText
                message="projectGone"
                parts={{ name: <b className="text-text-1">{P.projectLabel(project)}</b> }}
              />
              {reason.trim() && <> {t('unusedReason')}</>}
            </FateLead>
            {reason.trim() && <UnusedReason id={reasonId} reason={reason} onCopied={setCopied} />}
          </div>
        ) : summary === undefined ? (
          <FateLead role="status">{t('countingTasks')}</FateLead>
        ) : summary === null ? (
          <div role="alert" className="mb-3 flex items-center gap-3">
            <p className="text-base leading-normal text-text-2">{t('countFailed')}</p>
            <Button type="button" size="sm" onClick={() => setAttempt((a) => a + 1)}>
              {t('tryAgain')}
            </Button>
          </div>
        ) : (
          <FateLead data-fate-lead>
            <ModalText
              message={
                subs.length
                  ? summary.archived_tasks
                    ? 'projectTreeSummaryArchived'
                    : 'projectTreeSummary'
                  : summary.archived_tasks
                    ? 'projectSummaryArchived'
                    : 'projectSummary'
              }
              parts={{
                name: <b className="text-text-1">{P.projectLabel(project)}</b>,
                subProjects: t('subProjects', { count: subs.length }),
                tasks: anyTasks ? tasks : t('noTasks'),
                archived: t('archivedCount', { count: summary.archived_tasks }),
              }}
            />
          </FateLead>
        )}
        {!left && listed.length > 0 && (
          <FateList
            data-fate-subprojects
            heading={t(archiving ? 'archiveSubProjects' : 'deleteSubProjects', {
              count: listed.length,
            })}
            going={false}
          >
            {listed.map((s) => (
              <div key={s.id} data-fate-subproject={s.id} className={fateRow}>
                <Icon name="layers" size={14} className="self-center text-text-3" />
                <span className="min-w-0 flex-1 truncate text-text-1">{s.name}</span>
                {s.archived && <span className="shrink-0 text-text-3">{t('archived')}</span>}
                <span className="shrink-0 text-text-2">
                  {/* a count that stopped before this sub-project read none of it */}
                  {s.more
                    ? s.tasks === 0
                      ? t('notCounted')
                      : t('moreThanTasks', { count: s.tasks })
                    : t('tasks', { count: s.tasks })}
                </span>
              </div>
            ))}
          </FateList>
        )}
        {left ? null : deleteOnly ? (
          <p className="mt-2 mb-6 text-base leading-normal text-text-2">{deleteText}</p>
        ) : (
          <div
            role="radiogroup"
            aria-label={t('archiveOrDelete')}
            className={cn('mt-5 flex flex-col gap-3', !archiving && 'mb-6')}
          >
            <FateCard
              name="project-fate"
              fate="archive"
              checked={archiving}
              autoFocus
              onSelect={() => setFate('archive')}
            >
              <ModalText
                message="archiveProjectHint"
                parts={{
                  archived: <span className="whitespace-nowrap">{t('archivedProjects')}</span>,
                }}
              />
            </FateCard>
            <FateCard
              name="project-fate"
              fate="delete"
              danger
              checked={!archiving}
              onSelect={() => setFate('delete')}
            >
              {deleteText}
            </FateCard>
          </div>
        )}
        {!left && !archiving && (
          <FateReason archiving={false} value={reason} onChange={setReason} />
        )}
      </div>
    </ModalShell>
  )
}

/** A reason that went unused because its project left, to copy. `onCopied`
    hears the text a copy put on the clipboard. A refused copy leaves it
    selected, to copy by hand. */
function UnusedReason({
  id,
  reason,
  onCopied,
}: {
  id: string
  reason: string
  onCopied: (reason: string) => void
}) {
  const t = useText('modals')
  const box = useRefM<HTMLParagraphElement>(null)
  const copy = () => {
    void copyText(reason).then((ok) => {
      if (ok) {
        onCopied(reason)
        window.showToast?.(modalText('copiedReason'))
        return
      }
      if (box.current) window.getSelection()?.selectAllChildren(box.current)
      window.showToast?.(modalText('copyFailed'), 'error')
    })
  }
  return (
    <div data-fate-gone-reason className="flex flex-col items-start gap-2">
      {/* a long reason scrolls, so Copy reason stays in reach */}
      <p
        ref={box}
        id={id}
        className="max-h-[min(12rem,30dvh/var(--app-scale,1))] w-full overflow-y-auto rounded-md border border-border bg-surface-1 px-2.5 py-2 whitespace-pre-wrap break-words text-text-1 select-text"
      >
        {reason}
      </p>
      <Button type="button" variant="ghost" onClick={copy}>
        <Icon name="copy" size={16} />
        {t('copyReason')}
      </Button>
    </div>
  )
}

/* ---------- Milestones (sections + create + edit, one window) ----------
   Deviation #239. The window lists a project's milestones in two sections
   the server answers (milestones.section, views/useMilestoneSection.ts).
   The first row is the new milestone (name, week, Add). Upcoming lists the
   milestones of the current week and later, nearest first. Past, collapsed
   whenever the window opens, lists the earlier ones, newest first, and
   reads nothing until the person expands it; it shows once Upcoming's first
   answer came, unless the answer Upcoming shows says the project holds no
   past milestone and the person made none here. An Upcoming that moved on
   can no longer tell, so Past shows then. Each section reads 25 at first
   and 25 more for each Load more, keeps at most 100 and then moves on with
   Show from the start, shows its search box, which searches every
   milestone of its side on the server, once it held more than one batch,
   and says when it loads, refreshes, fails (Retry), is refused (the
   server's sentence) or could check only part of the list, never calling
   such a section empty or whole. Every section is a live read of the store,
   so the person's own writes paint over it at once and other people's
   arrive while it shows; every read stops while the tab or desktop window
   hides and reads again on return, and a new week starts both sections
   again. A row's Edit button opens it in place with Delete / Cancel / Save.
   Every action commits where it stands and the window stays open; the
   footer is only Done.
   `init.project` opens on the new row, `init.week` preselecting its week.

   `init.id` (a roadmap diamond, an Overview row, the phone agenda) opens
   on that milestone, which the window reads from the server
   (milestones.get, P.watchMilestones) while it and the tab show. Its
   answer alone fixes the window's project and says whether the person may
   change the milestone. The window reads Upcoming beside it for the
   project the opener named (init.project), and uses that read only once
   the answer names the same project, else it asks the answer's project,
   and an answer that names no project, or a failure or refusal before the
   first answer, drops it.
   Until the answer and, where the store holds the project, Upcoming's
   first answer are in, nothing but "Loading this milestone…" shows: no
   sections, no add row, no editor. Then the milestone shows as its editor
   for someone who may write, else as its row, in its place in Upcoming
   where that answer holds it, else above the sections, a past one
   included, without reading Past. Once the milestones showed, the loading
   line never returns, also where the store holds the project only later.
   A milestone the server does not answer, for every reason alike, or
   refuses, says so with Done only; a failure offers Retry; and once it
   showed, an answer of null that the person's own delete did not cause
   closes its editor and says it is no longer here. The add row and the
   other milestones' Edit follow the answer's right while it names the
   milestone, and after the person's own delete the right it gave last,
   while the store's level allows it too; an answer of null for another
   reason gives none. An editor open when its right goes stays, locked, with
   its draft. A failure after an answer keeps that answer, and the editor
   its draft, under a note with Retry. While the tab hides or after a
   reconnect the window shows its last answer and its root is marked
   refreshing (aria-busy) until the answer is current again.

   An open editor stays in the place it opened in, above the sections or
   in its section, with its draft and focus, until the person saves,
   cancels or deletes, whatever its row does meanwhile: a save's own move,
   someone else's rename or move, a create that pushes it out of a full
   answer, a new search or the collapse of Past. A section leaves its
   milestone out of its rows while it shows elsewhere. An editor whose
   milestone no section shows reads it with milestones.get under
   milestone:kept, which gives it its stored values, its organization and
   its right, and says when it is gone. Until that read first answers, its
   Save and Delete wait, so a write finds its row and organization in that
   read's answer and the editor takes its right from it, and it says it is
   loading while the read loads. A save still sends the values the editor
   showed when it opened as what the person saw. That read's failure says
   so above the sections with Retry, and its refusal gives the server's
   sentence; before any answer a refusal also locks the editor with its
   draft, and after one, a failure or refusal keeps that answer and its
   right. */

/* The store's slots of the window's reads: the milestone it opened on, the
   milestone of an editor no section shows, and its two sections' asks. */
const MILESTONE_OPEN = 'milestone:open'
const MILESTONE_KEPT = 'milestone:kept'
const MILESTONE_SECTIONS = {
  upcoming: 'milestones:window:upcoming',
  past: 'milestones:window:past',
} as const
/* How many of the window's milestone reads mounted, each one's read owner
   (P.watchMilestones). */
let milestoneWindows = 0

/** The read of milestone `id` (milestones.get) under `slot`, which the
    window registers with the store while it and the tab show, with Retry,
    or none without an id. The read goes when the id changes or the window
    closes. Renders again on the store's `views` news
    (views/useViewsNews.ts). */
function useMilestoneGet(slot: string, id: string | null | undefined) {
  const { visible } = useViewVisibility()
  const [attempt, setAttempt] = useStateM(0)
  // this mounted window, which owns the read while it asks
  const [owner] = useStateM(() => ++milestoneWindows)
  useViewsNews()
  useEffectM(() => {
    if (!id) return
    P.watchMilestones(slot, visible ? { kind: 'get', id } : null, owner, attempt)
    return () => P.watchMilestones(slot, null, owner, attempt)
  }, [slot, id, visible, owner, attempt])
  useEffectM(() => {
    if (!id) return
    return () => P.releaseMilestones(slot, owner)
  }, [slot, id, owner])
  return {
    // an answer for another milestone than this one is loading
    read: id ? P.milestoneRead(slot, { kind: 'get', id }) : null,
    retry: () => setAttempt((n) => n + 1),
  }
}

/** The answer a milestone read shows: its current or kept answer, also
    beside a failure or refusal, or null. */
function shownAnswer(read: MilestoneRead | null): MilestoneAnswer | null {
  if (!read) return null
  if (read.state === 'ok') return read.answer
  return read.state === 'failed' || read.state === 'refused' ? read.kept : null
}

/* A line the window shows in place of, or above, its milestones, about the
   milestone it opened on, or with `kept` about the milestone of an editor
   no section shows (milestone:kept). */
function MilestoneLine({
  state,
  kept = false,
  children,
  retry,
}: {
  state: 'loading' | 'unavailable' | 'refused' | 'failed' | 'gone'
  kept?: boolean
  children: ReactNodeM
  retry?: () => void
}) {
  const t = useText('modals')
  return (
    <div
      data-milestone-open={state}
      data-milestone-kept={kept ? '' : undefined}
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 text-base',
        state === 'loading' ? 'text-text-3' : 'text-text-2',
      )}
    >
      <span className="min-w-0">{children}</span>
      {retry && (
        <Button type="button" variant="ghost" size="sm" onClick={retry}>
          {t('retry')}
        </Button>
      )}
    </div>
  )
}

/** Where an open editor stays: above the sections, or in one of them. */
type EditorPlace = 'top' | 'upcoming' | 'past'

function MilestoneModal({
  init = {},
  onClose,
  focusAfterClose,
}: {
  /** `project` with `id` is the project the opener shows the milestone on,
      which only starts Upcoming's read early; the answer fixes the project */
  init?: { id?: string; week?: number; project?: string | null }
  onClose: () => void
  /** what takes focus as the window closes, for an opener whose milestone
      was deleted here */
  focusAfterClose?: () => HTMLElement | null
}) {
  const locale = useCurrentLocale()
  const t = useText('modals')
  const opened = useMilestoneGet(MILESTONE_OPEN, init.id)
  const read = opened.read
  const answer = shownAnswer(read)
  // the opened milestone as the answer shows it, painted with the person's
  // own writes: none before the answer, after an answer of null and after
  // the person's own delete
  const openedM = init.id ? (answer?.rows[0] ?? null) : null
  // milestones sit on a project's roadmap (0078); a new one needs one, and
  // writing takes user level on it. The project is fixed when the window
  // knows it: at once for a new milestone, and from the server's first
  // answer that names the milestone when opened on one. It stays on that
  // project after the milestone itself is deleted here.
  const [projectId, setProjectId] = useStateM<string | null>(() =>
    init.id ? null : (P.metaOf(init.project)?.id ?? null),
  )
  // the project it opens on, and the one an opened milestone's answer
  // fixes, named with the project cache while the window shows, so its
  // top-level project, its level and its add row read the cache's answer,
  // which the window takes once it arrives
  useProjects([init.project, projectId])
  const metaNow = init.id ? null : (P.metaOf(init.project)?.id ?? null)
  if (!init.id && projectId === null && metaNow !== null) setProjectId(metaNow)
  // the name the answer gave the project as it fixed it, which the badge
  // keeps once the milestone is gone and its answer names no project
  const [fixedName, setFixedName] = useStateM<string | null>(null)
  if (init.id && projectId === null && openedM && answer?.project) {
    setProjectId(answer.project.id)
    setFixedName(answer.project.name)
  }
  // the store's own project, which the add row and the sections need
  const project = projectId ? P.metaOf(projectId) : null
  const projectName = init.id
    ? (answer?.project?.name ?? fixedName ?? project?.name ?? null)
    : (project?.name ?? null)
  // the person's level on the project in the store: User access or more
  const levelWrites = !!project && ['lead', 'user'].includes(P.levelOn(project.id) || '')
  // the right the last answer that named the project gave, which the add
  // row and the other milestones keep after the person's own delete
  const [namedRight, setNamedRight] = useStateM(false)
  if (init.id && answer?.project && !!answer.canWrite !== namedRight)
    setNamedRight(!!answer.canWrite)
  // the editor opens on init.id once the answer says the person may write;
  // a read-only flag or row opens the window with that milestone as its row
  const [editId, setEditId] = useStateM<string | null>(init.id ?? null)
  const [answered, setAnswered] = useStateM(!init.id)
  if (!answered && openedM && answer) {
    setAnswered(true)
    if (!answer.canWrite) setEditId(null)
  }
  // whether the opened milestone showed, and whether the person deleted it
  // here, after which its answer of null says nothing
  const [deletedHere, setDeletedHere] = useStateM(false)
  // a delete the server refused brings the milestone back, and a later
  // answer of null is news again
  if (deletedHere && openedM) setDeletedHere(false)
  const gone = !!init.id && answered && !openedM && !deletedHere && read?.state === 'ok' && !!answer
  if (gone && editId === init.id) setEditId(null)
  // whether the person may change the opened milestone, which is what the
  // answer says, and no right once it names no milestone
  const openedCanWrite = !!answer?.canWrite
  // the window cannot tell the person's right on the project once the
  // answer names no project for a reason other than their own delete,
  // since a deleted milestone and lost access answer alike
  const rightUnknown = !!init.id && !answer?.project && !deletedHere
  // whether they may add milestones and change the others. Opened on a
  // milestone, that is what the answer says while it names the project,
  // and after their own delete of the milestone what the last such answer
  // said while the store still gives them User access. No right while the
  // window cannot tell (rightUnknown). Else their level on the project.
  const canWrite = !init.id
    ? levelWrites
    : answer?.project
      ? !!answer.canWrite
      : deletedHere && namedRight && levelWrites

  // The sections. `from` is the first day of the current week in the app's
  // grid, read on each render: a new week re-anchors the grid, which moves
  // the boundary and starts both sections again. Before the answer named
  // the project, Upcoming reads the project the opener named, while the
  // milestone's read loads or its answer names a project. An answer that
  // names none (gone or unreadable), or a failure or refusal with no
  // answer kept, drops that read, since the window shows no section then.
  const from = weekToISO(P.TODAY_WEEK)
  const hinted =
    init.id && projectId === null && (!read || read.state === 'loading' || !!answer?.project)
      ? (P.metaOf(init.project)?.id ?? null)
      : null
  const upcomingOn = project?.id ?? hinted
  const upcoming = useMilestoneSection(
    MILESTONE_SECTIONS.upcoming,
    upcomingOn ? { projects: [upcomingOn], from, side: 'upcoming' } : null,
  )
  // Past, collapsed whenever the window opens, reads nothing while it is
  const [pastOpen, setPastOpen] = useStateM(false)
  const pastOpenRef = useRefM(pastOpen)
  pastOpenRef.current = pastOpen
  const past = useMilestoneSection(
    MILESTONE_SECTIONS.past,
    project && pastOpen ? { projects: [project.id], from, side: 'past' } : null,
  )
  // whether Upcoming's first answer for the window's project came, failed
  // or was refused, which the opened milestone waits for
  const [upcomingIn, setUpcomingIn] = useStateM(false)
  if (!upcomingIn && project && upcoming.view.state !== 'loading') setUpcomingIn(true)
  // The person's writes here that make a past milestone, an add or a save
  // that moves one into a past week. The window counts those still waiting
  // for the server and notes whether the server saved one. While one waits,
  // or once one saved, Past shows even where the last first answer of
  // Upcoming said the project held none.
  const [pastWrites, setPastWrites] = useStateM({ waiting: 0, saved: false })
  const pastMade = pastWrites.saved || pastWrites.waiting > 0
  /** Counts a write that makes a past milestone as waiting, since its paint
      shows the milestone at once, and answers what runs, once, with the
      server's answer. That settles this write alone, so a refusal takes back
      only its own part of the mark and leaves another write's waiting or
      saved one. */
  const makePast = () => {
    setPastWrites((w) => ({ ...w, waiting: w.waiting + 1 }))
    return (saved: boolean) =>
      setPastWrites((w) => ({ waiting: w.waiting - 1, saved: w.saved || saved }))
  }
  // each section's search box, which stays once it showed
  const [searchable, setSearchable] = useStateM({ upcoming: false, past: false })
  for (const [side, section] of [
    ['upcoming', upcoming],
    ['past', past],
  ] as const)
    if (
      !searchable[side] &&
      (section.view.next !== null || section.text !== '' || section.view.dropped)
    )
      setSearchable({ ...searchable, [side]: true })

  const [initialDate] = useStateM(() => (init.week == null ? null : weekToISO(init.week)))
  const [name, setName] = useStateM('')
  const [date, setDate] = useStateM(() => initialDate ?? weekToISO(P.TODAY_WEEK))
  // a create in flight: Add waits for the server's answer
  const [adding, setAdding] = useStateM(false)
  // the draft as it is now, so an answer can tell whether it changed since
  const draftRef = useRefM({ name, date })
  draftRef.current = { name, date }
  const week = exactWeekForDate(date)
  const canAdd =
    canWrite &&
    !!project &&
    name.trim().length > 0 &&
    !overLimit(LIMITS.milestoneName, name) &&
    !adding
  const add = () => {
    if (!canAdd || !project) return
    // The typed name and date stay until the server creates the milestone,
    // and after a refusal, so a paused or refused add can be sent again.
    const added = name.trim()
    const sent = date
    const toPast = exactWeekForDate(date) < P.TODAY_WEEK
    // a past add shows Past's disclosure at once, as the paint does
    const settled = toPast ? makePast() : undefined
    setAdding(true)
    void P.addMilestone({ name: added, week: exactWeekForDate(date), project: project.id }).then(
      (saved) => {
        setAdding(false)
        settled?.(saved)
        if (!saved) return
        // a milestone that lands in a collapsed Past says where it went
        window.showToast?.(
          toPast && !pastOpenRef.current
            ? modalText('milestoneAddedPast', { name: added })
            : modalText('milestoneAdded', { name: added }),
        )
        // a name or date changed while the add was in flight is the next one
        const draft = draftRef.current
        if (draft.name.trim() !== added || draft.date !== sent) return
        setName('')
        setDate(initialDate ?? weekToISO(P.TODAY_WEEK))
      },
    )
  }

  // what the window says before the answer names its project and Upcoming
  // answered, in place of its milestones. Once its milestones showed it
  // never says so again, so a project the store comes to hold only later
  // starts Upcoming beside an open editor, which keeps its place and draft.
  const [showed, setShowed] = useStateM(!init.id)
  const waiting = !!init.id && !!project && !upcomingIn && !showed
  const before = !!init.id && (projectId === null || waiting)
  if (!before && !showed) setShowed(true)
  const inUpcoming = (id: string) => upcoming.view.rows.some((m) => m.id === id)
  const inPast = (id: string) => pastOpen && past.view.rows.some((m) => m.id === id)
  // where an open editor stays: where its row showed as it opened, and for
  // the opened milestone where it first shows
  const [editPlace, setEditPlace] = useStateM<EditorPlace | null>(null)
  const placeOf = (id: string): EditorPlace =>
    inUpcoming(id) ? 'upcoming' : inPast(id) ? 'past' : 'top'
  if (editId !== null && editPlace === null && !before) setEditPlace(placeOf(editId))
  if (editId === null && editPlace !== null) setEditPlace(null)
  const editing = editId !== null && (editId !== init.id || answered)
  // the milestone of an open editor that no section shows, which the window
  // reads on its own (milestone:kept); the opened milestone has its read
  const keptId =
    editing && editId !== init.id && !before && !inUpcoming(editId) && !inPast(editId)
      ? editId
      : null
  const kept = useMilestoneGet(MILESTONE_KEPT, keptId)
  const keptRead = keptId ? kept.read : null
  // its answer, kept through a failure or a refusal and while it refreshes
  const keptAnswer = shownAnswer(keptRead)
  // a kept editor whose milestone the server no longer answers closes and
  // says so, as the opened milestone's does
  const [keptGone, setKeptGone] = useStateM(false)
  if (keptId && kept.read?.state === 'ok' && keptAnswer?.rows.length === 0) {
    setEditId(null)
    setKeptGone(true)
  }
  // the last row an editor showed, for a kept editor before its read answers
  const lastEdited = useRefM<MilestoneVM | null>(null)
  // each section's last place of its editor, where it stays once its row left
  const lastAt = useRefM<Record<EditorPlace, number>>({ top: 0, upcoming: 0, past: 0 })
  const startEdit = (id: string) => {
    setEditId(id)
    setEditPlace(placeOf(id))
    setKeptGone(false)
  }
  // the next milestone's phrase is emphasised on the first row of Upcoming's
  // answer when no search narrows it and it did not move on
  const nextId =
    upcoming.settled === '' && !upcoming.view.dropped ? (upcoming.view.rows[0]?.id ?? null) : null

  /* An open editor's milestone: the opened one from its answer, any other
     from the section that shows it, else from its own read, else as it
     last showed. `storedOf` reads the same source when asked, so a save
     sends what the editor showed. */
  const editedRow = (id: string): MilestoneVM | null =>
    id === init.id
      ? openedM
      : (upcoming.view.rows.find((m) => m.id === id) ??
        (pastOpen ? past.view.rows.find((m) => m.id === id) : undefined) ??
        keptAnswer?.rows[0] ??
        (lastEdited.current?.id === id ? lastEdited.current : null))
  const storedOf = (id: string) => () =>
    id === init.id
      ? shownAnswer(P.milestoneRead(MILESTONE_OPEN))?.stored.get(id)
      : (upcoming.storedOf(id) ??
        past.storedOf(id) ??
        shownAnswer(P.milestoneRead(MILESTONE_KEPT))?.stored.get(id))
  /* The editor of `m`. It stays, locked with its draft, once the person may
     no longer change its milestone, and says so, or says that the window
     can no longer tell (rightUnknown). A kept editor takes its right from
     its own read once it answered, keeps it through a later failure or
     refusal, and has none while that read was refused before any answer,
     as the server could not confirm it. Until that read first answers,
     loading or failed, a kept editor waits with its Save and Delete off,
     also while another read still holds its milestone, such as a hidden
     page's stopped one, so a save or delete takes its row and organization
     from that read's answer, not from the stopped read. */
  const editorOf = (m: MilestoneVM) => {
    const own = m.id === init.id
    lastEdited.current = m
    const isKept = !own && keptId === m.id
    const keptRight = isKept && keptAnswer !== null
    const keptRefused = isKept && !keptRight && keptRead?.state === 'refused'
    const keptWaiting = isKept && !keptRight && !keptRefused
    const right = own
      ? openedCanWrite
      : keptRight
        ? !!keptAnswer?.canWrite
        : !keptRefused && canWrite
    return (
      <MilestoneEditor
        key={m.id}
        m={m}
        storedOf={storedOf(m.id)}
        waiting={keptWaiting ? (keptRead?.state === 'failed' ? 'failed' : 'loading') : undefined}
        locked={!right}
        lockedNote={(rightUnknown && !keptRight) || keptRefused ? t('milestoneAccess') : undefined}
        onClose={() => setEditId(null)}
        onDelete={own ? () => setDeletedHere(true) : undefined}
        onPastMove={makePast}
      />
    )
  }
  const rowOf = (m: MilestoneVM, own: boolean) => (
    <MilestoneRowView
      key={m.id}
      m={m}
      next={nextId === m.id}
      opened={own}
      onEdit={(own ? openedCanWrite : canWrite) ? () => startEdit(m.id) : undefined}
    />
  )
  /* A section's milestones: its rows in the server's order, the opened one
     from its answer, the editor in its place where it stays here, at its
     last place once its row left, and none of a milestone whose editor
     shows elsewhere or that is gone. */
  const itemsOf = (place: 'upcoming' | 'past', rows: readonly MilestoneVM[]) => {
    const items: ReactNodeM[] = []
    let editorAt = -1
    for (const m of rows) {
      if (gone && m.id === init.id) continue
      const shown = m.id === init.id && openedM ? openedM : m
      if (editing && m.id === editId) {
        if (editPlace === place) {
          editorAt = items.length
          items.push(editorOf(shown))
        }
        continue
      }
      items.push(rowOf(shown, m.id === init.id))
    }
    if (editing && editId !== null && editPlace === place && editorAt < 0) {
      const m = editedRow(editId)
      if (m) {
        editorAt = Math.min(lastAt.current[place], items.length)
        items.splice(editorAt, 0, editorOf(m))
      }
    }
    if (editorAt >= 0) lastAt.current[place] = editorAt
    return items
  }
  // above the sections: the opened milestone where no shown section holds
  // it, and an editor that stays here
  const top: ReactNodeM[] = []
  if (!before && openedM && !gone) {
    if (editing && editId === openedM.id) {
      if (editPlace === 'top' || !project) top.push(editorOf(openedM))
    } else if (!project || (!inUpcoming(openedM.id) && !inPast(openedM.id)))
      top.push(rowOf(openedM, true))
  }
  if (!before && editing && editId !== null && editId !== init.id && editPlace === 'top') {
    const m = editedRow(editId)
    if (m) top.push(editorOf(m))
  }
  const upcomingItems = project ? itemsOf('upcoming', upcoming.view.rows) : []
  const pastItems = project ? itemsOf('past', pastOpen ? past.view.rows : []) : []
  // Past shows once Upcoming's first answer came, failed or was refused,
  // unless Upcoming knows the project holds no past milestone (its `past`,
  // unknown once it moved on) and the person made none here
  const showPast =
    !!project &&
    upcomingIn &&
    (pastOpen || editPlace === 'past' || pastMade || upcoming.view.past !== false)
  const pastBodyId = useIdM()

  const openState = !init.id
    ? undefined
    : read === null || read.state === 'loading'
      ? 'loading'
      : read.state === 'ok'
        ? gone
          ? 'gone'
          : !openedM && !answered
            ? 'unavailable'
            : waiting
              ? 'loading'
              : read.current
                ? 'ok'
                : 'refreshing'
        : read.state === 'refused' || read.state === 'failed'
          ? read.state
          : 'loading'
  return (
    <ModalShell
      icon="diamond"
      title={t('milestones')}
      savesAsYouGo
      // a new milestone's name, typed and not added yet
      unsent={[!!name.trim() && 'milestone name']}
      // the shell's chip is set in mono for task keys; a project name is prose
      badge={projectName && <span className="font-sans">{projectName}</span>}
      onClose={onClose}
      focusAfterClose={focusAfterClose}
      width={600}
      footer={(close) => (
        <>
          <div className="flex-1" />
          <Button type="button" data-milestone-done onClick={close} className="font-semibold">
            {t('done')}
          </Button>
        </>
      )}
    >
      <div
        data-milestone-window
        data-milestone-open-state={openState}
        aria-busy={openState === 'refreshing' || undefined}
      >
        {before ? (
          openState === 'refused' && read?.state === 'refused' ? (
            <MilestoneLine state="refused">{read.sentence}</MilestoneLine>
          ) : openState === 'failed' ? (
            <MilestoneLine state="failed" retry={opened.retry}>
              {t('milestoneOpenFailed')}
            </MilestoneLine>
          ) : openState === 'unavailable' ? (
            <MilestoneLine state="unavailable">{t('milestoneUnavailable')}</MilestoneLine>
          ) : (
            <MilestoneLine state="loading">{t('milestoneLoading')}</MilestoneLine>
          )
        ) : !init.id && !project ? (
          <div className="text-base text-text-2">{t('openProjectForMilestone')}</div>
        ) : (
          <div className="flex flex-col gap-6">
            {(read?.state === 'failed' ||
              read?.state === 'refused' ||
              keptRead?.state === 'failed' ||
              keptRead?.state === 'refused' ||
              gone ||
              keptGone) && (
              <div className="flex flex-col gap-2">
                {read?.state === 'failed' && (
                  <MilestoneLine state="failed" retry={opened.retry}>
                    {t('milestoneLoadFailed')}
                  </MilestoneLine>
                )}
                {read?.state === 'refused' && (
                  <MilestoneLine state="refused">{read.sentence}</MilestoneLine>
                )}
                {/* the read of the milestone an editor no section shows */}
                {keptRead?.state === 'failed' && (
                  <MilestoneLine state="failed" kept retry={kept.retry}>
                    {t('milestoneLoadFailed')}
                  </MilestoneLine>
                )}
                {keptRead?.state === 'refused' && (
                  <MilestoneLine state="refused" kept>
                    {keptRead.sentence}
                  </MilestoneLine>
                )}
                {(gone || keptGone) && (
                  <MilestoneLine state="gone">{t('milestoneGone')}</MilestoneLine>
                )}
              </div>
            )}
            {canWrite && project && (
              <div className="flex flex-wrap items-center gap-3">
                <LimitedInput
                  limit={LIMITS.milestoneName}
                  aria-label={t('newMilestone')}
                  placeholder={t('newMilestone')}
                  data-milestone-new
                  data-autofocus={init.id ? undefined : ''}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (isSubmitEnter(e)) add()
                  }}
                  wrapperClassName="min-w-[160px] flex-1"
                  className={cn(ctlClass, 'font-medium')}
                />
                {/* the week and Add stay together when a phone wraps the row */}
                <span className="flex shrink-0 items-center gap-3">
                  <DateSelect
                    value={week}
                    onChange={(w) => {
                      if (w != null) setDate(weekToISO(w))
                    }}
                    title={t('milestoneDate')}
                    className="h-control w-[150px] rounded-md font-sans text-base"
                  />
                  <Button
                    type="button"
                    variant={canAdd ? 'primary' : 'default'}
                    data-milestone-add
                    disabled={!canAdd}
                    onClick={add}
                    className="font-semibold"
                  >
                    {t('add')}
                  </Button>
                </span>
              </div>
            )}
            {/* the opened milestone where no section holds it, and an editor
                that stays above the sections; always here, so an editor in
                it keeps its place */}
            <div data-milestone-top className={cn('flex flex-col gap-1', !top.length && 'hidden')}>
              {top}
            </div>
            {project && (
              <MilestoneSectionPart
                side="upcoming"
                section={upcoming}
                open
                searchable={searchable.upcoming}
                pastKnown={upcoming.view.past === false && !pastMade}
                header={
                  <div className="mb-2 flex items-center gap-2 text-md font-semibold text-text-1">
                    {t('upcoming')}
                    {upcoming.view.count !== null && (
                      <span data-milestone-count className="font-normal text-text-3">
                        {upcoming.view.count.toLocaleString(locale, { useGrouping: false })}
                      </span>
                    )}
                  </div>
                }
              >
                {upcomingItems}
              </MilestoneSectionPart>
            )}
            {project && (showPast || pastItems.length > 0) && (
              <MilestoneSectionPart
                side="past"
                section={past}
                open={pastOpen}
                searchable={searchable.past}
                bodyId={pastBodyId}
                header={
                  <Button
                    type="button"
                    variant="ghost"
                    data-milestone-past-toggle
                    aria-expanded={pastOpen}
                    aria-controls={pastBodyId}
                    onClick={() => setPastOpen((open) => !open)}
                    className="mb-2 -ml-2 gap-1.5 self-start px-2 text-md font-semibold text-text-1"
                  >
                    <Icon
                      name={pastOpen ? 'chevronDown' : 'chevronRight'}
                      size={14}
                      color="var(--text-2)"
                    />
                    {t('past')}
                    {pastOpen && past.view.count !== null && (
                      <span data-milestone-count className="font-normal text-text-3">
                        {past.view.count.toLocaleString(locale, { useGrouping: false })}
                      </span>
                    )}
                  </Button>
                }
              >
                {pastItems}
              </MilestoneSectionPart>
            )}
          </div>
        )}
      </div>
    </ModalShell>
  )
}

/* One milestone on the list: the diamond, the name, the Overview's relative
   phrase and the roadmap's week label, and an Edit button when the caller may
   write. Past milestones are dimmed; the next one's phrase is emphasised. On
   a phone the two labels drop under the name. The milestone the window
   opened on carries data-milestone-opened. */
function MilestoneRowView({
  m,
  next,
  opened = false,
  onEdit,
}: {
  m: MilestoneVM
  next: boolean
  opened?: boolean
  onEdit?: () => void
}) {
  const t = useText('modals')
  const mobile = useMobile()
  const past = m.week < P.TODAY_WEEK
  const edit = onEdit && (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      data-milestone-edit
      title={t('editMilestoneHint', { name: m.name })}
      aria-label={t('editMilestone', { name: m.name })}
      onClick={onEdit}
      className="text-text-2 hover:text-text-1"
    >
      <Icon name="pen" size={16} />
    </Button>
  )
  return (
    <div
      data-milestone-row={m.id}
      data-milestone-opened={opened ? '' : undefined}
      className="flex min-h-control flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md pr-1 pl-2"
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-[9px] shrink-0 rotate-45 rounded-[var(--r-2xs)] bg-[var(--milestone)]',
          past && 'opacity-45',
        )}
      />
      <span
        className={cn('min-w-0 flex-1 truncate text-base', past ? 'text-text-2' : 'text-text-1')}
      >
        {m.name}
      </span>
      {mobile && edit}
      <span className={cn('flex items-center gap-3', mobile && 'basis-full pl-6')}>
        <span
          className={cn(
            'shrink-0 text-xs whitespace-nowrap',
            !mobile && 'min-w-[84px] text-right',
            next ? 'font-medium text-text-1' : 'text-text-2',
          )}
        >
          {relativeWeek(m.week)}
        </span>
        <time
          dateTime={weekToISO(m.week)}
          className={cn(
            'shrink-0 font-mono text-xs whitespace-nowrap',
            !mobile && 'min-w-[96px] text-right',
            past ? 'text-text-3' : 'text-text-2',
          )}
        >
          {P.weekLabel(m.week)}
        </time>
      </span>
      {!mobile && edit}
    </div>
  )
}

/* The row, opened: name and week on the lit material of an on-state, then
   Delete / Cancel / Save on a second line. Enter saves; Escape cancels the
   edit and leaves the window open (data-escape-owner, see ModalShell).
   `storedOf` answers the milestone's stored name and day as the row it
   renders from holds them now (a milestone read's answer,
   MilestoneAnswer.stored); the save sends them as what the person saw, and
   a refused save rebases on them as they are once the store took its paint
   back.
   `waiting` keeps Save and Delete off, and Enter from saving, while the
   window's own read of a kept editor's milestone has not answered yet.
   With `loading` the editor says so under the fields; with `failed` the
   window's failure line with Retry says why. The draft stays editable.
   `locked` keeps the typed text read-only once the person may no longer
   change the milestone, and `lockedNote` says why under it. The Name box
   takes focus when the editor opens, unless the person already moved focus
   inside the window. The window moves an open editor among its section's
   rows as they move, and a browser blurs an element it moves, as React
   moves the editor's own node to a later place; React DOM focuses the
   element that held focus again after that commit, with its selection
   (restoreSelection), so typing goes on where the person left it
   (panels/milestoneWindow.test.tsx pins both directions). */
function MilestoneEditor({
  m,
  storedOf,
  waiting,
  locked = false,
  lockedNote,
  onClose,
  onDelete,
  onPastMove,
}: {
  m: MilestoneVM
  storedOf: () => { name: string; week: string } | undefined
  /** the kept editor's own read, which has not answered yet */
  waiting?: 'loading' | 'failed'
  locked?: boolean
  lockedNote?: string
  onClose: () => void
  /** runs as the person deletes the milestone here */
  onDelete?: () => void
  /** runs as a save moves the milestone into a past week, and answers what
      runs with whether the server saved it */
  onPastMove?: () => (saved: boolean) => void
}) {
  const t = useText('modals')
  // the name and day stored when the editor opened, which the save sends as
  // what the person saw. After a save refused over someone else's change,
  // the draft stays and their version becomes it once it shows (rebase), so
  // a second Save replaces it on purpose. Read when asked, never as of the
  // last render: a refusal's keepDraft runs right after the store took the
  // person's paint back, before React renders again.
  const storedNow = () => storedOf() ?? undefined
  const [seen, setSeen] = useStateM(storedNow)
  const rebase = useRefM(false)
  const takeStored = () => {
    const row = storedNow()
    if (!row || (row.name === seen?.name && row.week === seen?.week)) return false
    rebase.current = false
    setSeen(row)
    return true
  }
  useEffectM(() => {
    if (rebase.current) takeStored()
  }, [m.name, m.week])
  // trimmed, as a name saved before names were trimmed can hold spaces
  const [name, setName] = useStateM(m.name.trim())
  const [date, setDate] = useStateM(() => weekToISO(m.week))
  const week = exactWeekForDate(date)
  // a save in flight: the editor stays open, its fields read-only, until
  // the server answers
  const [saving, setSaving] = useStateM(false)
  const canSave =
    !locked &&
    !waiting &&
    name.trim().length > 0 &&
    !overLimit(LIMITS.milestoneName, name) &&
    !saving
  // an answer that comes after this editor closed, for example because
  // another milestone's editor opened, closes nothing
  const mounted = useRefM(true)
  useEffectM(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const rootRef = useRefM<HTMLDivElement>(null)
  const nameRef = useRefM<HTMLInputElement>(null)
  // focus moves to the Name box only while it is nowhere in particular: on
  // the page, or on the window itself, as before an opened milestone's
  // answer arrived; never away from a control the person moved to meanwhile
  useEffectM(() => {
    const active = document.activeElement
    if (!active?.isConnected || active === document.body || active.hasAttribute('data-modal-shell'))
      nameRef.current?.focus()
  }, [])
  const closeRef = useRefM(onClose)
  closeRef.current = onClose
  // Escape is read here, on the document in the capture phase, because that
  // is where the shell's Radix listener reads it and stops propagation: an
  // onKeyDown on the Name box would never see the key. Listeners on the same
  // node still run. An open calendar owns the key first (it closes itself).
  useEffectM(() => {
    const onKey = (e: KeyboardEvent) => {
      // a tooltip, open or closing, takes the Escape first and passes it on,
      // read then
      if (
        e.key !== 'Escape' ||
        hasTooltip() ||
        document.querySelector('[data-anchoredpop-backdrop]')
      )
        return
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) closeRef.current()
    }
    document.addEventListener('keydown', onKey, { capture: true })
    return () => document.removeEventListener('keydown', onKey, { capture: true })
  }, [])
  const save = () => {
    if (!canSave) return false
    // a refused save (paused, a name over the cap, or refused by the server)
    // keeps the editor open with the draft
    setSaving(true)
    const keepDraft = () => {
      if (!mounted.current) return false
      if (!takeStored()) rebase.current = true
      return true
    }
    const moved = week !== m.week && week < P.TODAY_WEEK ? onPastMove?.() : undefined
    return P.updateMilestone(m.id, { name: name.trim(), week }, seen, keepDraft).then((saved) => {
      moved?.(saved)
      setSaving(false)
      if (!saved) return false
      window.showToast?.(modalText('milestoneUpdated'))
      if (mounted.current) closeRef.current()
      return true
    })
  }
  // a rename typed and not saved yet
  const saveEdit = useLatest(save)
  useUnsaved(
    name.trim() !== m.name.trim(),
    'milestone name',
    undefined,
    undefined,
    canSave ? saveEdit : undefined,
  )
  // Two-click arm-then-confirm with the app-wide timing (lib/useConfirmArm).
  const deletion = useConfirmArm<'delete'>()
  const armDel = deletion.armed !== null
  const remove = () =>
    deletion.press('delete', () => {
      if (locked || waiting || P.refusePausedEdit()) return
      onDelete?.()
      void P.removeMilestone(m.id, seen).then((saved) => {
        if (saved) window.showToast?.(modalText('milestoneRemoved'))
      })
      onClose()
    })
  return (
    <div
      ref={rootRef}
      data-milestone-editor={m.id}
      data-milestone-locked={locked ? '' : undefined}
      data-escape-owner
      className="rounded-md bg-lit p-2 shadow-card"
    >
      <div className="flex flex-wrap items-center gap-3">
        <span
          aria-hidden="true"
          className="size-[9px] shrink-0 rotate-45 rounded-[var(--r-2xs)] bg-[var(--milestone)]"
        />
        <LimitedInput
          ref={nameRef}
          data-milestone-name
          limit={LIMITS.milestoneName}
          aria-label={t('name')}
          data-autofocus
          value={name}
          readOnly={saving || locked}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (isSubmitEnter(e)) save()
          }}
          wrapperClassName="min-w-[160px] flex-1"
          className={cn(ctlClass, 'font-medium')}
        />
        <DateSelect
          value={week}
          disabled={saving || locked}
          onChange={(w) => {
            if (w != null) setDate(weekToISO(w))
          }}
          title={t('milestoneDate')}
          className="h-control w-[150px] rounded-md font-sans text-base"
        />
      </div>
      {locked && (
        <p data-milestone-locked-note className="mt-2 mb-0 pl-6 text-sm text-text-2">
          {lockedNote ?? t('milestoneLocked')}
        </p>
      )}
      {!locked && waiting === 'loading' && (
        <p data-milestone-editor-wait className="mt-2 mb-0 pl-6 text-sm text-text-3">
          {t('milestoneLoading')}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-2 pl-6">
        <span className="text-xs text-text-3">
          {t('week', { number: P.weekNumberOf(week).num })}
        </span>
        <div className="flex-1" />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-milestone-delete={armDel ? 'confirm' : 'delete'}
          disabled={locked || !!waiting}
          style={{ background: armDel ? 'var(--danger-soft)' : undefined }}
          className="[color:var(--danger)]"
          onClick={remove}
        >
          <Icon name="trash" size={16} />
          {armDel ? t('confirmDelete') : t('delete')}
        </Button>
        <Button type="button" variant="ghost" size="sm" data-milestone-cancel onClick={onClose}>
          {t('cancel')}
        </Button>
        <Button
          type="button"
          data-milestone-save
          variant={canSave ? 'primary' : 'default'}
          size="sm"
          disabled={!canSave}
          onClick={save}
          className="font-semibold"
        >
          {t('save')}
        </Button>
      </div>
    </div>
  )
}

function CreateOrgModal({
  onClose,
  focusAfterClose,
}: {
  onClose: () => void
  /** what takes focus as the window closes, as the button that opened it
      leaves once the organization exists */
  focusAfterClose?: () => HTMLElement | null
}) {
  const t = useText('modals')
  const [name, setName] = useStateM('')
  const [busy, setBusy] = useStateM(false)
  const [acceptGuest, setAcceptGuest] = useStateM(false)
  const confirmGuest = P.orgCreate === 'confirm_guest'
  const ref = useRefM<HTMLInputElement>(null)
  useEffectM(() => {
    ref.current?.focus()
  }, [])
  const canSave =
    (P.orgCreate === 'now' || (confirmGuest && acceptGuest)) &&
    name.trim().length > 0 &&
    !overLimit(LIMITS.orgName, name) &&
    !busy
  const submit = async () => {
    if (!canSave) return
    setBusy(true)
    try {
      if (await P.createOrg(name.trim(), confirmGuest && acceptGuest)) {
        window.showToast?.(modalText('organizationCreated', { name: name.trim() }))
        onClose()
      }
    } finally {
      // busy refuses every close of the dialog
      setBusy(false)
    }
  }
  return (
    <ModalShell
      icon="people"
      title={t('createOrganization')}
      onClose={onClose}
      focusAfterClose={focusAfterClose}
      // the button that opened it leaves once the organization exists, so a
      // close while the create runs would leave focus nowhere
      busy={busy}
      unsent={[!!name.trim() && 'organization name']}
      onSubmit={submit}
      canSubmit={canSave}
      submitLabel={busy ? t('creating') : t('create')}
      width={440}
    >
      <MField label={t('organizationName')}>
        <LimitedInput
          limit={LIMITS.orgName}
          aria-label={t('organizationName')}
          ref={ref}
          data-create-org
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (isSubmitEnter(e)) submit()
          }}
          className={ctlClass}
        />
      </MField>
      {confirmGuest && (
        <div className="mb-6">
          <p id="guest-warning" className="mb-3 text-base leading-normal text-text-1">
            {PENDING_INVITATION_WARNING()}
          </p>
          <Label htmlFor="accept-guest" className="cursor-pointer gap-2 text-base">
            <Checkbox
              id="accept-guest"
              required
              checked={acceptGuest}
              disabled={busy}
              aria-describedby="guest-warning"
              onCheckedChange={(value) => setAcceptGuest(value === true)}
            />
            {t('acceptGuest')}
          </Label>
        </div>
      )}
      <p data-org-terms className="text-sm text-text-2">
        <ModalText message="organizationTerms" parts={{ terms: <LegalLink page="terms" /> }} />
      </p>
    </ModalShell>
  )
}

export {
  AccessRemovalModal,
  ArchiveOrDeleteProjectModal,
  ArchiveOrDeleteTaskModal,
  CreateOrgModal,
  MField,
  MilestoneModal,
  ModalShell,
  MoveIssueModal,
  NewIssueModal,
  NewProjectModal,
  NewSubProjectModal,
}
