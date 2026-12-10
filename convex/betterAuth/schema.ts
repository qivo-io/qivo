// Keep generated provider fields separate from local indexes.
import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'
import { tables as generatedTables } from './schema.generated'

/* The adapter reads a table through an index only when one starts with every
 * field the lookup compares for equality, and scans the table otherwise. Its
 * generator knows the lookups of Better Auth itself and only some of the OAuth
 * provider's, so the indexes for the others are added here, next to Qivo's
 * own. */
export const tables = {
  ...generatedTables,
  /* `microsoftTenantId` is the `tid` of a Microsoft account, the person's
   * organization in Microsoft Entra, which with `accountId` (the `oid`) names
   * the person in any login system (lib/microsoftAccounts.ts). Better Auth
   * does not know the field, so it never reads, writes or returns it. */
  account: defineTable({
    ...generatedTables.account.validator.fields,
    microsoftTenantId: v.optional(v.string()),
  })
    .index('accountId', ['accountId'])
    .index('accountId_providerId', ['accountId', 'providerId'])
    .index('accountId_providerId_userId', ['accountId', 'providerId', 'userId'])
    .index('providerId_userId', ['providerId', 'userId'])
    .index('userId', ['userId']),
  /* When a revocation loses its refresh token to a rotation, the provider
   * deletes the access tokens of the client and login, and the refresh tokens
   * of the client and login that Qivo narrows to the connection
   * (lib/oauthAdapter.ts). Qivo revokes an ended connection's refresh tokens
   * through the same index (oauth.ts revokeConnectionRefreshTokens). The
   * nightly token cleanup finds the rows that protect nothing any more by
   * the last indexes (oauth.ts deleteSpentTokens). */
  oauthAccessToken: generatedTables.oauthAccessToken
    .index('clientId_userId', ['clientId', 'userId'])
    .index('expiresAt', ['expiresAt']),
  oauthRefreshToken: generatedTables.oauthRefreshToken
    .index('clientId_referenceId_userId', ['clientId', 'referenceId', 'userId'])
    .index('revoked', ['revoked']),
}

export default defineSchema(tables)
