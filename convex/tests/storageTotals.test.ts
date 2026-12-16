/* The stored-byte totals of task files (schema.ts storage_org_totals,
 * storage_project_totals and storage_task_totals, kept by
 * model/storageTotals.ts) and their backfill
 * (internal/storageTotalsBackfill.ts).
 *
 *   1. An attach counts its file once, in the app, over REST and over MCP,
 *      a description image included. A refused attach counts nothing.
 *   2. A delete for good takes the file out, whether a removal, the reap of a
 *      dropped description image, a purge step by step, an organization's
 *      deletion and deleteOrgDeep. A dropped image counts until its reap.
 *   3. A move between projects moves the bytes, with every subtask the
 *      move carries. A move to Deleted items and a
 *      restore change nothing, step by step. A rename renames the
 *      project's row.
 *   4. Every writer leaves alone a totals row that is not the task's or
 *      project's it writes for, such as one another organization or an
 *      earlier task of the same id left, and a recount deletes such rows of
 *      its own organization only.
 *   5. The backfill counts an organization exactly while attaches,
 *      removals, moves, purges and reaps land between its steps, reads each
 *      task once a step, and goes on from its cursor one step a call. Its
 *      dry run reports differences, the files whose task is gone and the
 *      totals of organizations that are gone without writing, counts again
 *      when writes that cancel out land between its pages, and a recount,
 *      which starts over any count another run began, mends them.
 *   6. Profile pictures and backgrounds never count, and an organization
 *      reads as counted only once it is, a new one with a used id too.
 * The public demo's cleanup is covered in demoCleanup.test.ts. */

