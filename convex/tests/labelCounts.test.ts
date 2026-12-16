/* Label usage counts (schema.ts label_counts): every write keeps each
 * label's count equal to the active tasks that carry it
 * (model/labelCounts.ts), a label's count goes with the label, and the
 * backfill (internal/labelCountsBackfill.ts) counts an organization exactly
 * while writes go on between its steps. */

import { afterEach, describe, expect, it } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { byId } from '../lib/db'
import { REMOVAL_BUDGET } from '../model/cascade'
import { labelCountRow, labelCountRun, shownCount } from '../model/labelCounts'
import { LABEL_REMOVAL } from '../model/labels'
import { wipeWorkStep } from '../model/orgDeletion'
import { DEFAULT_ARCHIVE_DAYS } from '../model/orgs'
import {
  as,
  expectListCounts,
  NOW,
  newT,
  type OrgFixture,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'
import { plantNorthstar } from './northstar.setup'
import { assertNoDanglingRefs } from './refs.setup'
import { deleteProject, deleteTask, installTrashTimers, itemFor, runSteps } from './trash.setup'

installTrashTimers()
const DEFAULT_REMOVAL = { ...LABEL_REMOVAL }
afterEach(() => {
  Object.assign(LABEL_REMOVAL, DEFAULT_REMOVAL)
})

/** Each label of the organization with the active tasks that carry it,
 * counted from the rows themselves. */
const truth = (t: T, orgId: string) =>
  t.run(async (ctx) => {
    const out: Record<string, number> = {}
    const labels = ctx.db.query('labels').withIndex('by_org', (q) => q.eq('org_id', orgId))
    for await (const label of labels) out[label.id] = 0
    const tasks = ctx.db
      .query('issues')
      .withIndex('by_org_archived', (q) => q.eq('org_id', orgId).eq('archived_at', undefined))
    for await (const task of tasks) {
      const rows = ctx.db
        .query('issue_labels')
        .withIndex('by_issue', (q) => q.eq('issue_id', task.id))
      for await (const row of rows) if (row.label_id in out) out[row.label_id]++
    }
    return out
  })

/** Each label of the organization with the count a reader may show. */
const shown = (t: T, orgId: string) =>
  t.run(async (ctx) => {
    const out: Record<string, number | null> = {}
    const labels = ctx.db.query('labels').withIndex('by_org', (q) => q.eq('org_id', orgId))
    const counting = (await labelCountRun(ctx, orgId)) !== null
    for await (const label of labels)
      out[label.id] = shownCount(await labelCountRow(ctx, label.id), label, counting)
    return out
  })

/** Expects every label of the organization counted, as its rows give. */
async function expectCounted(t: T, orgId: string): Promise<Record<string, number>> {
  const counts = await truth(t, orgId)
  expect(await shown(t, orgId)).toEqual(counts)
  return counts
}

const newLabel = async (t: T, f: OrgFixture, name: string): Promise<string> => {
  const id = uuid()
  await as(t, f.admin).mutation(api.labels.create, {
    org_id: f.org.id,
    id,
    name,
    color: '#4C9AFF',
  })
  return id
}

const newTask = (t: T, f: OrgFixture, extra: { parent_id?: string; project_id?: string } = {}) =>
  as(t, f.user).mutation(api.issues.create, {
    org_id: f.org.id,
    id: uuid(),
    project_id: f.sub.id,
    title: 'Labelled task',
    ...extra,
  })

const toggle = (t: T, f: OrgFixture, issue_id: string, label_id: string, on: boolean) =>
  as(t, f.user).mutation(api.labels.toggle, { org_id: f.org.id, issue_id, label_id, on })

describe('label counts', () => {
  it('every write keeps each count equal to the active tasks carrying the label', async () => {
    const t = newT()
    const f = await withOrg(t)
    const org_id = f.org.id
    const a = await newLabel(t, f, 'Firmware')
    const b = await newLabel(t, f, 'Power')
    // a new label is counted at once
    expect(await shown(t, org_id)).toEqual({ [a]: 0, [b]: 0 })

    const parent = await newTask(t, f)
    const kid = await newTask(t, f, { parent_id: parent.id })
    const other = await newTask(t, f)
    for (const task of [parent, kid, other]) await toggle(t, f, task.id, a, true)
    await toggle(t, f, parent.id, b, true)
    // asking for the state a task has already moves nothing
    await toggle(t, f, parent.id, b, true)
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 3, [b]: 1 })
    await toggle(t, f, other.id, a, false)
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 2, [b]: 1 })
    await toggle(t, f, other.id, a, true)

    // the archive takes the subtask with it, and the subtask's restore
    // brings its parent back
    await as(t, f.user).mutation(api.issues.archive, { org_id, id: parent.id, reason: 'Done' })
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 1, [b]: 0 })
    // a label put on or taken off an archived task counts nowhere
    await toggle(t, f, kid.id, b, true)
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 1, [b]: 0 })
    await as(t, f.user).mutation(api.issues.unarchive, { org_id, id: kid.id })
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 3, [b]: 2 })

    // a machine update archives before it changes the labels
    await t.run((ctx) =>
      ctx.db.insert('project_access', {
        project_id: f.meta.id,
        profile_id: f.agent.id,
        level: 'user',
      }),
    )
    const machine = (args: {
      archived?: boolean
      add_labels?: string[]
      remove_labels?: string[]
    }) =>
      t.mutation(internal.machine.mcp.updateIssue, {
        callerId: f.agent.id,
        access: 'write',
        ref: `QN-${other.num}`,
        ...args,
      })
    await machine({ archived: true, remove_labels: [a], add_labels: [b] })
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 2, [b]: 2 })
    await machine({ archived: false })
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 2, [b]: 3 })

    // a task in an archived project stays active, and so does its count
    await as(t, f.admin).mutation(api.projects.archive, { org_id, id: f.meta.id })
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 2, [b]: 3 })
    await as(t, f.admin).mutation(api.projects.unarchive, { org_id, id: f.meta.id })

    // a Done task counts until the nightly archive takes it
    const stale = await newTask(t, f)
    await toggle(t, f, stale.id, a, true)
    await t.run(async (ctx) => {
      const row = (await byId(ctx, 'issues', stale.id)) as Doc<'issues'>
      await ctx.db.patch(row._id, {
        status: 'done',
        done_at: new Date(Date.parse(NOW) - (DEFAULT_ARCHIVE_DAYS + 1) * 86_400_000).toISOString(),
      })
    })
    expect((await expectCounted(t, org_id))[a]).toBe(3)
    await t.mutation(internal.jobs.archiveDoneIssues, { now: NOW })
    await runSteps(t)
    expect((await t.run((ctx) => byId(ctx, 'issues', stale.id)))?.archived_at).toBe(NOW)
    expect((await expectCounted(t, org_id))[a]).toBe(2)

    // a task to Deleted items, its subtask left behind, and back
    await deleteTask(t, f, parent.id)
    await runSteps(t)
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 1, [b]: 2 })
    const taskItem = await itemFor(t, parent.id)
    await as(t, f.user).mutation(api.deletedItems.restore, { org_id, ids: [taskItem.id] })
    await runSteps(t)
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 2, [b]: 3 })

    // a project with its tasks to Deleted items and back
    await deleteProject(t, f, f.sub.id)
    await runSteps(t)
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 0, [b]: 0 })
    const projectItem = await itemFor(t, f.sub.id)
    await as(t, f.user).mutation(api.deletedItems.restore, { org_id, ids: [projectItem.id] })
    await runSteps(t)
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 2, [b]: 3 })

    // and out for good
    await deleteProject(t, f, f.sub.id)
    await runSteps(t)
    const gone = await itemFor(t, f.sub.id)
    await as(t, f.admin).mutation(api.deletedItems.purge, { org_id, ids: [gone.id] })
    await runSteps(t)
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 0, [b]: 0 })

    // a label's count goes with it
    await as(t, f.admin).mutation(api.labels.remove, { org_id, id: b })
    expect(await t.run((ctx) => labelCountRow(ctx, b))).toBeNull()
    expect(await expectCounted(t, org_id)).toEqual({ [a]: 0 })
    await assertNoDanglingRefs(t, 'label counts')
  }, 60_000)

  it('a label deleted in steps leaves its assignments counted nowhere, and its id comes back at zero', async () => {
    const t = newT()
    const f = await withOrg(t)
    const org_id = f.org.id
    Object.assign(LABEL_REMOVAL, { inline: 1, step: 1 })
    const doomed = await newLabel(t, f, 'Doomed')
    const kept = await newLabel(t, f, 'Kept')
    const tasks = []
    for (let n = 0; n < 4; n++) {
      const task = await newTask(t, f)
      await toggle(t, f, task.id, doomed, true)
      await toggle(t, f, task.id, kept, true)
      tasks.push(task)
    }
    // one archived, so the delete reaches past the active tasks
    await as(t, f.user).mutation(api.issues.archive, { org_id, id: tasks[3].id, reason: 'Done' })
    expect(await expectCounted(t, org_id)).toEqual({ [doomed]: 3, [kept]: 3 })

    await as(t, f.admin).mutation(api.labels.remove, { org_id, id: doomed })
    expect(await t.run((ctx) => labelCountRow(ctx, doomed))).toBeNull()
    // an archive and a restore between the steps move only the kept label
    await as(t, f.user).mutation(api.issues.archive, { org_id, id: tasks[0].id, reason: 'Done' })
    await as(t, f.user).mutation(api.issues.unarchive, { org_id, id: tasks[3].id })
    expect(await expectCounted(t, org_id)).toEqual({ [kept]: 3 })
    await runSteps(t)
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('issue_labels')
          .withIndex('by_label', (q) => q.eq('label_id', doomed))
          .collect(),
      ),
    ).toEqual([])
    expect(await expectCounted(t, org_id)).toEqual({ [kept]: 3 })

    // the freed id, taken by a label in another organization, starts at zero
    await as(t, f.otherAdmin).mutation(api.labels.create, {
      org_id: f.otherOrg.id,
      id: doomed,
      name: 'Doomed',
      color: '#4C9AFF',
    })
    expect(await expectCounted(t, f.otherOrg.id)).toEqual({ [doomed]: 0 })

    // a row an earlier release left for a deleted label never passes to a
    // new label with its id
    const reused = uuid()
    await t.run((ctx) =>
      ctx.db.insert('label_counts', { label_id: reused, org_id, active_tasks: 7, revision: 3 }),
    )
    await as(t, f.admin).mutation(api.labels.create, {
      org_id,
      id: reused,
      name: 'Reused',
      color: '#4C9AFF',
    })
    expect(await t.run((ctx) => labelCountRow(ctx, reused))).toMatchObject({
      org_id,
      active_tasks: 0,
      revision: 4,
    })
    await assertNoDanglingRefs(t, 'label removal')
  }, 60_000)

  it('the Northstar seed counts its labels, and its wipe takes the counts with the labels', async () => {
    const t = newT()
    const { org, profiles } = await plantNorthstar(t)
    const counts = await expectCounted(t, org.id)
    expect(Object.values(counts).some((n) => n > 0)).toBe(true)
    // small steps, with a label count step between two, as a backfill run
    // meanwhile would take; the wipe deletes the Overview's rows too
    let done = false
    for (let n = 0; n < 300 && !done; n++) {
      done = await t.run((ctx) =>
        wipeWorkStep(
          ctx,
          org.id,
          profiles.map((p) => p.id),
          { rows: 16, bytes: 4 * 1024 * 1024 },
        ),
      )
      await expectListCounts(t, org.id)
    }
    expect(done).toBe(true)
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('label_counts')
          .withIndex('by_org', (q) => q.eq('org_id', org.id))
          .collect(),
      ),
    ).toEqual([])
  }, 60_000)

  it('the guest fixture and a new organization start their labels at zero', async () => {
    const t = newT()
    const { org_id } = await t.mutation(internal.internal.guestOrg.zzGuestOrg, {})
    expect(Object.values(await expectCounted(t, org_id))).toEqual([0])
    expect((await t.mutation(internal.internal.guestOrg.zzGuestOrg, {})).torn_down).toBe(true)
    expect(Object.values(await expectCounted(t, org_id))).toEqual([0])
    const made = await t.mutation(internal.adminOrgs.insertOrganization, {
      name: 'Starter Labs',
      people: [{ name: 'Ada', email: 'ada@starter.test', role: 'admin' }],
      actor: { auth_user_id: 'operator', email: 'operator@qivo.test' },
    })
    expect(Object.values(await expectCounted(t, made.org_id))).toEqual([0, 0])
  })

  it("an organization's deletion in steps takes every count with it", async () => {
    const t = newT()
    const f = await withOrg(t)
    const org_id = f.org.id
    const a = await newLabel(t, f, 'Alpha')
    for (let n = 0; n < 3; n++) await toggle(t, f, (await newTask(t, f)).id, a, true)
    const team = uuid()
    await as(t, f.admin).mutation(api.teams.create, { org_id, id: team, name: 'Counted' })
    await as(t, f.admin).mutation(api.teams.addMember, {
      org_id,
      team_id: team,
      profile_id: f.user.id,
    })
    await t.run(async (ctx) => {
      // a backfill run that has just started
      await ctx.db.insert('label_count_runs', {
        org_id,
        counting: false,
        through: Number.MIN_SAFE_INTEGER,
      })
      await ctx.db.insert('org_removals', {
        org_id,
        reason: 'requested',
        ended_at: NOW,
        delete_after: NOW,
        phase: 'profiles',
        created_at: NOW,
      })
    })
    // small steps, so each phase stops between its rows
    REMOVAL_BUDGET.rows = 4
    // the organization goes before the removal row, which goes last
    const gone = () =>
      t.run(
        async (ctx) =>
          (await ctx.db
            .query('org_removals')
            .withIndex('by_org', (q) => q.eq('org_id', org_id))
            .first()) === null,
      )
    for (let n = 0; n < 300 && !(await gone()); n++) {
      await t.mutation(internal.orgRemovals.step, { org_id })
      await expectListCounts(t, org_id)
    }
    expect(await gone()).toBe(true)
    expect(await t.run((ctx) => byId(ctx, 'organizations', org_id))).toBeNull()
    for (const table of ['label_counts', 'team_counts', 'label_count_runs'] as const)
      expect(
        (await t.run((ctx) => ctx.db.query(table).collect())).filter((r) => r.org_id === org_id),
        table,
      ).toEqual([])
    await assertNoDanglingRefs(t, 'organization deletion')
  }, 60_000)

  it('an organization deletion past its labels and teams deletes the counts an earlier release left', async () => {
    const t = newT()
    const f = await withOrg(t)
    const org_id = f.org.id
    await t.run((ctx) =>
      ctx.db.insert('org_removals', {
        org_id,
        reason: 'requested',
        ended_at: NOW,
        delete_after: NOW,
        phase: 'profiles',
        created_at: NOW,
      }),
    )
    REMOVAL_BUDGET.rows = 2
    const phase = async () =>
      (
        await t.run((ctx) =>
          ctx.db
            .query('org_removals')
            .withIndex('by_org', (q) => q.eq('org_id', org_id))
            .first(),
        )
      )?.phase
    for (
      let n = 0;
      n < 300 && !['activity', 'webhooks', 'billing', 'finish'].includes((await phase()) ?? '');
      n++
    )
      await t.mutation(internal.orgRemovals.step, { org_id })
    // an earlier release ran the labels and teams phases, deleting labels
    // and teams without their counts
    await t.run(async (ctx) => {
      for (let n = 0; n < 3; n++) {
        await ctx.db.insert('label_counts', {
          label_id: uuid(),
          org_id,
          active_tasks: n,
          revision: 0,
        })
        await ctx.db.insert('team_counts', { team_id: uuid(), org_id, members: n, revision: 0 })
      }
    })
    for (let n = 0; n < 300 && (await phase()) !== undefined; n++)
      await t.mutation(internal.orgRemovals.step, { org_id })
    expect(await phase()).toBeUndefined()
    expect(await t.run((ctx) => byId(ctx, 'organizations', org_id))).toBeNull()
    for (const table of ['label_counts', 'team_counts'] as const)
      expect(
        (await t.run((ctx) => ctx.db.query(table).collect())).filter((r) => r.org_id === org_id),
        table,
      ).toEqual([])
  }, 60_000)
})
