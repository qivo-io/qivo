import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, components, internal } from '../_generated/api'
import { createAuth } from '../auth'
import { expectRefusal, NOW, newT, plantLogins, runInAuth, type T, uuid } from './helpers.setup'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(Date.parse(NOW))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

async function signIn(t: T, userId: string) {
  const now = Date.now()
  const sessionId = await runInAuth(t, (ctx) =>
    ctx.db.insert('session', {
      token: uuid(),
      userId,
      expiresAt: now + 86_400_000,
      createdAt: now,
      updatedAt: now,
    }),
  )
  return t.withIdentity({ subject: userId, sessionId })
}

async function accounts() {
  const t = newT()
  const [accountId, otherId] = await plantLogins(t, [
    { name: 'Anna', email: 'anna@testbed.test' },
    { name: 'Jo', email: 'jo@testbed.test' },
  ])
  return { t, accountId, otherId, caller: await signIn(t, accountId) }
}

const rows = (t: T) => t.run((ctx) => ctx.db.query('account_preferences').collect())

const translations = [
  'es',
  'de',
  'fr',
  'sv',
  'nb',
  'zh-Hans',
  'zh-Hant',
  'ja',
  'ko',
  'pt-PT',
  'it',
  'pl',
  'nl',
  'ru',
  'tr',
  'uk',
  'ro',
  'da',
  'fi',
  'hi',
  'id',
  'vi',
]

it.each(['development', 'preview', 'staging'])(
  'saves every language for review across sessions of the same login without a profile on %s',
  async (environment) => {
    vi.stubEnv('QIVO_ENVIRONMENT', environment)
    const { t, caller, accountId, otherId } = await accounts()
    const other = await signIn(t, otherId)
    expect(await caller.query(api.preferences.language)).toEqual({ accountId, locale: null })
    expect(await rows(t)).toEqual([])
    const second = await signIn(t, accountId)
    for (const locale of ['en', ...translations]) {
      await caller.mutation(api.preferences.setLanguage, { accountId, locale })
      expect(await second.query(api.preferences.language)).toEqual({ accountId, locale })
    }
    expect(await other.query(api.preferences.language)).toEqual({
      accountId: otherId,
      locale: null,
    })
    await second.mutation(api.preferences.setLanguage, { accountId, locale: 'en' })
    expect(await caller.query(api.preferences.language)).toEqual({ accountId, locale: 'en' })
  },
)

it('keeps a language saved by another session after signup read an unset preference', async () => {
  vi.stubEnv('QIVO_ENVIRONMENT', 'development')
  const { t, caller, accountId } = await accounts()
  const second = await signIn(t, accountId)
  expect(await caller.query(api.preferences.language)).toEqual({ accountId, locale: null })
  await second.mutation(api.preferences.setLanguage, { accountId, locale: 'es' })
  const result = await caller.mutation(api.preferences.setLanguage, {
    accountId,
    locale: 'fr',
    onlyIfUnset: true,
  })
  expect(result).toBe('es')
  expect(await second.query(api.preferences.language)).toEqual({ accountId, locale: 'es' })
})

it('rejects a save after a login switch without changing either account', async () => {
  const { t, caller, accountId, otherId } = await accounts()
  const other = await signIn(t, otherId)
  await caller.mutation(api.preferences.setLanguage, { accountId, locale: 'en' })
  const error = await expectRefusal(
    other.mutation(api.preferences.setLanguage, { accountId, locale: 'en' }),
    'conflict',
  )
  expect(error.data.reason).toBe('account_changed')
  expect(await caller.query(api.preferences.language)).toEqual({ accountId, locale: 'en' })
  expect(await other.query(api.preferences.language)).toEqual({ accountId: otherId, locale: null })
})

