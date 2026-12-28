/* Settings › Teams and a team's page, for the home organization's admins
   and team leaders.

   Both pages read their rows from the server a batch of 25 at a time in
   name order, with a search over the whole list and Load more, through the
   shared paged list's live source (lib/pagedList.ts): Settings › Teams
   from teams.settingsPage, every team for an admin and the teams a leader
   leads for anyone else, each with its member count from team_counts; a
   team's page from teams.get, its name, count and the caller's rights, and
   teams.members. The Add member picker reads teams.addable once a batch,
   only while it is open. Nothing they read goes into the store, the loaded
   batches stay live while the page shows, stop while the tab is hidden and
   go when the page is left. A count is the server's, never one the browser
   worked out, and a list never claims an end a stopped or failed batch
   did not reach.

   A row paints the store's team, person and membership while the store
   holds them, so this session's writes show at once, else the answer's.
   Every control follows the answer and the caller's rights from it
   (can_manage, can_manage_members) and writes with what the row showed,
   to the page's organization, with `expected` from it where the write
   takes one (store/planner.ts TeamShown, MemberShown, PersonShown), so no
   control waits for the store. A removal or a deletion names the member
   or the team as the row showed them (teamRemoval). The pages name the
   people their rows show (usePeople). They keep, for this visit, the
   teams created here, the members added here until a loaded batch holds
   them or the add was refused, and the member rows that hold unsaved
   hours or an hours save the server has not answered, beside the loaded
   rows in one keyed list, so a search never drops typed hours, nor the
   field a refused save brings them back in. */
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { FieldTrigger } from '@/components/FieldTrigger'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { HoverTooltip } from '@/components/ui/tooltip'
import { ORG_ROLE_LABELS } from '@/lib/orgRoles'
import { api } from '../../../convex/_generated/api'
import { grouped, LIMITS } from '../../../convex/lib/limits'
import { FilterSearch } from '../../components/FilterSearch'
import { LimitedInput } from '../../components/LimitedField'
import { ChoiceEnd, PickerList, PickerSearch } from '../../components/pickerParts'
import { escapeClearsFirst, MEMBER_WORDS } from '../../components/pickerWords'
import { Avatar, Icon, MenuItem, Popover } from '../../components/qivo'
import {
  FieldHint,
  PageTitle,
  SettingsField,
  SettingsGroup,
  SettingsSection,
} from '../../components/settingsPage'
import { usePeople } from '../../components/usePeople'
import { TEAM_CAPS } from '../../lib/accessCaps'
import { DEMO_MODE } from '../../lib/demoMode'
import { closeOrAsk } from '../../lib/discardQuestion'
import { limitSentence, overLimit, sentence } from '../../lib/fieldLimits'
import { focusAround, useFocusWhenGone } from '../../lib/focusWhenGone'
import { UnsentScopeContext, useUnsaved, useUnsentScope } from '../../lib/leaveGuard'
import {
  type BatchAt,
  type ListEnd,
  listEnd,
  listPassed,
  type PagedList,
  usePagedList,
  useSettledSearch,
} from '../../lib/pagedList'
import { useUpdateBlocker } from '../../lib/updateSafety'
import { useConfirmArm } from '../../lib/useConfirmArm'
import { useViewVisibility } from '../../lib/viewVisibility'
import {
  P,
  personShownOf,
  REMOVAL_CHECKING,
  type TeamChoices,
  type TeamListAnswer,
  type TeamMembersAnswer,
  teamRemoval,
} from '../../store/planner'
import { useAccessRemoval } from '../useAccessRemoval'
import { BackLink, TextField } from './controls'
import { PlannableHoursInput } from './UserControls'
import { type TeamSettingsOk, type TeamSettingsRead, useTeamSettings } from './useTeamSettings'

/** A team as Settings › Teams lists it. */
type TeamRowAnswer = Extract<TeamListAnswer, { state: 'ready' }>['rows'][number]
/** A member as a team's page lists them. */
type MemberRowAnswer = Extract<TeamMembersAnswer, { state: 'ready' }>['rows'][number]
/** A person the Add member picker offers. */
type MemberChoice = Extract<TeamChoices, { state: 'ready' }>['rows'][number]

const START: BatchAt = { after: null, through: null }

type Added = MemberChoice & { saved: boolean }

/** The arguments of one batch, in a fixed key order with empty fields left
    out, so equal batches share one subscription; `team` for a member
    list. */
const batchArgs = (org: string, team: string | null, search: string, at: BatchAt) => ({
  org_id: org,
  ...(team === null ? {} : { team_id: team }),
  ...(search === '' ? {} : { search }),
  ...(at.after === null ? {} : { after: at.after }),
  ...(at.through === null ? {} : { through: at.through }),
})

/** The home organization's team `id` in the store, while it holds it. */
const storeTeam = (id: string) => {
  const team = P.teamById(id)
  return team && team.org === P.homeOrg ? team : null
}

/** The home organization's person `id` in the store, while it holds them. */
const storePerson = (id: string) => {
  const user = P.user(id)
  return user && user.org === P.homeOrg ? user : null
}

/** "12 members", "1 member", or "Not counted yet" for a count the server
    does not have. */
const membersLine = (count: number | null) =>
  count === null ? 'Not counted yet' : `${grouped(count)} member${count === 1 ? '' : 's'}`

const noteClass = '[font-size:var(--fs-sm)] [color:var(--text-2)] [padding:4px_2px]'

/** The ready answer of `list` read last, for fields beside the rows. */
function lastReady<A extends { state: string }>(list: PagedList<A, unknown>) {
  for (let i = list.answers.length - 1; i >= 0; i--) {
    const answer = list.answers[i]
    if (answer.state === 'ready') return answer as Extract<A, { state: 'ready' }>
  }
  return null
}

/** Whether the answers `list` holds are current, as Settings › Projects
    asks (ProjectLists.tsx). The page shows, and showed at the last render
    too, since the list hears that it shows only after a render, and the
    list is not refreshing. A hidden page keeps its last answers, which can
    be from before a write, so a kept row asks this before listPassed. */
