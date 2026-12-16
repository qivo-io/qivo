import { afterEach, describe, expect, it } from 'vitest'
import { api } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { OWN_READS } from '../lib/access'
import { OVERVIEW, type OverviewScope, readSummary } from '../lib/overview'
import { plantTasks } from './board.setup'
import {
  as,
  expectRefusal,
  NOW,
  newT,
  type OrgFixture,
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
  PLANTED_AT,
  plantMix,
  plantPeople,
  plantShared,
  shift,
  weeksOf,
} from './overview.setup'
import { countOrg } from './overviewCounts.setup'
import { withReach } from './projectReach.setup'

process.env.BETTER_AUTH_SECRET ??= 'overview-test-secret-not-a-deployment-key'

const DEFAULT_OVERVIEW = structuredClone(OVERVIEW)
const DEFAULT_OWN_READS = structuredClone(OWN_READS)
afterEach(() => {
  Object.assign(OVERVIEW, structuredClone(DEFAULT_OVERVIEW))
  Object.assign(OWN_READS, structuredClone(DEFAULT_OWN_READS))
})

const WEEKS = weeksOf(DAY)

const scopeOf = (me: Doc<'profiles'>, p: Doc<'projects'>): OverviewScope => ({
  kind: 'project',
  org_id: me.org_id,
  project_id: p.id,
})

const summaryOf = (t: T, me: Doc<'profiles'>, scope: OverviewScope) =>
  as(t, me).query(api.overview.summary, { scope, day: DAY })

// ----------------------------------------------------------------- arguments

describe('arguments', () => {
  it('refuses a malformed day, week, week_starts or week_end, and takes well-formed ones', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const scope = scopeOf(f.user, f.meta)
    const caller = as(t, f.user)
    for (const day of ['2026-11-31', '2026/11/02', '', '2026-1-02'])
      await expectRefusal(caller.query(api.overview.summary, { scope, day }), 'bad_request', /day/)
    const health = (over: Partial<typeof WEEKS>) =>
      caller.query(api.overview.health, {
        scope: { kind: 'mine' },
        ...WEEKS,
        ...over,
        sort: 'late',
        dir: 'desc',
        open_only: true,
        limit: 10,
      })
    // the week must hold the day
    await expectRefusal(health({ week: shift(DAY, -7) }), 'bad_request', /week/)
    await expectRefusal(health({ week: shift(DAY, 1) }), 'bad_request', /week/)
    // exactly 53 instants, ascending, a week apart within three hours
    await expectRefusal(
      health({ week_starts: WEEKS.week_starts.slice(1) }),
      'bad_request',
      /week_starts/,
    )
    await expectRefusal(
      health({ week_starts: [...WEEKS.week_starts].reverse() }),
      'bad_request',
      /week_starts/,
    )
    const skewed = [...WEEKS.week_starts]
    skewed[10] += 4 * 3_600_000
    await expectRefusal(health({ week_starts: skewed }), 'bad_request', /week_starts/)
    // the next week's start, a week after the last
    for (const week_end of [WEEKS.week_end + 4 * 3_600_000, WEEKS.week_starts[52], 1.5])
      await expectRefusal(health({ week_end }), 'bad_request', /week_end/)
    // a daylight-saving week is an hour shorter or longer, or two in a few
    // zones
    const shifted = WEEKS.week_starts.map((s, i) => (i >= 20 ? s - 3_600_000 : s))
    expect((await health({ week_starts: shifted })).state).toBe('ok')
    const troll = WEEKS.week_starts.map((s, i) => (i >= 20 ? s + 2 * 3_600_000 : s))
    const later = WEEKS.week_end + 2 * 3_600_000
    expect((await health({ week_starts: troll, week_end: later })).state).toBe('ok')
    expect((await health({ day: shift(DAY, 6) })).state).toBe('ok')
  })
})

// --------------------------------------------------------------------- access

