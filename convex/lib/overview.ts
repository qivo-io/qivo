import { compareValues } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { addCounts, type LeafCounts, noCounts } from '../model/overviewCounts'
import { ACCESS_UNCHECKED, inMetaTree, isAccessUnchecked } from './access'
import type { BoardScope } from './board'
import { ISSUE_STATUSES, type IssueStatus } from './enums'
import { badRequest } from './functions'
import { MIB } from './limits'
import { nameKey } from './nameKey'
import { taskOwnerId } from './review'
import {
  bounded,
  type Clock,
  clockOf,
  dayArg,
  type Figure,
  type Missing,
  UNKNOWN,
  verdicts,
} from './viewLoads'
import {
  type ArchivedCharge,
  BY_ID,
  firstSubtaskCheck,
  type GroupFacts,
  groupBy,
  groupFacts,
  isGroupKnown,
  isOverBudget,
  mineCounts,
  noSubtasks,
  ownerSettled,
  ownTasks,
  projectCounts,
  projectSelection,
  type Selection,
  type Subtasks,
  settled,
  type ViewAccess,
  type ViewBudget,
  type ViewSeats,
  viewAccess,
  viewBudget,
} from './viewReads'

// The figures, the clock and the verdicts moved to lib/viewLoads.ts, which
// Team sync's agenda shares; the app and the Overview's suites still name
// these here.
export type { Figure, Missing } from './viewLoads'

// --- budgets and shapes -------------------------------------------------------------

/** The Overview's budgets, which tests lower and set back with
 * structuredClone.
 *
 * `reads` caps each query's reads as Convex counts them, the reader's own
 * access rows included (lib/viewReads.ts viewBudget), the same as the
 * Board's (lib/board.ts BOARD.reads), keeping 4 MiB, 8,000 documents and
 * 496 index ranges under Convex's limits for what one step reads past the
 * guard's last look. A figure whose reads do not fit is unavailable
 * because a partial count would understate the work left. */
export const OVERVIEW = {
  reads: { bytes: 12 * MIB, documents: 24_000, ranges: 3_600 },
  healthRows: 200,
}

/** An Overview scope, as the Board names one (lib/board.ts BoardScope). */
export type OverviewScope = BoardScope

/** What every query answers for a scope it does not answer: `unavailable`
 * alike for every reason the scope is not the caller's (no seat, no such
 * project, another organization's, archived, hidden, a top-level project
 * that is not a meta), with `reason` and its sentence where a bound of the
 * caller's own access reads stopped a check (lib/access.ts
 * accessUnchecked), which is never answered as no access or a smaller
 * figure. A read that cannot determine its rows within the budget
 * answers `over_budget`. */
export type ScopeRefusal =
  | { state: 'unavailable'; reason?: typeof ACCESS_UNCHECKED; message?: string }
  | { state: 'over_budget' }

/** What overview.summary answers. */
export type SummaryAnswer =
  | {
      state: 'ok'
      /** whether the scope holds an active task, a group included, for the
       * page's empty notes */
      any_task: Figure<{ value: boolean }>
      /** the leaves by stored status, for Completion (done over all), In
       * progress, In review and the status distribution, the paused
       * leaves, and the remaining hours of the leaves not Done in whole
       * tenths, for Hours left */
      counts: Figure<{ leaves: Record<IssueStatus, number>; paused: number; left_tenths: number }>
      /** a project scope's sub-projects, in creation order */
      sub_projects?: string[]
    }
  | ScopeRefusal

// --- the scope -------------------------------------------------------------------------

/** A scope as one query reads it: its seats, by organization, and for a
 * project scope its selection. */
export type ScopeRead =
  | { kind: 'project'; seat: ViewAccess; seats: ViewSeats; selection: Selection }
  | { kind: 'mine'; seats: ViewSeats }

/* What a scope the caller does not hold answers. */
const UNAVAILABLE = { state: 'unavailable' as const }

/* The scope `scope` names for the login whose seats are `profiles`, or null
 * when it names none, alike for every reason. */
async function scopeOf(
  ctx: QueryCtx,
  guard: ViewBudget,
  profiles: ReadonlyMap<string, Doc<'profiles'>>,
  scope: OverviewScope,
): Promise<ScopeRead | null> {
  if (scope.kind === 'project') {
    const me = profiles.get(scope.org_id)
    if (me === undefined) return null
    const seat = viewAccess(ctx, guard, me)
    const selection = await projectSelection(ctx, guard, seat, scope.project_id)
    if (selection === null) return null
    return { kind: 'project', seat, seats: new Map([[me.org_id, seat]]), selection }
  }
  return {
    kind: 'mine',
    seats: new Map(
      [...profiles.values()].map((me): [string, ViewAccess] => [
        me.org_id,
        viewAccess(ctx, guard, me),
      ]),
    ),
  }
}

