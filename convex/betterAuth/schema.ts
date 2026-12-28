// Keep generated provider fields separate from local indexes.
import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
import { tables as generatedTables } from './schema.generated'

export const workProvider = v.union(v.literal('google'), v.literal('microsoft'))

/* The adapter reads a table through an index only when one starts with every
 * field the lookup compares for equality, and scans the table otherwise. Its
 * generator knows the lookups of Better Auth itself and only some of the OAuth
 * provider's, so the indexes for the others are added here, next to Qivo's
 * own. */
export const tables = {
  ...generatedTables,
  session: defineTable({
    ...generatedTables.session.validator.fields,
    workSignIn: v.optional(
      v.object({
        provider: workProvider,
        company: v.string(),
        account: v.id('account'),
        binding: v.string(),
      }),
    ),
  })
    .index('expiresAt', ['expiresAt'])
    .index('expiresAt_userId', ['expiresAt', 'userId'])
    .index('token', ['token'])
    .index('userId', ['userId']),
  /* The Microsoft tenant (`tid`) and Google hosted domain (`hd`) stay out
   * of Better Auth's own fields so it never returns them to the browser. */
  account: defineTable({
    ...generatedTables.account.validator.fields,
    microsoftTenantId: v.optional(v.string()),
    googleHostedDomain: v.optional(v.string()),
  })
    .index('accountId', ['accountId'])
    .index('accountId_providerId', ['accountId', 'providerId'])
    .index('accountId_providerId_userId', ['accountId', 'providerId', 'userId'])
    .index('providerId_userId', ['providerId', 'userId'])
    .index('userId', ['userId'])
    .index('providerId_microsoftTenantId', ['providerId', 'microsoftTenantId'])
    .index('providerId_googleHostedDomain', ['providerId', 'googleHostedDomain']),
  /* When a revocation loses its refresh token to a rotation, the provider
   * deletes the access tokens of the client and login, and the refresh tokens
   * of the client and login that Qivo narrows to the connection
   * (lib/oauthAdapter.ts), through the prefix of the refresh token index that
   * ends in `revoked`. Qivo reads an ended connection's refresh tokens that
   * have no revocation time through all of it (oauth.ts
   * revokeConnectionRefreshTokens), so that the read does not grow with the
   * tokens its rotations revoked. The nightly token cleanup finds the rows
   * it deletes or renews by the last indexes (oauth.ts deleteSpentTokens,
   * expiredRefreshTokens): `revoked_expiresAt` holds both the revoked
   * refresh tokens, by revocation time, and those without one, by expiry. */
  oauthAccessToken: generatedTables.oauthAccessToken
    .index('clientId_userId', ['clientId', 'userId'])
    .index('expiresAt', ['expiresAt']),
  oauthRefreshToken: generatedTables.oauthRefreshToken
    .index('clientId_referenceId_userId_revoked', ['clientId', 'referenceId', 'userId', 'revoked'])
    .index('revoked_expiresAt', ['revoked', 'expiresAt']),
}

export default defineSchema(tables)
