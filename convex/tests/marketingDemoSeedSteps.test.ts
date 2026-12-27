import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { RESERVED_PARTS } from '../internal/marketingDemo'
import { MARKETING_DEMO } from '../internal/marketingDemoData'
import { moveProjectToTrash, moveTasksToTrash, TRASH_BUDGET } from '../model/deletedItems'
import { NORTHSTAR_BATCH, NORTHSTAR_STEPS } from '../model/demoSeed'
import { patchTask } from '../model/descriptions'
import { countsReady } from '../model/overviewCounts'
import {
  countersFor,
  expectRefusal,
  NOW,
  plantIssue,
  plantProject,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'
import {
  ANCHOR,
  apply,
  checkReserved,
  demoId,
  fixtureSnapshot,
  inspectRef,
  NEXT_ANCHOR,
  newAuthT,
  provision,
  reset,
  seed,
  seeded,
  TARGET,
  usedIds,
  wipe,
} from './marketingDemo.setup'
import { expectCountsExact } from './overviewCounts.setup'
import { assertNoDanglingRefs } from './refs.setup'

/** The most documents the marketing seed's counts call may write: what it
 * wrote in convex-test (seed steps, below). */
const COUNTS_WRITES = 196

/* A row without its system fields, as a copy inserts it. */
const stripSystem = <D extends { _id: unknown; _creationTime: number }>({
  _id,
  _creationTime,
  ...row
}: D) => row

/* Expects every top-level project of the demo organization ready to read
 * and its count rows equal to a recount (tests/overviewCounts.setup.ts). */
async function expectCountsSeeded(t: T, orgId: string, label: string) {
  const metas = await t.run((ctx) =>
    ctx.db
      .query('projects')
      .withIndex('by_org', (q) => q.eq('org_id', orgId))
      .filter((q) => q.eq(q.field('type'), 'meta'))
      .collect(),
  )
  expect(metas.length, label).toBeGreaterThan(0)
  for (const meta of metas)
    expect(await t.run((ctx) => countsReady(ctx.db, orgId)), `${label}: ${meta.name}`).toBe(true)
  await expectCountsExact(t, orgId, label)
}

describe('marketing demo Deleted items', () => {
  // fake timers keep the steps of a moving item from running in between
  const DEFAULT_TRASH_BUDGET = { ...TRASH_BUDGET }
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    Object.assign(TRASH_BUDGET, DEFAULT_TRASH_BUDGET)
    vi.clearAllTimers()
    vi.useRealTimers()
  })
  const TRASH_LEFT = /Deleted items must be empty; run the same command again/

  /* Nora deletes a task and, in bounded steps that have not run, a whole
   * project, as the app does: the project's item is still moving, with
   * tasks left under its absent projects. */
  async function trashSome(t: T, orgId: string) {
    await t.run(async (ctx) => {
      const nora = (
        await ctx.db
          .query('profiles')
          .withIndex('by_org', (q) => q.eq('org_id', orgId))
          .collect()
      ).find((p) => p.org_role === 'admin')!
      const projects = await ctx.db
        .query('projects')
        .withIndex('by_org', (q) => q.eq('org_id', orgId))
        .collect()
      const [first, second] = projects.filter((p) => p.type === 'meta')
      const task = (
        await ctx.db
          .query('issues')
          .withIndex('by_org', (q) => q.eq('org_id', orgId))
          .collect()
      ).find((i) => projects.some((p) => p.id === i.project_id && p.parent_id === first.id))!
      const now = new Date().toISOString()
      await moveTasksToTrash(ctx, { actor: nora, root: task, subtasks: [], now })
      Object.assign(TRASH_BUDGET, { rows: 1, ranges: 1 })
      await moveProjectToTrash(ctx, { actor: nora, project: second, now })
    })
  }

  const purgeAll = async (t: T, orgId: string) => {
    for (let calls = 1; ; calls++) {
      expect(calls).toBeLessThan(200)
      if ((await t.mutation(internal.deletedItems.purgeOrg, { org_id: orgId })).done) return
    }
  }

  it('refuses a wipe while Deleted items hold anything, and wipes and reseeds once purgeOrg emptied them', async () => {
    const t = newAuthT()
    const demo = await seeded(t)
    const issueIds = (await t.run(async (ctx) => ctx.db.query('issues').collect())).map((i) => i.id)
    await trashSome(t, demo.org_id)
    const before = await fixtureSnapshot(t)
    await expectRefusal(apply(t, 'wipe', NEXT_ANCHOR), 'rule', TRASH_LEFT)
    expect(await fixtureSnapshot(t)).toEqual(before)

    await purgeAll(t, demo.org_id)
    expect(await reset(t, NEXT_ANCHOR)).toMatchObject({
      state: 'ready',
      anchor: NEXT_ANCHOR,
      counts: { tasks: MARKETING_DEMO.issues.length },
    })
    // the same uuids and numbers again, the deleted and the stranded included
    const issues = await t.run(async (ctx) => ctx.db.query('issues').collect())
    expect(issues.map((i) => i.id)).toEqual(issueIds)
    expect(new Set(issues.map((i) => i.num)).size).toBe(issues.length)
    await t.run(async (ctx) => {
      for (const table of ['deleted_items', 'deleted_rows', 'deleted_tasks'] as const)
        expect(await ctx.db.query(table).collect(), table).toEqual([])
    })
    await assertNoDanglingRefs(t, 'reset after purging Deleted items')
  }, 60_000)

  it('refuses a seed after a wipe once something reached Deleted items again', async () => {
    const t = newAuthT()
    const demo = await seeded(t)
    await wipe(t)
    // a stored row a purge stopped short of: no item, but a reserved uuid
    await t.run((ctx) =>
      ctx.db.insert('deleted_rows', {
        item_id: uuid(),
        org_id: demo.org_id,
        table: 'milestones',
        owner_id: uuid(),
        row_id: uuid(),
        created_ts: 0,
        row: {
          table: 'milestones',
          doc: { id: uuid(), project_id: uuid(), name: 'Gone', week: ANCHOR, created_at: NOW },
        },
      }),
    )
    await expectRefusal(apply(t, 'seed', NEXT_ANCHOR), 'rule', /work was added after wipe/)
    await expectRefusal(apply(t, 'wipe'), 'rule', TRASH_LEFT)
    await purgeAll(t, demo.org_id)
    expect(await reset(t, NEXT_ANCHOR)).toMatchObject({ state: 'ready' })
  }, 60_000)

  it("refuses a seed whose reserved task uuid another organization's Deleted items keep", async () => {
    const t = newAuthT()
    const foreign = await withOrg(t)
    await seeded(t)
    await wipe(t)
    const reserved = await demoId(`issue:${MARKETING_DEMO.issues[0].key}`)
    await t.run((ctx) =>
      ctx.db.insert('deleted_rows', {
        item_id: uuid(),
        org_id: foreign.org.id,
        table: 'issues',
        owner_id: reserved,
        row_id: reserved,
        created_ts: 0,
        row: {
          table: 'issues',
          doc: {
            id: reserved,
            org_id: foreign.org.id,
            num: 7,
            project_id: foreign.sub.id,
            title: 'Customer work in Deleted items',
            description: '',
            status: 'todo',
            priority: 'medium',
            paused: false,
            created_at: NOW,
            updated_at: NOW,
          },
        },
      }),
    )
    // the check steps come before any step that writes work
    const refusal = await expectRefusal(
      seed(t, NEXT_ANCHOR),
      'conflict',
      /reserved task id belongs to another organization/,
    )
    expect(refusal.data.reason).toBe('demo_id_collision')
    expect(await t.query(inspectRef, TARGET)).toMatchObject({
      state: 'seeding',
      counts: { projects: 0, subprojects: 0, tasks: 0 },
    })
    await expectRefusal(apply(t, 'seed', NEXT_ANCHOR), 'conflict', /reserved task id/)
  }, 60_000)

  it('refuses a seed whose reserved task uuid another organization used before, or the demo since its wipe', async () => {
    const t = newAuthT()
    const foreign = await withOrg(t)
    const { org_id } = await seeded(t)
    await wipe(t)
    const reserved = await demoId(`issue:${MARKETING_DEMO.issues[0].key}`)
    // another organization's task that held the id, deleted for good
    const used = await t.run((ctx) =>
      ctx.db.insert('used_ids', { table: 'issues', row_id: reserved, org_id: foreign.org.id }),
    )
    await expectRefusal(checkReserved(t), 'conflict', /reserved task id belongs to another/)
    const refusal = await expectRefusal(
      seed(t, NEXT_ANCHOR),
      'conflict',
      /reserved task id belongs to another organization/,
    )
    expect(refusal.data.reason).toBe('demo_id_collision')
    // a task the demo itself created with the id since the wipe and deleted
    // for good passes the check before a wipe, which lets it go, but a seed
    // check step refuses it, naming the demo as its holder
    await t.run(async (ctx) => {
      await ctx.db.delete(used)
      await ctx.db.insert('used_ids', { table: 'issues', row_id: reserved, org_id })
    })
    await checkReserved(t)
    const own = await expectRefusal(
      seed(t, NEXT_ANCHOR),
      'conflict',
      /reserved task id is still taken by this demo/,
    )
    expect(own.data.reason).toBe('demo_id_taken')
    // a reset lets it go and seeds again
    await reset(t, NEXT_ANCHOR)
    expect(await usedIds(t, org_id)).toHaveLength(
      MARKETING_DEMO.issues.length + MARKETING_DEMO.projects.length,
    )
  })

  it('refuses at a check step, before it writes, a reserved task id a pending detach kept through the wipe', async () => {
    const t = newAuthT()
    const { org_id } = await seeded(t)
    const reserved = await demoId(`issue:${MARKETING_DEMO.issues[0].key}`)
    const detach = await t.run((ctx) =>
      ctx.db.insert('archived_detaches', {
        parent_id: reserved,
        actor_id: uuid(),
        deleted_at: NOW,
        progress_at: NOW,
        attempts: 0,
      }),
    )
    await wipe(t)
    expect(await usedIds(t, org_id)).toMatchObject([{ row_id: reserved, kept: expect.any(Number) }])
    const refusal = await expectRefusal(
      seed(t, NEXT_ANCHOR),
      'conflict',
      /reserved task id is still taken by this demo/,
    )
    expect(refusal.data.reason).toBe('demo_id_taken')
    // the seed wrote nothing
    expect(await t.query(inspectRef, TARGET)).toMatchObject({
      counts: { projects: 0, subprojects: 0, tasks: 0 },
    })
    for (const table of ['teams', 'labels'] as const)
      expect(
        await t.run((ctx) =>
          ctx.db
            .query(table)
            .withIndex('by_org', (q) => q.eq('org_id', org_id))
            .collect(),
        ),
        table,
      ).toEqual([])
    // once the detach ended, a reset lets the id go and seeds
    await t.run((ctx) => ctx.db.delete(detach))
    await reset(t, NEXT_ANCHOR)
    expect(await usedIds(t, org_id)).toHaveLength(
      MARKETING_DEMO.issues.length + MARKETING_DEMO.projects.length,
    )
  })

  it("refuses a reset before its wipe when another organization's row holds a reserved id the demo holds live", async () => {
    const t = newAuthT()
    const foreign = await withOrg(t)
    await seeded(t)
    const reserved = await demoId(`issue:${MARKETING_DEMO.issues[0].key}`)
    // an earlier release after a rollback can leave another organization's
    // row of an id the demo holds
    await t.run((ctx) =>
      ctx.db.insert('used_ids', { table: 'issues', row_id: reserved, org_id: foreign.org.id }),
    )
    const refusal = await expectRefusal(
      checkReserved(t),
      'conflict',
      /reserved task id belongs to another organization/,
    )
    expect(refusal.data.reason).toBe('demo_id_collision')
    expect((await t.query(inspectRef, TARGET)).counts.tasks).toBe(MARKETING_DEMO.issues.length)
  }, 60_000)
})

