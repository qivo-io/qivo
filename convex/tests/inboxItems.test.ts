import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { byId } from '../lib/db'
import type { MessageKind } from '../lib/enums'
import { deleteOrgDeep } from '../model/cascade'
import { itemEdits, REKEY } from '../model/inboxItems'
import {
  INBOX_BATCH,
  INLINE_TRIMS,
  ITEM_UNREAD_CAP,
  markAllMessagesRead,
  markMessagesRead,
  markMessagesUnread,
  newItemTrims,
  postMessage,
  readArchivedProjectMessages,
  readArchivedTaskMessages,
  removeMessages,
  removeReadMessages,
  snoozeMessages,
  wakeSnoozedItem,
} from '../model/messages'
import { wipeWorkStep } from '../model/orgDeletion'
import {
  as,
  NOW,
  newT,
  type OrgFixture,
  plantIssue,
  plantProject,
  type T,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import { at, drift, markRead, markUnread, post, removeIds, snoozeIds } from './inboxItems.setup'
import { plantNorthstar } from './northstar.setup'
import { assertNoDanglingRefs } from './refs.setup'
import { deleteProject, deleteTask, installTrashTimers, itemFor, runSteps } from './trash.setup'

installTrashTimers()
const DEFAULT_REKEY = { ...REKEY }
afterEach(() => {
  Object.assign(REKEY, DEFAULT_REKEY)
})

/* The stored item of one pair, or null. */
const itemOfPair = (t: T, recipient_id: string, issue_id: string) =>
  t.run((ctx) =>
    ctx.db
      .query('inbox_items')
      .withIndex('by_recipient_issue', (q) =>
        q.eq('recipient_id', recipient_id).eq('issue_id', issue_id),
      )
      .unique(),
  )

/* The recipient's build state, or null. */
const stateOf = (t: T, profile_id: string) =>
  t.run((ctx) =>
    ctx.db
      .query('inbox_state')
      .withIndex('by_profile', (q) => q.eq('profile_id', profile_id))
      .unique(),
  )

/* The pair's messages, oldest stored first. */
const pairRows = (t: T, recipient_id: string, issue_id: string) =>
  t.run((ctx) =>
    ctx.db
      .query('messages')
      .withIndex('by_recipient_issue', (q) =>
        q.eq('recipient_id', recipient_id).eq('issue_id', issue_id),
      )
      .collect(),
  )

/* Two tasks in the fixture's sub-project, sorted by id. */
async function tasks(t: T, f: OrgFixture, n = 2): Promise<Doc<'issues'>[]> {
  const out: Doc<'issues'>[] = []
  for (let i = 0; i < n; i++)
    out.push(await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id }))
  return out.sort((a, b) => (a.id < b.id ? -1 : 1))
}

describe('the item a message makes', () => {
  it('counts each kind, the unread messages and the newest one, and fails when a row is wrong', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [task] = await tasks(t, f, 1)
    expect(await stateOf(t, f.user.id)).toBeNull()
    await post(t, f, { to: f.user, task, minute: 1, kind: 'mention' })
    await post(t, f, { to: f.user, task, minute: 2, kind: 'comment' })
    const newest = await post(t, f, { to: f.user, task, minute: 3, kind: 'change' })
    // the first message to an empty inbox built its state
    expect(await stateOf(t, f.user.id)).toMatchObject({ built: true })
    expect(await itemOfPair(t, f.user.id, task.id)).toMatchObject({
      project_id: f.sub.id,
      latest_id: newest?.id,
      latest_at: at(3),
      sort_at: at(3),
      unread: true,
      unread_count: 3,
      dropped: 0,
      mentions: 1,
      comments: 1,
      changes: 1,
      snoozed: false,
      woke_rows: 0,
    })
    expect(await drift(t)).toEqual([])
    // the check fails a wrong count, a missing row and a row with no messages
    await t.run(async (ctx) => {
      const item = (await ctx.db.query('inbox_items').first())!
      await ctx.db.patch(item._id, { unread_count: 2 })
    })
    expect(await drift(t)).toEqual([expect.stringMatching(/unread_count: 2, not 3$/)])
  })

  it('one ItemEdits shared by many messages reads each item once, in its one flush', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a, b] = await tasks(t, f)
    await post(t, f, { to: f.user, task: a, minute: 0 })
    await post(t, f, { to: f.user, task: b, minute: 0 })
    const reads = await t.run(async (ctx) => {
      const items = itemEdits(ctx)
      for (let i = 1; i <= 3; i++)
        for (const task of [a, b])
          await postMessage(ctx, {
            org_id: f.org.id,
            recipient_id: f.user.id,
            issue_id: task.id,
            kind: 'comment',
            body: `Shared ${i}`,
            actor_id: f.admin.id,
            now: at(i),
            items,
          })
      const before = (await ctx.meta.getTransactionMetrics()).databaseQueries.used
      await items.flush()
      return (await ctx.meta.getTransactionMetrics()).databaseQueries.used - before
    })
    expect(reads).toBe(2)
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({ unread_count: 4 })
    expect(await drift(t)).toEqual([])
  })

  it('posts nothing to a hidden task and keeps no item for it', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const hidden = await plantIssue(t, { org_id: f.org.id, project_id: f.hidden.id })
    expect(await post(t, f, { to: f.guest, task: hidden, minute: 1 })).toBeNull()
    expect(await itemOfPair(t, f.guest.id, hidden.id)).toBeNull()
    expect(await drift(t)).toEqual([])
  })
})