function useListCurrent(list: Pick<PagedList<unknown, unknown>, 'refreshing'>) {
  const { visible } = useViewVisibility()
  const showed = useRef(visible)
  useEffect(() => {
    showed.current = visible
  })
  return visible && showed.current && !list.refreshing
}

/** The state a list shows on its container: loading, failed, refreshing
    or ok. */
function listState(list: PagedList<unknown, unknown>) {
  if (list.phase === 'first') return 'loading'
  if (list.phase === 'failed' || list.batches.some((b) => b.note === 'failed')) return 'failed'
  return list.refreshing ? 'refreshing' : 'ok'
}

/* ------------------------------------------------------- the end lines */

/** What one of the two lists says at its end and beside its batches. */
type ListWords = {
  /** the data attribute of the end line and of a batch's note */
  probe: string
  loading: string
  notReady: string
  failed: string
  failedMore: string
  full: string
  none: string
  /** a batch that failed above the last */
  batchFailed: string
}

const TEAM_WORDS: ListWords = {
  probe: 'data-teams',
  loading: 'Loading teams…',
  notReady: 'The team list is not ready yet. Try again in a few minutes.',
  failed: "Couldn't load teams.",
  failedMore: "Couldn't load more teams.",
  full: 'Search to find more teams.',
  none: 'No teams match.',
  batchFailed: "Couldn't load these teams.",
}

const MEMBER_LIST_WORDS: ListWords = {
  probe: 'data-team-members',
  loading: 'Loading members…',
  notReady: 'The member list is not ready yet. Try again in a few minutes.',
  failed: "Couldn't load members.",
  failedMore: "Couldn't load more members.",
  full: 'Search to find more members.',
  none: 'No members match.',
  batchFailed: "Couldn't load these members.",
}

/* What a batch says in place, after its rows, with Retry: a read that
   stopped without checking anything, wherever it is, and one that failed
   above the last, since the end line gives the last one's failure. */
function BatchNote({
  words,
  note,
  retrying,
  onRetry,
}: {
  words: ListWords
  note: 'failed' | 'stuck'
  retrying: boolean
  onRetry: () => void
}) {
  return (
    <div
      role="alert"
      {...{ [`${words.probe}-batch-note`]: note }}
      className="flex flex-wrap items-center gap-2 px-0.5 py-1 text-sm text-text-2"
    >
      {note === 'failed' ? words.batchFailed : 'Qivo could not check part of the list.'}
      <Button
        type="button"
        variant="ghost"
        className="h-control-sm text-sm"
        aria-disabled={retrying || undefined}
        onClick={() => !retrying && onRetry()}
      >
        {retrying ? 'Loading…' : 'Retry'}
      </Button>
    </div>
  )
}

/* The line that ends a list (lib/pagedList.ts listEnd), with its Load more
   and Retry, as Settings › Labels ends its own. The failure's Retry is the
   same button as Load more in the same place, so focus stays on it when a
   Load more fails. `held` is the line for a first answer with no rows, and
   `empty` the one for the list's real end with nothing shown and no
   search, if any. */
