/* Every id a task or project held stays taken until its organization's
 * teardown ends (schema.ts used_ids). A create refuses it in any
 * organization, whichever path makes the task or project, Deleted items
 * keeps it through a move, a restore and a purge, every teardown lets it go
 * after everything else of the organization, unless something outside the
 * organization still names it, and internal/usedIdsBackfill records the ids
 * held from before the table. */

import { describe, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { byId, insertUsed, keepUsedId } from '../lib/db'
import { rule } from '../lib/functions'
import { deleteOrgDeep, REMOVAL_BUDGET } from '../model/cascade'
import { insertTask } from '../model/descriptions'
import { wipeWorkStep } from '../model/orgDeletion'
import { countFile, startOrgTotals } from '../model/storageTotals'
import {
  as,
  expectRefusal,
  NOW,
  newT,
  type OrgFixture,
  plantProject,
  type T,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import { assertNoDanglingRefs } from './refs.setup'
import {
  attach,
  deleteTask,
  forgetUsedId,
  installTrashTimers,
  itemFor,
  liveTask,
  runSteps,
} from './trash.setup'

installTrashTimers()

const ALREADY = /with this id already exists/

/** Every used_ids row of id `id`. */
const usedOf = (t: T, id: string) =>
  t.run(async (ctx) => (await ctx.db.query('used_ids').collect()).filter((r) => r.row_id === id))

/** Every used_ids row organization `orgId` holds, kept ones included. */
const usedBy = (t: T, orgId: string) =>
  t.run((ctx) =>
    ctx.db
      .query('used_ids')
      .withIndex('by_org_kept', (q) => q.eq('org_id', orgId))
      .collect(),
  )

let keys = 0

/** A new task `id` in sub-project `projectId`, created through the app by
 * `who`. */
const createTask = (t: T, who: Doc<'profiles'>, projectId: string, id: string) =>
  as(t, who).mutation(api.issues.create, {
    org_id: who.org_id,
    id,
    project_id: projectId,
    title: 'Again',
  })

/** A new project `id`, a sub-project of `parentId` when given, created
 * through the app by `who`. */
const createProject = (t: T, who: Doc<'profiles'>, id: string, parentId?: string) =>
  as(t, who).mutation(api.projects.create, {
    org_id: who.org_id,
    id,
    type: parentId === undefined ? 'meta' : 'project',
    ...(parentId === undefined ? {} : { parent_id: parentId }),
    key: `U${keys++}`,
    name: 'Again',
    sort_order: 9,
  })

/** Moves task or project `id` of `f`'s organization to Deleted items and
 * purges it for good, every step run, so no live row or stored copy holds
 * the id any more. */
async function purge(t: T, f: OrgFixture, id: string, kind: 'task' | 'project') {
  if (kind === 'task') await deleteTask(t, f, id)
  else await as(t, f.admin).mutation(api.projects.deleteDeep, { org_id: f.org.id, id })
  await runSteps(t)
  const item = await itemFor(t, id)
  await as(t, f.admin).mutation(api.deletedItems.purge, { org_id: f.org.id, ids: [item.id] })
  await runSteps(t)
  const stored = await t.run((ctx) =>
    ctx.db
      .query('deleted_rows')
      .withIndex('by_row', (q) =>
        q.eq('table', kind === 'task' ? 'issues' : 'projects').eq('row_id', id),
      )
      .first(),
  )
  expect(stored).toBeNull()
}

/** A sub-project of the other organization's project, for its tasks. */
const otherSub = (t: T, f: OrgFixture) =>
  plantProject(t, { org_id: f.otherOrg.id, type: 'project', parent_id: f.otherProject.id })

/** The id each of `uuids` calls of crypto.randomUUID answers, in order, as
 * the server's next new ids. */
function nextUuids(...uuids: string[]) {
  const spy = vi.spyOn(crypto, 'randomUUID')
  for (const id of uuids)
    spy.mockImplementationOnce(() => id as ReturnType<typeof crypto.randomUUID>)
}

describe('a used task or project id', () => {
  it('is refused for a new task in the same organization and in another once purged', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const id = uuid()
    await createTask(t, f.user, f.sub.id, id)
    expect(await usedOf(t, id)).toMatchObject([{ table: 'issues', org_id: f.org.id }])
    await purge(t, f, id, 'task')
    expect(await liveTask(t, id)).toBeNull()
    // the purge leaves the row
    expect(await usedOf(t, id)).toMatchObject([{ table: 'issues', org_id: f.org.id }])
    await expectRefusal(createTask(t, f.user, f.sub.id, id), 'bad_request', ALREADY)
    await expectRefusal(
      createTask(t, f.otherAdmin, (await otherSub(t, f)).id, id),
      'bad_request',
      ALREADY,
    )
    // a subtask with the id is refused before its parent is checked
    const parent = uuid()
    await createTask(t, f.user, f.sub.id, parent)
    await expectRefusal(
      as(t, f.user).mutation(api.issues.create, {
        org_id: f.org.id,
        id,
        project_id: f.sub.id,
        parent_id: parent,
        title: 'Again',
      }),
      'bad_request',
      ALREADY,
    )
    expect(await usedOf(t, id)).toHaveLength(1)
  })

  it('is refused for a new project in the same organization and in another once purged', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const id = uuid()
    await createProject(t, f.admin, id, f.meta.id)
    expect(await usedOf(t, id)).toMatchObject([{ table: 'projects', org_id: f.org.id }])
    await purge(t, f, id, 'project')
    await expectRefusal(createProject(t, f.admin, id, f.meta.id), 'bad_request', ALREADY)
    await expectRefusal(createProject(t, f.admin, id), 'bad_request', ALREADY)
    await expectRefusal(createProject(t, f.otherAdmin, id), 'bad_request', ALREADY)
    expect(await usedOf(t, id)).toHaveLength(1)
  })

  it('is refused on REST and MCP creates, whose ids the server picks, should it pick one', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const task = uuid()
    const project = uuid()
    await createTask(t, f.user, f.sub.id, task)
    await createProject(t, f.admin, project, f.meta.id)
    await purge(t, f, task, 'task')
    await purge(t, f, project, 'project')
    const machine = { callerId: f.admin.id, access: 'write' as const }
    nextUuids(task)
    await expectRefusal(
      t.mutation(internal.machine.rest.createIssue, {
        ...machine,
        keyName: null,
        body: JSON.stringify({ project: f.sub.id, title: 'Again' }),
      }),
      'bad_request',
      ALREADY,
    )
    nextUuids(task)
    await expectRefusal(
      t.mutation(internal.machine.mcp.createIssue, {
        ...machine,
        project: f.sub.id,
        title: 'Again',
      }),
      'bad_request',
      ALREADY,
    )
    nextUuids(project)
    await expectRefusal(
      t.mutation(internal.machine.projects.restCreateProject, {
        ...machine,
        keyName: null,
        body: JSON.stringify({ name: 'Again' }),
      }),
      'bad_request',
      ALREADY,
    )
    nextUuids(project)
    await expectRefusal(
      t.mutation(internal.machine.projects.mcpCreateProject, { ...machine, name: 'Again' }),
      'bad_request',
      ALREADY,
    )
    // and a fresh id the server picks goes through, with its row
    const fresh = uuid()
    nextUuids(fresh)
    await t.mutation(internal.machine.mcp.createIssue, {
      ...machine,
      project: f.sub.id,
      title: 'New',
    })
    expect(await usedOf(t, fresh)).toMatchObject([{ table: 'issues', org_id: f.org.id }])
  })

  it('is refused for an id the server chose, and a restore keeps the row its id has', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const id = uuid()
    await createTask(t, f.user, f.sub.id, id)
    await purge(t, f, id, 'task')
    const doc = {
      id,
      org_id: f.otherOrg.id,
      project_id: (await otherSub(t, f)).id,
      num: 77,
      title: 'Seeded',
      description: '',
      status: 'todo' as const,
      priority: 'low' as const,
      paused: false,
      created_at: NOW,
      updated_at: NOW,
    }
    await expectRefusal(
      t.run((ctx) => insertTask(ctx.db, doc, { server: rule('a seeded id was used') })),
      'rule',
      /a seeded id was used/,
    )
    const project = uuid()
    await createProject(t, f.admin, project, f.meta.id)
    await purge(t, f, project, 'project')
    await expectRefusal(
      t.run((ctx) =>
        insertUsed(
          ctx.db,
          'projects',
          {
            id: project,
            org_id: f.otherOrg.id,
            type: 'meta',
            key: 'SEED',
            name: 'Seeded',
            description: '',
            sort_order: 0,
            num: 9,
            track_delay: true,
            created_at: NOW,
          },
          rule('a seeded id was used'),
        ),
      ),
      'rule',
      /a seeded id was used/,
    )
    // a restore writes a row only where its organization holds none
    expect(await t.run((ctx) => keepUsedId(ctx.db, 'issues', id, f.org.id))).toBe(false)
    expect(await t.run((ctx) => keepUsedId(ctx.db, 'issues', id, f.otherOrg.id))).toBe(true)
    expect(await usedOf(t, id)).toHaveLength(2)
  })

  it('comes back with a restore from Deleted items, which records an id stored before the table', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const task = uuid()
    const kept = uuid()
    const project = uuid()
    for (const id of [task, kept]) await createTask(t, f.user, f.sub.id, id)
    await createProject(t, f.admin, project, f.meta.id)
    for (const id of [task, kept]) await deleteTask(t, f, id)
    await as(t, f.admin).mutation(api.projects.deleteDeep, { org_id: f.org.id, id: project })
    await runSteps(t)
    // a task and a project stored before used_ids, whose rows the backfill
    // has not written
    await forgetUsedId(t, task)
    await forgetUsedId(t, project)
    // nobody takes a stored id meanwhile
    await expectRefusal(createTask(t, f.user, f.sub.id, kept), 'bad_request', ALREADY)
    await expectRefusal(createTask(t, f.user, f.sub.id, task), 'bad_request', ALREADY)
    const items = await Promise.all(
      [task, kept, project].map(async (id) => (await itemFor(t, id)).id),
    )
    await as(t, f.admin).mutation(api.deletedItems.restore, { org_id: f.org.id, ids: items })
    await runSteps(t)
    for (const id of [task, kept]) expect(await liveTask(t, id)).not.toBeNull()
    for (const [id, table] of [
      [task, 'issues'],
      [kept, 'issues'],
      [project, 'projects'],
    ] as const)
      expect(await usedOf(t, id)).toMatchObject([{ table, org_id: f.org.id }])
  })
})

