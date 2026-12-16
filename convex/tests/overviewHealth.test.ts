import { afterEach, describe, expect, it } from 'vitest'
import { api } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { OWN_READS } from '../lib/access'
import { nameKey } from '../lib/nameKey'
import { type HealthAnswer, type HealthRow, OVERVIEW, readHealth } from '../lib/overview'
import { NEEDS, type NeedsAnswer, readNeeds } from '../lib/overviewNeeds'
import { OWNER_LOADS } from '../lib/ownerLoads'
import { plantTasks } from './board.setup'
import {
  as,
  expectRefusal,
  NOW,
  newT,
  plantIssue,
  plantProject,
  plantSeat,
  type T,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import {
  DAY,
  measured,
  mixOf,
  PLANTED_AT,
  plantPeople,
  plantShared,
  shift,
  type Took,
  weeksOf,
} from './overview.setup'
import { countOrg } from './overviewCounts.setup'
import { withReach } from './projectReach.setup'

process.env.BETTER_AUTH_SECRET ??= 'overview-health-test-secret-not-a-deployment-key'

const DEFAULT_OVERVIEW = structuredClone(OVERVIEW)
const DEFAULT_OWN_READS = structuredClone(OWN_READS)
const DEFAULT_OWNER_LOADS = structuredClone(OWNER_LOADS)
afterEach(() => {
  Object.assign(OVERVIEW, structuredClone(DEFAULT_OVERVIEW))
  Object.assign(OWN_READS, structuredClone(DEFAULT_OWN_READS))
  Object.assign(OWNER_LOADS, structuredClone(DEFAULT_OWNER_LOADS))
})

const WEEKS = weeksOf(DAY)

const MINE = { kind: 'mine' } as const
const ASK = {
  scope: MINE,
  ...WEEKS,
  sort: 'late',
  dir: 'desc',
  limit: 10,
  open_only: true,
} as const

const mine = (t: T, me: Doc<'profiles'>, limit = 10) =>
  as(t, me).query(api.overview.health, { ...ASK, limit })

const scopeOf = (me: Doc<'profiles'>, p: Doc<'projects'>) => ({
  org_id: me.org_id,
  project_id: p.id,
})

function tableOf(answer: NeedsAnswer): HealthAnswer {
  if (answer.state !== 'ok') return answer
  if (!answer.health) throw new Error('missing Sub-projects')
  return answer.health
}

const subProjects = async (t: T, me: Doc<'profiles'>, project: Doc<'projects'>) =>
  tableOf(
    await as(t, me).query(api.overview.needs, {
      scope: scopeOf(me, project),
      ...WEEKS,
      kind: 'all',
      limit: NEEDS.first,
    }),
  )

/** `answer` when it is ok, else a failure naming it. */
function okOf(answer: HealthAnswer): Extract<HealthAnswer, { state: 'ok' }> {
  if (answer.state !== 'ok') throw new Error(JSON.stringify(answer))
  return answer
}

/** The rows' names, in order. */
const names = (answer: HealthAnswer) => okOf(answer).rows.map((r) => r.name)

/** The row named `name`. */
function rowOf(answer: HealthAnswer, name: string): HealthRow {
  const row = okOf(answer).rows.find((r) => r.name === name)
  if (row === undefined) throw new Error(`no row ${name} in ${JSON.stringify(answer)}`)
  return row
}

/** A row's leaves, whatever their status. */
const leavesOf = (row: HealthRow) =>
  row.counts.state === 'ok' ? Object.values(row.counts.leaves).reduce((n, c) => n + c, 0) : null

/** A sub-project of `top` that tracks delay, named `name`. */
const subOf = (
  t: T,
  top: Doc<'projects'>,
  name: string,
  over: Partial<Doc<'projects'>> = {},
): Promise<Doc<'projects'>> =>
  plantProject(t, {
    org_id: top.org_id,
    type: 'project',
    parent_id: top.id,
    name,
    name_key: nameKey(name),
    track_delay: true,
    archive_state: 'live',
    ...over,
  })

/** A task of `owner` in `project` that its load projects late: 200 hours
 * at 40 a week from DAY's week, due in ten days. */
const projectedLate = (t: T, project: Doc<'projects'>, owner: Doc<'profiles'>, title: string) =>
  plantIssue(t, {
    org_id: project.org_id,
    project_id: project.id,
    title,
    assignee_id: owner.id,
    start_week: DAY,
    end_week: shift(DAY, 7),
    due_date: shift(DAY, 10),
    remaining_hours: 200,
    remaining_set_at: `${DAY}T12:00:00.000Z`,
  })

/** `profiles` in owner id order, as the verdicts read them. */
const byIdOrder = (profiles: Doc<'profiles'>[]) =>
  [...profiles].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

// ----------------------------------------------------------------- arguments

describe('arguments', () => {
  it('accepts limits from 1 to 200 and refuses other limits', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    for (const limit of [0, -1, 201, 1.5, Number.NaN])
      await expectRefusal(mine(t, f.user, limit), 'bad_request', /limit/)
    for (const limit of [1, 200])
      expect(await mine(t, f.user, limit)).toMatchObject({ state: 'ok', total: 0, rows: [] })
  })
})