/* `read`'s answer over the scope, or the scope's refusal: unavailable for a
 * scope the caller does not hold or where a bound of the caller's own
 * access reads stopped a check, over_budget where the scope itself, or a
 * read no figure answers for itself, did not fit. */
export async function overScope<A>(
  ctx: QueryCtx,
  profiles: ReadonlyMap<string, Doc<'profiles'>>,
  scope: OverviewScope,
  read: (guard: ViewBudget, at: ScopeRead) => Promise<A>,
): Promise<A | ScopeRefusal> {
  const guard = viewBudget(ctx, OVERVIEW.reads)
  try {
    const at = await scopeOf(ctx, guard, profiles, scope)
    if (at === null) return UNAVAILABLE
    return await read(guard, at)
  } catch (e) {
    // a read the figures do not catch themselves, such as the scope's
    // selection or a list's own reads, which answers no part of a list
    if (isOverBudget(e)) return { state: 'over_budget' }
    if (isAccessUnchecked(e))
      return { state: 'unavailable', reason: ACCESS_UNCHECKED, message: e.data.message }
    throw e
  }
}

// --- the counts ------------------------------------------------------------------------

/* The counts readers, projectCounts for a project scope and mineCounts for
 * My view, are lib/viewReads.ts's, which the Roadmap's headings share. */

/* The summed counts of `parts`. */
const sumCounts = (parts: Iterable<LeafCounts>): LeafCounts => {
  let sum = noCounts()
  for (const c of parts) sum = addCounts(sum, c)
  return sum
}

// --- groups and owners --------------------------------------------------------------

/** What one query knows of its tasks' subtasks (lib/viewReads.ts Subtasks)
 * and the group facts it read. */
export type Groups = { known: Subtasks; facts: Map<string, GroupFacts> }

/** An empty Groups, for one query. */
export const newGroups = (): Groups => ({ known: noSubtasks(), facts: new Map() })

/* Reads which of `tasks`, tasks of the reader's working set, are groups
 * (firstSubtaskCheck), and with `facts` the group facts of the groups among
 * them. Each task is one the reader is shown, and the parent of one is a
 * group. */
export async function readGroups(
  ctx: QueryCtx,
  guard: ViewBudget,
  g: Groups,
  tasks: readonly Doc<'issues'>[],
  facts: boolean,
): Promise<void> {
  for (const t of tasks) {
    g.known.shown.set(t.id, true)
    if (t.parent_id !== undefined) g.known.parents.add(t.parent_id)
  }
  await firstSubtaskCheck(ctx, guard, tasks, g.known)
  if (!facts) return
  const fresh = tasks.filter((t) => isGroupKnown(g.known, t.id) === true && !g.facts.has(t.id))
  if (fresh.length === 0) return
  for (const [id, f] of await groupFacts(ctx, guard, fresh, g.known)) g.facts.set(id, f)
}

/* Whether `t` is a group, once readGroups read it. */
export const isGroup = (g: Groups, t: Doc<'issues'>): boolean =>
  isGroupKnown(g.known, t.id) === true

/* Whether `t` is done for the reader: a leaf by its stored status, a group
 * by its group facts, which readGroups read. */
export const isDoneFor = (g: Groups, t: Doc<'issues'>): boolean =>
  isGroup(g, t) ? g.facts.get(t.id)?.done === true : t.status === 'done'

/* Whether a project scope's selected sub-projects hold an active task: the
 * first of each, a round at a time, until one holds one. */
async function projectHasTask(
  ctx: QueryCtx,
  guard: ViewBudget,
  selection: Selection,
): Promise<boolean> {
  const subs = selection.subProjects
  for (let at = 0; at < subs.length; ) {
    const step = subs.slice(at, at + (await guard.upTo(BY_ID, Math.min(64, subs.length - at))))
    at += step.length
    const firsts = await settled(
      step.map((p) =>
        ctx.db
          .query('issues')
          .withIndex('by_project_archived', (q) =>
            q.eq('project_id', p.id).eq('archived_at', undefined),
          )
          .first(),
      ),
    )
    if (firsts.some((t) => t !== null)) return true
  }
  return false
}

/* Whether My view holds a task: a task of a seat's person they own by the
 * Reviewer rule, a group included, in a sub-project they can see. */
