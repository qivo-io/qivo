import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  AUTO_FIT,
  fitWalksSoFar,
  PROJECTION_WEEKS,
  walkStepsSoFar,
} from '../../convex/lib/workload'
import { TODAY_WEEK } from './dates'
import { computeDelayMap, DELAY_UNKNOWN, type DelayIssue, delayBeforeLoads, delayOf } from './delay'
import { autoFitEndWeek, type FitTask, type LoadSpan } from './workload'

const T = TODAY_WEEK

const iss = (o: Partial<DelayIssue>): DelayIssue => ({
  uuid: 'self',
  status: 'progress',
  owner: 'u1',
  start: null,
  end: null,
  dueWeek: null,
  duePast: false,
  remaining: undefined,
  capacity: 34,
  ...o,
})
const span = (o: Partial<LoadSpan>): LoadSpan => ({
  issueUuid: 'other',
  start: T,
  end: T,
  remaining: 0,
  ...o,
})

describe('delayOf — projection with owner + remaining', () => {
  it('is ok, finishing at the planned end, when every week meets its ask', () => {
    // 60h over T..T+2 asks 20h a week of 34, so it runs its plan out
    const d = delayOf(iss({ start: T, end: T + 2, dueWeek: T + 4, remaining: 60 }), [])
    expect(d).toEqual({ status: 'ok', fin: T + 2 })
  })
  it('goes behind when other commitments push the finish past the planned end', () => {
    // asks of 30h and 24h a week overbook 34h until the subject's plan ends,
    // and its rest fits only in T+3
    const load = [span({ start: T, end: T + 9, remaining: 240 })]
    const d = delayOf(iss({ start: T, end: T + 1, dueWeek: T + 9, remaining: 60 }), load)
    expect(d).toEqual({ status: 'behind', fin: T + 3 })
  })
  it('goes late when the projection also misses the due week', () => {
    const load = [span({ start: T, end: T + 9, remaining: 240 })]
    const d = delayOf(iss({ start: T, end: T + 1, dueWeek: T + 2, remaining: 60 }), load)
    expect(d).toEqual({ status: 'late', fin: T + 3 })
  })
  it('a slipped competitor with a fresh estimate re-anchors to its measurement week', () => {
    // 68h planned wholly in the past, but measured NOW: still to do, so it
    // shares week T on with the subject's 68h, and the 136h of both take
    // the four weeks T..T+3, past the subject's T+1 due week
    const load = [
      span({ issueUuid: 'A', start: T - 3, end: T - 1, remaining: 68, remainingSet: T }),
    ]
    const d = delayOf(iss({ uuid: 'B', start: T, end: T + 1, dueWeek: T + 1, remaining: 68 }), load)
    expect(d).toEqual({ status: 'late', fin: T + 3 })
  })
  it('a slipped competitor whose estimate predates its window is assumed done', () => {
    // same 68h, but measured back when the window began: the work is assumed
    // to have happened in T-3..T-1, so it no longer eats the subject's weeks.
    const load = [
      span({ issueUuid: 'A', start: T - 3, end: T - 1, remaining: 68, remainingSet: T - 3 }),
    ]
    const d = delayOf(iss({ uuid: 'B', start: T, end: T + 1, dueWeek: T + 1, remaining: 68 }), load)
    expect(d).toEqual({ status: 'ok', fin: T + 1 })
  })
  it('excludes the issue itself from its owner load', () => {
    // the only load row IS the issue → free capacity, finishes in week T
    const load = [span({ issueUuid: 'self', start: T, end: T + 9, remaining: 340 })]
    const d = delayOf(iss({ start: T, end: T, dueWeek: T + 1, remaining: 30 }), load)
    expect(d).toEqual({ status: 'ok', fin: T })
  })
  it('projects from today when the planned start is past and no measurement week is known', () => {
    // plan was T-4..T-3 but the work is not done: 40h from today at 34h/wk → T+1 > end → behind
    const d = delayOf(iss({ start: T - 4, end: T - 3, remaining: 40 }), [])
    expect(d).toEqual({ status: 'behind', fin: T + 1 })
  })
  it('projects from the measurement week, assuming progress since the estimate', () => {
    // 100h measured at the T-4 start ask 100/6 a week to the T+1 end.
    // Anchoring at today instead would ask 100h over two weeks of 34 →
    // T+2 > end → falsely behind.
    const d = delayOf(iss({ start: T - 4, end: T + 1, remaining: 100, remainingSet: T - 4 }), [])
    expect(d).toEqual({ status: 'ok', fin: T + 1 })
  })
  it('floors the projected finish at today — an open issue past its end is behind, not green', () => {
    // measured T-5, fits by T-5, but the issue is still open at T with its
    // planned end at T-4: the finish can't be in the past.
    const d = delayOf(iss({ start: T - 6, end: T - 4, remaining: 10, remainingSet: T - 5 }), [])
    expect(d).toEqual({ status: 'behind', fin: T })
  })
  it('projects from the planned start when it is still ahead', () => {
    // the measurement week is always ≤ now, so a future start wins the max —
    // the hours spread over the whole planned interval
    const d = delayOf(
      iss({ start: T + 3, end: T + 4, dueWeek: T + 8, remaining: 30, remainingSet: T - 1 }),
      [],
    )
    expect(d).toEqual({ status: 'ok', fin: T + 4 })
  })
  // a stored 0 is an ANSWER ("nothing left to do"), not a missing one: it
  // projects a finish of now, instead of falling back to a planned end the
  // work no longer needs
  it('projects zero remaining hours as finishing now, not as no basis', () => {
    // plan runs to T+4 but the due week is T+2: the planned-end fallback
    // would read T+4 > T+2 and badge finished work "Late"
    const d = delayOf(iss({ start: T, end: T + 4, dueWeek: T + 2, remaining: 0 }), [])
    expect(d).toEqual({ status: 'ok', fin: T })
  })
  it('gives an unscheduled zero-remaining issue an on-track verdict', () => {
    // no planned end at all: the fallback left fin null and returned nothing
    const d = delayOf(iss({ dueWeek: T + 2, remaining: 0 }), [])
    expect(d).toEqual({ status: 'ok', fin: T })
  })
  it('still reports a passed due date as late with zero remaining', () => {
    const d = delayOf(iss({ end: T + 1, dueWeek: T - 1, duePast: true, remaining: 0 }), [])
    expect(d!.status).toBe('late')
  })
  it('keeps unset remaining on the planned-end fallback', () => {
    // undefined is a MISSING answer — the plan is all we have to go on
    const d = delayOf(iss({ start: T, end: T + 4, dueWeek: T + 2, remaining: undefined }), [])
    expect(d).toEqual({ status: 'late', fin: T + 4 })
  })
  it('an unscheduled issue can still be late against its due date', () => {
    const load = [span({ start: T, end: T + 9, remaining: 340 })] // saturated
    const d = delayOf(iss({ dueWeek: T + 2, remaining: 10 }), load)
    expect(d!.status).toBe('late')
  })
  it('finishing exactly in the due week is not late', () => {
    const d = delayOf(iss({ dueWeek: T, remaining: 30 }), [])
    expect(d).toEqual({ status: 'ok', fin: T })
  })
})

