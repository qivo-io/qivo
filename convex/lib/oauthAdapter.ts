import { getCurrentAuthContext } from '@better-auth/core/context'
import type { DBAdapter } from '@better-auth/core/db/adapter'
import type { BetterAuthOptions } from 'better-auth/minimal'
import { sha256hex } from '../machine/auth'
import { OAUTH_REFRESH_TOKEN_TTL_SECONDS, withRenewal } from './oauth'

type LazyAdapter = (options: BetterAuthOptions) => DBAdapter

/* A deployment may hold rows from before every connection renewed: clients
 * that Better Auth 1.6 registered with only the scopes they named, refresh
 * tokens issued by a refresh whose scope lacked offline_access, and refresh
 * tokens stored with the 30-day expiry of then. The provider would refuse
 * the scope the hooks add (lib/oauthProvider.ts oauthHooks) with
 * invalid_scope, bind such a refresh token to its browser session, revoke it
 * at sign-out (its backchannel logout reads the session's tokens with
 * findMany), and refuse it once that expiry passed. The provider stores
 * `createdAt` and `expiresAt` on every refresh token, and the Convex adapter
 * hands both over as milliseconds. */
function renewing<T>(model: string, row: T): T {
  if (model !== 'oauthClient' && model !== 'oauthRefreshToken') return row
  const stored = row as { scopes?: unknown; createdAt?: unknown; expiresAt?: unknown }
  let current = row
  if (Array.isArray(stored.scopes) && !stored.scopes.includes('offline_access'))
    current = { ...current, scopes: withRenewal(stored.scopes) }
  if (
    model === 'oauthRefreshToken' &&
    typeof stored.createdAt === 'number' &&
    typeof stored.expiresAt === 'number' &&
    stored.expiresAt < stored.createdAt + OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1_000
  )
    current = { ...current, expiresAt: stored.createdAt + OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1_000 }
  return current
}

// Wrap the final Better Auth adapter, after its transforms, to keep a
// refresh token's replay from touching other connections. The provider's
// rotation claims a refresh token with incrementOne on `revoked eq null`,
// which the adapter runs as one mutation that also matches a never-revoked
// token, whose `revoked` Convex stores as absent (@convex-dev/better-auth).
export const oauthAdapter =
  (factory: LazyAdapter): LazyAdapter =>
  (options) => {
    const adapter = factory(options)
    const narrowFamily = async (operation: {
      model: string
      where?: Parameters<DBAdapter['deleteMany']>[0]['where']
    }) => {
      if (
        operation.model !== 'oauthRefreshToken' ||
        !operation.where?.some((guard) => guard.field === 'clientId') ||
        !operation.where.some((guard) => guard.field === 'userId') ||
        operation.where.some((guard) => guard.field === 'referenceId')
      )
        return operation.where
      // The revocation endpoint can race the rotation CAS too. Preserve all
      // provider predicates and narrow its family cleanup to the actual grant.
      const endpoint = await getCurrentAuthContext()
      let raw = endpoint.body?.refresh_token || endpoint.body?.token
      if (typeof raw !== 'string') return null
      if (raw.startsWith('Bearer ')) raw = raw.slice(7)
      if (!raw.startsWith('qvr_')) return null
      const row = await adapter.findOne<{ referenceId?: string }>({
        model: 'oauthRefreshToken',
        where: [{ field: 'token', value: await sha256hex(raw.slice(4)) }],
      })
      if (!row?.referenceId) return null
      return [...operation.where, { field: 'referenceId', value: row.referenceId }]
    }
    return {
      ...adapter,
      findOne: async <T>(operation: Parameters<DBAdapter['findOne']>[0]) => {
        const row = await adapter.findOne<T>(operation)
        // The upstream replay branch deletes every family for the same user and
        // client. Qivo's durable ledger revokes the exact connection instead.
        // Hide a consumed refresh row before that branch can affect a reconnect.
        if (
          operation.model === 'oauthRefreshToken' &&
          row &&
          (row as { revoked?: number }).revoked != null
        )
          return null
        return row && renewing(operation.model, row)
      },
      findMany: async <T>(operation: Parameters<DBAdapter['findMany']>[0]) => {
        const where = await narrowFamily(operation)
        if (where === null) return []
        const rows = await adapter.findMany<T>({ ...operation, where })
        return rows.map((row) => renewing(operation.model, row))
      },
      deleteMany: async (operation) => {
        const where = await narrowFamily(operation)
        return where === null ? 0 : adapter.deleteMany({ ...operation, where: where || [] })
      },
    }
  }