async function mineHasTask(ctx: QueryCtx, guard: ViewBudget, seats: ViewSeats): Promise<boolean> {
  const g = newGroups()
  for (const seat of seats.values()) {
    const me = seat.me.id
    for await (const step of ownTasks(ctx, guard, seat, ISSUE_STATUSES)) {
      if (step.some((t) => ownerSettled(t) && t.assignee_id === me)) return true
      await readGroups(
        ctx,
        guard,
        g,
        step.filter((t) => !ownerSettled(t)),
        false,
      )
      if (step.some((t) => taskOwnerId(t, isGroup(g, t)) === me)) return true
    }
  }
  return false
}

/* Whether project `p` tracks delay, as the app paints a verdict only there. */
export const tracks = (p: Doc<'projects'> | null): boolean => p?.track_delay === true

// --- the answers ---------------------------------------------------------------------------

/* The sum of the leaves by status. */
const leafTotal = (c: LeafCounts) => ISSUE_STATUSES.reduce((n, s) => n + c.leaves[s], 0)

export async function readSummary(
  ctx: QueryCtx,
  profiles: ReadonlyMap<string, Doc<'profiles'>>,
  args: { scope: OverviewScope; day: string },
): Promise<SummaryAnswer> {
  dayArg(args.day, 'day')
  return await overScope(ctx, profiles, args.scope, async (guard, at) => {
    const counts = await bounded(async (): Promise<SummaryAnswerCounts> => {
      const read =
        at.kind === 'project'
          ? await projectCounts(ctx, guard, at.selection)
          : await mineCounts(ctx, guard, at.seats)
      if (read === null) return { state: 'unavailable', reason: 'counting' }
      const sum = sumCounts(read.values())
      return { state: 'ok', leaves: sum.leaves, paused: sum.paused, left_tenths: sum.left_tenths }
    })
    const any_task = await bounded(async () => {
      if (counts.state === 'ok' && leafTotal(counts) > 0)
        return { state: 'ok' as const, value: true }
      return {
        state: 'ok' as const,
        value:
          at.kind === 'project'
            ? await projectHasTask(ctx, guard, at.selection)
            : await mineHasTask(ctx, guard, at.seats),
      }
    })
    return {
      state: 'ok',
      any_task,
      counts,
      ...(at.kind === 'project' ? { sub_projects: at.selection.subProjects.map((p) => p.id) } : {}),
    }
  })
}

/* SummaryAnswer's counts figure. */
type SummaryAnswerCounts = Figure<{
  leaves: Record<IssueStatus, number>
  paused: number
  left_tenths: number
}>

// --- the health table ------------------------------------------------------------------------

/** Late (late) and Behind plan (behind) of a health row: the tasks, groups
 * included, whose verdict is late or behind in a project that tracks
 * delay; zero in one that does not. */
export type HealthDelays = Figure<{ late: number; behind: number }>

/** One health row: a sub-project of a project scope or, in My view, a
 * top-level project with the person's figures of its sub-projects. */
export type HealthRow = {
  project_id: string
  name: string
  /** the effective lead, the project's or else its top-level project's
   * (src/store/planner.ts leadOf), whether or not its profile is still
   * there */
  lead_id: string | null
  /** the leaves by status, the paused leaves and Left in whole tenths,
   * unrounded: My view's row adds up the person's counts of its
   * sub-projects, and the page divides Left by 10 once */
  counts: Figure<LeafCounts>
  delays: HealthDelays
}

/** The health table, as overview.health answers it for a scope it holds
 * and overview.needs for a top-level project (lib/overviewNeeds.ts). */
export type HealthTable = {
  state: 'ok'
  /** the first `limit` rows of the table in `sort`'s order */
  rows: HealthRow[]
  total: number
  sort:
    | { key: 'late'; dir: 'desc'; by_name?: never; missing?: never }
    | { key: 'name'; dir: 'asc'; by_name: 'delays'; missing: Missing }
  most: number
  /** My view needs complete counts to tell which projects have work left. */
  uncounted?: Missing
}

/** What overview.health answers. */
export type HealthAnswer = HealthTable | ScopeRefusal

type HealthItem = { project: Doc<'projects'>; lead: string | null }
type HealthCounts = Figure<{ of: Map<string, LeafCounts> }>

// --- My view's projects ---------------------------------------------------------------

/** A top-level project of My view (myViewProjects): the project, and the
 * person's own tasks under it. */
type MyViewProject = { project: Doc<'projects'>; own: Doc<'issues'>[] }