describe('delayOf — fallback without a projection basis', () => {
  it('uses the planned end as the estimate (no owner)', () => {
    const d = delayOf(iss({ owner: null, start: T, end: T + 2, dueWeek: T + 1, remaining: 60 }), [])
    expect(d).toEqual({ status: 'late', fin: T + 2 }) // planned to end after due
  })
  it('uses the planned end as the estimate (no remaining)', () => {
    const d = delayOf(iss({ start: T, end: T + 1, dueWeek: T + 3 }), [])
    expect(d).toEqual({ status: 'ok', fin: T + 1 })
  })
  it('a passed planned end pushes the estimate to today → behind', () => {
    const d = delayOf(iss({ start: T - 5, end: T - 2 }), [])
    expect(d).toEqual({ status: 'behind', fin: T })
  })
  it('zero capacity falls back to the plan instead of projecting', () => {
    const d = delayOf(iss({ start: T, end: T + 1, capacity: 0, remaining: 999 }), [])
    expect(d).toEqual({ status: 'ok', fin: T + 1 })
  })
})

describe('delayOf — due date and terminal states', () => {
  it('a due date in the past is late outright (the old overdue)', () => {
    const d = delayOf(iss({ dueWeek: T, duePast: true }), [])
    expect(d).toEqual({ status: 'late', fin: null })
  })
  it('done issues have no status, even overdue ones', () => {
    expect(delayOf(iss({ status: 'done', duePast: true, dueWeek: T - 2 }), [])).toBeNull()
  })
  it('no plan and no due date → no status', () => {
    expect(delayOf(iss({ remaining: 40 }), [])).toBeNull()
    expect(delayOf(iss({ owner: null }), [])).toBeNull()
  })
})

