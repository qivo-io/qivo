/* Isolated fixture boundaries: only the receipt-owned demo may be
 * rebuilt, and repeat seeding must preserve both manual work and real login
 * identities. The local Better Auth component is the deployed schema. These
 * tests exercise its actual adapter without paying for scrypt hashing. */
import { makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, vi } from 'vitest'
import { components } from '../_generated/api'
import type { Doc, Id, TableNames } from '../_generated/dataModel'
import authSchema from '../betterAuth/schema'
import { marketingId } from '../internal/marketingDemoData'
import schema from '../schema'
import { newT, settleScheduled, type T } from './helpers.setup'

declare class Blob {
  constructor(parts: unknown[], options?: { type?: string })
}

const SITE = 'https://preview.qivo.io'
export const ANCHOR = '2026-09-07'
export const NEXT_ANCHOR = '2026-11-02'
export const TARGET = { expected_site_url: SITE }
export const CREDENTIAL_SET = 'c1234567-89ab-4cde-8fab-0123456789ab'
export const OTHER_CREDENTIAL_SET = 'd1234567-89ab-4cde-8fab-0123456789ab'
export const HUMANS = ['nora', 'leo', 'aisha', 'emil', 'daniel', 'sofia', 'ben', 'ingrid'] as const
export const HASH = `${'a'.repeat(32)}:${'b'.repeat(128)}`
export const HASHES = Object.fromEntries(HUMANS.map((key) => [key, HASH]))
export const demoId = (key: string) => marketingId('northstar-labs', key)

type Inspection = {
  org_id: string
  state: 'absent' | 'empty' | 'seeding' | 'ready'
  anchor?: string
  version: number
  credential_set_id?: string
  people: { key: string; provisioned?: boolean }[]
  counts: { users: number; projects: number; subprojects: number; tasks: number; avatars: number }
}
// Explicit wire references let the suite run before local codegen is refreshed.
export const inspectRef = makeFunctionReference<'query', typeof TARGET, Inspection>(
  'internal/marketingDemo:inspect',
)
export const provisionRef = makeFunctionReference<
  'mutation',
  typeof TARGET & { password_hashes: Record<string, string>; credential_set_id: string },
  Inspection
>('internal/marketingDemo:provision')
export const applyRef = makeFunctionReference<
  'mutation',
  typeof TARGET & { anchor: string; mode: 'seed' | 'wipe' },
  Inspection & {
    wipe_done?: boolean
    seed_done?: boolean
    seed_step?: number
    seed_steps?: number
  }
>('internal/marketingDemo:apply')
export const restoreRef = makeFunctionReference<
  'mutation',
  typeof TARGET & { person: string; sample_avatar?: boolean },
  { profile_id: string }
>('internal/marketingDemo:restoreSeat')
export const avatarRef = makeFunctionReference<
  'mutation',
  typeof TARGET & { person: string; storage_id: Id<'_storage'> },
  null
>('internal/marketingDemo:adoptAvatar')

export const newAuthT = (options: Parameters<typeof newT>[0] = {}): T => {
  const t = newT(options)
  t.registerComponent('betterAuth', authSchema, import.meta.glob('../betterAuth/**/*.*s'))
  return t
}
export const provision = (t: T, credentialSet = CREDENTIAL_SET) =>
  t.mutation(provisionRef, {
    ...TARGET,
    password_hashes: HASHES,
    credential_set_id: credentialSet,
  })
export const apply = (t: T, mode: 'seed' | 'wipe', anchor = ANCHOR) =>
  t.mutation(applyRef, { ...TARGET, mode, anchor })
const checkReservedRef = makeFunctionReference<
  'query',
  typeof TARGET & { part: number },
  { parts: number }
>('internal/marketingDemo:checkReserved')
// The CLI's reserved-id check before a wipe, one read-only part a call.
export const checkReserved = async (t: T) => {
  let parts = 1
  for (let part = 0; part < parts; part++)
    parts = (await t.query(checkReservedRef, { ...TARGET, part })).parts
}
// The CLI's wipe: the check, then one bounded batch a call until done.
export const wipe = async (t: T, anchor = ANCHOR) => {
  await checkReserved(t)
  for (let step = 0; step < 100; step++) {
    const result = await apply(t, 'wipe', anchor)
    if (result.wipe_done !== false) return result
  }
  throw new Error('the wipe did not finish in 100 calls')
}
// The CLI's seed: one step a call, until the backend says it is done.
// The last step schedules the closed months' usage rows (usage.ts
// closeOrgMonth). They are settled here, so no snapshot sees them move.
export const seed = async (t: T, anchor = ANCHOR) => {
  for (let step = 0; step < 200; step++) {
    const result = await apply(t, 'seed', anchor)
    if (result.seed_done !== false) {
      await settleScheduled(t)
      return result
    }
  }
  throw new Error('the seed did not finish in 200 calls')
}
// The CLI's reset: a wipe and then a seed, each in its own transactions.
export const reset = async (t: T, anchor = ANCHOR) => {
  await wipe(t, anchor)
  return await seed(t, anchor)
}
/* The used_ids rows organization `orgId` holds (schema.ts). */
export const usedIds = (t: T, orgId: string) =>
  t.run((ctx) =>
    ctx.db
      .query('used_ids')
      .withIndex('by_org_kept', (q) => q.eq('org_id', orgId))
      .collect(),
  )
export const profiles = (t: T, orgId: string) =>
  t.run(async (ctx) =>
    ctx.db
      .query('profiles')
      .withIndex('by_org', (q) => q.eq('org_id', orgId))
      .collect(),
  )
export const componentRow = (t: T, model: 'user' | 'account', field: string, value: string) =>
  t.run(async (ctx) =>
    ctx.runQuery(components.betterAuth.adapter.findOne, {
      model,
      where: [{ field, value }],
    }),
  )
export const storeImage = (
  t: T,
  metadata?: { sha256: string; size: number },
): Promise<Id<'_storage'>> =>
  t.run(async (ctx) => {
    const sid = await ctx.storage.store(new Blob(['demo portrait']) as never)
    // convex-test omits the upload request's content type; emulate its metadata.
    await ctx.db.patch(sid as never, { contentType: 'image/jpeg', ...metadata } as never)
    return sid
  })

export async function seeded(t: T) {
  await provision(t)
  return await seed(t)
}

export async function fixtureSnapshot(t: T) {
  const data = await t.run(async (ctx) => ({
    tables: Object.fromEntries(
      await Promise.all(
        (Object.keys(schema.tables) as TableNames[]).map(async (table) => [
          table,
          await ctx.db.query(table).collect(),
        ]),
      ),
    ) as { [K in TableNames]: Doc<K>[] },
    storage: await ctx.db.system.query('_storage').collect(),
    scheduled: await ctx.db.system.query('_scheduled_functions').collect(),
  }))
  const auth = await Promise.all(
    HUMANS.map(async (key) => {
      const user = await componentRow(t, 'user', 'email', `${key}@demo.qivo.io`)
      const account = user ? await componentRow(t, 'account', 'userId', user._id) : null
      return { user, account }
    }),
  )
  return { ...data, auth }
}

beforeEach(() => {
  vi.stubEnv('SITE_URL', SITE)
  vi.stubEnv('QIVO_ENVIRONMENT', 'staging')
})
afterEach(() => vi.unstubAllEnvs())
