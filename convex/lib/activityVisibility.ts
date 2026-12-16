/* Which task activity rows a member receives, the app's rule, and the pages
 * of one task's history it reads them in. The task window (snapshot.ts
 * threadHistory and historyBefore), REST and MCP read the same pages
 * (taskHistoryPage below), the window WINDOW_HISTORY_PAGE rows a page and
 * REST and MCP HISTORY_PAGE_MAX. memberSeesActivity decides for every
 * member, an organization admin included, asking the member's access
 * (lib/access.ts accessOf) about each project the page's rows name, so a
 * page reads and reruns only on those projects and the member's rows on
 * them, never on every project of the organization, and no client receives
 * a row a member could not. Rows about anything but a task reach no
 * client. An organization's admins read every row only in the organization
 * export. */

import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { accessOf, isAccessUnchecked } from './access'
import { byId, usedMoreThan } from './db'
import { badRequest } from './functions'
import type { Shown } from './workingSet'

/* A project move written before related_project_id existed names a
 * destination that cannot be checked (model/issues.ts moveIssueCore writes
 * "to the <name> sub-project"; status and parent moves say "from" and
 * "under"), so no client receives it. */
const isUnrecordedProjectMove = (ev: Doc<'activity_events'>): boolean =>
  ev.verb === 'moved' && ev.related_project_id === undefined && !!ev.detail?.startsWith('to the ')

/* Task archive rows used to say 'with N subtasks', counting subtasks in
 * projects a reader may not access (model/issues.ts archiveIssueCore no
 * longer writes it). Every member gets such rows without it. */
const LEGACY_SUBTASK_COUNT = /^with \d+ subtasks?$/
function withoutLegacySubtaskCount(ev: Doc<'activity_events'>): Doc<'activity_events'> {
  if (ev.target_type !== 'issue' || ev.verb !== 'archived') return ev
  if (!LEGACY_SUBTASK_COUNT.test(ev.detail ?? '')) return ev
  const { detail: _count, ...rest } = ev
  return rest
}

/* Task rows written before the hours got their one name say 'remaining
 * time' (model/issues.ts now writes 'remaining hours'). Every reader gets
 * such a row under the current name. */
const LEGACY_REMAINING_VERBS = new Map([
  ['set the remaining time on', 'set the remaining hours on'],
  ['changed the remaining time on', 'changed the remaining hours on'],
  ['cleared the remaining time on', 'cleared the remaining hours on'],
])
function withRemainingHours(ev: Doc<'activity_events'>): Doc<'activity_events'> {
  const verb = ev.target_type === 'issue' ? LEGACY_REMAINING_VERBS.get(ev.verb) : undefined
  return verb === undefined ? ev : { ...ev, verb }
}

/* A member, an organization admin as anyone, receives a task row only if
 * the task is in their working set, which keeps out the history of a task that
 * was deleted, archived or moved to a project the member cannot access, and
 * they can access every project the row names: the project it was filed
 * under and its related project, such as a move's destination. The history
 * of one task (memberSight) counts that task as in the working set whatever
 * its state, archived included, since its reader already found the member
 * can read it (REST and MCP through lib/core.ts findIssue, the task window
 * through snapshot.ts threadTask). Access is canAccessProject's rule, so
 * seeing a parent only to reach one of its sub-projects is not access.
 * Deleting a project clears project_id on its rows (model/deletedItems.ts
 * purgeActivity), so a task that moved out first keeps those rows. A row
 * that names another task (a parent change or a link) also needs access to
 * that task where it is now; one naming a deleted task reaches no client.
 * Task rows list the tasks they name in named_task_nums, and one without
 * the list fails closed. Rows about anything but a task never reach a
 * member. The checks that read nothing come first, so a row they refuse
 * asks about no project; then the related project, the row's own project
 * and each named task with its current project. The answer is 'unchecked'
 * for a row naming a task or a project the read had no room to look up,
 * which the member may or may not receive. A check a bound of lib/access.ts
 * OWN_READS stopped rejects with accessUnchecked, never answering 'no'. */
