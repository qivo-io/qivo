import { describe, expect, it } from 'vitest'
import {
  createOverviewReads,
  OVERVIEW_BATCH,
  OVERVIEW_WEEKS,
  type OverviewBase,
  type OverviewQuery,
  type OverviewTransport,
  WORK_FIRST,
  WORK_STEP,
} from './overviewLists'
import { type OverviewArgs, overviewStandIn } from './overviewStandIn.setup'
import { plannerFixture, type Snapshot, underProgram } from './plannerFixture.setup'

/* The Overview's health table and Your work (store/overviewLists.ts) over
   a stand-in server: a fake transport that registers reads as the store's
   view reads do (store/planner.ts watchView) and answers each live read
   from the Overview's stand-in (store/overviewStandIn.setup.ts) over a
   workspace the test changes, when the test delivers, as
   ownerLoadCache.test.ts runs the owner-load cache. */

const AT = '2026-09-14T08:00:00.000Z'
const DAY = '2026-11-04'
const WEEK = '2026-11-02'
const clock = (day = DAY, week = WEEK) => ({
  day,
  week,
  week_starts: Array.from(
    { length: OVERVIEW_WEEKS },
    (_, i) => Date.parse(`${week}T00:00:00.000Z`) - (OVERVIEW_WEEKS - 1 - i) * 7 * 86_400_000,
  ),
  week_end: Date.parse(`${week}T00:00:00.000Z`) + 7 * 86_400_000,
})

type Task = Snapshot['issues'][number]

const taskOf = (snap: Snapshot, num: number, over: Partial<Task> = {}): Task => ({
  id: `t${String(num).padStart(3, '0')}`,
  org_id: snap.orgs[0].id,
  project_id: snap.projects[0].id,
  num,
  title: `Task ${num}`,
  description: '',
  status: 'todo',
  priority: 'medium',
  created_at: AT,
  updated_at: AT,
  paused: false,
  ...over,
})

/** The fake server and transport. */
function server(snap: Snapshot) {
  type Read = {
    query: OverviewQuery
    want: string | null
    attempt: number
    held: { key: string; value?: unknown; error?: unknown } | null
    current: boolean
  }
  const reads = new Map<string, Read>()
  const state = {
    /** reads whose answers wait, by a test's choice */
    holding: (_slot: string, _args: OverviewArgs) => false,
    /** reads that fail */
    failing: (_slot: string, _args: OverviewArgs): unknown => undefined,
    /** every subscription asked, newest last */
    asked: [] as { slot: string; key: string }[],
  }
  const transport: OverviewTransport = {
    watch(slot, query, key, attempt, hold) {
      let read = reads.get(slot)
      if (!read) {
        read = { query, want: null, attempt, held: null, current: false }
        reads.set(slot, read)
      }
      const retry = attempt !== read.attempt
      read.attempt = attempt
      if (key !== null && (retry || (read.held !== null && read.held.key !== key && !hold)))
        read.held = null
      if (key === null || key !== read.want || retry) read.current = false
      if (key !== null && (key !== read.want || retry)) state.asked.push({ slot, key })
      read.want = key
      read.query = query
    },
    read(slot) {
      const read = reads.get(slot)
      const held = read?.held ?? null
      return {
        key: held?.key ?? null,
        ...(held && 'value' in held ? { value: held.value } : {}),
        ...(held && 'error' in held ? { error: held.error } : {}),
        current: !!read && read.current && read.want === held?.key,
      }
    },
    release(slot) {
      reads.delete(slot)
    },
  }
  const reads2 = createOverviewReads(transport)
  const deliver = () => {
    for (let round = 0; round < 20; round++) {
      let any = false
      for (const [slot, read] of reads) {
        if (read.want === null) continue
        const args = JSON.parse(read.want) as OverviewArgs
        if (state.holding(slot, args)) continue
        if (read.held?.key === read.want && read.current) continue
        const fail = state.failing(slot, args)
        let held: Read['held']
        if (fail !== undefined) held = { key: read.want, error: fail }
        else
          try {
            held = {
              key: read.want,
              value: structuredClone(overviewStandIn(snap, read.query, args)),
            }
          } catch (error) {
            held = { key: read.want, error }
          }
        read.held = held
        read.current = true
        any = true
      }
      reads2.settle()
      if (!any) return
    }
  }
  /** Everything changed on the server: every live read answers again. */
  const change = () => {
    for (const read of reads.values()) read.current = false
    deliver()
  }
  return { state, reads, lists: reads2, deliver, change }
}