import { describe, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import { PURGE_ORG } from '../deletedItems'
import { byId } from '../lib/db'
import { LIMITS } from '../lib/limits'
import { deleteOrgDeep, REMOVAL_BUDGET } from '../model/cascade'
import { TRASH_BUDGET } from '../model/deletedItems'
import { DROPPED_KEEP_MS } from '../model/descriptionImages'
import { wipeWorkStep } from '../model/orgDeletion'
import { insertOrgRows, newOrgDefaults } from '../model/orgs'
import {
  type Amount,
  addToOrg,
  addToProject,
  orgTotalsRow,
  projectOf,
  storageTotalsOf,
} from '../model/storageTotals'
import {
  as,
  fileState,
  NOW,
  newT,
  type OrgFixture,
  plantIssue,
  plantProject,
  type T,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import {
  DEFAULT_BUDGET,
  deleteProject,
  deleteTask,
  installTrashTimers,
  itemFor,
  runSteps,
  step as trashStep,
} from './trash.setup'
import { plantTicket } from './uploadTickets.setup'

/* edge-runtime provides Blob; convex/tsconfig's ESNext-only lib does not
 * declare it. */
declare class Blob {
  constructor(parts: unknown[], options?: { type?: string })
}

/* Download links and upload URLs read this lazily (attachments.test.ts
 * plants the same). */
const g = globalThis as unknown as { process?: { env: Record<string, string | undefined> } }
g.process ??= { env: {} }
g.process.env.BETTER_AUTH_SECRET ??= 'test-files-secret'

const MiB = 1024 * 1024
const DEFAULT_REMOVAL = { ...REMOVAL_BUDGET }

/** Counts organization `orgId`'s current files directly into its totals rows
 * via t.run. */
async function countStorage(t: T, orgId: string, _recount = false): Promise<Amount> {
  const tasks = await tasksFromFiles(t, orgId)
  return await t.run(async (ctx) => {
    for (const row of await ctx.db
      .query('storage_task_totals')
      .withIndex('by_org_issue', (q) => q.eq('org_id', orgId))
      .collect())
      await ctx.db.delete(row._id)
    for (const row of await ctx.db
      .query('storage_project_totals')
      .withIndex('by_org_bytes', (q) => q.eq('org_id', orgId))
      .collect())
      await ctx.db.delete(row._id)
    const oldOrg = await orgTotalsRow(ctx, orgId)
    if (oldOrg !== null) await ctx.db.delete(oldOrg._id)
    let bytes = 0
    let files = 0
    for (const task of tasks) {
      const project = await projectOf(ctx, orgId, task.project_id)
      await ctx.db.insert('storage_task_totals', {
        org_id: orgId,
        issue_id: task.issue_id,
        num: task.num,
        project_id: task.project_id,
        project_num: project.num,
        bytes: task.bytes,
        files: task.files,
      })
      await addToProject(
        ctx,
        orgId,
        task.project_id,
        project.num,
        {
          bytes: task.bytes,
          files: task.files,
        },
        project.name,
      )
      bytes += task.bytes
      files += task.files
    }
    await ctx.db.insert('storage_org_totals', {
      org_id: orgId,
      bytes,
      files,
      revision: (oldOrg?.revision ?? 0) + 1,
    })
    return { bytes, files }
  })
}

/** The organization's totals rows as stored, the project rows in id order
 * and the task rows in id and number order. */
const rowsOf = (t: T, orgId: string) =>
  t.run(async (ctx) => ({
    org: await ctx.db
      .query('storage_org_totals')
      .withIndex('by_org', (q) => q.eq('org_id', orgId))
      .unique(),
    projects: (
      await ctx.db
        .query('storage_project_totals')
        .withIndex('by_org_bytes', (q) => q.eq('org_id', orgId))
        .collect()
    )
      .map(({ project_id, name, bytes, files }) => ({ project_id, name, bytes, files }))
      .sort((x, y) => x.project_id.localeCompare(y.project_id)),
    tasks: (
      await ctx.db
        .query('storage_task_totals')
        .withIndex('by_org_issue', (q) => q.eq('org_id', orgId))
        .collect()
    ).map(({ issue_id, num, project_id, bytes, files }) => ({
      issue_id,
      num,
      project_id,
      bytes,
      files,
    })),
  }))

/** The organization's attachment rows, live and stored in Deleted items. */
const filesOf = (t: T, orgId: string) =>
  t.run(async (ctx) => [
    ...(await ctx.db
      .query('issue_attachments')
      .withIndex('by_org', (q) => q.eq('org_id', orgId))
      .collect()),
    ...(
      await ctx.db
        .query('deleted_rows')
        .withIndex('by_org', (q) => q.eq('org_id', orgId))
        .collect()
    ).flatMap((row) => (row.row.table === 'issue_attachments' ? [row.row.doc] : [])),
  ])

/** The bytes and files of `files`. */
const sum = (files: readonly { size_bytes: number }[]): Amount => ({
  bytes: files.reduce((n, file) => n + file.size_bytes, 0),
  files: files.length,
})

type TaskTotal = { issue_id: string; num: number; project_id: string } & Amount

/* The task totals the organization's files give, each file counted for the
 * task it belongs to: a live attachment row for the live task, else the one
 * Deleted items keeps, and a stored copy for the stored task, else for the
 * live task a project item's move has not stored yet. A file whose task is
 * gone counts nowhere. */
const tasksFromFiles = (t: T, orgId: string) =>
  t.run(async (ctx) => {
    type Owner = Pick<Doc<'issues'>, 'num' | 'project_id'>
    const live = new Map<string, Owner>()
    const kept = new Map<string, Owner>()
    for (const task of await ctx.db
      .query('issues')
      .withIndex('by_org', (q) => q.eq('org_id', orgId))
      .collect())
      live.set(task.id, task)
    const stored = await ctx.db
      .query('deleted_rows')
      .withIndex('by_org', (q) => q.eq('org_id', orgId))
      .collect()
    for (const row of stored) if (row.row.table === 'issues') kept.set(row.row.doc.id, row.row.doc)
    for (const task of await ctx.db
      .query('deleted_tasks')
      .withIndex('by_org_num', (q) => q.eq('org_id', orgId))
      .collect())
      kept.set(task.task_id, task)
    const files: [Owner | undefined, { issue_id: string; size_bytes: number }][] = []
    for (const file of await ctx.db
      .query('issue_attachments')
      .withIndex('by_org', (q) => q.eq('org_id', orgId))
      .collect())
      files.push([live.get(file.issue_id) ?? kept.get(file.issue_id), file])
    for (const row of stored)
      if (row.row.table === 'issue_attachments')
        files.push([kept.get(row.row.doc.issue_id) ?? live.get(row.row.doc.issue_id), row.row.doc])
    const tasks = new Map<string, TaskTotal>()
    for (const [owner, file] of files) {
      if (owner === undefined) continue
      const key = `${file.issue_id}:${owner.num}`
      const task = tasks.get(key) ?? {
        issue_id: file.issue_id,
        num: owner.num,
        project_id: owner.project_id,
        bytes: 0,
        files: 0,
      }
      task.bytes += file.size_bytes
      task.files += 1
      tasks.set(key, task)
    }
    return [...tasks.values()]
  })

const byTask = (x: TaskTotal, y: TaskTotal) => x.issue_id.localeCompare(y.issue_id) || x.num - y.num

/**
 * Expects organization `orgId` counted, with the rows its files give
 * (tasksFromFiles), each project row holding what the task rows that name
 * it with its number hold. Answers the organization's totals.
 */
async function expectTotals(t: T, orgId: string): Promise<Amount> {
  const tasks = await tasksFromFiles(t, orgId)
  const projects = new Map<string, { project_id: string } & Amount>()
  for (const task of tasks) {
    const project = projects.get(task.project_id) ?? { project_id: task.project_id, ...sum([]) }
    project.bytes += task.bytes
    project.files += task.files
    projects.set(task.project_id, project)
  }
  const org = { bytes: 0, files: 0 }
  for (const task of tasks) {
    org.bytes += task.bytes
    org.files += task.files
  }
  const held = await rowsOf(t, orgId)
  expect(held.org, 'the organization is counted').not.toBeNull()
  expect(held.org?.counting).toBeUndefined()
  expect({ bytes: held.org?.bytes, files: held.org?.files }).toEqual(org)
  const heldProjects = new Map<string, { project_id: string } & Amount>()
  for (const row of held.projects) {
    const project = heldProjects.get(row.project_id) ?? { project_id: row.project_id, ...sum([]) }
    project.bytes += row.bytes
    project.files += row.files
    heldProjects.set(row.project_id, project)
  }
  const sorted = <R extends { project_id: string }>(rows: Iterable<R>) =>
    [...rows].sort((x, y) => x.project_id.localeCompare(y.project_id))
  expect(sorted(heldProjects.values())).toEqual(sorted(projects.values()))
  expect([...held.tasks].sort(byTask)).toEqual([...tasks].sort(byTask))
  // each project row holds what the task rows of its number hold
  const consistent = await t.run(async (ctx) => {
    const sums = new Map<string, Amount>()
    for (const row of await ctx.db
      .query('storage_task_totals')
      .withIndex('by_org_issue', (q) => q.eq('org_id', orgId))
      .collect()) {
      const key = `${row.project_id}:${row.project_num ?? ''}`
      const at = sums.get(key) ?? { bytes: 0, files: 0 }
      sums.set(key, { bytes: at.bytes + row.bytes, files: at.files + row.files })
    }
    return (
      await ctx.db
        .query('storage_project_totals')
        .withIndex('by_org_bytes', (q) => q.eq('org_id', orgId))
        .collect()
    ).every((row) => {
      const at = sums.get(`${row.project_id}:${row.num ?? ''}`)
      return at?.bytes === row.bytes && at.files === row.files
    })
  })
  expect(consistent, 'project rows hold their task rows').toBe(true)
  return org
}

/** `bytes` zero bytes stored, with `type` as their content type when given. */
const storeBlob = (t: T, bytes: number, type?: string): Promise<Id<'_storage'>> =>
  t.run(async (ctx) => {
    const sid = await ctx.storage.store(new Blob([new Uint8Array(bytes)]) as never)
    if (type !== undefined) await ctx.db.patch(sid as never, { contentType: type } as never)
    return sid
  })

/** An attachment row of `bytes` on `task`, planted without any writer, as
 * a release before this one stored it. */
const plantFile = (t: T, task: Pick<Doc<'issues'>, 'id' | 'org_id'>, bytes: number) =>
  t.run(async (ctx) => {
    const storage_id = await ctx.storage.store(new Blob([new Uint8Array(1)]) as never)
    const _id = await ctx.db.insert('issue_attachments', {
      org_id: task.org_id,
      id: uuid(),
      issue_id: task.id,
      name: 'planted.bin',
      size_bytes: bytes,
      storage_id,
      inline: false,
      created_at: NOW,
    })
    return (await ctx.db.get(_id)) as Doc<'issue_attachments'>
  })

/** Attaches `bytes` new bytes to `issue` in the app, as `by` (the user of
 * `f.org` unless given) in `by`'s organization. */
async function attach(
  t: T,
  f: OrgFixture,
  issue: Doc<'issues'>,
  bytes: number,
  extra: { inline?: boolean; by?: Doc<'profiles'> } = {},
) {
  const storage_id = await storeBlob(t, bytes, extra.inline ? 'image/png' : undefined)
  const by = extra.by ?? f.user
  await plantTicket(t, { profile: by, issue, storageId: storage_id })
  const out = await as(t, by).mutation(api.files.attach, {
    org_id: by.org_id,
    id: uuid(),
    issue_id: issue.id,
    storage_id,
    name: extra.inline ? 'shot.png' : 'spec.pdf',
    inline: extra.inline ?? false,
  })
  if (!('attachment' in out)) throw new Error(`the attach was refused: ${out.refused.message}`)
  return { ...out.attachment, storage_id }
}

/* withOrg with the agent holding Edit on TBED (FW, PCB), counted. */
async function setup(t: T = newT()) {
  const f = await withReadingAdmin(t)
  await t.run((ctx) =>
    ctx.db.insert('project_access', {
      project_id: f.meta.id,
      profile_id: f.agent.id,
      level: 'user',
    }),
  )
  await countStorage(t, f.org.id)
  return { t, f }
}

/* Leaves organization `f.org` with what clearOrgTrash meets in a teardown:
 * a task moved into Deleted items whole with its files, and a stuck project
 * item of PCB whose task is still live under the absent project, with its
 * files. Needs fake timers. */
async function trashedAndStuck(t: T, f: OrgFixture): Promise<void> {
  const moved = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
  await attach(t, f, moved, 500)
  await attach(t, f, moved, 6, { inline: true })
  await deleteTask(t, f, moved.id)
  await runSteps(t)
  const stranded = await plantIssue(t, { org_id: f.org.id, project_id: f.sub2.id })
  await attach(t, f, stranded, 70)
  Object.assign(TRASH_BUDGET, { rows: 1, ranges: 1 })
  await deleteProject(t, f, f.sub2.id)
  Object.assign(TRASH_BUDGET, DEFAULT_BUDGET)
  const item = await itemFor(t, f.sub2.id)
  await t.run(async (ctx) => {
    const job = await ctx.db
      .query('deleted_item_jobs')
      .withIndex('by_item', (q) => q.eq('item_id', item.id))
      .unique()
    if (job?.scheduled_id !== undefined) await ctx.scheduler.cancel(job.scheduled_id)
    if (job !== null) await ctx.db.delete(job._id)
    await ctx.db.patch(item._id, { state: 'stuck' })
  })
  expect(await t.run((ctx) => byId(ctx, 'issues', moved.id))).toBeNull()
  expect((await filesOf(t, f.org.id)).filter((file) => file.issue_id === moved.id)).toHaveLength(2)
  expect(await t.run((ctx) => byId(ctx, 'issues', stranded.id))).not.toBeNull()
  expect(await t.run((ctx) => byId(ctx, 'projects', f.sub2.id))).toBeNull()
}

/* POSTs `size` bytes to the upload URL `uploadUrl` as a client would and
 * answers the stored file (records.test.ts sends the same). */
async function upload(t: T, uploadUrl: string, size: number): Promise<string> {
  const url = new URL(uploadUrl)
  const res = await (
    t as unknown as {
      fetch(
        path: string,
        init: { method: string; headers: Record<string, string>; body: Uint8Array },
      ): Promise<{ text(): Promise<string> }>
    }
  ).fetch(`${url.pathname}${url.search}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array(size),
  })
  const json = JSON.parse(await res.text()) as { storageId?: string; error?: string }
  if (json.storageId === undefined) throw new Error(`upload failed: ${json.error}`)
  return json.storageId
}

describe('attaching', () => {
  it('counts each attached file once, in the app, over REST and over MCP', async () => {
    const { t, f } = await setup()
    const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 0, files: 0 })

    // the app: a file and a description image
    await attach(t, f, issue, 100)
    await attach(t, f, issue, 10, { inline: true })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 110, files: 2 })

    // REST: the ticket, the upload and the confirm
    const rest = await t.mutation(internal.machine.records.restStartUpload, {
      callerId: f.agent.id,
      access: 'write',
      ref: issue.id,
      body: JSON.stringify({ name: 'wiring.pdf', size: 2048 }),
    })
    // an upload alone counts nothing
    const restFile = await upload(t, rest.upload_url, 2048)
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 110, files: 2 })
    await t.mutation(internal.machine.records.restConfirmUpload, {
      callerId: f.agent.id,
      access: 'write',
      keyName: 'CI key',
      ref: issue.id,
      ticket: rest.ticket,
      body: JSON.stringify({ storage_id: restFile }),
    })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 2158, files: 3 })

    // MCP: the upload tools and attach_text_file
    const mcp = JSON.parse(
      await t.mutation(internal.machine.records.mcpStartUpload, {
        callerId: f.agent.id,
        access: 'write',
        ref: issue.id,
        name: 'log.bin',
        size: 300,
      }),
    ) as { ticket: string; upload_url: string }
    const mcpFile = await upload(t, mcp.upload_url, 300)
    await t.mutation(internal.machine.records.mcpConfirmUpload, {
      callerId: f.agent.id,
      access: 'write',
      ref: issue.id,
      ticket: mcp.ticket,
      storage_id: mcpFile,
    })
    await t.action(internal.machine.records.mcpAttachTextFile, {
      callerId: f.agent.id,
      access: 'write',
      ref: issue.id,
      name: 'notes.txt',
      text: 'abc',
    })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 2461, files: 5 })
    expect((await rowsOf(t, f.org.id)).projects).toEqual([
      { project_id: f.sub.id, name: 'Firmware', bytes: 2461, files: 5 },
    ])
    expect(await t.run((ctx) => storageTotalsOf(ctx, f.org.id))).toEqual({
      bytes: 2461,
      files: 5,
    })
    // the other organization, counted too, counts nothing of it
    await countStorage(t, f.otherOrg.id)
    expect(await t.run((ctx) => storageTotalsOf(ctx, f.otherOrg.id))).toEqual({
      bytes: 0,
      files: 0,
    })
  })

  it('counts nothing for an attach that is refused, on a full task or over the cap', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const full = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const other = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    for (let i = 0; i < LIMITS.attachments.max; i++) await plantFile(t, full, 2)
    await countStorage(t, f.org.id)
    const before = await rowsOf(t, f.org.id)
    expect(before.org).toMatchObject({ bytes: 2 * LIMITS.attachments.max })

    const extra = await storeBlob(t, 50)
    await plantTicket(t, { profile: f.user, issue: full, storageId: extra })
    await expect(
      as(t, f.user).mutation(api.files.attach, {
        org_id: f.org.id,
        id: uuid(),
        issue_id: full.id,
        storage_id: extra,
        name: 'one-too-many.pdf',
        inline: false,
      }),
    ).rejects.toThrow(LIMITS.attachments.refusal)
    // the organization's cap of 10 MiB: the bytes are deleted and nothing counts
    const big = await storeBlob(t, 10 * MiB + 1)
    await plantTicket(t, { profile: f.user, issue: other, storageId: big })
    const out = await as(t, f.user).mutation(api.files.attach, {
      org_id: f.org.id,
      id: uuid(),
      issue_id: other.id,
      storage_id: big,
      name: 'huge.bin',
      inline: false,
    })
    expect(out).toHaveProperty('refused')
    expect(await fileState(t, big)).toBe('gone')
    // a file attached already cannot count twice
    const once = await attach(t, f, other, 7)
    await plantTicket(t, { profile: f.user, issue: other, storageId: once.storage_id })
    await expect(
      as(t, f.user).mutation(api.files.attach, {
        org_id: f.org.id,
        id: uuid(),
        issue_id: other.id,
        storage_id: once.storage_id,
        name: 'again.pdf',
        inline: false,
      }),
    ).rejects.toThrow('this file is already attached')
    expect(await expectTotals(t, f.org.id)).toEqual({
      bytes: 2 * LIMITS.attachments.max + 7,
      files: LIMITS.attachments.max + 1,
    })
  })

  it('leaves an organization that is not counted alone', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const file = await attach(t, f, issue, 40)
    expect(await rowsOf(t, f.org.id)).toEqual({ org: null, projects: [], tasks: [] })
    await as(t, f.user).mutation(api.files.removeAttachment, { org_id: f.org.id, id: file.id })
    expect(await rowsOf(t, f.org.id)).toEqual({ org: null, projects: [], tasks: [] })
    expect(await t.run((ctx) => storageTotalsOf(ctx, f.org.id))).toBeNull()
  })
})

describe('deleting files', () => {
  it('takes a removed file out, in the app, over REST and over MCP', async () => {
    const { t, f } = await setup()
    const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const [a, b, c] = [
      await attach(t, f, issue, 1),
      await attach(t, f, issue, 20),
      await attach(t, f, issue, 300),
    ]
    const d = await attach(t, f, issue, 4000)
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 4321, files: 4 })
    await as(t, f.user).mutation(api.files.removeAttachment, { org_id: f.org.id, id: a.id })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 4320, files: 3 })
    await t.mutation(internal.machine.records.restDeleteAttachment, {
      callerId: f.agent.id,
      access: 'write',
      keyName: 'CI key',
      ref: issue.id,
      id: b.id,
    })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 4300, files: 2 })
    await t.mutation(internal.machine.records.mcpDeleteAttachment, {
      callerId: f.agent.id,
      access: 'write',
      ref: issue.id,
      attachment: c.id,
    })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 4000, files: 1 })
    // a refused removal of the file left changes nothing
    await expect(
      as(t, f.viewer).mutation(api.files.removeAttachment, { org_id: f.org.id, id: d.id }),
    ).rejects.toThrow('no write access to this project')
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 4000, files: 1 })
  })

  it('keeps a dropped description image counted until its reap deletes it', async () => {
    vi.useFakeTimers()
    try {
      const { t, f } = await setup()
      const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
      const image = await attach(t, f, issue, 64, { inline: true })
      await attach(t, f, issue, 1000)
      const save = (description: string) =>
        as(t, f.admin).mutation(api.issues.update, {
          org_id: f.org.id,
          id: issue.id,
          patch: { description },
        })
      await save(`Wiring ![photo](att:${image.id})`)
      // the save that takes it out drops it, and its file is still stored
      await save('Wiring')
      const row = await t.run((ctx) =>
        ctx.db
          .query('issue_attachments')
          .withIndex('by_uuid', (q) => q.eq('id', image.id))
          .unique(),
      )
      expect(row?.dropped_at).toBeDefined()
      expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 1064, files: 2 })
      vi.advanceTimersByTime(DROPPED_KEEP_MS + 1)
      await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0))
      expect(await fileState(t, image.storage_id)).toBe('held')
      // a held file belongs to no organization
      expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 1000, files: 1 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes every total of an organization with its deletion in steps', async () => {
    vi.useFakeTimers()
    try {
      const { t, f } = await setup()
      const kept = await plantIssue(t, { org_id: f.otherOrg.id, project_id: f.otherProject.id })
      await countStorage(t, f.otherOrg.id)
      await plantFile(t, kept, 9)
      await countStorage(t, f.otherOrg.id, true)
      for (let i = 0; i < 3; i++) {
        const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
        await attach(t, f, issue, 10 + i)
        await attach(t, f, issue, 100)
      }
      // a task in Deleted items, a stuck project item with a live task, and
      // a task whose move to Deleted items stopped after its task row, its
      // files still live
      await trashedAndStuck(t, f)
      const trashed = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
      await attach(t, f, trashed, 1000)
      await attach(t, f, trashed, 2000)
      TRASH_BUDGET.rows = 1
      await deleteTask(t, f, trashed.id)
      Object.assign(TRASH_BUDGET, DEFAULT_BUDGET)
      expect(await t.run((ctx) => byId(ctx, 'issues', trashed.id))).toBeNull()
      expect(
        (await filesOf(t, f.org.id)).filter((file) => file.issue_id === trashed.id),
      ).toHaveLength(2)
      expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 3909, files: 11 })
      await t.run((ctx) =>
        ctx.db.insert('org_removals', {
          org_id: f.org.id,
          reason: 'requested',
          ended_at: NOW,
          delete_after: NOW,
          phase: 'profiles',
          created_at: NOW,
        }),
      )
      REMOVAL_BUDGET.rows = 3
      for (let i = 0; i < 200; i++) {
        if ((await t.run((ctx) => ctx.db.get(f.org._id))) === null) break
        // while its row lasts, it holds every file still stored
        const { org } = await rowsOf(t, f.org.id)
        if (org !== null) expect(org).toMatchObject(sum(await filesOf(t, f.org.id)))
        await t.mutation(internal.orgRemovals.step, { org_id: f.org.id })
      }
      expect(await t.run((ctx) => ctx.db.get(f.org._id))).toBeNull()
      expect(await rowsOf(t, f.org.id)).toEqual({ org: null, projects: [], tasks: [] })
      expect(await expectTotals(t, f.otherOrg.id)).toEqual({ bytes: 9, files: 1 })
    } finally {
      Object.assign(TRASH_BUDGET, DEFAULT_BUDGET)
      Object.assign(REMOVAL_BUDGET, DEFAULT_REMOVAL)
      vi.useRealTimers()
    }
  })

  it("keeps an organization's totals through the Northstar wipe of its work", async () => {
    const { t, f } = await setup()
    for (let i = 0; i < 4; i++) {
      const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
      await attach(t, f, issue, 3)
      await attach(t, f, issue, 4, { inline: true })
    }
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 28, files: 8 })
    for (let i = 0; i < 100; i++) {
      const done = await t.run((ctx) => wipeWorkStep(ctx, f.org.id, [], { rows: 3, bytes: MiB }))
      expect((await rowsOf(t, f.org.id)).org).toMatchObject(sum(await filesOf(t, f.org.id)))
      if (done) break
    }
    expect(await rowsOf(t, f.org.id)).toMatchObject({
      org: { bytes: 0, files: 0 },
      projects: [],
      tasks: [],
    })
  })

  it('ends at zero through purgeOrg and the Northstar wipe, whatever Deleted items holds', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QIVO_ENVIRONMENT', 'staging')
    vi.stubEnv('SITE_URL', 'https://preview.qivo.io')
    const batch = { ...PURGE_ORG }
    try {
      const { t, f } = await setup()
      const live = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
      await attach(t, f, live, 8)
      await trashedAndStuck(t, f)
      expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 584, files: 4 })
      PURGE_ORG.batch = 2
      for (let done = false, i = 0; !done && i < 100; i++) {
        done = (await t.mutation(internal.deletedItems.purgeOrg, { org_id: f.org.id })).done
        expect((await rowsOf(t, f.org.id)).org).toMatchObject(sum(await filesOf(t, f.org.id)))
      }
      expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 8, files: 1 })
      for (let done = false, i = 0; !done && i < 100; i++) {
        done = await t.run((ctx) => wipeWorkStep(ctx, f.org.id, [], { rows: 3, bytes: MiB }))
        expect((await rowsOf(t, f.org.id)).org).toMatchObject(sum(await filesOf(t, f.org.id)))
      }
      expect(await rowsOf(t, f.org.id)).toMatchObject({
        org: { bytes: 0, files: 0 },
        projects: [],
        tasks: [],
      })
    } finally {
      Object.assign(PURGE_ORG, batch)
      Object.assign(TRASH_BUDGET, DEFAULT_BUDGET)
      vi.unstubAllEnvs()
      vi.useRealTimers()
    }
  })

  it('takes every total of an organization with deleteOrgDeep', async () => {
    vi.useFakeTimers()
    const { t, f } = await setup()
    const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    await attach(t, f, issue, 5)
    await trashedAndStuck(t, f)
    vi.useRealTimers()
    await countStorage(t, f.otherOrg.id)
    await t.run(async (ctx) =>
      deleteOrgDeep(ctx, (await ctx.db.get(f.org._id)) as Doc<'organizations'>),
    )
    expect(await rowsOf(t, f.org.id)).toEqual({ org: null, projects: [], tasks: [] })
    expect(await rowsOf(t, f.otherOrg.id)).toMatchObject({ org: { bytes: 0, files: 0 } })
  })
})

describe('moving tasks', () => {
  it("moves a task's bytes to its new project, with the subtasks every move carries", async () => {
    const { t, f } = await setup()
    // led by the admin, who moves tasks there
    const cloud = await plantProject(t, {
      org_id: f.org.id,
      key: 'CLD',
      name: 'Cloud',
      lead_id: f.admin.id,
    })
    const backend = await plantProject(t, {
      org_id: f.org.id,
      type: 'project',
      parent_id: cloud.id,
      key: 'BE',
      name: 'Backend',
    })
    const inFw = { org_id: f.org.id, project_id: f.sub.id }
    const root = await plantIssue(t, inFw)
    const quiet = await plantIssue(t, inFw)
    const kids: Doc<'issues'>[] = []
    for (let i = 0; i < 30; i++)
      kids.push(
        await plantIssue(t, {
          ...inFw,
          parent_id: root.id,
          ...(i % 3 ? {} : { archived_at: NOW }),
        }),
      )
    await attach(t, f, root, 100, { by: f.admin })
    await attach(t, f, quiet, 5, { by: f.admin })
    for (const kid of kids) {
      await attach(t, f, kid, 2, { by: f.admin })
      await attach(t, f, kid, 1, { by: f.admin, inline: true })
    }
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 195, files: 62 })

    // to a sibling sub-project its subtasks come along
    await as(t, f.admin).mutation(api.issues.move, {
      org_id: f.org.id,
      id: root.id,
      project_id: f.sub2.id,
    })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 195, files: 62 })
    expect((await rowsOf(t, f.org.id)).projects).toEqual(
      [
        { project_id: f.sub.id, name: 'Firmware', bytes: 5, files: 1 },
        { project_id: f.sub2.id, name: 'Board rev', bytes: 190, files: 61 },
      ].sort((x, y) => x.project_id.localeCompare(y.project_id)),
    )

    // and to another top-level project
    await as(t, f.admin).mutation(api.issues.move, {
      org_id: f.org.id,
      id: root.id,
      project_id: backend.id,
    })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 195, files: 62 })
    expect((await rowsOf(t, f.org.id)).projects).toEqual(
      [
        { project_id: f.sub.id, name: 'Firmware', bytes: 5, files: 1 },
        { project_id: backend.id, name: 'Backend', bytes: 190, files: 61 },
      ].sort((x, y) => x.project_id.localeCompare(y.project_id)),
    )

    // REST and MCP move through the same core; a task without files moves
    // nothing
    const bare = await plantIssue(t, inFw)
    await t.mutation(internal.machine.rest.updateIssue, {
      callerId: f.agent.id,
      access: 'write',
      keyName: 'drive',
      ref: quiet.id,
      body: JSON.stringify({ project: 'PCB' }),
    })
    await t.mutation(internal.machine.mcp.updateIssue, {
      callerId: f.agent.id,
      access: 'write',
      ref: bare.id,
      project: 'TBED',
      sub_project: 'PCB',
    })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 195, files: 62 })
    expect((await rowsOf(t, f.org.id)).projects.map((p) => [p.project_id, p.bytes])).toEqual(
      [
        [f.sub2.id, 5],
        [backend.id, 190],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    )
  })

  it("renames the project's row with the project", async () => {
    const { t, f } = await setup()
    const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    await attach(t, f, issue, 3)
    await as(t, f.admin).mutation(api.projects.update, {
      org_id: f.org.id,
      id: f.sub.id,
      patch: { name: 'Firmware 2' },
    })
    expect((await rowsOf(t, f.org.id)).projects).toEqual([
      { project_id: f.sub.id, name: 'Firmware 2', bytes: 3, files: 1 },
    ])
  })
})

describe('Deleted items', () => {
  installTrashTimers()

  /** Runs `item`'s steps one at a time, expecting the totals unchanged
   * after each. */
  async function stepExpecting(t: T, orgId: string, itemId: string, totals: Amount) {
    for (let i = 0; i < 500; i++) {
      expect(await expectTotals(t, orgId)).toEqual(totals)
      const job = await t.run((ctx) =>
        ctx.db
          .query('deleted_item_jobs')
          .withIndex('by_item', (q) => q.eq('item_id', itemId))
          .unique(),
      )
      if (job === null) return
      await trashStep(t, itemId)
    }
    throw new Error('the item did not settle')
  }

  it('keeps every file counted once, where its task counts, through a move to Deleted items and a restore', async () => {
    const { t, f } = await setup()
    const inFw = { org_id: f.org.id, project_id: f.sub.id }
    const root = await plantIssue(t, inFw)
    const kid = await plantIssue(t, { ...inFw, parent_id: root.id })
    const inPcb = await plantIssue(t, { org_id: f.org.id, project_id: f.sub2.id })
    for (let i = 0; i < 4; i++) {
      await attach(t, f, root, 10)
      await attach(t, f, kid, 1)
      await attach(t, f, inPcb, 100)
    }
    const totals = await expectTotals(t, f.org.id)
    expect(totals).toEqual({ bytes: 444, files: 12 })
    const before = await rowsOf(t, f.org.id)
    // small steps, so each move and restore takes several
    TRASH_BUDGET.rows = 2

    // a task item, with its subtask
    await deleteTask(t, f, root.id, { subtask_ids: [kid.id] })
    const taskItem = await itemFor(t, root.id)
    await stepExpecting(t, f.org.id, taskItem.id, totals)
    expect(await rowsOf(t, f.org.id)).toEqual(before)
    await as(t, f.user).mutation(api.deletedItems.restore, { org_id: f.org.id, ids: [taskItem.id] })
    await stepExpecting(t, f.org.id, taskItem.id, totals)
    expect(await rowsOf(t, f.org.id)).toEqual(before)

    // a project item keeps its row, by name, while it is in Deleted items
    await deleteProject(t, f, f.sub2.id)
    const projectItem = await itemFor(t, f.sub2.id)
    await stepExpecting(t, f.org.id, projectItem.id, totals)
    expect(await rowsOf(t, f.org.id)).toEqual(before)
    await as(t, f.user).mutation(api.deletedItems.restore, {
      org_id: f.org.id,
      ids: [projectItem.id],
    })
    await stepExpecting(t, f.org.id, projectItem.id, totals)
    expect(await rowsOf(t, f.org.id)).toEqual(before)
  })

  it('takes purged files out step by step, and only those already deleted', async () => {
    const { t, f } = await setup()
    const root = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const kept = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    for (let i = 1; i <= 6; i++) await attach(t, f, root, i)
    await attach(t, f, kept, 1000)
    await deleteTask(t, f, root.id)
    await runSteps(t)
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 1021, files: 7 })
    const item = await itemFor(t, root.id)
    TRASH_BUDGET.rows = 2
    await as(t, f.admin).mutation(api.deletedItems.purge, { org_id: f.org.id, ids: [item.id] })
    const seen: number[] = []
    for (let i = 0; i < 100; i++) {
      // what is still stored still counts, whatever the purge has deleted
      const left = await filesOf(t, f.org.id)
      expect((await rowsOf(t, f.org.id)).org).toMatchObject(sum(left))
      seen.push(sum(left).files)
      if ((await t.run((ctx) => ctx.db.get(item._id))) === null) break
      await trashStep(t, item.id)
    }
    expect(seen.at(-1)).toBe(1)
    expect(new Set(seen).size).toBeGreaterThan(2)
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 1000, files: 1 })
  })

  it('takes out the live files a stuck item left when its purge deletes them', async () => {
    const { t, f } = await setup()
    const stranded = await plantIssue(t, { org_id: f.org.id, project_id: f.sub2.id })
    const kept = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    await attach(t, f, stranded, 40)
    await attach(t, f, stranded, 2, { inline: true })
    await attach(t, f, kept, 1)
    // the move stores the project rows and stops, and its job gives up
    Object.assign(TRASH_BUDGET, { rows: 1, ranges: 1 })
    await deleteProject(t, f, f.sub2.id)
    const item = await itemFor(t, f.sub2.id)
    await t.run(async (ctx) => {
      const job = await ctx.db
        .query('deleted_item_jobs')
        .withIndex('by_item', (q) => q.eq('item_id', item.id))
        .unique()
      if (job?.scheduled_id !== undefined) await ctx.scheduler.cancel(job.scheduled_id)
      if (job !== null) await ctx.db.delete(job._id)
      await ctx.db.patch(item._id, { state: 'stuck' })
    })
    expect(await t.run((ctx) => byId(ctx, 'issues', stranded.id))).not.toBeNull()
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 43, files: 3 })
    Object.assign(TRASH_BUDGET, DEFAULT_BUDGET)
    await as(t, f.admin).mutation(api.deletedItems.purge, { org_id: f.org.id, ids: [item.id] })
    await runSteps(t)
    expect(await t.run((ctx) => byId(ctx, 'deleted_items', item.id))).toBeNull()
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 1, files: 1 })
  })
})

describe('an id that comes back', () => {
  installTrashTimers()

  /** A sub-project of the other organization, for its tasks. */
  const otherSub = (t: T, f: OrgFixture) =>
    plantProject(t, {
      org_id: f.otherOrg.id,
      type: 'project',
      parent_id: f.otherProject.id,
      key: 'OSB',
      name: 'Other sub',
    })

  it("takes a removed or purged file out of its own task's row only, never one another task of the id left", async () => {
    const { t, f } = await setup()
    await countStorage(t, f.otherOrg.id)
    const elsewhere = await otherSub(t, f)
    const reused = uuid()
    const kept = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    // rows a task of each id left: a purged task of this organization under
    // the id a new task takes, and a task of the other organization under
    // the id of a task of this one, with the same number
    const left = { bytes: 3, files: 2 }
    const theirs = { bytes: 50, files: 2 }
    await t.run(async (ctx) => {
      await ctx.db.insert('storage_task_totals', {
        org_id: f.org.id,
        issue_id: reused,
        num: 900_000,
        project_id: f.sub.id,
        project_num: f.sub.num,
        ...left,
      })
      await addToProject(ctx, f.org.id, f.sub.id, f.sub.num, left)
      const org = await orgTotalsRow(ctx, f.org.id)
      if (org !== null) await addToOrg(ctx, org, left)
      await ctx.db.insert('storage_task_totals', {
        org_id: f.otherOrg.id,
        issue_id: kept.id,
        num: kept.num,
        project_id: elsewhere.id,
        project_num: elsewhere.num,
        ...theirs,
      })
      await addToProject(ctx, f.otherOrg.id, elsewhere.id, elsewhere.num, theirs)
      const other = await orgTotalsRow(ctx, f.otherOrg.id)
      if (other !== null) await addToOrg(ctx, other, theirs)
    })
    const otherRows = await rowsOf(t, f.otherOrg.id)
    const leftRow = { issue_id: reused, num: 900_000, project_id: f.sub.id, ...left }
    // a new task takes the id: its files count in a row of its own, and
    // removing one leaves the purged task's row as it was
    await as(t, f.admin).mutation(api.issues.create, {
      org_id: f.org.id,
      id: reused,
      project_id: f.sub2.id,
      title: 'The same id',
    })
    const second = (await t.run((ctx) => byId(ctx, 'issues', reused))) as Doc<'issues'>
    const removed = await attach(t, f, second, 40, { by: f.admin })
    expect([...(await rowsOf(t, f.org.id)).tasks].sort(byTask)).toEqual(
      [
        leftRow,
        { issue_id: reused, num: second.num, project_id: f.sub2.id, bytes: 40, files: 1 },
      ].sort(byTask),
    )
    await as(t, f.admin).mutation(api.files.removeAttachment, {
      org_id: f.org.id,
      id: removed.id,
    })
    expect((await rowsOf(t, f.org.id)).tasks).toEqual([leftRow])
    await attach(t, f, second, 50, { by: f.admin })
    // a purge takes a task's stored files out of its own row, and leaves the
    // other organization's row under its id alone
    await attach(t, f, kept, 7)
    await attach(t, f, kept, 8)
    await deleteTask(t, f, kept.id)
    await runSteps(t)
    TRASH_BUDGET.rows = 1
    await as(t, f.admin).mutation(api.deletedItems.purge, {
      org_id: f.org.id,
      ids: [(await itemFor(t, kept.id)).id],
    })
    await runSteps(t)
    expect([...(await rowsOf(t, f.org.id)).tasks].sort(byTask)).toEqual(
      [
        leftRow,
        { issue_id: reused, num: second.num, project_id: f.sub2.id, bytes: 50, files: 1 },
      ].sort(byTask),
    )
    expect((await rowsOf(t, f.org.id)).org).toMatchObject({ bytes: 53, files: 3 })
    expect(await rowsOf(t, f.otherOrg.id)).toEqual(otherRows)
  })

  it('leaves the rows another organization or another task number left under an id alone, and a recount deletes its own', async () => {
    const { t, f } = await setup()
    await countStorage(t, f.otherOrg.id)
    const elsewhere = await otherSub(t, f)
    const task = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const theirTask = await plantIssue(t, { org_id: f.otherOrg.id, project_id: elsewhere.id })
    await attach(t, f, theirTask, 8, { by: f.otherAdmin })
    // rows a purged task of the same id left: one of the other
    // organization, under its own project of this project's id, and one of
    // this organization, under another task number
    await t.run(async (ctx) => {
      const by = { bytes: 50, files: 2 }
      await ctx.db.insert('storage_task_totals', {
        org_id: f.otherOrg.id,
        issue_id: task.id,
        num: task.num,
        project_id: f.sub.id,
        project_num: f.sub.num,
        ...by,
      })
      await addToProject(ctx, f.otherOrg.id, f.sub.id, f.sub.num, by, 'Theirs')
      const other = await orgTotalsRow(ctx, f.otherOrg.id)
      if (other !== null) await addToOrg(ctx, other, by)
      const stale = { bytes: 5, files: 1 }
      await ctx.db.insert('storage_task_totals', {
        org_id: f.org.id,
        issue_id: task.id,
        num: task.num + 1000,
        project_id: f.sub.id,
        project_num: f.sub.num,
        ...stale,
      })
      await addToProject(ctx, f.org.id, f.sub.id, f.sub.num, stale)
      const org = await orgTotalsRow(ctx, f.org.id)
      if (org !== null) await addToOrg(ctx, org, stale)
    })
    const theirs = await rowsOf(t, f.otherOrg.id)
    // an attach, a move, a rename and a removal here change neither
    const file = await attach(t, f, task, 9)
    await as(t, f.admin).mutation(api.issues.move, {
      org_id: f.org.id,
      id: task.id,
      project_id: f.sub2.id,
    })
    await as(t, f.admin).mutation(api.projects.update, {
      org_id: f.org.id,
      id: f.sub.id,
      patch: { name: 'Firmware 2' },
    })
    await as(t, f.user).mutation(api.files.removeAttachment, { org_id: f.org.id, id: file.id })
    await attach(t, f, task, 6)
    expect(await rowsOf(t, f.otherOrg.id)).toEqual(theirs)
    expect((await rowsOf(t, f.org.id)).tasks).toContainEqual({
      issue_id: task.id,
      num: task.num + 1000,
      project_id: f.sub.id,
      bytes: 5,
      files: 1,
    })
    // a recount rebuilds this organization's rows from its files, without
    // the stale one, and leaves the other organization's as they are
    expect(await countStorage(t, f.org.id, true)).toEqual({ bytes: 6, files: 1 })
    expect(await expectTotals(t, f.org.id)).toEqual({ bytes: 6, files: 1 })
    expect(await rowsOf(t, f.otherOrg.id)).toEqual(theirs)
    // the other organization's recount drops its stale row too
    expect(await countStorage(t, f.otherOrg.id, true)).toEqual({ bytes: 8, files: 1 })
    expect(await expectTotals(t, f.otherOrg.id)).toEqual({ bytes: 8, files: 1 })
  })
})

describe('what never counts', () => {
  it('counts no profile picture or personal background', async () => {
    // the background's preview step stays scheduled, as in appearance.test.ts
    vi.useFakeTimers()
    vi.stubEnv('CONVEX_SITE_URL', 'https://storage-totals.convex.site')
    try {
      const { t, f } = await setup()
      const picture = await storeBlob(t, 2048, 'image/png')
      await as(t, f.user).mutation(api.files.setAvatar, {
        profile_id: f.user.id,
        storage_id: picture,
      })
      const ticket = await as(t, f.user).mutation(api.appearance.createUpload, {
        name: 'Lake.jpg',
        size: 4096,
      })
      const background = await storeBlob(t, 4096, 'image/jpeg')
      await t.mutation(internal.appearance.finalizeUpload, {
        ticket_id: ticket.ticket_id,
        minter: f.user.auth_user_id as string,
        storage_id: background,
        width: 2400,
        height: 1200,
      })
      expect(await t.run((ctx) => ctx.db.query('custom_backgrounds').collect())).toHaveLength(1)
      expect(await rowsOf(t, f.org.id)).toMatchObject({
        org: { bytes: 0, files: 0 },
        projects: [],
        tasks: [],
      })
      // nor does a count find them
      expect(await countStorage(t, f.org.id, true)).toEqual({ bytes: 0, files: 0 })
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
      vi.unstubAllEnvs()
    }
  })

  it('starts an organization whose id has totals left from one deleted without them', async () => {
    const t = newT()
    const [plain, rows] = [uuid(), uuid()]
    await t.run(async (ctx) => {
      for (const org_id of [plain, rows])
        await ctx.db.insert('storage_org_totals', { org_id, bytes: 9, files: 1, revision: 5 })
      await ctx.db.insert('storage_task_totals', {
        org_id: rows,
        issue_id: uuid(),
        num: 1,
        project_id: uuid(),
        bytes: 9,
        files: 1,
      })
    })
    const create = (id: string, slug: string) =>
      t.run((ctx) => insertOrgRows(ctx, { id, name: slug, slug, ...newOrgDefaults(NOW) }))
    // with only its own row left, it starts at zero, with one row
    await create(plain, 'plain')
    expect(await rowsOf(t, plain)).toMatchObject({
      org: { bytes: 0, files: 0, revision: 0 },
      projects: [],
      tasks: [],
    })
    // with rows of its tasks left, it is not counted until the backfill
    // deletes them and counts it
    await create(rows, 'rows')
    expect((await rowsOf(t, rows)).org).toBeNull()
    expect(await t.run((ctx) => storageTotalsOf(ctx, rows))).toBeNull()
    expect(await countStorage(t, rows)).toEqual({ bytes: 0, files: 0 })
    expect(await rowsOf(t, rows)).toMatchObject({ projects: [], tasks: [] })
  })

  it('starts a new organization counted at zero, and reads one that is not counted as unknown', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const orgId = uuid()
    await t.run((ctx) =>
      insertOrgRows(ctx, { id: orgId, name: 'Fresh', slug: 'fresh', ...newOrgDefaults(NOW) }),
    )
    expect(await t.run((ctx) => storageTotalsOf(ctx, orgId))).toEqual({ bytes: 0, files: 0 })
    expect(await t.run((ctx) => storageTotalsOf(ctx, f.org.id))).toBeNull()
  })
})