/**
 * My view's top-level projects for the login whose seats are `seats`: each
 * top-level project a seat shows (live, a meta and visible, as the app's
 * P.visibleProjects) above a task the seat's person owns by the Reviewer
 * rule (lib/review.ts taskOwnerId), a group included, in a visible live
 * sub-project, in any status, Done tasks the nightly archive has not taken
 * yet among them, with those tasks. The tasks are read through the
 * person's own ranges (lib/viewReads.ts ownTasks), never the projects', so
 * a task in a sub-project the seat does not hold adds nothing
 * (ownHeldTasks). `g` learns which of the tasks whose owner depends on it
 * are groups. `archived` says how a task in an archived sub-project counts
 * in the guard's decisions (lib/viewReads.ts ArchivedCharge), at the fixed
 * size unless given; the projects it answers are the same either way.
 *
 * The health table keeps only projects with open leaves. Milestones and
 * the Roadmap also include projects with only groups or Done tasks.
 * Milestones use this selection directly. The Roadmap's
 * held_sub_projects (lib/roadmap.ts heldSubProjects) reads the same tasks
 * by the same Reviewer rule, and the app names the top-level projects
 * above them. The seats are the caller's, so one query asks each access
 * question once. Past the guard it throws OverBudget, as no project of the
 * answer is known without every task, and a check of a seat's own access
 * that a bound stopped rejects with lib/access.ts accessUnchecked.
 */
export async function myViewProjects(
  ctx: QueryCtx,
  guard: ViewBudget,
  seats: ViewSeats,
  g: Groups = newGroups(),
  archived: ArchivedCharge = 'fixed',
): Promise<MyViewProject[]> {
  const out: MyViewProject[] = []
  for (const seat of seats.values()) {
    const own: Doc<'issues'>[] = []
    for await (const step of ownTasks(ctx, guard, seat, ISSUE_STATUSES, true, archived))
      own.push(...step)
    await readGroups(
      ctx,
      guard,
      g,
      own.filter((t) => !ownerSettled(t)),
      false,
    )
    // the person's tasks by the top-level project of their sub-project
    const byTop = new Map<string, Doc<'issues'>[]>()
    for (const t of own) {
      if (taskOwnerId(t, isGroup(g, t)) !== seat.me.id) continue
      const top = (await seat.project(t.project_id))?.parent_id
      if (top !== undefined) byTop.set(top, [...(byTop.get(top) ?? []), t])
    }
    const ids = [...byTop.keys()]
    const live = await seat.live(ids)
    const liveIds = ids.filter((_, i) => live[i])
    const shown = await seat.visible(liveIds)
    for (const [i, id] of liveIds.entries()) {
      const top = await seat.project(id)
      if (!shown[i] || top === null || !inMetaTree(top, top)) continue
      out.push({ project: top, own: byTop.get(id) ?? [] })
    }
  }
  return out
}

async function myHealthCounts(
  ctx: QueryCtx,
  guard: ViewBudget,
  seats: ViewSeats,
  items: readonly MyViewProject[],
): Promise<Map<string, LeafCounts> | null> {
  if (items.length === 0) return new Map()
  const parents = new Map<string, string>()
  const subs = await mineCounts(ctx, guard, seats, parents)
  if (subs === null) return null
  const out = new Map(items.map((r): [string, LeafCounts] => [r.project.id, noCounts()]))
  for (const [id, counts] of subs) {
    const top = parents.get(id)
    const sum = top === undefined ? undefined : out.get(top)
    if (top !== undefined && sum !== undefined) out.set(top, addCounts(sum, counts))
  }
  return out
}

async function healthDelays(
  ctx: QueryCtx,
  guard: ViewBudget,
  seats: ViewSeats,
  clock: Clock,
  judged: readonly MyViewProject[],
  g: Groups,
): Promise<Map<string, HealthDelays>> {
  const tasksOf = new Map<string, Doc<'issues'>[]>()
  for (const r of judged) {
    const seat = seats.get(r.project.org_id)
    const kept: Doc<'issues'>[] = []
    for (const t of r.own) if (tracks((await seat?.project(t.project_id)) ?? null)) kept.push(t)
    tasksOf.set(r.project.id, kept)
  }
  const tasks = [...tasksOf.values()].flat()
  await readGroups(ctx, guard, g, tasks, true)
  const facts = (t: Doc<'issues'>) => (isGroup(g, t) ? (g.facts.get(t.id) ?? null) : null)
  const v = verdicts(ctx, guard, seats, clock)
  const byOrg = groupBy(tasks, (t) => t.org_id)
  for (const org of [...byOrg.keys()].sort()) {
    const owners: string[] = []
    for (const t of byOrg.get(org) ?? []) {
      const owner = await v.needs(t, facts(t))
      if (owner !== null) owners.push(owner)
    }
    await v.readAll(org, owners)
  }
  const out = new Map<string, HealthDelays>()
  for (const r of judged) {
    let late = 0
    let behind = 0
    let known = true
    for (const t of tasksOf.get(r.project.id) ?? []) {
      const verdict = await v.of(t, facts(t))
      if (verdict === UNKNOWN) {
        known = false
        break
      }
      if (verdict?.status === 'late') late++
      else if (verdict?.status === 'behind') behind++
    }
    out.set(
      r.project.id,
      known ? { state: 'ok', late, behind } : { state: 'unavailable', reason: 'loads' },
    )
  }
  return out
}