function EndLine({
  words,
  end,
  held,
  empty,
  stopped,
  none,
  first,
  loading,
  onMore,
  onRetry,
}: {
  words: ListWords
  end: ListEnd | 'too_long'
  held: string
  empty: ReactNode
  stopped: boolean
  /** whether no loaded batch holds a row */
  none: boolean
  /** whether the list holds its first batch at most */
  first: boolean
  loading: boolean
  onMore: () => void
  onRetry: () => void
}) {
  const probe = { [`${words.probe}-end`]: end }
  const line = (text: string, status = false) => (
    <p {...probe} role={status ? 'status' : undefined} className={noteClass}>
      {text}
    </p>
  )
  switch (end) {
    case 'too_long':
      return line(limitSentence(LIMITS.search))
    case 'loading':
      return line(words.loading, true)
    case 'held':
      return line(held)
    case 'failed':
      return (
        <div
          role="alert"
          {...probe}
          className="flex flex-wrap items-center gap-2 px-0.5 py-1 text-sm text-danger"
        >
          {none || first ? words.failed : words.failedMore}
          <Button type="button" variant="ghost" className="h-control-sm text-sm" onClick={onRetry}>
            Retry
          </Button>
        </div>
      )
    case 'full':
      return line(words.full)
    case 'more':
      return (
        <div {...probe} className="flex flex-col items-start gap-1">
          {stopped && (
            <p className={noteClass}>
              {none
                ? 'Qivo checked part of the list and found no matches there. Load more continues.'
                : 'Qivo checked part of the list. Load more continues.'}
            </p>
          )}
          <Button
            type="button"
            variant="ghost"
            {...{ [`${words.probe}-more`]: '' }}
            aria-disabled={loading || undefined}
            onClick={onMore}
            className="h-control-sm text-sm"
          >
            {loading ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )
    case 'partial':
      return null
    case 'none':
      return line(words.none)
    case 'end':
      return empty
  }
}

/** The line for a list's first answer with no rows: not ready, or the
    server's sentence for a refusal, or a team that is gone. */
function heldText(words: ListWords, held: { state: string; message?: string } | undefined) {
  if (held?.state === 'refused' && held.message) return sentence(held.message)
  if (held?.state === 'unavailable') return 'This team is no longer available.'
  return words.notReady
}

/**
 * Load more that keeps focus on the button while it reads, and once Load
 * more goes moves it to the first new row's `control`, else to `rest()`,
 * as Settings › Labels does. Answers the end line and the press.
 */
function useListMore<A, Row extends { id: string }>(
  list: PagedList<A, Row>,
  searching: boolean,
  tooLong: boolean,
  control: (id: string) => HTMLElement | null,
  rest: () => HTMLElement | null,
) {
  const from = useRef<number | null>(null)
  const end: ListEnd | 'too_long' = tooLong ? 'too_long' : listEnd(list, searching)
  useFocusWhenGone(end === 'more', () => {
    if (end === 'loading') return null
    const row = from.current === null ? undefined : list.rows[from.current]
    return (row ? control(row.id) : null) ?? rest()
  })
  const more = () => {
    if (list.phase === 'more') return
    from.current = list.rows.length
    list.more()
  }
  return { end, more }
}

/** `set` with `id` in it or not. */
function toggled(set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> {
  if (set.has(id) === on) return set
  const next = new Set(set)
  if (on) next.add(id)
  else next.delete(id)
  return next
}

/** `map` without the ids `gone` answers true for, the same map when it
    drops none. */
function without<V>(
  map: ReadonlyMap<string, V>,
  gone: (id: string, value: V) => boolean,
): ReadonlyMap<string, V> {
  const left = [...map].filter(([id, value]) => !gone(id, value))
  return left.length === map.size ? map : new Map(left)
}

/* ------------------------------------------------------ a team's page */

/**
 * A team's Settings page. It reads the team, its count and the caller's
 * rights from the server (useTeamSettings), whether or not the store holds
 * the team, and shows nothing of the team until that answer comes. It
 * takes Settings' read when Settings passes one and watches its own only
 * when rendered on its own, so Settings' check and the page follow one
 * read.
 */
export function TeamPage({
  teamId,
  read: given,
  setPage,
  onBackPage = setPage,
}: {
  teamId: string
  /** the read of the team that Settings holds for this page */
  read?: TeamSettingsRead
  setPage: (page: string) => void
  onBackPage?: (page: string) => void
}) {
  const own = useTeamSettings(given ? null : teamId)
  const read = given ?? own
  const answer = read.answer
  return (
    <div
      data-team-settings-state={read.state}
      aria-busy={read.state === 'loading' || read.state === 'refreshing' || undefined}
      className="contents"
    >
      <BackLink to="Teams" onClick={() => onBackPage('org-teams')} />
      <PageTitle>{answer ? storeTeam(teamId)?.name || answer.team.name : 'Team'}</PageTitle>
      {answer ? (
        <TeamFields teamId={teamId} answer={answer} read={read} />
      ) : read.state === 'failed' ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-base text-text-2">
          Couldn't load this team.
          <Button type="button" size="sm" onClick={read.retry}>
            Try again
          </Button>
        </div>
      ) : (
        <p role="status" className="text-base text-text-2">
          {read.state === 'unavailable' ? 'This team is no longer available.' : 'Loading the team…'}
        </p>
      )}
    </div>
  )
}

/* A team's sections from the server's answer. After a failure, Try
   again's wait included, and for a team that has gone, the controls that
   write are off and a typed name stays; the hours keep their draft, since
   the server checks every save and a draft must never go. */
function TeamFields({
  teamId,
  answer,
  read,
}: {
  teamId: string
  answer: TeamSettingsOk
  read: TeamSettingsRead
}) {
  const org = P.homeOrg
  const team = storeTeam(teamId)
  const name = team?.name ?? answer.team.name
  const blocked = read.afterFailure || read.state === 'unavailable'
  const canManage = answer.can_manage
  const canManageMembers = answer.can_manage_members
  const scope = useUnsentScope()
  const savingHours = useRef(new Set<string>())
  const renaming = useRef(0)
  const [demotions, setDemotions] = useState(0)
  const beforeLeaving = (go: () => Promise<boolean> | undefined) => {
    if (renaming.current || savingHours.current.size) {
      const field = renaming.current ? 'the team name' : 'plannable hours'
      window.showToast?.(`Wait for ${field} to save, then try again.`, 'info')
      return
    }
    closeOrAsk([scope], () => {
      const sent = go()
      if (!sent) return
      setDemotions((n) => n + 1)
      void sent.then(() => setDemotions((n) => n - 1))
    })
  }
  const confirm = useConfirmArm<string>()
  /* Removing a member asks the server which open tasks they would lose
     sight of, and when some, whether to keep them as Viewers or reassign
     their tasks (useAccessRemoval). Focus then goes where the press says,
     taken as it starts, because the removal hides rows without an hours
     draft before the server accepts it. */
  const removal = useAccessRemoval()
  const removing = (id: string) => P.removingAccess(teamRemoval(teamId, id, org, ''))
  const admin = P.isAdmin()
  const leaving =
    !admin &&
    (demotions > 0 ||
      (removal.reviewing?.kind === 'teamMember' && removal.reviewing.userId === P.CURRENT_USER) ||
      removing(P.CURRENT_USER))

  const [text, setText] = useState('')
  const search = useSettledSearch(text, LIMITS.search)
  const list = usePagedList({
    key: JSON.stringify(batchArgs(org, teamId, search.settled, START)),
    source: {
      kind: 'live',
      query: api.teams.members,
      args: (at) => batchArgs(org, teamId, search.settled, at),
    },
    batch: (a: TeamMembersAnswer) => (a.state === 'ready' ? a : null),
    id: (row: MemberRowAnswer) => row.id,
    most: TEAM_CAPS.members,
  })
  const loaded = new Map(list.rows.map((row) => [row.id, row]))
  // the members this visit added, by id with their names and whether the
  // server added them yet, and the rows holding unsaved hours or an hours
  // save on its way (PlannableHoursInput)
  const [added, setAdded] = useState<ReadonlyMap<string, Added>>(() => new Map())
  const [drafts, setDrafts] = useState<ReadonlySet<string>>(() => new Set())
  const onUnsaved = useCallback((id: string, unsaved: boolean, saving: boolean) => {
    if (saving) savingHours.current.add(id)
    else savingHours.current.delete(id)
    setDrafts((s) => (unsaved === s.has(id) ? s : toggled(s, id, unsaved)))
  }, [])
  const current = useListCurrent(list)
  // an added member goes from the kept rows once a loaded batch holds them,
  // once the add was refused (addMember), or once their removal went
  // through (the Remove press's onRemoved). Until the server added them
  // every answer is from before the add, so only once it did, and the
  // answers are current, may the list tell that it does not hold them, as
  // when someone removed them meanwhile. None of it needs the store.
  useEffect(() => {
    setAdded((m) =>
      without(
        m,
        (id, entry) =>
          loaded.has(id) ||
          (entry.saved && current && listPassed(list, search.settled, entry.name, id)),
      ),
    )
  })
  const showRow = (id: string) => drafts.has(id) || !removing(id)
  const kept = [...new Set([...added.keys(), ...drafts])].filter(
    (id) => !loaded.has(id) && showRow(id),
  )
  // the people the page shows, named while it shows: the kept rows, then
  // the loaded batches' members
  usePeople([...kept, ...list.rows.map((row) => row.id)].map((id) => ({ org, id })))

  const searchBox = useRef<HTMLInputElement>(null)
  const { end, more } = useListMore(
    list,
    search.settled !== '',
    search.tooLong,
    (id) =>
      document.querySelector<HTMLElement>(
        `[data-settings-team-member="${id}"] [data-plannable-for], [data-settings-team-member="${id}"] [data-team-member-remove]`,
      ),
    () => searchBox.current,
  )

  const row = (id: string, member: MemberRowAnswer | null) => (
    <MemberRow
      key={id}
      org={org}
      teamId={teamId}
      teamName={name}
      id={id}
      answer={member}
      added={added.get(id)}
      canManage={canManage}
      canManageMembers={canManageMembers}
      blocked={blocked}
      hoursReadOnly={leaving}
      removing={removing(id)}
      confirm={confirm}
      removal={removal}
      beforeLeaving={id === P.CURRENT_USER && !admin ? beforeLeaving : undefined}
      onRemoved={() => setAdded((m) => without(m, (gone) => gone === id))}
      onUnsaved={onUnsaved}
    />
  )
  const items: ReactNode[] = kept.map((id) => row(id, null))
  list.batches.forEach((batch, i) => {
    for (const member of batch.rows) if (showRow(member.id)) items.push(row(member.id, member))
    const last = i === list.batches.length - 1
    if (batch.note === 'stuck' || (batch.note === 'failed' && !last))
      items.push(
        <BatchNote
          key={`note:${batch.id}`}
          words={MEMBER_LIST_WORDS}
          note={batch.note}
          retrying={batch.retrying}
          onRetry={() => list.retry(batch.id)}
        />,
      )
  })
  const shown = list.rows.some((r) => showRow(r.id)) || kept.length > 0
  const state = listState(list)
  const addMember = (person: MemberChoice) => {
    // a second add while the first waits sends nothing and keeps the row,
    // as the picker asks the server, which may offer them again meanwhile,
    // and the store paints no one else's membership. Once the server added
    // them an add goes out again, as after someone removed them elsewhere,
    // and the server takes it or says why.
    if (added.get(person.id)?.saved === false) return
    const pending = { ...person, saved: false }
    setAdded((m) => new Map(m).set(person.id, pending))
    void P.addTeamMember(teamId, person.id, {
      orgId: org,
      expectedRecipient: person.invitation_revision ?? null,
    }).then((saved) => {
      setAdded((m) => {
        if (m.get(person.id) !== pending) return m
        if (saved) return new Map(m).set(person.id, { ...pending, saved: true })
        return without(m, (id) => id === person.id)
      })
    })
  }

  return (
    <UnsentScopeContext.Provider value={scope}>
      <SettingsSection
        title="Team"
        description={
          canManage ? undefined : 'Only team leaders and organization admins can edit this team.'
        }
      >
        {canManage ? (
          <TextField
            label="Team name"
            record={teamId}
            value={name}
            limit={LIMITS.teamName}
            readOnly={blocked || leaving}
            onCommit={(v, save) => {
              renaming.current++
              // the toast waits for the server, so a refusal never reads as done
              void P.updateTeam(teamId, { name: v }, save.as('name'), { orgId: org, name }).then(
                (saved) => {
                  renaming.current--
                  if (saved) window.showToast?.('Team renamed')
                },
              )
            }}
          />
        ) : (
          <SettingsField label="Team name">
            <Input
              value={name}
              disabled
              aria-label="Team name"
              className="h-control bg-surface-1 px-2.5 text-base font-sans opacity-55"
            />
          </SettingsField>
        )}
      </SettingsSection>

      <SettingsSection
        title="Members"
        description={<span data-team-member-count="">{membersLine(answer.member_count)}</span>}
      >
        {read.afterFailure && read.state !== 'unavailable' && (
          <div role="alert" data-team-settings-failed="" className={`${noteClass} mb-1`}>
            Couldn't refresh this team. Its name, members and leaders wait until it loads again.
            Hours still save.{' '}
            <Button
              type="button"
              variant="ghost"
              className="h-control-sm text-sm"
              onClick={read.retry}
            >
              Try again
            </Button>
          </div>
        )}
        <FilterSearch
          limited
          ref={searchBox}
          aria-label="Search members"
          data-team-members-search=""
          placeholder="Search members"
          value={text}
          onValue={setText}
          className="mb-2"
        />
        <div
          data-team-members=""
          data-team-members-state={state}
          aria-busy={state === 'loading' || state === 'refreshing' || undefined}
          className="[display:flex] [flex-direction:column] [gap:6px]"
        >
          {items}
          <EndLine
            words={MEMBER_LIST_WORDS}
            end={end}
            held={heldText(MEMBER_LIST_WORDS, list.answers[0])}
            empty={
              shown || search.settled !== '' ? null : (
                <div
                  data-team-members-none=""
                  tabIndex={-1}
                  className="[font-size:var(--fs-sm)] [color:var(--text-2)] [font-style:italic]"
                >
                  No members yet.
                </div>
              )
            }
            stopped={list.stopped}
            none={list.rows.length === 0}
            first={list.batches.length <= 1}
            loading={list.phase === 'more'}
            onMore={more}
            onRetry={() => list.retry()}
          />
        </div>
        {removal.window}
        {canManageMembers && (
          <AddMember org={org} teamId={teamId} disabled={blocked} onAdd={addMember} />
        )}
        <FieldHint>
          Removing a member leaves their other team and individual project access intact.
        </FieldHint>
      </SettingsSection>
    </UnsentScopeContext.Provider>
  )
}

/* One member of a team's page. It paints the store's person and membership
   while the store holds them, else the answer's, and writes with what it
   showed: the hours through P.updateUser (PersonShown), the Leader box
   through P.setTeamLeader (MemberShown) and Remove through the removal
   window, each to the page's organization `org`. An hours draft keeps its
   field when a search or removal takes the member out of the list. The
   live profile names the person but cannot confirm membership or leadership.
   The avatar comes first and the name block second, which the phone layout
   stacks (mobile-settings.css). */
function MemberRow({
  org,
  teamId,
  teamName,
  id,
  answer,
  added,
  canManage,
  canManageMembers,
  blocked,
  hoursReadOnly,
  removing,
  confirm,
  removal,
  beforeLeaving = (go) => go(),
  onRemoved,
  onUnsaved,
}: {
  org: string
  teamId: string
  teamName: string
  id: string
  answer: MemberRowAnswer | null
  added: Added | undefined
  canManage: boolean
  canManageMembers: boolean
  blocked: boolean
  hoursReadOnly: boolean
  removing: boolean
  confirm: ReturnType<typeof useConfirmArm<string>>
  removal: ReturnType<typeof useAccessRemoval>
  beforeLeaving?: (go: () => Promise<boolean> | undefined) => void
  onRemoved: () => void
  onUnsaved: (id: string, unsaved: boolean, saving: boolean) => void
}) {
  const user = storePerson(id)
  const lastMember = useRef(answer)
  if (answer) lastMember.current = answer
  const previous = lastMember.current
  const profile = !answer && previous ? P.person(id, org) : null
  const live = profile?.state === 'ok' ? profile : null
  const person = answer ?? added ?? previous
  const shown = user
    ? { id, ...personShownOf(user), orgId: org }
    : previous && person
      ? {
          id,
          orgId: org,
          name: live?.name ?? person.name,
          isAgent: (live ?? person).kind === 'agent',
          pending: live?.pending ?? person.pending,
          orgRole: live?.orgRole ?? person.org_role,
          active: live?.active ?? person.active,
          plannableHours:
            live?.plannableHours === undefined ? previous.plannable_hours : live.plannableHours,
        }
      : null
  const name = shown?.name ?? added?.name ?? ''
  const role = user?.orgRole ?? answer?.org_role ?? live?.orgRole ?? added?.org_role
  const isAgent = shown?.isAgent ?? added?.kind === 'agent'
  const note = removing
    ? 'Removing…'
    : answer
      ? null
      : !added
        ? 'Not in this list'
        : added.saved
          ? 'Added'
          : 'Saving…'
  const memberHeld = !!user && user.teams.includes(teamId)
  const membershipKnown = !removing && (memberHeld || !!answer)
  const revision = person?.invitation_revision ?? null
  const key = JSON.stringify([id, revision])
  const change = teamRemoval(teamId, id, org, name, teamName, revision)
  const armed = confirm.armed === key
  const checking = removal.checking(change)
  const isLeader = memberHeld ? user.teamLeads.includes(teamId) : (answer?.is_leader ?? false)
  // the Leader box shows the newest change at once while its write is on
  // its way, as the store paints only the signed-in person's own
  // memberships, and the members read again once that write answered; the
  // members read holds an accepted change before the write answers
  const [sentLeader, setSentLeader] = useState<{
    on: boolean
    write: number
    expectedRecipient: string | null
  } | null>(null)
  const leaderWrites = useRef(0)
  const leaderShown = {
    orgId: org,
    isLeader: sentLeader?.on ?? isLeader,
    expectedRecipient: sentLeader ? sentLeader.expectedRecipient : revision,
  }
  const pressedLeader = useRef<typeof leaderShown | null>(null)
  const beginLeaderChange = () => {
    pressedLeader.current = leaderShown
  }
  // Viewers and agents never lead; an old agent leader row can still be cleared.
  const leaderLocked = role === 'viewer' || (isAgent && !isLeader)
  const leaderOn = canManageMembers && !blocked && !leaderLocked
  return (
    <div
      data-settings-team-member={id}
      className="[display:flex] [align-items:center] [gap:8px] [padding:8px] [border-radius:var(--r-md)] [border:1px_solid_var(--border)] [background:var(--surface-1)]"
    >
      <Avatar id={id} size={28} />
      <div className="[flex:1] [min-width:0]">
        <span className="[font-size:var(--fs-base)] [font-weight:500]">{name}</span>
        {role === 'admin' && <span className="text-xs text-text-2">, {ORG_ROLE_LABELS.admin}</span>}
        {role === 'viewer' && (
          <span data-viewer-chip className="text-xs text-text-2">
            , {ORG_ROLE_LABELS.viewer}
          </span>
        )}
        {note && (
          <span
            data-team-member-kept=""
            className="[margin-left:8px] [font-size:var(--fs-xs)] [color:var(--text-2)]"
          >
            {note}
          </span>
        )}
      </div>
      {/* Leaders can edit the personal capacity they plan against. */}
      {shown && (
        <PlannableHoursInput
          user={shown}
          canEdit={canManage}
          readOnly={hoursReadOnly}
          onUnsaved={onUnsaved}
        />
      )}
      {/* Team leadership controls this team's roster only. Project
          leads are assigned from each project's access settings. */}
      {membershipKnown && (
        <HoverTooltip
          content={
            isAgent
              ? 'Agents cannot lead a team.'
              : role === 'viewer'
                ? 'Organization viewers cannot lead a team.'
                : !canManageMembers
                  ? 'Only team leaders and organization admins can change leaders.'
                  : 'Manage this team’s members and settings.'
          }
        >
          <label
            htmlFor={`team-leader-${teamId}-${id}`}
            data-team-leader-toggle
            onPointerDownCapture={beginLeaderChange}
            onKeyDownCapture={beginLeaderChange}
            style={{ cursor: leaderOn ? 'pointer' : 'default', opacity: leaderOn ? 1 : 0.55 }}
            className="[display:flex] [align-items:center] [gap:6px] [font-size:var(--fs-sm)] [color:var(--text-2)] [flex-shrink:0]"
          >
            <Checkbox
              id={`team-leader-${teamId}-${id}`}
              checked={leaderShown.isLeader}
              disabled={!leaderOn}
              onCheckedChange={(checked) => {
                const next = checked === true
                // from what the box showed, an earlier write's value while it
                // waits, so a reversal goes out too
                const original = pressedLeader.current ?? leaderShown
                pressedLeader.current = null
                const apply = () => {
                  const sent = P.setTeamLeader(teamId, id, next, original)
                  if (!sent) return
                  const write = ++leaderWrites.current
                  setSentLeader({ on: next, write, expectedRecipient: original.expectedRecipient })
                  void sent.then(() => setSentLeader((was) => (was?.write === write ? null : was)))
                  return sent
                }
                if (next) apply()
                else beforeLeaving(apply)
              }}
              className="enabled:cursor-pointer disabled:opacity-100"
            />
            Leader
          </label>
        </HoverTooltip>
      )}
      {canManageMembers && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          style={{ color: armed ? 'var(--danger)' : undefined }}
          className="w-control-sm h-control-sm"
          aria-label={armed ? 'Click again to confirm' : `Remove ${name} from this team`}
          aria-busy={checking || undefined}
          disabled={checking || blocked || removing || (!membershipKnown && !added?.saved)}
          title={
            checking
              ? REMOVAL_CHECKING
              : armed
                ? 'Click again to confirm'
                : `Remove ${name} from this team`
          }
          data-team-member-remove
          onClick={() =>
            confirm.press(key, () => {
              const focus = focusAround(
                'data-settings-team-member',
                id,
                (row) => row.querySelector<HTMLElement>('[data-team-member-remove]:not(:disabled)'),
                () =>
                  document.querySelector<HTMLElement>('[data-team-members-none]') ??
                  document.querySelector<HTMLElement>('[data-team-member-picker]'),
              )
              beforeLeaving(() => {
                removal.press(change, focus, onRemoved)
                return undefined
              })
            })
          }
        >
          <Icon name="close" size={16} />
        </Button>
      )}
    </div>
  )
}

