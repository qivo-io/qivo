/* Operator-only curation. No ordinary client receives pending images, and no
 * upload or approval assigns dates. Personal Canvas appearance reads only the
 * explicit approved calendar or default image. Files live in Convex storage. */
import { ConvexError, type Infer, v } from 'convex/values'
import { components } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { internalMutation } from './_generated/server'
import { storageIdInUse } from './files'
import {
  badRequest,
  conflict,
  notFound,
  platformMutation,
  platformQuery,
  type Refusal,
  rule,
} from './lib/functions'
import { limitedText } from './lib/limitRules'
import { LIMITS } from './lib/limits'
import { calendarMonthForDate, vPanoramaStatus } from './lib/panorama'
import { calendarMonthForKey, calendarMonths, isCalendarDate } from './lib/panoramaMonths'
import { audit } from './model/admin'
import { eraseFile } from './model/fileHolds'

const stateFor = (ctx: QueryCtx) =>
  ctx.db
    .query('panorama_library')
    .withIndex('by_key', (q) => q.eq('key', 'default'))
    .unique()
export const imageFor = (ctx: QueryCtx, id: string) =>
  ctx.db
    .query('panorama_images')
    .withIndex('by_uuid', (q) => q.eq('id', id))
    .unique()

async function availableApprovedImage(ctx: QueryCtx, id: string | undefined) {
  const image = id ? await imageFor(ctx, id) : null
  return image?.status === 'approved' &&
    image.storage_id &&
    (await ctx.db.system.get(image.storage_id))
    ? image
    : null
}

export async function operatorEmail(ctx: MutationCtx, authUserId: string): Promise<string> {
  try {
    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'user',
      where: [{ field: '_id', value: authUserId }],
    })) as { email?: string } | null
    return user?.email || authUserId
  } catch {
    return authUserId
  }
}

export async function ensureState(ctx: MutationCtx): Promise<Doc<'panorama_library'>> {
  const existing = await stateFor(ctx)
  if (existing) return existing
  const id = await ctx.db.insert('panorama_library', {
    key: 'default',
    pending: 0,
    approved: 0,
    removed: 0,
  })
  const row = await ctx.db.get(id)
  if (!row) throw new Error('image library creation failed')
  return row
}

export async function imageRow(ctx: QueryCtx, image: Doc<'panorama_images'>) {
  const {
    _id,
    _creationTime,
    source_metadata,
    storage_id,
    preview_storage_id,
    download_url,
    reviewed_by,
    ...row
  } = image
  const preview = preview_storage_id ? await ctx.db.system.get(preview_storage_id) : null
  return {
    ...row,
    image_url: storage_id ? await ctx.storage.getUrl(storage_id) : null,
    preview_url: preview_storage_id ? await ctx.storage.getUrl(preview_storage_id) : null,
    preview_byte_size: preview?.size ?? null,
  }
}

export const summary = platformQuery({
  args: {},
  handler: async (ctx) => {
    const state = await stateFor(ctx)
    return {
      pending: state?.pending ?? 0,
      approved: state?.approved ?? 0,
      removed: state?.removed ?? 0,
      total: (state?.pending ?? 0) + (state?.approved ?? 0),
    }
  },
})

export const library = platformQuery({
  args: {
    status: v.optional(vPanoramaStatus),
    cursor: v.optional(v.string()),
    agent_review: v.optional(
      v.union(v.literal('unreviewed'), v.literal('approved'), v.literal('declined')),
    ),
  },
  handler: async (ctx, { status, cursor, agent_review }) => {
    let query = status
      ? ctx.db.query('panorama_images').withIndex('by_status', (q) => q.eq('status', status))
      : ctx.db.query('panorama_images')
    if (agent_review) {
      const decision = agent_review === 'unreviewed' ? undefined : agent_review
      query = status
        ? ctx.db
            .query('panorama_images')
            .withIndex('by_status_agent_review', (q) =>
              q.eq('status', status).eq('agent_review', decision),
            )
        : query.filter((q) => q.eq(q.field('agent_review'), decision))
    }
    // New arrivals must not move the photo an operator is currently reviewing.
    const page = await query.order('asc').paginate({ cursor: cursor ?? null, numItems: 24 })
    return {
      images: await Promise.all(page.page.map((row) => imageRow(ctx, row))),
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
    }
  },
})

