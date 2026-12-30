/* Operator curation and recurring-calendar guarantees through registered
 * functions. Upload validation is covered by panoramaUploads.test.ts; these
 * fixtures model retained library images, including historical Commons files. */
import type { FunctionArgs, FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, components, internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import authSchema from '../betterAuth/schema'
import { LIMITS } from '../lib/limits'
import * as panoramaModule from '../panoramaImages'
import {
  as,
  expectRefusal,
  NOW,
  newT,
  plantIssue,
  reap,
  type T,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import { plantTicket } from './uploadTickets.setup'

declare class Blob {
  constructor(parts: unknown[], options?: { type?: string })
}

type Caller = ReturnType<T['withIdentity']>
const testContext = newT
const forDate = (t: T, date: string) =>
  t.run(async (ctx) => {
    const image = await panoramaModule.approvedImageForDate(ctx, date)
    return image ? panoramaModule.imageRow(ctx, image) : null
  })

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-06T12:00:00Z'))
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

async function operator(t: T, authId = uuid()) {
  const row = await t.run((ctx) =>
    ctx.db.insert('platform_admins', {
      auth_user_id: authId,
      note: 'panorama test operator',
      created_at: NOW,
    }),
  )
  return { asOp: t.withIdentity({ subject: authId }), authId, row }
}

async function setup() {
  const t = testContext()
  return { t, ...(await operator(t)) }
}

const storage = (t: T, contents = uuid(), mime = 'image/jpeg') =>
  t.run(async (ctx) => {
    const id = await ctx.storage.store(new Blob([contents]) as never)
    // convex-test omits the upload Content-Type; mirror the real POST metadata.
    await ctx.db.patch(id as never, { contentType: mime } as never)
    return id
  })
const exists = (t: T, id: Id<'_storage'>) =>
  t.run(async (ctx) => (await ctx.storage.get(id)) !== null)
const images = (t: T) => t.run((ctx) => ctx.db.query('panorama_images').collect())
const state = (t: T) => t.run((ctx) => ctx.db.query('panorama_library').unique())
const runs = (t: T) => t.run((ctx) => ctx.db.query('panorama_refills').collect())
const dates = (t: T) => t.run((ctx) => ctx.db.query('panorama_calendar').collect())
const jobs = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query('_scheduled_functions').collect()).filter(
      (job) => job.state.kind === 'pending',
    ),
  )
const audit = (t: T) => t.run((ctx) => ctx.db.query('platform_audit_log').collect())

const metadata = (source_id = uuid()) => ({
  source_id,
  source_url: `https://commons.wikimedia.org/wiki/File:${source_id}.jpg`,
  download_url: `https://upload.wikimedia.org/example/${source_id}.jpg`,
  title: 'Mountain lake',
  creator: 'Example photographer',
  license: 'CC0',
  license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
  attribution: 'Mountain lake · Example photographer · CC0',
  source_metadata: '{"review":"source metadata"}',
  width: 2400,
  height: 1600,
})

async function pending(t: T, contents = uuid(), source_id = uuid()) {
  const storage_id = await storage(t, contents)
  const image = await t.run(async (ctx) => {
    const file = await ctx.db.system.get(storage_id)
    if (!file) throw new Error('fixture file missing')
    const library = await panoramaModule.ensureState(ctx)
    const id = await ctx.db.insert('panorama_images', {
      ...metadata(source_id),
      id: uuid(),
      storage_id,
      sha256: file.sha256,
      byte_size: file.size,
      status: 'pending',
      imported_at: NOW,
    })
    await ctx.db.patch(library._id, { pending: library.pending + 1 })
    const row = await ctx.db.get(id)
    if (!row) throw new Error('fixture image missing')
    return row
  })
  return { image, storage_id }
}

const SURFACE: Record<string, { kind: 'query' | 'mutation'; args: Record<string, unknown> }> = {
  summary: { kind: 'query', args: {} },
  library: { kind: 'query', args: {} },
  calendar: { kind: 'query', args: {} },
  approve: { kind: 'mutation', args: { id: 'unknown' } },
  remove: { kind: 'mutation', args: { id: 'unknown' } },
  assignDate: { kind: 'mutation', args: { day: 'M12', image_id: null } },
  saveOverride: {
    kind: 'mutation',
    args: { start_date: '2026-09-01', end_date: '2026-09-02', image_id: 'unknown' },
  },
  removeOverride: {
    kind: 'mutation',
    args: { id: 'unknown', start_date: '2026-09-01', end_date: '2026-09-02', image_id: 'unknown' },
  },
  setDefaultImage: { kind: 'mutation', args: { image_id: null } },
}