async function memberSeesActivity(
  ev: Doc<'activity_events'>,
  a: {
    /* whether the member may access the project with this id
     * (canAccessProject), or UNCHECKED where the read had no room to ask */
    accessible: (projectId: string) => Promise<boolean | typeof UNCHECKED>
    /* whether the task is in the member's working set */
    inWorkingSet: Shown
    /* the current project of the org's task with this number, if any */
    taskProject: (num: number) => Promise<string | undefined | typeof UNCHECKED>
  },
): Promise<Sight> {
  if (ev.target_type !== 'issue') return 'no'
  if (!a.inWorkingSet(ev.target_id)) return 'no'
  if (isUnrecordedProjectMove(ev)) return 'no'
  const named = ev.named_task_nums
  if (named === undefined) return 'no'
  /* the answer of one project's check, or undefined where it passes */
  const check = async (projectId: string): Promise<Sight | undefined> => {
    const ok = await a.accessible(projectId)
    if (ok === UNCHECKED) return 'unchecked'
    return ok ? undefined : 'no'
  }
  for (const projectId of [ev.related_project_id, ev.project_id]) {
    if (projectId === undefined) continue
    const answer = await check(projectId)
    if (answer !== undefined) return answer
  }
  for (const num of named) {
    const projectId = await a.taskProject(num)
    if (projectId === UNCHECKED) return 'unchecked'
    if (projectId === undefined) return 'no'
    const answer = await check(projectId)
    if (answer !== undefined) return answer
  }
  return 'yes'
}

/* Whether a member receives a row, 'unchecked' where the read had no room
 * to look up a task or a project it names (memberSeesActivity). */
type Sight = 'yes' | 'no' | 'unchecked'

/* What a lookup the read had no room for answers. */
const UNCHECKED = Symbol('unchecked')

/** How full a member's history page may get while it looks up what its
 * rows name (lib/db.ts usedMoreThan): the tasks a row names, each a whole
 * task, and the projects it and those tasks name, each a question to the
 * member's access (lib/access.ts accessOf) of at most 6 ranges and 134
 * documents (OWN_READS, "One question"). A row can name two tasks and four
 * projects. Past `room`, a row naming a task or a project not looked up yet
 * is not checked. A page ends before it, so the next page checks it with
 * room of its own, and taskWriters leaves it out. The first row a page
 * reads is checked whatever the room, so every page moves on.
 *
 * The rest holds what a question started below `room` may read once for the
 * page, OWN_READS' shared reads without navigation, and then the caller's
 * own reads. REST and MCP read each distinct actor and personal owner
 * once. They take the newest rows that leave room for both profiles
 * per row (machine/records.ts activityOut). Inside the design
 * size the shared reads come to at most about 1,800 documents and 110
 * ranges (the person's grants tried at the steps, 675; the shares of their
 * 5 teams, 1,001; at most the organization's 50 teams asked, by membership
 * and by row), a few hundred KiB, inside the 6,400 documents, 819 ranges
 * and 3.2 MiB Convex leaves past 0.8, so inside the design size a page ends
 * before a row it could not check and never fails on Convex's limits. Past
 * the design size they can reach about 6,400 documents and 460 ranges, for
 * a person in 256 teams of an organization whose teams pass the read of the
 * organization's teams (the steps' grants, 675, and memberships, 419; the
 * teams' shares, 256 ranges and 1,001 documents; the organization's teams,
 * 4,001; 65 membership lookups; OWN_READS.teamReads' 128 ranges).
 * If the shared reads alone exceed the room, Convex's own read
 * limit refuses the call, which widens nothing and shows nothing as
 * complete. Tests may lower it. */
export const NAMED_TASK_ROOM = { room: 0.8 }