describe('computeDelayMap', () => {
  it('matches individual projections for randomized owners, states and hidden load', async () => {
    const week = fc.option(fc.integer({ min: T - 10, max: T + 30 }), { nil: null })
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            status: fc.constantFrom('backlog', 'progress', 'review', 'done'),
            owner: fc.constantFrom('assignee', 'reviewer', 'agent', null),
            start: week,
            end: week,
            dueWeek: week,
            duePast: fc.boolean(),
            isGroup: fc.boolean(),
            isDone: fc.option(fc.boolean(), { nil: undefined }),
            partial: fc.boolean(),
            remaining: fc.option(
              fc.integer({ min: 0, max: 10000 }).map((hours) => hours / 10),
              { nil: undefined },
            ),
            remainingSet: week,
            capacity: fc.constantFrom(0, 16, 32, 37.5, Infinity),
          }),
          { minLength: 1, maxLength: 80 },
        ),
        (tasks) => {
          const issues = tasks.map((task, index) => ({ ...task, uuid: `task-${index}` }))
          const load = new Map<string, LoadSpan[]>()
          for (const task of issues) {
            if (
              !task.owner ||
              task.start === null ||
              task.end === null ||
              task.isGroup ||
              task.status === 'done'
            )
              continue
            const spans = load.get(task.owner) || []
            spans.push({
              issueUuid: task.uuid,
              start: task.start,
              end: task.end,
              remaining: task.remaining ?? 0,
              remainingSet: task.remainingSet,
            })
            load.set(task.owner, spans)
          }
          for (const owner of ['assignee', 'reviewer', 'agent']) {
            const spans = load.get(owner) || []
            spans.push({ issueUuid: null, start: T - 5, end: T + 20, remaining: 101 })
            load.set(owner, spans)
          }
          const baseline = new Map(
            issues.flatMap((task) => {
              const info = delayOf(task, load.get(task.owner) || [])
              return info ? [[task.uuid, info] as const] : []
            }),
          )
          expect(computeDelayMap(issues, load)).toEqual(baseline)
        },
      ),
      { seed: 20261001, numRuns: 250 },
    )
  })

  it('groups by owner and skips issues without a status', () => {
    const load = new Map<string, LoadSpan[]>([
      ['u1', [span({ start: T, end: T + 9, remaining: 240 })]], // 24h/wk committed
    ])
    const m = computeDelayMap(
      [
        iss({ uuid: 'a', start: T, end: T + 1, dueWeek: T + 9, remaining: 60 }), // behind for u1
        iss({ uuid: 'b', owner: 'u2', start: T, end: T + 1, remaining: 60 }), // free u2 → ok
        iss({ uuid: 'c', status: 'done', end: T }),
        iss({ uuid: 'd' }), // nothing to measure
      ],
      load,
    )
    expect(m.get('a')!.status).toBe('behind')
    expect(m.get('b')!.status).toBe('ok')
    expect(m.has('c')).toBe(false)
    expect(m.has('d')).toBe(false)
  })
  it("walks each issue against its own owner's load, not anyone else's", () => {
    // u1 shares the week with 24h a week of other work; the same issue owned
    // by u2 (say, its reviewer) has the week to itself
    const load = new Map<string, LoadSpan[]>([
      ['u1', [span({ start: T, end: T + 9, remaining: 240 })]],
    ])
    const subject = { start: T, end: T + 1, dueWeek: T + 9, remaining: 30 }
    const m = computeDelayMap(
      [iss({ uuid: 'mine', ...subject }), iss({ uuid: 'theirs', owner: 'u2', ...subject })],
      load,
    )
    expect(m.get('mine')).toEqual({ status: 'behind', fin: T + 2 })
    expect(m.get('theirs')).toEqual({ status: 'ok', fin: T + 1 })
  })
})