describe('every public image-library function requires a current platform operator', () => {
  it('enumerates registered exports so a new public function cannot evade the refusal sweep', () => {
    const publicFunctions = Object.entries(panoramaModule).filter(([, value]) => {
      const fn = value as unknown as { isPublic?: boolean; exportArgs?: unknown }
      return typeof value === 'function' && typeof fn.exportArgs === 'function' && fn.isPublic
    })
    expect(publicFunctions.map(([name]) => name).sort()).toEqual(Object.keys(SURFACE).sort())
    for (const [name, value] of publicFunctions) {
      expect((value as unknown as { isQuery?: boolean }).isQuery ? 'query' : 'mutation').toBe(
        SURFACE[name].kind,
      )
    }
  })

  for (const [name, spec] of Object.entries(SURFACE)) {
    it(`${name} refuses anonymous, organization-admin and revoked-operator callers`, async () => {
      const t = testContext()
      const f = await withReadingAdmin(t)
      const op = await operator(t)
      await t.run((ctx) => ctx.db.delete(op.row))
      const ref = (api.panoramaImages as unknown as Record<string, unknown>)[name]
      const invoke = (caller: Caller) =>
        spec.kind === 'query'
          ? caller.query(
              ref as FunctionReference<'query', 'public', Record<string, unknown>>,
              spec.args,
            )
          : caller.mutation(
              ref as FunctionReference<'mutation', 'public', Record<string, unknown>>,
              spec.args,
            )
      await expectRefusal(invoke(t), 'forbidden', /not signed in/)
      await expectRefusal(invoke(as(t, f.admin)), 'forbidden', /not a Qivo IT administrator/)
      await expectRefusal(invoke(op.asOp), 'forbidden', /not a Qivo IT administrator/)
      expect(await images(t)).toEqual([])
      expect(await dates(t)).toEqual([])
      expect(await jobs(t)).toEqual([])
    })
  }
})

describe('manual library counters and retained import history', () => {
  it('creates a counters-only library without settings or scheduled imports', async () => {
    const { t, asOp } = await setup()
    expect(await asOp.query(api.panoramaImages.summary, {})).toEqual({
      pending: 0,
      approved: 0,
      removed: 0,
      total: 0,
    })
    await pending(t)
    const library = await state(t)
    expect(library).toMatchObject({ key: 'default', pending: 1, approved: 0, removed: 0 })
    for (const field of ['target', 'refill_batch_size', 'cursor', 'active_run_id', 'lease_until'])
      expect(library).not.toHaveProperty(field)
    expect(await runs(t)).toEqual([])
    expect(await jobs(t)).toEqual([])
  })

  it('ignores historical refill settings and preserves existing images, dates and run records', async () => {
    const { t, asOp } = await setup()
    const runId = uuid()
    await t.run(async (ctx) => {
      await ctx.db.insert('panorama_library', {
        key: 'default',
        pending: 0,
        approved: 0,
        removed: 0,
        target: 500,
        refill_batch_size: 100,
        cursor: { category: 1, continue: 'old-position' },
        active_run_id: runId,
        lease_until: Date.now() + 60_000,
      })
      await ctx.db.insert('panorama_refills', {
        id: runId,
        trigger: 'daily',
        status: 'completed',
        added: 100,
        skipped: 2,
        pages: 10,
        retries: 0,
        started_at: NOW,
        finished_at: NOW,
      })
    })
    const savedRun = await runs(t)
    const p = await pending(t)
    await asOp.mutation(api.panoramaImages.approve, { id: p.image.id })
    await asOp.mutation(api.panoramaImages.assignDate, { day: 'M12', image_id: p.image.id })
    expect(await asOp.query(api.panoramaImages.summary, {})).toEqual({
      pending: 0,
      approved: 1,
      removed: 0,
      total: 1,
    })
    expect(await forDate(t, '2026-12-25')).toMatchObject({
      id: p.image.id,
      source_id: p.image.source_id,
    })
    expect(await exists(t, p.storage_id)).toBe(true)
    expect(await runs(t)).toEqual(savedRun)
    expect(await jobs(t)).toEqual([])
    expect(await state(t)).toMatchObject({ active_run_id: runId, target: 500 })
  })
})