/** The most rows one page of a task's history holds over REST and MCP,
 * which answer one page a call, and the most rows taskWriters reads. The
 * task window reads smaller pages (WINDOW_HISTORY_PAGE). */
export const HISTORY_PAGE_MAX = 500

/** The most rows one page of a task's history holds in the task window:
 * the newest page it shows under All (snapshot.ts threadHistory) and each
 * earlier page Show earlier activity loads (historyBefore). It is the
 * specification's batch of 50 history events, counted apart from the
 * comments beside them. */
export const WINDOW_HISTORY_PAGE = 50

/** How full a member's history page may get before it stops reading on
 * (lib/db.ts usedMoreThan). Rows a member does not receive are read and
 * left out, so a page reads on until it holds a page of rows, the history
 * ends or the read passes `room`. Tests may lower it. */
export const HISTORY_ROOM = { room: 0.7 }

/* The fewest rows a later read of a page asks for, so a page a few rows
 * short of its size reads on past rows it leaves out in batches. The first
 * read asks for one row past the page alone, which is all a page that
 * leaves nothing out needs. */
const HISTORY_BATCH_MIN = 100

/** The refusal of a REST or MCP page that ended before it found a row the
 * caller receives, because an empty answer would claim the history ends.
 * Only thousands of rows in a row that name projects or tasks the caller
 * cannot see lead to it. The app pages on with the page's `next` instead. */
export const HISTORY_HIDDEN =
  "too many of this task's changes are hidden from you to read them at once"

/** The refusal for a `before` that names no row of the task's history. */
export const BEFORE_NOT_A_CHANGE = "before must be the id of a row in this task's history"

/**
 * The history row `ref` names on task `issue`, as the `before` of a page of
 * earlier history. Accepts the id in any case. Refuses anything else, rows
 * of other tasks included, so a `before` reveals nothing about other tasks.
 */
export async function historyAnchor(
  ctx: QueryCtx,
  issue: Doc<'issues'>,
  ref: string,
): Promise<Doc<'activity_events'>> {
  const anchor = await byId(ctx, 'activity_events', ref.toLowerCase())
  if (
    anchor === null ||
    anchor.org_id !== issue.org_id ||
    anchor.target_type !== 'issue' ||
    anchor.target_id !== issue.id
  ) {
    throw badRequest(BEFORE_NOT_A_CHANGE)
  }
  return anchor
}

/* Reads the history rows of `issue` newest first in by_target order, which
 * is insertion order, from just below `before` or from the newest. Each call
 * of the answer returns the next `n` rows, fewer only where the history
 * ends. Rows that share a _creationTime are passed by count, as
 * model/comments.ts newestComments passes comments; the ones that share the
 * anchor's are read once, whole, to find where it stands among them.
 * Exported for the tests of those ties, which convex-test cannot make. */
export async function olderRows(
  ctx: QueryCtx,
  issue: Doc<'issues'>,
  before: Doc<'activity_events'> | undefined,
): Promise<(n: number) => Promise<Doc<'activity_events'>[]>> {
  // the task's rows, those at `time` or older than it (`lt`, `lte`), newest first
  const history = (time?: { at: number; op: 'eq' | 'lt' | 'lte' }) =>
    ctx.db
      .query('activity_events')
      .withIndex('by_target', (q) => {
        const own = q
          .eq('org_id', issue.org_id)
          .eq('target_type', 'issue')
          .eq('target_id', issue.id)
        if (time === undefined) return own
        if (time.op === 'eq') return own.eq('_creationTime', time.at)
        return time.op === 'lt'
          ? own.lt('_creationTime', time.at)
          : own.lte('_creationTime', time.at)
      })
      .order('desc')
  let queued: Doc<'activity_events'>[] = []
  // the _creationTime of the last row passed, how many rows at that time are
  // behind, and with `below`, that every row at that time is
  let at = before?._creationTime
  let passed = 0
  let below = false
  if (before !== undefined) {
    const tied = await history({ at: before._creationTime, op: 'eq' }).collect()
    queued = tied.slice(tied.findIndex((row) => row._id === before._id) + 1)
    below = true
  }
  return async (n) => {
    const out = queued.splice(0, n)
    if (out.length === n) return out
    const skip = below ? 0 : passed
    const from = at
    const under = below
    const rows = await history(
      from === undefined ? undefined : { at: from, op: under ? 'lt' : 'lte' },
    ).take(skip + n - out.length)
    below = false
    for (const row of rows.slice(skip)) {
      if (row._creationTime === at) passed += 1
      else {
        at = row._creationTime
        passed = 1
      }
      out.push(row)
    }
    return out
  }
}

