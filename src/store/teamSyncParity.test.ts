/* Team sync's agenda (convex/teamSync.ts agenda) against Team sync's
 * stand-in (store/teamSyncStandIn.setup.ts), as boardParity.test.ts pins
 * the Board's. Each case boots the real store, as the app does, holding no
 * task, from the caller's real workspace, with the clock frozen before the
 * store loads, and checks that the stand-in answers the agenda of every
 * scope the page offers, All projects, each team of the home organization,
 * each top-level project and each sub-project, field for field, as the
 * agenda does for the same caller. Over the models the store shapes from
 * the agenda's rows (store/viewRows.ts), it also checks the rules the page
 * still runs on screen (views/teamSync/useSyncMeeting.ts, views/TeamSync.tsx):
 * the walk's rows (lib/teamSync.ts syncRows over every task the answer
 * names) are exactly the agenda's rows, and each walker's Done since
 * (doneSince from their reading point, syncSince) keeps exactly the
 * stored Done tasks that walker finished or reviewed after a hand-off,
 * and Needs an owner lists every ask the answer names.
 *
 * The process runs in New York's time zone, so the client's local days and
 * weeks differ from UTC ones near midnight; vitest runs each file in a
 * process of its own. Northstar runs as Nora (admin), Leo and Ben with
 * stamps planted in a sitting and after one; the small fixture runs every
 * access shape for a user, a guest and a viewer, and the admin. Cases that
 * must fail if a rule drifts compare a drifted rule over the stored tasks
 * with the answer. */

import { getFunctionName } from 'convex/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import type { Doc } from '../../convex/_generated/dataModel'
import { readingBounds, syncSince } from '../../convex/lib/teamSync'
import { AGENDA, type AgendaAnswer, type AgendaScope } from '../../convex/lib/teamSyncAgenda'
import type { ViewRow } from '../../convex/lib/viewReads'
import { SHAPES } from '../../convex/tests/accessShapes.setup'
import {
  as,
  newT,
  type OrgFixture,
  plantIssue,
  plantProject,
  plantSeat,
  type T,
  uuid,
  wholeOf,
  withReadingAdmin,
} from '../../convex/tests/helpers.setup'
import { northstarId, plantNorthstar } from '../../convex/tests/northstar.setup'
import { countOrg } from '../../convex/tests/overviewCounts.setup'
import { withReach } from '../../convex/tests/projectReach.setup'
import { plantBlocks, plantStamp, plantTeam } from '../../convex/tests/teamSyncAgenda.setup'
import type { SyncScope } from '../lib/teamSync'
import type { Whole as Snapshot } from './guard/liveDouble.setup'
import { oracleLevels, oracleStore } from './oracleScope.setup'
import { peopleSettingsStandIn } from './peopleSettingsStandIn.setup'
import { nameEveryone } from './personShown.setup'
import {
  type ForcedSync,
  SYNC_CONTEXT,
  type SyncArgs,
  teamSyncStandIn,
} from './teamSyncStandIn.setup'

vi.hoisted(() => {
  // the client's zone, set before any module reads the clock
  process.env.TZ = 'America/New_York'
  process.env.BETTER_AUTH_SECRET ??= 'team-sync-parity-secret-not-a-deployment-key'
})

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../lib/convex', async () => ({
  convex: network,
  live: (await import('./guard/liveDouble.setup')).liveOver(network),
}))
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** A fresh store whose first delivery is `snap`, with the page's rules
 * and the Overview's clock read from the same store. */
async function start(snap: Snapshot) {
  vi.resetModules()
  vi.stubGlobal('window', { showToast: vi.fn() })
  network.query.mockResolvedValue(null)
  network.mutation.mockResolvedValue(null)
  // the faces the views name come from the server's data, as the store
  // holds nobody but the caller
  network.onUpdate.mockImplementation((ref, args, next) => {
    if (getFunctionName(ref) === 'people:byIds')
      next(peopleSettingsStandIn(snap, 'people:byIds', args))
    else next(structuredClone(snap))
    return () => {}
  })
  const store = await import('./planner')
  await store.initStore()
  await nameEveryone(store.P, snap)
  // the week indexes of the store's own timeline (src/lib/dates.ts)
  const { isoToWeek } = await import('../lib/dates')
  return Object.assign(store.P, {
    rules: await import('../lib/teamSync'),
    args: await import('../views/overview/overviewArgs'),
    // the view rows of the store's own module instance, whose week grid is
    // the store's
    views: await import('./viewRows'),
    weekOf: isoToWeek,
    snap,
  })
}