describe('review, explicit assignment and deletion', () => {
  it('keeps retained images pending and private to the operator until review and explicit assignment', async () => {
    const { t, asOp } = await setup()
    const { image } = await pending(t)
    const listing = await asOp.query(api.panoramaImages.library, { status: 'pending' })
    expect(listing.images).toHaveLength(1)
    expect(listing.images[0]).toMatchObject({
      id: image.id,
      status: 'pending',
      creator: image.creator,
    })
    for (const key of ['storage_id', 'download_url', 'source_metadata', 'reviewed_by']) {
      expect(listing.images[0]).not.toHaveProperty(key)
    }
    expect(listing.images[0].image_url).toEqual(expect.any(String))
    expect((await asOp.query(api.panoramaImages.calendar, {})).approved_images).toEqual([])
    await expectRefusal(
      asOp.mutation(api.panoramaImages.assignDate, { day: 'M12', image_id: image.id }),
      'rule',
      /approved image/,
    )
    await asOp.mutation(api.panoramaImages.approve, { id: image.id })
    await asOp.mutation(api.panoramaImages.approve, { id: image.id })
    expect(await asOp.query(api.panoramaImages.summary, {})).toMatchObject({
      pending: 0,
      approved: 1,
      total: 1,
    })
    expect(await dates(t)).toEqual([])
    expect(await forDate(t, '2026-12-25')).toBeNull()
    await asOp.mutation(api.panoramaImages.assignDate, { day: 'M12', image_id: image.id })
    expect(await forDate(t, '2026-12-25')).toMatchObject({
      id: image.id,
    })
    expect((await audit(t)).filter((row) => row.action === 'panorama_image_approved')).toHaveLength(
      1,
    )
  })

  it('replaces or clears one assigned month without changing other months', async () => {
    const { t, asOp } = await setup()
    const a = await pending(t)
    const b = await pending(t)
    for (const { image } of [a, b])
      await asOp.mutation(api.panoramaImages.approve, { id: image.id })
    for (const day of ['M02', 'M03'])
      await asOp.mutation(api.panoramaImages.assignDate, { day, image_id: a.image.id })
    await asOp.mutation(api.panoramaImages.assignDate, { day: 'M02', image_id: b.image.id })
    expect(await dates(t)).toHaveLength(2)
    expect(await forDate(t, '2028-02-29')).toMatchObject({
      id: b.image.id,
    })
    expect(await forDate(t, '2028-03-06')).toMatchObject({
      id: a.image.id,
    })
    await asOp.mutation(api.panoramaImages.assignDate, { day: 'M02', image_id: null })
    expect(await forDate(t, '2028-02-29')).toBeNull()
    expect(await dates(t)).toHaveLength(1)
  })

  it('removes bytes and every assignment atomically while retaining source/hash tombstones', async () => {
    const { t, asOp } = await setup()
    const contents = 'original photograph bytes'
    const p = await pending(t, contents)
    await asOp.mutation(api.panoramaImages.approve, { id: p.image.id })
    for (const day of ['M02', 'M03', 'M12'])
      await asOp.mutation(api.panoramaImages.assignDate, { day, image_id: p.image.id })
    await asOp.mutation(api.panoramaImages.remove, {
      id: p.image.id,
      note: '  Unsuitable landmark  ',
    })
    await asOp.mutation(api.panoramaImages.remove, { id: p.image.id })
    expect(await exists(t, p.storage_id)).toBe(false)
    expect(await dates(t)).toEqual([])
    const [removed] = await images(t)
    expect(removed).toMatchObject({
      status: 'removed',
      sha256: p.image.sha256,
      source_id: p.image.source_id,
      review_note: 'Unsuitable landmark',
    })
    expect(removed.storage_id).toBeUndefined()
    expect(await asOp.query(api.panoramaImages.summary, {})).toMatchObject({
      pending: 0,
      approved: 0,
      removed: 1,
      total: 0,
    })
    expect((await asOp.query(api.panoramaImages.calendar, {})).approved_images).toEqual([])
    await expectRefusal(
      asOp.mutation(api.panoramaImages.approve, { id: p.image.id }),
      'rule',
      /pending/,
    )
    expect(await images(t)).toHaveLength(1)
    const events = (await audit(t)).filter((row) => row.action === 'panorama_image_removed')
    expect(events).toHaveLength(1)
    expect(events[0].detail).toMatchObject({ cleared_dates: ['M02', 'M03', 'M12'] })
  })

  it('also removes pending images and refuses missing files, ids and overlong notes without changing counts', async () => {
    const { t, asOp } = await setup()
    const p = await pending(t)
    await expectRefusal(
      asOp.mutation(api.panoramaImages.remove, { id: p.image.id, note: 'x'.repeat(501) }),
      'rule',
      new RegExp(`^${LIMITS.imageRemoveNote.refusal}$`),
    )
    await t.run((ctx) => ctx.storage.delete(p.storage_id))
    await expectRefusal(
      asOp.mutation(api.panoramaImages.approve, { id: p.image.id }),
      'rule',
      /available file/,
    )
    await expectRefusal(asOp.mutation(api.panoramaImages.approve, { id: 'missing' }), 'not_found')
    await expectRefusal(asOp.mutation(api.panoramaImages.remove, { id: 'missing' }), 'not_found')
    await asOp.mutation(api.panoramaImages.remove, { id: p.image.id })
    expect(await asOp.query(api.panoramaImages.summary, {})).toMatchObject({
      pending: 0,
      approved: 0,
      removed: 1,
    })
  })
})

