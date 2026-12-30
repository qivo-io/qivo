/* What the Deleted items page says about what the server answers, kept out
   of the page so it stays pure: the lines of a page in the server's order,
   the subtitle from each seat's role, the notes and end lines, the row
   texts (the deleter line, the suffix after a title, the sentence of a row
   that cannot be restored), how a long run of one person's deletes folds
   within a page, the Restore window's texts and plan, and the sentences of
   a restore or Delete now as the store runs it (store/planner.ts
   runDeletedItems). Nothing here sorts, filters or counts entries; types
   come from deletedItems.page, roles, people, purgeSummary and item, so
   the page follows the server's projection
   (convex/model/deletedItemsPage.ts, deletedItemsRows.ts and
   deletedItemsChoices.ts). It imports nothing from the store. */

import type { FunctionReturnType } from 'convex/server'
import { currentLocale, messages } from '@/i18n/text'
import type { api } from '../../convex/_generated/api'
import { roundsOf } from './batchRunner'
import { dayInSentence, stretch, timeSpan } from './deletedTime'

const t = messages('projectSettings')
const planner = messages('planner')
const number = (n: number) => n.toLocaleString(currentLocale())

/** One page of Deleted items (deletedItems.page). */
export type DeletedPage = FunctionReturnType<typeof api.deletedItems.page>
/** One entry of a page: an item, or a task the search or the assignee
    filter found inside one. */
export type DeletedEntry = DeletedPage['entries'][number]
/** The task an entry found, where its item's row does not show it. */
export type DeletedHit = NonNullable<DeletedEntry['task']>
/** One item's row, as a page's `items` and deletedItems.item give it. */
export type DeletedRow = DeletedPage['items'][number]
export type Deleter = DeletedRow['deleter']
type BlockDetail = NonNullable<DeletedRow['blocked']>
/** One seat's role in Deleted items (deletedItems.roles). */
export type DeletedRole = FunctionReturnType<typeof api.deletedItems.roles>[number]
/** The people of one of Deleted items' two filters (deletedItems.people). */
export type DeletedPeople = FunctionReturnType<typeof api.deletedItems.people>
export type DeletedPerson = Extract<DeletedPeople, { state: 'ready' }>['rows'][number]
/** What Delete now deletes with a project item (deletedItems.purgeSummary). */
export type PurgeSummary = NonNullable<FunctionReturnType<typeof api.deletedItems.purgeSummary>>
/** Why the server refused to restore one item. */
export type RestoreRefusal = FunctionReturnType<
  typeof api.deletedItems.restore
>['refused'][number]['reason']
/** Why the server refused to delete one item for good. */
export type PurgeRefusal = FunctionReturnType<
  typeof api.deletedItems.purge
>['refused'][number]['reason']

/** The most entries one page holds, the server's DELETED_PAGE.rows, which
    src/lib/deletedItems.test.ts pins. A page with fewer and a cursor
    stopped early. */
export const PAGE_ROWS = 25

/** The most items one selection holds, kept across the pages of one list:
    the open and Done tasks of one project with all its sub-projects at the
    design size, 40 calls of 25. A mutable object, so tests can lower it. */
export const SELECT_MOST = { items: 1_000 }

/** One line of the list: an item, or a task an entry found inside an item
    (`hit`), a task of a project item or a subtask of a task item, which
    acts on that item. */
export type Line =
  | { kind: 'item'; row: DeletedRow }
  | { kind: 'hit'; hit: DeletedHit; item: DeletedRow }

/** The item a line acts on. */
export const lineItem = (line: Line): DeletedRow => (line.kind === 'item' ? line.row : line.item)

/** Whether `row`, waiting for the deleted project it was in, goes in the
    same restore as that project item. A task item waits for its project
    only on an admin's row without its title, as nobody can read a task
    whose project is in Deleted items. It goes only when the server says
    that project item gives them Edit on the task's project once it is
    back (`blocked.with_project`), as the project item's right says nothing
    of the task's. Without it the task stays in Deleted items until they
    can edit its project. */
export const restoresWithProject = (row: DeletedRow): boolean =>
  row.kind !== 'task' || row.blocked?.with_project === true

/** The key of a line, which also names it for focus. */
export const lineKey = (line: Line): string =>
  line.kind === 'item' ? line.row.id : `${line.item.id}:${line.hit.key}`

/** The lines of `page` in the server's order. An entry without a task is
    its item's line, one with a task a hit line. An entry whose item the
    page's `items` lacks is left out, never shown without its row. */
