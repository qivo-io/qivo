/* Notification delivery across a person's sessions (notifications.ts): the
 * session wrappers' refusals, the beat and the end, the target of the
 * default mode, the claims of both modes and of mode changes, the catch-up
 * summary, the teardowns at sign-out, ban, expiry, login deletion and in
 * the expiry cron, and the reads at the design size. Time is fake and
 * starts at helpers.setup.ts NOW, the time the inbox fixtures post at
 * (inboxItems.setup.ts at), so an item's time and a checkpoint compare. */
/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { createAuth } from '../auth'
import { OWN_READS } from '../lib/access'
import type { NotificationCategory } from '../lib/notificationPreferences'
import {
  FOLLOWER_FANOUT,
  INBOX_BATCH,
  INLINE_TRIMS,
  ITEM_UNREAD_CAP,
  newItemTrims,
  postMessage,
} from '../model/messages'
import { CATCH_UP } from '../model/notificationCatchup'
import { EXPIRY, NOTIFY } from '../model/notificationSessions'
import * as notifications from '../notifications'
import {
  as,
  expectRefusal,
  messagesFor,
  NOW,
  newT,
  type OrgFixture,
  plantIssue,
  plantLogin,
  plantLogins,
  plantProject,
  plantSeat,
  runInAuth,
  type T,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import { archiveRaw, grant, markRead, plantItems, post, snoozeIds } from './inboxItems.setup'

const MINUTE = 60_000
const DAY = 86_400_000
const START = Date.parse(NOW)
const DEFAULT_NOTIFY = structuredClone(NOTIFY)
const DEFAULT_EXPIRY = structuredClone(EXPIRY)
const DEFAULT_CATCH_UP = structuredClone(CATCH_UP)
const DEFAULT_OWN_READS = structuredClone(OWN_READS)

beforeEach(() => {
  vi.useFakeTimers()
  clock(0)
})
afterEach(() => {
  Object.assign(NOTIFY, structuredClone(DEFAULT_NOTIFY))
  Object.assign(EXPIRY, structuredClone(DEFAULT_EXPIRY))
  Object.assign(CATCH_UP, structuredClone(DEFAULT_CATCH_UP))
  Object.assign(OWN_READS, structuredClone(DEFAULT_OWN_READS))
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

/** Sets the server's time to `minutes` after NOW. */
function clock(minutes: number): void {
  vi.setSystemTime(START + minutes * MINUTE)
}

/** A caller of the functions, as convex-test hands one out. */
type Caller = Pick<T, 'query' | 'mutation'>

/** A Better Auth session of a login, planted in the component's own table,
 * and a caller whose token names it, as the Convex token does. */
type Session = {
  authUserId: string
  sessionId: string
  token: string
  as: ReturnType<T['withIdentity']>
}

/** Signs login `authUserId` in once more: a new Better Auth session that
 * expires `expiresIn` from now. */
async function signIn(t: T, authUserId: string, expiresIn = 7 * DAY): Promise<Session> {
  const now = Date.now()
  const token = uuid()
  const sessionId: string = await runInAuth(t, (ctx) =>
    ctx.db.insert('session', {
      token,
      userId: authUserId,
      expiresAt: now + expiresIn,
      createdAt: now,
      updatedAt: now,
    }),
  )
  return { authUserId, sessionId, token, as: t.withIdentity({ subject: authUserId, sessionId }) }
}

/** A login with no profile anywhere. */
async function lonelyLogin(t: T, name = 'lonely'): Promise<string> {
  const [login] = await plantLogins(t, [{ name, email: `${name}@testbed.test` }])
  return login
}

const beat = (
  s: Session,
  a: Partial<{ instance: string; can_notify: boolean; active: boolean }> = {},
) =>
  s.as.mutation(api.notifications.beat, {
    instance: 'tab-1',
    can_notify: true,
    active: false,
    ...a,
  })

/** An event as the feed offers one: its key and its time, `minute` after
 * NOW. */
const ev = (key: string, minute: number) => ({ key, at: START + minute * MINUTE })

const claim = (s: Session, events: { key: string; at: number }[], through?: number) =>
  s.as.mutation(api.notifications.claimAlerts, {
    events,
    ...(through === undefined ? {} : { through }),
  })

const summary = (s: Session) => s.as.mutation(api.notifications.claimSummary, {})

/** A resume or a reconnect, in the order a client takes it: a beat, then
 * the summary. */
async function resume(s: Session, a: Parameters<typeof beat>[1] = {}) {
  await beat(s, a)
  return await summary(s)
}

const setDelivery = (s: Session, delivery: 'recent' | 'all') =>
  s.as.mutation(api.notifications.setDelivery, { delivery })

const sessionRows = (t: T) => t.run((ctx) => ctx.db.query('notification_sessions').collect())
const accountRows = (t: T) => t.run((ctx) => ctx.db.query('account_notifications').collect())
const records = (t: T) => t.run((ctx) => ctx.db.query('notification_deliveries').collect())

/** The row of session `s`, or null. */
const rowOf = async (t: T, s: Session) =>
  (await sessionRows(t)).find((row) => row.session_id === s.sessionId) ?? null

/** The account row of login `authUserId`, or null. */
const accountOf = async (t: T, authUserId: string) =>
  (await accountRows(t)).find((row) => row.auth_user_id === authUserId) ?? null

/** Which of `sessions` the default mode grants to now, by a claim of no
 * events and no `through`, which writes nothing; -1 for none. A target
 * that must summarize first counts as the target. */
async function targetIndex(sessions: readonly Session[]): Promise<number> {
  const granted: number[] = []
  for (const [i, s] of sessions.entries())
    if (['granted', 'summarize_first'].includes((await claim(s, [])).state)) granted.push(i)
  expect(granted.length).toBeLessThanOrEqual(1)
  return granted[0] ?? -1
}

/** The message, item and build state rows, which no function here may
 * change. */
const inboxRows = (t: T) =>
  t.run(async (ctx) => ({
    messages: await ctx.db.query('messages').collect(),
    items: await ctx.db.query('inbox_items').collect(),
    states: await ctx.db.query('inbox_state').collect(),
  }))

/** The event of message `m` as the feed offers it: its id and created_at. */
const eventOf = (m: Doc<'messages'> | null) => {
  if (m === null) throw new Error('no message was stored')
  return { key: m.id, at: Date.parse(m.created_at) }
}

/** A fixture organization and a session of its guest, who sees the meta
 * project's two sub-projects. */
async function guestFixture(t: T): Promise<{ f: OrgFixture; s: Session }> {
  const f = await withReadingAdmin(t)
  return { f, s: await signIn(t, f.guest.auth_user_id as string) }
}

/** A new task in `project_id` (the guest's first sub-project) with one
 * message to the guest, made `minute` after NOW, and that message. */
async function newsAt(t: T, f: OrgFixture, minute: number, project_id = f.sub.id) {
  const task = await plantIssue(t, { org_id: f.org.id, project_id })
  const message = await post(t, f, { to: f.guest, task, minute })
  return { task, message: message as Doc<'messages'> }
}

/** The guest's unread message ids about `task`. */
const unreadOf = (t: T, f: OrgFixture, task: Doc<'issues'>) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query('messages')
        .withIndex('by_recipient_issue', (q) =>
          q.eq('recipient_id', f.guest.id).eq('issue_id', task.id),
        )
        .collect()
    ).filter((m) => m.read_at === undefined),
  )

/* ------------------------------------------------------------ wrappers */

/** Each public function, called as `caller` with arguments it accepts. */
const CALLS: [string, (caller: Caller) => Promise<unknown>][] = [
  ['preferences', (c) => c.query(api.notifications.preferences, {})],
  [
    'setPreference',
    (c) =>
      c.mutation(api.notifications.setPreference, {
        channel: 'inbox',
        category: 'status',
        enabled: true,
      }),
  ],
  ['settings', (c) => c.query(api.notifications.settings, {})],
  ['setDelivery', (c) => c.mutation(api.notifications.setDelivery, { delivery: 'all' })],
  [
    'beat',
    (c) =>
      c.mutation(api.notifications.beat, { instance: 'tab-1', can_notify: true, active: true }),
  ],
  ['end', (c) => c.mutation(api.notifications.end, { instance: 'tab-1' })],
  ['claimAlerts', (c) => c.mutation(api.notifications.claimAlerts, { events: [] })],
  ['claimSummary', (c) => c.mutation(api.notifications.claimSummary, {})],
]

describe('the session wrappers', () => {
  it.each(CALLS)('%s needs a sign-in whose session is live and the caller’s', async (_, call) => {
    const t = newT()
    const login = await lonelyLogin(t)
    const other = await lonelyLogin(t, 'other')
    const mine = await signIn(t, login)
    const theirs = await signIn(t, other)
    const brief = await signIn(t, login, MINUTE)
    // a login with no profile passes, since nothing reads a seat
    await call(mine.as)
    await expectRefusal(call(t), 'forbidden', /not signed in/)
    await expectRefusal(call(t.withIdentity({ subject: login })), 'forbidden', /not signed in/)
    await expect(
      call(t.withIdentity({ subject: login, sessionId: theirs.sessionId })),
    ).rejects.toThrow(/Unauthenticated/)
    clock(2)
    await expect(call(brief.as)).rejects.toThrow(/Unauthenticated/)
    await runInAuth(t, (ctx) => ctx.db.delete(mine.sessionId as never))
    await expect(call(mine.as)).rejects.toThrow(/Unauthenticated/)
  })

  it.each(CALLS)('%s on the demo needs the login’s demo, active and ready', async (_, call) => {
    vi.stubEnv('APP_MODE', 'demo')
    const t = newT()
    const login = await lonelyLogin(t)
    const s = await signIn(t, login)
    const receipt = await t.run((ctx) =>
      ctx.db.insert('demo_sessions', {
        id: uuid(),
        auth_user_id: login,
        org_id: uuid(),
        status: 'unprovisioned',
        created_at: Date.now(),
        expires_at: Date.now() + DAY,
      }),
    )
    await expectRefusal(call(s.as), 'forbidden', /still being prepared/)
    await t.run((ctx) => ctx.db.patch(receipt, { status: 'ready' }))
    await call(s.as)
    await t.run((ctx) => ctx.db.patch(receipt, { expires_at: Date.now() }))
    await expectRefusal(call(s.as), 'forbidden', /expired/)
  })

  it('spends no demo write on the bookkeeping and one on the setting', async () => {
    vi.stubEnv('APP_MODE', 'demo')
    const t = newT()
    const login = await lonelyLogin(t)
    const s = await signIn(t, login)
    const demo_id = uuid()
    await t.run((ctx) =>
      ctx.db.insert('demo_sessions', {
        id: demo_id,
        auth_user_id: login,
        org_id: uuid(),
        status: 'ready',
        created_at: Date.now(),
        expires_at: Date.now() + DAY,
      }),
    )
    const writes = () =>
      t.run(async (ctx) => {
        const row = await ctx.db
          .query('demo_write_counts')
          .withIndex('by_demo', (q) => q.eq('demo_id', demo_id))
          .unique()
        return { writes: row?.write_count ?? 0, inserts: row?.insert_count ?? 0 }
      })
    await beat(s, { active: true })
    await claim(s, [ev('a', 0)], START)
    await summary(s)
    await s.as.mutation(api.notifications.end, { instance: 'tab-1' })
    expect(await writes()).toEqual({ writes: 0, inserts: 0 })
    expect(await records(t)).toHaveLength(1)
    await setDelivery(s, 'all')
    expect(await writes()).toEqual({ writes: 1, inserts: 0 })
  })
})

/* -------------------------------------------------------- beat and end */

describe('beat and end', () => {
  it('registers the session in the token, and moves active_at only on a report, at most every 15 s', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const s = await signIn(t, login)
    // a first beat never sets active_at, even with a report
    expect(await beat(s, { active: true })).toEqual({
      every_ms: NOTIFY.beat_ms,
      live_ms: 3 * NOTIFY.beat_ms,
      now: START,
    })
    expect(await sessionRows(t)).toEqual([
      expect.objectContaining({
        auth_user_id: login,
        session_id: s.sessionId,
        instance: 'tab-1',
        can_notify: true,
        beat_at: START,
      }),
    ])
    expect((await rowOf(t, s))?.active_at).toBeUndefined()
    // a beat without a report never moves it
    clock(1)
    await beat(s)
    expect((await rowOf(t, s))?.active_at).toBeUndefined()
    await beat(s, { active: true })
    expect((await rowOf(t, s))?.active_at).toBe(START + MINUTE)
    // within NOTIFY.active_ms a report writes nothing new
    vi.setSystemTime(START + MINUTE + NOTIFY.active_ms - 1)
    await beat(s, { active: true })
    expect((await rowOf(t, s))?.active_at).toBe(START + MINUTE)
    vi.setSystemTime(START + MINUTE + NOTIFY.active_ms)
    await beat(s, { active: true })
    expect((await rowOf(t, s))?.active_at).toBe(START + MINUTE + NOTIFY.active_ms)
    // two first beats of another session leave one row each
    const other = await signIn(t, login)
    await beat(other)
    await beat(other)
    expect(await sessionRows(t)).toHaveLength(2)
  })

  it('lets a second tab take the row over and answers the pacing by mode and capability', async () => {
    const t = newT()
    const s = await signIn(t, await lonelyLogin(t))
    expect((await beat(s, { can_notify: false })).every_ms).toBe(NOTIFY.idle_beat_ms)
    await beat(s, { instance: 'tab-2' })
    expect(await rowOf(t, s)).toMatchObject({ instance: 'tab-2', can_notify: true })
    // the capability moves the row within by_login_notify_active
    const notifying = (can_notify: boolean) =>
      t.run(
        async (ctx) =>
          (
            await ctx.db
              .query('notification_sessions')
              .withIndex('by_login_notify_active', (q) =>
                q.eq('auth_user_id', s.authUserId).eq('can_notify', can_notify),
              )
              .collect()
          ).length,
      )
    expect([await notifying(true), await notifying(false)]).toEqual([1, 0])
    await beat(s, { can_notify: false })
    expect([await notifying(true), await notifying(false)]).toEqual([0, 1])
    await setDelivery(s, 'all')
    expect((await beat(s)).every_ms).toBe(NOTIFY.idle_beat_ms)
    await setDelivery(s, 'recent')
    expect((await beat(s)).every_ms).toBe(NOTIFY.beat_ms)
  })

  it('ends a session at once only from the tab that beat last, until it beats again', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const a = await signIn(t, login)
    const b = await signIn(t, login)
    await beat(a)
    clock(1)
    await beat(b)
    expect(await targetIndex([a, b])).toBe(1)
    // another tab's late end changes nothing
    await b.as.mutation(api.notifications.end, { instance: 'tab-9' })
    expect(await targetIndex([a, b])).toBe(1)
    await b.as.mutation(api.notifications.end, { instance: 'tab-1' })
    expect(await targetIndex([a, b])).toBe(0)
    expect(await rowOf(t, b)).not.toBeNull()
    await beat(b)
    expect(await targetIndex([a, b])).toBe(1)
    // an end without a row changes nothing
    const c = await signIn(t, login)
    expect(await c.as.mutation(api.notifications.end, { instance: 'tab-1' })).toBeNull()
    expect(await rowOf(t, c)).toBeNull()
  })

  it('refuses a session row that names another login', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const s = await signIn(t, login)
    await t.run((ctx) =>
      ctx.db.insert('notification_sessions', {
        auth_user_id: 'someone-else',
        session_id: s.sessionId,
        instance: 'tab-1',
        can_notify: true,
        beat_at: Date.now(),
      }),
    )
    for (const [, call] of CALLS.filter(
      ([name]) => !['settings', 'setDelivery', 'preferences', 'setPreference'].includes(name),
    ))
      await expectRefusal(call(s.as), 'forbidden', /another login/)
    expect(await sessionRows(t)).toHaveLength(1)
  })

  it('checks the arguments before it reads a row', async () => {
    const t = newT()
    const s = await signIn(t, await lonelyLogin(t))
    await expectRefusal(beat(s, { instance: '' }), 'bad_request', /instance/)
    await expectRefusal(beat(s, { instance: 'x'.repeat(65) }), 'bad_request', /instance/)
    await expectRefusal(
      s.as.mutation(api.notifications.end, { instance: 'x'.repeat(65) }),
      'bad_request',
    )
    const many = Array.from({ length: NOTIFY.claim_keys + 1 }, (_, i) => ev(`k${i}`, 0))
    await expectRefusal(claim(s, many), 'bad_request', /at most 50/)
    await expectRefusal(claim(s, [ev('', 0)]), 'bad_request', /key/)
    await expectRefusal(claim(s, [ev('k'.repeat(129), 0)]), 'bad_request', /key/)
    await expectRefusal(claim(s, [{ key: 'k', at: Number.NaN }]), 'bad_request', /time/)
    await expectRefusal(claim(s, [], Number.POSITIVE_INFINITY), 'bad_request', /through/)
    // times are epoch milliseconds, never negative, so no checkpoint a
    // later summary reads back from leaves Date's range
    await expectRefusal(claim(s, [{ key: 'k', at: -1 }]), 'bad_request', /time/)
    await expectRefusal(claim(s, [], -1e300), 'bad_request', /through/)
    expect(await claim(s, [ev('k'.repeat(128), 0)])).toEqual({ state: 'not_registered' })
  })
})