type Store = Awaited<ReturnType<typeof start>>

/** The store booted for `profile` from their workspace, with the clock at
 * `now` before the store's modules load. */
async function storeOf(t: T, profile: Doc<'profiles'>, now: number): Promise<Store> {
  const snap = await wholeOf(t, profile)
  if (snap === null) throw new Error(`no workspace for ${profile.name}`)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  return await start(snap)
}

const sorted = (ids: Iterable<string>) => [...ids].sort()

/** The agenda's arguments for `profile` and `scope` on the store's clock. */
const argsOf = (P: Store, profile: Doc<'profiles'>, scope: AgendaScope): SyncArgs => ({
  org_id: profile.org_id,
  scope,
  ...P.args.overviewClock(),
})

/** teamSync.agenda for `profile` on the store's clock. */
const agendaOf = (t: T, P: Store, profile: Doc<'profiles'>, scope: AgendaScope) => {
  const args = argsOf(P, profile, scope)
  return as(t, profile).query(api.teamSync.agenda, { ...args, week_starts: [...args.week_starts] })
}

/** What Team sync's stand-in answers `profile` for `scope` from the
 * workspace the store booted from, reading sight and edit rights from that
 * store, as the jsdom fixture does, on `args` when given, with `force`. */
const standInOf = (
  P: Store,
  profile: Doc<'profiles'>,
  scope: AgendaScope,
  args: SyncArgs = argsOf(P, profile, scope),
  force?: ForcedSync,
) =>
  teamSyncStandIn(P.snap, args, {
    ...serverRule(P.snap),
    force,
  })

/** Whether the caller sees and may write a project, as the server judges
 * it over the caller's whole (oracleScope.setup.ts oracleLevels), which
 * the store's own rules no longer derive, holding no project. */
function serverRule(whole: Store['snap']) {
  const levels = oracleLevels(whole)
  return {
    sees: (id: string) => levels.has(id),
    writes: (id: string) => levels.get(id) === 'lead' || levels.get(id) === 'user',
  }
}

/** The scopes the page offers, as the server and the page name them. */
function scopesOf(P: Store): [label: string, server: AgendaScope, page: SyncScope][] {
  const out: [string, AgendaScope, SyncScope][] = [
    ['All projects', { kind: 'all' }, { kind: 'all' }],
  ]
  for (const team of P.teams.filter((x) => x.org === P.homeOrg))
    out.push([
      `team ${team.name}`,
      { kind: 'team', team_id: team.id },
      { kind: 'team', id: team.id },
    ])
  for (const meta of oracleStore(P.snap)
    .visibleProjects()
    .filter((p) => p.org === P.homeOrg)) {
    out.push([
      meta.name,
      { kind: 'project', project_id: meta.id },
      { kind: 'project', id: meta.id },
    ])
    for (const id of meta.children ?? [])
      if (oracleStore(P.snap).canSee(id))
        out.push([
          oracleStore(P.snap).project(id)?.name ?? id,
          { kind: 'project', project_id: id },
          { kind: 'project', id },
        ])
  }
  return out
}

/** The models the store shapes from `rows` (store/viewRows.ts), with the
 * store's own week grid and handles. */
function shapedModels(P: Store, rows: readonly ViewRow[]) {
  const views = P.views.createViewRows(P.weekOf)
  views.take('parity', rows)
  views.beginPaint()
  views.reshape({ handleNow: P.handleNow })
  return rows.map((row) => {
    const it = views.model('parity', row.id)
    if (!it) throw new Error(`no model of ${row.id}`)
    return it
  })
}

/* How many Done since entries expectPageRules compared, by kind, so a case
   can tell the comparison ran. */