export function linesOf(
  page: { entries: readonly DeletedEntry[]; items: readonly DeletedRow[] } | null,
): Line[] {
  if (page === null) return []
  const rows = new Map(page.items.map((row) => [row.id, row]))
  return page.entries.flatMap((entry): Line[] => {
    const row = rows.get(entry.item_id)
    if (row === undefined) return []
    return entry.task === undefined
      ? [{ kind: 'item', row }]
      : [{ kind: 'hit', hit: entry.task, item: row }]
  })
}

const countKeys = {
  task: 'taskCount',
  item: 'itemCount',
  project: 'projectCount',
  'sub-project': 'subProjectCount',
  subtask: 'subtaskCount',
} as const

export function plural(count: number, noun: keyof typeof countKeys): string {
  return t(countKeys[noun], { count })
}

/** "A", "A and B", "A, B and C". */
export function andList(parts: string[]): string {
  if (parts.length < 2) return parts[0] ?? ''
  const locale = currentLocale()
  return new Intl.ListFormat(locale === 'en' ? 'en-GB' : locale).format(parts)
}

/* ------------------------------------------------- what the page says */

/**
 * The page's subtitle for the roles of the seats it reads, one seat's, or
 * with a scope its organization's, or for several seats of different roles
 * one sentence for all. Empty while no role is known.
 */
export function subtitleOf(roles: readonly Pick<DeletedRole, 'role'>[]): string {
  const has = new Set(roles.map((r) => r.role))
  if (has.size === 0) return ''
  if (has.size === 1) {
    if (has.has('admin')) return t('adminSubtitle')
    if (has.has('lead')) return t('leadSubtitle')
    return t('memberSubtitle')
  }
  if (!has.has('admin')) return t('leadSubtitle')
  const what = has.has('lead') ? t('adminLeadSubtitle') : t('adminMemberSubtitle')
  return `${what} ${t('adminStorage')}`
}

/** The notes above a page, from its answer: a page without a scope,
    entries a stopped read may have missed and the standing note of every
    search. Each one only where the answer says it. */
export function notesOf(
  page: Pick<DeletedPage, 'entries' | 'scope_needed' | 'missing'> | null,
  searching: boolean,
): { key: string; text: string }[] {
  if (page === null) return []
  const notes: { key: string; text: string }[] = []
  if (page.scope_needed && (page.entries.length > 0 || searching))
    notes.push({ key: 'scope', text: t('chooseForDeleted') })
  if (page.missing === 'reads' && page.entries.length > 0)
    notes.push({
      key: 'reads',
      text: t('partialDeletedPage'),
    })
  if (page.missing === 'matches') notes.push({ key: 'matches', text: t('missingMatches') })
  return notes
}

/** The line of a page whose answer holds no rows to show: a scope too wide
    to list, without Retry, or a part Qivo could not check, with it. */
export function heldOf(page: Pick<DeletedPage, 'too_wide'> | null): {
  line: string
  retry: boolean
} {
  if (page?.too_wide)
    return {
      line: t('tooWide'),
      retry: false,
    }
  return { line: t('heldDeleted'), retry: true }
}

/** Whether an answer has no rows to show (usePagedPages `batch` null): a
    scope too wide to list, or a first part whose sources Qivo could not
    open, which answers no entry, no cursor and missing reads. */
export const heldAnswer = (
  page: Pick<DeletedPage, 'entries' | 'next_cursor' | 'too_wide' | 'missing'>,
): boolean =>
  page.too_wide === true ||
  (page.entries.length === 0 && page.next_cursor === null && page.missing === 'reads')

/** What Delete now says of the items deleted from a project earlier, from
    its count (deletedItems.purgeSummary): undefined while counting, null
    or 'failed' when it could not count. `ready` says Delete for good may
    be pressed. */
export function alongText(summary: PurgeSummary | null | undefined | 'failed'): {
  text: string
  ready: boolean
} {
  if (summary === undefined) return { text: t('countingEarlier'), ready: false }
  if (summary === null || summary === 'failed')
    return {
      text: t('earlierFailed'),
      ready: true,
    }
  if (summary.exact)
    return {
      text: summary.along === 0 ? '' : t('deleteEarlierCount', { count: summary.along }),
      ready: true,
    }
  return {
    text: summary.along === 0 ? t('deleteEarlier') : t('deleteAtLeast', { count: summary.along }),
    ready: true,
  }
}

const CREDENTIALS = {
  agent_keys: { noun: 'agentKey', via: 'viaAgent' },
  mcp_tokens: { noun: 'personalToken', via: 'viaToken' },
  oauth_connections: { noun: 'connectedApp', via: 'viaConnection' },
} as const