/* ---------------------------------------------------------- the target */

describe('the target of the default mode', () => {
  it('is the most recently active live session that can notify', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const [a, b, c] = [await signIn(t, login), await signIn(t, login), await signIn(t, login)]
    await beat(a)
    await beat(b)
    await beat(c, { can_notify: false })
    // none reported activity, so the row created last wins, the index's
    // order, in every call
    expect(await targetIndex([a, b, c])).toBe(1)
    expect(await targetIndex([a, b, c])).toBe(1)
    // a report makes a the most recent; c's, which cannot notify, does not
    clock(0.5)
    await beat(a, { active: true })
    expect(await targetIndex([a, b, c])).toBe(0)
    clock(0.75)
    await beat(c, { can_notify: false, active: true })
    expect(await targetIndex([a, b, c])).toBe(0)
    // equal active_at falls to the row created last
    await beat(b, { active: true })
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('notification_sessions').collect()
      for (const row of rows) await ctx.db.patch(row._id, { active_at: START })
    })
    expect(await targetIndex([a, b, c])).toBe(1)
    expect(await targetIndex([a, b, c])).toBe(1)
    // b misses three beats; a, which still beats, takes over
    clock(2)
    await beat(a)
    clock(4)
    await beat(a)
    expect(await targetIndex([a, b, c])).toBe(0)
    // a session that never reported activity loses to one that did
    const d = await signIn(t, login)
    await beat(d)
    expect(await targetIndex([a, b, c, d])).toBe(0)
  })

  it('never considers another login’s sessions', async () => {
    const t = newT()
    const a = await signIn(t, await lonelyLogin(t))
    const b = await signIn(t, await lonelyLogin(t, 'other'))
    await beat(a)
    clock(1)
    await beat(b, { active: true })
    clock(1.5)
    await beat(b, { active: true })
    expect((await claim(a, [ev('k', 1)])).state).toBe('granted')
    expect((await claim(b, [ev('k', 1)])).state).toBe('granted')
  })

  it('answers no target past NOTIFY.scan stale rows, and grants nothing', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const live = await signIn(t, login)
    await beat(live)
    const stale = [await signIn(t, login), await signIn(t, login)]
    for (const s of stale) await beat(s, { active: true })
    clock(0.5)
    for (const s of stale) await beat(s, { active: true })
    clock(3.6)
    await beat(live)
    expect(await targetIndex([live, ...stale])).toBe(0)
    NOTIFY.scan = 2
    expect(await targetIndex([live, ...stale])).toBe(-1)
    expect(await claim(live, [ev('k', 3)], START + 3 * MINUTE)).toEqual({ state: 'not_target' })
    expect(await records(t)).toEqual([])
    expect(await accountRows(t)).toEqual([])
  })
})

/* ---------------------------------------------- claims, the default mode */

describe('claimAlerts in the default mode', () => {
  it('grants each new key once to the target, and none to another session', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const [a, b] = [await signIn(t, login), await signIn(t, login)]
    await beat(b)
    await beat(a)
    clock(0.5)
    await beat(a, { active: true })
    expect(await claim(a, [ev('k1', 0), ev('k2', 0.25), ev('k1', 0)], START)).toEqual({
      state: 'granted',
      keys: ['k1', 'k2'],
      limited: false,
    })
    expect(await claim(b, [ev('k3', 0.4)])).toEqual({ state: 'not_target' })
    expect(await claim(a, [ev('k1', 0), ev('k3', 0.4)])).toEqual({
      state: 'granted',
      keys: ['k3'],
      limited: false,
    })
    expect((await records(t)).map((r) => [r.key, r.session_id, r.expires_at])).toEqual([
      ['k1', undefined, START + 0.5 * MINUTE + NOTIFY.keep_ms],
      ['k2', undefined, START + 0.5 * MINUTE + NOTIFY.keep_ms],
      ['k3', undefined, START + 0.5 * MINUTE + NOTIFY.keep_ms],
    ])
    // recency moves to b, which summarizes first, as a new target does, so
    // the next keys go to b, and what a recorded is refused to it
    clock(1)
    await beat(b, { active: true })
    expect(await claim(a, [ev('k4', 1.25)])).toEqual({ state: 'not_target' })
    expect(await claim(b, [ev('k3', 0.4), ev('k4', 1.25)])).toEqual({ state: 'summarize_first' })
    expect(await summary(b)).toEqual({ state: 'none' })
    clock(1.5)
    expect(await claim(b, [ev('k3', 0.4), ev('k4', 1.25)])).toEqual({
      state: 'granted',
      keys: ['k4'],
      limited: false,
    })
  })

  it('sends a session that became the target after another moved the checkpoint to summarize first', async () => {
    const t = newT()
    const { f, s: a } = await guestFixture(t)
    const b = await signIn(t, a.authUserId)
    await beat(b)
    await beat(a)
    clock(0.5)
    await beat(a, { active: true })
    expect(await summary(a)).toEqual({ state: 'baseline' })
    // a, the target, sleeps but stays live; b, live and idle, sees E first
    clock(1)
    await beat(b)
    const e = eventOf((await newsAt(t, f, 1)).message)
    expect(await claim(b, [e], e.at)).toEqual({ state: 'not_target' })
    // a lapses, so b is the target, and F arrives past E's live window
    for (const minute of [2, 3, 4]) {
      clock(minute)
      await beat(b)
    }
    clock(20)
    await beat(b)
    const account = await accountOf(t, a.authUserId)
    const later = eventOf((await newsAt(t, f, 19.5)).message)
    expect(await claim(b, [later], later.at)).toEqual({ state: 'summarize_first' })
    expect(await accountOf(t, a.authUserId)).toEqual(account)
    expect(await records(t)).toEqual([])
    // the summary covers E, and records F, which it found in its last minute
    expect(await summary(b)).toEqual({ state: 'summary' })
    expect((await records(t)).map((r) => r.key)).toEqual([later.key])
    expect(await accountOf(t, a.authUserId)).toMatchObject({
      covered_at: START + 20 * MINUTE,
      covered_by: b.sessionId,
    })
    const next = eventOf((await newsAt(t, f, 20.25)).message)
    clock(20.5)
    expect(await claim(b, [later, next], next.at)).toEqual({
      state: 'granted',
      keys: [next.key],
      limited: false,
    })
    clock(21)
    expect(await summary(b)).toEqual({ state: 'none' })
    // a switch to 'recent' names the target, here the switching session, so
    // another target's first claim after it summarizes first
    clock(22)
    await setDelivery(b, 'all')
    await setDelivery(b, 'recent')
    expect((await accountOf(t, a.authUserId))?.covered_by).toBe(b.sessionId)
    clock(23)
    await beat(a, { active: true })
    expect(await claim(a, [], START + 22.5 * MINUTE)).toEqual({ state: 'summarize_first' })
    expect(await summary(a)).toEqual({ state: 'none' })
    expect(await claim(a, [], START + 22.5 * MINUTE)).toMatchObject({ state: 'granted' })
    expect((await accountOf(t, a.authUserId))?.covered_by).toBe(a.sessionId)
  })

  it('sends another target to summarize first after a switch to recent by a session that then slept', async () => {
    const t = newT()
    const { f, s: x } = await guestFixture(t)
    const b = await signIn(t, x.authUserId)
    await beat(b)
    await beat(x)
    await setDelivery(x, 'all')
    // x reports activity before the switch, so it is the target after it
    clock(0.5)
    await beat(x, { active: true })
    clock(1)
    await setDelivery(x, 'recent')
    await beat(x)
    // x sleeps; b, live and idle, sees E first
    const e = eventOf((await newsAt(t, f, 1.5)).message)
    clock(2)
    await beat(b)
    expect(await claim(b, [e], e.at)).toEqual({ state: 'not_target' })
    // x lapses, so b is the target, and F arrives past E's live window
    for (const minute of [3, 4, 5]) {
      clock(minute)
      await beat(b)
    }
    clock(20)
    await beat(b)
    const later = eventOf((await newsAt(t, f, 19.5)).message)
    expect(await claim(b, [later], later.at)).toEqual({ state: 'summarize_first' })
    // the summary covers E, which nobody alerted
    expect(await summary(b)).toEqual({ state: 'summary' })
    expect(await claim(b, [later], later.at)).toMatchObject({ state: 'granted', keys: [] })
  })

  it('sends the session that moved the checkpoint to summarize first when another was the target since', async () => {
    const t = newT()
    const { f, s: a } = await guestFixture(t)
    const b = await signIn(t, a.authUserId)
    await beat(b)
    await beat(a)
    clock(0.5)
    await beat(a, { active: true })
    expect(await summary(a)).toEqual({ state: 'baseline' })
    // b reports activity, so it is the target, and then sleeps; its last
    // beat keeps it live until minute 4 and it never claims
    clock(1)
    await beat(b, { active: true })
    const e = eventOf((await newsAt(t, f, 1.5)).message)
    clock(2)
    await beat(a)
    expect(await claim(a, [e], e.at)).toEqual({ state: 'not_target' })
    // b lapses, so a, which moved the checkpoint last, is the target again
    for (const minute of [3, 4, 5]) {
      clock(minute)
      await beat(a)
    }
    clock(20)
    await beat(a)
    const later = eventOf((await newsAt(t, f, 19.5)).message)
    expect(await claim(a, [later], later.at)).toEqual({ state: 'summarize_first' })
    expect(await records(t)).toEqual([])
    // the summary covers E, which nobody alerted, and records F
    expect(await summary(a)).toEqual({ state: 'summary' })
    expect(await claim(a, [later], later.at)).toEqual({
      state: 'granted',
      keys: [],
      limited: false,
    })
    clock(21)
    expect(await summary(a)).toEqual({ state: 'none' })
  })

  it.each([
    ['stops notifying', (_: T, b: Session) => beat(b, { can_notify: false })],
    ['signs out', (t: T, b: Session) => betterAuth(t).deleteSession(b.token)],
  ])(
    'sends the session that moved the checkpoint to summarize first when another became the target by activity, never claimed and %s',
    async (_, leave) => {
      authEnv()
      const t = newT()
      const { f, s: a } = await guestFixture(t)
      const b = await signIn(t, a.authUserId)
      await beat(b)
      await beat(a)
      clock(0.5)
      await beat(a, { active: true })
      expect(await summary(a)).toEqual({ state: 'baseline' })
      // b reports activity, so it is the target, and never claims
      clock(1)
      await beat(b, { active: true })
      const e = eventOf((await newsAt(t, f, 1.5)).message)
      clock(2)
      await beat(a)
      expect(await claim(a, [e], e.at)).toEqual({ state: 'not_target' })
      // once b's row cannot notify or is gone, a is the target again and no
      // session row shows that b was the target meanwhile
      await leave(t, b)
      const later = eventOf((await newsAt(t, f, 2.5)).message)
      clock(3)
      await beat(a)
      expect(await claim(a, [later], later.at)).toEqual({ state: 'summarize_first' })
      expect(await records(t)).toEqual([])
      // the summary covers E, which nobody alerted, and records the later one
      expect(await summary(a)).toEqual({ state: 'summary' })
      expect(await claim(a, [later], later.at)).toEqual({
        state: 'granted',
        keys: [],
        limited: false,
      })
    },
  )

  it('sends the switching session to summarize first when another was the target at a switch to recent', async () => {
    const t = newT()
    const { f, s: a } = await guestFixture(t)
    const b = await signIn(t, a.authUserId)
    await beat(a)
    await beat(b)
    await setDelivery(a, 'all')
    // b reports in 'all', so it is the target at a's switch to 'recent'
    clock(0.5)
    await beat(b, { active: true })
    clock(1)
    await setDelivery(a, 'recent')
    expect((await accountOf(t, a.authUserId))?.covered_by).toBe(b.sessionId)
    const e = eventOf((await newsAt(t, f, 1.5)).message)
    clock(2)
    await beat(a)
    expect(await claim(a, [e], e.at)).toEqual({ state: 'not_target' })
    // b never claims and lapses at minute 3.5, so a is the target
    clock(4.5)
    await beat(a)
    const later = eventOf((await newsAt(t, f, 4.25)).message)
    expect(await claim(a, [later], later.at)).toEqual({ state: 'summarize_first' })
    expect(await records(t)).toEqual([])
    // the summary covers E, which nobody alerted, and records the later one
    expect(await summary(a)).toEqual({ state: 'summary' })
    expect(await claim(a, [later], later.at)).toEqual({
      state: 'granted',
      keys: [],
      limited: false,
    })
  })

  it('sends the session that moved the checkpoint to summarize first after it stopped notifying and came back', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    await beat(s)
    expect(await summary(s)).toEqual({ state: 'baseline' })
    // s stops notifying, so no session alerts E
    clock(1)
    await beat(s, { can_notify: false })
    const e = eventOf((await newsAt(t, f, 1.5)).message)
    expect(await claim(s, [e], e.at)).toEqual({ state: 'not_registered' })
    // s can notify again and offers only later news
    clock(5)
    await beat(s)
    const later = eventOf((await newsAt(t, f, 5.25)).message)
    clock(5.5)
    expect(await claim(s, [later], later.at)).toEqual({ state: 'summarize_first' })
    expect(await records(t)).toEqual([])
    // the summary covers E, which nobody alerted, and records the later one
    expect(await summary(s)).toEqual({ state: 'summary' })
    expect(await claim(s, [later], later.at)).toEqual({
      state: 'granted',
      keys: [],
      limited: false,
    })
  })

  it('sends the session that moved the checkpoint to summarize first when another became the target as it could notify again', async () => {
    const t = newT()
    const { f, s: x } = await guestFixture(t)
    const y = await signIn(t, x.authUserId)
    // y cannot notify and reports after x does; x, the target, takes the
    // checkpoint after y's report
    await beat(y, { can_notify: false })
    await beat(x)
    clock(0.25)
    await beat(x, { active: true })
    clock(0.4)
    await beat(y, { can_notify: false, active: true })
    clock(0.5)
    expect(await summary(x)).toEqual({ state: 'baseline' })
    // y can notify again with no new report, and its report older than the
    // checkpoint makes it the target
    clock(1)
    await beat(y)
    const e = eventOf((await newsAt(t, f, 1.5)).message)
    clock(2)
    await beat(x)
    expect(await claim(x, [e], e.at)).toEqual({ state: 'not_target' })
    // y never claims and lapses at minute 4, so x is the target again
    for (const minute of [3, 4]) {
      clock(minute)
      await beat(x)
    }
    clock(4.5)
    await beat(x)
    const later = eventOf((await newsAt(t, f, 4.25)).message)
    expect(await claim(x, [later], later.at)).toEqual({ state: 'summarize_first' })
    expect(await records(t)).toEqual([])
    // the summary covers E, which nobody alerted, and records the later one
    expect(await summary(x)).toEqual({ state: 'summary' })
    expect(await claim(x, [later], later.at)).toEqual({
      state: 'granted',
      keys: [],
      limited: false,
    })
  })

  it('answers not_registered for a session without a row or that cannot notify', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const [a, b] = [await signIn(t, login), await signIn(t, login)]
    expect(await claim(a, [ev('k', 0)])).toEqual({ state: 'not_registered' })
    expect(await summary(a)).toEqual({ state: 'not_registered' })
    await beat(b, { can_notify: false })
    clock(0.5)
    await beat(b, { can_notify: false, active: true })
    expect(await claim(b, [ev('k', 0)])).toEqual({ state: 'not_registered' })
    expect(await summary(b)).toEqual({ state: 'not_registered' })
    expect(await records(t)).toEqual([])
    expect(await accountRows(t)).toEqual([])
  })

  it('refuses an event older than the live window or a minute before a summary or a mode change, with no record', async () => {
    const t = newT()
    const s = await signIn(t, await lonelyLogin(t))
    clock(20)
    await beat(s)
    const old = ev('old', 20 - NOTIFY.live_window_ms / MINUTE)
    expect(await claim(s, [old, ev('fresh', 19)])).toMatchObject({ keys: ['fresh'] })
    // a summary at minute 21 floors live alerts NOTIFY.lag_ms before it, and
    // a baseline recorded nothing, so a later time in that minute is granted
    clock(21)
    await beat(s)
    expect(await summary(s)).toEqual({ state: 'baseline' })
    clock(22)
    expect(await claim(s, [ev('summed', 20), ev('late', 20.5), ev('after', 21.5)])).toMatchObject({
      keys: ['late', 'after'],
    })
    // so does a change of the mode, there and back
    clock(23)
    await setDelivery(s, 'all')
    await setDelivery(s, 'recent')
    await beat(s)
    expect(await claim(s, [ev('changed', 22), ev('later', 22.5)])).toMatchObject({
      keys: ['later'],
    })
    clock(24)
    expect(await claim(s, [ev('changed', 22), ev('later', 22.5), ev('next', 23.5)])).toMatchObject({
      keys: ['next'],
    })
    expect((await records(t)).map((r) => r.key).sort()).toEqual([
      'after',
      'fresh',
      'late',
      'later',
      'next',
    ])
    // an event from the future is taken at now
    expect(await claim(s, [ev('future', 99)])).toMatchObject({ keys: ['future'] })
  })

  it('moves the checkpoint for the target only, never past now and never back', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const [a, b] = [await signIn(t, login), await signIn(t, login)]
    await beat(a)
    clock(1)
    await beat(b)
    expect(await claim(a, [], START + MINUTE)).toEqual({ state: 'not_target' })
    expect(await accountRows(t)).toEqual([])
    await claim(b, [ev('k', 0.5)], START + 0.5 * MINUTE)
    expect((await accountOf(t, login))?.covered_at).toBe(START + 0.5 * MINUTE)
    expect(await claim(a, [], START + MINUTE)).toEqual({ state: 'not_target' })
    expect((await accountOf(t, login))?.covered_at).toBe(START + 0.5 * MINUTE)
    await claim(b, [], START + 0.25 * MINUTE)
    expect((await accountOf(t, login))?.covered_at).toBe(START + 0.5 * MINUTE)
    await claim(b, [], START + 9 * MINUTE)
    expect((await accountOf(t, login))?.covered_at).toBe(START + MINUTE)
  })

  it('stops granting past the rate window and holds the checkpoint before the first refused event', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    NOTIFY.claim_window_most = 2
    await beat(s)
    expect(await summary(s)).toEqual({ state: 'baseline' })
    clock(1)
    const news = [
      eventOf((await newsAt(t, f, 1)).message),
      eventOf((await newsAt(t, f, 1.25)).message),
      eventOf((await newsAt(t, f, 1.5)).message),
    ]
    clock(2)
    await beat(s)
    // offered newest first, granted oldest first
    expect(await claim(s, [...news].reverse(), news[2].at)).toEqual({
      state: 'granted',
      keys: [news[1].key, news[0].key],
      limited: true,
    })
    expect((await records(t)).map((r) => r.key)).toEqual([news[0].key, news[1].key])
    expect(await accountOf(t, s.authUserId)).toMatchObject({
      covered_at: news[2].at - 1,
      claim_window_count: 2,
    })
    // the window holds, so nothing more until it ends
    const late = eventOf((await newsAt(t, f, 2)).message)
    expect(await claim(s, [late])).toEqual({ state: 'granted', keys: [], limited: true })
    expect(await records(t)).toHaveLength(2)
    // the refused events become one summary, never the granted ones
    expect(await summary(s)).toEqual({ state: 'summary' })
    expect(await summary(s)).toEqual({ state: 'none' })
    clock(2 + NOTIFY.claim_window_ms / MINUTE)
    await beat(s)
    const next = eventOf((await newsAt(t, f, 12)).message)
    expect(await claim(s, [next])).toMatchObject({ keys: [next.key], limited: false })
  })

  it('still refuses a key after its record expired and the cron deleted it', async () => {
    const t = newT()
    const s = await signIn(t, await lonelyLogin(t))
    await beat(s)
    expect(await claim(s, [ev('k', 0)])).toMatchObject({ keys: ['k'] })
    clock(NOTIFY.keep_ms / MINUTE + 1)
    await t.mutation(internal.notifications.expire, {})
    expect(await records(t)).toEqual([])
    await beat(s)
    expect(await claim(s, [ev('k', 0)])).toMatchObject({ keys: [] })
  })
})