describe('monthly assignments', () => {
  it('lists twelve recurring months with UTC month boundaries even in a leap year', async () => {
    const { t, asOp } = await setup()
    const { image } = await pending(t)
    await asOp.mutation(api.panoramaImages.approve, { id: image.id })
    await asOp.mutation(api.panoramaImages.assignDate, { day: 'M02', image_id: image.id })
    const calendar = await asOp.query(api.panoramaImages.calendar, { monthly: true })
    expect(calendar.slots.map(({ day }) => day)).toEqual([
      'M01',
      'M02',
      'M03',
      'M04',
      'M05',
      'M06',
      'M07',
      'M08',
      'M09',
      'M10',
      'M11',
      'M12',
    ])
    expect(calendar.slots[1].image?.id).toBe(image.id)
    for (const date of ['2026-02-01', '2026-02-28', '2028-02-29'])
      expect((await forDate(t, date))?.id).toBe(image.id)
    for (const date of ['2026-01-31', '2028-03-01']) expect(await forDate(t, date)).toBeNull()
  })

  it('keeps weekly and daily rows inactive and intact until their photo is removed', async () => {
    const { t, asOp } = await setup()
    const older = await pending(t)
    const newer = await pending(t)
    for (const { image } of [older, newer])
      await asOp.mutation(api.panoramaImages.approve, { id: image.id })
    await t.run(async (ctx) => {
      for (const [day, image_id] of [
        ['12-25', older.image.id],
        ['W52', newer.image.id],
      ])
        await ctx.db.insert('panorama_calendar', {
          day,
          image_id,
          updated_at: NOW,
          updated_by: 'legacy',
        })
    })
    const legacy = await dates(t)
    const calendar = await asOp.query(api.panoramaImages.calendar, { monthly: true })
    expect(calendar.slots.map((slot) => slot.image)).toEqual(Array(12).fill(null))
    expect(await forDate(t, '2026-12-25')).toBeNull()
    await asOp.mutation(api.panoramaImages.assignDate, { day: 'M12', image_id: newer.image.id })
    expect((await forDate(t, '2026-12-25'))?.id).toBe(newer.image.id)
    expect((await asOp.query(api.panoramaImages.calendar, {})).slots).toEqual([])
    await asOp.mutation(api.panoramaImages.assignDate, { day: 'M12', image_id: null })
    expect(await dates(t)).toEqual(legacy)
    expect(await forDate(t, '2026-12-25')).toBeNull()
    await asOp.mutation(api.panoramaImages.remove, { id: newer.image.id })
    expect(await dates(t)).toEqual([legacy[0]])
    expect(await forDate(t, '2026-12-25')).toBeNull()
  })

  it.each(['M00', 'M13', 'M1', 'm01', 'W01', '12-25', '2026-01-01'])(
    'rejects invalid or obsolete direct assignment key %s',
    async (day) => {
      const { t, asOp } = await setup()
      await expectRefusal(
        asOp.mutation(api.panoramaImages.assignDate, { day, image_id: null }),
        'bad_request',
      )
      expect(await dates(t)).toEqual([])
    },
  )

  it.each([
    '2027-02-29',
    '2028-02-30',
    '2028-04-31',
    '2028-13-01',
    '2028-00-01',
    '2028-1-01',
    '2028-01-01T00:00:00Z',
    '',
  ])('rejects invalid date %s', async (date) => {
    await expectRefusal(forDate(testContext(), date), 'bad_request')
  })
})