describe('every message write keeps the items exact', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('mark read, mark unread and remove, by the app and by the machine inbox', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a, b] = await tasks(t, f)
    const a1 = (await post(t, f, { to: f.user, task: a, minute: 1 }))!
    const a2 = (await post(t, f, { to: f.user, task: a, minute: 2 }))!
    await post(t, f, { to: f.user, task: a, minute: 3, kind: 'comment' })
    const b1 = (await post(t, f, { to: f.user, task: b, minute: 4 }))!
    await markRead(t, f.user, [a1.id, a2.id])
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({ unread_count: 1 })
    expect(await drift(t)).toEqual([])
    await markUnread(t, f.user, [a1.id])
    expect(await drift(t)).toEqual([])
    await removeIds(t, f.user, [b1.id])
    expect(await itemOfPair(t, f.user.id, b.id)).toBeNull()
    expect(await drift(t)).toEqual([])
    // the machine inbox acts on every row of the item (machine/discussion.ts)
    await t.run(async (ctx) => {
      const me = (await byId(ctx, 'profiles', f.user.id))!
      const rows = () =>
        ctx.db
          .query('messages')
          .withIndex('by_recipient_issue', (q) => q.eq('recipient_id', me.id).eq('issue_id', a.id))
          .collect()
      await markMessagesRead(ctx, me, await rows(), at(10))
      await markMessagesUnread(ctx, me, await rows())
      await removeMessages(ctx, (await rows()).slice(0, 1))
    })
    expect(await drift(t)).toEqual([])
    await t.run(async (ctx) => {
      await removeMessages(ctx, await ctx.db.query('messages').collect())
    })
    expect(await t.run((ctx) => ctx.db.query('inbox_items').collect())).toEqual([])
  })

  it('the prune keeps the newest row, and a read newest row gives way to an arrival', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a] = await tasks(t, f, 1)
    const first = (await post(t, f, { to: f.user, task: a, minute: 1 }))!
    await markRead(t, f.user, [first.id])
    // a later arrival prunes the read row
    const next = (await post(t, f, { to: f.user, task: a, minute: 2 }))!
    expect((await pairRows(t, f.user.id, a.id)).map((m) => m.id)).toEqual([next.id])
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({
      latest_id: next.id,
      unread_count: 1,
    })
    // an arrival stored older than the read newest row is deleted at once
    await markRead(t, f.user, [next.id])
    await t.run(async (ctx) => {
      await ctx.db.patch(a._id, { archived_at: at(3) })
      await postMessage(ctx, {
        org_id: f.org.id,
        recipient_id: f.user.id,
        issue_id: a.id,
        kind: 'change',
        body: 'Older notice',
        actor_id: f.admin.id,
        now: at(0),
      })
    })
    expect((await pairRows(t, f.user.id, a.id)).map((m) => m.id)).toEqual([next.id])
    expect(await drift(t)).toEqual([])
  })

  it('snooze, the scheduled wake, an arrival, the early return and the nightly fallback', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a] = await tasks(t, f, 1)
    const one = (await post(t, f, { to: f.user, task: a, minute: 1 }))!
    await post(t, f, { to: f.user, task: a, minute: 2 })
    const until = new Date(Date.now() + 3_600_000).toISOString()
    await snoozeIds(t, f.user, [one.id], until)
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({
      snoozed: true,
      snoozed_until: until,
    })
    expect(await drift(t)).toEqual([])
    // the scheduled wake floats the item to the wake
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    const woken = (await itemOfPair(t, f.user.id, a.id))!
    expect(woken).toMatchObject({ snoozed: false, woke_rows: 2 })
    expect(woken.sort_at).toBe(woken.woke_at)
    expect(await drift(t)).toEqual([])
    // read, then news: the read rows that carried the stamp go, and so does it
    const ids = (await pairRows(t, f.user.id, a.id)).map((m) => m.id)
    await markRead(t, f.user, ids)
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({ woke_rows: 1 })
    const news = (await post(t, f, { to: f.user, task: a, minute: 30 }))!
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({
      latest_id: news.id,
      woke_rows: 0,
      sort_at: at(30),
    })
    expect((await itemOfPair(t, f.user.id, a.id))?.woke_at).toBeUndefined()
    expect(await drift(t)).toEqual([])
    // an arrival wakes a snoozed item
    const later = new Date(Date.now() + 7_200_000).toISOString()
    await snoozeIds(t, f.user, [news.id], later)
    await post(t, f, { to: f.user, task: a, minute: 31 })
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({ snoozed: false })
    expect(await drift(t)).toEqual([])
    // the early return, and the nightly fallback for a wake that was lost
    await snoozeIds(t, f.user, [news.id], later)
    await snoozeIds(t, f.user, [news.id], null)
    expect(await drift(t)).toEqual([])
    await snoozeIds(t, f.user, [news.id], later)
    await t.mutation(internal.jobs.wakeSnoozes, {
      now: new Date(Date.parse(later) + 1).toISOString(),
      woken: 0,
    })
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({ snoozed: false })
    expect(await drift(t)).toEqual([])
  })

  it('a wake of an archived task keeps only the newest row, read', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a] = await tasks(t, f, 1)
    const one = (await post(t, f, { to: f.user, task: a, minute: 1 }))!
    await post(t, f, { to: f.user, task: a, minute: 2 })
    const until = new Date(Date.now() + 3_600_000).toISOString()
    await snoozeIds(t, f.user, [one.id], until)
    await t.run(async (ctx) => {
      await ctx.db.patch(a._id, { archived_at: at(5) })
      await wakeSnoozedItem(ctx, { recipient_id: f.user.id, issue_id: a.id }, at(6))
    })
    expect(await pairRows(t, f.user.id, a.id)).toHaveLength(1)
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({ unread: false, snoozed: false })
    expect(await drift(t)).toEqual([])
  })

  it('the item cap trims an arrival inline and in the background step, counting what it dropped', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a, b] = await tasks(t, f)
    for (let i = 0; i < ITEM_UNREAD_CAP + 3; i++)
      await post(t, f, { to: f.user, task: a, minute: i })
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({
      unread_count: ITEM_UNREAD_CAP,
      dropped: 3,
    })
    expect(await drift(t)).toEqual([])
    // a fan-out past its inline trims leaves the trim to a background step
    await t.run(async (ctx) => {
      for (let i = 0; i < ITEM_UNREAD_CAP + 2; i++) {
        const trims = { ...newItemTrims(), inline: INLINE_TRIMS }
        await postMessage(ctx, {
          org_id: f.org.id,
          recipient_id: f.user.id,
          issue_id: b.id,
          kind: 'comment',
          body: `Busy ${i}`,
          actor_id: f.admin.id,
          now: at(100 + i),
          trims,
        })
      }
    })
    expect(await itemOfPair(t, f.user.id, b.id)).toMatchObject({
      unread_count: ITEM_UNREAD_CAP + 2,
    })
    expect(await drift(t)).toEqual([])
    await t.mutation(internal.messages.trimItems, { issue_id: b.id, recipients: [f.user.id] })
    expect(await itemOfPair(t, f.user.id, b.id)).toMatchObject({
      unread_count: ITEM_UNREAD_CAP,
      dropped: 2,
    })
    expect(await drift(t)).toEqual([])
  })

  it('mark all read keeps its first cutoff across batches, and remove read deletes read rows in batches', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const all = await tasks(t, f, 6)
    // 300 unread rows, two batches
    expect(INBOX_BATCH < 300 && 300 <= 2 * INBOX_BATCH).toBe(true)
    for (let i = 0; i < 300; i++) await post(t, f, { to: f.user, task: all[i % 6], minute: i })
    const user = as(t, f.user)
    const first = await user.mutation(api.messages.markAllRead, { org_id: f.org.id })
    expect(first.hasMore).toBe(true)
    expect(await drift(t)).toEqual([])
    // an arrival after the cutoff stays unread
    await post(t, f, { to: f.user, task: all[0], minute: 400 })
    const second = await user.mutation(api.messages.markAllRead, {
      org_id: f.org.id,
      before: first.before,
    })
    expect(second.hasMore).toBe(false)
    expect(await itemOfPair(t, f.user.id, all[0].id)).toMatchObject({ unread_count: 1 })
    expect(await drift(t)).toEqual([])
    await t.run(async (ctx) => {
      const me = (await byId(ctx, 'profiles', f.user.id))!
      await markAllMessagesRead(ctx, me, undefined, at(500))
    })
    for (let more = true; more; ) {
      more = (await user.mutation(api.messages.removeRead, { org_id: f.org.id })).hasMore
      expect(await drift(t)).toEqual([])
    }
    expect(await t.run((ctx) => ctx.db.query('inbox_items').collect())).toEqual([])
    // a batch of many items at once, through the model the machine inbox runs
    for (let i = 0; i < 6; i++) await post(t, f, { to: f.user, task: all[i], minute: 600 + i })
    await t.run(async (ctx) => {
      const me = (await byId(ctx, 'profiles', f.user.id))!
      await markAllMessagesRead(ctx, me, undefined, at(700))
      await removeReadMessages(ctx, me)
    })
    expect(await drift(t)).toEqual([])
  })

  it('the archive read steps, for a task and for a project, step by step', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a, b] = await tasks(t, f)
    for (const to of [f.user, f.guest])
      for (let i = 0; i < 3; i++) {
        await post(t, f, { to, task: a, minute: i })
        await post(t, f, { to, task: b, minute: 10 + i })
      }
    const until = new Date(Date.now() + 3_600_000).toISOString()
    const snoozed = (await pairRows(t, f.guest.id, a.id))[0]
    await snoozeIds(t, f.guest, [snoozed.id], until)
    // two rows a step, so a step stops inside an item and the next goes on
    await t.run(async (ctx) => {
      await ctx.db.patch(a._id, { archived_at: at(20) })
      await readArchivedTaskMessages(ctx, { issues: [a.id], batch: 2, now: at(21) })
    })
    expect(await drift(t)).toEqual([])
    await runSteps(t)
    expect(await drift(t)).toEqual([])
    expect(await itemOfPair(t, f.guest.id, a.id)).toMatchObject({ unread: false, snoozed: false })
    await t.run(async (ctx) => {
      await ctx.db.patch(f.sub._id, { archived_at: at(30) })
      await readArchivedProjectMessages(ctx, {
        project_id: f.sub.id,
        batch: 2,
        tasks: 1,
        now: at(31),
      })
    })
    expect(await drift(t)).toEqual([])
    await runSteps(t)
    expect(await itemOfPair(t, f.user.id, b.id)).toMatchObject({ unread: false })
    expect(await drift(t)).toEqual([])
  })

  it('an archive read step over 450 active tasks of 450 people stays inside the real limits', async () => {
    const t = newT({ transactionLimits: true })
    const f = await withReadingAdmin(t)
    // one unread message each, on a task each: a row, a task and an item, a
    // recipient's state and sweep row for every row the step marks. The walk
    // reads the sub-project's active tasks, so they are its 300 open and 150
    // Done tasks of the design size, more than the ARCHIVED_READ_BATCH rows
    // one step marks.
    const list: Doc<'issues'>[] = []
    for (let i = 0; i < 450; i += 150)
      await t.run(async (ctx) => {
        for (let j = i; j < i + 150; j++) {
          const id = uuid()
          await ctx.db.insert('profiles', {
            id,
            org_id: f.org.id,
            name: `Reader ${j}`,
            initials: 'RE',
            color: '#7a7ad0',
            org_role: 'admin',
            active: true,
            kind: 'person',
            created_at: NOW,
            message_retention_days: 30,
          })
          const issue = await ctx.db.insert('issues', {
            id: uuid(),
            org_id: f.org.id,
            project_id: f.sub.id,
            num: 10_000 + j,
            title: `Task ${j}`,
            status: j < 300 ? 'todo' : 'done',
            ...(j < 300 ? {} : { done_at: NOW }),
            priority: 'medium',
            paused: false,
            created_at: NOW,
            updated_at: NOW,
          })
          const task = (await ctx.db.get(issue))!
          list.push(task)
          await ctx.db.insert('project_access', {
            project_id: f.meta.id,
            profile_id: id,
            level: 'user',
          })
          const posted = await postMessage(ctx, {
            org_id: f.org.id,
            recipient_id: id,
            issue_id: task.id,
            kind: 'change',
            body: 'Update',
            actor_id: f.admin.id,
            now: at(1),
          })
          expect(posted).toBe(true)
        }
      })
    const used = await t.run(async (ctx) => {
      await ctx.db.patch(f.sub._id, { archived_at: at(2) })
      await readArchivedProjectMessages(ctx, { project_id: f.sub.id, now: at(3) })
      return await ctx.meta.getTransactionMetrics()
    })
    // The archive walk and receipt checks must fit within Convex's 4,096 ranges.
    expect(used.databaseQueries.used).toBeLessThan(3100)
    await runSteps(t)
    expect(await drift(t)).toEqual([])
    expect(
      (await t.run((ctx) => ctx.db.query('inbox_items').collect())).filter((i) => i.unread),
    ).toEqual([])
  })

  it('a nightly wake leg over hundreds of people stays inside the real limits', async () => {
    // about 2,100 ranges a leg (jobs.ts SWEEP_LIMITS.wakeItems)
    const t = newT({ transactionLimits: { databaseQueries: 2400 } })
    const f = await withReadingAdmin(t)
    // one snoozed message each, on a task each, archived since, so each
    // wake also notes the row's sweep: the most ranges a woken item costs
    const until = new Date(Date.now() + 3_600_000).toISOString()
    for (let i = 0; i < 500; i += 100)
      await t.run(async (ctx) => {
        for (let j = i; j < i + 100; j++) {
          const id = uuid()
          const _id = await ctx.db.insert('profiles', {
            id,
            org_id: f.org.id,
            name: `Sleeper ${j}`,
            initials: 'SL',
            color: '#7a7ad0',
            org_role: 'admin',
            active: true,
            kind: 'person',
            created_at: NOW,
            message_retention_days: 30,
          })
          const issue = await ctx.db.insert('issues', {
            id: uuid(),
            org_id: f.org.id,
            project_id: f.sub.id,
            num: 20_000 + j,
            title: `Task ${j}`,
            status: 'todo',
            priority: 'medium',
            paused: false,
            created_at: NOW,
            updated_at: NOW,
          })
          const task = (await ctx.db.get(issue))!
          await ctx.db.insert('project_access', {
            project_id: f.meta.id,
            profile_id: id,
            level: 'user',
          })
          const posted = await postMessage(ctx, {
            org_id: f.org.id,
            recipient_id: id,
            issue_id: task.id,
            kind: 'change',
            body: 'Update',
            actor_id: f.admin.id,
            now: at(1),
          })
          expect(posted).toBe(true)
          const me = (await ctx.db.get(_id))!
          const rows = await ctx.db
            .query('messages')
            .withIndex('by_recipient', (q) => q.eq('recipient_id', id))
            .collect()
          await snoozeMessages(ctx, me, rows, until)
          await ctx.db.patch(issue, { archived_at: at(2) })
        }
      })
    await t.mutation(internal.jobs.wakeSnoozes, {
      now: new Date(Date.parse(until) + 1).toISOString(),
      woken: 0,
    })
    await runSteps(t)
    expect(
      (await t.run((ctx) => ctx.db.query('inbox_items').collect())).filter((i) => i.snoozed),
    ).toEqual([])
    expect(await drift(t)).toEqual([])
  })

  it('an archive read step over a list of 500 tasks stays inside the real limits', async () => {
    const t = newT({ transactionLimits: true })
    const f = await withReadingAdmin(t)
    // 170 tasks with nothing to mark come first, so the step visits all of
    // them, then 330 with one unread row each for a person of its own
    const empty: string[] = []
    const marked: string[] = []
    for (let i = 0; i < 500; i += 100)
      await t.run(async (ctx) => {
        for (let j = i; j < i + 100; j++) {
          const issue = await ctx.db.insert('issues', {
            id: uuid(),
            org_id: f.org.id,
            project_id: f.sub.id,
            num: 30_000 + j,
            title: `Task ${j}`,
            status: 'todo',
            priority: 'medium',
            paused: false,
            created_at: NOW,
            updated_at: NOW,
          })
          const task = (await ctx.db.get(issue))!
          if (j < 170) {
            empty.push(task.id)
            continue
          }
          marked.push(task.id)
          const id = uuid()
          await ctx.db.insert('profiles', {
            id,
            org_id: f.org.id,
            name: `Reader ${j}`,
            initials: 'RE',
            color: '#7a7ad0',
            org_role: 'admin',
            active: true,
            kind: 'person',
            created_at: NOW,
            message_retention_days: 30,
          })
          await ctx.db.insert('project_access', {
            project_id: f.meta.id,
            profile_id: id,
            level: 'user',
          })
          const posted = await postMessage(ctx, {
            org_id: f.org.id,
            recipient_id: id,
            issue_id: task.id,
            kind: 'change',
            body: 'Update',
            actor_id: f.admin.id,
            now: at(1),
          })
          expect(posted).toBe(true)
        }
      })
    const used = await t.run(async (ctx) => {
      for (const id of [...empty, ...marked]) {
        const task = (await byId(ctx, 'issues', id))!
        await ctx.db.patch(task._id, { archived_at: at(2) })
      }
      return null
    })
    expect(used).toBeNull()
    const ranges = await t.run(async (ctx) => {
      await readArchivedTaskMessages(ctx, { issues: [...empty, ...marked], now: at(3) })
      return (await ctx.meta.getTransactionMetrics()).databaseQueries.used
    })
    // about 3,480 (model/messages.ts ARCHIVED_READ_BATCH)
    expect(ranges).toBeLessThan(3600)
    expect(
      (await t.run((ctx) => ctx.db.query('inbox_items').collect())).filter((i) => i.unread),
    ).toEqual([])
    expect(await drift(t)).toEqual([])
  })

  it('the retention sweep deletes read rows, the newest included, and the items follow', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a, b] = await tasks(t, f)
    const old = (await post(t, f, { to: f.user, task: a, minute: 1 }))!
    const keep = (await post(t, f, { to: f.user, task: b, minute: 2 }))!
    const newest = (await post(t, f, { to: f.user, task: b, minute: 3 }))!
    await t.run(async (ctx) => {
      await ctx.db.patch(f.user._id, { message_retention_days: 1 })
      const me = (await byId(ctx, 'profiles', f.user.id))!
      // read only the newest row of b, so the sweep deletes the newest row
      await markMessagesRead(ctx, me, [old, newest], at(5))
    })
    expect(await itemOfPair(t, f.user.id, b.id)).toMatchObject({ latest_id: newest.id })
    await t.mutation(internal.jobs.sweepDueProfiles, {
      profiles: [f.user.id],
      now: at(5 + 2 * 24 * 60),
      deleted: 0,
    })
    expect(await itemOfPair(t, f.user.id, a.id)).toBeNull()
    expect(await itemOfPair(t, f.user.id, b.id)).toMatchObject({
      latest_id: keep.id,
      unread_count: 1,
    })
    expect(await drift(t)).toEqual([])
  })

  it('a move re-keys the items to the new project, the rest in background steps', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a] = await tasks(t, f, 1)
    for (const to of [f.user, f.guest]) await post(t, f, { to, task: a, minute: 1 })
    // nobody follows the task, so the move's notices refresh no item
    Object.assign(REKEY, { inline: 1, step: 1 })
    await as(t, f.admin).mutation(api.issues.move, {
      org_id: f.org.id,
      id: a.id,
      project_id: f.sub2.id,
    })
    const keyed = async () =>
      (await t.run((ctx) => ctx.db.query('inbox_items').collect())).map((i) => i.project_id)
    expect((await keyed()).sort()).toEqual([f.sub.id, f.sub2.id].sort())
    await runSteps(t)
    expect(await keyed()).toEqual([f.sub2.id, f.sub2.id])
    expect(await drift(t)).toEqual([])
    // moved twice before the first move's step runs: the step reads the
    // task's project when it runs, so the later move wins, one task a step
    REKEY.bytes = 1
    const move = (project_id: string) =>
      as(t, f.admin).mutation(api.issues.move, { org_id: f.org.id, id: a.id, project_id })
    await move(f.sub.id)
    await move(f.sub2.id)
    await move(f.sub.id)
    await runSteps(t)
    expect(await keyed()).toEqual([f.sub.id, f.sub.id])
    expect(await drift(t)).toEqual([])
  })

  it('a move to another top-level project re-keys its carried subtasks, in steps', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    // the admin, who moves the task there, leads Operations
    const ops = await plantProject(t, { org_id: f.org.id, name: 'Operations', lead_id: f.admin.id })
    const dest = await plantProject(t, {
      org_id: f.org.id,
      type: 'project',
      parent_id: ops.id,
      name: 'Field work',
    })
    const parent = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const kids: Doc<'issues'>[] = []
    for (let i = 0; i < 3; i++)
      kids.push(
        await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id, parent_id: parent.id }),
      )
    for (const task of [parent, ...kids])
      for (const to of [f.user, f.guest]) await post(t, f, { to, task, minute: 1 })
    Object.assign(REKEY, { inlineTasks: 1, tasks: 1 })
    await as(t, f.admin).mutation(api.issues.move, {
      org_id: f.org.id,
      id: parent.id,
      project_id: dest.id,
    })
    const keyed = async () =>
      (await t.run((ctx) => ctx.db.query('inbox_items').collect())).filter(
        (i) => i.project_id === dest.id,
      ).length
    // the parent's rows inline, the subtasks' in steps of one task
    expect(await keyed()).toBe(2)
    expect(
      (await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect())).filter((job) =>
        job.name.includes('rekeyItems'),
      ),
    ).not.toEqual([])
    await runSteps(t)
    expect(await keyed()).toBe(8)
    expect(await drift(t)).toEqual([])
  })
})