/** "You", the deleter's name, or "Someone" once their profile is gone. */
export function deleterName(deleter: Deleter): string {
  if (deleter.you) return t('you')
  return deleter.name ?? t('someone')
}

function deleterInSentence(deleter: Deleter): string {
  return deleter.you ? t('youLower') : (deleter.name ?? t('someoneLower'))
}

/**
 * How the deleter reached Qivo, after their name, for a delete over REST or
 * MCP: " via Cursor, personal token" on a row, " via Cursor (personal token)"
 * in a sentence, " via Cursor" where the kind is said elsewhere. A name the
 * viewer may not see reads " via a personal token" in every form. Empty for
 * a delete in the app.
 */
export function viaText(deleter: Deleter, form: 'row' | 'sentence' | 'short'): string {
  if (deleter.kind === 'app') return ''
  const credential = CREDENTIALS[deleter.kind]
  const name = deleter.credential_name
  if (name === undefined) return t(credential.via)
  if (form === 'short') return t('viaNamed', { name })
  const noun = t(credential.noun)
  return form === 'row' ? t('viaRow', { name, noun }) : t('viaSentence', { name, noun })
}

/** Whether a project item is a sub-project. Its path names the parent. */
const isSubProject = (row: DeletedRow): boolean => row.kind === 'project' && row.path.length > 0

/** What a row says a project item holds, after "project" or after its name:
    "with 2 sub-projects and 48 tasks", "and its 12 tasks" for a
    sub-project, or nothing for an empty one. */
function projectHolds(row: DeletedRow): string {
  const { tasks, sub_projects } = row.counts
  if (isSubProject(row))
    return tasks === 0 ? '' : tasks === 1 ? t('andItsTask') : t('andItsTasks', { count: tasks })
  const parts = [
    sub_projects > 0 ? plural(sub_projects, 'sub-project') : '',
    tasks > 0 ? plural(tasks, 'task') : '',
  ].filter(Boolean)
  return parts.length ? t('withContents', { contents: andList(parts) }) : ''
}

/** The text after a row's title: "and 2 subtasks" for a task with subtasks,
    what a project holds for a project. */
export function itemSuffix(row: DeletedRow): string {
  if (row.kind === 'task')
    return row.counts.subtasks > 0 ? t('andSubtasks', { count: row.counts.subtasks }) : ''
  return projectHolds(row)
}

/** The second line's place: "Luma Sensor › Firmware" for a task, "Sub-project
    in Website" for a sub-project, nothing for a top-level project. */
export function placeText(row: DeletedRow): string {
  if (row.kind === 'project') return isSubProject(row) ? t('childIn', { name: row.path[0] }) : ''
  return row.path.filter(Boolean).join(' › ')
}

/** A row or window's name for an item: a task's key, a project's name. */
export const itemName = (row: DeletedRow): string => (row.kind === 'task' ? row.key : row.title)

/**
 * The sentence of a ready row its viewer cannot restore (design 5.3).
 * `holder` names the deleted project that a project_deleted or
 * parent_deleted item waits for, when the list holds it. Null for
 * no_access.
 */
export function blockedText(blocked: BlockDetail, holder?: string): string | null {
  const project = blocked.project ?? t('itsProject')
  switch (blocked.reason) {
    case 'view_only':
      return blocked.lead
        ? t('askLead', { project, lead: blocked.lead })
        : t('askEditor', { project })
    case 'not_lead':
      // the server names no lead when none passes today's lead rule
      return blocked.lead
        ? t('ownLeadRestore', { project: blocked.project ?? t('thisProject'), lead: blocked.lead })
        : t('noLeadRestore', { project: blocked.project ?? t('thisProject') })
    case 'project_archived':
    case 'parent_archived':
      return t('restoreArchivedFirst', { project })
    case 'project_deleted':
    case 'parent_deleted':
      return holder ? t('namedAlsoDeleted', { name: holder }) : t('alsoDeleted')
    case 'no_access':
      return null
    default:
      return refusalText(blocked.reason)
  }
}

/** Why one item was not restored or deleted for good, when the row itself
    does not say it (the server answered with a reason the list had not
    shown yet). */