/* Add member: a button that opens the people who may join the team, read
   from the server once a batch only while the popover is open, and Add,
   which sends the chosen person. The choice stays, by id and name, through
   searches, batches and the popover closing, until Add sends it. The server
   checks the add again. */
function AddMember({
  org,
  teamId,
  disabled,
  onAdd,
}: {
  org: string
  teamId: string
  disabled: boolean
  onAdd: (person: MemberChoice) => void
}) {
  const [target, setTarget] = useState<MemberChoice | null>(null)
  useUpdateBlocker(!!target)
  // the chosen person, named while the button shows them after the picker
  // closes, so their portrait loads
  usePeople(target ? [{ org, id: target.id }] : [])
  return (
    <SettingsGroup legend="Add a member">
      <div className="[display:flex] [gap:8px]">
        <Popover
          picker
          width={300}
          backLayer
          onEscapeKeyDown={escapeClearsFirst('data-team-member-picker-search')}
          wrapStyle={{ minWidth: 160, flexGrow: 1 }}
          button={(toggle) => (
            <FieldTrigger
              data-team-member-picker=""
              data-team-member-target={target?.id ?? ''}
              aria-label={`Add member: ${target ? target.name : 'none chosen'}`}
              disabled={disabled}
              onClick={toggle}
              className="w-full"
            >
              <span className="flex min-w-0 items-center gap-2">
                {target && <Avatar id={target.id} size={20} />}
                <span className={target ? 'min-w-0 truncate' : 'min-w-0 truncate text-text-2'}>
                  {target?.name ?? 'Add member…'}
                </span>
              </span>
            </FieldTrigger>
          )}
        >
          {(close) => (
            <MemberChoiceList
              org={org}
              teamId={teamId}
              target={target}
              onPick={(picked) => close(() => setTarget(picked))}
            />
          )}
        </Popover>
        <Button
          type="button"
          data-team-member-add=""
          disabled={!target || disabled}
          onClick={() => {
            if (!target) return
            onAdd(target)
            setTarget(null)
          }}
        >
          <Icon name="plus" size={16} />
          Add
        </Button>
      </div>
    </SettingsGroup>
  )
}