describe('special occasions', () => {
  type Override = FunctionArgs<typeof api.panoramaImages.removeOverride>
  function original({ id, start_date, end_date, image_id }: Override) {
    return { id, start_date, end_date, image_id }
  }

  async function schedule() {
    const { t, asOp, authId } = await setup()
    const occasion = await pending(t)
    await asOp.mutation(api.panoramaImages.approve, { id: occasion.image.id })
    const save = (
      start_date: string,
      end_date: string,
      entry?: Override,
      image_id = occasion.image.id,
    ) =>
      asOp.mutation(api.panoramaImages.saveOverride, {
        expected: entry && original(entry),
        start_date,
        end_date,
        image_id,
      })
    const remove = (entry: Override) =>
      asOp.mutation(api.panoramaImages.removeOverride, original(entry))
    const list = async () =>
      (await asOp.query(api.panoramaImages.calendar, { monthly: true })).overrides
    return { t, asOp, authId, occasion, save, remove, list }
  }

  it('overrides both endpoints across New Year then resumes the month or default', async () => {
    const { t, asOp, occasion, save } = await schedule()
    const month = await pending(t)
    const fallback = await pending(t)
    for (const { image } of [month, fallback])
      await asOp.mutation(api.panoramaImages.approve, { id: image.id })
    await asOp.mutation(api.panoramaImages.assignDate, { day: 'M12', image_id: month.image.id })
    await asOp.mutation(api.panoramaImages.setDefaultImage, { image_id: fallback.image.id })
    await save('2026-12-30', '2027-01-01')
    for (const date of ['2026-12-30', '2026-12-31', '2027-01-01'])
      expect((await forDate(t, date))?.id).toBe(occasion.image.id)
    expect((await forDate(t, '2026-12-29'))?.id).toBe(month.image.id)
    expect((await forDate(t, '2027-01-02'))?.id).toBe(fallback.image.id)
    expect((await forDate(t, '2027-12-31'))?.id).toBe(month.image.id)
    await t.run((ctx) => ctx.storage.delete(occasion.storage_id))
    expect((await forDate(t, '2026-12-30'))?.id).toBe(month.image.id)
    expect((await forDate(t, '2027-01-01'))?.id).toBe(fallback.image.id)
  })

  it('lists past and adjacent occasions in order and audits edits and removal', async () => {
    const { t, asOp, authId, occasion, save, remove, list } = await schedule()
    const other = await pending(t)
    await asOp.mutation(api.panoramaImages.approve, { id: other.image.id })
    await save('2028-03-01', '2028-03-03')
    await save('2028-02-29', '2028-02-29')
    await save('2025-01-01', '2025-01-02')
    const rows = await list()
    expect(rows.map((row) => row.start_date)).toEqual(['2025-01-01', '2028-02-29', '2028-03-01'])
    const { id } = rows[1]
    expect(rows[1]).toMatchObject({
      id: expect.any(String),
      end_date: '2028-02-29',
      image_id: occasion.image.id,
      image: { id: occasion.image.id, image_url: expect.any(String) },
    })
    expect((await forDate(t, '2028-02-29'))?.id).toBe(occasion.image.id)
    await save('2028-02-28', '2028-02-29', rows[1], other.image.id)
    expect((await forDate(t, '2028-02-28'))?.id).toBe(other.image.id)
    const edited = (await list())[1]
    await remove(edited)
    expect(await forDate(t, '2028-02-29')).toBeNull()
    expect(await list()).toEqual([rows[0], rows[2]])
    await expectRefusal(save('2028-02-28', '2028-02-29', edited), 'not_found')
    await expectRefusal(remove(edited), 'not_found')
    const events = (await audit(t)).filter((row) => row.detail.override_id === id)
    expect(events.map((row) => [row.actor_auth_id, row.action, row.detail.image_id])).toEqual([
      [authId, 'panorama_override_saved', occasion.image.id],
      [authId, 'panorama_override_saved', other.image.id],
      [authId, 'panorama_override_removed', other.image.id],
    ])
    await asOp.mutation(api.panoramaImages.remove, { id: occasion.image.id })
    expect(await list()).toEqual([])
  })

  it.each(['edit', 'removal'])('refuses a stale %s after any override change', async (action) => {
    const { t, asOp, occasion, save, remove, list } = await schedule()
    const other = await pending(t)
    await asOp.mutation(api.panoramaImages.approve, { id: other.image.id })
    await save('2026-09-01', '2026-09-03')
    for (const [start, end, image] of [
      ['2026-09-02', '2026-09-03', occasion.image.id],
      ['2026-09-02', '2026-09-04', occasion.image.id],
      ['2026-09-02', '2026-09-04', other.image.id],
    ]) {
      const [opened] = await list()
      await save(start, end, opened, image)
      const stale = action === 'edit' ? save('2026-09-10', '2026-09-11', opened) : remove(opened)
      await expectRefusal(stale, 'conflict', /override changed.*review/i)
      expect(await list()).toMatchObject([
        { id: opened.id, start_date: start, end_date: end, image_id: image },
      ])
    }
  })

  it('refuses overlaps on either side, containment and edits without changing existing dates', async () => {
    const { save, list } = await schedule()
    await save('2026-09-10', '2026-09-12')
    await save('2026-09-13', '2026-09-14')
    const rows = await list()
    for (const [start, end] of [
      ['2026-09-09', '2026-09-10'],
      ['2026-09-14', '2026-09-15'],
      ['2026-09-11', '2026-09-11'],
      ['2026-09-09', '2026-09-15'],
    ]) {
      const refusal = await expectRefusal(save(start, end), 'rule', /overlap/)
      expect(refusal.data.reason).toBe('override_overlap')
    }
    await expectRefusal(save('2026-09-12', '2026-09-14', rows[1]), 'rule', /overlap/)
    await expectRefusal(save('2026-09-10', '2026-09-13', rows[0]), 'rule', /overlap/)
    expect(await list()).toEqual(rows)
  })

  it('refuses invalid dates and an end before the start', async () => {
    const { save, list } = await schedule()
    await expectRefusal(save('2027-02-29', '2027-03-01'), 'bad_request')
    await expectRefusal(save('2027-01-01', '2027-04-31'), 'bad_request')
    await expectRefusal(save('2027-02-02', '2027-02-01'), 'bad_request')
    expect(await list()).toEqual([])
  })

  it('refuses missing, pending, removed and unavailable photos when editing an occasion', async () => {
    const { t, asOp, save, list } = await schedule()
    await save('2026-09-01', '2026-09-02')
    const [existing] = await list()
    const unreviewed = await pending(t)
    const removed = await pending(t)
    const unavailable = await pending(t)
    await asOp.mutation(api.panoramaImages.remove, { id: removed.image.id })
    await asOp.mutation(api.panoramaImages.approve, { id: unavailable.image.id })
    await t.run((ctx) => ctx.storage.delete(unavailable.storage_id))
    for (const id of [uuid(), unreviewed.image.id, removed.image.id, unavailable.image.id])
      await expectRefusal(save('2026-09-01', '2026-09-02', existing, id), 'rule', /approved image/)
    expect(await list()).toEqual([existing])
  })
})