describe('access', () => {
  it('answers unavailable alike for every scope the caller does not hold', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const other = await withReadingAdmin(t)
    const me = await plantSeat(t, {
      org_id: f.org.id,
      org_role: 'user',
      auth_user_id: `auth_${uuid()}`,
    })
    const archived = await plantProject(t, {
      org_id: f.org.id,
      type: 'project',
      parent_id: f.meta.id,
      archived_at: NOW,
    })
    const loose = await plantProject(t, { org_id: f.org.id, type: 'project' })
    await countOrg(t, f.org.id)
    for (const [label, who, scope] of [
      ['no such project', me, { org_id: f.org.id, project_id: uuid() }],
      ["another organization's", me, { org_id: f.org.id, project_id: other.sub.id }],
      ['a hidden project', me, scopeOf(me, f.sub)],
      ['a hidden top-level project', me, scopeOf(me, f.meta)],
      ['an archived sub-project', f.admin, scopeOf(f.admin, archived)],
      ['a top-level project that is not a meta', f.admin, scopeOf(f.admin, loose)],
      ['no seat', f.admin, { org_id: other.org.id, project_id: other.sub.id }],
    ] as const)
      expect(
        await as(t, who).query(api.overview.needs, {
          scope,
          ...WEEKS,
          kind: 'all',
          limit: NEEDS.first,
        }),
        label,
      ).toEqual({ state: 'unavailable' })
  })

  it("answers unavailable with access_unchecked where a bound of the caller's own reads stopped a check", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const me = await plantSeat(t, {
      org_id: f.org.id,
      accepted_at: NOW,
      auth_user_id: `auth_${uuid()}`,
    })
    await t.run(async (ctx) => {
      await ctx.db.insert('project_access', {
        project_id: f.sub.id,
        profile_id: me.id,
        level: 'user',
      })
      await ctx.db.insert('team_members', {
        team_id: f.team.id,
        profile_id: me.id,
        is_leader: false,
      })
      await ctx.db.insert('project_team_access', {
        project_id: f.sub2.id,
        team_id: f.team.id,
        level: 'user',
      })
    })
    await plantIssue(t, { org_id: f.org.id, project_id: f.sub2.id, assignee_id: me.id })
    await countOrg(t, f.org.id)
    expect((await subProjects(t, me, f.meta)).state).toBe('ok')
    Object.assign(OWN_READS, { projectShares: 0, rows: 0, lookups: 0, teamReads: 0, navRows: 0 })
    for (const got of [await subProjects(t, me, f.meta), await mine(t, me)])
      expect(got).toEqual({
        state: 'unavailable',
        reason: 'access_unchecked',
        message: expect.stringContaining('could not finish checking which projects you can see'),
      })
  })

  it('gives a hidden or archived sub-project no row or count', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    // a member who sees FW only
    const me = await plantSeat(t, {
      org_id: f.org.id,
      org_role: 'user',
      auth_user_id: `auth_${uuid()}`,
    })
    await t.run((ctx) =>
      ctx.db.insert('project_access', { project_id: f.sub.id, profile_id: me.id, level: 'user' }),
    )
    const archived = await subOf(t, f.meta, 'Archived workstream', {
      archived_at: NOW,
      archive_state: 'listed',
    })
    for (const project of [f.sub, f.sub2, archived])
      await plantIssue(t, { org_id: f.org.id, project_id: project.id, assignee_id: me.id })
    await countOrg(t, f.org.id)
    const held = okOf(await subProjects(t, me, f.meta))
    expect(held.rows.map((r) => r.name)).toEqual(['Firmware'])
    expect(held.total).toBe(1)
    expect(leavesOf(rowOf(held, 'Firmware'))).toBe(1)
    // My view counts the person's own tasks only where they can see them
    const view = okOf(await mine(t, me))
    expect(view.rows.map((r) => [r.name, leavesOf(r)])).toEqual([['Testbed platform', 1]])
    // the admin sees PCB, never the archived sub-project
    expect(names(await subProjects(t, f.admin, f.meta))).toEqual(['Board rev', 'Firmware'])
  })

  it("keeps an admin's My view to their own tasks, never a whole project's", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id, assignee_id: f.user.id })
    await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id, assignee_id: f.user.id })
    await plantIssue(t, { org_id: f.org.id, project_id: f.sub2.id, assignee_id: f.admin.id })
    // a project with only other people's tasks, which the admin sees whole
    const others = await plantProject(t, { org_id: f.org.id, name: 'Others', lead_id: f.user.id })
    const otherSub = await subOf(t, others, 'Their work')
    await plantIssue(t, { org_id: f.org.id, project_id: otherSub.id, assignee_id: f.user.id })
    await countOrg(t, f.org.id)
    const view = okOf(await mine(t, f.admin))
    expect(view.rows.map((r) => [r.name, leavesOf(r)])).toEqual([['Testbed platform', 1]])
    expect(view.total).toBe(1)
    const theirs = okOf(await mine(t, f.user))
    expect(theirs.rows.map((r) => [r.name, leavesOf(r)])).toEqual([
      ['Others', 1],
      ['Testbed platform', 2],
    ])
  })

  it("gives a guest and a Viewer the rows their summary counts, and their own work's figures", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    for (const [i, project] of [f.sub, f.sub2].entries())
      for (let k = 0; k <= i; k++)
        await plantIssue(t, {
          org_id: f.org.id,
          project_id: project.id,
          status: k ? 'done' : 'todo',
        })
    await countOrg(t, f.org.id)
    for (const me of [f.guest, f.viewer]) {
      const scope = { kind: 'project' as const, ...scopeOf(me, f.meta) }
      const table = okOf(await subProjects(t, me, f.meta))
      const summary = await as(t, me).query(api.overview.summary, { scope, day: DAY })
      if (summary.state !== 'ok' || summary.counts.state !== 'ok')
        throw new Error(JSON.stringify(summary))
      expect(table.rows.map((r) => r.project_id).sort()).toEqual(
        [...(summary.sub_projects ?? [])].sort(),
      )
      expect(table.rows.reduce((n, r) => n + (leavesOf(r) ?? 0), 0)).toBe(
        Object.values(summary.counts.leaves).reduce((n, c) => n + c, 0),
      )
      expect(table.rows.every((r) => r.delays.state === 'ok')).toBe(true)
    }
  })
})

