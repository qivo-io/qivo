import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import { MARKETING_DEMO } from '../internal/marketingDemoData'
import { byId } from '../lib/db'
import { demoForAuth, registerDemoUser } from '../lib/demo'
import { demoMetricsSnapshot } from '../model/demoMetrics'
import { PUBLIC_DEMO_LAYOUT } from '../model/demoSeed'
import { expectRefusal, newT, runInAuth, settleScheduled, type T, uuid } from './helpers.setup'

let t: T

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-16T22:30:00Z'))
  vi.stubEnv('APP_MODE', 'demo')
  vi.stubEnv('SITE_URL', 'https://demo.qivo.io')
  vi.stubEnv('DEMO_ADMISSION_OPEN', 'true')
  t = newT()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

async function visitor() {
  const now = Date.now()
  const email = `${uuid()}@demo.invalid`
  const identity = await runInAuth(t, async (ctx) => {
    const subject = await ctx.db.insert('user', {
      name: 'Anonymous',
      email,
      emailVerified: false,
      isAnonymous: true,
      createdAt: now,
      updatedAt: now,
    })
    const sessionId = await ctx.db.insert('session', {
      token: uuid(),
      userId: subject,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + 86_400_000,
    })
    return { subject, sessionId }
  })
  await t.run((ctx) => registerDemoUser(ctx, { _id: identity.subject, isAnonymous: true }))
  const as = t.withIdentity(identity)
  return {
    email,
    as,
    start: () => as.mutation(api.demo.ensureMine, {}),
    receipt: () => t.run((ctx) => demoForAuth(ctx, identity.subject)),
    session: () => runInAuth(t, (ctx) => ctx.db.get(identity.sessionId)),
  }
}

const tick = () => t.mutation(internal.demo.prepare, {})
const runDue = () => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(0))
const preparation = () => t.run((ctx) => ctx.db.query('demo_preparations').unique())

async function readyCopy() {
  await runDue()
  const copy = await preparation()
  if (copy?.status !== 'ready' || !copy.org_id) throw new Error('No ready demo workspace')
  return { ...copy, org_id: copy.org_id }
}