describe('approved default Canvas background', () => {
  it('uses the configured default for unassigned months while preserving February including leap day', async () => {
    const { t, asOp } = await setup()
    const fallback = await pending(t)
    const scheduled = await pending(t)
    for (const { image } of [fallback, scheduled])
      await asOp.mutation(api.panoramaImages.approve, { id: image.id })
    expect(await asOp.query(api.panoramaImages.calendar, {})).toMatchObject({
      default_image_id: null,
      default_image: null,
    })
    await asOp.mutation(api.panoramaImages.assignDate, {
      day: 'M02',
      image_id: scheduled.image.id,
    })
    await asOp.mutation(api.panoramaImages.setDefaultImage, { image_id: fallback.image.id })
    expect(await asOp.query(api.panoramaImages.calendar, {})).toMatchObject({
      default_image_id: fallback.image.id,
      default_image: { id: fallback.image.id, image_url: expect.any(String) },
    })
    for (const date of ['2026-12-25', '2028-03-06'])
      expect(await forDate(t, date)).toMatchObject({
        id: fallback.image.id,
      })
    for (const date of ['2026-02-28', '2028-02-29'])
      expect(await forDate(t, date)).toMatchObject({
        id: scheduled.image.id,
      })
    expect(await dates(t)).toHaveLength(1)

    // A disappeared scheduled file uses the same fallback as an empty date.
    await t.run((ctx) => ctx.storage.delete(scheduled.storage_id))
    expect(await forDate(t, '2028-02-29')).toMatchObject({
      id: fallback.image.id,
    })
    await asOp.mutation(api.panoramaImages.setDefaultImage, { image_id: null })
    expect(await state(t)).not.toHaveProperty('default_image_id')
    expect(await forDate(t, '2026-12-25')).toBeNull()
    expect(await dates(t)).toHaveLength(1)
    const events = (await audit(t)).filter((row) => row.action === 'panorama_default_image_set')
    expect(events.map((row) => row.detail)).toEqual([
      { image_id: fallback.image.id, previous_image_id: null },
      { image_id: null, previous_image_id: fallback.image.id },
    ])
  })

  it('refuses pending, removed, missing and unavailable images without replacing the current default', async () => {
    const { t, asOp } = await setup()
    const fallback = await pending(t)
    const unreviewed = await pending(t)
    const removed = await pending(t)
    const unavailable = await pending(t)
    for (const { image } of [fallback, unavailable])
      await asOp.mutation(api.panoramaImages.approve, { id: image.id })
    await asOp.mutation(api.panoramaImages.setDefaultImage, { image_id: fallback.image.id })
    await asOp.mutation(api.panoramaImages.remove, { id: removed.image.id })
    await t.run((ctx) => ctx.storage.delete(unavailable.storage_id))
    for (const image_id of [unreviewed.image.id, removed.image.id, unavailable.image.id, uuid()])
      await expectRefusal(
        asOp.mutation(api.panoramaImages.setDefaultImage, { image_id }),
        'rule',
        /approved image with an available file/,
      )
    expect(await state(t)).toMatchObject({ default_image_id: fallback.image.id })
  })

  it('clears the default and its bytes on removal, while keeping another default when removing a date image', async () => {
    const { t, asOp } = await setup()
    const fallback = await pending(t)
    const scheduled = await pending(t)
    for (const { image } of [fallback, scheduled])
      await asOp.mutation(api.panoramaImages.approve, { id: image.id })
    await asOp.mutation(api.panoramaImages.setDefaultImage, { image_id: fallback.image.id })
    await asOp.mutation(api.panoramaImages.assignDate, {
      day: 'M12',
      image_id: scheduled.image.id,
    })
    await asOp.mutation(api.panoramaImages.remove, { id: scheduled.image.id })
    expect(await forDate(t, '2026-12-25')).toMatchObject({
      id: fallback.image.id,
    })
    await asOp.mutation(api.panoramaImages.remove, { id: fallback.image.id })
    expect(await exists(t, fallback.storage_id)).toBe(false)
    expect(await state(t)).not.toHaveProperty('default_image_id')
    expect(await forDate(t, '2026-12-25')).toBeNull()
    expect(await asOp.query(api.panoramaImages.calendar, {})).toMatchObject({
      default_image_id: null,
      default_image: null,
    })
    const removals = (await audit(t)).filter((row) => row.action === 'panorama_image_removed')
    expect(removals.map((row) => row.detail.cleared_default)).toEqual([false, true])
  })

  it.each(['pending', 'removed', 'missing_file'] as const)(
    'does not serve a stale default that became %s',
    async (condition) => {
      const { t, asOp } = await setup()
      const fallback = await pending(t)
      await asOp.mutation(api.panoramaImages.approve, { id: fallback.image.id })
      await asOp.mutation(api.panoramaImages.setDefaultImage, { image_id: fallback.image.id })
      await t.run(async (ctx) => {
        if (condition === 'missing_file') await ctx.storage.delete(fallback.storage_id)
        else await ctx.db.patch(fallback.image._id, { status: condition })
      })
      expect(await forDate(t, '2026-12-25')).toBeNull()
      expect((await asOp.query(api.panoramaImages.calendar, {})).default_image).toBeNull()
    },
  )
})