describe('access', () => {
  it('answers unavailable alike for every scope the caller does not hold', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const other = await withReadingAdmin(t)
    // a member with no grant, who sees no project of TBED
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
    const scopes: [string, OverviewScope][] = [
      ['no such project', { kind: 'project', org_id: f.org.id, project_id: uuid() }],
      ["another organization's", { kind: 'project', org_id: f.org.id, project_id: other.sub.id }],
      ['a hidden project', scopeOf(me, f.sub)],
      ['a hidden top-level project', scopeOf(me, f.meta)],
    ]
    for (const [label, scope] of scopes) {
      expect(await summaryOf(t, me, scope), label).toEqual({ state: 'unavailable' })
    }
    // an archived sub-project, a top-level project that is not a meta and
    // an organization without a seat, for its admin too
    for (const [label, scope] of [
      ['an archived sub-project', scopeOf(f.admin, archived)],
      ['a top-level project that is not a meta', scopeOf(f.admin, loose)],
      ['no seat', { kind: 'project', org_id: other.org.id, project_id: other.sub.id }],
    ] as [string, OverviewScope][]) {
      expect(await summaryOf(t, f.admin, scope), label).toEqual({ state: 'unavailable' })
    }
  })

  it("answers unavailable with access_unchecked where a bound of the caller's own reads stopped a check, never a figure", async () => {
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
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub2.id,
      assignee_id: me.id,
      paused: true,
      due_date: shift(DAY, 2),
    })
    await countOrg(t, f.org.id)
    expect((await summaryOf(t, me, scopeOf(me, f.meta))).state).toBe('ok')
    Object.assign(OWN_READS, { projectShares: 0, rows: 0, lookups: 0, teamReads: 0, navRows: 0 })
    for (const scope of [scopeOf(me, f.meta), scopeOf(me, f.sub2), { kind: 'mine' } as const])
      expect(await summaryOf(t, me, scope)).toEqual({
        state: 'unavailable',
        reason: 'access_unchecked',
        message: expect.stringContaining('could not finish checking which projects you can see'),
      })
  })
})

// ------------------------------------------------------------------- the day

describe('the day', () => {
  it("counts as overdue what is due before the client's day, and not a task due that day", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const task = (fields: Partial<Doc<'issues'>>) =>
      plantIssue(t, { org_id: f.org.id, project_id: f.sub.id, ...fields })
    await task({ title: 'Yesterday', due_date: shift(DAY, -1) })
    await task({ title: 'Today', due_date: DAY })
    await task({ title: 'Done last week', due_date: shift(DAY, -5), status: 'done', done_at: NOW })
    await countOrg(t, f.org.id)
    const overdue = async (day: string) => {
      const answer = await as(t, f.user).query(api.overview.needs, {
        scope: { org_id: f.org.id, project_id: f.meta.id },
        ...WEEKS,
        day,
        kind: 'overdue',
        limit: 10,
      })
      if (answer.state !== 'ok') throw new Error(JSON.stringify(answer))
      return { count: answer.counts.overdue, rows: answer.rows.map((r) => r.title) }
    }
    expect(await overdue(DAY)).toEqual({ count: 1, rows: ['Yesterday'] })
    expect(await overdue(shift(DAY, 1))).toEqual({ count: 2, rows: ['Yesterday', 'Today'] })
  })
})

// ------------------------------------------------------------------ counting

