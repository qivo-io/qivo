/* One page of the active tasks REST GET /v1/tasks and MCP list_tasks list,
 * read from a cursor within a budget (listActiveIssuesCore). The archived
 * lists page with lib/archivedTasks.ts instead.
 *
 * A list covers the projects the caller can read: those a named project
 * covers (lib/core.ts taskListScope), else every readable project that is
 * not archived, top-level projects included, since a task older code stored
 * on one stays listed. Every caller's page, an organization admin's
 * included, reads only those projects, each one's active tasks in the
 * documented order (issues by_project_archived_created, created_at and then
 * number), or with a person filter that person's alone (projectTasks),
 * merged side by side. So where a page stops and whether more follows never
 * depend on a task of a project the caller cannot read.
 * Since the admin access split an admin's readable projects are those
 * their own leads, grants and team shares reach, as anyone's.
 *
 * The group and parent reads of the page's rows (lib/machineSubtree.ts)
 * read a row's subtasks and parent in its own sub-project, which the
 * caller reads, so they follow no hidden data. Before the page the list
 * reads the organization's projects and the caller's access to them
 * (lib/core.ts loadCatalogue and accessFlags), its roster, and for a
 * search up to ARCHIVE_LABELS.scan of its labels, which hidden projects'
 * rows fill too, but the page's budget counts from its own start, and a
 * request without room for the whole budget is refused
 * (TASK_LIST_UNREADABLE) rather than answered with a shorter page. */

import type { IndexRange } from 'convex/server'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { latestComment } from '../model/comments'
import { descriptionAndRows } from '../model/descriptions'
import { accessOf } from './access'
import { labelOrder, type ReadCeiling, roomOf, scannedLabels, searchFields } from './archivedTasks'
import {
  type ActiveListOpts,
  type Caller,
  issueOut,
  type ListView,
  type McpListRow,
  type McpListView,
  type RestIssueJson,
  taskListPeople,
} from './core'
import { byId } from './db'
import { badRequest } from './functions'
import { limitedText } from './limitRules'
import { LIMITS, MIB } from './limits'
import { CURSOR_REFUSAL, filtersKey, listCursorText, openListCursor } from './listCursor'
import { delayClock, pageForecaster } from './machineDelay'
import { type ReadTally, readTally, subtreeReads, totalsOf } from './machineSubtree'
import { taskOwnerId } from './review'
import { allWordsMatcher, searchPieces, taskSearchText } from './search'
import { STATUS_NAMES } from './taskRefs'
import { ownerSettled, ROW_BYTES } from './viewReads'

/** What one page of an active task list may read, counted from the page's
 * start with Convex's own transaction metrics, and within the request's
 * limits less ACTIVE_RESERVE. The rows may read all of it but `delays`,
 * the share their delays read once the rows are fixed
 * (lib/machineDelay.ts pageForecaster). A page also stops after looking at
 * `tasks` tasks, and opens at most `opening` ranges at once. A
 * call whose request has no room for the whole budget, past the design
 * size only, is refused with TASK_LIST_UNREADABLE. Tests lower these
 * and set them back with structuredClone.
 *
 * convex/tests/activeTaskPagesScale.test.ts ("active pages at the design
 * size") logs what a page and the reads before it read under convex-test's
 * transaction limits, at the design size with ordinary text, one figure
 * raised a case. On a staff page whose rows have many owners of much open
 * work, the delays of several owners fit the delays' share and the rest
 * answer unavailable, and an owner past the owner reader's bounds answers
 * unavailable at once. That a row of a person with very much open work says
 * unavailable on every page, while the task's own read judges it, is the
 * rule for figures that depend on people's workloads (design-spec §9.1). */
export const ACTIVE_PAGE = {
  ranges: 3800,
  documents: 20_000,
  bytes: 5 * MIB,
  delays: { ranges: 900, documents: 6000, bytes: 1.5 * MIB } satisfies ReadCeiling,
  tasks: 5000,
  opening: 64,
}