describe("the shared walk of an owner's tasks", () => {
  /* Task `uuid` of owner u1 at 32h a week, and its span in u1's load. */
  const task = (uuid: string, o: Partial<DelayIssue>) => {
    const it = iss({ uuid, capacity: 32, remainingSet: T, ...o })
    const own: LoadSpan = {
      issueUuid: uuid,
      start: it.start ?? T,
      end: it.end ?? T,
      remaining: it.remaining ?? 0,
      remainingSet: it.remainingSet,
    }
    return { it, own }
  }
  const judge = (tasks: { it: DelayIssue; own: LoadSpan }[], extra: LoadSpan[] = []) => {
    const load = [...tasks.map((t) => t.own), ...extra]
    return computeDelayMap(
      tasks.map((t) => t.it),
      new Map([['u1', load]]),
    )
  }

  it('shares an overbooked week equally, so three full weeks of work take three weeks', () => {
    // 96h of work planned for this week alone in a 32h week
    const m = judge(['a', 'b', 'c'].map((id) => task(id, { start: T, end: T, remaining: 32 })))
    for (const id of ['a', 'b', 'c']) expect(m.get(id)).toEqual({ status: 'behind', fin: T + 2 })
  })
  it('finishes no task in a week that stays overbooked, however few hours it has left', () => {
    // 1h and 4h for this week and 384h over twelve weeks overbook 32h in
    // each of those weeks, and the 5h of all three left fit only in T+12
    const m = judge([
      task('a', { start: T, end: T, dueWeek: T + 5, remaining: 1 }),
      task('b', { start: T, end: T, dueWeek: T + 5, remaining: 4 }),
      task('c', { start: T, end: T + 11, remaining: 384 }),
    ])
    expect(m.get('a')).toEqual({ status: 'late', fin: T + 12 })
    expect(m.get('b')).toEqual({ status: 'late', fin: T + 12 })
    expect(m.get('c')).toEqual({ status: 'behind', fin: T + 12 })
  })
  it('gives every task its ask when the asks fill the week exactly', () => {
    const m = judge([
      task('a', { start: T, end: T + 1, remaining: 32 }),
      task('b', { start: T, end: T + 1, remaining: 32 }),
    ])
    expect(m.get('a')).toEqual({ status: 'ok', fin: T + 1 })
    expect(m.get('b')).toEqual({ status: 'ok', fin: T + 1 })
  })
  it('moves the rest of an overbooked week on, where a squeezed task can still catch up', () => {
    // T: asks 24h and 16h get 80%; T+1: a asks its 28.8h left, b its 3.2h
    const m = judge([
      task('a', { start: T, end: T + 1, remaining: 48 }),
      task('b', { start: T, end: T, remaining: 16 }),
    ])
    expect(m.get('a')).toEqual({ status: 'ok', fin: T + 1 })
    expect(m.get('b')).toEqual({ status: 'behind', fin: T + 1 })
  })
  it('lets a task whose plan has ended ask for all its hours left until they are done', () => {
    // a's plan ended last week, yet 40h were left this week
    const late = task('a', { start: T - 3, end: T - 1, remaining: 40 })
    const m = judge([late, task('b', { start: T, end: T + 1, remaining: 32 })])
    expect(m.get('a')).toEqual({ status: 'behind', fin: T + 2 })
    expect(m.get('b')).toEqual({ status: 'behind', fin: T + 2 })
  })
  it('asks nothing for a task before its planned start', () => {
    const m = judge([
      task('a', { start: T, end: T, remaining: 32 }),
      task('b', { start: T + 1, end: T + 1, remaining: 32 }),
    ])
    expect(m.get('a')).toEqual({ status: 'ok', fin: T })
    expect(m.get('b')).toEqual({ status: 'ok', fin: T + 1 })
  })
  it('gives a task without a plan, or a paused one, only the hours the planned asks leave', () => {
    const planned = task('a', { start: T, end: T + 1, remaining: 48 })
    // 8h free in T and T+1, then the whole week
    const unplanned = iss({ uuid: 'u', capacity: 32, dueWeek: T + 5, remaining: 20 })
    const { it: paused } = task('p', { start: T, end: T, remaining: 20, paused: true })
    const m = computeDelayMap([planned.it, unplanned, paused], new Map([['u1', [planned.own]]]))
    expect(m.get('a')).toEqual({ status: 'ok', fin: T + 1 })
    expect(m.get('u')).toEqual({ status: 'ok', fin: T + 2 })
    expect(m.get('p')).toEqual({ status: 'behind', fin: T + 2 })
  })
  it("walks a task's own hours where its span in the load is older, as with a pending edit", () => {
    const { it, own } = task('a', { start: T, end: T, remaining: 64 })
    const stale = { ...own, remaining: 32 }
    expect(delayOf(it, [stale])).toEqual({ status: 'behind', fin: T + 1 })
    // and the load's span itself fits the week
    expect(delayOf({ ...it, remaining: 32 }, [stale])).toEqual({ status: 'ok', fin: T })
  })
  it('gives the same verdicts however the load rows arrive', async () => {
    const week = fc.integer({ min: T - 6, max: T + 6 })
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            start: week,
            length: fc.integer({ min: 0, max: 4 }),
            remaining: fc.constantFrom(0.1, 0.2, 0.3, 7, 16.5, 32),
            measured: fc.option(week, { nil: null }),
            hidden: fc.boolean(),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        fc.integer(),
        (rows, seed) => {
          const tasks = rows.map((r, i) =>
            task(r.hidden ? `h${i}` : `t${i}`, {
              start: r.start,
              end: r.start + r.length,
              remaining: r.remaining,
              remainingSet: r.measured,
              dueWeek: r.start + 2,
            }),
          )
          const load = tasks.map((t) =>
            t.it.uuid.startsWith('h') ? { ...t.own, issueUuid: null } : t.own,
          )
          const shuffled = load
            .map((span, i) => ({ span, key: (i * 2654435761 + seed) % 1009 }))
            .sort((a, b) => a.key - b.key)
            .map(({ span }) => span)
          const shown = tasks.map((t) => t.it).filter((it) => it.uuid.startsWith('t'))
          expect(computeDelayMap(shown, new Map([['u1', shuffled]]))).toEqual(
            computeDelayMap(shown, new Map([['u1', load]])),
          )
        },
      ),
      { seed: 20261125, numRuns: 300 },
    )
  })
  it('stops a saturated owner at the bound, behind, and keeps a later plan end', () => {
    const endless = task('a', { start: T, end: T, remaining: 1e12 })
    const far = task('b', { start: T, end: T + 2000, remaining: 2000 })
    const m = judge([endless, far])
    expect(m.get('a')).toEqual({ status: 'behind', fin: T + 520 })
    expect(m.get('b')).toEqual({ status: 'ok', fin: T + 2000 })
  })
})

