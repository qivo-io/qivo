/* What Team sync says in place of its meeting when it cannot show one
   (views/teamSync/useSyncMeeting.ts): the picker for a scope it does not
   have or the server cannot honour, the loading frame, the meeting's
   limits and a failed read; and above a meeting it shows, the note of one
   that stopped fitting or failed to read, and the note of one some of
   whose tasks have not reached the page. Each full note is an
   empty state (data-empty-state), where focus goes once a task window
   closes over it (lib/taskFocus.ts). Its smaller scopes come from the
   server: a meeting that stopped fitting offers what its last fitted
   answer named (its top-level projects for All projects, its sub-projects
   for a project), and a fresh one past its limits, and a team's either
   way, the first batch of the navigation reads (projectNav.page with the
   home organization, with the team's id, and projectNav.children), with
   the person's own teams for All projects. They widen nothing, as the
   server answers every scope; none shows a 0, a count or a person the
   answer did not give. */

import { navCursors, uncheckedText } from '@/components/projectNavRows'
import { Icon } from '@/components/qivo'
import { Button } from '@/components/ui/button'
import { useProjects } from '@/components/useProjects'
import { ViewNote } from '@/components/ViewNote'
import { useText } from '@/i18n/text'
import { api } from '../../../convex/_generated/api'
import { LIMITS } from '../../../convex/lib/limits'
import type {
  NavChildRow,
  NavChildren,
  NavPage,
  NavPageRow,
} from '../../../convex/model/projectNavReads'
import { fmtTime } from '../../lib/dates'
import { limitSentence } from '../../lib/fieldLimits'
import { byNameOrder, usePagedList } from '../../lib/pagedList'
import { parseSyncScope } from '../../lib/teamSync'
import { P } from '../../store/planner'
import type { SyncMeeting } from './useSyncMeeting'

type SyncText = ReturnType<typeof useText<'sync'>>

type SyncChoice = { key: string; label: string; icon: string }

/** The person's own teams of the home organization, by name, then All
    projects, a deliberate choice: what the picker offers. */
function pickerChoices(t: SyncText): SyncChoice[] {
  const mine = new Set(P.user(P.CURRENT_USER)?.teams ?? [])
  const teams = P.teams
    .filter((t) => t.org === P.homeOrg && mine.has(t.id))
    .sort((a, b) => a.name.localeCompare(b.name))
  return [
    ...teams.map((t) => ({ key: `team:${t.id}`, label: t.name, icon: 'people' })),
    { key: 'all', label: t('allProjects'), icon: 'layers' },
  ]
}

/** The smaller scopes a meeting past its limits offers (useNarrower):
    the choices, null for a sub-project, which has nothing smaller, a line
    that says the list is loading, could not load, or goes on in the scope
    menu past its first batch, and a Retry where the project cache could
    not read a project it names. */
type Narrower = { choices: SyncChoice[] | null; line: string | null; retry?: () => void }

/** A project of the home organization as a choice, its name through the
    project cache where it knows the project, else the row's own. */
const projectChoice = (p: { id: string; name: string }): SyncChoice => ({
  key: `project:${p.id}`,
  label: P.projectLabel(p),
  icon: 'board',
})

/**
 * The smaller scopes a meeting of `scopeKey` past its limits can narrow to,
 * read only while `active`: for All projects the person's teams and the
 * top-level projects they see, for a team the projects and sub-projects
 * shared with it that they see, for a top-level project its sub-projects
 * they see, and null for a sub-project. A meeting that stopped fitting
 * (`stale`) offers its last fitted answer's top-level projects and
 * sub-projects, named through the project cache; a fresh one, and a team
 * either way, the first batch of projectNav.page (with the home
 * organization, and the team's id) or projectNav.children, with a line
 * pointing to the scope menu where the list goes on.
 */