export const approve = platformMutation({
  args: { id: v.string(), expected_agent_review_id: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { id, expected_agent_review_id }) => {
    const image = await imageFor(ctx, id)
    if (!image) throw notFound('image not found')
    if (image.status === 'approved') return
    if ((image.agent_review_id ?? null) !== (expected_agent_review_id ?? null)) {
      throw conflict(
        'the agent precheck changed; review the latest decision before approving',
        'agent_review_changed',
      )
    }
    if (
      image.status !== 'pending' ||
      !image.storage_id ||
      !(await ctx.db.system.get(image.storage_id))
    ) {
      throw rule('only a pending image with an available file can be approved')
    }
    const state = await ensureState(ctx)
    await ctx.db.patch(image._id, {
      status: 'approved',
      reviewed_at: new Date().toISOString(),
      reviewed_by: ctx.authUserId,
    })
    await ctx.db.patch(state._id, { pending: state.pending - 1, approved: state.approved + 1 })
    await audit(ctx, {
      actor_auth_id: ctx.authUserId,
      actor_email: await operatorEmail(ctx, ctx.authUserId),
      action: 'panorama_image_approved',
      detail: { image_id: id, title: image.title },
    })
  },
})

export const remove = platformMutation({
  args: { id: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, { id, note }) => {
    const reason = limitedText(LIMITS.imageRemoveNote, note ?? '')
    const image = await imageFor(ctx, id)
    if (!image) throw notFound('image not found')
    if (image.status === 'removed') return
    const dates = await ctx.db
      .query('panorama_calendar')
      .withIndex('by_image', (q) => q.eq('image_id', id))
      .collect()
    const overrides = await ctx.db
      .query('panorama_overrides')
      .withIndex('by_image', (q) => q.eq('image_id', id))
      .collect()
    for (const date of dates) await ctx.db.delete(date._id)
    for (const override of overrides) await ctx.db.delete(override._id)
    // A removed library image is erased at once, never held
    // (model/fileHolds.ts). Its storage URLs are permanent and need no sign
    // in, and removal can be a takedown, so a hold would keep the photo
    // public for a week. A restore without files then finds the image
    // unavailable (availableApprovedImage), and the operator imports it again.
    if (image.storage_id) await eraseFile(ctx, image.storage_id)
    if (image.preview_storage_id) await eraseFile(ctx, image.preview_storage_id)
    await ctx.db.patch(image._id, {
      status: 'removed',
      storage_id: undefined,
      preview_storage_id: undefined,
      preview_version: undefined,
      reviewed_at: new Date().toISOString(),
      reviewed_by: ctx.authUserId,
      review_note: reason || undefined,
    })
    const state = await ensureState(ctx)
    await ctx.db.patch(state._id, {
      [image.status]: state[image.status] - 1,
      removed: state.removed + 1,
      ...(state.default_image_id === id ? { default_image_id: undefined } : {}),
    })
    await audit(ctx, {
      actor_auth_id: ctx.authUserId,
      actor_email: await operatorEmail(ctx, ctx.authUserId),
      action: 'panorama_image_removed',
      detail: {
        image_id: id,
        title: image.title,
        cleared_dates: dates.map((d) => d.day),
        cleared_overrides: overrides.map((row) => row._id),
        cleared_default: state.default_image_id === id,
        note: reason,
      },
    })
  },
})

export function assignmentForMonth(ctx: QueryCtx, key: string) {
  const day = calendarMonthForKey(key)
  return ctx.db
    .query('panorama_calendar')
    .withIndex('by_day', (q) => q.eq('day', day))
    .unique()
}