describe('delayOf — task groups', () => {
  it('keeps an unfinished group accountable to its dates despite a saved Done status', () => {
    const group = iss({
      status: 'done',
      isGroup: true,
      isDone: false,
      start: T - 2,
      end: T - 1,
    })
    expect(delayOf(group, [])).toEqual({ status: 'behind', fin: T })
    expect(delayOf({ ...group, duePast: true, dueWeek: T - 1 }, [])).toEqual({
      status: 'late',
      fin: T,
    })
  })

  it('uses the group calculated dates instead of its own hours and assignee capacity', () => {
    const group = iss({ isGroup: true, start: T, end: T + 2, remaining: 999 })
    const load = [span({ start: T, end: T + 9, remaining: 340 })]
    expect(delayOf(group, load)).toEqual({ status: 'ok', fin: T + 2 })
    expect(delayOf({ ...group, remaining: 0 }, load)).toEqual({ status: 'ok', fin: T + 2 })
  })

  it('reports only a late verdict for a group with subtasks outside the view', () => {
    const group = iss({ isGroup: true, partial: true, start: T - 2, end: T - 1 })
    // the same group with every subtask visible is behind its plan
    expect(delayOf({ ...group, partial: false }, [])).toEqual({ status: 'behind', fin: T })
    expect(delayOf(group, [])).toBeNull()
    expect(delayOf({ ...group, start: T, end: T + 1, dueWeek: T + 3 }, [])).toBeNull()
    // a passed due date or a visible plan ending after the due week is late
    expect(delayOf({ ...group, duePast: true, dueWeek: T - 1 }, [])).toEqual({
      status: 'late',
      fin: T,
    })
    expect(delayOf({ ...group, start: T, end: T + 4, dueWeek: T + 2 }, [])).toEqual({
      status: 'late',
      fin: T + 4,
    })
    // a leaf ignores the flag
    expect(delayOf({ ...group, isGroup: false }, [])).toEqual({ status: 'behind', fin: T })
  })

  it('has no delay once descendant work is complete, regardless of its saved status', () => {
    expect(
      delayOf(iss({ isGroup: true, isDone: true, status: 'backlog', duePast: true }), []),
    ).toBeNull()
  })

  it('resumes the saved task status and own projection after its last child leaves', () => {
    const issue = iss({ status: 'done', isGroup: true, start: T - 2, end: T - 1 })
    expect(delayOf(issue, [])?.status).toBe('behind')
    expect(delayOf({ ...issue, isGroup: false }, [])).toBeNull()
    expect(delayOf({ ...issue, isGroup: false, status: 'progress', remaining: 68 }, [])).toEqual({
      status: 'behind',
      fin: T + 1,
    })
  })
})