/** What a page keeps back from the request's limits, for the reads one task
 * makes past the page's last check: its row read again where a page goes
 * on, its subtasks, at most LIMITS.subtasks.max, each counted as read, its
 * parent, its text (two description rows at most) when its row carries it
 * or a search reads it, and its newest comment, each up to
 * lib/viewReads.ts ROW_BYTES, and the reads issueOut makes for a parent
 * that is gone. Tests lower these. */
export const ACTIVE_RESERVE: ReadCeiling = { ranges: 64, documents: 128, bytes: MIB }

/** The refusal of a list whose request cannot hold a page's whole budget
 * beside what the list read before it (the caller's projects and access),
 * or whose scope has more projects than one page can open side by side.
 * Only a list past the design size meets it:
 * convex/tests/activeTaskPagesScale.test.ts pages the catalogue of 2,000
 * projects, the 30 sub-projects under one project, the 200 sub-projects
 * one person reads, the 1,000 people, the 5 teams a person belongs to, the
 * 5 teams a project is shared with and a team's 50 live and 150 archived
 * shares, each at its design size. */
export const TASK_LIST_UNREADABLE =
  "the task list could not be read within the request's limits; pass project to list one project's tasks"

/** One page of an active task list: its rows, and the cursor of the next
 * page, null once every project of the list is read to its end. */
export type ActivePage<Row> = { rows: Row[]; next: string | null }

/* A position in the order of an active list, just after the task with this
 * created_at and number. */
type Position = { created_at: string; num: number }

/* Whether `a` comes before `b` in an active list's order. */
const before = (a: Position, b: Position): boolean =>
  a.created_at < b.created_at || (a.created_at === b.created_at && a.num < b.num)

/* The next task of each open project range, the earliest on top. */
type Head = { task: Doc<'issues'>; rest: AsyncGenerator<Doc<'issues'>, void> }

/* A binary heap of heads in list order, so taking the next task costs
 * comparisons in the logarithm of the projects open, not one for each. */
function headHeap() {
  const heap: Head[] = []
  const less = (i: number, j: number) => before(heap[i].task, heap[j].task)
  const swap = (i: number, j: number) => {
    const t = heap[i]
    heap[i] = heap[j]
    heap[j] = t
  }
  return {
    size: () => heap.length,
    peek: (): Head | undefined => heap[0],
    push: (head: Head) => {
      heap.push(head)
      for (let i = heap.length - 1; i > 0; ) {
        const up = (i - 1) >> 1
        if (!less(i, up)) break
        swap(i, up)
        i = up
      }
    },
    pop: (): Head | undefined => {
      const top = heap[0]
      const end = heap.pop()
      if (heap.length > 0 && end !== undefined) {
        heap[0] = end
        for (let i = 0; ; ) {
          const l = 2 * i + 1
          const r = l + 1
          let least = i
          if (l < heap.length && less(l, least)) least = l
          if (r < heap.length && less(r, least)) least = r
          if (least === i) break
          swap(i, least)
          i = least
        }
      }
      return top
    },
  }
}

/* The list name a cursor seals, one for each surface, as REST lets `*`
 * widen a search and MCP does not. */
const listName = (surface: 'rest' | 'mcp') => `tasks.active.${surface}`

/* The position a cursor names, or a refusal when its tie is not a task
 * number. */
async function cursorPosition(
  text: string,
  surface: 'rest' | 'mcp',
  scope: readonly string[],
): Promise<Position> {
  const at = await openListCursor(text, listName(surface), scope, 1)
  const [num] = at.tie
  // a cursor this list wrote always holds a task number
  if (typeof num !== 'number' || !Number.isSafeInteger(num)) throw badRequest(CURSOR_REFUSAL)
  return { created_at: at.key, num }
}