/* The open Add member picker: a search and the server's people with Load
   more. It says nobody can join only at the list's real end. */
function MemberChoiceList({
  org,
  teamId,
  target,
  onPick,
}: {
  org: string
  teamId: string
  target: { id: string } | null
  onPick: (person: MemberChoice) => void
}) {
  const [text, setText] = useState('')
  const { tooLong, settled: query } = useSettledSearch(text, LIMITS.search)
  const list = usePagedList({
    key: `${org}|${teamId}|${query}`,
    source: {
      kind: 'once',
      read: (at) => P.teamMemberChoices({ org_id: org, team_id: teamId }, query, at.after),
    },
    batch: (answer: TeamChoices) => (answer.state === 'ready' ? answer : null),
    id: (person: MemberChoice) => person.id,
    most: TEAM_CAPS.choices,
  })
  const end = listEnd(list, query !== '')
  // the picker's people, named while it is open
  usePeople(list.rows.map((person) => ({ org, id: person.id })))
  return (
    <div data-team-member-choices="" className="flex flex-col gap-1">
      <PickerSearch
        text={text}
        onText={setText}
        label="Search people"
        probe="data-team-member-picker-search"
      />
      <PickerList className="max-h-[300px] overflow-y-auto">
        {list.rows.map((person) => {
          const status = !person.active
            ? 'Inactive'
            : person.pending && !DEMO_MODE
              ? 'Invited'
              : person.kind === 'agent'
                ? 'Agent'
                : person.org_role === 'viewer'
                  ? ORG_ROLE_LABELS.viewer
                  : null
          return (
            <MenuItem
              key={person.id}
              active={target?.id === person.id}
              onClick={() => {
                // a pick outlives the picker, so its row is kept as a name
                P.takePeople(org, [person])
                onPick(person)
              }}
              data-team-member-choice={person.id}
            >
              <Avatar id={person.id} size={20} />
              <span className="min-w-0 truncate">{person.name}</span>
              {status && <span className="ml-auto text-xs text-text-2">{status}</span>}
            </MenuItem>
          )
        })}
        <ChoiceEnd end={end} tooLong={tooLong} list={list} words={MEMBER_WORDS} />
      </PickerList>
    </div>
  )
}