describe('Auto-fit and the delay verdict', () => {
  const fitted = (load: LoadSpan[], task: Omit<FitTask, 'issueUuid'>) =>
    autoFitEndWeek(load, { issueUuid: 'self', ...task }, 32, T)
  const withAsks = <R>(asks: number, run: () => R): R => {
    const was = AUTO_FIT.asks
    AUTO_FIT.asks = asks
    try {
      return run()
    } finally {
      AUTO_FIT.asks = was
    }
  }

  it('ends a task where the shared walk finishes it, so it reads On track', () => {
    // 32h in T and in T+2 leave T+1 and T+3 free, which hold 64h, but the
    // 64h spread from T to T+3 overbook T and T+2 and finish in T+4
    const load = [
      span({ issueUuid: 'a', start: T, end: T, remaining: 32 }),
      span({ issueUuid: 'c', start: T + 2, end: T + 2, remaining: 32 }),
    ]
    const b = iss({ start: T, remaining: 64, capacity: 32 })
    expect(fitted(load, { start: T, remaining: 64 })).toBe(T + 4)
    expect(delayOf({ ...b, end: T + 4 }, load)).toEqual({ status: 'ok', fin: T + 4 })
    expect(delayOf({ ...b, end: T + 3 }, load)).toEqual({ status: 'behind', fin: T + 4 })
  })
  it("ends an agent's task in its first week however much work there is", () => {
    const busy = [span({ issueUuid: 'a', start: T, end: T + 3, remaining: 999 })]
    const task = { issueUuid: 'self', remaining: 400 }
    expect(autoFitEndWeek(busy, { ...task, start: T + 2 }, Infinity, T)).toBe(T + 2)
    // and no earlier than this week, which an unfinished task cannot finish before
    const measured = { ...task, start: T - 3, remainingSet: T - 2 }
    expect(autoFitEndWeek(busy, measured, Infinity, T)).toBe(T)
  })
  it('gives the earliest end whose verdict is not Behind plan, or when its search stops early the free-hours end or none', async () => {
    const week = fc.integer({ min: T - 4, max: T + 6 })
    let stopped = 0
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            start: week,
            length: fc.integer({ min: 0, max: 3 }),
            remaining: fc.constantFrom(4, 16, 30, 32, 48),
            measured: fc.option(week, { nil: null }),
          }),
          { maxLength: 8 },
        ),
        fc.record({
          start: week,
          remaining: fc.constantFrom(1, 10, 32, 64, 100),
          measured: fc.option(week, { nil: null }),
          paused: fc.boolean(),
          // the task's own span in the load, older than the task
          stale: fc.boolean(),
        }),
        fc.integer({ min: 0, max: 40 }),
        (rows, own, asks) => {
          const load = rows.map((r, i) =>
            span({
              issueUuid: `o${i}`,
              start: r.start,
              end: r.start + r.length,
              remaining: r.remaining,
              remainingSet: r.measured,
            }),
          )
          if (own.stale) load.push(span({ issueUuid: 'self', start: T, end: T, remaining: 32 }))
          const task = { start: own.start, remaining: own.remaining, remainingSet: own.measured }
          const it = iss({ ...task, paused: own.paused, capacity: 32 })
          const end = fitted(load, { ...task, paused: own.paused })
          const verdict = (e: number | null) =>
            e === null ? null : delayOf({ ...it, end: e }, load)?.status
          expect(verdict(end)).toBe('ok')
          const first = Math.max(T, own.start, own.measured ?? T)
          for (let e = first; e < (end ?? first); e++) expect(verdict(e)).toBe('behind')
          // a search that may add up only `asks` asks
          const cut = withAsks(asks, () => fitted(load, { ...task, paused: own.paused }))
          if (cut === end) return
          stopped++
          const free = delayOf({ ...it, paused: true, end: first }, load)?.fin
          expect([null, free]).toContain(cut)
          if (cut !== null) expect(verdict(cut)).toBe('ok')
        },
      ),
      { seed: 20261125, numRuns: 300 },
    )
    expect(stopped).toBeGreaterThan(0)
  })
  it('finds no end for an owner whose other work never lets the task finish, at the cost of one walk', () => {
    const endless = [span({ issueUuid: 'a', start: T, end: T, remaining: 1e12 })]
    const before = walkStepsSoFar()
    expect(fitted(endless, { start: T, remaining: 10 })).toBeNull()
    expect(walkStepsSoFar() - before).toBeLessThanOrEqual(PROJECTION_WEEKS)
  })
  it('ends a drop where the free hours after 100 full weeks cover it, On track by its due week, at the cost of one walk', () => {
    // 100 tasks of 4h planned over T to T+99 fill the 4h weeks, so a 400h
    // drop finishes in T+199 at the earliest
    const load = Array.from({ length: 100 }, (_, i) =>
      span({ issueUuid: `o${i}`, start: T, end: T + 99, remaining: 4 }),
    )
    const before = fitWalksSoFar()
    expect(autoFitEndWeek(load, { issueUuid: 'self', start: T, remaining: 400 }, 4, T)).toBe(
      T + 199,
    )
    expect(fitWalksSoFar() - before).toBe(1)
    const b = iss({ start: T, remaining: 400, capacity: 4, dueWeek: T + 250 })
    expect(delayOf({ ...b, end: T + 199 }, load)).toEqual({ status: 'ok', fin: T + 199 })
    expect(delayOf({ ...b, end: T + 198 }, load)?.status).toBe('behind')
  })
  it("ends a drop after an owner's 196 weeks of other work where it can finish, not ten years on", () => {
    // 800 tasks of 7.84h planned for this week share the 32h weeks until
    // T+195, and their 6,272h and the drop's 400h fill 208.5 weeks
    const load = Array.from({ length: 800 }, (_, i) =>
      span({ issueUuid: `o${i}`, start: T, end: T, remaining: 7.84 }),
    )
    expect(fitted(load, { start: T, remaining: 400 })).toBe(T + 208)
    const b = iss({ start: T, remaining: 400, capacity: 32 })
    expect(delayOf({ ...b, end: T + 208 }, load)?.status).toBe('ok')
    expect(delayOf({ ...b, end: T + 207 }, load)?.status).toBe('behind')
  })
  it('gives the free-hours end when its search stops early and the task finishes by it, and else no end', () => {
    withAsks(0, () => {
      // the one walk the search then takes, at T+8, does not finish the
      // 100h by T+8, while the free hours cover them in T+10, where the walk
      // finishes them, though T+9 works too
      const load = [
        span({ issueUuid: 'a', start: T + 1, end: T + 26, remaining: 160 }),
        span({ issueUuid: 'b', start: T + 2, end: T + 10, remaining: 20 }),
        span({ issueUuid: 'c', start: T, end: T + 4, remaining: 160 }),
      ]
      expect(fitted(load, { start: T, remaining: 100 })).toBe(T + 10)
      // the one walk, at T+3, does not finish the 64h by T+3, which is
      // also where the free hours cover them
      const twoFull = [
        span({ issueUuid: 'a', start: T, end: T, remaining: 32 }),
        span({ issueUuid: 'c', start: T + 2, end: T + 2, remaining: 32 }),
      ]
      expect(fitted(twoFull, { start: T, remaining: 64 })).toBeNull()
    })
  })
})