/**
 * One page of the active tasks a list asks for, as list rows, oldest first
 * by creation with ties by number, after `o.cursor`.
 *
 * It merges the list's projects side by side (above), opening their
 * ranges `opening` at a time and checking the page's budget before each
 * batch, so it refuses with TASK_LIST_UNREADABLE when they cannot all open
 * rather than place a task without every head. With an assignee filter a
 * project's range holds the responsible person's tasks, including delegated
 * work. Filters then compare the roles the caller sees. With an owner filter
 * alone a project opens two, the owner's tasks as assignee and those In
 * Review as reviewer, the only ones a reviewer owns (lib/review.ts
 * taskOwnerId), merged in list order with a task both hold taken once. Then it takes the tasks in order, and each one the filters
 * keep becomes a row, so the owner rule still leaves out a task of the
 * assignee range that its reviewer owns. A page stops at
 * `o.limit` rows, after looking at ACTIVE_PAGE.tasks tasks, or once its
 * rows have spent the budget less the delays' share, so it can hold fewer
 * rows than `o.limit`, even none, while `next` is set. `next` is the last
 * task the page looked at whose answer is final, so the next page never
 * reads again what the filters left out; it is null only once every range
 * is read to its end. A cursor is sealed with the list's surface, the
 * organization, the caller, the project the call names and a digest of the
 * filters and search (lib/listCursor.ts), so a cursor of another list,
 * caller or filter is refused. Whether the rows carry their text takes no
 * part, as `limit` takes none: it moves where a page's budget ends it,
 * never which tasks the list holds or their order. Pages are not a
 * snapshot: a task created while a caller pages lands at the end, and one
 * that keeps an older created_at, restored from Deleted items or the
 * archive, or in a project the caller can read from now on, appears only
 * to a list started again.
 *
 * A status filter leaves groups out, so it reads whether each task whose
 * status matches is a group; the owner filter reads it only for a task In
 * Review with a reviewer (lib/viewReads.ts ownerSettled). A search matches
 * as lib/search.ts taskSearchText reads the app's task filter, REST's `*`
 * widening on REST only, and settles the tasks in list order: their own
 * fields first, whether they are groups only when a fragment occurs in a
 * status name, their label names only when the organization's first
 * ARCHIVE_LABELS.scan labels hold a matching one or it has more, and their
 * text last. A search past LIMITS.search, once trimmed, is refused first.
 *
 * A row reads whether it is a group, a check that reads its active
 * subtasks whole, which are all its facts count, then its parent outside
 * the page, its text when the row carries it (lib/core.ts ListView) and the
 * search did not read it, and its newest comment, all counted by the page
 * (lib/machineSubtree.ts). A row whose reads do not fit the rows' budget
 * ends the page before its task, so the next page starts with it. The
 * first task a page looks at is not held to that budget: its group check
 * may read up to the request's room, which LIMITS.subtasks.max subtasks
 * fit, so it answers and paging moves on, and a check that passes
 * even that refuses the page with TASK_LIST_UNREADABLE. So a group's row
 * always has the facts of all its active subtasks. The delays of the rows
 * are read last, within ACTIVE_PAGE.delays.
 */