const kept = { done: 0, reviewed: 0 }

/** Checks the rules Team sync runs on screen over `answer`, the agenda for
 * `profile`, on the models the store shapes from its rows: the walk's rows
 * (syncRows over every task the answer names, as useSyncMeeting.ts passes
 * them) are exactly the answer's rows, Needs an owner (needsOwner, as
 * TeamOpening.tsx asks it) lists every ask and otherwise only rows, and
 * each walker's Done since
 * (doneSince from syncSince at `now`, as TeamSync.tsx asks it) keeps
 * exactly the stored Done tasks of the answer's sub-projects that the
 * walker finished as assignee, or reviewed after a hand-off, at or after
 * their reading point, newest first. */
function expectPageRules(
  P: Store,
  answer: Extract<AgendaAnswer, { state: 'ok' }>,
  now: number,
  label: string,
) {
  const tasks = shapedModels(P, [...answer.rows, ...answer.asks, ...answer.done])
  const subIds = new Set(answer.sub_projects)
  expect(
    sorted(P.rules.syncRows(tasks, subIds).map((it) => it.uuid)),
    `${label}: the walk's rows`,
  ).toEqual(sorted(answer.rows.map((r) => r.id)))
  // Needs an owner keeps every ask the answer names, and lists nothing
  // else but rows
  const rowIds = new Set(answer.rows.map((r) => r.id))
  const asks = P.rules.needsOwner(tasks, subIds, P.rules.syncDay(now)).map((it) => it.uuid)
  expect(sorted(asks.filter((id) => !rowIds.has(id))), `${label}: Needs an owner`).toEqual(
    sorted(answer.asks.map((r) => r.id)),
  )
  // the stored tasks of the caller's working set, by uuid
  const stored = new Map(P.snap.issues.map((row) => [row.id, row]))
  for (const person of answer.people) {
    const since = syncSince(person.stamp ?? null, now, P.org.weekStart ?? 1)
    const page = P.rules
      .doneSince(person.id, tasks, subIds, since)
      .map((d) => [d.issue.uuid, d.kind])
    const expected = [...stored.values()]
      .filter(
        (row) =>
          row.status === 'done' &&
          !row.has_subtasks &&
          subIds.has(row.project_id) &&
          row.done_at !== undefined &&
          Date.parse(row.done_at) >= since,
      )
      .flatMap((row) =>
        row.assignee_id === person.id
          ? [{ row, kind: 'done' }]
          : row.reviewer_id === person.id && row.review_at !== undefined
            ? [{ row, kind: 'reviewed' }]
            : [],
      )
      .sort(
        (a, b) =>
          Date.parse(b.row.done_at ?? '') - Date.parse(a.row.done_at ?? '') ||
          a.row.num - b.row.num,
      )
      .map(({ row, kind }) => [row.id, kind])
    expect(page, `${label}: Done since of ${person.id}`).toEqual(expected)
    for (const [, kind] of page) kept[kind as 'done' | 'reviewed']++
  }
}

/** Checks that the stand-in answers the agenda of `server` for `profile`
 * field for field, and the page's rules over it (expectPageRules) at
 * `now`, and answers the agenda. */
async function expectMeeting(
  t: T,
  P: Store,
  profile: Doc<'profiles'>,
  server: AgendaScope,
  now: number,
  label: string,
) {
  const answer = await agendaOf(t, P, profile, server)
  if (answer.state !== 'ok') throw new Error(`${label}: ${JSON.stringify(answer)}`)
  expect(standInOf(P, profile, server), `${label}: the stand-in`).toEqual(answer)
  expectPageRules(P, answer, now, label)
  return answer
}

/** Every scope of store `P` for `profile`, compared; answers how many rows,
 * asks, Done tasks and blocked rows they held. */