describe('a random sequence of every inbox write', () => {
  /* mulberry32, exact in 32-bit integer arithmetic, so a failing seed
   * repeats and every value is as likely as the others. */
  const random = (seed: number) => {
    let a = seed >>> 0
    return (n: number) => {
      a = (a + 0x6d2b79f5) >>> 0
      let x = Math.imul(a ^ (a >>> 15), a | 1)
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
      return ((x ^ (x >>> 14)) >>> 0) % n
    }
  }

  for (const seed of [1, 7, 42])
    it(`keeps every item exact after each write, seed ${seed}`, async () => {
      const t = newT()
      const f = await withReadingAdmin(t)
      const list = await tasks(t, f, 3)
      const people = [f.user, f.guest]
      await t.run((ctx) => ctx.db.patch(f.user._id, { message_retention_days: 1 }))
      // an item past the cap for each, which dropped three, so the writes
      // below move a dropped count that is not zero
      for (const to of people)
        for (let i = 0; i < ITEM_UNREAD_CAP + 3; i++)
          await post(t, f, { to, task: list[0], minute: -100 + i })
      const pick = random(seed)
      const kinds: MessageKind[] = ['mention', 'change', 'comment']
      let minute = 0
      const whom = new Set<string>()
      const choices = new Set<number>()
      let partial = 0
      const dropped = new Set<number>()
      for (let op = 0; op < 120; op++) {
        const who = people[pick(2)]
        const task = list[pick(3)]
        const choice = pick(11)
        minute += 1
        whom.add(who.id)
        choices.add(choice)
        if (choice === 10)
          await t.mutation(internal.jobs.sweepDueProfiles, {
            profiles: [who.id],
            now: at(minute + 2 * 24 * 60),
            deleted: 0,
          })
        const subset = await t.run(async (ctx) => {
          const me = (await byId(ctx, 'profiles', who.id))!
          const mine = await ctx.db
            .query('messages')
            .withIndex('by_recipient', (q) => q.eq('recipient_id', me.id))
            .collect()
          const some = mine.filter(() => pick(2) === 0)
          const pair = { recipient_id: me.id, issue_id: task.id }
          const part = some.length > 0 && some.length < mine.length
          switch (choice) {
            case 0:
            case 1:
            case 2:
              // a background notice keeps its write's time, so some are older
              await postMessage(ctx, {
                org_id: f.org.id,
                recipient_id: me.id,
                issue_id: task.id,
                kind: kinds[pick(3)],
                body: `Op ${op}`,
                actor_id: f.admin.id,
                now: at(pick(4) === 0 ? minute - 30 : minute),
              })
              break
            case 3:
              await markMessagesRead(ctx, me, some, at(minute))
              break
            case 4:
              await markMessagesUnread(ctx, me, some)
              break
            case 5:
              await removeMessages(ctx, some.slice(0, 2))
              break
            case 6:
              await snoozeMessages(
                ctx,
                me,
                mine.filter((m) => m.issue_id === task.id),
                pick(3) === 0 ? null : new Date(Date.now() + 3_600_000).toISOString(),
              )
              break
            case 7:
              await wakeSnoozedItem(ctx, pair, at(minute))
              break
            case 8:
              await markAllMessagesRead(ctx, me, undefined, at(minute))
              break
            case 9:
              await removeReadMessages(ctx, me)
              break
            default:
            // the sweep ran above, in a transaction of its own
          }
          return part && [3, 4, 5].includes(choice)
        })
        if (subset) partial++
        const off = await drift(t)
        if (off.length > 0) throw new Error(`op ${op} (${choice}): ${off.join('; ')}`)
        for (const item of await t.run((ctx) => ctx.db.query('inbox_items').collect()))
          if (item.issue_id === list[0].id) dropped.add(item.dropped)
      }
      // both people, every write and partial selections of rows came up,
      // and the writes moved the full item's dropped count
      expect(dropped.size).toBeGreaterThan(1)
      expect(whom.size).toBe(2)
      expect(choices.size).toBe(11)
      expect(partial).toBeGreaterThan(5)
    })
})

