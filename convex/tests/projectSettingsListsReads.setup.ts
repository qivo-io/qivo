import { afterEach, expect, vi } from 'vitest'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { OWN_READS } from '../lib/access'
import { LIST_BATCH } from '../lib/limits'
import { NAMED_READ } from '../lib/namedPages'
import { PROJECT_NAV } from '../model/projectNavReads'
import { PROJECT_ADMIN, type SettingsListAnswer } from '../model/projectSettingsLists'
import type { T } from './helpers.setup'
import { measured, names, plantSubs, type Read } from './projectNavFixtures.setup'

export function setupSettingsLists() {
  /* Cursors are sealed with a key derived from BETTER_AUTH_SECRET
   * (lib/archiveCursorSeal.ts). */
  const g = globalThis as unknown as { process: { env: Record<string, string | undefined> } }
  g.process.env.BETTER_AUTH_SECRET ??= 'project-settings-lists-test-secret-not-a-deployment-key'

  const DEFAULT_READ = { ...NAMED_READ }
  const DEFAULT_OWN_READS = structuredClone(OWN_READS)
  const DEFAULT_NAV = structuredClone(PROJECT_NAV)
  const DEFAULT_ADMIN = structuredClone(PROJECT_ADMIN)
  afterEach(() => {
    Object.assign(NAMED_READ, DEFAULT_READ)
    Object.assign(OWN_READS, structuredClone(DEFAULT_OWN_READS))
    Object.assign(PROJECT_NAV, structuredClone(DEFAULT_NAV))
    Object.assign(PROJECT_ADMIN, structuredClone(DEFAULT_ADMIN))
    vi.useRealTimers()
  })
  return { DEFAULT_READ, DEFAULT_OWN_READS, DEFAULT_NAV, DEFAULT_ADMIN }
}

export type Batch<R> = Extract<SettingsListAnswer<R>, { state: 'ready' }>

export function batchOf<R>(answer: SettingsListAnswer<R>): Batch<R> {
  if (answer.state !== 'ready') throw new Error(`not a batch: ${JSON.stringify(answer)}`)
  return answer
}

export type Call = Read & { rows: number; stopped: boolean }

/** Every batch of `read` from `from` or the start, each measured and
 * answered whole, with the cursor each answered. `rounds` stops the walk
 * after that many batches; `next` is the cursor the walk stopped at, or
 * null once the list ended. */
export async function measuredWalk<R>(
  t: T,
  read: (ctx: QueryCtx, after?: string) => Promise<SettingsListAnswer<R>>,
  o: { from?: string; rounds?: number } = {},
): Promise<{ calls: Call[]; rows: R[]; cursors: string[]; next: string | null }> {
  const calls: Call[] = []
  const rows: R[] = []
  const cursors: string[] = []
  let after = o.from
  for (let round = 0; round < (o.rounds ?? 80); round++) {
    const { out, read: r } = await measured(t, (ctx) => read(ctx, after))
    const batch = batchOf(out)
    calls.push({ ...r, rows: batch.rows.length, stopped: batch.stopped })
    rows.push(...batch.rows)
    expect(batch.stopped).toBe(false)
    if (batch.next === null) return { calls, rows, cursors, next: null }
    cursors.push(batch.next)
    after = batch.next
  }
  if (o.rounds !== undefined && after !== undefined) return { calls, rows, cursors, next: after }
  throw new Error('the list did not end')
}

/** How many batches and rows there were, the first call, the one that
 * read the most ranges, and the most of any later call. */
export const summary = (calls: readonly Call[]) => {
  const most = (some: readonly Call[]) =>
    some.length === 0 ? null : some.reduce((a, b) => (b.ranges > a.ranges ? b : a))
  return {
    batches: calls.length,
    rows: calls.reduce((n, c) => n + c.rows, 0),
    first: calls[0],
    most: most(calls),
    laterMost: most(calls.slice(1)),
  }
}

/** A batch of `read` kept live to 100 rows from the start and one from
 * the first batch's end, each measured and answered whole. */
export async function keptLive<R>(
  t: T,
  read: (ctx: QueryCtx, a: { after?: string; through: string }) => Promise<SettingsListAnswer<R>>,
  cursors: readonly string[],
) {
  const out: Record<string, Read> = {}
  const [firstEnd, , , fourthEnd, fifthEnd] = cursors
  if (fourthEnd !== undefined) {
    const live = await measured(t, (ctx) => read(ctx, { through: fourthEnd }))
    expect(batchOf(live.out).rows).toHaveLength(4 * LIST_BATCH)
    expect(batchOf(live.out).stopped).toBe(false)
    out.through100 = live.read
  }
  if (fifthEnd !== undefined) {
    const later = await measured(t, (ctx) => read(ctx, { after: firstEnd, through: fifthEnd }))
    expect(batchOf(later.out).rows).toHaveLength(4 * LIST_BATCH)
    expect(batchOf(later.out).stopped).toBe(false)
    out.laterThrough100 = later.read
  }
  return out
}

/** Every call inside Convex's limits and inside NAMED_READ with the
 * archive collection's share. */
export const inside = (calls: readonly Read[]) => {
  for (const call of calls) {
    expect(call.ranges).toBeLessThan(NAMED_READ.ranges + PROJECT_ADMIN.collect.ranges)
    expect(call.ranges).toBeLessThan(4096)
    expect(call.documents).toBeLessThan(32_000)
  }
}

/** `total` sub-projects planted under `parents`, `per` under each in
 * turn, named after the parent with `word`. */
export async function spread(
  t: T,
  parents: readonly Doc<'projects'>[],
  total: number,
  word: string,
  extra: Partial<Doc<'projects'>> = {},
  per = 3,
) {
  const out: Doc<'projects'>[] = []
  for (const p of parents) {
    const left = total - out.length
    if (left <= 0) break
    out.push(...(await plantSubs(t, p, names(`${p.name} ${word} `, Math.min(per, left)), extra)))
  }
  return out
}