/* -------------------------------------------- claims, All enabled sessions */

describe('claimAlerts with All enabled sessions', () => {
  it('grants each session a key once, on its own row and window', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const [a, b] = [await signIn(t, login), await signIn(t, login)]
    await beat(a)
    await beat(b)
    // a record of the default mode, from before the switch
    expect(await claim(b, [ev('before', 0)])).toMatchObject({ keys: ['before'] })
    clock(1)
    await setDelivery(a, 'all')
    const account = await accountOf(t, login)
    clock(2)
    for (const s of [a, b])
      expect(await claim(s, [ev('before', 1.5), ev('k', 1.5)], START + 1.5 * MINUTE)).toEqual({
        state: 'granted',
        keys: ['k'],
        limited: false,
      })
    // a second tab of a session is refused what the first was granted
    expect(await claim(a, [ev('k', 1.5)])).toMatchObject({ keys: [] })
    expect((await records(t)).map((r) => `${r.key} ${r.session_id ?? 'account'}`).sort()).toEqual(
      ['before account', `k ${a.sessionId}`, `k ${b.sessionId}`].sort(),
    )
    // each claim moved its own row's checkpoint and window, not the account's
    for (const s of [a, b])
      expect(await rowOf(t, s)).toMatchObject({
        covered_at: START + 1.5 * MINUTE,
        claim_window_count: 1,
      })
    expect(await accountOf(t, login)).toEqual(account)
    // a session in 'all' needs no liveness
    clock(30)
    expect(await claim(a, [ev('late', 29)])).toMatchObject({ keys: ['late'] })
  })
})

/* -------------------------------------------------------- mode changes */

describe('mode changes', () => {
  it('replay nothing from recent to all and back, and floor each summary', async () => {
    const t = newT()
    const { f, s: a } = await guestFixture(t)
    const b = await signIn(t, a.authUserId)
    expect(await a.as.query(api.notifications.settings, {})).toEqual({ delivery: 'recent' })
    // the same mode writes nothing
    await setDelivery(a, 'recent')
    expect(await accountRows(t)).toEqual([])
    await beat(b)
    await beat(a)
    expect(await summary(a)).toEqual({ state: 'baseline' })
    clock(1)
    const first = eventOf((await newsAt(t, f, 1)).message)
    await beat(a)
    expect(await claim(a, [first], first.at)).toMatchObject({ keys: [first.key] })
    // to 'all': all_from is the account's checkpoint
    clock(2)
    await setDelivery(b, 'all')
    expect(await b.as.query(api.notifications.settings, {})).toEqual({ delivery: 'all' })
    expect(await accountOf(t, a.authUserId)).toMatchObject({
      delivery: 'all',
      changed_at: START + 2 * MINUTE,
      all_from: first.at,
    })
    // what 'recent' alerted stays refused, and an event at the change that
    // no session alerted is still live; a session without a checkpoint of
    // its own takes a baseline
    const atChange = eventOf((await newsAt(t, f, 2)).message)
    clock(3)
    expect(await claim(a, [first, atChange])).toMatchObject({ keys: [atChange.key] })
    expect(await summary(b)).toEqual({ state: 'baseline' })
    const second = eventOf((await newsAt(t, f, 3.5)).message)
    clock(4)
    expect(await claim(a, [second], second.at)).toMatchObject({ keys: [second.key] })
    expect(await claim(b, [second], second.at)).toMatchObject({ keys: [second.key] })
    // a's own checkpoint, second, is past the account's all_from
    clock(5)
    expect(await summary(a)).toEqual({ state: 'none' })
    // back to 'recent': the switch is a baseline, so nothing before it
    // counts, what 'all' alerted is refused and what no session alerted in
    // its last minute is still live
    const third = eventOf((await newsAt(t, f, 5)).message)
    // a beats first, so it is the target the switch names
    await beat(a)
    await setDelivery(a, 'recent')
    expect(await accountOf(t, a.authUserId)).toMatchObject({
      delivery: 'recent',
      changed_at: START + 5 * MINUTE,
      covered_at: START + 5 * MINUTE,
      baseline_at: START + 5 * MINUTE,
    })
    await beat(a)
    expect(await claim(a, [second, third])).toMatchObject({ keys: [third.key] })
    clock(9)
    expect(await resume(a)).toEqual({ state: 'none' })
    // no key was granted twice in one scope
    const scopes = (await records(t)).map((r) => `${r.session_id ?? 'account'} ${r.key}`)
    expect(new Set(scopes).size).toBe(scopes.length)
  })

  it('floor a session’s own older checkpoint at all_from on a second switch to all', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    await beat(s)
    await setDelivery(s, 'all')
    // the session's own checkpoint in 'all'
    expect(await summary(s)).toEqual({ state: 'baseline' })
    clock(1)
    await setDelivery(s, 'recent')
    // in 'recent' the target alerts E and moves the account's checkpoint
    const e = eventOf((await newsAt(t, f, 2)).message)
    clock(2.5)
    await beat(s)
    expect(await claim(s, [e], e.at)).toMatchObject({ keys: [e.key] })
    // E's record expires and the cron deletes it
    clock(2.5 + NOTIFY.keep_ms / MINUTE + 1)
    await t.mutation(internal.notifications.expire, {})
    expect(await records(t)).toEqual([])
    // back to 'all', where the account's checkpoint, past the session's
    // own, is its floor, so the 'recent' period is not summarized again
    await setDelivery(s, 'all')
    expect(await accountOf(t, s.authUserId)).toMatchObject({ all_from: e.at })
    expect((await rowOf(t, s))?.covered_at).toBe(START)
    clock(20)
    expect(await resume(s)).toEqual({ state: 'none' })
  })
})

/* ------------------------------------------------------------ the summary */