describe('marketing demo seed steps', () => {
  // Every call of a seed, a check or a wipe does a small, bounded part of
  // the seed, under the caps this test sets.
  // The Overview's counts of every task, made and stamped in one call at
  // the end (model/overviewCounts.ts countWhole), write a group row for each
  // of the 90 tasks and their count rows, and the call moves its receipt on,
  // so that call alone may write COUNTS_WRITES.
  it('seeds, checks and wipes in calls of at most 340 index ranges, 350 documents read and 150 written', async () => {
    // convex-test reads these at the start of each call, so the counts
    // call can get its own cap
    const limits = { databaseQueries: 340, documentsRead: 350, documentsWritten: 150 }
    const t = newAuthT({ transactionLimits: limits })
    const { org_id } = await provision(t)
    const counts = RESERVED_PARTS + NORTHSTAR_STEPS.findIndex((step) => step.kind === 'counts')
    const answers = [await apply(t, 'seed')]
    while (answers.at(-1)?.seed_done === false && answers.length < 200) {
      limits.documentsWritten = answers.at(-1)?.seed_step === counts ? COUNTS_WRITES : 150
      answers.push(await apply(t, 'seed'))
    }
    limits.documentsWritten = 150
    const steps = answers[0].seed_steps ?? 0
    // the check parts, the work and the usage history
    expect(steps).toBe(RESERVED_PARTS + NORTHSTAR_STEPS.length + 1)
    expect(answers.slice(0, -1).map((a) => [a.state, a.seed_step])).toEqual(
      Array.from({ length: steps }, (_, step) => ['seeding', step]),
    )
    expect(answers.at(-1)).toMatchObject({
      state: 'ready',
      seed_done: true,
      anchor: ANCHOR,
      counts: { projects: 3, subprojects: 12, tasks: MARKETING_DEMO.issues.length, users: 9 },
    })
    expect(await t.run(async (ctx) => ctx.db.query('marketing_demo').unique())).not.toHaveProperty(
      'seed',
    )
    // the check reads every count and task row at once, past these caps
    const capped = { ...limits }
    Object.assign(limits, {
      databaseQueries: 4096,
      documentsRead: 32_000,
      documentsWritten: 16_000,
    })
    await expectCountsSeeded(t, org_id, 'the seed')
    Object.assign(limits, capped)
    expect(await wipe(t)).toMatchObject({ state: 'empty', counts: { tasks: 0 } })
  }, 60_000)

  it("counts the tasks as they are at the seed's last step, a person's writes between steps included", async () => {
    const t = newAuthT()
    const { org_id } = await provision(t)
    const counts = RESERVED_PARTS + NORTHSTAR_STEPS.findIndex((step) => step.kind === 'counts')
    let answer = await apply(t, 'seed')
    while (answer.seed_done === false && (answer.seed_step ?? 0) < counts)
      answer = await apply(t, 'seed')
    // the organization is not counted yet, so these move no count
    await t.run(async (ctx) => {
      const tasks = await ctx.db
        .query('issues')
        .withIndex('by_org_archived', (q) => q.eq('org_id', org_id).eq('archived_at', undefined))
        .collect()
      const open = tasks.find((task) => task.status === 'todo' && task.parent_id === undefined)
      if (open === undefined) throw new Error('no open task')
      await ctx.db.patch(open._id, { status: 'done', paused: true })
      await ctx.db.insert('issues', {
        ...stripSystem(open),
        id: uuid(),
        num: 9_999,
        status: 'progress',
      })
    })
    while (answer.seed_done === false) answer = await apply(t, 'seed')
    await expectCountsSeeded(t, org_id, 'written to between steps')
  })

  // first call, then the check parts: the next call is the setup step
  const toSetup = async (t: T, anchor = ANCHOR) => {
    for (let call = 0; call <= RESERVED_PARTS; call++) await apply(t, 'seed', anchor)
  }
  /* Moves the live row of `issue` into Deleted items, as a delete's first
   * step leaves it while its links are still to follow. */
  const trashTask = (t: T, issue: Doc<'issues'>) =>
    t.run(async (ctx) => {
      const { _id, _creationTime, ...doc } = issue
      await ctx.db.delete(_id)
      await ctx.db.insert('deleted_rows', {
        item_id: uuid(),
        org_id: issue.org_id,
        table: 'issues',
        owner_id: issue.id,
        row_id: issue.id,
        created_ts: _creationTime,
        row: { table: 'issues', doc },
      })
    })

  it('refuses a work step whose uuid another organization took after the check parts, and writes nothing', async () => {
    const t = newAuthT()
    const foreign = await withOrg(t)
    const { org_id } = await provision(t)
    await toSetup(t)
    // a client-supplied uuid created between the check parts and the setup
    await plantProject(t, {
      org_id: foreign.org.id,
      id: await demoId(`project:${MARKETING_DEMO.projects[0].key}`),
      name: 'Customer project',
    })
    await expectRefusal(apply(t, 'seed'), 'conflict', /reserved project id belongs to another/)
    expect(await t.query(inspectRef, TARGET)).toMatchObject({
      state: 'seeding',
      counts: { projects: 0, subprojects: 0, tasks: 0 },
    })
    for (const table of ['teams', 'labels'] as const) {
      const rows = await t.run(async (ctx) =>
        ctx.db
          .query(table)
          .withIndex('by_org', (q) => q.eq('org_id', org_id))
          .collect(),
      )
      expect(rows, table).toEqual([])
    }
    expect(await countersFor(t, org_id)).toEqual({ next_issue_num: 0, next_project_num: 0 })
  }, 60_000)

  it('refuses to resume a seed once work was added or moved to Deleted items since it began', async () => {
    const t = newAuthT()
    const { org_id } = await provision(t)
    await apply(t, 'seed')
    // work added after the first call, before the setup step
    const project = await plantProject(t, { org_id, name: 'Walkthrough notes' })
    const task = await plantIssue(t, { org_id, project_id: project.id, title: 'Keep me' })
    const counters = await countersFor(t, org_id)
    await expectRefusal(seed(t), 'rule', /work was added after wipe; use reset/)
    expect(await t.run(async (ctx) => ctx.db.get(task._id))).toEqual(task)
    expect(await countersFor(t, org_id)).toEqual(counters)
    // a seeded task moved to Deleted items after the setup step
    await reset(t)
    await wipe(t)
    await toSetup(t)
    await apply(t, 'seed')
    await apply(t, 'seed')
    const seededTask = (await t.run(async (ctx) => ctx.db.query('issues').collect()))[0]
    await trashTask(t, seededTask)
    const tasks = (await t.query(inspectRef, TARGET)).counts.tasks
    await expectRefusal(seed(t), 'rule', /work changed during the seed; use reset/)
    expect((await t.query(inspectRef, TARGET)).counts.tasks).toBe(tasks)
  })

  it('refuses a work step whose row the demo already holds, and a receipt from another step layout', async () => {
    const t = newAuthT()
    const { org_id } = await provision(t)
    await toSetup(t)
    await apply(t, 'seed')
    // a demo user creates a task with a computed reserved uuid between calls
    const project = await t.run(async (ctx) =>
      ctx.db
        .query('projects')
        .withIndex('by_org', (q) => q.eq('org_id', org_id))
        .filter((q) => q.eq(q.field('type'), 'project'))
        .first(),
    )
    const reserved = await demoId(`issue:${MARKETING_DEMO.issues[0].key}`)
    await plantIssue(t, { org_id, project_id: project!.id, id: reserved, title: 'Look-alike' })
    await expectRefusal(apply(t, 'seed'), 'rule', /work changed during the seed; use reset/)
    const withId = await t.run(async (ctx) =>
      ctx.db
        .query('issues')
        .withIndex('by_uuid', (q) => q.eq('id', reserved))
        .collect(),
    )
    expect(withId.map((issue) => issue.title)).toEqual(['Look-alike'])
    // a step index written under another layout of the steps
    await reset(t)
    await wipe(t)
    await apply(t, 'seed')
    await apply(t, 'seed')
    await t.run(async (ctx) => {
      const receipt = await ctx.db.query('marketing_demo').unique()
      await ctx.db.patch(receipt!._id, { seed: { ...receipt!.seed!, layout: 'another layout' } })
    })
    await expectRefusal(apply(t, 'seed'), 'rule', /use reset to change dates or dataset version/)
  })

  it('refuses a task step whose label or parent task was deleted or moved since it was written', async () => {
    const t = newAuthT()
    await provision(t)
    await toSetup(t)
    await apply(t, 'seed')
    // a label delete is final, not a Deleted items entry
    const labelId = await demoId(`label:${MARKETING_DEMO.issues[0].labels[0]}`)
    await t.run(async (ctx) => {
      const label = await ctx.db
        .query('labels')
        .withIndex('by_uuid', (q) => q.eq('id', labelId))
        .unique()
      await ctx.db.delete(label!._id)
    })
    await expectRefusal(apply(t, 'seed'), 'rule', /a seeded label is missing; use reset/)
    expect((await t.query(inspectRef, TARGET)).counts.tasks).toBe(0)
    // a parent task gone once its step ran: the first task of a later step
    // whose parent an earlier step wrote
    await reset(t)
    await wipe(t)
    await toSetup(t)
    await apply(t, 'seed')
    const child = MARKETING_DEMO.issues.findIndex(
      (issue, index) =>
        issue.parent !== undefined &&
        MARKETING_DEMO.issues.findIndex((p) => p.key === issue.parent) <
          index - (index % NORTHSTAR_BATCH.tasks),
    )
    for (let step = 0; step < Math.floor(child / NORTHSTAR_BATCH.tasks); step++)
      await apply(t, 'seed')
    const parentId = await demoId(`issue:${MARKETING_DEMO.issues[child].parent}`)
    await t.run(async (ctx) => {
      const parent = await ctx.db
        .query('issues')
        .withIndex('by_uuid', (q) => q.eq('id', parentId))
        .unique()
      await ctx.db.delete(parent!._id)
    })
    const tasks = (await t.query(inspectRef, TARGET)).counts.tasks
    await expectRefusal(apply(t, 'seed'), 'rule', /a seeded task is missing; use reset/)
    expect((await t.query(inspectRef, TARGET)).counts.tasks).toBe(tasks)
    // the same parent moved to another project instead, with the subtasks
    // written before it, as a move carries them
    await reset(t)
    await wipe(t)
    await toSetup(t)
    await apply(t, 'seed')
    for (let step = 0; step < Math.floor(child / NORTHSTAR_BATCH.tasks); step++)
      await apply(t, 'seed')
    const home = MARKETING_DEMO.issues.find((it) => it.key === MARKETING_DEMO.issues[child].parent)
    const elsewhere = MARKETING_DEMO.projects.find(
      (project) => project.parent !== undefined && project.key !== home?.project,
    )
    const elsewhereId = await demoId(`project:${elsewhere!.key}`)
    await t.run(async (ctx) => {
      const parent = await ctx.db
        .query('issues')
        .withIndex('by_uuid', (q) => q.eq('id', parentId))
        .unique()
      const kids = await ctx.db
        .query('issues')
        .withIndex('by_parent', (q) => q.eq('parent_id', parentId))
        .collect()
      for (const row of [parent!, ...kids])
        await patchTask(ctx.db, row, { project_id: elsewhereId })
    })
    const written = (await t.query(inspectRef, TARGET)).counts.tasks
    await expectRefusal(apply(t, 'seed'), 'rule', /parent task moved to another project; use reset/)
    expect((await t.query(inspectRef, TARGET)).counts.tasks).toBe(written)
  })

  it("passes the check for an owned link whose task is in the demo's own Deleted items", async () => {
    const t = newAuthT()
    await seeded(t)
    const link = MARKETING_DEMO.links[0]
    const sourceId = await demoId(`issue:${link.source}`)
    const source = await t.run(async (ctx) =>
      ctx.db
        .query('issues')
        .withIndex('by_uuid', (q) => q.eq('id', sourceId))
        .unique(),
    )
    await trashTask(t, source!)
    await checkReserved(t)
  }, 60_000)

  it('resumes a stopped seed at its next step, refuses another anchor until a reset, and wipes a half-seeded demo', async () => {
    const t = newAuthT()
    await provision(t)
    await apply(t, 'seed')
    await apply(t, 'seed')
    expect(await t.query(inspectRef, TARGET)).toMatchObject({ state: 'seeding', anchor: ANCHOR })
    await expectRefusal(apply(t, 'seed', NEXT_ANCHOR), 'rule', /use reset to change dates/)
    // the refused call wrote nothing, and the same anchor carries on
    expect(await apply(t, 'seed')).toMatchObject({ state: 'seeding', seed_step: 2 })
    expect(await seed(t)).toMatchObject({
      state: 'ready',
      counts: { tasks: MARKETING_DEMO.issues.length },
    })
    // a seed stopped part way, then a reset to another week
    await wipe(t)
    await apply(t, 'seed', NEXT_ANCHOR)
    expect(await wipe(t, NEXT_ANCHOR)).toMatchObject({ state: 'empty', counts: { tasks: 0 } })
    expect(await t.run(async (ctx) => ctx.db.query('marketing_demo').unique())).not.toHaveProperty(
      'seed',
    )
    expect(await seed(t, NEXT_ANCHOR)).toMatchObject({ state: 'ready', anchor: NEXT_ANCHOR })
    await assertNoDanglingRefs(t, 'marketing demo resumed seed')
  }, 60_000)
})