/** Deletes `f`'s organization step by step as orgRemovals does, a few rows
 * a step, and checks after each step that its used_ids rows (`count` of
 * them) stay until the organization row, its stored-byte totals and every
 * row the deletion checks are gone. */
async function deleteInSteps(t: T, f: OrgFixture, count: number) {
  Object.assign(REMOVAL_BUDGET, { rows: 4 })
  // a recent saved export, so no deletion email is queued
  await t.run(async (ctx) => {
    const org = await byId(ctx, 'organizations', f.org.id)
    if (org) await ctx.db.patch(org._id, { last_export_confirmed_at: new Date().toISOString() })
  })
  const { delete_after } = await as(t, f.admin).action(api.orgRemovals.request, {
    org_id: f.org.id,
    confirm: f.org.slug,
  })
  vi.setSystemTime(Date.parse(delete_after) + 60_000)
  await t.action(internal.orgRemovals.begin, { org_id: f.org.id })
  let released = false
  for (let steps = 0; ; steps++) {
    const removal = await t.run((ctx) =>
      ctx.db
        .query('org_removals')
        .withIndex('by_org', (q) => q.eq('org_id', f.org.id))
        .unique(),
    )
    if (removal === null) break
    expect(steps).toBeLessThan(400)
    await t.mutation(internal.orgRemovals.step, { org_id: f.org.id })
    const left = await t.run(async (ctx) => ({
      org: await ctx.db
        .query('organizations')
        .withIndex('by_uuid', (q) => q.eq('id', f.org.id))
        .unique(),
      rows: [
        ...(await Promise.all(
          (
            [
              'issues',
              'projects',
              'profiles',
              'deleted_rows',
              'removed_access',
              'storage_org_totals',
            ] as const
          ).map((table) =>
            ctx.db
              .query(table)
              .withIndex('by_org', (q) => q.eq('org_id', f.org.id))
              .first(),
          ),
        )),
        await ctx.db
          .query('storage_task_totals')
          .withIndex('by_org_issue', (q) => q.eq('org_id', f.org.id))
          .first(),
        await ctx.db
          .query('storage_project_totals')
          .withIndex('by_org_bytes', (q) => q.eq('org_id', f.org.id))
          .first(),
      ],
    }))
    const unkept = (await usedBy(t, f.org.id)).filter((row) => row.kept === undefined)
    if (left.org !== null || left.rows.some((row) => row !== null))
      expect(unkept).toHaveLength(count)
    else if (unkept.length < count) released = true
  }
  expect(released).toBe(true)
}