it('rejects unknown tags and preserves the last supported choice', async () => {
  const { caller, accountId } = await accounts()
  await caller.mutation(api.preferences.setLanguage, { accountId, locale: 'en' })
  const error = await expectRefusal(
    caller.mutation(api.preferences.setLanguage, { accountId, locale: 'zh' }),
    'bad_request',
  )
  expect(error.data.reason).toBe('unsupported_locale')
  expect(await caller.query(api.preferences.language)).toEqual({ accountId, locale: 'en' })
})

it.each(['production', 'demo'])(
  'keeps unreviewed translations out of account preferences on %s',
  async (environment) => {
    const { t, caller, accountId } = await accounts()
    vi.stubEnv('QIVO_ENVIRONMENT', environment)
    if (environment === 'demo') {
      vi.stubEnv('APP_MODE', 'demo')
      await t.run((ctx) =>
        ctx.db.insert('demo_sessions', {
          id: uuid(),
          auth_user_id: accountId,
          org_id: uuid(),
          status: 'ready',
          created_at: Date.now(),
          expires_at: Date.now() + 86_400_000,
        }),
      )
    }
    await t.run((ctx) =>
      ctx.db.insert('account_preferences', { auth_user_id: accountId, locale: 'de' }),
    )
    expect(await caller.query(api.preferences.language)).toEqual({ accountId, locale: null })
    for (const locale of translations) {
      const error = await expectRefusal(
        caller.mutation(api.preferences.setLanguage, { accountId, locale }),
        'bad_request',
      )
      expect(error.data.reason).toBe('unsupported_locale')
    }
    expect(await rows(t)).toMatchObject([{ auth_user_id: accountId, locale: 'de' }])
    await caller.mutation(api.preferences.setLanguage, { accountId, locale: 'en' })
    expect(await caller.query(api.preferences.language)).toEqual({ accountId, locale: 'en' })
  },
)

it('treats a stored language that is no longer available as unset', async () => {
  const { t, caller, accountId } = await accounts()
  await t.run((ctx) =>
    ctx.db.insert('account_preferences', { auth_user_id: accountId, locale: 'nn' }),
  )
  expect(await caller.query(api.preferences.language)).toEqual({ accountId, locale: null })
  await caller.mutation(api.preferences.setLanguage, { accountId, locale: 'en', onlyIfUnset: true })
  expect(await caller.query(api.preferences.language)).toEqual({ accountId, locale: 'en' })
})

it('requires a live session to read or change the language', async () => {
  const { t, accountId, caller } = await accounts()
  await expectRefusal(t.query(api.preferences.language), 'forbidden')
  vi.advanceTimersByTime(86_400_001)
  await expect(caller.query(api.preferences.language)).rejects.toThrow(/Unauthenticated/)
  await expect(
    caller.mutation(api.preferences.setLanguage, { accountId, locale: 'en' }),
  ).rejects.toThrow(/Unauthenticated/)
  expect(await rows(t)).toEqual([])
})

it.each(['Better Auth', 'console', 'orphan sweep'])(
  '%s clears only the deleted login’s language',
  async (path) => {
    const { t, caller, accountId, otherId } = await accounts()
    const other = await signIn(t, otherId)
    await caller.mutation(api.preferences.setLanguage, { accountId, locale: 'en' })
    await other.mutation(api.preferences.setLanguage, { accountId: otherId, locale: 'en' })
    if (path === 'Better Auth') {
      vi.stubEnv('BETTER_AUTH_SECRET', 'hermetic-test-only-language-preferences-12345')
      await t.run(async (ctx) =>
        (await createAuth(ctx).$context).internalAdapter.deleteUser(accountId),
      )
    } else if (path === 'console') {
      await t.mutation(internal.adminAuth.deleteOrphanLogin, { email: 'anna@testbed.test' })
    } else {
      await t.mutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'user', where: [{ field: '_id', value: accountId }] },
      })
      await t.mutation(internal.preferences.reapOrphans, {})
    }
    expect(await rows(t)).toMatchObject([{ auth_user_id: otherId, locale: 'en' }])
  },
)
