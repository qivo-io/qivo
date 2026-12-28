import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, type QueryCtx } from './_generated/server'
import { assertOrgWritable } from './lib/billingAccess'
import { byId } from './lib/db'
import { refuseDemoFeature } from './lib/demo'
import { cleanEmail } from './lib/email'
import {
  adminMutation,
  forbidden,
  loginMemberships,
  orgAction,
  orgQuery,
  platformQuery,
  require,
  rule,
} from './lib/functions'
import { domainPolicy, vWorkMethod, workIdentity } from './lib/signInPolicy'
import { newUuid } from './model/orgs'

declare const AbortSignal: { timeout(milliseconds: number): unknown }
declare function fetch(
  url: string,
  options: { redirect: 'error'; signal: unknown },
): Promise<{ ok: boolean; json(): Promise<unknown> }>

function companyDomain(input: string) {
  const domain = cleanEmail(`a@${input.trim()}`)?.split('@')[1] ?? ''
  require(domain !== '' && domain.split('.').every((label) => label.length <= 63), rule(
    'Enter a company email domain, such as example.com.',
  ))
  return domain
}

async function activeDomains(ctx: QueryCtx, orgId: string) {
  const rows = ctx.db
    .query('sign_in_domains')
    .withIndex('by_org_domain', (q) => q.eq('org_id', orgId))
  const active = []
  for await (const row of rows) {
    if (row.requirement) {
      active.push({ domain: row.domain, method: row.requirement.method, version: row.version })
    }
  }
  return active
}

async function inviteDomains(ctx: QueryCtx, orgId: string) {
  return (await activeDomains(ctx, orgId)).map(({ domain, method }) => ({ domain, method }))
}

export const domains = orgQuery({
  args: {},
  handler: (ctx) => inviteDomains(ctx, ctx.me.org_id),
})

export const operatorDomains = platformQuery({
  args: { org_id: v.string() },
  handler: (ctx, { org_id }) => inviteDomains(ctx, org_id),
})

export const settings = orgQuery({
  args: {},
  handler: async (ctx) => {
    refuseDemoFeature()
    require(ctx.me.org_role === 'admin', forbidden('admin only'))
    const orgId = ctx.me.org_id
    const org = await byId(ctx, 'organizations', orgId)
    const work = await workIdentity(ctx, ctx.authUserId)
    return {
      suggested: org?.sign_in_default ?? null,
      signed_in_with: work?.provider ?? null,
      email_domain: ctx.me.email?.split('@')[1] ?? '',
      google_domain: work?.provider === 'google' ? work.company : null,
      domains: await activeDomains(ctx, orgId),
    }
  },
})

async function microsoftConfirms(domain: string, company: string) {
  try {
    const response = await fetch(
      `https://login.microsoftonline.com/${domain}/v2.0/.well-known/openid-configuration`,
      { redirect: 'error', signal: AbortSignal.timeout(8000) },
    )
    if (!response.ok) return false
    const metadata = await response.json()
    return (
      typeof metadata === 'object' &&
      metadata !== null &&
      'issuer' in metadata &&
      metadata.issuer === `https://login.microsoftonline.com/${company}/v2.0`
    )
  } catch {
    return false
  }
}

const requirementArgs = { domain: v.string(), method: vWorkMethod }

export const requireMethod = orgAction({
  args: requirementArgs,
  handler: async (ctx, { domain: input, method }): Promise<null> => {
    const domain = companyDomain(input)
    const work = await workIdentity(ctx, ctx.auth_user_id)
    require(work && work.provider === method && work.company, rule(
      'Sign in with the selected company account before requiring it for others.',
    ))
    if (method === 'microsoft') {
      require(await microsoftConfirms(domain, work.company), rule(
        'Microsoft could not confirm this domain for your organization. Check the domain and try again.',
      ))
    } else {
      require(work.company === domain, rule(
        'Use the domain confirmed by your Google Workspace account.',
      ))
    }
    return ctx.runMutation(internal.signIn.enable, {
      org_id: ctx.orgId,
      domain,
      method,
      company: work.company,
    })
  },
})

export const enable = internalMutation({
  args: { org_id: v.string(), ...requirementArgs, company: v.string() },
  handler: async (ctx, { org_id, domain, method, company }) => {
    refuseDemoFeature()
    const identity = await ctx.auth.getUserIdentity()
    require(identity, forbidden('not signed in'))
    const { myProfiles } = await loginMemberships(ctx, identity.subject)
    require(myProfiles.get(org_id)?.org_role === 'admin', forbidden('admin only'))
    await assertOrgWritable(ctx, org_id)
    const work = await workIdentity(ctx, identity.subject)
    require(work?.provider === method && work.company === company, forbidden('sign in again'))
    const row = await domainPolicy(ctx, org_id, domain)
    require(!row?.requirement, rule('This domain already has a sign-in requirement.'))
    const fields = { requirement: { method, company }, version: newUuid() }
    if (row) await ctx.db.patch(row._id, fields)
    else await ctx.db.insert('sign_in_domains', { org_id, domain, ...fields })
    return null
  },
})

export const removeDomain = adminMutation({
  args: { domain: v.string(), version: v.string() },
  handler: async (ctx, { domain, version }) => {
    refuseDemoFeature()
    const row = await domainPolicy(ctx, ctx.me.org_id, companyDomain(domain))
    require(row?.requirement && row.version === version, rule(
      'The sign-in settings changed. Check the domain and try again.',
    ))
    await ctx.db.patch(row._id, { requirement: undefined })
    return null
  },
})
