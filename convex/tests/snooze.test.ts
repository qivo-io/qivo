/* messages.snooze / messages.wake — the inbox snooze. An item is hidden on
 * every client until a server-scheduled wake, never a client clock; both
 * directions leave the item UNREAD; the whole (recipient, issue) pair is
 * stamped alike; news wakes it; the bulk acts and the nightly sweep leave a
 * snoozed item alone. */
/// <reference types="vite/client" />

import type { FunctionArgs } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { LIMITS } from '../lib/limits'
import { markAllMessagesRead, removeReadMessages, wakeSnoozedItem } from '../model/messages'
import {
  as,
  chargeFilteredReads,
  enableAllInbox,
  expectRefusal,
  messagesFor,
  newT,
  plantIssue,
  plantMessage,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'
import { snoozeIds } from './inboxItems.setup'

const HOUR = 3_600_000
const inAnHour = () => new Date(Date.now() + HOUR).toISOString()

const snooze = (t: T, who: Doc<'profiles'>, ids: string[], until: string | null) =>
  snoozeIds(t, who, ids, until)

const subscribe = (t: T, who: Doc<'profiles'>, issueId: string) =>
  as(t, who).mutation(api.issues.subscribe, { org_id: who.org_id, issue_id: issueId })

type Patch = FunctionArgs<typeof api.issues.update>['patch']
const update = (t: T, actor: Doc<'profiles'>, id: string, patch: Patch) =>
  as(t, actor).mutation(api.issues.update, { org_id: actor.org_id, id, patch })

/* The scheduled wake needs the clock to move; every case here drives it
 * explicitly, so none of them may await the real-time `tick()` helper. */
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('messages.snooze — the item, stamped alike, unread, woken by the server', () => {
  it('stamps every row of the pair from one id, marks the item unread and leaves other pairs alone', async () => {
    const t = newT()
    const f = await withOrg(t)
    const issueA = (await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })).id
    const issueB = (await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })).id
    const base = { org_id: f.org.id, recipient_id: f.guest.id }
    const READ = '2026-01-02T00:00:00.000Z'
    const a1 = await plantMessage(t, { ...base, issue_id: issueA, read_at: READ })
    const a2 = await plantMessage(t, { ...base, issue_id: issueA, created_at: READ })
    const b1 = await plantMessage(t, { ...base, issue_id: issueB })
    const other = await plantMessage(t, {
      org_id: f.org.id,
      recipient_id: f.admin.id,
      issue_id: issueA,
    })

    const until = inAnHour()
    await snooze(t, f.guest, [a2.id], until) // one id names the whole item

    const pair = await messagesFor(t, f.guest.id, issueA)
    expect(pair.map((m) => m.id).sort()).toEqual([a1.id, a2.id].sort())
    for (const m of pair) {
      expect(m.snoozed_until).toBe(until)
      expect(m.read_at).toBeUndefined() // the read one is unread again
      expect(m.woke_at).toBeUndefined()
    }
    const [b] = await messagesFor(t, f.guest.id, issueB)
    expect(b.snoozed_until).toBeUndefined()
    expect(b.id).toBe(b1.id)
    const [foreign] = await messagesFor(t, f.admin.id, issueA)
    expect(foreign.snoozed_until).toBeUndefined()
    expect(foreign.id).toBe(other.id)

    // the scheduled wake: snooze gone, still unread, one woke_at on every row
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const woken = await messagesFor(t, f.guest.id, issueA)
    expect(woken).toHaveLength(2)
    const stamps = new Set(woken.map((m) => m.woke_at))
    expect(stamps.size).toBe(1)
    expect([...stamps][0]).toBeDefined()
    for (const m of woken) {
      expect(m.snoozed_until).toBeUndefined()
      expect(m.read_at).toBeUndefined()
    }
  })

  it('a wake scheduled for a superseded snooze does nothing; the current one wakes', async () => {
    const t = newT()
    const f = await withOrg(t)
    const issue_id = (await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })).id
    const m = await plantMessage(t, { org_id: f.org.id, recipient_id: f.guest.id, issue_id })
    const first = inAnHour()
    const second = new Date(Date.now() + 2 * HOUR).toISOString()
    await snooze(t, f.guest, [m.id], first)
    await snooze(t, f.guest, [m.id], second)

    const pair = { recipient_id: f.guest.id, issue_id }
    const stale = await t.run((ctx) => wakeSnoozedItem(ctx, { ...pair, until: first }, 'now'))
    expect(stale).toBe(0)
    let [row] = await messagesFor(t, f.guest.id, issue_id)
    expect(row.snoozed_until).toBe(second)
    expect(row.woke_at).toBeUndefined()

    const live = await t.run((ctx) => wakeSnoozedItem(ctx, { ...pair, until: second }, 'now'))
    expect(live).toBe(1)
    ;[row] = await messagesFor(t, f.guest.id, issue_id)
    expect(row.snoozed_until).toBeUndefined()
    expect(row.woke_at).toBe('now')
  })

  it('null lifts the snooze early: visible, unread, no woke stamp — and the pending wake finds nothing', async () => {
    const t = newT()
    const f = await withOrg(t)
    const issue_id = uuid()
    const m = await plantMessage(t, {
      org_id: f.org.id,
      recipient_id: f.guest.id,
      issue_id,
      read_at: '2026-01-02T00:00:00.000Z',
    })
    await snooze(t, f.guest, [m.id], inAnHour())
    await snooze(t, f.guest, [m.id], null)

    let [row] = await messagesFor(t, f.guest.id, issue_id)
    expect(row.snoozed_until).toBeUndefined()
    expect(row.read_at).toBeUndefined()
    expect(row.woke_at).toBeUndefined()

    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    ;[row] = await messagesFor(t, f.guest.id, issue_id)
    expect(row.woke_at).toBeUndefined()
  })

  it('refuses a stamp that is not an instant, is in the past, or is more than a year ahead', async () => {
    const t = newT()
    const f = await withOrg(t)
    const m = await plantMessage(t, {
      org_id: f.org.id,
      recipient_id: f.guest.id,
      issue_id: uuid(),
    })
    await expectRefusal(snooze(t, f.guest, [m.id], 'tomorrow-ish'), 'bad_request', /ISO instant/)
    await expectRefusal(
      snooze(t, f.guest, [m.id], new Date(Date.now() - 1000).toISOString()),
      'bad_request',
      /in the future/,
    )
    const ahead = await expectRefusal(
      snooze(t, f.guest, [m.id], new Date(Date.now() + 400 * 24 * HOUR).toISOString()),
      'rule',
    )
    expect(ahead.data.message).toBe(LIMITS.snooze.refusal)
    const [row] = await messagesFor(t, f.guest.id, m.issue_id)
    expect(row.snoozed_until).toBeUndefined()
  })

  it("somebody else's row is skipped silently — no stamp, no error", async () => {
    const t = newT()
    const f = await withOrg(t)
    const theirs = await plantMessage(t, {
      org_id: f.org.id,
      recipient_id: f.admin.id,
      issue_id: uuid(),
    })
    await expect(snooze(t, f.guest, [theirs.id], inAnHour())).resolves.toBeNull()
    const [row] = await messagesFor(t, f.admin.id, theirs.issue_id)
    expect(row.snoozed_until).toBeUndefined()
    expect(row.read_at).toBeUndefined()
  })

  it('news wakes a snoozed item: the arrival drops the stamp, and the scheduled wake then has nothing to do', async () => {
    const t = newT()
    const f = await withOrg(t)
    await enableAllInbox(t, f.guest)
    const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    await subscribe(t, f.guest, issue.id)
    await update(t, f.user, issue.id, { status: 'progress' })
    const [m1] = await messagesFor(t, f.guest.id, issue.id)
    await snooze(t, f.guest, [m1.id], inAnHour())

    vi.advanceTimersByTime(1000) // a later instant for the arrival
    await update(t, f.user, issue.id, { status: 'review' })
    const pair = await messagesFor(t, f.guest.id, issue.id)
    expect(pair).toHaveLength(2)
    for (const m of pair) {
      expect(m.snoozed_until).toBeUndefined()
      expect(m.read_at).toBeUndefined()
      expect(m.woke_at).toBeUndefined() // the arrival is the news; no wake stamp
    }

    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    for (const m of await messagesFor(t, f.guest.id, issue.id)) expect(m.woke_at).toBeUndefined()
  })
})

