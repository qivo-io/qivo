import type { MutationCtx, QueryCtx } from '../_generated/server'
import { deploymentEnvironment } from '../lib/deployment'
import { canReviewTranslations, languageOptions } from '../lib/locales'

export const preferencesFor = (ctx: QueryCtx, authUserId: string) =>
  ctx.db
    .query('account_preferences')
    .withIndex('by_auth_user', (q) => q.eq('auth_user_id', authUserId))

export function deploymentLanguages() {
  return languageOptions(canReviewTranslations(deploymentEnvironment()))
}

export async function savedLocale(ctx: QueryCtx, authUserId: string) {
  const locale = (await preferencesFor(ctx, authUserId).unique())?.locale
  return deploymentLanguages().isLocale(locale) ? locale : null
}

export async function clearPreferences(ctx: MutationCtx, authUserId: string) {
  const row = await preferencesFor(ctx, authUserId).unique()
  if (row) await ctx.db.delete(row._id)
}