describe('counting', () => {
  it('answers counting while an organization is not counted, a run counts it or a regroup runs in it, in both scopes', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      title: 'Mine',
      assignee_id: f.user.id,
    })
    const scopes: [string, OverviewScope][] = [
      ['FW', scopeOf(f.user, f.sub)],
      ['TBED', scopeOf(f.user, f.meta)],
      ['My view', { kind: 'mine' }],
    ]
    /* each scope's counts figure, or its refusal */
    const counts = async () => {
      const out: Record<string, unknown> = {}
      for (const [label, scope] of scopes) {
        const got = await as(t, f.user).query(api.overview.summary, { scope, day: DAY })
        out[label] = got.state === 'ok' ? got.counts.state : got
      }
      return out
    }
    const counting = { FW: 'unavailable', TBED: 'unavailable', 'My view': 'unavailable' }
    const counted = { FW: 'ok', TBED: 'ok', 'My view': 'ok' }
    // not counted yet: the person holds no count row anywhere
    expect(await counts()).toEqual(counting)
    const summary = await as(t, f.user).query(api.overview.summary, {
      scope: { kind: 'mine' },
      day: DAY,
    })
    expect(summary).toMatchObject({ counts: { state: 'unavailable', reason: 'counting' } })
    await countOrg(t, f.org.id)
    expect(await counts()).toEqual(counted)
    // a run counting the organization again
    const run = await t.run((ctx) =>
      ctx.db.insert('overview_count_runs', {
        org_id: f.org.id,
        counting: true,
        generation: uuid(),
      }),
    )
    expect(await counts()).toEqual(counting)
    await t.run((ctx) => ctx.db.delete(run))
    expect(await counts()).toEqual(counted)
    // a regroup of a family where the person holds no row: every scope
    // waits for it, a project of another family too, as every family waits
    // for every regroup in the organization (model/overviewCounts.ts
    // countsReady)
    const regroup = (family: Doc<'projects'>) =>
      t.run((ctx) =>
        ctx.db.insert('overview_regroups', {
          org_id: f.org.id,
          family_id: family.id,
          projects: [],
          at: 0,
          progress_at: NOW,
        }),
      )
    const elsewhere = await regroup(f.hidden)
    expect(await counts()).toEqual(counting)
    await t.run((ctx) => ctx.db.delete(elsewhere))
    expect(await counts()).toEqual(counted)
    await regroup(f.meta)
    expect(await counts()).toEqual(counting)
  })

  it("answers My view counting while one of the login's organizations is not counted", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const other = await withReadingAdmin(t)
    await plantIssue(t, {
      org_id: f.org.id,
      project_id: f.sub.id,
      title: 'Mine',
      assignee_id: f.user.id,
    })
    // an admin there, who sees the work there through a grant on its
    // platform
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
      org_id: other.org.id,
      project_id: other.sub.id,
      title: 'Mine there',
      assignee_id: there.id,
    })
    await countOrg(t, f.org.id)
    const mine = () =>
      as(t, f.user).query(api.overview.summary, { scope: { kind: 'mine' }, day: DAY })
    expect(await mine()).toMatchObject({ counts: { state: 'unavailable', reason: 'counting' } })
    await countOrg(t, other.org.id)
    expect(await mine()).toMatchObject({ counts: { state: 'ok', leaves: { todo: 2 } } })
  })
})

// --------------------------------------------------------------- hidden data

async function hiddenCase(title: string) {
  const t = newT()
  const f = await withReadingAdmin(t)
  const me = await plantSeat(t, {
    org_id: f.org.id,
    org_role: 'user',
    auth_user_id: `auth_${uuid()}`,
  })
  await t.run((ctx) =>
    ctx.db.insert('project_access', { project_id: f.sub.id, profile_id: me.id, level: 'user' }),
  )
  await plantIssue(t, {
    org_id: f.org.id,
    project_id: f.sub.id,
    title: 'Overdue',
    due_date: shift(DAY, -3),
    assignee_id: me.id,
  })
  await plantIssue(t, { org_id: f.org.id, project_id: f.sub2.id, title })
  await plantIssue(t, {
    org_id: f.org.id,
    project_id: f.sub2.id,
    title,
    assignee_id: me.id,
    paused: true,
    due_date: shift(DAY, -5),
  })
  await plantIssue(t, {
    org_id: f.org.id,
    project_id: f.sub.id,
    title: 'Paused here',
    assignee_id: me.id,
    paused: true,
    due_date: shift(DAY, 4),
  })
  await countOrg(t, f.org.id)
  return { t, f, me }
}

const shapeOf = (answer: Awaited<ReturnType<typeof readSummary>>) =>
  answer.state === 'ok' ? { counts: answer.counts, any_task: answer.any_task } : answer