// ----------------------------------------------------------------------- rows

describe('rows', () => {
  it('includes empty sub-projects but omits projects where I own only a group', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id, assignee_id: f.admin.id })
    // a project where the admin holds only a group, whose subtask is the user's
    // the admin, who reads the table, leads the projects planted here, as
    // admin status alone shows none
    const groups = await plantProject(t, {
      org_id: f.org.id,
      name: 'Groups only',
      lead_id: f.admin.id,
    })
    const groupSub = await subOf(t, groups, 'Group work')
    const group = await plantIssue(t, {
      org_id: f.org.id,
      project_id: groupSub.id,
      title: 'A group of mine',
      assignee_id: f.admin.id,
    })
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: groupSub.id,
      parent_id: group.id,
      assignee_id: f.user.id,
    })
    // a project with only other people's work
    const theirs = await plantProject(t, {
      org_id: f.org.id,
      name: 'Not mine',
      lead_id: f.admin.id,
    })
    const theirSub = await subOf(t, theirs, 'Their work')
    await plantIssue(t, { org_id: f.org.id, project_id: theirSub.id, assignee_id: f.user.id })
    await countOrg(t, f.org.id)
    // PCB holds no task and is a row all the same
    const project = okOf(await subProjects(t, f.admin, f.meta))
    expect(project.rows.map((r) => [r.name, leavesOf(r)])).toEqual([
      ['Board rev', 0],
      ['Firmware', 1],
    ])
    expect(project.rows.map((r) => r.lead_id)).toEqual([f.user.id, f.user.id])
    const view = okOf(await mine(t, f.admin))
    expect(view.rows.map((r) => [r.name, leavesOf(r)])).toEqual([['Testbed platform', 1]])
  })
})

describe('open only', () => {
  it("leaves out My view's projects where none of the person's tasks is left, and counts only the rest", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id, assignee_id: f.admin.id })
    const finished = await plantProject(t, {
      org_id: f.org.id,
      name: 'Finished',
      lead_id: f.admin.id,
    })
    const finishedSub = await subOf(t, finished, 'Wrapped up')
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: finishedSub.id,
      assignee_id: f.admin.id,
      status: 'done',
      done_at: PLANTED_AT,
    })
    await countOrg(t, f.org.id)
    const open = okOf(await mine(t, f.admin))
    expect(open.rows.map((r) => r.name)).toEqual(['Testbed platform'])
    expect(open.total).toBe(1)
  })

  it('lists no project as holding work left while the counts that say which do are not given', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const other = await withReadingAdmin(t)
    const there = await plantSeat(t, {
      org_id: other.org.id,
      org_role: 'admin',
      auth_user_id: f.user.auth_user_id,
    })
    await t.run((ctx) =>
      ctx.db.insert('project_access', {
        project_id: other.meta.id,
        profile_id: there.id,
        level: 'user',
      }),
    )
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      assignee_id: f.user.id,
      status: 'done',
      done_at: PLANTED_AT,
    })
    await plantIssue(t, { org_id: other.org.id, project_id: other.sub.id, assignee_id: there.id })
    await countOrg(t, f.org.id)
    const ask = () => mine(t, f.user)
    expect(okOf(await ask())).toMatchObject({ rows: [], total: 0, uncounted: 'counting' })
    await countOrg(t, other.org.id)
    const counted = okOf(await ask())
    expect(counted.rows.map((r) => r.project_id)).toEqual([other.meta.id])
    expect(counted.uncounted).toBeUndefined()
  })
})