export async function listActiveIssuesCore(
  ctx: QueryCtx,
  me: Caller,
  o: ActiveListOpts,
  view: ListView & { surface: 'rest' },
): Promise<ActivePage<RestIssueJson>>
export async function listActiveIssuesCore(
  ctx: QueryCtx,
  me: Caller,
  o: ActiveListOpts,
  view: McpListView,
): Promise<ActivePage<McpListRow>>
export async function listActiveIssuesCore(
  ctx: QueryCtx,
  me: Caller,
  o: ActiveListOpts,
  view: ListView,
): Promise<ActivePage<RestIssueJson | McpListRow>> {
  if (o.search !== undefined) limitedText(LIMITS.search, o.search)
  const { cat, readable } = view
  const description = view.surface === 'rest' || view.description === true
  const statuses = o.statuses !== undefined && o.statuses.length > 0 ? o.statuses : null
  const search = o.search ? o.search : null
  const scope = [
    me.org_id,
    me.id,
    o.project ?? 'all',
    await filtersKey([
      statuses === null ? null : [...new Set(statuses)].sort(),
      o.priority ?? null,
      o.assignee ?? null,
      o.owner ?? null,
      search,
    ]),
  ]
  const after = o.cursor === null ? null : await cursorPosition(o.cursor, view.surface, scope)
  const projectOf = (id: string) => cat.byUuid.get(id)
  // the list's projects, each read once
  const ids = [
    ...new Set(
      o.scope ??
        cat.projects.filter((p) => p.archived_at === undefined && readable(p.id)).map((p) => p.id),
    ),
  ].filter(readable)
  // what the list reads before its page: the roster, the organization and
  // a search's labels
  const { profiles, names, roles, indexedId } = await taskListPeople(ctx, me)
  const org = await byId(ctx, 'organizations', me.org_id)
  const pieces = search === null ? [] : searchPieces(search, o.stars)
  const holdsPiece = (label: Doc<'labels'>) => {
    const name = label.name.toLowerCase()
    return pieces.some((piece) => name.includes(piece))
  }
  const scanned = search === null ? [] : await scannedLabels(ctx, me.org_id, pieces, holdsPiece)

  // the room check, then the page's budget from its start
  const metrics = await ctx.meta.getTransactionMetrics()
  const start = totalsOf(metrics)
  const hard = roomOf(metrics, ACTIVE_RESERVE)
  if (
    hard.ranges - start.ranges < ACTIVE_PAGE.ranges ||
    hard.documents - start.documents < ACTIVE_PAGE.documents ||
    hard.bytes - start.bytes < ACTIVE_PAGE.bytes
  ) {
    throw badRequest(TASK_LIST_UNREADABLE)
  }
  const rowsCeiling: ReadCeiling = {
    ranges: start.ranges + ACTIVE_PAGE.ranges - ACTIVE_PAGE.delays.ranges,
    documents: start.documents + ACTIVE_PAGE.documents - ACTIVE_PAGE.delays.documents,
    bytes: start.bytes + ACTIVE_PAGE.bytes - ACTIVE_PAGE.delays.bytes,
  }
  const tally = await readTally(ctx, hard)
  const reads = subtreeReads(ctx, { me, readable }, tally)
  // a group check a task's filters or search need reads past the rows'
  // budget, up to the request's room, which LIMITS.subtasks.max holds
  const groupOf = async (task: Doc<'issues'>): Promise<boolean> => {
    const group = await reads.group(task, hard)
    if (group === null) throw badRequest(TASK_LIST_UNREADABLE)
    return group
  }
  const texts = new Map<string, string>()
  const textOf = async (task: Doc<'issues'>): Promise<string> => {
    const known = texts.get(task.id)
    if (known !== undefined) return known
    tally.range()
    const { text, rows } = await descriptionAndRows(ctx.db, task)
    for (const row of rows) tally.doc(row)
    texts.set(task.id, text)
    return text
  }
  const matches = search === null ? null : searchRule(ctx, search, o.stars, names, scanned, tally)

  /* Whether the filters and search keep `task`, reading only what they
   * still need. */
  const keeps = async (task: Doc<'issues'>): Promise<boolean> => {
    // the RLS's successor, always, and an archived project only when named
    if (task.org_id !== me.org_id || !readable(task.project_id)) return false
    if (o.scope === null && projectOf(task.project_id)?.archived_at !== undefined) return false
    if (o.priority && task.priority !== o.priority) return false
    const shown = roles(task)
    if (o.assignee && shown.assignee_id !== o.assignee) return false
    if (statuses !== null && (!statuses.includes(task.status) || (await groupOf(task))))
      return false
    // a group stays with its assignee, as in the app
    if (o.owner) {
      const group = ownerSettled(shown) ? false : await groupOf(task)
      if (taskOwnerId(shown, group) !== o.owner) return false
    }
    if (matches === null) return true
    return await matches(shown, textOf, groupOf)
  }

  const people: People = o.assignee
    ? [{ role: 'assignee', id: indexedId(o.assignee) }]
    : o.owner
      ? [
          { role: 'assignee', id: indexedId(o.owner) },
          { role: 'reviewer', id: indexedId(o.owner) },
        ]
      : [null]
  const streams: AsyncGenerator<Doc<'issues'>, void>[] = []
  try {
    const heap = await openHeads(ctx, ids, people, after, tally, rowsCeiling, streams)
    const kept: Doc<'issues'>[] = []
    const lastComments = new Map<string, string | null>()
    /* Reads what the row of `task` needs besides what its filters read:
     * whether it is a group, with its active subtasks, its parent, its text
     * when the row carries it and its newest comment. False when they do
     * not fit the rows' budget, which the first task a page looks at never
     * answers: its group check reads up to the request's room, and one that
     * does not fit even that refuses the page. */
    const rowReads = async (task: Doc<'issues'>, first: boolean): Promise<boolean> => {
      if (!first && !(await tally.under(rowsCeiling))) return false
      if (!reads.known(task) && (await reads.group(task, first ? hard : rowsCeiling)) === null) {
        if (!first) return false
        throw badRequest(TASK_LIST_UNREADABLE)
      }
      await reads.parent(task)
      if (description) await textOf(task)
      tally.range()
      const comment = await latestComment(ctx, task.id)
      if (comment !== null) tally.doc(comment)
      lastComments.set(task.id, comment?.created_at ?? null)
      return true
    }

    let last: Doc<'issues'> | null = null
    let looked = 0
    let stopped = false
    for (let head = heap.peek(); head !== undefined; head = heap.peek()) {
      if (
        last !== null &&
        (kept.length >= o.limit || looked >= ACTIVE_PAGE.tasks || !(await tally.under(rowsCeiling)))
      ) {
        stopped = true
        break
      }
      heap.pop()
      const next = await head.rest.next()
      if (next.done !== true) heap.push({ task: next.value, rest: head.rest })
      const task = head.task
      reads.tasks.set(task.id, task)
      const first = last === null
      if (await keeps(task)) {
        if (!(await rowReads(task, first))) {
          // the row does not fit this page, so the next page starts with it
          stopped = true
          break
        }
        kept.push(task)
      }
      last = task
      looked++
    }

    const more = stopped || heap.size() > 0
    const nextCursor =
      more && last !== null
        ? await listCursorText(listName(view.surface), scope, {
            key: last.created_at,
            tie: [last.num],
          })
        : null
    // the delays, once the rows are fixed
    const forecast = await pageForecaster(ctx, {
      me,
      clock: delayClock(org, o.today),
      profiles: new Map(profiles.map((p) => [p.id, p])),
      rows: kept.map((task) => ({
        issue: task,
        // the list's projects are in the catalogue
        project: projectOf(task.project_id) as Doc<'projects'>,
        group: reads.isGroup(task),
      })),
      access: accessOf(ctx, me, cat.projects),
      share: ACTIVE_PAGE.delays,
    })
    const rows = await Promise.all(
      kept.map((task) => {
        const shared = {
          me,
          project: projectOf(task.project_id),
          projectOf,
          names,
          roles,
          orgSlug: org?.slug,
          tasks: reads.tasks,
          lastComments,
          texts,
          description,
          children: reads.kids,
          forecast,
        }
        return view.surface === 'rest'
          ? issueOut(ctx, task, { ...shared, surface: 'rest' })
          : issueOut(ctx, task, { ...shared, surface: 'mcp' })
      }),
    )
    return { rows, next: nextCursor }
  } finally {
    for (const stream of streams) await stream.return(undefined)
  }
}