const HEALTH = 'overview:health'

function projectsOf(n: number) {
  const snap = underProgram(plannerFixture())
  const sub = snap.projects[0]
  const top = snap.projects[1]
  snap.projects = []
  for (let i = 1; i <= n; i++) {
    const id = `project${i}`
    const project_id = `sub${i}`
    snap.projects.push(
      { ...top, id, key: `P${i}`, num: 2 * i, name: `Project ${String(i).padStart(2, '0')}` },
      { ...sub, id: project_id, parent_id: id, key: `S${i}`, num: 2 * i + 1 },
    )
    snap.issues.push(taskOf(snap, i, { project_id, assignee_id: snap.myProfileIds[0] }))
  }
  const base: OverviewBase = { scope: { kind: 'mine' }, clock: clock() }
  const project: OverviewBase = {
    scope: { kind: 'project', org_id: snap.orgs[0].id, project_id: snap.projects[0].id },
    clock: clock(),
  }
  return { snap, base, project }
}

/** The health read's arguments now, or null for none. */
const healthArgs = (s: ReturnType<typeof server>) => {
  const want = s.reads.get(HEALTH)?.want ?? null
  return want === null ? null : (JSON.parse(want) as Record<string, unknown>)
}

/** The names of the rows the health table shows. */
const healthNames = (s: ReturnType<typeof server>) => {
  const value = s.lists.view().health?.value
  return value?.state === 'ok' ? value.rows.map((r) => r.name) : []
}