export function refusalText(reason: RestoreRefusal | PurgeRefusal | 'not_found'): string {
  switch (reason) {
    case 'read_only':
      return t('readOnly')
    case 'view_only':
      return t('onlyView')
    case 'not_lead':
      return t('restorePermission')
    case 'project_archived':
      return t('projectFirst')
    case 'parent_archived':
      return t('parentFirst')
    case 'project_deleted':
    case 'parent_deleted':
      return t('alsoDeleted')
    case 'no_access':
      return t('noAccess')
    case 'conflict':
      return t('keyUsed')
    case 'moving':
      return t('stillMoving')
    case 'restoring':
      return t('beingRestored')
    case 'stuck':
      return t('moveStuck')
    case 'purging':
    case 'not_found':
      return t('gone')
  }
}

/** The line of a row whose background steps still run, or null when ready. */
export function stateText(state: DeletedRow['state']): string | null {
  if (state === 'moving') return t('moving')
  if (state === 'restoring') return t('restoring')
  if (state === 'stuck') return t('moveStuck')
  return null
}

/** The entries a kind control choice asks for. */
export type KindFilter = 'all' | 'task' | 'project'

/* -------------------------------------------------------------- folding */

/** A run folds when it holds this many task rows or more, shows `shown` of
    them, and holds rows at most `gapMs` apart. */
export const FOLD = { min: 11, shown: 7, gapMs: 10 * 60_000 }

/** What the list draws: a line, the fold line of a run that hides its rest,
    or the Show fewer line after an open run. A page folds its own lines
    only, so a fold never hides rows of another page. */
export type Piece =
  | { kind: 'line'; line: Line }
  | { kind: 'fold'; key: string; run: DeletedRow[]; hidden: DeletedRow[] }
  | { kind: 'fewer'; key: string; run: DeletedRow[] }

const isTaskItem = (line: Line): line is { kind: 'item'; row: DeletedRow } =>
  line.kind === 'item' && line.row.kind === 'task'
const at = (row: DeletedRow) => new Date(row.deleted_at).getTime()

/** The key that keeps a run open across live updates: its `who` and its
    oldest item. */
const runKey = (run: DeletedRow[]): string =>
  `${run[0]?.deleter.who ?? ''}|${run[run.length - 1]?.id ?? ''}`

/**
 * The list with long runs folded. A run is FOLD.min or more consecutive task
 * rows with the same `who`, each within FOLD.gapMs of the next. A project row
 * or a hit line ends a run. A closed run shows its first FOLD.shown rows
 * and a fold line; a run in `open` shows every row and a Show fewer line.
 */
export function fold(lines: Line[], open: ReadonlySet<string>): Piece[] {
  const pieces: Piece[] = []
  let i = 0
  while (i < lines.length) {
    const first = lines[i]
    if (!isTaskItem(first)) {
      pieces.push({ kind: 'line', line: first })
      i++
      continue
    }
    const run = [first.row]
    let j = i + 1
    for (; j < lines.length; j++) {
      const next = lines[j]
      if (!isTaskItem(next)) break
      const previous = run[run.length - 1]
      if (next.row.deleter.who !== first.row.deleter.who) break
      if (at(previous) - at(next.row) > FOLD.gapMs) break
      run.push(next.row)
    }
    if (run.length < FOLD.min) {
      for (const row of run) pieces.push({ kind: 'line', line: { kind: 'item', row } })
    } else {
      const key = runKey(run)
      const shown = open.has(key) ? run : run.slice(0, FOLD.shown)
      for (const row of shown) pieces.push({ kind: 'line', line: { kind: 'item', row } })
      pieces.push(
        open.has(key)
          ? { kind: 'fewer', key, run }
          : { kind: 'fold', key, run, hidden: run.slice(FOLD.shown) },
      )
    }
    i = j
  }
  return pieces
}

/** The fold line: "and 179 more tasks Daniel Berg deleted via Cursor, today
    14:02 to 14:08". */
export function foldText(hidden: DeletedRow[], now: Date): string {
  const deleter = hidden[0]?.deleter
  if (!deleter) return ''
  const times = hidden.map((row) => new Date(row.deleted_at))
  const span = stretch(times[times.length - 1], times[0], now)
  return t('folded', {
    count: hidden.length,
    who: deleterInSentence(deleter),
    via: viaText(deleter, 'short'),
    span,
  })
}

/* ------------------------------------------------------- bulk restoring */

/**
 * The first sentence of the bulk restore window when one person deleted
 * every item the same way on the same day: "Daniel Berg deleted them via
 * Cursor (personal token) today, 14:02 to 14:09." Null otherwise.
 */