// -------------------------------------------------------------------- figures

describe('figures', () => {
  it("counts each row's leaves, paused leaves, Left, Late and Behind plan from its tasks", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    await t.run((ctx) => ctx.db.patch(f.sub._id, { track_delay: true }))
    const task = (fields: Partial<Doc<'issues'>>, project = f.sub) =>
      plantIssue(t, {
        org_id: f.org.id,
        project_id: project.id,
        created_at: PLANTED_AT,
        ...fields,
      })
    await task({ title: 'Overdue', due_date: shift(DAY, -3) })
    await task({ title: 'Behind', start_week: shift(DAY, -14), end_week: shift(DAY, -7) })
    await task({ title: 'Paused leaf', paused: true })
    const pausedGroup = await task({ title: 'Paused group', paused: true })
    await task({ title: 'Under the paused group', parent_id: pausedGroup.id })
    await task({ title: 'Done', status: 'done', done_at: NOW })
    await task({ title: 'Done past due', status: 'done', done_at: NOW, due_date: shift(DAY, -5) })
    await task({ title: 'A tenth', remaining_hours: 0.1 })
    await task({ title: 'Two tenths', status: 'progress', remaining_hours: 0.2 })
    const lateGroup = await task({ title: 'Late group', due_date: shift(DAY, -2) })
    await task({ title: 'Under the late group', parent_id: lateGroup.id })
    await task({ title: 'Overdue, no tracking', due_date: shift(DAY, -3) }, f.sub2)
    await countOrg(t, f.org.id)
    const answer = await subProjects(t, f.admin, f.meta)
    expect(rowOf(answer, 'Firmware')).toMatchObject({
      counts: {
        state: 'ok',
        leaves: { backlog: 0, todo: 6, progress: 1, review: 0, done: 2 },
        paused: 1,
        left_tenths: 3,
      },
      delays: { state: 'ok', late: 2, behind: 1 },
    })
    expect(rowOf(answer, 'Board rev')).toMatchObject({
      counts: { state: 'ok', leaves: { todo: 1 }, paused: 0, left_tenths: 0 },
      delays: { state: 'ok', late: 0, behind: 0 },
    })
    // most Late first
    expect(names(answer)).toEqual(['Firmware', 'Board rev'])
  })

  it("answers My view's own figures, Left added up in tenths across sub-projects", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const assigned = { assignee_id: f.user.id }
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      remaining_hours: 0.1,
      ...assigned,
    })
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub2.id,
      remaining_hours: 0.2,
      ...assigned,
    })
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      remaining_hours: 5,
      assignee_id: f.admin.id,
    })
    await countOrg(t, f.org.id)
    const row = rowOf(await mine(t, f.user), 'Testbed platform')
    expect(row.counts).toMatchObject({ state: 'ok', left_tenths: 3, leaves: { todo: 2 } })
    // the page shows 0.3 h; hours added up per sub-project would not
    expect(row.counts.state === 'ok' && row.counts.left_tenths / 10).toBe(0.3)
    expect(0.1 + 0.2).not.toBe(0.3)
  })
})

// ---------------------------------------------------------------------- order

describe('order', () => {
  it('breaks Late ties by the bytes of the name key, then by project id', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    for (const name of ['Pilot', 'Ørsted', 'Same', 'Same', 'alpha', 'Beta'])
      await subOf(t, f.meta, name)
    await countOrg(t, f.org.id)
    const table = okOf(await subProjects(t, f.admin, f.meta))
    expect(names(table)).toEqual([
      'alpha',
      'Beta',
      'Board rev',
      'Firmware',
      'Pilot',
      'Same',
      'Same',
      'Ørsted',
    ])
    const same = table.rows.filter((r) => r.name === 'Same').map((r) => r.project_id)
    expect(same).toEqual([...same].sort())
  })
})

// ---------------------------------------------------------------- the fallback

/** withOrg with FW and PCB tracking delay, counted, and in FW a task of
 * the lower of the user's and the admin's ids that its load projects late,
 * in PCB one of the higher. */
async function twoOwners() {
  const t = newT()
  const f = await withReadingAdmin(t)
  for (const p of [f.sub, f.sub2]) await t.run((ctx) => ctx.db.patch(p._id, { track_delay: true }))
  const [low, high] = byIdOrder([f.user, f.admin]) as [Doc<'profiles'>, Doc<'profiles'>]
  await projectedLate(t, f.sub, low, 'The lower owner’s')
  await projectedLate(t, f.sub2, high, 'The higher owner’s')
  await countOrg(t, f.org.id)
  return { t, f, low, high }
}