export async function writeCalendarMonth(
  ctx: MutationCtx,
  key: string,
  imageId: string | null,
  authUserId: string,
) {
  const day = calendarMonthForKey(key)
  const existing = await assignmentForMonth(ctx, day)
  if (imageId === null) {
    if (existing) await ctx.db.delete(existing._id)
  } else {
    const row = {
      day,
      image_id: imageId,
      updated_at: new Date().toISOString(),
      updated_by: authUserId,
    }
    if (existing) await ctx.db.patch(existing._id, row)
    else await ctx.db.insert('panorama_calendar', row)
  }
  return existing?.image_id ?? null
}

export const calendar = platformQuery({
  args: { monthly: v.optional(v.boolean()) },
  handler: async (ctx, { monthly }) => {
    const approved = await ctx.db
      .query('panorama_images')
      .withIndex('by_status', (q) => q.eq('status', 'approved'))
      .collect()
    const images = await Promise.all(approved.map((row) => imageRow(ctx, row)))
    images.sort((a, b) => a.title.localeCompare(b.title))
    const byId = new Map(images.map((row) => [row.id, row]))
    const months = monthly ? calendarMonths() : []
    const slots = await Promise.all(
      months.map(async (day) => {
        const assignment = await assignmentForMonth(ctx, day)
        return { day, image: byId.get(assignment?.image_id ?? '') ?? null }
      }),
    )
    const overrides = monthly
      ? await ctx.db.query('panorama_overrides').withIndex('by_start').collect()
      : []
    const state = await stateFor(ctx)
    const defaultImage = await availableApprovedImage(ctx, state?.default_image_id)
    return {
      slots,
      overrides: overrides.map(({ _id, start_date, end_date, image_id }) => ({
        id: _id,
        start_date,
        end_date,
        image_id,
        image: byId.get(image_id) ?? null,
      })),
      approved_images: images,
      default_image_id: state?.default_image_id ?? null,
      default_image: defaultImage ? (byId.get(defaultImage.id) ?? null) : null,
    }
  },
})

export const assignDate = platformMutation({
  args: { day: v.string(), image_id: v.union(v.string(), v.null()) },
  handler: async (ctx, { day, image_id }) => {
    if (!calendarMonths().includes(day))
      throw badRequest('reload Qivo Admin to edit the monthly schedule')
    if (image_id !== null && !(await availableApprovedImage(ctx, image_id)))
      throw rule('choose an approved image with an available file')
    const previous_image_id = await writeCalendarMonth(ctx, day, image_id, ctx.authUserId)
    await audit(ctx, {
      actor_auth_id: ctx.authUserId,
      actor_email: await operatorEmail(ctx, ctx.authUserId),
      action: 'panorama_date_assigned',
      detail: { day, image_id, previous_image_id },
    })
  },
})

const overrideFields = { start_date: v.string(), end_date: v.string(), image_id: v.string() }
const vExistingOverride = v.object({ id: v.string(), ...overrideFields })

async function overrideFor(ctx: QueryCtx, expected: Infer<typeof vExistingOverride>) {
  const key = ctx.db.normalizeId('panorama_overrides', expected.id)
  const row = key && (await ctx.db.get(key))
  if (!row) throw notFound('This override no longer exists. Close this dialog to see the calendar.')
  if (
    row.start_date !== expected.start_date ||
    row.end_date !== expected.end_date ||
    row.image_id !== expected.image_id
  )
    throw conflict(
      'This override changed. Close this dialog and review the updated dates and image.',
      'override_changed',
    )
  return row
}

function startingBy(ctx: QueryCtx, date: string) {
  return ctx.db
    .query('panorama_overrides')
    .withIndex('by_start', (q) => q.lte('start_date', date))
    .order('desc')
}