export function deleterSentence(rows: readonly DeletedRow[], now: Date): string | null {
  const first = rows[0]
  if (!first) return null
  const times = rows.map((row) => new Date(row.deleted_at))
  const day = dayInSentence(times[0], now)
  if (
    rows.some(
      (row, i) => row.deleter.who !== first.deleter.who || dayInSentence(times[i], now) !== day,
    )
  )
    return null
  const earliest = new Date(Math.min(...times.map((t) => t.getTime())))
  const latest = new Date(Math.max(...times.map((t) => t.getTime())))
  return t(rows.length === 1 ? 'deletedOne' : 'deletedSeveral', {
    who: deleterName(first.deleter),
    via: viaText(first.deleter, 'sentence'),
    day,
    span: timeSpan(earliest, latest),
  })
}

/** One line of the bulk restore window's list, a place items go back to. */
type Destination = { key: string; kind: 'task' | 'project'; name: string; count: string }

/**
 * Where restored items go, for the bulk restore window: each project item on
 * its own line ("Field trial Q3", "project with 2 sub-projects and 48
 * tasks"), then the task items grouped by the project they go back to, most
 * first ("Luma Sensor › Firmware", "74 tasks" or "3 tasks and 2 subtasks").
 */
export function destinations(rows: readonly DeletedRow[]): Destination[] {
  const projects: Destination[] = rows
    .filter((row) => row.kind === 'project')
    .map((row) => {
      const sub = isSubProject(row)
      const { tasks } = row.counts
      const holds = sub
        ? tasks > 0
          ? t('withContents', { contents: plural(tasks, 'task') })
          : ''
        : projectHolds(row)
      const noun = sub ? t('childNoun') : t('projectNoun')
      return {
        key: row.id,
        kind: 'project',
        name: sub ? `${row.path[0]} › ${row.title}` : row.title,
        count: holds ? t('destination', { noun, holds }) : noun,
      }
    })
  const groups = new Map<string, { name: string; tasks: number; subtasks: number }>()
  for (const row of rows) {
    if (row.kind !== 'task') continue
    const name = placeText(row)
    const key = `${row.org_id}|${name}`
    const group = groups.get(key) ?? { name, tasks: 0, subtasks: 0 }
    group.tasks++
    group.subtasks += row.counts.subtasks
    groups.set(key, group)
  }
  const tasks: Destination[] = [...groups.entries()]
    .sort(([, a], [, b]) => b.tasks - a.tasks || a.name.localeCompare(b.name))
    .map(([key, group]) => ({
      key,
      kind: 'task',
      name: group.name,
      count: group.subtasks
        ? t('familyCount', {
            tasks: plural(group.tasks, 'task'),
            subtasks: plural(group.subtasks, 'subtask'),
          })
        : plural(group.tasks, 'task'),
    }))
  return [...projects, ...tasks]
}

/* ------------------------------------------------- restoring in steps */

/** What one restore or Delete now did over every call it took (P.restoreDeletedItems,
    P.purgeDeletedItems): the ids the server restored or deleted for good, the
    ids it refused with their reason, the ids it deferred until a project item
    of the same call is back, and the ids of calls it refused whole, with the
    sentence to show for them. `stepping` are the restored ids that go on in
    steps; a purge has none. `unsent` are the ids a stop left unsent, and
    the deferred ids past the watches one action keeps (DEFERRED_MOST);
    `unknown` the ids of a call in flight when a fault ended the action,
    whose answer nobody heard. `paused` says the pause refused the action
    before it sent anything or stopped one of its lanes, so the ids it
    left are worth sending again once edits resume. */
export type DeletedItemsOutcome<Reason> = {
  done: string[]
  stepping: string[]
  refused: { id: string; reason: Reason }[]
  deferred: string[]
  failed: string[]
  unsent: string[]
  unknown: string[]
  error: string | null
  paused: boolean
}

/** An item a restore or Delete now sends, as the page knows it. Only `id`
    and `org_id` are sent; `kind` and `path` order a call (planOf), and
    `key` and `title` name the item in a sentence. */
export type DeletedTarget = {
  id: string
  org_id: string
  org_name?: string
  kind?: DeletedRow['kind']
  path?: readonly string[]
  key?: string
  title?: string
  archived?: boolean
}

/** The most deferred items one action watches until they can be sent
    again; the rest count as not sent. One call defers at most this many. */
export const DEFERRED_MOST = 25

/** One organization's calls of an action, each at most the call's limit
    of ids, in the order they go. */
export type DeletedLane = Readonly<{ org_id: string; calls: readonly (readonly string[])[] }>

/** How an action runs, one lane an organization, every id once, and
    whether it takes more than one round of the shared runner
    (lib/batchRunner.ts roundsOf), which asks the person to keep Qivo open
    before it starts. */