/* How many tasks created at a cursor's instant, at or before its number,
 * one project's range reads again and skips before it reads that project
 * in two ranges instead (projectTasks). */
const TIE_SKIPS = 64

/* Whose active tasks a project's range reads: one person's as assignee, or
 * those In Review as reviewer, or with null everyone's. */
type Person = { role: 'assignee' | 'reviewer'; id: string } | null

/* The people whose ranges each project of a list opens, one or two. */
type People = readonly [Person] | readonly [Person, Person]

/* What each index of projectTasks leaves to bound past its equal fields:
 * created_at, then number. */
type ListOrder = IndexRange & {
  gte(field: 'created_at', value: string): IndexRange
  gt(field: 'created_at', value: string): IndexRange
  eq(field: 'created_at', value: string): { gt(field: 'num', value: number): IndexRange }
}

/* The active tasks of project `projectId` of `person` in list order,
 * within `bound`. */
function activeRange(
  ctx: QueryCtx,
  projectId: string,
  person: Person,
  bound: (q: ListOrder) => IndexRange,
) {
  const issues = ctx.db.query('issues')
  if (person === null)
    return issues.withIndex('by_project_archived_created', (q) =>
      bound(q.eq('project_id', projectId).eq('archived_at', undefined)),
    )
  if (person.role === 'assignee')
    return issues.withIndex('by_project_archived_assignee_created', (q) =>
      bound(
        q.eq('project_id', projectId).eq('archived_at', undefined).eq('assignee_id', person.id),
      ),
    )
  return issues.withIndex('by_project_archived_reviewer_status_created', (q) =>
    bound(
      q
        .eq('project_id', projectId)
        .eq('archived_at', undefined)
        .eq('reviewer_id', person.id)
        .eq('status', 'review'),
    ),
  )
}

