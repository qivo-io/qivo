/* The live counts of an organization (schema.ts org_counters active_tasks
 * and live_projects), which Qivo Admin's usage reads: every write of a task
 * or project keeps them equal to the organization's active tasks and live
 * projects (model/orgs.ts tallyRows), the backfill
 * (internal/liveCountsBackfill.ts) counts an organization exactly while
 * writes go on between its steps, and the root part sends neither count to
 * anyone. */

import { makeFunctionReference } from 'convex/server'
import { describe, expect, it } from 'vitest'
import { api, internal } from '../_generated/api'
import { DEFAULT_ARCHIVE_DAYS } from '../model/orgs'
import {
  as,
  expectLiveCounts,
  NOW,
  newT,
  type OrgFixture,
  plantIssue,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'
import { deleteProject, deleteTask, installTrashTimers, itemFor, runSteps } from './trash.setup'

installTrashTimers()

/** The organization's row in the root part, as `who` (`f.user` unless
 * given) reads it. */
const rootRow = async (t: T, f: OrgFixture, who: OrgFixture['user'] = f.user) => {
  const root = await as(t, who).query(makeFunctionReference<'query'>('workspace:root'), {})
  return (root as { orgs: { id: string }[] }).orgs.find((o) => o.id === f.org.id)
}

const create = (t: T, f: OrgFixture, extra: { parent_id?: string } = {}) =>
  as(t, f.user).mutation(api.issues.create, {
    org_id: f.org.id,
    id: uuid(),
    project_id: f.sub.id,
    title: 'Counted task',
    ...extra,
  })

describe('live counts', () => {
  it('every write of a task or project keeps the counts equal to the rows', async () => {
    const t = newT()
    const f = await withOrg(t)
    const org_id = f.org.id
    // done long enough ago for the nightly archive, planted before counting
    const stale = await plantIssue(t, {
      org_id,
      project_id: f.sub.id,
      status: 'done',
      done_at: new Date(Date.parse(NOW) - DEFAULT_ARCHIVE_DAYS * 86_400_000).toISOString(),
    })
    await plantIssue(t, { org_id, project_id: f.sub.id, archived_at: NOW })
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('org_counters')
        .withIndex('by_org', (q) => q.eq('org_id', org_id))
        .unique()
      if (row !== null) await ctx.db.patch(row._id, { active_tasks: 1, live_projects: 4 })
    })
    expect(await expectLiveCounts(t, org_id)).toEqual({ active_tasks: 1, live_projects: 4 })

    // creates: a task, its subtask and a project
    const parent = await create(t, f)
    const kid = await create(t, f, { parent_id: parent.id })
    await as(t, f.user).mutation(api.projects.create, {
      org_id,
      id: uuid(),
      type: 'meta',
      key: 'CNT',
      name: 'Counted project',
      sort_order: 9,
    })
    expect(await expectLiveCounts(t, org_id)).toEqual({ active_tasks: 3, live_projects: 5 })

    // the archive takes the subtask with it, and the subtask's restore
    // brings its parent back
    await as(t, f.user).mutation(api.issues.archive, { org_id, id: parent.id, reason: 'Moved on' })
    expect((await expectLiveCounts(t, org_id)).active_tasks).toBe(1)
    await as(t, f.user).mutation(api.issues.unarchive, { org_id, id: kid.id })
    expect((await expectLiveCounts(t, org_id)).active_tasks).toBe(3)

    // a machine archive and restore
    await t.run((ctx) =>
      ctx.db.insert('project_access', {
        project_id: f.meta.id,
        profile_id: f.agent.id,
        level: 'user',
      }),
    )
    const machine = (archived: boolean) =>
      t.mutation(internal.machine.mcp.updateIssue, {
        callerId: f.agent.id,
        access: 'write',
        ref: `QN-${kid.num}`,
        archived,
      })
    await machine(true)
    expect((await expectLiveCounts(t, org_id)).active_tasks).toBe(2)
    await machine(false)
    expect((await expectLiveCounts(t, org_id)).active_tasks).toBe(3)

    // the nightly archive
    await t.mutation(internal.jobs.archiveDoneIssues, { now: NOW })
    await runSteps(t)
    expect((await t.run((ctx) => ctx.db.get(stale._id)))?.archived_at).toBe(NOW)
    expect((await expectLiveCounts(t, org_id)).active_tasks).toBe(2)

    // a task to Deleted items, its subtask left behind, and back
    await deleteTask(t, f, parent.id)
    await runSteps(t)
    expect((await expectLiveCounts(t, org_id)).active_tasks).toBe(1)
    const taskItem = await itemFor(t, parent.id)
    await as(t, f.user).mutation(api.deletedItems.restore, { org_id, ids: [taskItem.id] })
    await runSteps(t)
    expect((await expectLiveCounts(t, org_id)).active_tasks).toBe(2)

    // a project with its tasks to Deleted items and back
    await deleteProject(t, f, f.sub.id)
    await runSteps(t)
    expect(await expectLiveCounts(t, org_id)).toEqual({ active_tasks: 0, live_projects: 4 })
    const projectItem = await itemFor(t, f.sub.id)
    await as(t, f.user).mutation(api.deletedItems.restore, { org_id, ids: [projectItem.id] })
    await runSteps(t)
    expect(await expectLiveCounts(t, org_id)).toEqual({ active_tasks: 2, live_projects: 5 })

    // and out for good
    await deleteProject(t, f, f.sub.id)
    await runSteps(t)
    const gone = await itemFor(t, f.sub.id)
    await as(t, f.admin).mutation(api.deletedItems.purge, { org_id, ids: [gone.id] })
    await runSteps(t)
    expect(await expectLiveCounts(t, org_id)).toEqual({ active_tasks: 0, live_projects: 4 })
  }, 60_000)

  it('sends no count of tasks or projects in the root part, to an admin, a user, a guest or a Viewer', async () => {
    const t = newT()
    const f = await withOrg(t)
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('org_counters')
        .withIndex('by_org', (q) => q.eq('org_id', f.org.id))
        .unique()
      if (row !== null) await ctx.db.patch(row._id, { active_tasks: 0, live_projects: 4 })
    })
    for (let i = 0; i < 3; i++) await create(t, f)
    const counted = await expectLiveCounts(t, f.org.id)
    expect(counted.active_tasks).toBeGreaterThan(0)
    for (const who of [f.admin, f.user, f.guest, f.viewer]) {
      const row = await rootRow(t, f, who)
      // the task number the creates preview the next number from, and no
      // count of the organization's work
      expect(row, who.name).toHaveProperty('next_issue_num')
      expect(row, who.name).not.toHaveProperty('active_tasks')
      expect(row, who.name).not.toHaveProperty('live_projects')
    }
  })

  it('the guest fixture counts the rows it plants, also when it plants them again', async () => {
    const t = newT()
    const zz = () => t.mutation(internal.internal.guestOrg.zzGuestOrg, {})
    const { org_id } = await zz()
    expect(await expectLiveCounts(t, org_id)).toEqual({ active_tasks: 3, live_projects: 4 })
    expect((await zz()).torn_down).toBe(true)
    expect(await expectLiveCounts(t, org_id)).toEqual({ active_tasks: 3, live_projects: 4 })
  })
})