async function compareAll(t: T, P: Store, profile: Doc<'profiles'>, now: number) {
  const found = { rows: 0, asks: 0, done: 0, blocked: 0, unknown: 0 }
  for (const [label, server] of scopesOf(P)) {
    const ok = await expectMeeting(t, P, profile, server, now, `${profile.name}, ${label}`)
    found.rows += ok.rows.length
    found.asks += ok.asks.length
    found.done += ok.done.length
    found.blocked += ok.rows.filter((r) => r.blocked_by.length > 0).length
    found.unknown += ok.rows.filter((r) => r.delay === 'unknown').length
  }
  return found
}

// ---------------------------------------------------------------- Northstar

describe('Northstar', () => {
  it('answers as the stand-in does, for Nora, Leo and Ben, every scope', async () => {
    const t = newT()
    const { profiles } = await plantNorthstar(t)
    await withReach(t)
    await countOrg(t, profiles[0].org_id)
    const person = async (key: string) => {
      const id = await northstarId(`person:${key}`)
      const p = profiles.find((profile) => profile.id === id)
      if (p === undefined) throw new Error(`no ${key}`)
      return p
    }
    const [nora, leo, ben, aisha, daniel] = await Promise.all(
      ['nora', 'leo', 'ben', 'aisha', 'daniel'].map(person),
    )
    // two days into the dataset's anchor week, 14:00 in New York; Aisha's
    // sitting runs, Daniel's ended this morning
    const now = Date.parse('2026-09-09T18:00:00.000Z')
    await t.run(async (ctx) => {
      for (const [p, stamp] of [
        [aisha, { at: '2026-09-09T17:00:00.000Z', since: '2026-09-01T15:00:00.000Z' }],
        [daniel, { at: '2026-09-09T11:00:00.000Z', since: '2026-09-04T15:00:00.000Z' }],
      ] as const) {
        const row = await ctx.db
          .query('sync_stamps')
          .withIndex('by_profile', (q) => q.eq('profile_id', p.id))
          .unique()
        if (row !== null) await ctx.db.delete(row._id)
        await ctx.db.insert('sync_stamps', { org_id: p.org_id, profile_id: p.id, ...stamp })
      }
    })
    const totals = []
    for (const profile of [nora, leo, ben]) {
      const P = await storeOf(t, profile, now)
      totals.push(await compareAll(t, P, profile, now))
    }
    console.log('Team sync parity over Northstar:', JSON.stringify({ totals, kept }))
    expect(totals[0].rows).toBeGreaterThan(0)
    expect(totals[0].done).toBeGreaterThan(0)
    expect(kept.done).toBeGreaterThan(0)
  })
})

// ----------------------------------------------------------- access shapes

/** The tasks every access case plants over the withOrg fixture for
 * `subject`. FW tracks delay. In FW, PCB, a sibling sub-project and a
 * sub-project of SKNK: rows of the subject and the user, an In Review row
 * the user reviews, scheduled rows with hours, Backlog asks, Done tasks
 * reviewed with and without a hand-off, a group in FW with its subtask,
 * and blocks links from tasks in PCB, the sibling and SKNK to a row in FW,
 * and a team of the user that shares TBED and PCB. The subject's sitting
 * runs, and so does the user's, from another point. */