describe('the name fallback', () => {
  it("sorts a guest's table by name when a row beyond the cap needs a second owner", async () => {
    const { t, f } = await twoOwners()
    const got = okOf(await subProjects(t, f.guest, f.meta))
    expect(got.sort).toEqual({ key: 'name', dir: 'asc', by_name: 'delays', missing: 'loads' })
    expect(names(got)).toEqual(['Board rev', 'Firmware'])
    expect(rowOf(got, 'Firmware').delays).toEqual({ state: 'ok', late: 1, behind: 0 })
    expect(rowOf(got, 'Board rev').delays).toEqual({ state: 'unavailable', reason: 'loads' })
    // staff read both owners
    const staff = okOf(await subProjects(t, f.user, f.meta))
    expect(staff.sort).toEqual({ key: 'late', dir: 'desc' })
    expect(staff.rows.map((r) => r.delays)).toEqual([
      { state: 'ok', late: 1, behind: 0 },
      { state: 'ok', late: 1, behind: 0 },
    ])
    // the order says why also where the row without its delays is past the
    // rows returned
    await t.run((ctx) => ctx.db.patch(f.sub2._id, { name: 'Zulu rev' }))
    Object.assign(OVERVIEW, { healthRows: 1 })
    const cut = okOf(await subProjects(t, f.guest, f.meta))
    expect(cut.rows.map((r) => [r.name, r.delays.state])).toEqual([['Firmware', 'ok']])
    expect(cut.sort).toEqual({ key: 'name', dir: 'asc', by_name: 'delays', missing: 'loads' })
  })

  it("sorts staff's table by name where an owner's load passes the owner reader's bounds", async () => {
    const { t, f, low } = await twoOwners()
    await projectedLate(t, f.sub, low, 'More of the lower owner’s')
    Object.assign(OWNER_LOADS, { open: 1 })
    const got = okOf(await subProjects(t, f.admin, f.meta))
    expect(got.sort).toEqual({ key: 'name', dir: 'asc', by_name: 'delays', missing: 'loads' })
    expect(got.rows.map((r) => r.delays.state)).toEqual(['unavailable', 'unavailable'])
  })

  it("answers every judged row's delays unavailable past the budget, and sorts by name", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    await t.run((ctx) => ctx.db.patch(f.sub._id, { track_delay: true }))
    await plantTasks(t, f.sub, 30, (i) => ({
      title: `Task ${i}`,
      due_date: shift(DAY, i - 15),
      assignee_id: f.admin.id,
    }))
    await countOrg(t, f.org.id)
    const profiles = new Map([[f.admin.org_id, f.admin]])
    const read = () => measured(t, (ctx) => readHealth(ctx, profiles, ASK))
    const whole = await read()
    expect(okOf(whole.answer).sort).toEqual({ key: 'late', dir: 'desc' })
    // a budget that holds the rows and the counts but not the delays
    Object.assign(OVERVIEW.reads, { ranges: whole.took.ranges - 20 })
    const got = okOf((await read()).answer)
    expect(got.sort).toEqual({ key: 'name', dir: 'asc', by_name: 'delays', missing: 'budget' })
    expect(got.rows.map((r) => [r.counts.state, r.delays])).toEqual([
      ['ok', { state: 'unavailable', reason: 'budget' }],
    ])
  })
})

async function ownProject(t: T, owner: Doc<'profiles'>, name: string) {
  const top = await plantProject(t, { org_id: owner.org_id, name, lead_id: owner.id })
  return await subOf(t, top, `${name} work`)
}

describe('the cut and the cap', () => {
  it('answers the first projects with work left up to the cap, and gives the full total', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    for (let i = 0; i < 30; i++) {
      const sub = await ownProject(t, f.admin, `Part ${String(i).padStart(2, '0')}`)
      await plantIssue(t, { org_id: f.org.id, project_id: sub.id, assignee_id: f.admin.id })
    }
    await countOrg(t, f.org.id)
    const all = okOf(await mine(t, f.admin, 30))
    expect(all).toMatchObject({ total: 30, most: OVERVIEW.healthRows })
    const first = okOf(await mine(t, f.admin))
    expect(names(first)).toEqual(names(all).slice(0, 10))
    expect(first.total).toBe(30)
    Object.assign(OVERVIEW, { healthRows: 5 })
    await expectRefusal(mine(t, f.admin, 6), 'bad_request', /limit/)
    const capped = okOf(await mine(t, f.admin, 5))
    expect(capped).toMatchObject({ total: 30, most: 5 })
    expect(names(capped)).toEqual(['Part 00', 'Part 01', 'Part 02', 'Part 03', 'Part 04'])
  })
})