describe('claimSummary', () => {
  it('takes a baseline without a checkpoint, then answers each gap once', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    // unread activity from before the first checkpoint never counts
    await newsAt(t, f, -5)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    expect(await summary(s)).toEqual({ state: 'none' })
    clock(10)
    expect(await resume(s)).toEqual({ state: 'none' })
    await newsAt(t, f, 15)
    clock(20)
    expect(await resume(s)).toEqual({ state: 'summary' })
    // the same gap asked again
    expect(await summary(s)).toEqual({ state: 'none' })
    expect(await accountOf(t, s.authUserId)).toMatchObject({
      covered_at: START + 20 * MINUTE,
      summarized_at: START + 20 * MINUTE,
      baseline_at: START,
    })
  })

  it('counts no item read, snoozed or hidden meanwhile, and no item whose new message was read', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    // an older unread message on a task whose newer one is read below
    const { task: partly } = await newsAt(t, f, -1)
    // an item that returns from a snooze after the checkpoint and is read
    const { task: woken, message: dozing } = await newsAt(t, f, -1)
    const until = new Date(START + 4 * MINUTE).toISOString()
    await snoozeIds(t, f.guest, [dozing.id], until)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    clock(4)
    await t.mutation(internal.messages.wake, {
      recipient_id: f.guest.id,
      issue_id: woken.id,
      until,
    })
    clock(5)
    const { message: read } = await newsAt(t, f, 5)
    const { message: snoozed } = await newsAt(t, f, 5)
    const lost = await plantProject(t, { org_id: f.org.id })
    const revoke = await grant(t, f.guest, lost.id)
    await newsAt(t, f, 5, lost.id)
    const newer = await post(t, f, { to: f.guest, task: partly, minute: 5 })
    // Before cleanup, the archived task's unread message must already be hidden.
    const { task: archived } = await newsAt(t, f, 5)
    await archiveRaw(t, [archived])
    clock(6)
    await markRead(t, f.guest, [read.id])
    await snoozeIds(t, f.guest, [snoozed.id], new Date(START + DAY).toISOString())
    await revoke()
    await markRead(t, f.guest, [
      (newer as Doc<'messages'>).id,
      ...(await unreadOf(t, f, woken)).map((m) => m.id),
    ])
    // the older message keeps the item unread, sorted at the newer one
    expect(await unreadOf(t, f, partly)).toHaveLength(1)
    clock(7)
    expect(await resume(s)).toEqual({ state: 'none' })
  })

  it('counts a snooze return after the checkpoint', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    const { task, message } = await newsAt(t, f, -1)
    const until = new Date(START + 5 * MINUTE).toISOString()
    await snoozeIds(t, f.guest, [message.id], until)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    clock(5)
    await t.mutation(internal.messages.wake, {
      recipient_id: f.guest.id,
      issue_id: task.id,
      until,
    })
    clock(5.5)
    expect(await resume(s)).toEqual({ state: 'summary' })
    // the wake's key is the summary record, so a quick resume reads it again
    // and counts nothing
    expect((await records(t)).map((r) => r.key)).toEqual([`${task.id}:${at5()}`])
    clock(6)
    expect(await resume(s)).toEqual({ state: 'none' })
  })

  it('answers once a gap across sessions, and none after another session alerted it live', async () => {
    const t = newT()
    const { f, s: a } = await guestFixture(t)
    const b = await signIn(t, a.authUserId)
    await beat(b)
    expect(await resume(a)).toEqual({ state: 'baseline' })
    expect(await summary(b)).toEqual({ state: 'not_target' })
    // a sleeps; b takes over, summarizes first, and alerts the new message
    // live
    clock(2)
    await beat(b, { active: true })
    expect(await claim(b, [], START + 2 * MINUTE)).toEqual({ state: 'summarize_first' })
    expect(await summary(b)).toEqual({ state: 'none' })
    const live = eventOf((await newsAt(t, f, 2.5)).message)
    clock(3)
    await beat(b)
    expect(await claim(b, [live], live.at)).toMatchObject({ keys: [live.key] })
    // a resumes with input and becomes the target, and nothing was missed
    clock(10)
    expect(await resume(a, { active: true })).toEqual({ state: 'none' })
    // a new message while both slept goes to one summary only
    await newsAt(t, f, 12)
    clock(20)
    expect(await resume(a, { active: true })).toEqual({ state: 'summary' })
    clock(21)
    expect(await resume(b, { active: true })).toEqual({ state: 'none' })
  })

  it('finds each session’s own gap with All enabled sessions', async () => {
    const t = newT()
    const { f, s: a } = await guestFixture(t)
    const b = await signIn(t, a.authUserId)
    await beat(a)
    await setDelivery(a, 'all')
    expect(await resume(a)).toEqual({ state: 'baseline' })
    await newsAt(t, f, 3)
    // b first beats after the switch, so a baseline, never everything since it
    clock(4)
    expect(await resume(b)).toEqual({ state: 'baseline' })
    // b stays and alerts the next news live; a sleeps through it
    const news = eventOf((await newsAt(t, f, 5)).message)
    clock(6)
    await beat(b)
    expect(await claim(b, [news], news.at)).toMatchObject({ keys: [news.key] })
    clock(10)
    expect(await resume(a)).toEqual({ state: 'summary' })
    expect(await resume(b)).toEqual({ state: 'none' })
    expect(await resume(a)).toEqual({ state: 'none' })
  })

  it('answers unchecked when its budget or a seat not ready stops it, and moves the checkpoint', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    const lost = await plantProject(t, { org_id: f.org.id })
    const revoke = await grant(t, f.guest, lost.id)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    await newsAt(t, f, 2, lost.id)
    await newsAt(t, f, 3, lost.id)
    await revoke()
    clock(5)
    CATCH_UP.items = 1
    expect(await resume(s)).toEqual({ state: 'unchecked' })
    CATCH_UP.items = DEFAULT_CATCH_UP.items
    expect(await summary(s)).toEqual({ state: 'none' })
    // a second seat whose items are not built yet
    const seat = await plantSeat(t, {
      org_id: f.otherOrg.id,
      email: f.guest.email,
      auth_user_id: s.authUserId,
      accepted_at: NOW,
    })
    await t.run((ctx) => ctx.db.insert('inbox_state', { profile_id: seat.id, built: false }))
    clock(10)
    expect(await resume(s)).toEqual({ state: 'unchecked' })
    // an eligible item in the ready seat still answers summary
    await newsAt(t, f, 12)
    clock(15)
    expect(await resume(s)).toEqual({ state: 'summary' })
  })

  it('answers unchecked when a check of a seat’s access stops, and summary when another seat holds new activity', async () => {
    const t = newT()
    const f = await withReadingAdmin(t)
    // a seat that sees PCB only through its team, as in the unread
    // summary's case (tests/inboxReads.test.ts)
    const me = await plantLogin(t, await plantSeat(t, { org_id: f.org.id, accepted_at: NOW }))
    await t.run(async (ctx) => {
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
    // the login's second seat, an admin of an organization the catch-up
    // reads after the first, made ready by a message before the checkpoint
    const later = await laterOrg(t, f.org.id)
    const second = await plantSeat(t, {
      org_id: later.id,
      auth_user_id: me.auth_user_id,
      org_role: 'admin',
      accepted_at: NOW,
    })
    // which the admin leads, as admin status alone shows no project
    const elsewhere = await plantProject(t, { org_id: later.id, lead_id: second.id })
    const news = async (to: Doc<'profiles'>, minute: number) => {
      const [org, project_id] = to === me ? [f.org, f.sub2.id] : [later, elsewhere.id]
      const task = await plantIssue(t, { org_id: org.id, project_id })
      expect(await post(t, { org, admin: f.admin }, { to, task, minute })).not.toBeNull()
    }
    await news(second, -1)
    const s = await signIn(t, me.auth_user_id as string)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    await news(me, 1)
    // no team share read project by project, at once or team by team
    const stop = () =>
      Object.assign(OWN_READS, { projectShares: 0, rows: 0, lookups: 0, teamReads: 0 })
    clock(2)
    stop()
    expect(await resume(s)).toEqual({ state: 'unchecked' })
    // new activity in both seats, where the first still stops and the
    // second finds it
    Object.assign(OWN_READS, structuredClone(DEFAULT_OWN_READS))
    await news(me, 3)
    await news(second, 3)
    clock(4)
    stop()
    expect(await resume(s)).toEqual({ state: 'summary' })
  })

  it('leaves out a seat whose organization’s deletion began', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    await newsAt(t, f, 3)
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
    clock(5)
    expect(await resume(s)).toEqual({ state: 'none' })
  })

  it('reads back NOTIFY.lag_ms for an item stored late, but never what was alerted, summarized or baselined', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    // a message from before the baseline claim, in its last minute, which
    // the client took as its baseline and never offered
    const seen = eventOf((await newsAt(t, f, -0.2)).message)
    await beat(s)
    expect(await claim(s, [], seen.at)).toMatchObject({ state: 'granted', keys: [] })
    clock(5)
    expect(await resume(s)).toEqual({ state: 'none' })
    // a notice a background step stores after the summary, with its write's
    // earlier time, goes to the next summary
    await newsAt(t, f, 4.5)
    clock(10)
    expect(await resume(s)).toEqual({ state: 'summary' })
    // what that summary found in its last minute is recorded for the next
    const recent = await newsAt(t, f, 9.7)
    clock(10.1)
    expect(await resume(s)).toEqual({ state: 'summary' })
    expect((await records(t)).map((r) => r.key)).toEqual([recent.message.id])
    clock(10.5)
    expect(await resume(s)).toEqual({ state: 'none' })
    // an event alerted just before the checkpoint is not counted again
    const alerted = eventOf((await newsAt(t, f, 10.6)).message)
    clock(11)
    await beat(s)
    expect(await claim(s, [alerted], START + 10.8 * MINUTE)).toMatchObject({
      keys: [alerted.key],
    })
    clock(12)
    expect(await resume(s)).toEqual({ state: 'none' })
  })

  it('leaves a notice stored after a summary and a claim, with a time just before the summary, to a live alert', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    clock(5)
    expect(await resume(s)).toEqual({ state: 'none' })
    // a claim after the summary moves the checkpoint past it
    const news = eventOf((await newsAt(t, f, 6.5)).message)
    clock(7)
    await beat(s)
    expect(await claim(s, [news], news.at)).toMatchObject({ keys: [news.key] })
    // a background step stores a notice with its write's time, 20 s before
    // the summary, which the summary never saw
    const late = eventOf((await newsAt(t, f, 5 - 20 / 60)).message)
    expect(await claim(s, [late], news.at)).toEqual({
      state: 'granted',
      keys: [late.key],
      limited: false,
    })
    clock(8)
    expect(await resume(s)).toEqual({ state: 'none' })
  })

  it('counts a notice stored late under a newer message of its item that was alerted, once', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    // B is alerted live and moves the checkpoint
    const { task, message: b } = await newsAt(t, f, 1)
    clock(1.25)
    await beat(s)
    expect(await claim(s, [eventOf(b)], eventOf(b).at)).toMatchObject({ keys: [b.id] })
    // a background step stores A about the same task after the claim, with
    // its write's earlier time in the minute before the checkpoint, so B
    // stays the item's newest unread event and nobody alerted A
    const a = (await post(t, f, { to: f.guest, task, minute: 0.75 })) as Doc<'messages'>
    clock(1.5)
    expect(await resume(s)).toEqual({ state: 'summary' })
    expect((await records(t)).map((r) => r.key).sort()).toEqual([a.id, b.id].sort())
    clock(1.75)
    expect(await resume(s)).toEqual({ state: 'none' })
  })

  it('records every unread message of an item it counted in its last minute, so reading the newest repeats nothing', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    // two unread messages about one task in the summary's last minute
    const { task, message: older } = await newsAt(t, f, 0.2)
    const newer = (await post(t, f, { to: f.guest, task, minute: 0.4 })) as Doc<'messages'>
    clock(0.5)
    expect(await resume(s)).toEqual({ state: 'summary' })
    expect((await records(t)).map((r) => r.key).sort()).toEqual([older.id, newer.id].sort())
    // the newest alone is marked read, which leaves the older one the item's
    // newest unread event inside the next summary's read back
    await markRead(t, f.guest, [newer.id])
    expect(await unreadOf(t, f, task)).toHaveLength(1)
    clock(0.75)
    expect(await resume(s)).toEqual({ state: 'none' })
    // a new message about the same task is a new gap
    await post(t, f, { to: f.guest, task, minute: 0.8 })
    clock(1)
    expect(await resume(s)).toEqual({ state: 'summary' })
  })

  it('records the snooze return of an item it counted in its last minute, so reading the newer message repeats nothing', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    const { task, message } = await newsAt(t, f, -1)
    const until = at5()
    await snoozeIds(t, f.guest, [message.id], until)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    // the item returns at minute 5 and a newer message follows, both in the
    // summary's last minute
    clock(5)
    await t.mutation(internal.messages.wake, {
      recipient_id: f.guest.id,
      issue_id: task.id,
      until,
    })
    const newer = (await post(t, f, { to: f.guest, task, minute: 5.25 })) as Doc<'messages'>
    clock(5.5)
    expect(await resume(s)).toEqual({ state: 'summary' })
    expect((await records(t)).map((r) => r.key).sort()).toEqual(
      [newer.id, `${task.id}:${at5()}`].sort(),
    )
    // the newer message alone is marked read, which leaves the wake, later
    // than the older unread message, the item's newest unread event inside
    // the next summary's read back
    await markRead(t, f.guest, [newer.id])
    expect(await unreadOf(t, f, task)).toHaveLength(1)
    clock(6)
    expect(await resume(s)).toEqual({ state: 'none' })
  })

  it('records every unread message of an item past the cap while its trim waits', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    // a fan-out past its inline trims leaves one more unread message than
    // the cap on the item, all in the summary's last minute, until its
    // background trim runs
    const task = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    await t.run(async (ctx) => {
      for (let i = 0; i <= ITEM_UNREAD_CAP; i++)
        await postMessage(ctx, {
          org_id: f.org.id,
          recipient_id: f.guest.id,
          issue_id: task.id,
          kind: 'change',
          body: `Busy ${i}`,
          actor_id: f.admin.id,
          now: new Date(START + 0.25 * MINUTE + i * 100).toISOString(),
          trims: { ...newItemTrims(), inline: INLINE_TRIMS },
        })
    })
    const unread = await unreadOf(t, f, task)
    expect(unread).toHaveLength(ITEM_UNREAD_CAP + 1)
    clock(0.75)
    expect(await resume(s)).toEqual({ state: 'summary' })
    expect((await records(t)).map((r) => r.key).sort()).toEqual(unread.map((m) => m.id).sort())
    // so the oldest is refused live, and a later summary counts nothing
    const oldest = unread.reduce((a, b) => (a.created_at < b.created_at ? a : b))
    expect(await claim(s, [eventOf(oldest)])).toEqual({
      state: 'granted',
      keys: [],
      limited: false,
    })
    clock(1)
    expect(await resume(s)).toEqual({ state: 'none' })
  })

  it('answers unchecked and records nothing when its budget ends the last minute after it found activity', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    // three new items in the summary's last minute, of which the budget
    // lets it read two
    const news = []
    for (const minute of [0.2, 0.3, 0.4]) news.push(eventOf((await newsAt(t, f, minute)).message))
    clock(0.5)
    await beat(s)
    CATCH_UP.items = 2
    expect(await summary(s)).toEqual({ state: 'unchecked' })
    expect(await records(t)).toEqual([])
    // so no summary announced them, and each is still alerted live
    expect(await claim(s, news)).toMatchObject({ keys: news.map((e) => e.key) })
  })

  it('stops reading back once the records of what it would pass may be gone', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    await beat(s)
    expect(await summary(s)).toEqual({ state: 'baseline' })
    clock(1)
    const alerted = eventOf((await newsAt(t, f, 0.9)).message)
    await beat(s)
    expect(await claim(s, [alerted], alerted.at)).toMatchObject({ keys: [alerted.key] })
    clock(1 + NOTIFY.keep_ms / MINUTE + 1)
    await t.mutation(internal.notifications.expire, {})
    expect(await records(t)).toEqual([])
    expect(await resume(s)).toEqual({ state: 'none' })
  })
})