/** One page of a task's history (taskHistoryPage). */
export type HistoryPage = {
  /** The rows the caller receives, oldest first in insertion order. */
  rows: Doc<'activity_events'>[]
  /** Whether the history holds rows before `next`. */
  earlier: boolean
  /** With `earlier`, the oldest row the page read, which the caller may not
   * receive: the `before` of the page before this one. */
  next?: Doc<'activity_events'>
}

/**
 * One page of the history of `issue` that `me` receives, the history the
 * task window shows beside its comments under All. It holds the newest
 * `size` rows `me` receives, HISTORY_PAGE_MAX unless the caller names
 * another size, or with `before` the newest ones before that row
 * (historyAnchor), oldest first in insertion order, which follows time. The
 * caller has already resolved a task `me` can read (lib/core.ts findIssue),
 * which counts as the task being shown, as every machine read counts the
 * tasks it can read, archived ones included. Every member, an
 * organization admin included, gets the rows memberSeesActivity allows,
 * without legacy subtask counts. It also reads one task for each
 * distinct number the rows name and asks the member's access about each
 * distinct project the rows and those tasks name (memberSight), until the
 * read passes NAMED_TASK_ROOM. The page ends before a row naming a task or
 * a project it had no room to look up, and before the read passes
 * HISTORY_ROOM, so it reads on past rows it leaves out but never past a row
 * it could not check. Its first row is checked whatever the room, so it
 * always moves on. Where a bound of lib/access.ts OWN_READS stops a
 * project's check, the page refuses whole with accessUnchecked
 * (access_unchecked) and never answers a row it could not check as hidden;
 * inside the design size no bound stops one. `next` says where the page
 * before it starts, which is the page's first row unless it read rows it
 * left out.
 */
export async function taskHistoryPage(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  issue: Doc<'issues'>,
  before?: Doc<'activity_events'>,
  size = HISTORY_PAGE_MAX,
): Promise<HistoryPage> {
  const read = await olderRows(ctx, issue, before)
  let sees: ((ev: Doc<'activity_events'>, anyRoom: boolean) => Promise<Sight>) | undefined
  const newest: Doc<'activity_events'>[] = []
  // the oldest row read so far, received or not
  let passed: Doc<'activity_events'> | undefined
  const page = (earlier: boolean): HistoryPage =>
    earlier
      ? { rows: newest.reverse(), earlier, next: passed }
      : { rows: newest.reverse(), earlier }
  for (let reads = 0; ; reads++) {
    // One row past the page tells whether the history goes on. After the
    // first read, a page short of a few rows still reads in batches, so rows
    // it leaves out cost few reads.
    const n = reads === 0 ? size + 1 : Math.max(size - newest.length + 1, HISTORY_BATCH_MIN)
    const rows = await read(n)
    for (const ev of rows) {
      if (newest.length === size) return page(true)
      sees ??= memberSight(ctx, me, issue)
      // The first row is checked whatever the room, so every page moves on.
      // A later one the read has no room to check ends the page, and the
      // next page checks it with room of its own.
      const sight = await sees(ev, passed === undefined)
      if (sight === 'unchecked') return page(true)
      passed = ev
      if (sight === 'yes') newest.push(withRemainingHours(withoutLegacySubtaskCount(ev)))
    }
    if (rows.length < n) return page(false)
    if (await usedMoreThan(ctx, HISTORY_ROOM.room)) return page(true)
  }
}