async function plantCase(t: T, f: OrgFixture, subject: Doc<'profiles'>) {
  const org_id = f.org.id
  const skunk = await plantProject(t, { org_id, type: 'project', parent_id: f.hidden.id })
  const sibling = await plantProject(t, { org_id, type: 'project', parent_id: f.meta.id })
  await t.run((ctx) => ctx.db.patch(f.sub._id, { track_delay: true }))
  const team = await plantTeam(t, org_id, 'Platform', [f.user], [f.meta, f.sub2])
  const task = (project: Doc<'projects'>, fields: Partial<Doc<'issues'>>) =>
    plantIssue(t, { org_id, project_id: project.id, ...fields })
  const week = '2025-12-29'
  const blocked = await task(f.sub, {
    title: 'Blocked in FW',
    assignee_id: subject.id,
    start_week: week,
    end_week: week,
    due_date: '2026-01-02',
    remaining_hours: 50,
  })
  for (const project of [f.sub, f.sub2, sibling, skunk]) {
    await task(project, {
      title: 'The user’s',
      assignee_id: f.user.id,
      start_week: week,
      end_week: week,
      remaining_hours: 30,
    })
    await task(project, {
      title: 'Reviewed by the user',
      status: 'review',
      assignee_id: subject.id,
      reviewer_id: f.user.id,
    })
    await task(project, {
      title: 'An ask',
      status: 'backlog',
      due_date: '2026-01-10',
      priority: 'high',
    })
    await task(project, {
      title: 'Done, handed',
      status: 'done',
      assignee_id: subject.id,
      reviewer_id: f.user.id,
      review_at: '2025-12-31T20:00:00.000Z',
      done_at: '2025-12-31T21:00:00.000Z',
    })
    await task(project, {
      title: 'Done, no hand-off',
      status: 'done',
      assignee_id: subject.id,
      reviewer_id: f.user.id,
      done_at: '2025-12-31T21:00:00.000Z',
    })
    await task(project, {
      title: 'Done long ago',
      status: 'done',
      assignee_id: f.user.id,
      done_at: '2025-12-20T12:00:00.000Z',
    })
    const blocker = await task(project, { title: 'A blocker', status: 'todo' })
    await plantBlocks(t, [[blocker, blocked]])
  }
  const group = await task(f.sub, { title: 'A group', assignee_id: subject.id })
  await task(f.sub, { title: 'Its subtask', parent_id: group.id, assignee_id: f.user.id })
  await task(f.sub, { title: 'Unassigned urgent', priority: 'urgent' })
  await plantStamp(t, subject, {
    at: '2026-01-01T15:30:00.000Z',
    since: '2025-12-24T15:00:00.000Z',
  })
  await plantStamp(t, f.user, { at: '2026-01-01T13:00:00.000Z', since: '2025-12-31T14:00:00.000Z' })
  await withReach(t)
  await countOrg(t, org_id)
  return { team, sibling, skunk, blocked }
}

/** One access case, `shape` planted for a fresh seat of `role`, or the
 * fixture's admin, who reads by grants, without a shape, compared over every scope. */
async function compareShape(
  shape: (typeof SHAPES)[number] | null,
  role: 'user' | 'guest' | 'viewer' | 'admin',
) {
  const t = newT()
  const f = await withReadingAdmin(t)
  const subject =
    role === 'admin' && shape === null
      ? f.admin
      : await plantSeat(t, { org_id: f.org.id, org_role: role, auth_user_id: `auth_${uuid()}` })
  if (shape !== null) await t.run((ctx) => shape[1](ctx, f, subject))
  const planted = await plantCase(t, f, subject)
  // noon in New York on NOW's day, Thursday 1 January 2026
  const now = Date.parse('2026-01-01T17:00:00.000Z')
  const P = await storeOf(t, subject, now)
  if (role === 'guest') {
    // a guest never reaches the page, and the agenda answers alike, as does
    // the stand-in
    for (const [label, server] of scopesOf(P)) {
      expect(await agendaOf(t, P, subject, server), label).toEqual({ state: 'unavailable' })
      expect(standInOf(P, subject, server), label).toEqual({ state: 'unavailable' })
    }
    return { found: null, t, f, P, subject, now, ...planted }
  }
  return { found: await compareAll(t, P, subject, now), t, f, P, subject, now, ...planted }
}

describe('access shapes', () => {
  it('answers as the stand-in does for the fixture’s admin, who reads by grants', async () => {
    kept.done = 0
    kept.reviewed = 0
    const { found } = await compareShape(null, 'admin')
    expect(found?.rows).toBeGreaterThan(0)
    expect(found?.asks).toBeGreaterThan(0)
    expect(found?.done).toBeGreaterThan(0)
    expect(found?.blocked).toBeGreaterThan(0)
    // the user's Done since holds the reviews handed off to them
    expect(kept.done).toBeGreaterThan(0)
    expect(kept.reviewed).toBeGreaterThan(0)
  })

  // an admin's seat is judged by its own rows, as any member's
  for (const role of ['admin', 'user', 'guest', 'viewer'] as const)
    it(`answers as the stand-in does for ${role === 'admin' ? 'an' : 'a'} ${role} in every shape`, async () => {
      let showing = 0
      for (const shape of SHAPES) {
        const { found } = await compareShape(shape, role)
        if ((found?.rows ?? 0) > 0) showing++
      }
      if (role === 'guest') expect(showing).toBe(0)
      else expect(showing).toBeGreaterThan(SHAPES.length / 3)
    })
})