/* The active tasks of project `projectId` of `person` in list order, after
 * `after`, each counted by `tally`. A range starts at the cursor's
 * created_at, that instant included, and skips the tasks there at or before
 * the cursor's number, which one range cannot leave out, so a resumed page
 * takes one range a project and person. Past TIE_SKIPS of those, as when an
 * import gave many tasks one instant, it reads them in two ranges that skip
 * nothing, the rest of the cursor's instant and everything created after
 * it, so no page reads more than that again before it passes its cursor. */
async function* projectTasks(
  ctx: QueryCtx,
  projectId: string,
  person: Person,
  after: Position | null,
  tally: ReadTally,
): AsyncGenerator<Doc<'issues'>, void> {
  tally.range()
  let skipped = 0
  const first = () =>
    activeRange(ctx, projectId, person, (q) =>
      after === null ? q : q.gte('created_at', after.created_at),
    )
  for await (const task of first()) {
    tally.doc(task)
    if (after === null || task.created_at !== after.created_at || task.num > after.num) {
      yield task
      continue
    }
    if (++skipped > TIE_SKIPS) break
  }
  if (after === null || skipped <= TIE_SKIPS) return
  const rest = [
    () =>
      activeRange(ctx, projectId, person, (q) =>
        q.eq('created_at', after.created_at).gt('num', after.num),
      ),
    () => activeRange(ctx, projectId, person, (q) => q.gt('created_at', after.created_at)),
  ]
  for (const range of rest) {
    tally.range()
    for await (const task of range()) {
      tally.doc(task)
      yield task
    }
  }
}

/* The tasks of two ranges of one project in list order, a task that both
 * hold once, as it stands at the same place in both. */
async function* eitherRange(
  a: AsyncGenerator<Doc<'issues'>, void>,
  b: AsyncGenerator<Doc<'issues'>, void>,
): AsyncGenerator<Doc<'issues'>, void> {
  const next = async (range: AsyncGenerator<Doc<'issues'>, void>) => {
    const step = await range.next()
    return step.done === true ? null : step.value
  }
  try {
    let [x, y] = await Promise.all([next(a), next(b)])
    for (;;) {
      if (y !== null && (x === null || before(y, x))) {
        yield y
        y = await next(b)
      } else if (x === null) {
        return
      } else if (y === null || before(x, y)) {
        yield x
        x = await next(a)
      } else {
        yield x
        ;[x, y] = await Promise.all([next(a), next(b)])
      }
    }
  } finally {
    await a.return(undefined)
    await b.return(undefined)
  }
}

/* Opens the ranges of `ids` after `after`, those of each of `people` in
 * each project, and answers each project's head in a heap, a batch of at
 * most ACTIVE_PAGE.opening ranges at a time, and fewer when the room left
 * under `ceiling` holds fewer rows at lib/viewReads.ts ROW_BYTES. Each
 * stream goes into `streams`, which the caller closes. Refused with
 * TASK_LIST_UNREADABLE when the heads do not all fit under `ceiling`. */