describe('identifiable audit actors', () => {
  it.each([true, false])(
    'records the real operator email when available (%s), otherwise their auth id',
    async (withEmail) => {
      const t = testContext()
      let authId = uuid()
      const email = 'image-reviewer@platform.test'
      if (withEmail) {
        t.registerComponent('betterAuth', authSchema, import.meta.glob('../betterAuth/**/*.ts'))
        const user = await t.mutation(components.betterAuth.adapter.create, {
          input: {
            model: 'user',
            data: {
              name: 'Image reviewer',
              email,
              emailVerified: true,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            },
          },
        })
        authId = user._id as string
      }
      const { asOp } = await operator(t, authId)
      const p = await pending(t)
      await asOp.mutation(api.panoramaImages.approve, { id: p.image.id })
      await asOp.mutation(api.panoramaImages.assignDate, { day: 'M12', image_id: p.image.id })
      await asOp.mutation(api.panoramaImages.remove, { id: p.image.id })
      const events = (await audit(t)).filter((row) => row.action.startsWith('panorama_'))
      expect(events.map((row) => row.action)).toEqual([
        'panorama_image_approved',
        'panorama_date_assigned',
        'panorama_image_removed',
      ])
      for (const event of events)
        expect(event).toMatchObject({
          actor_auth_id: authId,
          actor_email: withEmail ? email : authId,
        })
    },
  )
})