type DeletedPlan = Readonly<{ lanes: readonly DeletedLane[]; total: number; long: boolean }>

/** The tier an item goes in within its organization's calls: project items
    of top-level projects, of sub-projects, then task items, as the server
    orders one call (convex/model/deletedItems.ts restoreItems). */
const tierOf = (row: DeletedTarget) =>
  row.kind === 'project' ? ((row.path?.length ?? 0) === 0 ? 0 : 1) : 2

/**
 * The plan of a restore or Delete now of `rows` in calls of at most `max`
 * ids (LIMITS.restoreBatch or LIMITS.purgeBatch): each id once, grouped by
 * organization in the order the rows first name it, each organization's
 * items in the server's tiers and in their order within a tier, so a
 * project item goes in a call no later than the items that wait for it.
 * The Restore window and the store take the same plan, so the window's
 * keep-open paragraph and the store's progress agree.
 */
export function planOf(rows: readonly DeletedTarget[], max: number): DeletedPlan {
  const byOrg = new Map<string, DeletedTarget[]>()
  const seen = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    const list = byOrg.get(row.org_id) ?? []
    list.push(row)
    byOrg.set(row.org_id, list)
  }
  const lanes = [...byOrg].map(([org_id, list]) => {
    const ids = [...list].sort((a, b) => tierOf(a) - tierOf(b)).map((row) => row.id)
    const calls: string[][] = []
    for (let at = 0; at < ids.length; at += max) calls.push(ids.slice(at, at + max))
    return { org_id, calls }
  })
  return {
    lanes,
    total: seen.size,
    long: roundsOf(lanes.map((lane) => lane.calls.length)) > 1,
  }
}

/** An organization a stop ended, with what was done there: the items its
    answers confirmed, those refused (one by one or with their call), those
    never sent, and the refusal's sentence, the pause's when `paused`. */
export type DeletedStop = Readonly<{
  org_id: string
  org_name: string
  total: number
  done: number
  refused: number
  unsent: number
  reason: string
  paused: boolean
}>

/** A restore or Delete now as the store runs it (P.deletedAction). It lives
    in the store, not on the page, so leaving Deleted items loses nothing
    while it runs. `noun` names what it acts on ("180 tasks"); `done` and
    `refused` count what the answers confirmed; `lanes` are its
    organizations and `lanesDone` those that finished; `pending` the ids no
    answer has spoken for yet. `finished` says every lane finished;
    `stopped` that a refusal, the pause or a fault stopped one. */
export type DeletedAction = Readonly<{
  kind: 'restore' | 'purge'
  state: 'running' | 'finished' | 'stopped'
  long: boolean
  noun: string | (() => string)
  total: number
  done: number
  refused: number
  lanes: number
  lanesDone: number
  pending: readonly string[]
  stops: readonly DeletedStop[]
}>

/** Whether `action` still runs, so no other restore or Delete now starts. */
export const deletedBusy = (action: DeletedAction | null): boolean => action?.state === 'running'

/** What a group of items is called: tasks, projects, or items when the
    kinds mix or are not known. */
export function itemsNounFor(rows: readonly DeletedTarget[], total = rows.length) {
  const kind = rows[0]?.kind
  const noun = kind && rows.every((row) => row.kind === kind) ? kind : 'item'
  return (count = total) => plural(count, noun)
}

export function itemsNoun(rows: readonly DeletedTarget[], n = rows.length): string {
  return itemsNounFor(rows)(n)
}

function knownName(row: DeletedTarget | undefined) {
  if (row?.kind === 'task' && row.key) return row.key
  if (row?.title) return `“${row.title}”`
  return row?.key || undefined
}

export function targetName(row: DeletedTarget | undefined): string {
  return knownName(row) ?? t('unknownItem')
}

/** The names of `rows` in a sentence: "QN-12", "QN-12 and QN-13",
    "QN-12, QN-13 and 4 more". */
function namesOf(rows: readonly (DeletedTarget | undefined)[], most = 3) {
  const more = rows.length > most ? rows.length - most + 1 : 0
  const labels = rows.slice(0, rows.length - more).map(knownName)
  return () => {
    const names = labels.map((name) => name ?? t('unknownItem'))
    if (more) names.push(t('andMore', { count: more }))
    return andList(names)
  }
}

/** The progress line while `action` runs: "Restoring 180 tasks, 75 done",
    with ", 1 of 2 organizations finished" when it runs in several. */