/* ------------------------------------------------------ Settings › Teams */

/* Team leaders manage their teams; only organization admins create or
   delete teams. The server lists every team for an admin and the teams a
   leader leads for anyone else; a seat that does neither reads nothing, and
   Settings moves it on. */
export function OrgTeamsPage({ setPage }: { setPage: (page: string) => void }) {
  const admin = P.isAdmin()
  const org = P.homeOrg
  const leads = admin || P.teams.some((t) => t.org === org && P.isTeamLeader(t.id))
  const [text, setText] = useState('')
  const search = useSettledSearch(text, LIMITS.search)
  const list = usePagedList({
    key: leads ? JSON.stringify(batchArgs(org, null, search.settled, START)) : null,
    source: {
      kind: 'live',
      query: api.teams.settingsPage,
      args: (at) => batchArgs(org, null, search.settled, at),
    },
    batch: (a: TeamListAnswer) => (a.state === 'ready' ? a : null),
    id: (row: TeamRowAnswer) => row.id,
    most: TEAM_CAPS.teams,
  })
  const removing = (id: string) => P.removingAccess(teamRemoval(id, null, org, ''))
  const loaded = new Map(list.rows.map((row) => [row.id, row]))
  // the teams this visit created, by id with the names the page sent,
  // which show above the list until a loaded batch holds them, the list's
  // current answers tell that they do not (listPassed) or the kept row's
  // own read of the team (teams.get) says it is gone, as when someone
  // deleted one meanwhile, or the page is left. The store holds no team
  // the person is not in, so none of it reads the store. A create
  // answered while the page is hidden finds answers from before it.
  const [made, setMade] = useState<ReadonlyMap<string, string>>(() => new Map())
  const current = useListCurrent(list)
  useEffect(() => {
    setMade((m) =>
      without(
        m,
        (id, name) => loaded.has(id) || (current && listPassed(list, search.settled, name, id)),
      ),
    )
  })
  const kept = [...made.keys()].filter((id) => !loaded.has(id) && !removing(id))
  // the teams whose Delete this visit pressed, so a deletion on its way
  // counts though a search hides its team
  const [deleted, setDeleted] = useState<ReadonlySet<string>>(() => new Set())
  // the organization's teams as the server last counted them, up to three,
  // less the deletions on their way; unknown until a batch answers, which
  // keeps Delete off
  const counted = lastReady(list)?.teams ?? null
  const going = [...new Set([...loaded.keys(), ...made.keys(), ...deleted])].filter(removing).length
  const last = counted === null || counted - going <= 1

  const [teamName, setTeamName] = useState('')
  // a create in flight: Add waits for the server's answer
  const [adding, setAdding] = useState(false)
  useUpdateBlocker(!!teamName)
  useUnsaved(!!teamName.trim(), 'team name')
  const confirm = useConfirmArm<string>()
  /* Deleting a team asks the server which open tasks its members would lose
     sight of, and when some, asks first (useAccessRemoval). Focus then goes
     where the press says, taken as it starts, because the delete hides the
     team's row before the server accepts it: the next team's Delete, or
     its name once it is the last team, whose Delete is disabled, else the
     previous team's. */
  const removal = useAccessRemoval()
  const addTeam = () => {
    const name = teamName.trim()
    if (!name || overLimit(LIMITS.teamName, name) || !admin || adding) return
    // The typed name stays until the server creates the team, and after a
    // refusal, so a paused or refused create can be sent again. The team
    // shows once the server created it.
    setAdding(true)
    const id = crypto.randomUUID()
    void P.addTeam(name, id).then((saved) => {
      setAdding(false)
      if (!saved) return
      setMade((m) => new Map(m).set(id, name))
      window.showToast?.(`Team “${name}” created`)
      setTeamName((typed) => (typed.trim() === name ? '' : typed))
    })
  }

  const searchBox = useRef<HTMLInputElement>(null)
  const { end, more } = useListMore(
    list,
    search.settled !== '',
    search.tooLong,
    (id) => document.querySelector<HTMLElement>(`[data-team-row="${id}"] [data-team-open]`),
    () => searchBox.current,
  )

  const row = (id: string, team: TeamRowAnswer | null, note: string | null) => (
    <TeamRow
      key={id}
      id={id}
      answer={team}
      madeName={made.get(id) ?? null}
      note={note}
      onGone={team === null ? () => setMade((m) => without(m, (at) => at === id)) : undefined}
      admin={admin}
      last={last}
      armed={confirm.armed === `t:${id}`}
      checking={removal.checking(teamRemoval(id, null, org, ''))}
      onOpen={() => setPage(`team:${id}`)}
      onDelete={(shownName, at) =>
        confirm.press(`t:${id}`, () => {
          setDeleted((s) => toggled(s, id, true))
          removal.press(teamRemoval(id, null, org, shownName), at)
        })
      }
    />
  )
  const items: ReactNode[] = kept.map((id) => row(id, null, 'Added'))
  list.batches.forEach((batch, i) => {
    for (const team of batch.rows) if (!removing(team.id)) items.push(row(team.id, team, null))
    const lastBatch = i === list.batches.length - 1
    if (batch.note === 'stuck' || (batch.note === 'failed' && !lastBatch))
      items.push(
        <BatchNote
          key={`note:${batch.id}`}
          words={TEAM_WORDS}
          note={batch.note}
          retrying={batch.retrying}
          onRetry={() => list.retry(batch.id)}
        />,
      )
  })
  const shown = list.rows.some((r) => !removing(r.id)) || kept.length > 0
  const state = listState(list)

  return (
    <>
      <PageTitle>Teams</PageTitle>
      <SettingsSection
        title="Teams"
        description={
          admin ? undefined : 'Teams you lead. Only organization admins can create or delete teams.'
        }
      >
        {leads ? (
          <>
            <FilterSearch
              limited
              ref={searchBox}
              aria-label="Search teams"
              data-teams-search=""
              placeholder="Search teams"
              value={text}
              onValue={setText}
              className="mb-2"
            />
            <div
              data-org-teams=""
              data-teams-state={state}
              aria-busy={state === 'loading' || state === 'refreshing' || undefined}
              className="[display:flex] [flex-direction:column] [gap:6px]"
            >
              {items}
              <EndLine
                words={TEAM_WORDS}
                end={end}
                held={heldText(TEAM_WORDS, list.answers[0])}
                empty={
                  shown || search.settled !== '' || admin ? null : (
                    <div className="[font-size:var(--fs-sm)] [color:var(--text-2)] [font-style:italic]">
                      You lead no team yet.
                    </div>
                  )
                }
                stopped={list.stopped}
                none={list.rows.length === 0}
                first={list.batches.length <= 1}
                loading={list.phase === 'more'}
                onMore={more}
                onRetry={() => list.retry()}
              />
            </div>
          </>
        ) : (
          <div className="[font-size:var(--fs-sm)] [color:var(--text-2)] [font-style:italic]">
            You lead no team yet.
          </div>
        )}
        {removal.window}
        {admin && (
          <SettingsGroup legend="New team">
            <div className="[display:flex] [gap:8px]">
              <LimitedInput
                limit={LIMITS.teamName}
                value={teamName}
                onChange={(e) => setTeamName(e.target.value)}
                placeholder="New team name"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addTeam()
                }}
                wrapperClassName="[flex:1]"
                className="h-control w-full bg-surface-1 px-2.5 text-base font-sans"
              />
              <Button
                type="button"
                disabled={!teamName.trim() || overLimit(LIMITS.teamName, teamName) || adding}
                onClick={addTeam}
              >
                <Icon name="plus" size={16} />
                Add team
              </Button>
            </div>
          </SettingsGroup>
        )}
      </SettingsSection>
    </>
  )
}

