import { makeFunctionReference } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { components } from './_generated/api'
import { internalMutation } from './_generated/server'
import { consumeDemoWrite } from './lib/demo'
import { conflict, type Refusal, sessionMutation, sessionQuery } from './lib/functions'
import { deploymentLanguages, preferencesFor, savedLocale } from './model/preferences'

export const language = sessionQuery({
  args: {},
  handler: async (ctx) => {
    const accountId = ctx.authUserId
    return { accountId, locale: await savedLocale(ctx, accountId) }
  },
})

export const setLanguage = sessionMutation({
  args: { accountId: v.string(), locale: v.string(), onlyIfUnset: v.optional(v.boolean()) },
  handler: async (ctx, { accountId, locale, onlyIfUnset }) => {
    if (accountId !== ctx.authUserId) throw conflict('Your account changed.', 'account_changed')
    const { isLocale } = deploymentLanguages()
    if (!isLocale(locale))
      throw new ConvexError<Refusal>({
        code: 'bad_request',
        reason: 'unsupported_locale',
        message: 'Choose a supported language.',
      })
    await consumeDemoWrite(ctx, ctx.authUserId)
    const row = await preferencesFor(ctx, ctx.authUserId).unique()
    if (onlyIfUnset && row && isLocale(row.locale)) return row.locale
    if (!row) await ctx.db.insert('account_preferences', { auth_user_id: ctx.authUserId, locale })
    else if (row.locale !== locale) await ctx.db.patch(row._id, { locale })
    return onlyIfUnset ? locale : null
  },
})

const reapRef = makeFunctionReference<'mutation', { cursor: string }, null>(
  'preferences:reapOrphans',
)

export const reapOrphans = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db
      .query('account_preferences')
      .paginate({ cursor: cursor ?? null, numItems: 256 })
    if (page.page.length) {
      const { live, invalid } = await ctx.runQuery(components.betterAuth.accounts.liveLogins, {
        ids: page.page.map((row) => row.auth_user_id),
      })
      const keep = new Set([...live, ...invalid])
      for (const row of page.page) if (!keep.has(row.auth_user_id)) await ctx.db.delete(row._id)
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, reapRef, { cursor: page.continueCursor })
    return null
  },
})
