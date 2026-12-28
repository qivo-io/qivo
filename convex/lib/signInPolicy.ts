import { type Infer, v } from 'convex/values'
import { components } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import type { ActionCtx, QueryCtx } from '../_generated/server'
import { asciiEmail } from './email'

export const vWorkMethod = v.union(v.literal('microsoft'), v.literal('google'))
export const vSignInMethod = v.union(v.literal('any'), vWorkMethod)
export type SignInMethod = Infer<typeof vSignInMethod>
type PolicySeat = Pick<
  Doc<'profiles'>,
  'org_id' | 'email' | 'sign_in_method' | 'sign_in_company' | 'sign_in_version'
>
type Requirement = { method: SignInMethod; company?: string; version?: string }
type WorkIdentity = { provider: Infer<typeof vWorkMethod>; company: string }

export function domainPolicy(ctx: QueryCtx, orgId: string, domain: string) {
  return ctx.db
    .query('sign_in_domains')
    .withIndex('by_org_domain', (q) => q.eq('org_id', orgId).eq('domain', domain))
    .unique()
}

export function signInDomain(seat: PolicySeat) {
  return seat.email && asciiEmail(seat.email).split('@')[1]
}

export function needsCompany(seat: PolicySeat) {
  return seat.sign_in_method !== undefined && seat.sign_in_company === undefined
}

export function overridesIndividual(
  seat: PolicySeat,
  { method, company }: NonNullable<Doc<'sign_in_domains'>['requirement']>,
) {
  return (
    (seat.sign_in_method !== undefined && seat.sign_in_method !== method) ||
    (seat.sign_in_company !== undefined && seat.sign_in_company !== company)
  )
}

export async function signInRequirement(ctx: QueryCtx, seat: PolicySeat): Promise<Requirement> {
  const domain = signInDomain(seat)
  const policy = domain ? await domainPolicy(ctx, seat.org_id, domain) : null
  const savedVersion =
    seat.sign_in_version === undefined
      ? policy?.version
      : `${policy?.version ?? ''}:${seat.sign_in_version}`
  if (policy?.requirement && overridesIndividual(seat, policy.requirement))
    return { ...policy.requirement, version: `${savedVersion}:override` }
  const requirement = policy?.requirement ?? {
    method: seat.sign_in_method ?? 'any',
    company: seat.sign_in_company,
  }
  // Credentials issued under a matching domain can already carry savedVersion.
  // Binding or clearing an unbound requirement must also write a fresh version.
  const version = needsCompany(seat) ? `${savedVersion ?? ''}:unbound` : savedVersion
  return { ...requirement, version }
}

export async function workIdentity(
  ctx: Pick<ActionCtx, 'auth' | 'runQuery'>,
  userId: string,
  sessionId?: string,
): Promise<WorkIdentity | null> {
  if (!sessionId) {
    const identity = await ctx.auth.getUserIdentity()
    if (identity?.subject !== userId || typeof identity.sessionId !== 'string') return null
    sessionId = identity.sessionId
  }
  return ctx.runQuery(components.betterAuth.sessions.workIdentity, { sessionId, userId })
}

export async function seatAccess(
  ctx: QueryCtx,
  seat: Doc<'profiles'>,
  userId: string,
  sessionId?: string,
): Promise<Requirement & { allowed: boolean; companyToBind?: string }> {
  const requirement = await signInRequirement(ctx, seat)
  if (requirement.method === 'any') return { ...requirement, allowed: true }
  const work = await workIdentity(ctx, userId, sessionId)
  if (
    work?.provider !== requirement.method ||
    !work.company ||
    (requirement.company !== undefined && requirement.company !== work.company)
  ) {
    return { ...requirement, allowed: false }
  }
  if (
    seat.auth_user_id !== undefined &&
    seat.sign_in_method === work.provider &&
    seat.sign_in_company === undefined
  )
    return { ...requirement, allowed: false, companyToBind: work.company }
  return { ...requirement, company: work.company, allowed: true }
}