function healthCounts(read: () => Promise<Map<string, LeafCounts> | null>): Promise<HealthCounts> {
  return bounded(async (): Promise<HealthCounts> => {
    const of = await read()
    return of === null ? { state: 'unavailable', reason: 'counting' } : { state: 'ok', of }
  })
}

export async function readHealth(
  ctx: QueryCtx,
  profiles: ReadonlyMap<string, Doc<'profiles'>>,
  args: Parameters<typeof clockOf>[0] & { scope: { kind: 'mine' }; limit: number },
): Promise<HealthAnswer> {
  const clock = clockOf(args)
  const { limit } = args
  if (!Number.isInteger(limit) || limit < 1 || limit > OVERVIEW.healthRows)
    throw badRequest(`limit must be a whole number from 1 to ${OVERVIEW.healthRows}`)
  return await overScope(
    ctx,
    profiles,
    args.scope,
    async (guard, { seats }): Promise<HealthTable> => {
      const g = newGroups()
      const projects = await myViewProjects(ctx, guard, seats, g)
      const counts = await healthCounts(() => myHealthCounts(ctx, guard, seats, projects))
      if (counts.state !== 'ok')
        return {
          state: 'ok',
          rows: [],
          total: 0,
          sort: { key: 'late', dir: 'desc' },
          most: OVERVIEW.healthRows,
          uncounted: counts.reason,
        }
      const open = projects.filter(({ project }) => {
        const c = counts.of.get(project.id)
        return c !== undefined && leafTotal(c) > c.leaves.done
      })
      const delays = await bounded(async () => ({
        state: 'ok',
        of: await healthDelays(ctx, guard, seats, clock, open, g),
      }))
      const items = open.map(({ project }) => ({ project, lead: project.lead_id ?? null }))
      return lateTable({ items, counts }, delays, limit)
    },
  )
}

export async function lateTableRows(
  ctx: QueryCtx,
  guard: ViewBudget,
  at: Extract<ScopeRead, { kind: 'project' }>,
) {
  const { project, subProjects } = at.selection
  const items = subProjects.map((p) => ({
    project: p,
    lead: p.lead_id ?? project.lead_id ?? null,
  }))
  const counts = await healthCounts(async () =>
    items.length === 0 ? new Map() : projectCounts(ctx, guard, at.selection),
  )
  return { items, counts }
}

/** A missing delay anywhere, even beyond the first page, puts the whole
 * table in name order. Convex orders the name keys by their UTF-8 bytes. */
export function lateTable(
  { items, counts }: { items: readonly HealthItem[]; counts: HealthCounts },
  delays: Figure<{ of: Map<string, HealthDelays> }>,
  limit = OVERVIEW.healthRows,
): HealthTable {
  const rows = items.map(
    ({ project, lead }): HealthRow => ({
      project_id: project.id,
      name: project.name,
      lead_id: lead,
      counts:
        counts.state === 'ok'
          ? { state: 'ok', ...(counts.of.get(project.id) ?? noCounts()) }
          : counts,
      delays:
        delays.state === 'ok'
          ? (delays.of.get(project.id) ?? { state: 'unavailable', reason: 'budget' })
          : delays,
    }),
  )
  const missing = rows.find((r) => r.delays.state !== 'ok')?.delays
  const sort: HealthTable['sort'] =
    missing?.state === 'unavailable'
      ? { key: 'name', dir: 'asc', by_name: 'delays', missing: missing.reason }
      : { key: 'late', dir: 'desc' }
  const ordered = rows.map((row) => ({ row, key: nameKey(row.name) }))
  ordered.sort((a, b) => {
    if (sort.key === 'late' && a.row.delays.state === 'ok' && b.row.delays.state === 'ok') {
      const byLate = b.row.delays.late - a.row.delays.late
      if (byLate) return byLate
    }
    return compareValues(a.key, b.key) || compareValues(a.row.project_id, b.row.project_id)
  })
  return {
    state: 'ok',
    rows: ordered.slice(0, limit).map(({ row }) => row),
    total: rows.length,
    sort,
    most: OVERVIEW.healthRows,
  }
}
