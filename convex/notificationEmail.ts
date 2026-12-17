import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction, internalMutation } from './_generated/server'
import { notificationLetter, sendNotificationEmail } from './mail'
import { notificationEmailDelivery } from './model/notificationEmail'
import { countUsage } from './model/usage'

const RETRY_MS = 2 * 60_000
const ATTEMPTS = 3
// Even after a scheduler outage, stay inside Lettermint's 24-hour idempotency window.
const MAX_AGE_MS = 23 * 60 * 60_000
const delivery = { id: v.id('notification_emails'), attempt: v.number() }

export const dispatch = internalMutation({
  args: { id: delivery.id, attempt: v.optional(v.number()) },
  handler: async (ctx, { id, attempt }): Promise<null> => {
    const batch = await ctx.db.get(id)
    if (!batch || batch.attempt !== attempt) return null
    const wait = (batch.retry_at ?? batch.due_at) - Date.now()
    if (wait > 0) {
      await ctx.scheduler.runAfter(wait, internal.notificationEmail.dispatch, { id, attempt })
      return null
    }
    if (attempt === ATTEMPTS || Date.now() - batch.due_at >= MAX_AGE_MS) {
      await ctx.db.delete(id)
      return null
    }
    // Freeze this batch before sending. Later updates start their own five minutes.
    // Schedule recovery here because a failed action does not retry itself.
    const next = { id, attempt: (attempt ?? 0) + 1 }
    await ctx.db.patch(id, { attempt: next.attempt })
    await ctx.scheduler.runAfter(RETRY_MS, internal.notificationEmail.dispatch, next)
    await ctx.scheduler.runAfter(0, internal.notificationEmail.send, next)
    return null
  },
})

export const ready = internalMutation({
  args: delivery,
  handler: async (ctx, { id, attempt }) => {
    const batch = await ctx.db.get(id)
    if (!batch || batch.attempt !== attempt || Date.now() - batch.due_at > MAX_AGE_MS) return null
    const input = await notificationEmailDelivery(ctx, batch)
    if (!input) return null
    // Lettermint replays an acceptance only for an identical request.
    // Keep the key even when activity drops out or the task link changes.
    // A previous acceptance then conflicts instead of sending twice.
    if (batch.letter) {
      if (batch.letter.to !== input.to) return null
      const sameLink =
        batch.letter.url === undefined
          ? batch.letter.text.includes(`\nOpen task\n${input.url}\n`)
          : batch.letter.url === input.url
      if (batch.letter.reasons === input.reasons && sameLink) return batch.letter
    }
    const letter = notificationLetter(input)
    if (letter) await ctx.db.patch(id, { letter: { ...letter, url: input.url } })
    return letter
  },
})

export const finish = internalMutation({
  args: { ...delivery, sent: v.boolean(), retryAfterMs: v.optional(v.number()) },
  handler: async (ctx, { id, attempt, sent, retryAfterMs }) => {
    const batch = await ctx.db.get(id)
    if (!batch || (!sent && batch.attempt !== attempt)) return null
    if (retryAfterMs !== undefined && attempt < ATTEMPTS) {
      if (retryAfterMs > 0)
        await ctx.db.patch(id, {
          retry_at: Math.min(Date.now() + retryAfterMs, batch.due_at + MAX_AGE_MS),
        })
      return null
    }
    if (sent) await countUsage(ctx, { org_id: batch.org_id, metric: 'mail_notifications' })
    await ctx.db.delete(id)
    return null
  },
})

export const send = internalAction({
  args: delivery,
  handler: async (ctx, args): Promise<null> => {
    const letter = await ctx.runMutation(internal.notificationEmail.ready, args)
    const result = letter ? await sendNotificationEmail(args.id, letter) : 'unsent'
    await ctx.runMutation(internal.notificationEmail.finish, {
      ...args,
      sent: result === 'sent',
      retryAfterMs: typeof result === 'object' ? result.retryAfterMs : undefined,
    })
    return null
  },
})