describe('storage ownership', () => {
  it('prevents attachment/avatar adoption of a library image and preserves existing bytes', async () => {
    const t = testContext()
    const f = await withReadingAdmin(t)
    const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const user = as(t, f.admin)
    const p = await pending(t)
    // with a ticket of the caller holding the file, so the attach reaches the fence
    const attach = async (storage_id: Id<'_storage'>) => {
      await plantTicket(t, { profile: f.admin, issue, storageId: storage_id })
      return await user.mutation(api.files.attach, {
        org_id: f.org.id,
        id: uuid(),
        issue_id: issue.id,
        storage_id,
        name: 'photo.jpg',
        mime: 'image/jpeg',
        inline: false,
      })
    }
    await expectRefusal(attach(p.storage_id), 'bad_request', /already attached/)
    await expectRefusal(
      user.mutation(api.files.setAvatar, { profile_id: f.admin.id, storage_id: p.storage_id }),
      'bad_request',
      /already in use/,
    )
    expect(await exists(t, p.storage_id)).toBe(true)
    expect(await images(t)).toHaveLength(1)
  })

  it('orphan cleanup keeps pending and approved backgrounds while removing old unreferenced bytes', async () => {
    const { t, asOp } = await setup()
    const a = await pending(t)
    const b = await pending(t)
    await asOp.mutation(api.panoramaImages.approve, { id: b.image.id })
    const orphan = await storage(t)
    vi.setSystemTime(Date.now() + 61 * 60_000)
    const fresh = await storage(t)
    expect(await reap(t)).toEqual({
      deleted: 1,
      held: 0,
      kept: 3,
      tickets: 0,
      accounts: 0,
      skipped: 0,
    })
    expect(await exists(t, orphan)).toBe(false)
    for (const id of [a.storage_id, b.storage_id, fresh]) expect(await exists(t, id)).toBe(true)
  })

  it('discard after an ambiguous upload response preserves every referenced file and is safe to repeat', async () => {
    const t = testContext()
    const f = await withReadingAdmin(t)
    const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
    const p = await pending(t)
    const attached = await storage(t)
    const avatar = await storage(t)
    const loose = await storage(t)
    await plantTicket(t, { profile: f.admin, issue, storageId: attached })
    await as(t, f.admin).mutation(api.files.attach, {
      org_id: f.org.id,
      id: uuid(),
      issue_id: issue.id,
      storage_id: attached,
      name: 'existing.jpg',
      mime: 'image/jpeg',
      inline: false,
    })
    await as(t, f.admin).mutation(api.files.setAvatar, {
      profile_id: f.admin.id,
      storage_id: avatar,
    })
    for (const storage_id of [p.storage_id, attached, avatar, loose]) {
      await t.mutation(internal.panoramaImages.discardImport, { storage_id })
    }
    for (const id of [p.storage_id, attached, avatar]) expect(await exists(t, id)).toBe(true)
    expect(await exists(t, loose)).toBe(false)
    await t.mutation(internal.panoramaImages.discardImport, { storage_id: loose })
    expect(await images(t)).toHaveLength(1)
  })
})