describe('the health table', () => {
  it('refuses a project or search instead of returning My view projects for it', () => {
    const { snap, base, project } = projectsOf(1)
    const args = {
      ...clock(),
      scope: base.scope,
      sort: 'late',
      dir: 'desc',
      limit: OVERVIEW_BATCH,
      open_only: true,
    } as const
    for (const request of [
      { ...args, scope: project.scope },
      { ...args, search: 'Project' },
    ])
      expect(() => overviewStandIn(snap, 'health', request)).toThrow(
        expect.objectContaining({ data: expect.objectContaining({ code: 'bad_request' }) }),
      )
  })

  it('asks for projects with work left only while My view is visible', () => {
    const { snap, base, project } = projectsOf(3)
    const s = server(snap)
    s.lists.watch(project, 1, 0)
    expect(healthArgs(s)).toBeNull()
    expect(s.lists.view().health).toBeNull()
    s.lists.watch(base, 2, 0, 'mine')
    expect(healthArgs(s)).toEqual({
      scope: { kind: 'mine' },
      ...clock(),
      sort: 'late',
      dir: 'desc',
      limit: OVERVIEW_BATCH,
      open_only: true,
    })
    s.deliver()
    expect(healthNames(s)).toEqual(['Project 01', 'Project 02', 'Project 03'])
    s.lists.watch(null, 1, 0)
    expect(s.lists.view().health?.current).toBe(true)
    s.lists.watch(null, 2, 0)
    expect(healthArgs(s)).toBeNull()
    expect(s.lists.view().health).toMatchObject({ current: false, kept: false })
  })

  it('asks the health read alone for Load more, keeping the rows until the new answer', () => {
    const { snap, base } = projectsOf(25)
    const s = server(snap)
    s.lists.watch(base, 1, 0, 'mine')
    s.deliver()
    expect(s.lists.view().health).toMatchObject({ current: true, kept: false, more: 'ready' })
    expect(healthNames(s)).toHaveLength(OVERVIEW_BATCH)
    const asked = s.state.asked.length
    s.state.holding = (slot) => slot === HEALTH
    s.lists.moreHealth()
    expect(healthArgs(s)).toMatchObject({ limit: 2 * OVERVIEW_BATCH })
    expect(s.lists.view().health).toMatchObject({ kept: true, more: 'loading' })
    expect(healthNames(s)).toHaveLength(OVERVIEW_BATCH)
    s.state.holding = () => false
    s.deliver()
    expect(healthNames(s)).toHaveLength(2 * OVERVIEW_BATCH)
    s.lists.moreHealth()
    s.deliver()
    expect(healthNames(s)).toHaveLength(25)
    expect(s.lists.view().health?.more).toBeNull()
    // nothing but the health read was asked again
    expect(s.state.asked.slice(asked).map((a) => a.slot)).toEqual([HEALTH, HEALTH])
  })

  it('shows nothing for a new scope or day until its answer; a new day keeps the rows asked, a new scope starts at the first', () => {
    const { snap, base, project } = projectsOf(25)
    const s = server(snap)
    s.lists.watch(base, 1, 0, 'mine')
    s.deliver()
    s.lists.moreHealth()
    s.deliver()
    s.state.holding = (slot) => slot === HEALTH
    s.lists.watch({ ...base, clock: clock('2026-11-05') }, 1, 0, 'mine')
    expect(s.lists.view().health).toBeNull()
    expect(healthArgs(s)).toMatchObject({ day: '2026-11-05', limit: 2 * OVERVIEW_BATCH })
    s.state.holding = () => false
    s.deliver()
    expect(healthNames(s)).toHaveLength(2 * OVERVIEW_BATCH)
    s.state.holding = (slot) => slot === HEALTH
    s.lists.watch(project, 2, 0)
    expect(s.lists.view().health).toBeNull()
    expect(healthArgs(s)).toBeNull()
    s.lists.watch(base, 3, 0, 'mine')
    expect(healthArgs(s)).toMatchObject({ scope: { kind: 'mine' }, limit: OVERVIEW_BATCH })
  })

  it('asks the same arguments on return and shows them refreshing until they answer, also after a reconnect', () => {
    const { snap, base } = projectsOf(3)
    const s = server(snap)
    s.lists.watch(base, 1, 0, 'mine')
    s.deliver()
    const want = s.reads.get(HEALTH)?.want
    s.lists.watch(null, 1, 0)
    expect(s.reads.get(HEALTH)?.want).toBeNull()
    s.lists.watch(base, 1, 0, 'mine')
    expect(s.reads.get(HEALTH)?.want).toBe(want)
    expect(s.lists.view().health).toMatchObject({ current: false, kept: false })
    expect(healthNames(s)).toHaveLength(3)
    s.deliver()
    expect(s.lists.view().health?.current).toBe(true)
    const read = s.reads.get(HEALTH)
    if (read) read.current = false
    expect(s.lists.view().health?.current).toBe(false)
    s.deliver()
    expect(s.lists.view().health?.current).toBe(true)
  })

  it('asks afresh on Try again, and takes a failed Load more back to its rows, live, with Retry', () => {
    const { snap, base } = projectsOf(25)
    const s = server(snap)
    s.state.failing = (slot) => (slot === HEALTH ? new Error('down') : undefined)
    s.lists.watch(base, 1, 0, 'mine')
    s.deliver()
    expect(s.lists.view().health).toMatchObject({ error: expect.any(Error), kept: false })
    s.state.failing = () => undefined
    const asked = s.state.asked.length
    s.lists.retryHealth()
    expect(s.state.asked.slice(asked).map((a) => a.slot)).toEqual([HEALTH])
    s.deliver()
    expect(healthNames(s)).toHaveLength(OVERVIEW_BATCH)
    // the next 10 fail: back to the first 10, asked again so they stay live
    s.state.failing = (slot, args) =>
      slot === HEALTH && args.limit === 2 * OVERVIEW_BATCH ? new Error('down') : undefined
    s.lists.moreHealth()
    s.deliver()
    expect(healthArgs(s)).toMatchObject({ limit: OVERVIEW_BATCH })
    expect(s.lists.view().health).toMatchObject({
      moreFailed: true,
      more: null,
      current: true,
      kept: false,
    })
    expect(healthNames(s)).toHaveLength(OVERVIEW_BATCH)
    s.state.failing = () => undefined
    s.lists.retryHealth()
    s.deliver()
    expect(s.lists.view().health).toMatchObject({ moreFailed: false, more: 'ready' })
    expect(healthNames(s)).toHaveLength(2 * OVERVIEW_BATCH)
  })

  it('shows the table’s error where the rows a failed Load more went back to fail too, and Try again asks those rows afresh', () => {
    const { snap, base } = projectsOf(25)
    const s = server(snap)
    s.lists.watch(base, 1, 0, 'mine')
    s.deliver()
    // the next 10 fail, and the first 10 asked again are held back
    s.state.failing = (slot) => (slot === HEALTH ? new Error('down') : undefined)
    s.state.holding = (slot, args) => slot === HEALTH && args.limit === OVERVIEW_BATCH
    s.lists.moreHealth()
    s.deliver()
    expect(healthArgs(s)).toMatchObject({ limit: OVERVIEW_BATCH })
    expect(s.lists.view().health).toMatchObject({ moreFailed: true, kept: false })
    expect(healthNames(s)).toHaveLength(OVERVIEW_BATCH)
    // they fail too: the table's error from the first view, before the
    // module takes the news in
    const read = s.reads.get(HEALTH)
    if (!read?.want) throw new Error('no health read')
    read.held = { key: read.want, error: new Error('down') }
    read.current = true
    expect(s.lists.view().health).toMatchObject({ error: expect.any(Error), moreFailed: false })
    s.lists.settle()
    expect(s.lists.view().health).toMatchObject({
      error: expect.any(Error),
      moreFailed: false,
      more: null,
    })
    expect(s.lists.view().health?.value).toBeUndefined()
    // Try again asks the first rows afresh, not the Load more that failed
    s.state.failing = () => undefined
    s.state.holding = () => false
    const asked = s.state.asked.length
    s.lists.retryHealth()
    expect(s.state.asked.slice(asked).map((a) => JSON.parse(a.key).limit)).toEqual([OVERVIEW_BATCH])
    s.deliver()
    expect(s.lists.view().health).toMatchObject({ current: true, moreFailed: false, more: 'ready' })
    expect(healthNames(s)).toHaveLength(OVERVIEW_BATCH)
  })

  it('forgets the health read on release and clear', () => {
    const { snap, base } = projectsOf(3)
    const s = server(snap)
    s.lists.watch(base, 1, 0, 'mine')
    s.deliver()
    s.lists.release()
    expect(s.reads.has(HEALTH)).toBe(false)
    expect(s.lists.view().health).toBeNull()
    s.lists.watch(base, 1, 0, 'mine')
    s.deliver()
    s.lists.clear()
    expect(s.lists.view().health).toBeNull()
  })
})