describe('prepared demo workspaces', () => {
  it('builds only on an open demo deployment and resumes interrupted work', async () => {
    vi.stubEnv('APP_MODE', 'normal')
    await tick()
    expect(await preparation()).toBeNull()
    vi.stubEnv('APP_MODE', 'demo')
    vi.stubEnv('SITE_URL', 'https://qivo.io')
    await expectRefusal(tick(), 'forbidden')
    vi.stubEnv('SITE_URL', 'https://demo.qivo.io')
    vi.stubEnv('DEMO_ADMISSION_OPEN', 'false')
    await tick()
    expect(await preparation()).toBeNull()

    vi.stubEnv('DEMO_ADMISSION_OPEN', 'true')
    await tick()
    const partial = await preparation()
    expect(partial).toMatchObject({ status: 'building' })
    await settleScheduled(t)
    vi.advanceTimersByTime(60_000)
    await tick()
    const copy = await readyCopy()
    expect(copy.org_id).toBe(partial?.org_id)
    await tick()
    expect(await readyCopy()).toMatchObject({ org_id: copy.org_id })
    expect(await t.run((ctx) => ctx.db.query('organizations').unique())).toMatchObject({
      id: copy.org_id,
    })
    expect(await t.run((ctx) => ctx.db.query('issues').collect())).toHaveLength(
      MARKETING_DEMO.issues.length,
    )
    const people = await t.run((ctx) => ctx.db.query('profiles').collect())
    expect(people).toHaveLength(MARKETING_DEMO.people.length)
    expect(people.filter((person) => person.auth_user_id)).toEqual([])
    expect(await t.run((ctx) => ctx.db.query('demo_sessions').first())).toBeNull()
    expect(await t.run(demoMetricsSnapshot)).toMatchObject({ totalCreated: 0, active: 0 })
  })

  it('gives only one simultaneous visitor the ready copy and replaces it immediately', async () => {
    await tick()
    const copy = await readyCopy()
    const visitors = [await visitor(), await visitor()]
    const starts = await Promise.all(visitors.map((login) => login.start()))
    expect(starts.map((answer) => answer.status).sort()).toEqual(['ready', 'unprovisioned'])
    const owner = visitors[starts.findIndex((answer) => answer.status === 'ready')]
    const other = visitors[starts.findIndex((answer) => answer.status === 'unprovisioned')]
    expect(await owner.as.query(api.workspace.root, {})).toMatchObject({
      orgs: [{ id: copy.org_id }],
      profiles: [{ name: 'Nora Berg', email: owner.email }],
    })
    expect(await owner.as.query(api.appearance.get, {})).toMatchObject({
      mode: 'dark',
      image_source: 'daily',
    })
    await expectRefusal(other.as.query(api.workspace.root, {}), 'forbidden')
    const fallback = await other.receipt()
    const next = await readyCopy()
    expect(next.org_id).not.toBe(copy.org_id)
    expect(await owner.start()).toMatchObject({ status: 'ready', orgId: copy.org_id })
    expect(await t.run(demoMetricsSnapshot)).toMatchObject({ totalCreated: 1, active: 1 })

    let result = await other.start()
    for (let i = 0; result.status === 'unprovisioned' && i < 100; i++) result = await other.start()
    expect(result).toMatchObject({ status: 'ready', orgId: fallback?.org_id })
    expect(result.orgId).not.toBe(copy.org_id)
    expect(await other.as.query(api.workspace.root, {})).toMatchObject({
      orgs: [{ id: result.orgId }],
      profiles: [{ email: other.email }],
    })
    expect(await preparation()).toMatchObject({ status: 'ready', org_id: next.org_id })
    expect(await t.run(demoMetricsSnapshot)).toMatchObject({ totalCreated: 2, active: 2 })
  })

  it('keeps the full day from login and expires just the claimed workspace', async () => {
    await tick()
    const copy = await readyCopy()
    vi.advanceTimersByTime(3_600_000)
    const login = await visitor()
    vi.advanceTimersByTime(60_000)
    expect(await login.start()).toMatchObject({
      status: 'ready',
      orgId: copy.org_id,
      expiresAt: Date.parse('2026-09-17T23:30:00Z'),
    })
    const next = await readyCopy()
    await t.mutation(internal.internal.demoCleanup.purgePreparation, { demo_id: copy.id })
    vi.advanceTimersByTime(86_400_000 - 60_000 - 1)
    expect(await login.as.query(api.workspace.root, {})).toMatchObject({
      orgs: [{ id: copy.org_id }],
    })
    vi.advanceTimersByTime(1)
    await t.finishInProgressScheduledFunctions()
    expect(await login.session()).toBeNull()
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await login.receipt()).toBeNull()
    expect(await t.run((ctx) => ctx.db.query('organizations').unique())).toMatchObject({
      id: next.org_id,
    })
    expect(await t.run(demoMetricsSnapshot)).toMatchObject({ totalCreated: 1, active: 0 })
  })

  it('refreshes an unused copy at the UTC day boundary without a visitor', async () => {
    await tick()
    const unused = await readyCopy()
    vi.setSystemTime(new Date('2026-09-17T00:00:00Z'))
    await tick()
    const fresh = await readyCopy()
    expect(fresh.org_id).not.toBe(unused.org_id)
    expect(await t.run((ctx) => ctx.db.query('organizations').unique())).toMatchObject({
      id: fresh.org_id,
    })
    expect(await t.run(demoMetricsSnapshot)).toMatchObject({ totalCreated: 0, active: 0 })
  })

  it.each(['the previous UTC day', 'an older seed layout', 'a previous writer of the same data'])(
    'skips a copy from %s when a visitor arrives before the next refresh',
    async (stale) => {
      await tick()
      const old = await readyCopy()
      if (stale === 'the previous UTC day') vi.setSystemTime(new Date('2026-09-17T00:00:00Z'))
      else if (stale === 'a previous writer of the same data')
        await t.run((ctx) => ctx.db.patch(old._id, { layout: PUBLIC_DEMO_LAYOUT }))
      else await t.run((ctx) => ctx.db.patch(old._id, { layout: '27:0' }))

      const login = await visitor()
      expect(await login.start()).toMatchObject({
        status: 'unprovisioned',
        orgId: null,
        progress: { step: 1 },
      })
      const fallback = await login.receipt()
      await tick()
      const replacement = await readyCopy()
      expect(replacement.org_id).not.toBe(old.org_id)
      expect(await t.run((ctx) => byId(ctx, 'organizations', old.org_id))).toBeNull()
      expect(await login.start()).toMatchObject({ progress: { step: 2 } })
      expect((await login.receipt())?.org_id).toBe(fallback?.org_id)
      expect(await t.run(demoMetricsSnapshot)).toMatchObject({ totalCreated: 0, active: 0 })
    },
  )

  it('recovers interrupted cleanup of a partial copy after admission closes', async () => {
    await tick()
    expect(await preparation()).toMatchObject({ status: 'building' })
    vi.stubEnv('DEMO_ADMISSION_OPEN', 'false')
    await tick()
    expect(await preparation()).toMatchObject({ status: 'deleting' })
    await settleScheduled(t)
    vi.advanceTimersByTime(120_000)
    await t.mutation(internal.internal.demoCleanup.recover, {})
    await runDue()
    expect(await preparation()).toBeNull()
    expect(await t.run((ctx) => ctx.db.query('organizations').first())).toBeNull()
    expect(await t.run((ctx) => ctx.db.query('profiles').first())).toBeNull()
    expect(await t.run((ctx) => ctx.db.query('used_ids').first())).toBeNull()
  })
})