/* One team of Settings › Teams: its name, which opens its page, its member
   count from the server, or a kept row's note in its place, and Delete for
   an admin. It paints the store's name while the store holds the team, one
   of the person's own, else the answer's, or for a team made here the name
   the page sent; Delete stays off for the organization's last team
   (`last`). */
function TeamRow({
  id,
  answer,
  madeName,
  note,
  admin,
  last,
  armed,
  checking,
  onOpen,
  onDelete,
  onGone,
}: {
  id: string
  /** the answer's row, null for a kept row no loaded batch holds */
  answer: TeamRowAnswer | null
  /** the name the page sent for a team it made, or null */
  madeName: string | null
  note: string | null
  admin: boolean
  last: boolean
  armed: boolean
  checking: boolean
  onOpen: () => void
  /** presses Delete with the name the row shows, and where focus goes once
      the row has left */
  onDelete: (name: string, focusAfter: () => HTMLElement | null) => void
  /** for a kept row no loaded batch holds, hears that the row's own read
      of the team (teams.get) says it is gone */
  onGone?: () => void
}) {
  const read = useTeamSettings(onGone ? id : null)
  useEffect(() => {
    if (read.state === 'unavailable') onGone?.()
  }, [read.state])
  const team = storeTeam(id)
  const name = team?.name ?? answer?.name ?? madeName ?? ''
  const lastLine = "The last team can't be deleted. Create another team first."
  return (
    <div
      data-team-row={id}
      className="[display:flex] [align-items:center] [gap:8px] [padding:8px] [border-radius:var(--r-md)] [border:1px_solid_var(--border)] [background:var(--surface-1)]"
    >
      <Button
        type="button"
        data-team-open
        onClick={onOpen}
        title={`Open ${name}`}
        className="[flex:1] [text-align:left] [background:none] [border:none] [padding:0] [cursor:pointer] [font-size:var(--fs-base)] [font-weight:600] [color:var(--text-1)] [font-family:var(--sans)]"
        variant="unstyled"
      >
        {name}
      </Button>
      <span
        data-team-count=""
        className="[font-size:var(--fs-xs)] [color:var(--text-2)] !font-mono"
      >
        {note !== null ? (
          <span data-team-kept="">{note}</span>
        ) : (
          membersLine(answer?.member_count ?? null)
        )}
      </span>
      {admin && (
        <Button
          type="button"
          variant="ghost"
          size={armed ? 'sm' : 'icon-sm'}
          disabled={last || checking}
          aria-busy={checking || undefined}
          style={{ opacity: last ? 0.35 : 1, color: armed ? 'var(--danger)' : undefined }}
          aria-label={last ? lastLine : armed ? 'Click again to delete this team' : 'Delete team'}
          title={
            last
              ? lastLine
              : checking
                ? REMOVAL_CHECKING
                : armed
                  ? 'Click again to delete this team'
                  : 'Delete team'
          }
          data-team-delete
          onClick={() => {
            if (last) return
            onDelete(
              name,
              focusAround(
                'data-team-row',
                id,
                (row) =>
                  row.querySelector<HTMLElement>('[data-team-delete]:not(:disabled)') ??
                  row.querySelector<HTMLElement>('[data-team-open]'),
              ),
            )
          }}
        >
          <Icon name="trash" size={16} />
          {armed && 'Delete?'}
        </Button>
      )}
    </div>
  )
}