const WORK = 'overview:work'

/** My view over `todo` To Do tasks and `progress` In Progress ones of
    the person's, due a day apart, on DAY. */
function myWork(todo: number, progress: number) {
  const snap = underProgram(plannerFixture())
  const me = snap.myProfileIds[0]
  const due = (i: number) =>
    new Date(Date.parse('2026-11-10T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
  for (let i = 0; i < todo + progress; i++)
    snap.issues.push(
      taskOf(snap, i + 1, {
        assignee_id: me,
        status: i < todo ? 'todo' : 'progress',
        due_date: due(i),
      }),
    )
  const base: OverviewBase = { scope: { kind: 'mine' }, clock: clock() }
  return { snap, base }
}

/** Your work's arguments now, or null for none. */
const workArgs = (s: ReturnType<typeof server>) => {
  const want = s.reads.get(WORK)?.want ?? null
  return want === null ? null : (JSON.parse(want) as Record<string, unknown>)
}

/** How many rows each group of Your work shows. */
const workRows = (s: ReturnType<typeof server>) => {
  const value = s.lists.view().work?.value
  return value?.state === 'ok'
    ? {
        progress: value.groups.progress.rows.length,
        review: value.groups.review.rows.length,
        next: value.groups.next.rows.length,
      }
    : null
}

describe('Your work', () => {
  it("asks each group's first rows on My view's page alone, and a Load more raises one group, keeping the rows until they answer", () => {
    const { snap, base } = myWork(25, 3)
    const s = server(snap)
    s.lists.watch(base, 1, 0, 'mine')
    expect(workArgs(s)).toBeNull()
    s.lists.watchWork(true, 1)
    expect(workArgs(s)).toMatchObject({
      progress: WORK_FIRST,
      review: WORK_FIRST,
      next: WORK_FIRST,
    })
    s.deliver()
    expect(workRows(s)).toEqual({ progress: 3, review: 0, next: WORK_FIRST })
    expect(s.lists.view().work?.more).toEqual({ progress: null, review: null, next: 'ready' })
    // a press on a group with nothing more asks nothing
    const asked = s.state.asked.length
    s.lists.moreWork('progress')
    expect(s.state.asked.length).toBe(asked)
    s.state.holding = (slot) => slot === WORK
    s.lists.moreWork('next')
    expect(workArgs(s)).toMatchObject({ progress: WORK_FIRST, next: WORK_FIRST + WORK_STEP })
    expect(s.lists.view().work).toMatchObject({
      kept: true,
      more: { progress: null, review: null, next: 'loading' },
    })
    expect(workRows(s)).toEqual({ progress: 3, review: 0, next: WORK_FIRST })
    s.state.holding = () => false
    s.deliver()
    expect(workRows(s)).toEqual({ progress: 3, review: 0, next: WORK_FIRST + WORK_STEP })
    expect(s.lists.view().work).toMatchObject({ kept: false, current: true })
  })

  it('takes a failed Load more back to its rows, live, naming the group for Retry', () => {
    const { snap, base } = myWork(25, 0)
    const s = server(snap)
    s.lists.watch(base, 1, 0, 'mine')
    s.lists.watchWork(true, 1)
    s.deliver()
    s.state.failing = (slot, args) =>
      slot === WORK && args.next === WORK_FIRST + WORK_STEP ? new Error('down') : undefined
    s.lists.moreWork('next')
    s.deliver()
    expect(workArgs(s)).toMatchObject({ next: WORK_FIRST })
    expect(s.lists.view().work).toMatchObject({
      moreFailed: true,
      failedAt: { next: WORK_FIRST + WORK_STEP },
      current: true,
    })
    expect(workRows(s)).toEqual({ progress: 0, review: 0, next: WORK_FIRST })
    s.state.failing = () => undefined
    s.lists.retryWork()
    s.deliver()
    expect(workRows(s)).toEqual({ progress: 0, review: 0, next: WORK_FIRST + WORK_STEP })
    expect(s.lists.view().work).toMatchObject({ moreFailed: false, failedAt: null })
  })

  it("keeps another group's Load more while one group's failed, also once that group fits, and Retry keeps what the other loaded", async () => {
    const { snap, base } = myWork(20, 11)
    const s = server(snap)
    s.lists.watch(base, 1, 0, 'mine')
    s.lists.watchWork(true, 1)
    s.deliver()
    s.state.failing = (slot, args) =>
      slot === WORK && args.progress === WORK_FIRST + WORK_STEP ? new Error('down') : undefined
    s.lists.moreWork('progress')
    s.deliver()
    expect(s.lists.view().work).toMatchObject({
      failedAt: { progress: WORK_FIRST + WORK_STEP },
      more: { progress: null, review: null, next: 'ready' },
    })
    // In progress shrinks to its first rows: Next still loads more
    const started = snap.issues.find((t) => t.status === 'progress')
    if (started) started.status = 'done'
    s.change()
    expect(s.lists.view().work?.more.next).toBe('ready')
    s.lists.moreWork('next')
    s.deliver()
    expect(workRows(s)).toEqual({ progress: WORK_FIRST, review: 0, next: 20 })
    // the failed rows asked again keep Next's
    if (started) started.status = 'progress'
    s.state.failing = () => undefined
    s.lists.retryWork()
    s.deliver()
    expect(workRows(s)).toEqual({ progress: 11, review: 0, next: 20 })
  })
})