export function progressText(action: DeletedAction): string {
  const items = typeof action.noun === 'function' ? action.noun() : action.noun
  const line = t(action.kind === 'restore' ? 'progressRestore' : 'progressPurge', {
    items,
    done: number(action.done),
  })
  return action.lanes > 1
    ? t('progressOrgs', { line, done: number(action.lanesDone), total: number(action.lanes) })
    : line
}

const follows = (count: number, name?: string) =>
  name === undefined
    ? t('followCount', { count })
    : t(count === 1 ? 'followOne' : 'followSeveral', { name })

const background = (count: number) => t('background', { count })

function notSent(rows: readonly (DeletedTarget | undefined)[]) {
  const key = rows.length === 1 ? 'unsentOne' : 'unsentSeveral'
  const names = namesOf(rows)
  return () => t(key, { name: names() })
}

/** What a whole action did, for its end toast (endNotice). */
type DeletedTally = {
  kind: 'restore' | 'purge'
  /** what the person asked for */
  asked: readonly DeletedTarget[]
  done: number
  stepping: number
  refused: number
  /** deferred items the store watches */
  following: number
  /** items never sent, the deferred past DEFERRED_MOST among them */
  unsent: readonly (DeletedTarget | undefined)[]
}

/**
 * The toast at the end of an action of more than one round that no stop
 * ended, whether or not the page shows: "Restored 180 tasks.", with " 3
 * of them finish restoring in the background." for items that go on in
 * steps, the deferred items as following, never as restored, and the
 * refused and unsent ones counted apart, which makes it an error that
 * stays.
 */
export function endNotice(tally: DeletedTally) {
  const { kind, asked, done, stepping, following, refused, unsent } = tally
  const all = done === asked.length
  const noun = itemsNounFor(asked)
  const left = unsent.length > 0 ? notSent(unsent) : null
  const getText = () => {
    const items = noun()
    const what = all
      ? t(kind === 'restore' ? 'restored' : 'purged', { name: items })
      : t(kind === 'restore' ? 'restoredSome' : 'purgedSome', { done: number(done), items })
    const parts = [what]
    if (stepping > 0) parts.push(background(stepping))
    if (following > 0) parts.push(follows(following))
    if (refused > 0)
      parts.push(t(kind === 'restore' ? 'restoreFailures' : 'purgeFailures', { count: refused }))
    if (left) parts.push(left())
    return parts.join(' ')
  }
  return { getText, tone: refused > 0 || left ? 'error' : 'success' } as const
}

/** "25 couldn't be restored and 55 were not sent." for a stop. */
function leftText(kind: 'restore' | 'purge', refused: number, unsent: number): string {
  const parts = [
    refused > 0
      ? t(kind === 'restore' ? 'restoreRefusals' : 'purgeRefusals', { count: refused })
      : '',
    unsent > 0 ? t('unsent', { count: unsent }) : '',
  ].filter(Boolean)
  return parts.length === 0 ? '' : t('left', { summary: andList(parts) })
}

/**
 * The sticky toast of an organization a refusal stopped: what was done
 * there out of its items, what was refused and what was never sent, then
 * the refusal's sentence. "Restoring stopped after 100 of 180 tasks in
 * Northstar Labs. 25 couldn't be restored and 55 were not sent. They stay
 * in Deleted items. Restoring is paused while the organization is
 * read-only."
 */
export function stopText(
  kind: 'restore' | 'purge',
  stop: DeletedStop,
  noun: (n: number) => string,
): string {
  const org = stop.org_name
  const what =
    stop.done === 0
      ? t(kind === 'restore' ? 'restoreStoppedOrg' : 'purgeStoppedOrg', { org })
      : t(kind === 'restore' ? 'restoreStoppedAfterOrg' : 'purgeStoppedAfterOrg', {
          done: number(stop.done),
          items: noun(stop.total),
          org,
        })
  return `${what}${leftText(kind, stop.refused, stop.unsent)} ${stop.reason}`
}

/** What one organization's lane of an action did, as its answers
    confirmed: the items done, those of them that go on in the background
    (`stepping`) and the deferred ones the store watches (`following`),
    those refused, one by one or with their call, and those never sent. */
export type DeletedLaneTally = Readonly<{
  org_name: string | undefined
  done: number
  stepping: number
  following: number
  refused: number
  unsent: number
}>

/**
 * The one toast of the pause, which stops every organization. `lanes`
 * holds every organization of the action, whether it finished, a refusal
 * stopped it or the pause did. The toast names the organizations where
 * something was done and how much, then counts apart what goes on in the
 * background or follows, what was refused and what was never sent, and
 * ends with the pause's sentence `reason`. A refused organization's lane
 * leaves out the refusals and unsent calls that its own toast counts
 * (stopText).
 * "Restoring stopped after 100 tasks in Northstar Labs and 25 in Partner
 * Co. 55 were not sent. They stay in Deleted items. Qivo is offline."
 */