describe('continuation', () => {
  it('moves a row whose Late changed in the next answer, with no row twice', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const task = (p: Doc<'projects'>, days: number) =>
      plantIssue(t, {
        org_id: f.org.id,
        project_id: p.id,
        assignee_id: f.admin.id,
        due_date: shift(DAY, days),
      })
    const first = await ownProject(t, f.admin, 'Firmware')
    const second = await ownProject(t, f.admin, 'Board rev')
    const third = await ownProject(t, f.admin, 'Third')
    await task(first, -1)
    await task(first, -2)
    await task(second, -1)
    const later = [await task(third, 30), await task(third, 31), await task(third, 32)]
    await countOrg(t, f.org.id)
    expect(names(await mine(t, f.admin, 2))).toEqual(['Firmware', 'Board rev'])
    for (const row of later)
      await t.run((ctx) => ctx.db.patch(row._id, { due_date: shift(DAY, -4) }))
    const next = okOf(await mine(t, f.admin, 2))
    expect(next.rows.map((r) => [r.name, r.delays])).toEqual([
      ['Third', { state: 'ok', late: 3, behind: 0 }],
      ['Firmware', { state: 'ok', late: 2, behind: 0 }],
    ])
    const all = okOf(await mine(t, f.admin, 3))
    expect(new Set(all.rows.map((r) => r.project_id)).size).toBe(3)
    expect(all.total).toBe(3)
  })
})

// ------------------------------------------------------------- owner reads

describe('owner reads', () => {
  /** Three owners in owner id order, each with a task their load projects
   * late in a sub-project of their own, created in `order`, the middle
   * owner with a second one, so with OWNER_LOADS.open lowered to 1 their
   * load passes the owner reader's bounds. */
  async function ownersCase(order: 'forwards' | 'backwards') {
    const t = newT()
    const f = await withReadingAdmin(t)
    const people = byIdOrder(await plantPeople(t, f.org.id, 3))
    const made = order === 'forwards' ? people : [...people].reverse()
    const subs = new Map<string, Doc<'projects'>>()
    for (const p of made) subs.set(p.id, await subOf(t, f.meta, `Of ${people.indexOf(p)}`))
    for (const p of people) await projectedLate(t, subs.get(p.id) as Doc<'projects'>, p, 'Late')
    await projectedLate(
      t,
      subs.get(people[1]?.id ?? '') as Doc<'projects'>,
      people[1] as Doc<'profiles'>,
      'Also late',
    )
    await countOrg(t, f.org.id)
    Object.assign(OWNER_LOADS, { open: 1 })
    return { t, f }
  }

  it('reads owners in id order and none past the first it could not read, whatever order the rows come in', async () => {
    const answers: unknown[] = []
    for (const order of ['forwards', 'backwards'] as const) {
      const { t, f } = await ownersCase(order)
      const got = okOf(await subProjects(t, f.admin, f.meta))
      const delays = Object.fromEntries(got.rows.map((r) => [r.name, r.delays]))
      expect(delays, order).toEqual({
        'Board rev': { state: 'ok', late: 0, behind: 0 },
        Firmware: { state: 'ok', late: 0, behind: 0 },
        'Of 0': { state: 'ok', late: 1, behind: 0 },
        'Of 1': { state: 'unavailable', reason: 'loads' },
        'Of 2': { state: 'unavailable', reason: 'loads' },
      })
      answers.push(delays)
      Object.assign(OWNER_LOADS, { open: DEFAULT_OWNER_LOADS.open })
      const whole = await subProjects(t, f.admin, f.meta)
      expect(rowOf(whole, 'Of 2').delays, order).toEqual({ state: 'ok', late: 1, behind: 0 })
    }
    expect(answers[0]).toEqual(answers[1])
  })
})

// ---------------------------------------------------------------- hidden data

/** withOrg as a member who sees FW only, with an overdue task of theirs in
 * FW, which tracks delay, and in PCB, which they cannot see, a Done task
 * holding `title` and a task of theirs of that title. */
async function hiddenCase(title: string) {
  const t = newT()
  const f = await withReadingAdmin(t)
  const me = await plantSeat(t, {
    org_id: f.org.id,
    org_role: 'user',
    auth_user_id: `auth_${uuid()}`,
  })
  await t.run(async (ctx) => {
    await ctx.db.insert('project_access', {
      project_id: f.sub.id,
      profile_id: me.id,
      level: 'user',
    })
    await ctx.db.patch(f.sub._id, { track_delay: true })
  })
  await plantIssue(t, {
    org_id: f.org.id,
    project_id: f.sub.id,
    title: 'Overdue',
    due_date: shift(DAY, -3),
    assignee_id: me.id,
  })
  await plantIssue(t, {
    org_id: f.org.id,
    project_id: f.sub2.id,
    title,
    status: 'done',
    done_at: NOW,
  })
  await plantIssue(t, { org_id: f.org.id, project_id: f.sub2.id, title, assignee_id: me.id })
  await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id, title: 'Mine', assignee_id: me.id })
  await countOrg(t, f.org.id)
  return { t, f, me }
}