/** A new organization whose id sorts after `than`, so a catch-up reads a
 * seat of it after one of `than`'s. */
async function laterOrg(t: T, than: string) {
  let id = uuid()
  while (id <= than) id = uuid()
  return await t.run(async (ctx) => {
    const _id = await ctx.db.insert('organizations', {
      id,
      name: 'Later',
      slug: `later-${id.slice(0, 8)}`,
      created_at: NOW,
      date_format: 'iso',
      week_start: 1,
      week_one_rule: 'first4day',
      default_plannable_hours: 40,
    })
    await ctx.db.insert('org_counters', { org_id: id, next_issue_num: 1, next_project_num: 2 })
    return (await ctx.db.get(_id)) as Doc<'organizations'>
  })
}

/** The wake time of the snooze-return test, minute 5. */
const at5 = () => new Date(START + 5 * MINUTE).toISOString()

/* ----------------------------------------------------- nothing marked read */

describe('claims and summaries', () => {
  it('leave every message, item and build state as they were', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    await newsAt(t, f, -1)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    const news = eventOf((await newsAt(t, f, 1)).message)
    await newsAt(t, f, 2)
    const before = await inboxRows(t)
    clock(1.5)
    await beat(s)
    expect(await claim(s, [news], news.at)).toMatchObject({ keys: [news.key] })
    clock(5)
    expect(await resume(s)).toEqual({ state: 'summary' })
    await setDelivery(s, 'all')
    await resume(s)
    await claim(s, [news], news.at)
    expect(await inboxRows(t)).toEqual(before)
  })
})

/* ------------------------------------------------------------- teardowns */

/** The environment Better Auth's options need (auth.ts createAuth). */
const authEnv = () =>
  vi.stubEnv('BETTER_AUTH_SECRET', 'notifications-hermetic-secret-not-a-real-deployment-314159')

/** Better Auth's own deletes, each through the adapter with Qivo's
 * session delete trigger, as sign-out, a ban and a deleted login run them. */
const betterAuth = (t: T) => ({
  deleteSession: (token: string) =>
    t.run(async (ctx) => (await createAuth(ctx).$context).internalAdapter.deleteSession(token)),
  deleteUserSessions: (userId: string) =>
    t.run(async (ctx) =>
      (await createAuth(ctx).$context).internalAdapter.deleteUserSessions(userId),
    ),
  deleteUser: (userId: string) =>
    t.run(async (ctx) => (await createAuth(ctx).$context).internalAdapter.deleteUser(userId)),
})

/** Gives login `authUserId` two sessions with rows, the setting 'all' and
 * three records, and answers the sessions. */
async function busyLogin(t: T, authUserId: string): Promise<Session[]> {
  const sessions = [await signIn(t, authUserId), await signIn(t, authUserId)]
  for (const s of sessions) await beat(s)
  await claim(sessions[1], [ev('one', 0), ev('two', 0), ev('three', 0)], START)
  await setDelivery(sessions[0], 'all')
  return sessions
}

/** Login `authUserId`'s notification rows of each table. */
const rowsOf = async (t: T, authUserId: string) => ({
  accounts: (await accountRows(t)).filter((r) => r.auth_user_id === authUserId).length,
  sessions: (await sessionRows(t)).filter((r) => r.auth_user_id === authUserId).length,
  records: (await records(t)).filter((r) => r.auth_user_id === authUserId).length,
})

describe('teardowns', () => {
  it('delete a session’s row with the session at sign-out, a ban and the nightly expiry', async () => {
    authEnv()
    const t = newT()
    const login = await lonelyLogin(t)
    const [a, b, c] = [await signIn(t, login), await signIn(t, login), await signIn(t, login)]
    const other = await signIn(t, await lonelyLogin(t, 'other'))
    for (const s of [a, b, c, other]) await beat(s)
    expect(await claim(c, [ev('k', 0)])).toMatchObject({ keys: ['k'] })
    await betterAuth(t).deleteSession(a.token)
    expect((await sessionRows(t)).map((r) => r.session_id).sort()).toEqual(
      [b.sessionId, c.sessionId, other.sessionId].sort(),
    )
    await betterAuth(t).deleteUserSessions(login)
    expect((await sessionRows(t)).map((r) => r.session_id)).toEqual([other.sessionId])
    // the records are left to expire
    expect(await records(t)).toHaveLength(1)
    const brief = await signIn(t, login, MINUTE)
    await beat(brief)
    clock(2)
    await t.mutation(internal.authRetention.expireSessions, {})
    expect((await sessionRows(t)).map((r) => r.session_id)).toEqual([other.sessionId])
  })

  it('delete the row on the demo too, before the trigger’s demo return', async () => {
    vi.stubEnv('APP_MODE', 'demo')
    const t = newT()
    const login = await lonelyLogin(t)
    await t.run((ctx) =>
      ctx.db.insert('demo_sessions', {
        id: uuid(),
        auth_user_id: login,
        org_id: uuid(),
        status: 'ready',
        created_at: Date.now(),
        expires_at: Date.now() + DAY,
      }),
    )
    const [a, b] = [await signIn(t, login), await signIn(t, login)]
    for (const s of [a, b]) await beat(s)
    const doc = (s: Session) => runInAuth(t, (ctx) => ctx.db.get(s.sessionId as never))
    await t.mutation(internal.authTriggers.onDelete, { doc: await doc(a), model: 'session' })
    await t.mutation(internal.authTriggers.onExpiredDelete, {
      doc: await doc(b),
      model: 'session',
    })
    expect(await sessionRows(t)).toEqual([])
  })

  it('delete every row of a login Better Auth deletes, in steps', async () => {
    authEnv()
    const t = newT()
    const login = await lonelyLogin(t)
    const other = await lonelyLogin(t, 'other')
    await busyLogin(t, login)
    await busyLogin(t, other)
    expect(await rowsOf(t, login)).toEqual({ accounts: 1, sessions: 2, records: 3 })
    EXPIRY.records = 1
    EXPIRY.sessions = 1
    await betterAuth(t).deleteUser(login)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await rowsOf(t, login)).toEqual({ accounts: 0, sessions: 0, records: 0 })
    expect(await rowsOf(t, other)).toEqual({ accounts: 1, sessions: 2, records: 3 })
  })

  it('delete every row of a login the console deletes, whose sessions go without the trigger', async () => {
    const t = newT()
    const orphan = await lonelyLogin(t, 'orphan')
    const minted = await lonelyLogin(t, 'minted')
    const other = await lonelyLogin(t, 'other')
    for (const login of [orphan, minted, other]) await busyLogin(t, login)
    EXPIRY.records = 1
    EXPIRY.sessions = 1
    await t.mutation(internal.adminAuth.deleteOrphanLogin, { email: 'orphan@testbed.test' })
    await t.mutation(internal.adminAuth.removeAuthUser, { auth_user_id: minted })
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    for (const login of [orphan, minted])
      expect(await rowsOf(t, login)).toEqual({ accounts: 0, sessions: 0, records: 0 })
    expect(await rowsOf(t, other)).toEqual({ accounts: 1, sessions: 2, records: 3 })
    // safe to run again, and for a login with no rows
    await t.mutation(internal.notifications.forgetLogin, { auth_user_id: orphan })
    await t.mutation(internal.notifications.forgetLogin, { auth_user_id: 'never-signed-in' })
  })

  it('expire records and session rows not beaten for 8 days in steps, ended ones too, never a live one', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const [ended, gone, live] = [
      await signIn(t, login, 30 * DAY),
      await signIn(t, login, 30 * DAY),
      await signIn(t, login, 30 * DAY),
    ]
    for (const s of [ended, gone, live]) await beat(s)
    await ended.as.mutation(api.notifications.end, { instance: 'tab-1' })
    await claim(live, [ev('a', 0), ev('b', 0), ev('c', 0)])
    // the records outlive a cron run before their expiry
    clock(NOTIFY.keep_ms / MINUTE - 1)
    await t.mutation(internal.notifications.expire, {})
    expect(await records(t)).toHaveLength(3)
    // a session beaten a minute inside the 8 days stays, live or not
    const kept = NOTIFY.session_keep_ms / MINUTE
    clock(kept - 1)
    await beat(live)
    await beat(gone)
    clock(kept + 2)
    await beat(live)
    await claim(live, [ev('d', kept + 2)])
    EXPIRY.records = 1
    EXPIRY.sessions = 1
    await t.mutation(internal.notifications.expire, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await sessionRows(t)).map((r) => r.session_id).sort()).toEqual(
      [gone.sessionId, live.sessionId].sort(),
    )
    expect((await records(t)).map((r) => r.key)).toEqual(['d'])
    clock(kept * 2)
    await beat(live)
    await t.mutation(internal.notifications.expire, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await sessionRows(t)).map((r) => r.session_id)).toEqual([live.sessionId])
  })
})

/* ----------------------------------------------- inside Convex's limits */

/** A public function of notifications.ts run inside `caller`'s transaction,
 * its wrapper included, with what the transaction read. */
const measured = (caller: Session, fn: unknown, args: Record<string, unknown>) =>
  caller.as.run(async (ctx) => {
    const answer = await (
      fn as { _handler: (ctx: unknown, args: Record<string, unknown>) => Promise<unknown> }
    )._handler(ctx, args)
    const m = await ctx.meta.getTransactionMetrics()
    return {
      answer,
      ranges: m.databaseQueries.used,
      documents: m.documentsRead.used,
      bytes: m.bytesRead.used,
      writes: m.documentsWritten.used,
    }
  })

/** Logs one measured call of a design size case and checks it stayed well
 * inside Convex's limits for one call. */
function logged(label: string, r: Awaited<ReturnType<typeof measured>>) {
  const { keys, ...answer } = r.answer as { keys?: string[] }
  const shown = keys === undefined ? answer : { ...answer, keys: keys.length }
  console.log(
    `${label}: ${JSON.stringify(shown)}, ${r.ranges} ranges, ${r.documents} documents, ${(r.bytes / 1024).toFixed(0)} KiB read, ${r.writes} written`,
  )
  expect(r.ranges, label).toBeLessThan(4096 / 2)
  expect(r.documents, label).toBeLessThan(32_000 / 2)
  expect(r.bytes, label).toBeLessThan(8 * 1024 * 1024)
  return r
}

/** `n` sub-projects of a new top-level project the guest is granted, and a
 * function that takes the grant away. */
async function grantedProject(t: T, f: OrgFixture, n: number) {
  const top = await plantProject(t, { org_id: f.org.id })
  const subs: Doc<'projects'>[] = []
  for (let i = 0; i < n; i++)
    subs.push(await plantProject(t, { org_id: f.org.id, type: 'project', parent_id: top.id }))
  return { subs, revoke: await grant(t, f.guest, top.id) }
}

describe('inside Convex’s limits', () => {
  it('finds the everyday Inbox’s new activity at once: 60 groups over 3 sub-projects, 10 new', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    const { subs } = await grantedProject(t, f, 3)
    // 50 groups (minutes 0 to 16) before the checkpoint, 10 after it
    for (const [i, sub] of subs.entries())
      await plantItems(t, f, f.guest, i === 2 ? 16 : 17, sub.id)
    clock(17)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    for (let i = 0; i < 10; i++) await newsAt(t, f, 18 + i, subs[i % 3].id)
    clock(30)
    await beat(s)
    const r = logged(
      'claimSummary, the everyday Inbox',
      await measured(s, notifications.claimSummary, {}),
    )
    expect(r.answer).toEqual({ state: 'summary' })
  })

  it('passes 1,000 groups of a project the seat no longer sees without reading their tasks', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    // one eligible group from before the checkpoint, which a minute before
    // the items' first time leaves none of them at it
    await newsAt(t, f, -3)
    clock(-1)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    // the project figure: 800 open and 200 Done tasks over its 3
    // sub-projects, a group each, all after the checkpoint
    const { subs, revoke } = await grantedProject(t, f, 3)
    for (const [i, sub] of subs.entries()) {
      await plantItems(t, f, f.guest, i === 2 ? 266 : 267, sub.id)
      await plantItems(t, f, f.guest, i === 2 ? 66 : 67, sub.id, { status: 'done' })
    }
    await revoke()
    const checkpoint = new Date((await accountOf(t, s.authUserId))?.covered_at ?? 0).toISOString()
    const after = await t.run(
      async (ctx) =>
        (
          await ctx.db
            .query('inbox_items')
            .withIndex('by_recipient_unread_list', (q) =>
              q
                .eq('recipient_id', f.guest.id)
                .eq('snoozed', false)
                .eq('unread', true)
                .gt('sort_at', checkpoint),
            )
            .collect()
        ).length,
    )
    expect(after).toBe(1000)
    clock(300)
    await beat(s)
    const r = logged(
      'claimSummary, 1,000 groups of a hidden project',
      await measured(s, notifications.claimSummary, {}),
    )
    expect(r.answer).toEqual({ state: 'none' })
    expect(r.documents).toBeGreaterThan(1000)
    expect(r.documents).toBeLessThan(1100)
  })

  it('answers one sub-project’s 300 open groups at the first, or from one empty range', async () => {
    const t = newT()
    const { f, s } = await guestFixture(t)
    expect(await resume(s)).toEqual({ state: 'baseline' })
    await plantItems(t, f, f.guest, 300, f.sub.id)
    clock(400)
    await beat(s)
    const after = logged(
      'claimSummary, 300 groups after the checkpoint',
      await measured(s, notifications.claimSummary, {}),
    )
    expect(after.answer).toEqual({ state: 'summary' })
    clock(401)
    await beat(s)
    const before = logged(
      'claimSummary, 300 groups before the checkpoint',
      await measured(s, notifications.claimSummary, {}),
    )
    expect(before.answer).toEqual({ state: 'none' })
    expect(before.documents).toBeLessThan(20)
  })

  it('claims 50 events in the default mode for a login with 3 sessions', async () => {
    const t = newT()
    const login = await lonelyLogin(t)
    const sessions = [await signIn(t, login), await signIn(t, login), await signIn(t, login)]
    for (const s of sessions) await beat(s)
    clock(0.5)
    await beat(sessions[0], { active: true })
    // a baseline first, so the claim checks the checkpoint, as every claim
    // of a target with one does
    await claim(sessions[0], [], START)
    const events = Array.from({ length: NOTIFY.claim_keys }, (_, i) => ev(uuid(), 0.001 * i))
    const r = logged(
      'claimAlerts, 50 events, 3 sessions',
      await measured(sessions[0], notifications.claimAlerts, { events, through: START }),
    )
    expect(r.answer).toMatchObject({ state: 'granted', limited: false })
    expect((r.answer as { keys: string[] }).keys).toHaveLength(50)
  })

  it('reads only the caller’s rows beside 1,000 people’s sessions and records, which the cron deletes in steps', async () => {
    const t = newT()
    const s = await signIn(t, await lonelyLogin(t), 30 * DAY)
    await beat(s)
    await claim(s, [ev('first', 0)], START)
    const events = (name: string) =>
      Array.from({ length: 10 }, (_, i) => ev(`${name}-${i}`, 0.01 * i))
    // a report after the checkpoint, which the caller's own claim moved,
    // so the beat hands nothing off
    clock(0.5)
    const quiet = {
      beat: await measured(s, notifications.beat, {
        instance: 'tab-1',
        can_notify: true,
        active: true,
      }),
      claim: await measured(s, notifications.claimAlerts, {
        events: events('mine'),
        through: START,
      }),
    }
    // 1,000 people, each with a session and 10 records
    for (let from = 0; from < 1000; from += 100)
      await t.run(async (ctx) => {
        for (let p = from; p < from + 100; p++) {
          const auth_user_id = `person-${p}`
          await ctx.db.insert('notification_sessions', {
            auth_user_id,
            session_id: `session-${p}`,
            instance: 'tab-1',
            can_notify: true,
            beat_at: Date.now(),
            active_at: Date.now(),
          })
          for (let k = 0; k < 10; k++)
            await ctx.db.insert('notification_deliveries', {
              auth_user_id,
              key: `theirs-${k}`,
              expires_at: Date.now() + NOTIFY.keep_ms,
            })
        }
      })
    clock(1)
    const crowded = {
      beat: logged(
        'beat beside 1,000 people',
        await measured(s, notifications.beat, {
          instance: 'tab-1',
          can_notify: true,
          active: true,
        }),
      ),
      claim: logged(
        'claimAlerts, 10 events, beside 1,000 people',
        await measured(s, notifications.claimAlerts, {
          events: events('theirs'),
          through: START,
        }),
      ),
    }
    expect((crowded.claim.answer as { keys: string[] }).keys).toHaveLength(10)
    for (const call of ['beat', 'claim'] as const) {
      expect(crowded[call].documents, call).toBe(quiet[call].documents)
      expect(crowded[call].ranges, call).toBe(quiet[call].ranges)
    }
    // the cron, a background job, deletes everything expired or stale in
    // steps, and the caller's live row stays
    clock(NOTIFY.session_keep_ms / MINUTE + 1)
    await beat(s)
    EXPIRY.records = 500
    EXPIRY.sessions = 50
    await t.mutation(internal.notifications.expire, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect((await sessionRows(t)).map((r) => r.session_id)).toEqual([s.sessionId])
    expect(await records(t)).toEqual([])
  })
})