export function pauseText(
  kind: 'restore' | 'purge',
  lanes: readonly DeletedLaneTally[],
  noun: (n: number) => string,
  reason: string,
): string {
  const worked = lanes.filter((lane) => lane.done > 0)
  const what =
    worked.length === 0
      ? t(kind === 'restore' ? 'restoreStopped' : 'purgeStopped')
      : t(kind === 'restore' ? 'restoreStoppedAfter' : 'purgeStoppedAfter', {
          summary: andList(
            worked.map((lane, i) =>
              t('doneInOrg', {
                done: i === 0 ? noun(lane.done) : number(lane.done),
                org: lane.org_name ?? planner('organization'),
              }),
            ),
          ),
        })
  const sum = (count: (lane: DeletedLaneTally) => number) =>
    lanes.reduce((n, lane) => n + count(lane), 0)
  const parts = [what]
  const stepping = sum((lane) => lane.stepping)
  if (stepping > 0) parts.push(background(stepping))
  const following = sum((lane) => lane.following)
  if (following > 0) parts.push(follows(following))
  const left = leftText(
    kind,
    sum((lane) => lane.refused),
    sum((lane) => lane.unsent),
  )
  return `${parts.join(' ')}${left} ${reason}`.trim()
}

/** The toast of an action a fault in Qivo ended. */
export const faultText = (kind: 'restore' | 'purge'): string =>
  t(kind === 'restore' ? 'restoreFault' : 'purgeFault')

/**
 * The toast after a restore of one round, which the page shows, since such
 * an action never toasts from the store: one item by name, many by count,
 * and a partial failure as an error that counts what failed. A deferred
 * item follows, never counted as restored; `name` stands for the one
 * asked item's own name. Null when nothing is left to say.
 */
export function restoreToast(
  asked: readonly DeletedTarget[],
  outcome: DeletedItemsOutcome<RestoreRefusal>,
  name?: string,
  others: readonly DeletedTarget[] = [],
): { text: string; tone?: 'error' } {
  const done = new Set(outcome.done)
  const back = asked.filter((row) => done.has(row.id))
  const known = new Map([...asked, ...others].map((row) => [row.id, row]))
  const following = outcome.deferred.map((id) => known.get(id) ?? { id, org_id: '' })
  const unsent = outcome.unsent.map((id) => known.get(id) ?? { id, org_id: '' })
  const tail = [
    following.length > 0 ? follows(following.length, namesOf(following)()) : '',
    unsent.length > 0 ? notSent(unsent)() : '',
  ]
    .filter(Boolean)
    .join(' ')
  const withTail = (text: string) => (tail ? `${text} ${tail}` : text)
  // the items asked for and deferred themselves, which follow
  const waiting = new Set(outcome.deferred)
  const missed = asked.filter((row) => !done.has(row.id) && !waiting.has(row.id))
  if (missed.length === 0) {
    if (back.length === 0) return { text: tail }
    if (back.length !== 1) return { text: withTail(t('restored', { name: itemsNoun(back) })) }
    const [row] = back
    // an item too large for one call goes on in steps, as the server says
    const stepping = outcome.stepping.includes(row.id)
    const label = name ?? targetName(row)
    if (stepping) return { text: withTail(t('restoringNamed', { name: label })) }
    const key =
      name === undefined && row.archived === true
        ? row.kind === 'task'
          ? 'restoredArchivedTask'
          : 'restoredArchivedProject'
        : 'restored'
    return { text: withTail(t(key, { name: label })) }
  }
  if (asked.length === 1) {
    const [row] = asked
    const reason = outcome.refused.find((r) => r.id === row.id)?.reason
    const label = name ?? targetName(row)
    return {
      text: reason
        ? t('restoreRefused', { name: label, reason: refusalText(reason) })
        : (outcome.error ?? t('restoreFailed', { name: label })),
      tone: 'error',
    }
  }
  if (back.length === 0 && outcome.deferred.length === 0)
    return { text: outcome.error ?? t('restoreFailed', { name: itemsNoun(asked) }), tone: 'error' }
  return {
    text: withTail(
      `${t('restoredSome', { done: number(back.length), items: itemsNoun(asked) })} ${t('restoreFailures', { count: missed.length })}`,
    ),
    tone: 'error',
  }
}
