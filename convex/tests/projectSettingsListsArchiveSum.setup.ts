import { describe, expect, it } from 'vitest'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { LIST_BATCH } from '../lib/limits'
import {
  type ArchivedProjectRow,
  settingsArchivedChildrenOf,
  settingsArchivedOf,
} from '../model/projectSettingsLists'
import { NOW, newT, withOrg } from './helpers.setup'
import { names, person, plantGrants, plantMetas, ready } from './projectNavFixtures.setup'
import {
  type Call,
  inside,
  keptLive,
  measuredWalk,
  setupSettingsLists,
  spread,
  summary,
} from './projectSettingsListsReads.setup'

/** The ordinary archive at its sum: Pia reaching 200 live top-level
 * projects, 300 archived top-level projects and 500 archived
 * sub-projects, 250 entries under live parents and 250 beneath archived
 * ones. With `inherited` she holds grants on all 500 top-level projects,
 * and reads the sub-projects through them; else grants on the
 * sub-projects themselves, whose 84 live and 84 archived parents she sees
 * only through them, and on the other top-level projects. */
async function archiveSum(inherited: boolean) {
  const t = newT({ transactionLimits: true })
  const f = await withOrg(t)
  const pia = await person(t, f.org.id, 'Pia')
  const live = await plantMetas(t, f.org.id, names('Live ', 198))
  const old = await plantMetas(t, f.org.id, names('Old ', 300), { archived_at: NOW })
  const gone = await spread(t, live, 250, 'gone', { archived_at: NOW })
  const parts = await spread(t, old, 250, 'part', { archived_at: NOW })
  if (inherited) await plantGrants(t, pia, [f.meta, f.hidden, ...live, ...old])
  else
    await plantGrants(t, pia, [
      f.meta,
      f.hidden,
      ...live.slice(84),
      ...old.slice(84),
      ...gone,
      ...parts,
    ])
  await ready(t, f)
  return { t, f, pia, old }
}

function memo<K, V>(cache: Map<K, Promise<V>>, key: K, make: () => Promise<V>): Promise<V> {
  let p = cache.get(key)
  if (p === undefined) {
    p = make()
    cache.set(key, p)
  }
  return p
}

/** The archive-sum fixture of each variant, seeded once and shared by the
 * cases below, which only read it. Each of Pia's reads at the sum costs
 * about half a second under convex-test, so one case walking every batch
 * and searching the archive passed vitest's default timeout on CI's
 * runner. The cases split the walk and the searches instead, and the
 * walk's first half is memoized too, so the case that walks the rest
 * continues from its cursor whether or not the first half's case ran. */
const sums = new Map<boolean, Promise<Awaited<ReturnType<typeof archiveSum>>>>()
const sumOf = (inherited: boolean) => memo(sums, inherited, () => archiveSum(inherited))
const HALF = 7
const archiveOf = (pia: Doc<'profiles'>) => (ctx: QueryCtx, after?: string) =>
  settingsArchivedOf(ctx, pia, { after })
const firstHalves = new Map<
  boolean,
  Promise<{
    sum: Awaited<ReturnType<typeof archiveSum>>
    walk: Awaited<ReturnType<typeof measuredWalk<ArchivedProjectRow>>>
  }>
>()
const firstHalfOf = (inherited: boolean) =>
  memo(firstHalves, inherited, async () => {
    const sum = await sumOf(inherited)
    return { sum, walk: await measuredWalk(sum.t, archiveOf(sum.pia), { rounds: HALF }) }
  })
const wholeWalks = new Map<
  boolean,
  Promise<{
    sum: Awaited<ReturnType<typeof archiveSum>>
    calls: Call[]
    rows: ArchivedProjectRow[]
    cursors: string[]
  }>
>()
const wholeWalkOf = (inherited: boolean) =>
  memo(wholeWalks, inherited, async () => {
    const { sum, walk } = await firstHalfOf(inherited)
    if (walk.next === null) throw new Error('the archive ended inside its first half')
    const rest = await measuredWalk(sum.t, archiveOf(sum.pia), { from: walk.next })
    return {
      sum,
      calls: [...walk.calls, ...rest.calls],
      rows: [...walk.rows, ...rest.rows],
      cursors: [...walk.cursors, ...rest.cursors],
    }
  })

export function registerArchiveSumTests(inherited: boolean) {
  setupSettingsLists()
  describe('reads at the design size', () => {
    const label = `person, archive sum, ${inherited ? 'inherited' : 'by grants'}`
    const sum = `a person’s archive at its sum, 200 live and 300 archived top-level projects and 500 archived sub-projects ${inherited ? 'inherited' : 'by grants on them'}`

    it(`walks the first ${HALF} batches of ${sum}`, async () => {
      const { walk } = await firstHalfOf(inherited)
      inside(walk.calls)
      expect(walk.rows).toHaveLength(HALF * LIST_BATCH)
      expect(walk.next).not.toBeNull()
    })

    it(`walks the rest of ${sum} from the carried cursor and finds every row once`, async () => {
      const whole = await wholeWalkOf(inherited)
      inside(whole.calls)
      expect(whole.rows).toHaveLength(550)
      expect(new Set(whole.rows.map((r) => r.id)).size).toBe(550)
      console.log(`settings lists, ${label}`, JSON.stringify({ archived: summary(whole.calls) }))
    })

    it(`keeps a batch of ${sum} live to 100 rows and searches it for none`, async () => {
      const whole = await wholeWalkOf(inherited)
      const { t, pia } = whole.sum
      const kept = await keptLive(t, (ctx, a) => settingsArchivedOf(ctx, pia, a), whole.cursors)
      const none = await measuredWalk(t, (ctx, after) =>
        settingsArchivedOf(ctx, pia, { search: 'zzz', after }),
      )
      inside(none.calls)
      console.log(
        `settings lists, ${label}, kept live and search for none`,
        JSON.stringify({ archivedKept: kept, archivedSearchNone: none.calls[0] }),
      )
    })

    it(`searches ${sum} for every part through every batch and reads one archived project’s chips`, async () => {
      const { t, pia, old } = await sumOf(inherited)
      const search = await measuredWalk(t, (ctx, after) =>
        settingsArchivedOf(ctx, pia, { search: 'part', after }),
      )
      inside(search.calls)
      expect(search.rows).toHaveLength(250)
      const chips = await measuredWalk(t, (ctx, after) =>
        settingsArchivedChildrenOf(ctx, pia, { project_id: old[0].id, after }),
      )
      expect(chips.rows).toHaveLength(3)
      console.log(
        `settings lists, ${label}, search of every part and chips`,
        JSON.stringify({ search: summary(search.calls), chips: chips.calls }),
      )
    })
  })
}
