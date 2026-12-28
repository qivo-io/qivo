import { v } from 'convex/values'
import { components, internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import { internalMutation, type MutationCtx, type QueryCtx } from './_generated/server'
import { openSwitchText, sealSwitchText } from './lib/archiveCursorSeal'
import { assertOrgWritable } from './lib/billingAccess'
import { byId } from './lib/db'
import { refuseDemoFeature } from './lib/demo'
import { asciiEmail, cleanEmail } from './lib/email'
import {
  adminMutation,
  forbidden,
  loginMemberships,
  notFound,
  orgAction,
  orgQuery,
  platformQuery,
  require,
  rule,
  sessionMutation,
} from './lib/functions'
import {
  domainPolicy,
  needsCompany,
  overridesIndividual,
  signInDomain,
  signInRequirement,
  vSignInMethod,
  vWorkMethod,
  workIdentity,
} from './lib/signInPolicy'
import { newUuid } from './model/orgs'
import { invitationMethod, organizationSeat } from './model/people'

declare const AbortSignal: { timeout(milliseconds: number): unknown }
declare function fetch(
  url: string,
  options: { redirect: 'error'; signal: unknown },
): Promise<{ ok: boolean; json(): Promise<unknown> }>

export const linkMicrosoft = internalMutation({
  args: {
    orgId: v.optional(v.string()),
    sessionId: v.string(),
    userId: v.string(),
    email: v.string(),
    accountId: v.string(),
    company: v.string(),
    freshAge: v.number(),
  },
  returns: v.union(v.boolean(), v.literal('stale')),
  handler: async (ctx, { orgId, ...link }): Promise<boolean | 'stale'> => {
    refuseDemoFeature()
    if (orgId !== undefined) {
      const mine = await ctx.db
        .query('profiles')
        .withIndex('by_org_auth', (q) => q.eq('org_id', orgId).eq('auth_user_id', link.userId))
        .unique()
      const seat =
        mine ??
        (await ctx.db
          .query('profiles')
          .withIndex('by_org_email', (q) =>
            q.eq('org_id', orgId).eq('email', asciiEmail(link.email)),
          )
          .unique())
      if (!seat?.active || (!mine && seat.auth_user_id !== undefined)) return false
      const { method, company } = await signInRequirement(ctx, seat)
      if (method === 'microsoft' && company !== undefined && company !== link.company) return false
    }
    return ctx.runMutation(components.betterAuth.sessions.linkMicrosoft, link)
  },
})

const SWITCH_LIFETIME = 10 * 60 * 1000

async function individualState(ctx: QueryCtx, seat: Doc<'profiles'>) {
  const { org_id, email } = seat
  const policy = await signInRequirement(ctx, { org_id, email })
  require(policy.method === 'any', rule('A domain requirement controls sign-in for this address.'))
  return JSON.stringify([
    seat.id,
    org_id,
    seat.auth_user_id,
    email,
    seat.sign_in_method,
    seat.sign_in_company,
    seat.sign_in_version,
    policy.version,
  ])
}

async function saveIndividual(
  ctx: MutationCtx,
  seat: Doc<'profiles'>,
  method: Doc<'profiles'>['sign_in_method'],
  company?: string,
) {
  await ctx.db.patch(seat._id, {
    sign_in_method: method,
    sign_in_company: company,
    sign_in_version: method || needsCompany(seat) ? newUuid() : seat.sign_in_version,
  })
  return null
}

export const setIndividual = adminMutation({
  args: { profile_id: v.string(), method: vSignInMethod, expected: vSignInMethod },
  returns: v.union(v.null(), v.object({ ticket: v.string() })),
  handler: async (ctx, { profile_id, method, expected }): Promise<{ ticket: string } | null> => {
    refuseDemoFeature()
    const seat = await organizationSeat(ctx, profile_id)
    require(seat?.org_id === ctx.me.org_id, notFound('person not found'))
    require(seat.kind === 'person' && seat.auth_user_id !== undefined, rule(
      'Choose a person who has joined the organization.',
    ))
    require((seat.sign_in_method ?? 'any') === expected, rule(
      'The sign-in requirement changed. Check the current method and try again.',
    ))
    const state = await individualState(ctx, seat)
    if (method === expected) return null
    const target = await invitationMethod(ctx, seat.org_id, seat.email, method, seat.sign_in_method)
    if (!target || seat._id !== ctx.me._id) return saveIndividual(ctx, seat, target)
    const work = await workIdentity(ctx, ctx.authUserId)
    if (work?.provider === target && work.company)
      return saveIndividual(ctx, seat, target, work.company)
    const ticket = await sealSwitchText([seat._id, target, Date.now(), state].join('\n'))
    return { ticket }
  },
})

export const finishSwitch = sessionMutation({
  args: { ticket: v.string() },
  returns: v.null(),
  handler: async (ctx, { ticket }): Promise<null> => {
    refuseDemoFeature()
    const invalid = rule('This sign-in change is no longer valid. Start again in Settings.')
    const text = ticket.length <= 8192 ? await openSwitchText(ticket) : null
    require(text, invalid)
    const [id, method, time, state] = text.split('\n')
    const issued = Number(time)
    const age = Date.now() - issued
    require(age >= 0 && age < SWITCH_LIFETIME, invalid)
    require(method === 'google' || method === 'microsoft', invalid)
    const key = ctx.db.normalizeId('profiles', id)
    const seat = key && (await ctx.db.get(key))
    require(seat?.kind === 'person' &&
      seat.active &&
      seat.org_role === 'admin' &&
      seat.auth_user_id === ctx.authUserId, invalid)
    require((await individualState(ctx, seat)) === state, invalid)
    await assertOrgWritable(ctx, seat.org_id)
    const work = await ctx.runQuery(components.betterAuth.sessions.workIdentity, {
      userId: ctx.authUserId,
      sessionId: ctx.sessionId,
      createdAfter: issued,
    })
    require(work?.provider === method && work.company, rule(
      'Sign in with the selected work account and try again.',
    ))
    return saveIndividual(ctx, seat, method, work.company)
  },
})

function companyDomain(input: string) {
  const domain = cleanEmail(`a@${input.trim()}`)?.split('@')[1] ?? ''
  require(domain !== '' && domain.split('.').every((label) => label.length <= 63), rule(
    'Enter a company email domain, such as example.com.',
  ))
  return domain
}

async function activeDomains(ctx: QueryCtx, orgId: string, admin?: Doc<'profiles'>) {
  const rows = ctx.db
    .query('sign_in_domains')
    .withIndex('by_org_domain', (q) => q.eq('org_id', orgId))
  const active = []
  const ownDomain = admin && signInDomain(admin)
  for await (const row of rows) {
    if (row.requirement) {
      const keep = admin && row.domain === ownDomain && overridesIndividual(admin, row.requirement)
      active.push({
        domain: row.domain,
        method: row.requirement.method,
        version: row.version,
        ...(keep ? { keep_own_method: true } : {}),
      })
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
      email_domain: signInDomain(ctx.me) ?? '',
      google_domain: work?.provider === 'google' ? work.company : null,
      domains: await activeDomains(ctx, orgId, ctx.me),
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
  args: { domain: v.string(), version: v.string(), keep_own_method: v.optional(v.boolean()) },
  handler: async (ctx, { domain, version, keep_own_method = false }) => {
    refuseDemoFeature()
    const row = await domainPolicy(ctx, ctx.me.org_id, companyDomain(domain))
    const changed = rule('The sign-in settings changed. Check the domain and try again.')
    require(row?.requirement && row.version === version, changed)
    const keep = row.domain === signInDomain(ctx.me) && overridesIndividual(ctx.me, row.requirement)
    require(keep === keep_own_method, changed)
    if (keep) await saveIndividual(ctx, ctx.me, row.requirement.method, row.requirement.company)
    await ctx.db.patch(row._id, { requirement: undefined })
    return null
  },
})