/* An answer without its ids, which differ between two deployments. */
const shapeOf = (answer: unknown): unknown =>
  JSON.parse(
    JSON.stringify(answer, (key, value) =>
      ['project_id', 'lead_id'].includes(key) ? undefined : value,
    ),
  )

describe('hidden data', () => {
  it('answers alike whatever the title of a task the member cannot see, theirs or not', async () => {
    const short = await hiddenCase('x')
    const long = await hiddenCase('漢'.repeat(255))
    const a = await mine(short.t, short.me)
    const b = await mine(long.t, long.me)
    expect(shapeOf(b)).toEqual(shapeOf(a))
    expect(rowOf(a, 'Testbed platform').delays).toEqual({ state: 'ok', late: 1, behind: 0 })
    const project = (c: typeof short) => subProjects(c.t, c.me, c.f.meta)
    expect(shapeOf(await project(long))).toEqual(shapeOf(await project(short)))
    // at a budget the visible reads just fit, both answer the same
    const read = (c: typeof short) =>
      measured(c.t, (ctx) => readHealth(ctx, new Map([[c.me.org_id, c.me]]), ASK))
    const { took } = await read(short)
    for (const ranges of [took.ranges, took.ranges - 5]) {
      Object.assign(OVERVIEW.reads, { ranges })
      expect(shapeOf((await read(long)).answer), `${ranges} ranges`).toEqual(
        shapeOf((await read(short)).answer),
      )
    }
  })
})

// --------------------------------------------------------------- real limits

/** mixOf with every leaf open: Done leaves become To do with their
 * remaining hours, Done parents In progress. */
function openMix(...args: Parameters<typeof mixOf>): ReturnType<typeof mixOf> {
  const fields = mixOf(...args)
  if (fields.status !== 'done') return fields
  const { done_at: _done, ...rest } = fields
  const [i, , kind] = args
  return {
    ...rest,
    status: kind === 'parent' ? 'progress' : 'todo',
    ...(rest.start_week !== undefined ? { remaining_hours: ((i % 16) + 1) / 2 } : {}),
  }
}

/** `n` open tasks of the fixture mix (openMix) in `project`: per ten, one
 * parent, two subtasks under parents of the same set and seven plain
 * tasks, owned in turn by `owners`. */
async function plantOpen(
  t: T,
  project: Doc<'projects'>,
  n: number,
  owners: readonly Doc<'profiles'>[],
): Promise<void> {
  const parents = await plantTasks(t, project, Math.round(n / 10), (i) =>
    openMix(i, owners, 'parent', PLANTED_AT),
  )
  await plantTasks(t, project, n - 3 * parents.length, (i) =>
    openMix(i, owners, 'plain', PLANTED_AT),
  )
  await plantTasks(t, project, 2 * parents.length, (i) => ({
    ...openMix(i + 3, owners, 'subtask', PLANTED_AT),
    parent_id: (parents[Math.floor(i / 2)] as Doc<'issues'>).id,
  }))
}

/* What one health read took, logged. */
const record = (label: string, took: Took, answer: HealthAnswer) =>
  console.log(
    `health reads, ${label}: ${JSON.stringify(took)} ${JSON.stringify(
      answer.state === 'ok'
        ? {
            sort: answer.sort,
            total: answer.total,
            counts: [...new Set(answer.rows.map((r) => r.counts.state))],
            delays: [
              ...new Set(
                answer.rows.map((r) => (r.delays.state === 'ok' ? 'ok' : r.delays.reason)),
              ),
            ],
          }
        : answer,
    )}`,
  )

async function readProjects(
  t: T,
  profiles: ReadonlyMap<string, Doc<'profiles'>>,
  label: string,
  scope: ReturnType<typeof scopeOf> | typeof MINE,
) {
  const got = await measured(t, async (ctx) => {
    if ('kind' in scope) return await readHealth(ctx, profiles, ASK)
    return tableOf(
      await readNeeds(ctx, profiles, { scope, ...WEEKS, kind: 'all', limit: NEEDS.first }),
    )
  })
  record(label, got.took, got.answer)
  return okOf(got.answer)
}

function expectWhole(table: ReturnType<typeof okOf>) {
  expect(table.sort.key).toBe('late')
  expect(table.rows.every((r) => r.counts.state === 'ok' && r.delays.state === 'ok')).toBe(true)
}

/** withOrg with a staff member who reads `tops` top-level projects of
 * `subs` sub-projects through their teams' shares, and nine more owners. */
async function sharedCase(o: { tops: number; subs: number | ((top: number) => number) }) {
  const t = newT({ transactionLimits: true })
  const f = await withReadingAdmin(t)
  const me = await plantSeat(t, {
    org_id: f.org.id,
    org_role: 'user',
    auth_user_id: `auth_${uuid()}`,
    accepted_at: PLANTED_AT,
  })
  const owners = [me, ...(await plantPeople(t, f.org.id, 9))]
  const planted = await plantShared(t, f.org.id, f.user, me, o)
  return { t, f, me, owners, ...planted, profiles: new Map([[me.org_id, me]]) }
}