describe('hidden data', () => {
  it('answers alike whatever the title of a task the member cannot see, theirs or not, also at a budget the visible reads just fit', async () => {
    const short = await hiddenCase('x')
    const long = await hiddenCase('漢'.repeat(255))
    for (const scopeKind of ['meta', 'mine'] as const) {
      const scopeFor = (c: typeof short) =>
        scopeKind === 'meta' ? scopeOf(c.me, c.f.meta) : ({ kind: 'mine' } as const)
      const a = await summaryOf(short.t, short.me, scopeFor(short))
      const b = await summaryOf(long.t, long.me, scopeFor(long))
      expect(shapeOf(b), scopeKind).toEqual(shapeOf(a))
      expect(a).toMatchObject({ counts: { state: 'ok', leaves: { todo: 2 }, paused: 1 } })
    }
    // the budget lowered to what the short case's summary read: both answer
    // the same, whatever they fit
    const read = (c: typeof short) =>
      measured(c.t, (ctx) =>
        readSummary(ctx, new Map([[c.me.org_id, c.me]]), { scope: { kind: 'mine' }, day: DAY }),
      )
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

/* What one Overview read took, logged. */
const record = (label: string, took: unknown, answer: unknown) =>
  console.log(
    `overview reads, ${label}: ${JSON.stringify(took)} ${JSON.stringify(answer).slice(0, 200)}`,
  )

/* The state of each figure of a summary. */
const states = (s: Awaited<ReturnType<typeof readSummary>>) =>
  s.state !== 'ok' ? s.state : { counts: s.counts.state, any_task: s.any_task.state }

describe('real limits', () => {
  it('counts 300 tasks of one sub-project without reading each overdue task', async () => {
    const t = newT({ transactionLimits: true })
    const f: OrgFixture = await withReadingAdmin(t)
    const owners = await plantPeople(t, f.org.id, 20)
    // every dated task due before the day, Done ones and groups included
    await plantMix(t, f.sub, 300, owners, PLANTED_AT, true)
    await countOrg(t, f.org.id)
    const profiles = new Map([[f.user.org_id, f.user]])
    const scope = scopeOf(f.user, f.sub)
    const summary = await measured(t, (ctx) => readSummary(ctx, profiles, { scope, day: DAY }))
    record('one sub-project, 300 tasks due before the day', summary.took, states(summary.answer))
    expect(summary.took.ranges).toBeLessThan(200)
    expect(summary.answer).toMatchObject({
      any_task: { state: 'ok', value: true },
      counts: { state: 'ok', leaves: { todo: 81, done: 81 } },
    })
  })

  it('reads 600 tasks over a project of 30 sub-projects that a team of the reader shares', async () => {
    const t = newT({ transactionLimits: true })
    const f = await withReadingAdmin(t)
    const me = await plantSeat(t, {
      org_id: f.org.id,
      org_role: 'user',
      auth_user_id: `auth_${uuid()}`,
      accepted_at: PLANTED_AT,
    })
    const owners = [me, ...(await plantPeople(t, f.org.id, 9))]
    const { tops, subs } = await plantShared(t, f.org.id, f.user, me, { tops: 1, subs: 30 })
    for (const sub of subs) await plantMix(t, sub, 20, owners, PLANTED_AT)
    // the reach rows that let the member navigate to the shared sub-projects
    await withReach(t)
    await countOrg(t, f.org.id)
    const profiles = new Map([[me.org_id, me]])
    await expectAllOk(
      t,
      profiles,
      '30 shared sub-projects',
      scopeOf(me, tops[0] as Doc<'projects'>),
    )
  })

  it("reads My view of 400 of the reader's tasks over the 200 sub-projects their teams share", async () => {
    const t = newT({ transactionLimits: true })
    const f = await withReadingAdmin(t)
    const me = await plantSeat(t, {
      org_id: f.org.id,
      org_role: 'user',
      auth_user_id: `auth_${uuid()}`,
      accepted_at: PLANTED_AT,
    })
    // 100 projects of two sub-projects each, 33 or 34 shared with each of
    // the reader's three teams
    const { subs } = await plantShared(t, f.org.id, f.user, me, { tops: 100, subs: 2 })
    expect(subs).toHaveLength(200)
    for (const [i, sub] of subs.entries())
      await plantTasks(t, sub, 2, (k) => ({
        assignee_id: me.id,
        title: `Mine ${i}-${k}`,
        paused: k === 0 && i % 2 === 0,
        due_date: shift(DAY, ((i * 7 + k) % 30) - 10),
      }))
    await withReach(t)
    await countOrg(t, f.org.id)
    const profiles = new Map([[me.org_id, me]])
    await expectAllOk(t, profiles, 'My view over 200 sub-projects', { kind: 'mine' })
  })
})

async function expectAllOk(
  t: T,
  profiles: Map<string, Doc<'profiles'>>,
  label: string,
  scope: OverviewScope,
) {
  const summary = await measured(t, (ctx) => readSummary(ctx, profiles, { scope, day: DAY }))
  record(`${label}, summary`, summary.took, states(summary.answer))
  expect(states(summary.answer)).toEqual({ counts: 'ok', any_task: 'ok' })
}