function useNarrower(scopeKey: string, meeting: SyncMeeting, active: boolean): Narrower {
  const t = useText('sync')
  const scope = parseSyncScope(scopeKey)
  const home = P.homeOrg
  const answer = meeting.state === 'stale' ? meeting.answer : null
  const scopeId = scope.kind === 'project' ? scope.id : null
  // the scope's project and the fitted answer's projects, named while the
  // note shows, so the cache answers whether the scope is a top-level
  // project and what each choice is called
  const retry = useProjects(
    active ? [scopeId, ...(answer?.top_projects ?? []), ...(answer?.sub_projects ?? [])] : [],
  )
  const facts = scopeId ? P.project(scopeId) : undefined
  const fromAnswer =
    answer !== null && (scope.kind === 'all' || (scope.kind === 'project' && !!facts))
  // the list a fresh meeting reads, and a team's either way
  const read: { key: string; kind: 'page' | 'team' | 'children' } | null =
    !active || fromAnswer || !home
      ? null
      : scope.kind === 'all'
        ? { key: JSON.stringify(['sync-note', home]), kind: 'page' }
        : scope.kind === 'team'
          ? { key: JSON.stringify(['sync-note', home, scope.id]), kind: 'team' }
          : scope.kind === 'project' && facts?.type === 'meta'
            ? { key: JSON.stringify(['sync-note', scope.id]), kind: 'children' }
            : null
  const pages = usePagedList<NavPage, NavPageRow | (NavPageRow & { parent_id: string | null })>({
    key: read && read.kind !== 'children' ? read.key : null,
    source: {
      kind: 'live',
      query: api.projectNav.page,
      args: (at) => ({
        org_id: home,
        ...(scope.kind === 'team' ? { team_id: scope.id } : {}),
        ...navCursors(at),
      }),
    },
    batch: (a) => (a.state === 'ok' ? a : null),
    id: (row) => row.id,
    most: LIMITS_FIRST_BATCH,
  })
  const children = usePagedList<NavChildren, NavChildRow>({
    key: read?.kind === 'children' ? read.key : null,
    source: {
      kind: 'live',
      query: api.projectNav.children,
      args: (at) => ({ project_id: scopeId ?? '', ...navCursors(at) }),
    },
    batch: (a) => (a.state === 'ok' ? a : null),
    id: (row) => row.id,
    most: LIMITS_FIRST_BATCH,
  })
  if (!active) return { choices: [], line: null }
  const own = scope.kind === 'all' ? pickerChoices(t).filter((c) => c.key !== 'all') : []
  if (scope.kind === 'project') {
    if (!facts) {
      // the scope's project loads, could not be read, or is gone, which
      // App's guard takes the page off
      const state = P.projectState(scopeId)
      if (state === 'loading') return { choices: [], line: t('choicesLoading') }
      if (state === 'failed' || state === 'unchecked')
        return { choices: [], line: t('namesFailed'), retry }
      return { choices: [], line: null }
    }
    if (facts.type !== 'meta') return { choices: null, line: null }
  }
  if (scope.kind !== 'all' && scope.kind !== 'team' && scope.kind !== 'project')
    return { choices: [], line: null }
  if (fromAnswer && answer) {
    const ids = scope.kind === 'all' ? answer.top_projects : answer.sub_projects
    // each project the cache names is a choice; one it leaves out is gone
    // and offered no more; one it could not read says so with Retry, and
    // only one it still reads keeps the loading line. Sub-projects come in
    // the sidebar's order, as projectNav.children lists them for a fresh
    // meeting.
    const known = ids.flatMap((id) => P.project(id) ?? [])
    const named = (scope.kind === 'all' ? known : known.sort(byNameOrder)).map(projectChoice)
    const unnamed = ids.filter((id) => !P.project(id)).map((id) => P.projectState(id))
    const loading = unnamed.includes('loading')
    const failed = unnamed.some((state) => state === 'failed' || state === 'unchecked')
    return {
      choices: [...own, ...named],
      line: failed ? t('namesFailed') : loading ? t('choicesLoading') : null,
      ...(failed ? { retry } : {}),
    }
  }
  const list = read?.kind === 'children' ? children : pages
  const rows = list.rows.map((row) => projectChoice(row))
  const line =
    list.phase === 'first'
      ? t('choicesLoading')
      : list.phase === 'failed' || list.phase === 'held'
        ? t('choicesFailed')
        : list.next || list.stopped
          ? t('moreInMenu')
          : null
  return { choices: [...own, ...rows], line }
}

/* A note reads one batch of its list: the first, 25 rows. */
const LIMITS_FIRST_BATCH = 25

/** The choices of a note, as buttons. */
function Choices({
  choices,
  onPick,
}: {
  choices: readonly SyncChoice[]
  onPick: (key: string) => void
}) {
  if (!choices.length) return null
  return (
    <div data-sync-choices className="flex max-w-[460px] flex-wrap justify-center gap-2">
      {choices.map((c) => (
        <Button key={c.key} type="button" data-sync-choice={c.key} onClick={() => onPick(c.key)}>
          <Icon name={c.icon} size={14} />
          <span className="truncate">{c.label}</span>
        </Button>
      ))}
    </div>
  )
}