describe('a wake about a task in Deleted items', () => {
  it('keeps its messages read, for the task or for its project', async () => {
    const t = newT()
    const f = await withOrg(t)
    const kept = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const deleted = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const inProject = await plantIssue(t, { org_id: f.org.id, project_id: f.sub2.id })
    // a live task whose project is in Deleted items, which the move's steps
    // have not reached yet
    const stranded = await plantIssue(t, { org_id: f.org.id, project_id: uuid() })
    await as(t, f.user).mutation(api.issues.deleteDeep, { org_id: f.org.id, id: deleted.id })
    await as(t, f.user).mutation(api.projects.deleteDeep, { org_id: f.org.id, id: f.sub2.id })
    // snoozed rows a delete's steps have not reached yet
    const until = inAnHour()
    for (const issue of [kept, deleted, inProject, stranded])
      for (const day of ['01', '02'])
        await plantMessage(t, {
          org_id: f.org.id,
          recipient_id: f.guest.id,
          issue_id: issue.id,
          created_at: `2026-01-${day}T00:00:00.000Z`,
          read_at: '2026-01-03T00:00:00.000Z',
          snoozed_until: until,
        })

    for (const issue of [kept, deleted, inProject, stranded])
      await t.run((ctx) =>
        wakeSnoozedItem(ctx, { recipient_id: f.guest.id, issue_id: issue.id, until }, 'now'),
      )
    const live = await messagesFor(t, f.guest.id, kept.id)
    expect(live.map((m) => [m.read_at, m.woke_at])).toEqual([
      [undefined, 'now'],
      [undefined, 'now'],
    ])
    for (const issue of [deleted, inProject, stranded]) {
      const rows = await messagesFor(t, f.guest.id, issue.id)
      expect(rows).toHaveLength(1) // the newest, as after a mark read
      expect(rows[0].read_at).toBeDefined()
      expect(rows[0].snoozed_until).toBeUndefined()
    }
  })
})

