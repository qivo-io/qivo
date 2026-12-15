/* Account ownership and cleanup shared by settings, the storage gateway,
 * login deletion, and the orphan sweep. No organization seat grants access. */
import type { Doc } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { findAuthUser, loginBanned } from '../lib/access'
import type { AppearanceMode, ImageSource } from '../lib/enums'
import { forbidden } from '../lib/functions'
import { releaseFile } from './fileHolds'

export const appearanceFor = (ctx: QueryCtx, authId: string) =>
  ctx.db
    .query('account_appearance')
    .withIndex('by_auth_user', (q) => q.eq('auth_user_id', authId))
    .unique()
export const customBackgroundFor = (ctx: QueryCtx, id: string) =>
  ctx.db
    .query('custom_backgrounds')
    .withIndex('by_uuid', (q) => q.eq('id', id))
    .unique()

export async function appearanceAccountExists(ctx: QueryCtx, authId: string): Promise<boolean> {
  const user = await findAuthUser(ctx, authId)
  return !!user && !loginBanned(user, Date.now())
}

export async function requireAppearanceAccount(ctx: QueryCtx, authId: string) {
  if (!(await appearanceAccountExists(ctx, authId)))
    throw forbidden('this login is no longer available')
}

export async function customPreviewVersion(ctx: QueryCtx, image: Doc<'custom_backgrounds'>) {
  if (!image.preview_storage_id || !(await ctx.db.system.get(image.preview_storage_id))) return null
  return image.preview_version ?? 1
}

export type AppearanceSettings = {
  mode: AppearanceMode
  image_source: ImageSource
  roadmap_hide_backlog: boolean
  /** whether the Roadmap gives Done tasks no row (Hide Done in Roadmap) */
  roadmap_hide_done: boolean
  inbox_filters?: Doc<'account_appearance'>['inbox_filters']
  collapse_code_blocks: boolean
  custom_image: null | {
    id: string
    name: string
    mime: string
    width: number
    height: number
    byte_size: number
    uploaded_at: string
    preview_ready: boolean
    preview_version: number | null
    // the demo's storage left no room for a preview, which the demo makes
    // once room is free (schema.ts custom_backgrounds.preview_skipped)
    preview_skipped: boolean
  }
}

export async function appearanceSettings(
  ctx: QueryCtx,
  authId: string,
): Promise<AppearanceSettings> {
  const settings = await appearanceFor(ctx, authId)
  const image = settings?.custom_image_id
    ? await customBackgroundFor(ctx, settings.custom_image_id)
    : null
  const previewVersion =
    image && image.auth_user_id === authId ? await customPreviewVersion(ctx, image) : null
  return {
    // Dark is the default, and it stands in for the retired Blue and Canvas themes.
    mode: settings?.mode === 'light' ? 'light' : 'dark',
    image_source: settings?.image_source ?? 'daily',
    roadmap_hide_backlog: settings?.roadmap_hide_backlog !== false,
    roadmap_hide_done: settings?.roadmap_hide_done !== false,
    ...(settings?.inbox_filters && { inbox_filters: settings.inbox_filters }),
    collapse_code_blocks: settings?.collapse_code_blocks ?? true,
    custom_image:
      image && image.auth_user_id === authId
        ? {
            id: image.id,
            name: image.name,
            mime: image.mime,
            width: image.width,
            height: image.height,
            byte_size: image.byte_size,
            uploaded_at: image.uploaded_at,
            preview_ready: previewVersion !== null,
            preview_version: previewVersion,
            preview_skipped: image.preview_skipped !== undefined,
          }
        : null,
  }
}

/** How a removal lets go of a file a row named (model/fileHolds.ts). */
type LetGo = typeof releaseFile

/** Deletes custom background `image` and lets go of its file and preview,
 * which are held for a restore before they are erased (model/fileHolds.ts),
 * unless `letGo` says otherwise. */
export async function removeCustomBackground(
  ctx: MutationCtx,
  image: Doc<'custom_backgrounds'>,
  letGo: LetGo = releaseFile,
) {
  // storageIdInUse prevents another attachment/avatar/background adopting
  // these ids for their entire lifetime, the hold included.
  await ctx.db.delete(image._id)
  await letGo(ctx, image.storage_id)
  await letGo(ctx, image.preview_storage_id)
}

/** Deletes login `authId`'s appearance, backgrounds and background upload
 * tickets, letting go of the files through `letGo` (removeCustomBackground). */
export async function clearAccountAppearance(
  ctx: MutationCtx,
  authId: string,
  letGo: LetGo = releaseFile,
) {
  for (const image of await ctx.db
    .query('custom_backgrounds')
    .withIndex('by_auth_user', (q) => q.eq('auth_user_id', authId))
    .collect())
    await removeCustomBackground(ctx, image, letGo)
  for (const upload of await ctx.db
    .query('background_uploads')
    .withIndex('by_auth_user', (q) => q.eq('auth_user_id', authId))
    .collect())
    await ctx.db.delete(upload._id)
  // every row of the login, so a duplicate an import or a dashboard edit
  // left cannot make appearanceFor's unique() stop the cleanup
  for (const settings of await ctx.db
    .query('account_appearance')
    .withIndex('by_auth_user', (q) => q.eq('auth_user_id', authId))
    .collect())
    await ctx.db.delete(settings._id)
}