describe('teardowns', () => {
  it("an organization's deletion lets its ids go last, keeps those named outside, and leaves the others", async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const live = uuid()
    const stored = uuid()
    const purged = uuid()
    const detaching = uuid()
    const doubled = uuid()
    // counted stored-byte totals, which the deletion takes out before the ids
    await t.run((ctx) => startOrgTotals(ctx, f.org.id))
    for (const id of [live, stored, purged, detaching, doubled])
      await createTask(t, f.user, f.sub.id, id)
    for (const id of [live, stored]) {
      const task = await liveTask(t, id)
      if (task === null) throw new Error('the task was not created')
      await attach(t, task, 9)
      await t.run((ctx) => countFile(ctx, task, 9))
    }
    expect(
      await t.run((ctx) =>
        ctx.db
          .query('storage_task_totals')
          .withIndex('by_org_issue', (q) => q.eq('org_id', f.org.id))
          .collect(),
      ),
    ).toHaveLength(2)
    await deleteTask(t, f, stored)
    await runSteps(t)
    for (const id of [purged, detaching, doubled]) await purge(t, f, id, 'task')
    const sub = await otherSub(t, f)
    const other = uuid()
    await createTask(t, f.otherAdmin, sub.id, other)
    await t.run(async (ctx) => {
      // a detach of a deleted task's archived subtasks still runs
      await ctx.db.insert('archived_detaches', {
        parent_id: detaching,
        actor_id: f.user.id,
        deleted_at: NOW,
        progress_at: NOW,
        attempts: 0,
      })
      // a task an earlier release wrote in the other organization during a
      // rollback, with an id this one had used
      await insertTask(
        ctx.db,
        {
          id: doubled,
          org_id: f.otherOrg.id,
          project_id: sub.id,
          num: 500,
          title: 'Written by an earlier release',
          description: '',
          status: 'todo',
          priority: 'low',
          paused: false,
          created_at: NOW,
          updated_at: NOW,
        },
        'restore',
      )
    })
    await forgetUsedId(t, doubled)
    await t.run((ctx) => keepUsedId(ctx.db, 'issues', doubled, f.org.id))
    const before = await usedBy(t, f.org.id)
    const otherBefore = await usedBy(t, f.otherOrg.id)
    await deleteInSteps(t, f, before.length)
    // only the ids still named outside stay, kept for good
    expect(
      (await usedBy(t, f.org.id)).map((row) => [row.row_id, row.kept !== undefined]).sort(),
    ).toEqual(
      [
        [detaching, true],
        [doubled, true],
      ].sort(),
    )
    // and the deletion's round is gone with the rest
    expect(await t.run((ctx) => ctx.db.query('used_id_rounds').collect())).toEqual([])
    expect(await usedBy(t, f.otherOrg.id)).toEqual(otherBefore)
    // a released id can be taken again; a kept one cannot
    await createTask(t, f.otherAdmin, sub.id, live)
    await createTask(t, f.otherAdmin, sub.id, purged)
    await expectRefusal(createTask(t, f.otherAdmin, sub.id, detaching), 'bad_request', ALREADY)
  })

  it('the Northstar wipe takes out the totals, keeps an id a pending detach names, and lets it go at the next wipe once it ended', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const named = uuid()
    const other = uuid()
    await t.run((ctx) => startOrgTotals(ctx, f.org.id))
    for (const id of [named, other]) await createTask(t, f.user, f.sub.id, id)
    // a counted file, whose totals rows the wipe takes out with its task
    const task = await liveTask(t, other)
    if (task === null) throw new Error('the task was not created')
    await attach(t, task, 9)
    await t.run((ctx) => countFile(ctx, task, 9))
    const detach = await t.run((ctx) =>
      ctx.db.insert('archived_detaches', {
        parent_id: named,
        actor_id: f.user.id,
        deleted_at: NOW,
        progress_at: NOW,
        attempts: 0,
      }),
    )
    const wipe = async () => {
      for (let calls = 0; !(await t.run((ctx) => wipeWorkStep(ctx, f.org.id, []))); calls++)
        expect(calls).toBeLessThan(20)
    }
    await wipe()
    expect(await usedOf(t, named)).toMatchObject([{ org_id: f.org.id, kept: expect.any(Number) }])
    expect(await usedOf(t, other)).toEqual([])
    expect(
      await t.run(async (ctx) => [
        ...(await ctx.db.query('storage_task_totals').collect()),
        ...(await ctx.db.query('storage_project_totals').collect()),
      ]),
    ).toEqual([])
    // a wipe while the detach still runs keeps the row
    await wipe()
    expect(await usedOf(t, named)).toHaveLength(1)
    await t.run((ctx) => ctx.db.delete(detach))
    await wipe()
    expect(await usedOf(t, named)).toEqual([])
  })

  it('a wipe in small calls looks at every kept row before it is done, past held ones at the front', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const ids = Array.from({ length: 6 }, () => uuid())
    for (const id of ids) await createTask(t, f.user, f.sub.id, id)
    const detaches = await t.run(async (ctx) => {
      const made = []
      for (const id of ids)
        made.push(
          await ctx.db.insert('archived_detaches', {
            parent_id: id,
            actor_id: f.user.id,
            deleted_at: NOW,
            progress_at: NOW,
            attempts: 0,
          }),
        )
      return made
    })
    /** Wipes in calls of `rows` budget rows until a call answers done. */
    const wipe = async (rows: number) => {
      for (let calls = 0; ; calls++) {
        expect(calls).toBeLessThan(40)
        const limit = { rows, bytes: 4 * 1024 * 1024 }
        if (await t.run((ctx) => wipeWorkStep(ctx, f.org.id, [], limit))) return
      }
    }
    await wipe(128)
    expect(await usedBy(t, f.org.id)).toHaveLength(ids.length)
    // the detaches of the last three end, so only the first three are held,
    // at the front of the range
    await t.run(async (ctx) => {
      for (const detach of detaches.slice(3)) await ctx.db.delete(detach)
    })
    // two rows a call
    await wipe(8)
    expect((await usedBy(t, f.org.id)).map((row) => row.row_id).sort()).toEqual(
      ids.slice(0, 3).sort(),
    )
  })

  it('deleteOrgDeep lets the ids go after the organization, so the guest fixture rebuilds with its own', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const id = uuid()
    await createTask(t, f.user, f.sub.id, id)
    await createTask(t, f.user, f.sub.id, uuid())
    await purge(t, f, id, 'task')
    expect(await usedBy(t, f.org.id)).toHaveLength(2)
    await t.run((ctx) => deleteOrgDeep(ctx, f.org))
    expect(await usedBy(t, f.org.id)).toEqual([])
    await assertNoDanglingRefs(t, 'after the deep delete')
    await createTask(t, f.otherAdmin, (await otherSub(t, f)).id, id)
    const { org_id } = await t.mutation(internal.internal.guestOrg.zzGuestOrg, {})
    const first = await usedBy(t, org_id)
    expect(first.length).toBe(7)
    await t.mutation(internal.internal.guestOrg.zzGuestOrg, {})
    expect((await usedBy(t, org_id)).map((row) => row.row_id).sort()).toEqual(
      first.map((row) => row.row_id).sort(),
    )
    // a rebuild whose task id a pending detach still names refuses, as one
    // transaction, and goes through once the detach ended
    const shared = await t.run(async (ctx) =>
      (await ctx.db.query('issues').collect()).find((task) => task.title === 'ZZ shared task'),
    )
    if (shared === undefined) throw new Error('the fixture has no shared task')
    const detach = await t.run((ctx) =>
      ctx.db.insert('archived_detaches', {
        parent_id: shared.id,
        actor_id: f.user.id,
        deleted_at: NOW,
        progress_at: NOW,
        attempts: 0,
      }),
    )
    await expectRefusal(
      t.mutation(internal.internal.guestOrg.zzGuestOrg, {}),
      'conflict',
      /ZZ fixture task or project id is still taken/,
    )
    expect(await usedBy(t, org_id)).toHaveLength(7)
    await t.run((ctx) => ctx.db.delete(detach))
    await t.mutation(internal.internal.guestOrg.zzGuestOrg, {})
    expect(await usedBy(t, org_id)).toHaveLength(7)
  })

  it('the guest fixture rebuilds once its organization was deleted another way while one of its ids was kept', async () => {
    const t = newT()
    const { org_id } = await t.mutation(internal.internal.guestOrg.zzGuestOrg, {})
    const shared = await t.run(async (ctx) =>
      (await ctx.db.query('issues').collect()).find((task) => task.title === 'ZZ shared task'),
    )
    if (shared === undefined) throw new Error('the fixture has no shared task')
    const detach = await t.run((ctx) =>
      ctx.db.insert('archived_detaches', {
        parent_id: shared.id,
        actor_id: uuid(),
        deleted_at: NOW,
        progress_at: NOW,
        attempts: 0,
      }),
    )
    // deleted without the fixture, which keeps the shared task's id
    await t.run(async (ctx) => {
      const org = await ctx.db
        .query('organizations')
        .withIndex('by_uuid', (q) => q.eq('id', org_id))
        .unique()
      if (org === null) throw new Error('the fixture has no organization')
      await deleteOrgDeep(ctx, org)
    })
    expect(await usedBy(t, org_id)).toMatchObject([{ row_id: shared.id }])
    await t.run((ctx) => ctx.db.delete(detach))
    await t.mutation(internal.internal.guestOrg.zzGuestOrg, {})
    expect(await usedBy(t, org_id)).toHaveLength(7)
  })
})