describe('real limits', () => {
  it('reads a sub-project of 300 open tasks beside two everyday ones', async () => {
    const c = await sharedCase({ tops: 1, subs: 3 })
    for (const [i, sub] of c.subs.entries()) await plantOpen(c.t, sub, i === 0 ? 300 : 30, c.owners)
    await withReach(c.t)
    await countOrg(c.t, c.f.org.id)
    const got = await readProjects(
      c.t,
      c.profiles,
      'a sub-project of 300 open tasks',
      scopeOf(c.me, c.tops[0] as Doc<'projects'>),
    )
    expectWhole(got)
  })

  it("reads My view of 400 of the reader's tasks over the 200 sub-projects their teams share, in projects of 3", async () => {
    // 66 projects of three sub-projects and one of two
    const c = await sharedCase({ tops: 67, subs: (i) => (i === 66 ? 2 : 3) })
    expect(c.subs).toHaveLength(200)
    for (const sub of c.subs) await plantOpen(c.t, sub, 2, [c.me])
    await withReach(c.t)
    await countOrg(c.t, c.f.org.id)
    const got = await readProjects(c.t, c.profiles, "My view, 400 of the reader's tasks", MINE)
    expectWhole(got)
    expect(got.total).toBe(67)
  })

  it('reads an everyday project whose tasks a roster of 1,000 people owns', async () => {
    const c = await sharedCase({ tops: 1, subs: 3 })
    // withOrg's five, the reader and the nine owners make 15; 985 more
    const roster = [...c.owners]
    await c.t.run(async (ctx) => {
      for (let i = 0; i < 985; i++) {
        const _id = await ctx.db.insert('profiles', {
          id: uuid(),
          org_id: c.f.org.id,
          name: `Person ${i}`,
          initials: 'PP',
          color: '#7a7ad0',
          org_role: 'user',
          active: true,
          kind: 'person',
          plannable_hours: 40,
          accepted_at: PLANTED_AT,
          created_at: NOW,
        })
        roster.push((await ctx.db.get(_id)) as Doc<'profiles'>)
      }
    })
    // owners in turn across the roster: every task another person's
    for (const [i, sub] of c.subs.entries())
      await plantOpen(c.t, sub, 30, roster.slice(1 + i * 30, 1 + (i + 1) * 30))
    await withReach(c.t)
    await countOrg(c.t, c.f.org.id)
    const got = await readProjects(
      c.t,
      c.profiles,
      'a roster of 1,000 owning everyday tasks',
      scopeOf(c.me, c.tops[0] as Doc<'projects'>),
    )
    expectWhole(got)
  })
})

/* Run one case at a time with QIVO_HEALTH_ORG_OPEN=1 and `-t`.
 * The 10 owners share the organization's open tasks, half scheduled.
 * Their other projects are hidden from the reader but use the owners'
 * capacity. */

describe.runIf(process.env.QIVO_HEALTH_ORG_OPEN === '1')(
  "the organization's open tasks, on demand",
  () => {
    for (const each of [300, 400, 500, 550, 600, 610, 700, 1000])
      it(`reads an everyday project whose 10 owners hold ${each * 10} open tasks`, async () => {
        const c = await sharedCase({ tops: 1, subs: 3 })
        for (const sub of c.subs) await plantOpen(c.t, sub, 30, c.owners)
        await withReach(c.t)
        await countOrg(c.t, c.f.org.id)
        // the owners' other open work, planted after the count, as it moves
        // no count of the scope
        let left = each * 10 - 90
        for (let i = 0; left > 0; i++) {
          const top = await plantProject(c.t, { org_id: c.f.org.id, name: `Elsewhere ${i}` })
          for (let k = 0; k < 3 && left > 0; k++) {
            const n = Math.min(30, left)
            left -= n
            await plantTasks(c.t, await subOf(c.t, top, `Elsewhere ${i}-${k}`), n, (j) => ({
              ...openMix(j, c.owners, 'plain', PLANTED_AT),
              assignee_id: (c.owners[Math.floor(j / 2) % c.owners.length] as Doc<'profiles'>).id,
            }))
          }
        }
        const got = await readProjects(
          c.t,
          c.profiles,
          `the scope's 10 owners holding ${each * 10} open tasks`,
          scopeOf(c.me, c.tops[0] as Doc<'projects'>),
        )
        expect(got.rows.every((r) => r.counts.state === 'ok')).toBe(true)
        if (got.rows.some((r) => r.delays.state !== 'ok'))
          expect(got.sort).toMatchObject({ key: 'name', dir: 'asc', by_name: 'delays' })
      })
  },
)