// ------------------------------------------------- the rules that must hold

describe('the rules that must hold', () => {
  it('keeps human reviews and normal week hours while hiding current personal agent work and private assignments', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const org_id = f.org.id
    const assistant = await plantSeat(t, {
      org_id,
      name: 'Release editor',
      kind: 'agent',
      personal_owner_id: f.user.id,
      plannable_hours: undefined,
    })
    const assigned = { assignee_id: f.user.id, assignee_agent_id: assistant.id }
    const reviewing = {
      assignee_id: f.admin.id,
      reviewer_id: f.user.id,
      reviewer_agent_id: assistant.id,
    }
    const review = { status: 'review', review_at: '2026-01-01T12:00:00.000Z' } as const
    const done = { ...review, status: 'done', done_at: '2026-01-01T13:00:00.000Z' } as const
    const week = { start_week: '2025-12-29', end_week: '2025-12-29' }
    const stored = new Map<string, Doc<'issues'>>()
    const add = async (title: string, fields: Partial<Doc<'issues'>>) => {
      const task = await plantIssue(t, { org_id, project_id: f.sub.id, title, ...fields })
      stored.set(task.id, task)
      return task
    }
    const draft = await add('Draft release notes', { ...assigned, ...week, remaining_hours: 6 })
    await add('Check references', { ...assigned, ...review })
    await add('Check formatting', { ...reviewing, ...review, ...week, remaining_hours: 2 })
    await add('Prepare checklist', { ...reviewing, status: 'progress' })
    const signoff = await add('Approve changes', {
      ...assigned,
      ...review,
      reviewer_id: f.admin.id,
    })
    await add('Verify links', { assignee_id: f.agent.id })
    await add('Confirm date', { assignee_id: f.user.id, ...week, remaining_hours: 1 })
    await add('Edit summary', { ...assigned, ...done, reviewer_id: f.admin.id })
    await add('Publish fixes', { ...reviewing, ...done })
    await plantBlocks(t, [[draft, signoff]])
    const compare = async () => {
      const P = await storeOf(t, f.admin, Date.parse('2026-01-01T17:00:00.000Z'))
      // wholeOf strips private assignments before the stand-in can check them.
      for (const row of P.snap.issues) {
        const task = stored.get(row.id)
        if (task?.assignee_agent_id) row.assignee_agent_id = task.assignee_agent_id
        if (task?.reviewer_agent_id) row.reviewer_agent_id = task.reviewer_agent_id
      }
      const scope = { kind: 'project', project_id: f.sub.id } as const
      const answer = await agendaOf(t, P, f.admin, scope)
      if (answer.state !== 'ok') throw new Error(answer.state)
      expect(standInOf(P, f.admin, scope)).toEqual(answer)
      expect(JSON.stringify(answer)).not.toContain(assistant.id)
      return answer
    }
    const active = await compare()
    expect(active.rows.map((r) => r.title)).toEqual([
      'Prepare checklist',
      'Approve changes',
      'Verify links',
      'Confirm date',
    ])
    expect(active.rows.find((r) => r.id === signoff.id)?.blocked_by).toEqual([`QN-${draft.num}`])
    expect(active.done.map((r) => r.title)).toEqual(['Publish fixes'])
    expect(active.people.find((p) => p.id === f.user.id)?.week).toEqual({ state: 'ok', hours: 9 })

    await t.run((ctx) => ctx.db.patch(assistant._id, { active: false }))
    const retired = await compare()
    expect(retired.rows).toHaveLength(7)
    expect(retired.done.map((r) => r.title)).toEqual(['Edit summary', 'Publish fixes'])
  })

  it('differs from a Backlog task or a group taken as a row, from a review without its hand-off, from a fallback to All projects and from a blocker past sight', async () => {
    const { t, f, P, subject, now, blocked } = await compareShape(null, 'admin')
    const answer = await agendaOf(t, P, subject, { kind: 'project', project_id: f.meta.id })
    if (answer.state !== 'ok') throw new Error(answer.state)
    const rows = sorted(answer.rows.map((r) => r.id))
    // the stored tasks of the agenda's sub-projects, which a drifted rule
    // reads
    const subs = new Set(answer.sub_projects)
    const parents = new Set(P.snap.issues.flatMap((row) => (row.parent_id ? [row.parent_id] : [])))
    const inScope = (row: { project_id: string }) => subs.has(row.project_id)
    const open = ['todo', 'progress', 'review']
    // a Backlog task as a row
    const withBacklog = P.snap.issues.filter(
      (row) => inScope(row) && [...open, 'backlog'].includes(row.status) && !parents.has(row.id),
    )
    expect(sorted(withBacklog.map((row) => row.id))).not.toEqual(rows)
    // a group as a row
    const withGroups = P.snap.issues.filter((row) => inScope(row) && open.includes(row.status))
    expect(sorted(withGroups.map((row) => row.id))).not.toEqual(rows)
    // a review counted without its hand-off: the user's Done since on
    // screen keeps fewer reviews than a rule that drops the hand-off
    const user = answer.people.find((p) => p.id === f.user.id)
    if (!user) throw new Error('the user walks')
    const since = syncSince(user.stamp ?? null, now, P.org.weekStart ?? 1)
    const reviewed = P.rules
      .doneSince(f.user.id, shapedModels(P, answer.done), subs, since)
      .filter((d) => d.kind === 'reviewed')
    const drifted = P.snap.issues.filter(
      (row) =>
        inScope(row) &&
        row.status === 'done' &&
        row.reviewer_id === f.user.id &&
        row.assignee_id !== f.user.id &&
        row.done_at !== undefined &&
        Date.parse(row.done_at) >= since,
    )
    expect(reviewed.length).toBeGreaterThan(0)
    expect(drifted.length).toBeGreaterThan(reviewed.length)
    // a scope the page would answer as All projects: the agenda and the
    // stand-in answer unavailable, where a stand-in that fell back would
    // answer All projects' meeting, an ok one here
    const unknown = uuid()
    const refused = await agendaOf(t, P, subject, { kind: 'team', team_id: unknown })
    expect(refused).toEqual({ state: 'unavailable' })
    expect(standInOf(P, subject, { kind: 'team', team_id: unknown })).toEqual(refused)
    expect(standInOf(P, subject, { kind: 'all' }).state).toBe('ok')
    // the stand-in's context bound is the agenda's
    expect(SYNC_CONTEXT).toBe(AGENDA.context)
    // a blocker read past sight, as the stored links name one in SKNK's
    // sub-project, which the admin sees, so read as the viewer instead
    const viewer = f.viewer
    const V = await storeOf(t, viewer, now)
    const theirs = await agendaOf(t, V, viewer, { kind: 'project', project_id: f.meta.id })
    if (theirs.state !== 'ok') throw new Error(theirs.state)
    const row = theirs.rows.find((r) => r.id === blocked.id)
    const stored = await t.run(async (ctx) => {
      const links = await ctx.db
        .query('issue_links')
        .withIndex('by_target', (q) => q.eq('target_id', blocked.id))
        .collect()
      const keys: string[] = []
      for (const link of links) {
        const source = await ctx.db
          .query('issues')
          .withIndex('by_uuid', (q) => q.eq('id', link.source_id))
          .unique()
        if (source !== null) keys.push(`QN-${source.num}`)
      }
      return keys
    })
    expect(row?.blocked_by.length).toBeLessThan(stored.length)
    expect(sorted(row?.blocked_by ?? [])).not.toEqual(sorted(stored))
  })

  it('differs from a stand-in that reads its floors from UTC midnights or adds a week up without rounding', async () => {
    const { t, f, subject, now } = await compareShape(null, 'admin')
    // Carol has no stamp, so she reads from the local midnight of the
    // working day before today, Wednesday 31 December in New York, which is
    // 05:00 UTC. She finished a task at 02:00 UTC, between the two
    // midnights, and holds 10 hours over this week and the next two.
    const carol = await plantSeat(t, {
      org_id: f.org.id,
      org_role: 'user',
      auth_user_id: `auth_${uuid()}`,
      name: 'Carol',
    })
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      title: 'Carol’s spread',
      assignee_id: carol.id,
      start_week: '2025-12-29',
      end_week: '2026-01-12',
      remaining_hours: 10,
    })
    const late = await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      title: 'Done before the local midnight',
      status: 'done',
      assignee_id: carol.id,
      done_at: '2025-12-31T02:00:00.000Z',
    })
    await withReach(t)
    await countOrg(t, f.org.id)
    const P = await storeOf(t, subject, now)
    const scope = { kind: 'project', project_id: f.meta.id } as const
    const answer = await agendaOf(t, P, subject, scope)
    if (answer.state !== 'ok') throw new Error(answer.state)
    expect(standInOf(P, subject, scope)).toEqual(answer)
    expect(answer.done.map((r) => r.id)).not.toContain(late.id)
    // floors from UTC midnights take the task in, which must fail
    const args = argsOf(P, subject, scope)
    const utc = (ms: number) => {
      const d = new Date(ms)
      return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
    }
    const drifted = {
      ...args,
      week_starts: args.week_starts.map(utc),
      week_end: utc(args.week_end),
    }
    expect(readingBounds(null, drifted).floor).toBeLessThan(readingBounds(null, args).floor)
    const fromUtc = standInOf(P, subject, scope, drifted)
    if (fromUtc.state !== 'ok') throw new Error(fromUtc.state)
    expect(fromUtc.done.map((r) => r.id)).toContain(late.id)
    expect(fromUtc).not.toEqual(answer)
    // a third of 10 hours is not a whole tenth: the answer rounds it once,
    // and a week left unrounded must fail
    const week = answer.people.find((p) => p.id === carol.id)?.week
    expect(week).toEqual({ state: 'ok', hours: 3.3 })
    expect(week).not.toEqual({ state: 'ok', hours: 10 / 3 })
  })

  it('refuses past a lowered ceiling as the agenda does, over_ceiling from rows, asks and certain Done tasks and over_budget where only those the floor reads pass it', async () => {
    const { t, f, subject, now } = await compareShape(null, 'admin')
    // a Done task after the subject's latest reading point, the start of
    // their sitting, so certain; the case's other Done tasks are older and
    // only their reading floors read them
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      title: 'Done in the sitting',
      status: 'done',
      assignee_id: subject.id,
      done_at: '2026-01-01T16:00:00.000Z',
    })
    await withReach(t)
    await countOrg(t, f.org.id)
    const P = await storeOf(t, subject, now)
    const scope = { kind: 'project', project_id: f.meta.id } as const
    const whole = await agendaOf(t, P, subject, scope)
    if (whole.state !== 'ok') throw new Error(whole.state)
    const fixed = whole.rows.length + whole.asks.length
    // the agenda's module as the server reads it after the store's reset
    const { AGENDA: agenda } = await import('../../convex/lib/teamSyncAgenda')
    const was = agenda.ceiling
    const states = new Map<number, string>()
    try {
      for (let ceiling = fixed - 1; ceiling <= fixed + whole.done.length; ceiling++) {
        agenda.ceiling = ceiling
        const real = await agendaOf(t, P, subject, scope)
        expect(
          standInOf(P, subject, scope, argsOf(P, subject, scope), { ceiling }),
          `ceiling ${ceiling}`,
        ).toEqual(real)
        states.set(ceiling, real.state)
      }
    } finally {
      agenda.ceiling = was
    }
    // past the rows and asks; at them, the certain Done task passes it, which
    // a stand-in that judged the floors first would answer over_budget
    expect(states.get(fixed - 1)).toBe('over_ceiling')
    expect(states.get(fixed)).toBe('over_ceiling')
    expect([...states.values()]).toContain('over_budget')
    expect(states.get(fixed + whole.done.length)).toBe('ok')
  })
})