async function openHeads(
  ctx: QueryCtx,
  ids: readonly string[],
  people: People,
  after: Position | null,
  tally: ReadTally,
  ceiling: ReadCeiling,
  streams: AsyncGenerator<Doc<'issues'>, void>[],
) {
  const heap = headHeap()
  const open = (id: string) => {
    const range = (person: Person) => projectTasks(ctx, id, person, after, tally)
    return people.length === 1 ? range(people[0]) : eitherRange(range(people[0]), range(people[1]))
  }
  for (let at = 0; at < ids.length; ) {
    if (!(await tally.under(ceiling))) throw badRequest(TASK_LIST_UNREADABLE)
    const left = tally.left(ceiling)
    const ranges = Math.min(
      ACTIVE_PAGE.opening,
      left.ranges,
      left.documents,
      Math.floor(left.bytes / ROW_BYTES),
    )
    const n = Math.max(1, Math.floor(ranges / people.length))
    const batch = ids.slice(at, at + n).map(open)
    streams.push(...batch)
    const firsts = await Promise.all(batch.map((rest) => rest.next()))
    for (const [i, first] of firsts.entries()) {
      if (first.done !== true) heap.push({ task: first.value, rest: batch[i] })
    }
    at += batch.length
  }
  return heap
}

/* The search rule of an active list for `search`: whether a task matches,
 * reading what it needs in the order listActiveIssuesCore documents. A
 * task's label names come through its own assignments (by_issue), never a
 * label's assignments across the organization, whose count would follow
 * tasks of projects the caller cannot read. */
function searchRule(
  ctx: QueryCtx,
  search: string,
  stars: boolean,
  names: ReadonlyMap<string, string>,
  scanned: readonly Doc<'labels'>[] | null,
  tally: ReadTally,
): (
  task: Doc<'issues'>,
  textOf: (task: Doc<'issues'>) => Promise<string>,
  groupOf: (task: Doc<'issues'>) => Promise<boolean>,
) => Promise<boolean> {
  const matches = allWordsMatcher(search, stars)
  const pieces = searchPieces(search, stars)
  const holdsPiece = (label: Doc<'labels'>) => {
    const name = label.name.toLowerCase()
    return pieces.some((piece) => name.includes(piece))
  }
  // a status line holding none of the pieces never changes the answer
  const statusMatters = Object.values(STATUS_NAMES).some((name) => {
    const lower = name.toLowerCase()
    return pieces.some((piece) => lower.includes(piece))
  })
  const labels = new Map<string, Promise<Doc<'labels'> | null>>()
  const labelOf = (id: string) => {
    let label = labels.get(id)
    if (label === undefined) {
      tally.range()
      label = byId(ctx, 'labels', id).then((row) => {
        if (row !== null) tally.doc(row)
        return row
      })
      labels.set(id, label)
    }
    return label
  }
  /* the names of the task's labels that hold a piece, in label order,
   * from its own assignments, archive marks included */
  const labelNames = async (task: Doc<'issues'>): Promise<string[]> => {
    if (scanned !== null && scanned.length === 0) return []
    tally.range()
    const rows = await ctx.db
      .query('issue_labels')
      .withIndex('by_issue', (q) => q.eq('issue_id', task.id))
      .collect()
    for (const row of rows) tally.doc(row)
    const held = new Set(rows.map((row) => row.label_id))
    if (scanned !== null) return scanned.filter((l) => held.has(l.id)).map((l) => l.name)
    const found = await Promise.all([...held].map(labelOf))
    return found
      .filter((l): l is Doc<'labels'> => l !== null && l.org_id === task.org_id && holdsPiece(l))
      .sort(labelOrder)
      .map((l) => l.name)
  }
  return async (task, textOf, groupOf) => {
    const own = searchFields(task, names)
    const hay = (group: boolean, names: readonly string[], description: string) =>
      matches(taskSearchText({ ...own, group, labelNames: names, description }))
    if (hay(true, [], '')) return true
    const group = statusMatters ? await groupOf(task) : true
    if (!group && hay(false, [], '')) return true
    const held = await labelNames(task)
    if (held.length > 0 && hay(group, held, '')) return true
    return hay(group, held, await textOf(task))
  }
}