describe('task notification preferences', () => {
  async function setup() {
    const t = newT()
    const f = await withReadingAdmin(t)
    const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const task = { org_id: f.org.id, issue_id: issue.id }
    const login = f.guest.auth_user_id as string
    const guest = (await signIn(t, login)).as
    const actor = as(t, f.user)
    await guest.mutation(api.issues.subscribe, task)
    vi.stubEnv('SITE_URL', 'https://app.test')
    vi.stubEnv('LETTERMINT_API_KEY', 'test-only-provider-token')
    vi.stubEnv('MAIL_FROM', 'no-reply@qivo.io')
    const sent = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ message_id: 'accepted' }) })
    vi.stubGlobal('fetch', sent)
    const set = (channel: 'email' | 'inbox', category: NotificationCategory, enabled: boolean) =>
      guest.mutation(api.notifications.setPreference, { channel, category, enabled })
    const comment = (body: string) =>
      actor.mutation(api.comments.create, { ...task, id: uuid(), body })
    const mention = () => comment(`Please review @[guest](user:${f.guest.id})`)
    const inbox = () => messagesFor(t, f.guest.id, issue.id)
    const advance = async (minutes: number) => {
      for (let i = 0; i < minutes; i++) {
        await vi.advanceTimersByTimeAsync(MINUTE)
        await t.finishInProgressScheduledFunctions()
      }
    }
    const finish = () => advance(10)
    const fillInbox = async (count: number) => {
      for (let left = count; left > 0; left -= ITEM_UNREAD_CAP) {
        const task = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
        await t.run(async (ctx) => {
          for (let i = 0; i < Math.min(left, ITEM_UNREAD_CAP); i++) {
            await postMessage(ctx, {
              org_id: f.org.id,
              recipient_id: f.guest.id,
              issue_id: task.id,
              kind: 'comment',
              body: 'New comment',
              actor_id: f.admin.id,
              now: NOW,
            })
          }
        })
      }
    }
    const spacedComments = async (count: number) => {
      for (let i = 0; i < count; i++) {
        await comment(`Page ${i + 1} approved`)
        await advance(6)
      }
    }
    const read = () => guest.mutation(api.messages.readItem, task)
    const dismiss = (action: 'read' | 'remove' | 'snooze') => {
      if (action === 'read') return read()
      if (action === 'remove') return guest.mutation(api.messages.removeItem, task)
      return guest.mutation(api.messages.snoozeItem, {
        ...task,
        until: new Date(Date.now() + 15 * MINUTE).toISOString(),
      })
    }
    const lateComment = () =>
      t.mutation(internal.messages.notifyFollowers, {
        ...task,
        task: issue._id,
        project_id: f.sub.id,
        actor_id: f.admin.id,
        now: NOW,
        note: { kind: 'comment' },
        mentioned: [],
        event_id: uuid(),
      })
    return {
      t,
      f,
      login,
      guest,
      issue,
      actor,
      set,
      comment,
      spacedComments,
      fillInbox,
      mention,
      inbox,
      advance,
      finish,
      read,
      dismiss,
      lateComment,
      sent,
    }
  }

  async function setupAgentNotifications() {
    const { t, f, issue, actor, finish, sent } = await setup()
    const owner = (await signIn(t, f.admin.auth_user_id as string)).as
    const task = { org_id: f.org.id, issue_id: issue.id }
    const set = (channel: 'email' | 'inbox', category: NotificationCategory, enabled: boolean) =>
      owner.mutation(api.notifications.setPreference, { channel, category, enabled })
    const inbox = async () => {
      const { rows } = await owner.query(api.inbox.page, {
        order: 'newest',
        unread_only: true,
        include_snoozed: false,
        kinds: [],
      })
      return rows
    }
    const agent = (person: Caller, name: string) =>
      person.mutation(api.personalAgents.create, { org_id: f.org.id, name })
    const builderId = await agent(owner, 'Builder')
    const checkerId = await agent(actor, 'Checker')
    const read = () => owner.mutation(api.messages.readItem, task)
    return { t, f, owner, task, builderId, checkerId, set, inbox, read, finish, sent }
  }

  async function setupAgentComments() {
    const { t, f, owner, task, builderId, checkerId, ...rest } = await setupAgentNotifications()
    await owner.mutation(api.issues.subscribe, task)
    const comment = (callerId: string) => (body: string) =>
      t.mutation(internal.machine.rest.addComment, {
        callerId,
        access: 'write',
        ref: task.issue_id,
        body: JSON.stringify({ body }),
      })
    const builder = comment(builderId)
    const checker = comment(checkerId)
    const mention = () => builder(`Please review @[admin](user:${f.admin.id})`)
    return { owner, builder, checker, mention, ...rest }
  }

  it('uses quiet defaults and keeps each login’s choices across sessions and desktop delivery changes', async () => {
    const { t, f, login, guest, issue, actor, set, inbox, finish, sent } = await setup()
    const defaults = { inbox: ['mention', 'assignment', 'review', 'comment'], email: [] }
    expect(await guest.query(api.notifications.preferences, {})).toEqual(defaults)
    const update = (status: 'progress' | 'done', title: string) =>
      actor.mutation(api.issues.update, {
        org_id: f.org.id,
        id: issue.id,
        patch: { status, title },
      })
    await update('progress', 'Design')
    expect(await inbox()).toEqual([])
    await set('inbox', 'status', true)
    await set('email', 'other', true)
    const second = (await signIn(t, login)).as
    await second.mutation(api.notifications.setDelivery, { delivery: 'all' })
    expect(await second.query(api.notifications.preferences, {})).toEqual({
      inbox: [...defaults.inbox, 'status'],
      email: ['other'],
    })
    expect(
      await (await signIn(t, f.user.auth_user_id as string)).as.query(
        api.notifications.preferences,
        {},
      ),
    ).toEqual(defaults)
    await update('done', 'Build')
    expect(await inbox()).toEqual([])
    await update('progress', 'Build')
    await set('inbox', 'status', false)
    expect(await inbox()).toMatchObject([{ detail: 'Status: Done → In Progress' }])
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(JSON.parse(sent.mock.calls[0][1].body).text).toContain('changed the title')
  })

  it('delivers only the chosen transitions when a task reopens before followers are notified', async () => {
    const { f, issue, actor, set, inbox, finish, sent } = await setup()
    await set('inbox', 'done', true)
    await set('email', 'status', true)
    const task = { org_id: f.org.id, id: issue.id }
    const inline = FOLLOWER_FANOUT.inline
    FOLLOWER_FANOUT.inline = 0
    try {
      await actor.mutation(api.issues.update, { ...task, patch: { status: 'done' } })
      await actor.mutation(api.issues.update, { ...task, patch: { title: 'Review the layout' } })
      await actor.mutation(api.issues.update, { ...task, patch: { status: 'progress' } })
      await finish()
    } finally {
      FOLLOWER_FANOUT.inline = inline
    }
    expect(await inbox()).toMatchObject([{ kind: 'change', detail: 'Status: To Do → Done' }])
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('user changed the task status')
    expect(text).not.toContain('marked the task as Done')
  })

  it('emails Done without other status changes and cancels only completions read in the Inbox', async () => {
    const { f, issue, actor, set, inbox, read, finish, sent } = await setup()
    const task = { org_id: f.org.id, id: issue.id }
    await set('email', 'done', true)
    await set('inbox', 'status', true)
    await actor.mutation(api.issues.update, { ...task, patch: { status: 'progress' } })
    await actor.mutation(api.issues.update, { ...task, patch: { status: 'done' } })
    expect(await inbox()).toMatchObject([{ detail: 'Status: To Do → In Progress' }])
    await read()
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('user marked the task as Done')
    expect(text).not.toContain('changed the task status')
    await set('inbox', 'done', true)
    await actor.mutation(api.issues.update, { ...task, patch: { status: 'progress' } })
    await actor.mutation(api.issues.update, { ...task, patch: { status: 'done' } })
    expect((await inbox()).at(-1)?.detail).toBe('Status: In Progress → Done')
    await read()
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])(
    'emails the latest eligible status once when Done email is %s at send time',
    async (enabled) => {
      const { t, f, issue, actor, set, advance, finish, sent } = await setup()
      const task = { org_id: f.org.id, id: issue.id }
      await set('email', 'status', true)
      await set('email', 'done', true)
      await actor.mutation(api.issues.update, { ...task, patch: { status: 'progress' } })
      await advance(1)
      await as(t, f.admin).mutation(api.issues.update, { ...task, patch: { status: 'done' } })
      if (!enabled) await set('email', 'done', false)
      await finish()
      expect(sent).toHaveBeenCalledTimes(1)
      const { text } = JSON.parse(sent.mock.calls[0][1].body)
      const updates = text.match(/\w+ (?:marked the task as Done|changed the task status)/g)
      expect(updates).toEqual([
        enabled ? 'admin marked the task as Done' : 'user changed the task status',
      ])
    },
  )

  it('cancels email only if the owner read their agent’s assignment', async () => {
    const { t, f, owner, builderId, set, finish, sent } = await setupAgentNotifications()
    await set('email', 'own_agent_assignment', true)
    const assignAndRead = async (title: string, description?: string) => {
      const { id } = await t.mutation(internal.machine.rest.createIssue, {
        callerId: builderId,
        access: 'write',
        keyName: 'Builder',
        body: JSON.stringify({
          project: f.sub.id,
          title,
          description,
          status: 'review',
          assignee_id: f.admin.id,
          reviewer_id: f.admin.id,
        }),
      })
      await owner.mutation(api.messages.readItem, { org_id: f.org.id, issue_id: id })
      return messagesFor(t, f.admin.id, id)
    }
    const draft = await assignAndRead('Check the draft', `For @[admin](user:${f.admin.id})`)
    expect(draft).toMatchObject([
      { kind: 'mention', detail: 'Mentioned you in the description. Ready for your review' },
    ])
    await set('inbox', 'assignment', false)
    await set('inbox', 'own_agent_assignment', true)
    expect(await assignAndRead('Check the revision')).toMatchObject([
      { detail: 'Assigned to you. Ready for your review' },
    ])
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('Check the draft')
    expect(text).toContain('Builder (admin’s agent) updated your assignment')
    expect(text).not.toContain('asked you to review')
  })

  it('routes later assignments from different owners’ agents independently', async () => {
    const { t, f, task, builderId, checkerId, set, inbox, finish, sent } =
      await setupAgentNotifications()
    await set('inbox', 'assignment', false)
    await set('inbox', 'own_agent_assignment', true)
    await set('email', 'assignment', true)
    const assign = (callerId: string, assignee_id: string | null) =>
      t.mutation(internal.machine.mcp.updateIssue, {
        callerId,
        access: 'write',
        ref: task.issue_id,
        assignee_id,
      })
    await assign(builderId, f.admin.id)
    await finish()
    expect(sent).not.toHaveBeenCalled()
    await assign(builderId, null)
    await assign(checkerId, f.admin.id)
    expect(await inbox()).toMatchObject([
      {
        unread_count: 1,
        latest: { detail: 'Assigned to you', actor_name: 'Builder (admin’s agent)' },
      },
    ])
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('Checker (user’s agent) updated your assignment')
    expect(text).not.toContain('Builder')
  })

  it('keeps an owner’s agent quiet until the owner opts in to its comments in the Inbox', async () => {
    const { owner, builder, checker, set, inbox, finish, sent } = await setupAgentComments()
    await set('email', 'comment', true)
    await builder('Draft ready')
    await finish()
    expect(await inbox()).toEqual([])
    expect(sent).not.toHaveBeenCalled()

    await set('inbox', 'comment', false)
    await set('inbox', 'own_agent_comment', true)
    expect(await owner.query(api.notifications.preferences, {})).toEqual({
      inbox: ['mention', 'assignment', 'review', 'own_agent_comment'],
      email: ['comment'],
    })
    await checker('Please revise the diagram')
    await builder('Diagram revised')
    await finish()
    expect(await inbox()).toMatchObject([
      { unread_count: 1, latest: { kind: 'comment', actor_name: 'Builder (admin’s agent)' } },
    ])
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('Checker (user’s agent) commented on the task')
    expect(text).not.toContain('Builder')
  })

  it('emails comments from the owner’s agent while other agents’ comments go to the Inbox', async () => {
    const { builder, checker, set, inbox, finish, sent } = await setupAgentComments()
    await set('email', 'own_agent_comment', true)
    await builder('Ready for review')
    await checker('Approved')
    await finish()
    expect(await inbox()).toMatchObject([
      { unread_count: 1, latest: { kind: 'comment', actor_name: 'Checker (user’s agent)' } },
    ])
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('Builder (admin’s agent) commented on the task')
    expect(text).not.toContain('Checker')
  })

  it('shows a mention from the owner’s agent once and cancels both email reasons on read', async () => {
    const { mention, set, inbox, read, finish, sent } = await setupAgentComments()
    await set('inbox', 'own_agent_comment', true)
    await set('email', 'own_agent_comment', true)
    await set('email', 'mention', true)
    await mention()
    expect(await inbox()).toMatchObject([
      { unread_count: 1, latest: { kind: 'mention', detail: 'Mentioned you in a comment' } },
    ])
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text.match(/mentioned you|commented on the task/g)).toEqual(['mentioned you'])

    await set('inbox', 'mention', false)
    await mention()
    expect(await inbox()).toMatchObject([
      { unread_count: 2, latest: { kind: 'comment', detail: 'New comment' } },
    ])
    await read()
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it('delays an overlapping mention and comment for five minutes and sends only one linked email', async () => {
    const { set, mention, inbox, advance, finish, sent, t } = await setup()
    await set('email', 'comment', true)
    await set('email', 'mention', true)
    await mention()
    expect(await inbox()).toMatchObject([{ kind: 'mention' }])
    await advance(4)
    await vi.advanceTimersByTimeAsync(MINUTE - 1)
    await t.finishInProgressScheduledFunctions()
    expect(sent).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await t.finishInProgressScheduledFunctions()
    await vi.advanceTimersByTimeAsync(1)
    await t.finishInProgressScheduledFunctions()
    expect(sent).toHaveBeenCalledTimes(1)
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const letter = JSON.parse(sent.mock.calls[0][1].body)
    expect(letter.to).toEqual(['guest@testbed.test'])
    for (const text of [
      'Testbed Labs',
      'Planted task',
      'user mentioned you',
      'https://app.test/app/testbed/tasks/',
      '/app/~/settings/account-notifications',
    ]) {
      expect(letter.text).toContain(text)
    }
    expect(letter.html).toContain('Open task')
    const counts = await t.run((ctx) => ctx.db.query('usage_counts').collect())
    expect(counts).toContainEqual(
      expect.objectContaining({ metric: 'mail_notifications', count: 1 }),
    )
  })

  it('cancels a read mention even when the Inbox received it through the comment preference', async () => {
    const { set, mention, inbox, read, finish, sent } = await setup()
    await set('inbox', 'mention', false)
    await set('email', 'mention', true)
    await mention()
    expect(await inbox()).toMatchObject([{ kind: 'comment' }])
    await read()
    await finish()
    expect(sent).not.toHaveBeenCalled()
    await mention()
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it.each(['read', 'remove', 'snooze'] as const)(
    'keeps email-only fields when the recipient chooses %s on a mention in the same edit',
    async (action) => {
      const { f, issue, actor, set, inbox, dismiss, finish, sent } = await setup()
      await set('email', 'mention', true)
      await set('email', 'status', true)
      await set('email', 'other', true)
      await actor.mutation(api.issues.update, {
        org_id: f.org.id,
        id: issue.id,
        patch: {
          description: `Confidential note for @[guest](user:${f.guest.id})`,
          status: 'progress',
          priority: 'high',
        },
      })
      expect(await inbox()).toMatchObject([{ detail: 'Mentioned you in the description' }])
      await dismiss(action)
      await finish()
      expect(sent).toHaveBeenCalledTimes(1)
      const { text, html } = JSON.parse(sent.mock.calls[0][1].body)
      for (const body of [text, html]) {
        expect(body).toContain('user changed the task status and changed the priority')
        expect(body).not.toMatch(/mentioned|description|Confidential|High|In Progress/)
      }
    },
  )

  it('emails only the due date and priority changes after reading an Inbox-only status change', async () => {
    const { f, issue, actor, set, inbox, read, finish, sent } = await setup()
    await set('inbox', 'status', true)
    await set('email', 'other', true)
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: { status: 'progress', due_date: '2026-03-06', priority: 'high' },
    })
    expect(await inbox()).toMatchObject([{ detail: 'Status: To Do → In Progress' }])
    await read()
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('user changed the priority and changed the due date')
    expect(text).not.toMatch(/status|In Progress|High|Mar/)
  })

  it('links a mention to the description in the Inbox but keeps a separate assignment', async () => {
    const { f, issue, actor, set, inbox, read, finish, sent } = await setup()
    await set('inbox', 'mention', false)
    await set('inbox', 'assignment', false)
    await set('inbox', 'other', true)
    await set('email', 'mention', true)
    await set('email', 'assignment', true)
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: { description: `Ask @[guest](user:${f.guest.id})`, assignee_id: f.guest.id },
    })
    expect(await inbox()).toMatchObject([{ detail: 'Description updated' }])
    await read()
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('user updated your assignment')
    expect(text).not.toContain('mentioned')
  })

  it('reading an assignment cancels a review email only if the message includes the request', async () => {
    const { t, f, actor, guest, set, finish, sent } = await setup()
    await set('email', 'review', true)
    const assignAndRead = async (title: string) => {
      const id = uuid()
      await actor.mutation(api.issues.create, {
        org_id: f.org.id,
        id,
        project_id: f.sub.id,
        title,
        status: 'review',
        assignee_id: f.guest.id,
        reviewer_id: f.guest.id,
      })
      await guest.mutation(api.messages.readItem, { org_id: f.org.id, issue_id: id })
      return messagesFor(t, f.guest.id, id)
    }
    const both = await assignAndRead('Review the cover')
    await set('inbox', 'review', false)
    const assignment = await assignAndRead('Review the print layout')
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(both).toMatchObject([{ detail: 'Assigned to you. Ready for your review' }])
    expect(assignment).toMatchObject([{ detail: 'Assigned to you' }])
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('Review the print layout')
    expect(text).toContain('user asked you to review the task')
    expect(text).not.toContain('updated your assignment')
  })

  it('includes chosen status and other changes when a muted mention accompanies a new review request', async () => {
    const { guest, issue, f, actor, set, inbox, finish, sent } = await setup()
    await guest.mutation(api.issues.unsubscribe, { org_id: f.org.id, issue_id: issue.id })
    await set('inbox', 'mention', false)
    await set('inbox', 'status', true)
    await set('inbox', 'other', true)
    await set('email', 'review', true)
    await set('email', 'other', true)
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: {
        description: `For @[guest](user:${f.guest.id})`,
        reviewer_id: f.guest.id,
        status: 'review',
        priority: 'high',
      },
    })
    await finish()
    const rows = await inbox()
    expect(rows).toHaveLength(1)
    expect(rows[0].kind).toBe('change')
    expect(rows[0].detail).toContain('Ready for your review. Status:')
    expect(rows[0].detail).toContain('Priority: Medium → High')
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('asked you to review the task')
    expect(text).toContain('changed the priority')
    expect(text).not.toMatch(/mentioned|changed the task status/)
  })

  it('starts following on a muted mention without replaying it as a comment or losing an assignment', async () => {
    const { guest, issue, f, actor, set, mention, inbox, comment } = await setup()
    await guest.mutation(api.issues.unsubscribe, { org_id: f.org.id, issue_id: issue.id })
    await set('inbox', 'mention', false)
    await mention()
    expect(await inbox()).toEqual([])
    await comment('New instructions')
    expect(await inbox()).toMatchObject([{ kind: 'comment' }])
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: { description: `For @[guest](user:${f.guest.id})`, assignee_id: f.guest.id },
    })
    expect((await inbox()).map((m) => m.detail).sort()).toEqual(['Assigned to you', 'New comment'])
  })

  it('groups email-only activity on one task and gives its newest update the full grace period', async () => {
    const { t, set, comment, mention, inbox, sent, finish } = await setup()
    await set('inbox', 'comment', false)
    await set('inbox', 'mention', false)
    await set('email', 'comment', true)
    await set('email', 'mention', true)
    await comment('Ready to check')
    await vi.advanceTimersByTimeAsync(4 * MINUTE)
    await mention()
    await vi.advanceTimersByTimeAsync(4 * MINUTE)
    await t.finishInProgressScheduledFunctions()
    expect(await inbox()).toEqual([])
    expect(sent).not.toHaveBeenCalled()
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(JSON.parse(sent.mock.calls[0][1].body).text).toContain('mentioned you')
  })

  it.each(['opt-out', 'loss of access', 'unverified login'])(
    'withholds queued mail after %s',
    async (reason) => {
      const { t, f, login, set, comment, finish, sent, inbox } = await setup()
      await set('email', 'comment', true)
      await comment('First pass')
      await finish()
      expect(sent).toHaveBeenCalledTimes(1)
      await comment('Second pass')
      if (reason === 'opt-out') await set('email', 'comment', false)
      else if (reason === 'loss of access')
        await t.run(async (ctx) => {
          const row = await ctx.db
            .query('project_access')
            .withIndex('by_project_profile', (q) =>
              q.eq('project_id', f.meta.id).eq('profile_id', f.guest.id),
            )
            .unique()
          if (!row) throw new Error('Missing access grant')
          await ctx.db.delete(row._id)
        })
      else
        await runInAuth(t, async (ctx) => {
          const user = ctx.db.normalizeId('user', login)
          if (!user) throw new Error('Missing login')
          await ctx.db.patch(user, { emailVerified: false })
        })
      await finish()
      expect(await inbox()).toHaveLength(2)
      expect(sent).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['read', 'snooze'])(
    'does not revive a canceled %s email when the item returns unread',
    async (action) => {
      const { f, issue, guest, read, set, comment, finish, sent, inbox } = await setup()
      const task = { org_id: f.org.id, issue_id: issue.id }
      await set('email', 'comment', true)
      await comment('Please check the mockup')
      if (action === 'read') {
        await read()
        await guest.mutation(api.messages.unreadItem, task)
      } else {
        await guest.mutation(api.messages.snoozeItem, {
          ...task,
          until: new Date(Date.now() + 2 * MINUTE).toISOString(),
        })
      }
      await finish()
      expect(await inbox()).toHaveLength(1)
      expect((await inbox())[0].read_at).toBeUndefined()
      expect((await inbox())[0].snoozed_until).toBeUndefined()
      expect(sent).not.toHaveBeenCalled()
      await comment('Another mockup')
      await finish()
      expect(sent).toHaveBeenCalledTimes(1)
    },
  )

  it('drops linked email updates when a project is restored before Inbox cleanup', async () => {
    const { t, f, issue, actor, set, comment, sent } = await setup()
    await set('email', 'comment', true)
    await set('email', 'done', true)
    await comment('Last feedback')
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: { status: 'done' },
    })
    const project = { org_id: f.org.id, id: f.sub.id }
    await actor.mutation(api.projects.archive, project)
    await actor.mutation(api.projects.unarchive, project)
    clock(6)
    const [batch] = await t.run((ctx) => ctx.db.query('notification_emails').collect())
    await t.mutation(internal.notificationEmail.dispatch, { id: batch._id })
    await t.action(internal.notificationEmail.send, { id: batch._id, attempt: 1 })
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('user marked the task as Done')
    expect(text).not.toContain('commented on the task')
  })

  it('emails new comments after clearing the Inbox and restoring the task', async () => {
    const { f, issue, actor, guest, set, mention, comment, finish, sent } = await setup()
    await set('email', 'mention', true)
    await set('email', 'comment', true)
    await mention()
    const org = { org_id: f.org.id }
    await guest.mutation(api.messages.markAllRead, org)
    await guest.mutation(api.messages.removeRead, org)
    await actor.mutation(api.issues.archive, { ...org, id: issue.id })
    await actor.mutation(api.issues.unarchive, { ...org, id: issue.id })
    clock(1)
    await comment('New feedback after restoring the task')
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('user commented on the task')
    expect(text).not.toContain('mentioned you')
  })

  it('only emails new comments after turning comment email back on', async () => {
    const { set, comment, advance, finish, sent } = await setup()
    await set('email', 'comment', true)
    await comment('Earlier feedback')
    await advance(1)
    await set('email', 'comment', false)
    await set('email', 'comment', true)
    await finish()
    expect(sent).not.toHaveBeenCalled()
    await comment('Follow-up')
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it('does not delay an eligible email for a late comment from before opt-in', async () => {
    const { f, issue, actor, set, advance, lateComment, sent } = await setup()
    await advance(1)
    await set('email', 'comment', true)
    await set('email', 'status', true)
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: { status: 'progress' },
    })
    await advance(4)
    await lateComment()
    await advance(2)
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('user changed the task status')
    expect(text).not.toContain('commented')
  })

  it.each(['read', 'remove', 'snooze'] as const)(
    'emails a late comment after the recipient chooses %s on a newer one',
    async (action) => {
      const { set, comment, advance, dismiss, lateComment, finish, sent } = await setup()
      await set('email', 'comment', true)
      await advance(1)
      await comment('Newer comment')
      await dismiss(action)
      await advance(4)
      await lateComment()
      await advance(2)
      expect(sent).not.toHaveBeenCalled()
      await finish()
      expect(sent).toHaveBeenCalledTimes(1)
      const { text } = JSON.parse(sent.mock.calls[0][1].body)
      expect(text).toContain('admin commented on the task')
      expect(text).not.toContain('user commented')
    },
  )

  it('emails a late comment that arrived after the Mark all as read cutoff', async () => {
    const { f, guest, set, advance, comment, lateComment, inbox, finish, sent } = await setup()
    await set('email', 'comment', true)
    await advance(1)
    await comment('Newer comment')
    const { seats } = await guest.query(api.messages.bulkReach, { action: 'read' })
    await advance(1)
    await lateComment()
    const { marked } = await guest.mutation(api.messages.markAllRead, {
      org_id: f.org.id,
      before: seats[0].before,
    })
    expect(marked).toBe(1)
    expect((await inbox()).filter((row) => !row.read_at).map((row) => row.actor_id)).toEqual([
      f.admin.id,
    ])
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('admin commented on the task')
    expect(text).not.toContain('user commented')
  })

  it('cancels a trimmed update when the final bulk page has no rows left for its task', async () => {
    const { f, guest, issue, actor, set, advance, comment, fillInbox, inbox, finish, sent } =
      await setup()
    const task = { org_id: f.org.id, id: issue.id }
    await set('inbox', 'other', true)
    await set('email', 'other', true)
    await comment('Opening feedback')
    await fillInbox(INBOX_BATCH)
    await advance(1)
    await actor.mutation(api.issues.update, { ...task, patch: { priority: 'high' } })
    const { seats } = await guest.query(api.messages.bulkReach, { action: 'read' })
    const args = { org_id: f.org.id, before: seats[0].before }
    await advance(1)
    await actor.mutation(api.issues.update, { ...task, patch: { due_date: '2027-01-08' } })
    for (let n = 0; n < ITEM_UNREAD_CAP - 2; n++) await comment(`Page ${n + 1} approved`)
    const rows = await inbox()
    expect(rows).toHaveLength(ITEM_UNREAD_CAP)
    expect(rows.map((row) => row._creationTime)).not.toContain(args.before)
    expect(await guest.mutation(api.messages.markAllRead, args)).toMatchObject({
      marked: INBOX_BATCH,
      hasMore: true,
    })
    expect(await guest.mutation(api.messages.markAllRead, args)).toMatchObject({
      marked: 1,
      hasMore: false,
    })
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('changed the due date')
    expect(text).not.toContain('changed the priority')
  })

  it('a future bulk cutoff cannot silence later Inbox messages', async () => {
    const { f, guest, set, comment, lateComment, advance, finish, sent } = await setup()
    await set('email', 'comment', true)
    await lateComment()
    await guest.mutation(api.messages.markAllRead, { org_id: f.org.id, before: Date.now() + DAY })
    await advance(1)
    await comment('I added the diagram')
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(JSON.parse(sent.mock.calls[0][1].body).text).toContain('user commented on the task')
  })

  it('keeps the unread comment eligible when Mark all as read stops mid-item', async () => {
    const { f, guest, set, advance, comment, fillInbox, inbox, finish, sent } = await setup()
    await fillInbox(INBOX_BATCH - 1)
    await set('email', 'comment', true)
    await advance(1)
    await comment('Last on the first page')
    await advance(1)
    await comment('First on the next page')
    const page = await guest.mutation(api.messages.markAllRead, { org_id: f.org.id })
    expect(page).toMatchObject({ marked: INBOX_BATCH, hasMore: true })
    expect((await inbox()).filter((row) => row.read_at === undefined)).toHaveLength(1)
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    expect(sent.mock.calls[0][1].body).toContain('user commented on the task')
  })

  it('summarizes each changed field across saves and only the latest pause state', async () => {
    const { f, issue, actor, set, advance, finish, sent } = await setup()
    await set('inbox', 'other', true)
    await set('email', 'other', true)
    const task = { org_id: f.org.id, id: issue.id }
    await actor.mutation(api.issues.update, { ...task, patch: { priority: 'high', paused: true } })
    await advance(4)
    await actor.mutation(api.issues.update, {
      ...task,
      patch: { due_date: '2026-03-06', paused: false },
    })
    await advance(2)
    expect(sent).not.toHaveBeenCalled()
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('changed the priority')
    expect(text).toContain('changed the due date')
    expect(text).toContain('resumed the task')
    expect(text).not.toContain('paused the task')
  })

  it('trims an older emailed comment before a newer Inbox-only change', async () => {
    const { f, issue, actor, set, advance, spacedComments, inbox, sent } = await setup()
    await set('email', 'comment', true)
    await set('inbox', 'other', true)
    await spacedComments(ITEM_UNREAD_CAP - 1)
    expect(sent).toHaveBeenCalledTimes(ITEM_UNREAD_CAP - 1)
    const comments = (await inbox()).map((row) => row.id)
    const task = { org_id: f.org.id, id: issue.id }
    await actor.mutation(api.issues.update, { ...task, patch: { paused: true } })
    await advance(1)
    await actor.mutation(api.issues.update, { ...task, patch: { paused: false } })
    const messages = await inbox()
    expect(messages).toHaveLength(ITEM_UNREAD_CAP)
    expect(messages.filter((row) => row.kind === 'comment').map((row) => row.id)).toEqual([
      comments[0],
      ...comments.slice(2),
    ])
    expect(messages.slice(-2).map((row) => row.detail)).toEqual(['Paused', 'Resumed'])
  })

  it('keeps the latest pause state in the grouped email after the Inbox trims the resume', async () => {
    const { f, issue, actor, set, advance, comment, inbox, finish, sent } = await setup()
    await set('inbox', 'other', true)
    await set('email', 'other', true)
    await set('email', 'comment', true)
    const task = { org_id: f.org.id, id: issue.id }
    await actor.mutation(api.issues.update, { ...task, patch: { paused: true } })
    await advance(1)
    await actor.mutation(api.issues.update, { ...task, patch: { paused: false } })
    await advance(1)
    await actor.mutation(api.issues.update, { ...task, patch: { priority: 'high' } })
    await advance(1)
    for (let i = 0; i < ITEM_UNREAD_CAP - 2; i++) await comment(`Feedback on page ${i + 1}`)
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('resumed the task')
    expect(text).not.toContain('paused the task')
    expect(text).toContain('changed the priority')
    expect(text).toContain('commented on the task')
    const messages = await inbox()
    expect(messages).toHaveLength(ITEM_UNREAD_CAP)
    expect(messages.map((row) => row.detail)).toContain('Paused')
    expect(messages.map((row) => row.detail)).not.toContain('Resumed')
  })

  it.each(['read', 'remove', 'snooze'] as const)(
    'cancels a trimmed resume but keeps email-only changes after %s',
    async (action) => {
      const { f, issue, actor, set, advance, comment, inbox, dismiss, finish, sent } = await setup()
      await comment('Opening feedback')
      await set('email', 'other', true)
      await set('email', 'status', true)
      const task = { org_id: f.org.id, id: issue.id }
      await actor.mutation(api.issues.update, { ...task, patch: { paused: true } })
      await advance(1)
      await set('inbox', 'other', true)
      await actor.mutation(api.issues.update, {
        ...task,
        patch: { paused: false, status: 'progress' },
      })
      expect(await inbox()).toMatchObject([{ kind: 'comment' }, { detail: 'Resumed' }])
      await advance(1)
      await actor.mutation(api.issues.update, { ...task, patch: { priority: 'high' } })
      for (let i = 0; i < ITEM_UNREAD_CAP - 2; i++) await comment(`Notes on page ${i + 1}`)
      const messages = await inbox()
      expect(messages).toHaveLength(ITEM_UNREAD_CAP)
      expect(messages.map((row) => row.detail)).not.toContain('Resumed')
      await dismiss(action)
      await finish()
      expect(sent).toHaveBeenCalledTimes(1)
      const { text } = JSON.parse(sent.mock.calls[0][1].body)
      expect(text).toContain('paused the task')
      expect(text).toContain('changed the task status')
      expect(text).not.toMatch(/resumed the task|changed the priority/)
    },
  )

  it('keeps the resume in a rate-limited email while new updates fill the Inbox again', async () => {
    const { t, f, issue, actor, set, advance, comment, sent, inbox } = await setup()
    await set('inbox', 'other', true)
    await set('email', 'other', true)
    await set('email', 'comment', true)
    sent.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '180' }),
      json: async () => ({}),
    })
    const task = { org_id: f.org.id, id: issue.id }
    await actor.mutation(api.issues.update, { ...task, patch: { paused: true } })
    await advance(1)
    await as(t, f.admin).mutation(api.issues.update, { ...task, patch: { paused: false } })
    await advance(1)
    for (let i = 0; i < ITEM_UNREAD_CAP - 2; i++) await comment(`Review page ${i + 1}`)
    await advance(6)
    expect(sent).toHaveBeenCalledTimes(1)
    const first = sent.mock.calls[0][1]
    expect(first.body).toContain('admin resumed the task')
    await actor.mutation(api.issues.update, { ...task, patch: { paused: true } })
    await advance(1)
    await actor.mutation(api.issues.update, { ...task, patch: { paused: false } })
    await advance(3)
    expect(await inbox()).toHaveLength(ITEM_UNREAD_CAP)
    expect(sent).toHaveBeenCalledTimes(2)
    expect(sent.mock.calls[1][1].body).toBe(first.body)
    await advance(5)
    expect(sent).toHaveBeenCalledTimes(3)
    expect(sent.mock.calls[2][1].body).toContain('user resumed the task')
  })

  it.each(['Inbox and email', 'email only'])(
    'does not revive the first pause (%s) when later emails fill the entire Inbox item',
    async (delivery) => {
      const { f, issue, actor, set, advance, comment, spacedComments, sent, inbox } = await setup()
      const emailOnly = delivery === 'email only'
      if (emailOnly) await comment('Opening feedback')
      else await set('inbox', 'other', true)
      await set('email', 'other', true)
      await set('email', 'comment', true)
      sent.mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '21600' }),
        json: async () => ({}),
      })
      const task = { org_id: f.org.id, id: issue.id }
      await actor.mutation(api.issues.update, { ...task, patch: { paused: true } })
      await advance(1)
      if (emailOnly) await set('inbox', 'other', true)
      await actor.mutation(api.issues.update, { ...task, patch: { paused: false } })
      await advance(6)
      const first = sent.mock.calls[0][1]
      expect(first.body).toContain('resumed the task')
      expect(first.body).not.toContain('paused the task')
      const laterChanges = emailOnly ? [true, false] : [true]
      for (const paused of laterChanges) {
        await actor.mutation(api.issues.update, { ...task, patch: { paused } })
        await advance(6)
      }
      await spacedComments(ITEM_UNREAD_CAP - 1 - laterChanges.length)
      expect(await inbox()).toHaveLength(ITEM_UNREAD_CAP)
      expect(sent).toHaveBeenCalledTimes(ITEM_UNREAD_CAP)
      await advance(70)
      expect(sent).toHaveBeenCalledTimes(ITEM_UNREAD_CAP + 1)
      const retry = sent.mock.calls.at(-1)?.[1]
      expect(retry.body).toBe(first.body)
      expect(retry.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key'])
    },
  )

  it('keeps the newest actor for each field when an older change reaches a follower late', async () => {
    const { t, f, issue, set, actor, advance, finish, sent } = await setup()
    await set('email', 'other', true)
    await advance(1)
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: { title: 'Release checklist' },
    })
    await t.mutation(internal.messages.notifyFollowers, {
      org_id: f.org.id,
      project_id: f.sub.id,
      issue_id: issue.id,
      task: issue._id,
      actor_id: f.admin.id,
      now: NOW,
      note: {
        kind: 'change',
        parts: [
          { line: 'Title changed', change: 'title' },
          { line: 'Priority: Low → Medium', change: 'priority' },
        ],
        handed: false,
      },
      mentioned: [],
      event_id: uuid(),
    })
    await finish()
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('user changed the title')
    expect(text).toContain('admin changed the priority')
    expect(text).not.toContain('admin changed the title')
  })

  it('retries a lost response with the identical request even after a task rename', async () => {
    const { f, issue, actor, set, comment, advance, finish, sent } = await setup()
    await set('email', 'comment', true)
    sent.mockRejectedValueOnce(new TypeError('Connection closed'))
    await comment('Request a retry')
    await advance(6)
    expect(sent).toHaveBeenCalledTimes(1)
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: { title: 'New title' },
    })
    await finish()
    expect(sent).toHaveBeenCalledTimes(2)
    const keys = sent.mock.calls.map(([, request]) => request.headers['Idempotency-Key'])
    expect(keys[0]).toMatch(/^[a-f0-9]{64}$/)
    expect(keys[1]).toBe(keys[0])
    expect(sent.mock.calls[1][1].body).toBe(sent.mock.calls[0][1].body)
  })

  it('refreshes the task link under the same delivery key if the organization address changes', async () => {
    const { t, f, issue, set, comment, advance, finish, sent } = await setup()
    await set('email', 'comment', true)
    sent.mockRejectedValueOnce(new TypeError('Connection closed'))
    await comment('Private feedback')
    await advance(6)
    expect(sent).toHaveBeenCalledTimes(1)
    await as(t, f.admin).mutation(api.orgs.setSlug, { org_id: f.org.id, slug: 'northstar' })
    await finish()
    expect(sent).toHaveBeenCalledTimes(2)
    const [first, retry] = sent.mock.calls.map(([, request]) => request)
    expect(retry.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key'])
    expect(first.body).toContain('/app/testbed/tasks/')
    const { text, html } = JSON.parse(retry.body)
    for (const body of [text, html]) {
      expect(body).toContain(`https://app.test/app/northstar/tasks/qn-${issue.num}`)
      expect(body).not.toMatch(/\/app\/testbed\/|Private feedback/)
    }
  })

  it('waits out a provider rate limit before trying the same notification again', async () => {
    const { set, comment, advance, sent } = await setup()
    await set('email', 'comment', true)
    sent.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '300' }),
      json: async () => ({}),
    })
    await comment('Review notes')
    await advance(9)
    expect(sent).toHaveBeenCalledTimes(1)
    await advance(3)
    expect(sent).toHaveBeenCalledTimes(2)
  })

  it('removes just the read and opted-out fields from a retry of one edit', async () => {
    const { f, issue, actor, set, read, advance, finish, sent } = await setup()
    await set('email', 'other', true)
    await set('email', 'status', true)
    sent.mockRejectedValueOnce(new TypeError('Connection closed'))
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: {
        description: `Confidential note for @[guest](user:${f.guest.id})`,
        status: 'progress',
        due_date: '2026-03-06',
      },
    })
    await advance(6)
    expect(sent).toHaveBeenCalledTimes(1)
    const { text } = JSON.parse(sent.mock.calls[0][1].body)
    expect(text).toContain('changed the task status')
    expect(text).toContain('changed the description')
    expect(text).toContain('changed the due date')
    expect(text).not.toContain('Confidential')
    await read()
    await set('email', 'status', false)
    await finish()
    expect(sent).toHaveBeenCalledTimes(2)
    const [first, retry] = sent.mock.calls.map(([, request]) => request)
    expect(retry.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key'])
    expect(retry.body).toContain('user changed the due date')
    expect(retry.body).not.toMatch(/description|status|Confidential/)
  })

  it('keeps eligible email-only updates when a rate-limited message is read before retry', async () => {
    const { f, issue, actor, set, comment, read, advance, finish, sent } = await setup()
    await set('email', 'comment', true)
    await set('email', 'other', true)
    sent.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '60' }),
      json: async () => ({}),
    })
    await comment('Please review')
    await actor.mutation(api.issues.update, {
      org_id: f.org.id,
      id: issue.id,
      patch: { title: 'Release notes' },
    })
    await advance(6)
    expect(sent).toHaveBeenCalledTimes(1)
    expect(JSON.parse(sent.mock.calls[0][1].body).text).toContain('commented on the task')
    await read()
    await finish()
    expect(sent).toHaveBeenCalledTimes(2)
    const { text } = JSON.parse(sent.mock.calls[1][1].body)
    expect(text).toContain('changed the title')
    expect(text).not.toContain('commented on the task')
  })
})
