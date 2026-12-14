/* The component schema Qivo builds from the generated one, and the unique
 * indexes of several fields that the OAuth provider declares. The adapter
 * itself is the published @convex-dev/better-auth, which tests its own
 * reads and writes. */
import { oauthProvider } from '@better-auth/oauth-provider'
import { describe, expect, it } from 'vitest'
import { components } from '../_generated/api'
import authSchema from '../betterAuth/schema'
import { tables as generated } from '../betterAuth/schema.generated'
import { takeScans } from './env.setup'
import { newT } from './helpers.setup'

type Declared = Record<
  string,
  { fields?: unknown; indexes?: readonly { fields: readonly string[]; unique?: boolean }[] }
>

/** The unique indexes of several fields that `tables` declares, each as
 * `table (fields)`. */
const compoundUnique = (tables: Declared) =>
  Object.entries(tables).flatMap(([name, table]) =>
    (table.indexes ?? [])
      .filter((index) => index.unique && index.fields.length > 1)
      .map((index) => `${name} (${index.fields.join(', ')})`),
  )

describe('unique indexes of several fields, which the Convex adapter checks only on create', () => {
  /* A release that declares another fails here. The adapter checks such an
   * index when a row is created, through an index of betterAuth/schema.ts
   * that starts with its fields, and refuses any update that changes one of
   * them, so check that the provider never updates those fields. */
  it("are one in the OAuth provider as shipped, a client's link to a resource", () => {
    const provider = oauthProvider({ loginPage: '/sign-in', consentPage: '/consent' })
    expect(compoundUnique(provider.schema)).toEqual(['oauthClientResource (clientId, resourceId)'])
  })
})

describe('the component schema', () => {
  it('keeps every generated account field and index and adds both company lookups', () => {
    const ours = authSchema.tables.account
    const theirs = generated.account
    expect(Object.keys(ours.validator.fields)).toEqual(
      expect.arrayContaining(Object.keys(theirs.validator.fields)),
    )
    expect(ours[' indexes']()).toEqual([
      ...theirs[' indexes'](),
      {
        indexDescriptor: 'providerId_microsoftTenantId',
        fields: ['providerId', 'microsoftTenantId'],
      },
      {
        indexDescriptor: 'providerId_googleHostedDomain',
        fields: ['providerId', 'googleHostedDomain'],
      },
    ])
  })

  it("indexes a client's link to a resource by both fields, as Qivo's lookups read it", () => {
    expect(authSchema.tables.oauthClientResource[' indexes']()).toContainEqual({
      indexDescriptor: 'clientId_resourceId',
      fields: ['clientId', 'resourceId'],
    })
  })
})

describe('the scan check of env.setup.ts', () => {
  /* An adapter release that words its warning differently, or stops giving
   * it, fails here, since the check would then pass every scan. */
  it('records the warning the adapter gives a lookup that no index serves', async () => {
    await newT().query(components.betterAuth.adapter.findMany, {
      model: 'session',
      where: [{ field: 'ipAddress', value: '192.0.2.1' }],
      paginationOpts: { cursor: null, numItems: 1 },
    })
    const found = takeScans()
    expect(found).toHaveLength(1)
    expect(found[0]).toContain('table "session"')
    expect(found[0]).toContain('[ipAddress]')
  })

  it('records nothing for a lookup an index serves', async () => {
    await newT().query(components.betterAuth.adapter.findMany, {
      model: 'session',
      where: [{ field: 'userId', value: 'nobody' }],
      paginationOpts: { cursor: null, numItems: 1 },
    })
    expect(takeScans()).toEqual([])
  })
})
