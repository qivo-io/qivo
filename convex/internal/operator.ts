/** Explicit nonproduction operator provisioning. Credentials are server env values. */
import { hashPassword } from 'better-auth/crypto'
import { v } from 'convex/values'
import { components, internal } from '../_generated/api'
import { internalAction, internalMutation } from '../_generated/server'
import { refuseProduction } from '../lib/deployment'
import { cleanEmail } from '../lib/email'

const FIXTURE_NOTE = 'Private nonproduction fixture operator'
type AuthUser = {
  _id: string
  email: string
  emailVerified: boolean
  role?: string | null
  banned?: boolean | null
  banReason?: string | null
}

function operatorCredentials() {
  const email = cleanEmail(process.env.QIVO_ADMIN_EMAIL ?? '')
  const password = process.env.QIVO_ADMIN_PW
  if (email === null) {
    throw new Error('Set a private QIVO_ADMIN_EMAIL before provisioning a fixture operator')
  }
  if (!password || password.length < 32 || password.length > 128) {
    throw new Error('Set QIVO_ADMIN_PW to a generated private password of 32 to 128 characters')
  }
  return { email, password }
}

/** The component account and operator membership commit in one transaction. */
export const provisionOperator = internalMutation({
  args: { email: v.string(), password_hash: v.string() },
  handler: async (ctx, { email, password_hash }) => {
    refuseProduction('operator')
    if (
      email !== operatorCredentials().email ||
      !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(password_hash)
    ) {
      throw new Error('Operator provisioning does not match the private configuration')
    }
    const existing = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'user',
      where: [{ field: 'email', value: email }],
    })) as AuthUser | null
    if (existing) {
      const membership = await ctx.db
        .query('platform_admins')
        .withIndex('by_auth_user', (q) => q.eq('auth_user_id', existing._id))
        .unique()
      const seat = await ctx.db
        .query('profiles')
        .withIndex('by_auth', (q) => q.eq('auth_user_id', existing._id))
        .first()
      if (
        membership?.note !== FIXTURE_NOTE ||
        seat ||
        existing.banned ||
        existing.role !== 'admin'
      ) {
        throw new Error(
          'The operator address is already in use. Existing accounts are never adopted or reset.',
        )
      }
      return { auth_user_id: existing._id, created: false }
    }
    const now = Date.now()
    const user = (await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'user',
        data: {
          name: 'Fixture operator',
          email,
          emailVerified: true,
          role: 'admin',
          createdAt: now,
          updatedAt: now,
        },
      },
    })) as AuthUser
    await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'account',
        data: {
          accountId: user._id,
          providerId: 'credential',
          userId: user._id,
          password: password_hash,
          createdAt: now,
          updatedAt: now,
        },
      },
    })
    await ctx.db.insert('platform_admins', {
      auth_user_id: user._id,
      note: FIXTURE_NOTE,
      created_at: new Date(now).toISOString(),
    })
    return { auth_user_id: user._id, created: true }
  },
})

/** Repeating this command preserves the account, its password and all sessions. */
export const testOperator = internalAction({
  args: {},
  handler: async (ctx): Promise<{ auth_user_id: string; created: boolean }> => {
    refuseProduction('operator')
    const { email, password } = operatorCredentials()
    return await ctx.runMutation(internal.internal.operator.provisionOperator, {
      email,
      password_hash: await hashPassword(password),
    })
  },
})
