import { components } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { NOW, runInAuth, type T, uuid } from './helpers.setup'

export async function requireGoogle(t: T, seat: Doc<'profiles'>) {
  const userId = seat.auth_user_id!
  const company = 'testbed.test'
  const policy = await t.run((ctx) =>
    ctx.db.insert('sign_in_domains', {
      org_id: seat.org_id,
      domain: company,
      requirement: { method: 'google', company },
      version: uuid(),
    }),
  )
  const accountId = uuid()
  const providerId = 'google'
  const sessionId = await runInAuth(t, async (ctx) => {
    const data = { userId, createdAt: Date.parse(NOW), updatedAt: Date.parse(NOW) }
    await ctx.db.insert('account', { ...data, providerId, accountId })
    return ctx.db.insert('session', { ...data, token: uuid(), expiresAt: Date.UTC(2100, 0) })
  })
  await t.mutation(components.betterAuth.sessions.attestWorkIdentity, {
    userId,
    sessionId,
    providerId,
    accountId,
    company,
  })
  return {
    google: t.withIdentity({ subject: userId, sessionId }),
    rotate: () => t.run((ctx) => ctx.db.patch(policy, { version: uuid() })),
  }
}