/** A note with choices, in ViewNote's look. */
function ChoiceNote({
  state,
  icon,
  title,
  hint,
  choices,
  onPick,
  action,
}: {
  state: string
  icon?: string
  title: string
  hint: string
  choices: readonly SyncChoice[]
  onPick: (key: string) => void
  action?: { label: string; onClick: () => void }
}) {
  return (
    <div
      data-empty-state
      data-sync-note={state}
      className="qivo-empty-state animate-in fade-in flex min-h-[260px] flex-1 flex-col overflow-y-auto p-10"
    >
      <div className="m-auto flex flex-col items-center gap-1.5">
        {icon && (
          <div className="mb-2 grid size-[52px] place-items-center rounded-xl border border-border bg-surface-2 shadow-card">
            <Icon name={icon} size={22} color="var(--text-3)" />
          </div>
        )}
        <div data-empty-state-title className="max-w-[460px] text-center text-md font-semibold">
          {title}
        </div>
        <div className="max-w-[420px] text-center text-base leading-normal text-text-3">{hint}</div>
        {(choices.length > 0 || action) && (
          <div className="mt-3 flex flex-col items-center gap-3">
            <Choices choices={choices} onPick={onPick} />
            {action && (
              <Button type="button" onClick={action.onClick}>
                {action.label}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** The title and hint of a meeting past its limits, `state`, with the
    smaller scopes `smaller` it offers (useNarrower). */
function overText(t: SyncText, state: 'over_ceiling' | 'over_budget', smaller: Narrower) {
  const title = state === 'over_ceiling' ? limitSentence(LIMITS.teamSyncTasks) : t('overBudget')
  return {
    title,
    retry: smaller.retry,
    choices: smaller.choices ?? [],
    // a sub-project offers nothing smaller: its Board shows its tasks
    hint:
      smaller.choices === null
        ? t('subprojectLimit')
        : smaller.line
          ? t('chooseSmallerDetail', { detail: smaller.line })
          : t('chooseSmaller'),
    board: smaller.choices === null,
  }
}

/** What Team sync says in place of its meeting for `meeting`'s state, or
    null while a meeting shows. */
export function SyncNote({
  meeting,
  scopeKey,
  onPick,
  onShowBoard,
}: {
  meeting: SyncMeeting
  scopeKey: string
  onPick: (key: string) => void
  onShowBoard: (projectId: string) => void
}) {
  const t = useText('sync')
  const sub = parseSyncScope(scopeKey)
  const board = () => {
    if (sub.kind === 'project') onShowBoard(sub.id)
  }
  const past = meeting.state === 'over_ceiling' || meeting.state === 'over_budget'
  const smaller = useNarrower(scopeKey, meeting, past)
  switch (meeting.state) {
    case 'choose':
      return (
        <ChoiceNote
          state={meeting.why === 'none' ? 'choose' : 'unresolved'}
          title={t('selectTitle')}
          hint={t('selectHint')}
          choices={pickerChoices(t)}
          onPick={onPick}
        />
      )
    case 'unavailable': {
      const answer = meeting.unavailable
      const hint =
        answer?.reason === 'access_unchecked'
          ? uncheckedText(answer.message, 'visibilityCheckFailed')
          : answer?.message
      return hint ? (
        <ChoiceNote
          state="unavailable"
          icon="alert"
          title={t('openMeetingFailed')}
          hint={hint}
          choices={pickerChoices(t)}
          onPick={onPick}
        />
      ) : (
        <ChoiceNote
          state="unavailable"
          title={t('selectTitle')}
          hint={t('selectHint')}
          choices={pickerChoices(t)}
          onPick={onPick}
        />
      )
    }
    case 'over_ceiling':
    case 'over_budget': {
      const text = overText(t, meeting.state, smaller)
      return (
        <ChoiceNote
          state={meeting.state}
          icon="filter"
          title={text.title}
          hint={text.hint}
          choices={text.choices}
          onPick={onPick}
          action={
            text.board
              ? { label: t('showBoard'), onClick: board }
              : text.retry
                ? { label: t('retry'), onClick: text.retry }
                : undefined
          }
        />
      )
    }
    case 'error':
      return (
        <ViewNote
          hooks="sync"
          phone={false}
          icon="alert"
          title={t('loadMeetingFailed')}
          hint={t('retryMeeting')}
          action={{ label: t('tryAgain'), onClick: meeting.retry }}
        />
      )
    case 'loading':
    case 'refreshing':
      if (meeting.shows) return null
      return (
        <ViewNote
          hooks="sync"
          phone={false}
          icon="people"
          title={t('loadingMeeting')}
          hint={t('gatheringMeeting')}
        />
      )
    default:
      return null
  }
}

/** Where the resolve of a Team sync address that names a project by its
    number stands while it has not opened the project (views/TeamSync.tsx):
    loading, failed, or the access_unchecked refusal with its sentence, the
    last two with a way to ask again. */
export type ResolveState =
  | { state: 'loading' }
  | { state: 'failed'; retry: () => void }
  | { state: 'unchecked'; message: string; retry: () => void }

/** What Team sync says in place of its meeting while it resolves a
    project its address names by number. It says it is opening the
    project, or that it could not, with Retry, never that the project is
    not available. */
export function ResolveNote({ resolving }: { resolving: ResolveState }) {
  const t = useText('sync')
  if (resolving.state === 'loading')
    return (
      <div data-sync-note="resolving" className="contents">
        <ViewNote
          hooks="sync"
          phone={false}
          icon="people"
          title={t('openingProject')}
          hint={t('checkingProject')}
        />
      </div>
    )
  return (
    <div data-sync-note={`resolve-${resolving.state}`} className="contents">
      <ViewNote
        hooks="sync"
        phone={false}
        icon="alert"
        title={t('openProjectFailed')}
        hint={resolving.state === 'unchecked' ? resolving.message : t('checkProjectFailed')}
        action={{ label: t('retry'), onClick: resolving.retry }}
      />
    </div>
  )
}

/** The note above a meeting some of whose tasks had no model to show
    STALL.ms after its answer named them (state incomplete): the meeting
    below leaves them out, and its counts with them. Try again asks only for
    the agenda, so the note says so rather than promise the tasks, as the
    Board's does (views/board/BoardNote.tsx IncompleteNote). */
export function IncompleteNote({ onRetry }: { onRetry: () => void }) {
  const t = useText('sync')
  return (
    <div
      data-sync-incomplete
      role="status"
      className="mb-5 flex flex-col gap-2 rounded-lg border border-border bg-surface-2 p-4"
    >
      <div className="text-base font-semibold text-text-1">{t('missingTasks')}</div>
      <div className="text-sm text-text-2">{t('missingTasksHint')}</div>
      <div>
        <Button type="button" onClick={onRetry}>
          {t('tryAgain')}
        </Button>
      </div>
    </div>
  )
}

/** The note above a meeting that stopped fitting, or whose read failed, as
    it last fitted (state stale): what stopped it, when, and the ways on. */
export function StaleNote({
  meeting,
  scopeKey,
  onPick,
  onShowBoard,
}: {
  meeting: SyncMeeting
  scopeKey: string
  onPick: (key: string) => void
  onShowBoard: (projectId: string) => void
}) {
  const t = useText('sync')
  const shows = meeting.state === 'stale' && !!meeting.note && meeting.stoppedAt !== null
  const smaller = useNarrower(scopeKey, meeting, shows && meeting.note !== 'error')
  if (!shows || !meeting.note || meeting.stoppedAt === null) return null
  const at = fmtTime(new Date(meeting.stoppedAt))
  const failed = meeting.note === 'error'
  const text = failed ? null : overText(t, meeting.note as 'over_ceiling' | 'over_budget', smaller)
  const sub = parseSyncScope(scopeKey)
  return (
    <div
      data-sync-stale-note={meeting.note}
      role="status"
      className="mb-5 flex flex-col gap-2 rounded-lg border border-border bg-surface-2 p-4"
    >
      <div className="text-base font-semibold text-text-1">
        {failed ? t('loadMeetingFailed') : text?.title}
      </div>
      <div className="text-sm text-text-2">
        {t('stoppedAt', { hint: text?.hint ?? t('retryMeeting'), time: at })}
      </div>
      {text && text.choices.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {text.choices.map((c) => (
            <Button
              key={c.key}
              type="button"
              data-sync-choice={c.key}
              onClick={() => onPick(c.key)}
            >
              <Icon name={c.icon} size={14} />
              <span className="truncate">{c.label}</span>
            </Button>
          ))}
        </div>
      )}
      {text?.retry && (
        <div>
          <Button type="button" data-sync-names-retry="" onClick={text.retry}>
            {t('retry')}
          </Button>
        </div>
      )}
      {(failed || text?.board) && (
        <div>
          <Button
            type="button"
            onClick={() =>
              failed ? meeting.retry() : sub.kind === 'project' && onShowBoard(sub.id)
            }
          >
            {failed ? t('tryAgain') : t('showBoard')}
          </Button>
        </div>
      )}
    </div>
  )
}