/** Which of `rows`, rows of the history of `issue`, `me` receives, in their
 * order: those memberSeesActivity allows (memberSight), for an organization
 * admin as for anyone. A row it had no room to check,
 * or whose check a bound of lib/access.ts OWN_READS stopped, is left out,
 * so model/issues.ts taskWriters names nobody for it and the refused edit
 * keeps its conflict sentence. */
export async function receivedRows(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  issue: Doc<'issues'>,
  rows: Doc<'activity_events'>[],
): Promise<Doc<'activity_events'>[]> {
  if (rows.length === 0) return rows
  const sees = memberSight(ctx, me, issue)
  const out: Doc<'activity_events'>[] = []
  for (const ev of rows) {
    const sight = await sees(ev).catch((e: unknown): Sight => {
      if (isAccessUnchecked(e)) return 'unchecked'
      throw e
    })
    if (sight === 'yes') out.push(ev)
  }
  return out
}

/* Whether member `me` receives a row about `issue` (memberSeesActivity),
 * with each named task looked up once and each project asked once through
 * the member's access (lib/access.ts accessOf, canAccessProject's rule
 * within OWN_READS), until the read passes NAMED_TASK_ROOM, past which a
 * row naming a task or a project not looked up yet is 'unchecked'. With
 * `anyRoom` it looks a row's tasks and projects up whatever the room, at
 * most two tasks and four projects, for the first row a page reads. A page
 * so reads, and reruns on, the projects its rows name with the member's
 * grant and team shares on each, not every project of the organization.
 * From OWN_READS.steps' first step, 32 projects asked (a sub-project and
 * its parent count two), accessOf tries the member's own grants,
 * memberships and their teams' shares at once, so a page that asks that
 * many also reads, and reruns on, those rows, at most about 1,700
 * documents inside the design size. A check a bound stopped rejects with
 * accessUnchecked, which this passes on. */
function memberSight(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  issue: Doc<'issues'>,
): (ev: Doc<'activity_events'>, anyRoom?: boolean) => Promise<Sight> {
  const access = accessOf(ctx, me)
  const asked = new Map<string, Promise<boolean>>()
  /* whether `me` may access the project with this id, asked once; a project
   * not asked yet past the room is UNCHECKED, but for the first row a page
   * reads */
  const accessible = async (id: string, anyRoom: boolean): Promise<boolean | typeof UNCHECKED> => {
    let known = asked.get(id)
    if (known === undefined) {
      if (!anyRoom && (await usedMoreThan(ctx, NAMED_TASK_ROOM.room))) return UNCHECKED
      known = access.accessible(id)
      asked.set(id, known)
    }
    return await known
  }
  const projects = new Map<number, Promise<string | undefined>>()
  const taskProject = async (
    num: number,
    anyRoom: boolean,
  ): Promise<string | undefined | typeof UNCHECKED> => {
    let found = projects.get(num)
    if (found === undefined) {
      if (!anyRoom && (await usedMoreThan(ctx, NAMED_TASK_ROOM.room))) return UNCHECKED
      found = ctx.db
        .query('issues')
        .withIndex('by_org_num', (q) => q.eq('org_id', issue.org_id).eq('num', num))
        .first()
        .then((task) => task?.project_id)
      projects.set(num, found)
    }
    return await found
  }
  return (ev, anyRoom = false) =>
    memberSeesActivity(ev, {
      accessible: (id) => accessible(id, anyRoom),
      inWorkingSet: (taskId) => taskId === issue.id,
      taskProject: (num) => taskProject(num, anyRoom),
    })
}