export const saveOverride = platformMutation({
  args: { expected: v.optional(vExistingOverride), ...overrideFields },
  handler: async (ctx, { expected, start_date, end_date, image_id }) => {
    if (!isCalendarDate(start_date) || !isCalendarDate(end_date))
      throw badRequest('choose valid start and end dates in YYYY-MM-DD format')
    if (end_date < start_date) throw badRequest('end date must be on or after the start date')
    const existing = expected ? await overrideFor(ctx, expected) : null
    if (!(await availableApprovedImage(ctx, image_id)))
      throw rule('choose an approved image with an available file')
    // Disjoint ranges end in start order. Only the latest other range can overlap.
    const candidates = await startingBy(ctx, end_date).take(existing ? 2 : 1)
    if (candidates.some((row) => row._id !== existing?._id && row.end_date >= start_date))
      throw new ConvexError<Refusal>({
        code: 'rule',
        reason: 'override_overlap',
        message: 'image overrides cannot overlap. Choose different dates.',
      })
    const row = { start_date, end_date, image_id }
    const override_id = existing?._id ?? (await ctx.db.insert('panorama_overrides', row))
    if (existing) await ctx.db.patch(existing._id, row)
    await audit(ctx, {
      actor_auth_id: ctx.authUserId,
      actor_email: await operatorEmail(ctx, ctx.authUserId),
      action: 'panorama_override_saved',
      detail: { override_id, ...row },
    })
  },
})

export const removeOverride = platformMutation({
  args: vExistingOverride.fields,
  handler: async (ctx, expected) => {
    const { _id, start_date, end_date, image_id } = await overrideFor(ctx, expected)
    await ctx.db.delete(_id)
    await audit(ctx, {
      actor_auth_id: ctx.authUserId,
      actor_email: await operatorEmail(ctx, ctx.authUserId),
      action: 'panorama_override_removed',
      detail: { override_id: _id, start_date, end_date, image_id },
    })
  },
})

export const setDefaultImage = platformMutation({
  args: { image_id: v.union(v.string(), v.null()) },
  handler: async (ctx, { image_id }) => {
    if (image_id !== null && !(await availableApprovedImage(ctx, image_id))) {
      throw rule('choose an approved image with an available file')
    }
    const state = await ensureState(ctx)
    if ((state.default_image_id ?? null) === image_id) return
    await ctx.db.patch(state._id, { default_image_id: image_id ?? undefined })
    await audit(ctx, {
      actor_auth_id: ctx.authUserId,
      actor_email: await operatorEmail(ctx, ctx.authUserId),
      action: 'panorama_default_image_set',
      detail: { image_id, previous_image_id: state.default_image_id ?? null },
    })
  },
})

export async function approvedImageForDate(ctx: QueryCtx, date: string) {
  const day = calendarMonthForDate(date)
  const override = await startingBy(ctx, date).first()
  if (override && override.end_date >= date) {
    const special = await availableApprovedImage(ctx, override.image_id)
    if (special) return special
  }
  const slot = await assignmentForMonth(ctx, day)
  const image = await availableApprovedImage(ctx, slot?.image_id)
  if (image) return image
  const state = await stateFor(ctx)
  return availableApprovedImage(ctx, state?.default_image_id)
}

/** Display-only projection shared by the signed-in app and public demo feed.
 * Deliberately do not use imageRow: operator review/source records stay private. */
export async function canvasImageForDate(ctx: QueryCtx, date: string) {
  const image = await approvedImageForDate(ctx, date)
  if (!image?.storage_id) return null
  return {
    id: image.id,
    image_url: await ctx.storage.getUrl(image.storage_id),
    preview_url: image.preview_storage_id
      ? await ctx.storage.getUrl(image.preview_storage_id)
      : null,
    title: image.title,
    location: image.location,
    creator: image.creator,
    filename: image.filename,
    attribution: image.attribution,
    source_url: image.source_url,
    license: image.license,
    license_url: image.license_url,
  }
}

/* A mutation acknowledgment can fail after a successful commit. Cleanup must
 * check references before deleting, even if a manual upload or proposal
 * attachment appears to have failed. */
export const discardImport = internalMutation({
  args: { storage_id: v.id('_storage') },
  handler: async (ctx, { storage_id }) => {
    if (!(await storageIdInUse(ctx, storage_id))) await eraseFile(ctx, storage_id)
  },
})