describe('the bulk acts leave a snoozed item alone', () => {
  it('markAllRead skips snoozed unread rows; removeRead skips snoozed read rows', async () => {
    const t = newT()
    const f = await withOrg(t)
    const base = { org_id: f.org.id, recipient_id: f.guest.id }
    const until = inAnHour()
    const READ = '2026-01-02T00:00:00.000Z'
    const snoozedUnread = await plantMessage(t, { ...base, issue_id: uuid(), snoozed_until: until })
    const plainUnread = await plantMessage(t, { ...base, issue_id: uuid() })
    const snoozedRead = await plantMessage(t, {
      ...base,
      issue_id: uuid(),
      read_at: READ,
      snoozed_until: until,
    })
    const plainRead = await plantMessage(t, { ...base, issue_id: uuid(), read_at: READ })

    const marked = await as(t, f.guest).mutation(api.messages.markAllRead, { org_id: f.org.id })
    expect(marked.marked).toBe(1)
    expect(marked.hasMore).toBe(false)
    const byId = new Map((await messagesFor(t, f.guest.id)).map((m) => [m.id, m]))
    expect(byId.get(snoozedUnread.id)?.read_at).toBeUndefined()
    expect(byId.get(plainUnread.id)?.read_at).toBeDefined()

    const removed = await as(t, f.guest).mutation(api.messages.removeRead, { org_id: f.org.id })
    expect(removed.removed).toBe(2) // plainRead and the just-marked plainUnread
    expect(removed.hasMore).toBe(false)
    const left = (await messagesFor(t, f.guest.id)).map((m) => m.id).sort()
    expect(left).toEqual([snoozedUnread.id, snoozedRead.id].sort())
    expect(left).not.toContain(plainRead.id)
  })

  it('removeRead reads no snoozed row, however many were read before the rows it removes', async () => {
    const t = newT()
    // The backend counts the rows a filter passes over; convex-test does not.
    chargeFilteredReads()
    const f = await withOrg(t)
    const base = { org_id: f.org.id, recipient_id: f.guest.id }
    const until = inAnHour()
    await t.run(async (ctx) => {
      for (let n = 0; n < 100; n++) {
        await ctx.db.insert('messages', {
          ...base,
          id: uuid(),
          issue_id: uuid(),
          issue_title: 'Snoozed task',
          kind: 'change',
          detail: 'snoozed',
          created_at: '2026-01-01T00:00:00.000Z',
          read_at: '2026-01-01T00:00:00.000Z',
          snoozed_until: until,
        })
      }
    })
    const plainRead = await plantMessage(t, {
      ...base,
      issue_id: uuid(),
      read_at: '2026-01-02T00:00:00.000Z',
    })

    const done = await t.run(async (ctx) => {
      const { removed } = await removeReadMessages(ctx, f.guest)
      const read = (await ctx.meta.getTransactionMetrics()).documentsRead.used
      return { removed: removed.map((m) => m.id), read }
    })

    // the plain row, and again as it is deleted
    expect(done).toEqual({ removed: [plainRead.id], read: 2 })
    expect(await messagesFor(t, f.guest.id)).toHaveLength(100)
  })

  it('markAllRead reads no snoozed row, however many unread ones came before the rows it marks', async () => {
    const t = newT()
    // The backend counts the rows a filter passes over; convex-test does not.
    chargeFilteredReads()
    const f = await withOrg(t)
    const base = { org_id: f.org.id, recipient_id: f.guest.id }
    const until = inAnHour()
    await t.run(async (ctx) => {
      for (let n = 0; n < 100; n++) {
        await ctx.db.insert('messages', {
          ...base,
          id: uuid(),
          issue_id: uuid(),
          issue_title: 'Snoozed task',
          kind: 'change',
          detail: 'snoozed',
          created_at: '2026-01-01T00:00:00.000Z',
          snoozed_until: until,
        })
      }
    })
    const plainUnread = await plantMessage(t, { ...base, issue_id: uuid() })

    const done = await t.run(async (ctx) => {
      const { marked } = await markAllMessagesRead(
        ctx,
        f.guest,
        undefined,
        new Date().toISOString(),
      )
      const read = (await ctx.meta.getTransactionMetrics()).documentsRead.used
      return { marked: marked.map((m) => m.id), read }
    })

    // the newest unread row for the cutoff, the plain row, the plain row
    // again as it is marked, and the prune's read; before, the batch also
    // read the 100 snoozed rows created before it
    expect(done).toEqual({ marked: [plainUnread.id], read: 4 })
    const unread = (await messagesFor(t, f.guest.id)).filter((m) => m.read_at === undefined)
    expect(unread).toHaveLength(100)
  })
})