describe("delayBeforeLoads — the window without the owners' loads", () => {
  const leaf = { datesKnown: true, loading: true }
  it('judges exactly a task whose verdict needs no projection', () => {
    // no owner: the plan's end decides, as with every load
    const unowned = iss({ owner: null, start: T, end: T + 1, dueWeek: T + 3, remaining: 60 })
    expect(delayBeforeLoads(unowned, leaf)).toEqual(delayOf(unowned, []))
    expect(delayBeforeLoads(unowned, leaf)).toEqual({ status: 'ok', fin: T + 1 })
    // no hours, and an agent without capacity, likewise
    const noHours = iss({ start: T - 3, end: T - 1, dueWeek: T + 2 })
    expect(delayBeforeLoads(noHours, leaf)).toEqual({ status: 'behind', fin: T })
    const late = iss({ owner: null, end: T + 4, dueWeek: T + 2 })
    expect(delayBeforeLoads(late, leaf)).toEqual({ status: 'late', fin: T + 4 })
    expect(delayBeforeLoads(iss({ capacity: 0, end: T + 1, remaining: 9 }), leaf)).toEqual({
      status: 'ok',
      fin: T + 1,
    })
  })
  it("says unknown for an owned task with hours, whose finish needs the owner's other work", () => {
    const owned = iss({ start: T, end: T + 1, dueWeek: T + 3, remaining: 60 })
    expect(delayBeforeLoads(owned, leaf)).toBe(DELAY_UNKNOWN)
    expect(delayBeforeLoads(iss({ dueWeek: T + 3, remaining: 8 }), leaf)).toBe(DELAY_UNKNOWN)
  })
  it('judges exactly a task with no hours left, and one an agent owns, whose finish no load moves', () => {
    const busy = [span({ start: T - 2, end: T + 30, remaining: 4000 })]
    const finished = iss({ start: T + 1, end: T + 2, dueWeek: T + 3, remaining: 0 })
    expect(delayBeforeLoads(finished, leaf)).toEqual({ status: 'ok', fin: T + 1 })
    expect(delayOf(finished, busy)).toEqual({ status: 'ok', fin: T + 1 })
    const agent = iss({ end: T - 1, dueWeek: T + 3, remaining: 400, capacity: Infinity })
    expect(delayBeforeLoads(agent, leaf)).toEqual({ status: 'behind', fin: T })
    expect(delayOf(agent, busy)).toEqual({ status: 'behind', fin: T })
    // an agent's unlimited hours meet every ask, so it runs its plan out
    const planned = { ...agent, start: T, end: T + 3, dueWeek: T + 3 }
    expect(delayBeforeLoads(planned, leaf)).toEqual({ status: 'ok', fin: T + 3 })
    expect(delayOf(planned, busy)).toEqual({ status: 'ok', fin: T + 3 })
    // a finite capacity with hours left still needs the load
    expect(delayBeforeLoads({ ...agent, capacity: 37.5 }, leaf)).toBe(DELAY_UNKNOWN)
  })
  it('returns a verdict only where every load of the owner gives the same one', async () => {
    const week = fc.option(fc.integer({ min: T - 10, max: T + 30 }), { nil: null })
    await fc.assert(
      fc.property(
        fc.record({
          status: fc.constantFrom('backlog', 'progress', 'done'),
          owner: fc.constantFrom('u1', null),
          start: week,
          end: week,
          dueWeek: week,
          duePast: fc.boolean(),
          isGroup: fc.boolean(),
          isDone: fc.option(fc.boolean(), { nil: undefined }),
          partial: fc.boolean(),
          remaining: fc.option(
            fc.integer({ min: 0, max: 2000 }).map((hours) => hours / 10),
            { nil: undefined },
          ),
          remainingSet: week,
          capacity: fc.constantFrom(0, 16, 37.5, Infinity),
        }),
        fc.record({ datesKnown: fc.boolean(), loading: fc.boolean() }),
        fc.array(
          fc.record({
            issueUuid: fc.constantFrom('self', 'other', null),
            start: fc.integer({ min: T - 10, max: T + 30 }),
            end: fc.integer({ min: T - 10, max: T + 30 }),
            remaining: fc.integer({ min: 0, max: 400 }),
          }),
          { maxLength: 6 },
        ),
        (fields, facts, load) => {
          const it: DelayIssue = { uuid: 'self', ...fields }
          const verdict = delayBeforeLoads(it, facts)
          if (verdict === null || verdict === DELAY_UNKNOWN) return
          expect(verdict).toEqual(delayOf(it, load))
        },
      ),
      { seed: 20261031, numRuns: 500 },
    )
  })
  it('draws nothing for a Done task, one without a due date or plan, and a passed due date', () => {
    expect(delayBeforeLoads(iss({ status: 'done', dueWeek: T, remaining: 8 }), leaf)).toBeNull()
    expect(delayBeforeLoads(iss({ remaining: 8 }), leaf)).toBeNull()
    // the window's own overdue mark says it, as without a verdict
    expect(delayBeforeLoads(iss({ dueWeek: T - 1, duePast: true, remaining: 8 }), leaf)).toBeNull()
  })
  it('judges a group by its span, and says unknown while its dates are not known', () => {
    const group = iss({ isGroup: true, isDone: false, start: T, end: T + 2, dueWeek: T + 1 })
    expect(delayBeforeLoads(group, leaf)).toEqual({ status: 'late', fin: T + 2 })
    expect(delayBeforeLoads(group, { datesKnown: false, loading: false })).toBe(DELAY_UNKNOWN)
    expect(
      delayBeforeLoads({ ...group, duePast: true }, { datesKnown: false, loading: false }),
    ).toBeNull()
    expect(
      delayBeforeLoads({ ...group, isDone: true }, { datesKnown: false, loading: false }),
    ).toBeNull()
  })
  it('says unknown for a partial group while tasks load, unless its known span is late already', () => {
    const partial = iss({ isGroup: true, isDone: false, partial: true, start: T, end: T + 1 })
    expect(delayBeforeLoads({ ...partial, dueWeek: T + 3 }, leaf)).toBe(DELAY_UNKNOWN)
    expect(delayBeforeLoads({ ...partial, dueWeek: T }, leaf)).toEqual({
      status: 'late',
      fin: T + 1,
    })
    // once loaded, the subtasks a partial span leaves out prove neither on
    // track nor behind
    expect(
      delayBeforeLoads({ ...partial, dueWeek: T + 3 }, { datesKnown: true, loading: false }),
    ).toBeNull()
  })
})