describe('the teardowns delete the items and the build state with the messages', () => {
  it('a task or profile id used again after a purge or a removal starts with no item', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a] = await tasks(t, f, 1)
    for (let i = 0; i < 3; i++) await post(t, f, { to: f.user, task: a, minute: i })
    await deleteTask(t, f, a.id)
    await runSteps(t)
    await as(t, f.admin).mutation(api.deletedItems.purge, {
      org_id: f.org.id,
      ids: [(await itemFor(t, a.id)).id],
    })
    await runSteps(t)
    // the same uuid, in this organization and in another one
    const again = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id, id: a.id })
    await post(t, f, { to: f.user, task: again, minute: 10 })
    expect(await itemOfPair(t, f.user.id, a.id)).toMatchObject({ unread_count: 1, changes: 1 })
    await as(t, f.admin).mutation(api.issues.deleteDeep, { org_id: f.org.id, id: a.id })
    await runSteps(t)
    await as(t, f.admin).mutation(api.deletedItems.purge, {
      org_id: f.org.id,
      ids: [(await itemFor(t, a.id)).id],
    })
    await runSteps(t)
    const elsewhere = await plantIssue(t, {
      org_id: f.otherOrg.id,
      project_id: f.otherProject.id,
      id: a.id,
    })
    await t.run((ctx) =>
      postMessage(ctx, {
        org_id: f.otherOrg.id,
        recipient_id: f.otherAdmin.id,
        issue_id: elsewhere.id,
        kind: 'comment',
        body: 'Elsewhere',
        actor_id: undefined,
        now: at(20),
      }),
    )
    expect(
      (await t.run((ctx) => ctx.db.query('inbox_items').collect())).map((i) => [
        i.recipient_id,
        i.unread_count,
      ]),
    ).toEqual([[f.otherAdmin.id, 1]])
    // a removed profile's id, taken by a new profile
    const [b] = await tasks(t, f, 1)
    await post(t, f, { to: f.guest, task: b, minute: 30 })
    await post(t, f, { to: f.guest, task: b, minute: 31 })
    await as(t, f.admin).mutation(api.profiles.remove, { org_id: f.org.id, id: f.guest.id })
    await runSteps(t)
    const { _id, _creationTime, ...guest } = f.guest
    void _id
    void _creationTime
    // a new person, who sees the task through a grant of their own, not
    // through the ones the removal deleted
    await t.run(async (ctx) => {
      await ctx.db.insert('profiles', { ...guest, name: 'New member', org_role: 'user' })
      await ctx.db.insert('project_access', {
        project_id: f.meta.id,
        profile_id: f.guest.id,
        level: 'user',
      })
    })
    expect(await stateOf(t, f.guest.id)).toBeNull()
    await post(t, f, { to: f.guest, task: b, minute: 40 })
    expect(await itemOfPair(t, f.guest.id, b.id)).toMatchObject({ unread_count: 1 })
    expect(await stateOf(t, f.guest.id)).toMatchObject({ built: true })
    expect(await drift(t)).toEqual([])
  })

  it('a task or project moved to Deleted items takes its items, and a restore brings none back', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a, b] = await tasks(t, f)
    for (const to of [f.user, f.guest]) {
      await post(t, f, { to, task: a, minute: 1 })
      await post(t, f, { to, task: b, minute: 2 })
    }
    await deleteTask(t, f, a.id)
    await runSteps(t)
    expect(await itemOfPair(t, f.user.id, a.id)).toBeNull()
    expect(await drift(t)).toEqual([])
    await as(t, f.admin).mutation(api.deletedItems.restore, {
      org_id: f.org.id,
      ids: [(await itemFor(t, a.id)).id],
    })
    await runSteps(t)
    expect(await itemOfPair(t, f.user.id, a.id)).toBeNull()
    await deleteProject(t, f, f.sub.id)
    await runSteps(t)
    expect(await t.run((ctx) => ctx.db.query('inbox_items').collect())).toEqual([])
    expect(await drift(t)).toEqual([])
  })

  it('a removed profile loses its items and its build state', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a] = await tasks(t, f, 1)
    await post(t, f, { to: f.user, task: a, minute: 1 })
    await post(t, f, { to: f.guest, task: a, minute: 1 })
    await as(t, f.admin).mutation(api.profiles.remove, { org_id: f.org.id, id: f.user.id })
    await runSteps(t)
    expect(await itemOfPair(t, f.user.id, a.id)).toBeNull()
    expect(await stateOf(t, f.user.id)).toBeNull()
    expect(await itemOfPair(t, f.guest.id, a.id)).not.toBeNull()
    expect(await drift(t)).toEqual([])
    await assertNoDanglingRefs(t, 'profile removal')
  })

  it('a deep delete takes them at once, and the work wipe in batches keeps the profiles built', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    const [a, b] = await tasks(t, f)
    for (const to of [f.user, f.guest]) {
      await post(t, f, { to, task: a, minute: 1 })
      await post(t, f, { to, task: b, minute: 2 })
    }
    for (let done = false; !done; )
      done = await t.run((ctx) =>
        wipeWorkStep(ctx, f.org.id, [f.user.id, f.guest.id], { rows: 2, bytes: 1 << 20 }),
      )
    expect(await t.run((ctx) => ctx.db.query('inbox_items').collect())).toEqual([])
    expect(await stateOf(t, f.user.id)).toMatchObject({ built: true })
    const [c] = await tasks(t, f, 1)
    await post(t, f, { to: f.user, task: c, minute: 3 })
    expect(await drift(t)).toEqual([])
    await t.run(async (ctx) => deleteOrgDeep(ctx, (await byId(ctx, 'organizations', f.org.id))!))
    expect(await t.run((ctx) => ctx.db.query('inbox_items').collect())).toEqual([])
    expect(await t.run((ctx) => ctx.db.query('inbox_state').collect())).toEqual([])
    await assertNoDanglingRefs(t, 'deep delete')
  })
})

describe('the Northstar seed', () => {
  it('keeps the item of every notice it posts through its one shared ItemEdits', async () => {
    const t = newT()
    const { profiles } = await plantNorthstar(t)
    const items = await t.run((ctx) => ctx.db.query('inbox_items').collect())
    expect(items.length).toBeGreaterThan(50)
    expect(await t.run((ctx) => ctx.db.query('inbox_state').collect())).toHaveLength(
      new Set(items.map((i) => i.recipient_id)).size,
    )
    expect(new Set(items.map((i) => i.recipient_id)).size).toBeLessThanOrEqual(profiles.length)
    expect(await drift(t)).toEqual([])
  })
})
