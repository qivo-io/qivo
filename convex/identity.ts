/* Login ↔ seat linking. A Better Auth user is the LOGIN (component tables,
 * never mirrored); a profile is a per-org SEAT, possibly unclaimed.
 *
 * A claim accepts the invitation only after the login proves its address
 * and satisfies the organization's sign-in requirement. */

import { v } from 'convex/values'
import { components } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { internalMutation } from './_generated/server'
import { requireLiveAuthUser } from './lib/authUser'
import { markBillingMembershipChanged } from './lib/billableUsers'
import { deletionBegun, isHomeSeat, pendingInvitations, pendingWorkHome } from './lib/billingAccess'
import { byId, usedMoreThan } from './lib/db'
import { isDemoDeployment, refuseDemoFeature } from './lib/demo'
import { asciiEmail } from './lib/email'
import { authedMutation, require, rule, sessionQuery } from './lib/functions'
import { cutText, DEFAULT_MESSAGE_RETENTION_DAYS, LIMITS } from './lib/limits'
import { named } from './lib/nameKey'
import { needsCompany, seatAccess } from './lib/signInPolicy'
import { enrollOrganization } from './model/billing'
import { sameReference } from './model/deletedItems'
import {
  cleanOrgName,
  createStarterLabels,
  createStarterTeam,
  generateSlug,
  insertOrgRows,
  leaveAllTeams,
  nameInitials,
  newOrgDefaults,
  newUuid,
} from './model/orgs'
import { byClaimOrder, cleanName } from './model/people'
import { syncLeads } from './model/projectNav'

const seatsOf = (ctx: QueryCtx, authUserId: string) =>
  ctx.db
    .query('profiles')
    .withIndex('by_auth', (q) => q.eq('auth_user_id', authUserId))
    .collect()

/* A Viewer can still have User grants from before the demotion. A guest
 * has no Viewer ceiling, so enforce it on both copies of a grant while a
 * restore can hold it in the live table and in Deleted items at once. */
async function keepViewerAccess(ctx: MutationCtx, seat: Doc<'profiles'>) {
  const incomplete = () =>
    rule('Qivo could not finish checking this invitation’s access. Contact support@qivo.io.')
  let checked = 0
  async function* bounded<T>(rows: AsyncIterable<T>) {
    for await (const row of rows) {
      if (checked++ % 32 === 0 && (await usedMoreThan(ctx, 0.75))) throw incomplete()
      yield row
    }
  }
  const grants = ctx.db
    .query('project_access')
    .withIndex('by_profile', (q) => q.eq('profile_id', seat.id))
  for await (const grant of bounded(grants)) {
    if (grant.level === 'user') await ctx.db.patch(grant._id, { level: 'viewer' })
  }

  const items = new Map<string, Doc<'deleted_items'> | null>()
  async function retained(id: string) {
    const cached = items.get(id)
    if (cached !== undefined) return cached
    const item = await byId(ctx, 'deleted_items', id)
    const kept = item && item.state !== 'purging' && sameReference(seat, item) ? item : null
    items.set(id, kept)
    return kept
  }
  const stored = ctx.db
    .query('deleted_rows')
    .withIndex('by_org_table_profile', (q) =>
      q.eq('org_id', seat.org_id).eq('table', 'project_access').eq('row.doc.profile_id', seat.id),
    )
  for await (const { _id, row, item_id } of bounded(stored)) {
    if (row.table !== 'project_access') throw incomplete()
    if (row.doc.level === 'user' && (await retained(item_id))) {
      await ctx.db.patch(_id, { row: { ...row, doc: { ...row.doc, level: 'viewer' } } })
    }
  }

  const leads = ctx.db
    .query('deleted_rows')
    .withIndex('by_org_lead', (q) => q.eq('org_id', seat.org_id).eq('lead_id', seat.id))
  for await (const { _id, row, item_id } of bounded(leads)) {
    if (row.table !== 'projects' || row.doc.lead_id !== seat.id) throw incomplete()
    const item = await retained(item_id)
    if (!item) continue
    const doc = { ...row.doc, lead_id: undefined }
    await ctx.db.patch(_id, { lead_id: undefined, row: { ...row, doc } })
    // A restore may already have written the lead's navigation rows. Its
    // reveal will no longer find this lead to bring those rows in line.
    if (item.state === 'restoring') {
      await syncLeads(ctx, doc.id, [seat.id], async (id) => {
        if (id === doc.id) return doc
        const parent = await byId(ctx, 'projects', id)
        if (parent) return parent
        const root = await ctx.db
          .query('deleted_rows')
          .withIndex('by_row', (q) => q.eq('table', 'projects').eq('row_id', id))
          .unique()
        return root?.item_id === item_id && root.row.table === 'projects' ? root.row.doc : null
      })
    }
  }
}

/* Claim in invitation order. A deactivated invitation waits until it is
 * active again, so it cannot give the login a home it cannot open. */
export async function claimSeatsForLogin(
  ctx: MutationCtx,
  { userId, email, emailVerified }: { userId: string; email: string; emailVerified: boolean },
): Promise<number> {
  // Demo ownership is linked directly by its private seed. Never discover
  // another sandbox's seats by an email claim, even after an auth miswrite.
  if (isDemoDeployment()) return 0
  // 0085: "an unconfirmed address proves nothing about its owner"
  if (!emailVerified) return 0
  // the form invitations store (lib/email.ts), so a provider's Unicode
  // domain finds the seat invited under its punycode one
  const em = asciiEmail(email)
  const waiting = (await pendingInvitations(ctx, em).collect()).sort(byClaimOrder)
  let adopted = 0
  let pendingHome = false
  let changedOrgId: string | undefined
  for (const seat of waiting) {
    // re-read per seat: earlier adoptions in this loop must count (SQL loop semantics)
    const mine = await seatsOf(ctx, userId)
    // claim_my_seats' not-exists clause: a login never holds two seats in one org
    if (mine.some((p) => p.org_id === seat.org_id)) continue
    if (await deletionBegun(ctx, seat.org_id)) continue
    const access = await seatAccess(ctx, seat, userId)
    if (!access.allowed) {
      // An earlier invitation keeps its home priority until the required sign-in.
      pendingHome ||= seat.org_role !== 'guest'
      continue
    }
    // one HOME seat per login: a second non-guest adoption becomes a guest seat
    const hasHome = pendingHome || mine.some((p) => p.org_role !== 'guest')
    const role = seat.org_role !== 'guest' && hasHome ? 'guest' : seat.org_role
    if (role === 'guest' && seat.org_role === 'viewer') await keepViewerAccess(ctx, seat)
    // A role change clears the project-creation right (profiles.update).
    await ctx.db.patch(seat._id, {
      auth_user_id: userId,
      accepted_at: new Date().toISOString(),
      ...(seat.sign_in_method && seat.sign_in_method === access.method
        ? { sign_in_company: access.company }
        : {}),
      ...(role === seat.org_role ? {} : { org_role: role, can_create_projects: undefined }),
    })
    // Guests never belong to teams; nobody is present to refuse a sign-in.
    if (role === 'guest') await leaveAllTeams(ctx, seat)
    adopted += 1
    changedOrgId = seat.org_id
  }
  if (changedOrgId !== undefined) await markBillingMembershipChanged(ctx, changedOrgId, [em])
  return adopted
}

/* Seeds, break-glass, and tests drive the core through this. */
export const claimSeatsInternal = internalMutation({
  args: { userId: v.string(), email: v.string(), emailVerified: v.boolean() },
  handler: async (ctx, args) => claimSeatsForLogin(ctx, args),
})

/* Called first thing at every boot (initStore). Email and emailVerified come
 * from the component's user row — authoritative state, not JWT claims. The
 * login is read without loading Better Auth (lib/authUser.ts), and a caller
 * without a live session is refused. */
export const claimMySeats = authedMutation({
  args: {},
  handler: async (ctx) => {
    const user = await requireLiveAuthUser(ctx)
    if (!isDemoDeployment() && user.emailVerified) {
      for (const seat of await seatsOf(ctx, user._id)) {
        if (!seat.active || !needsCompany(seat) || (await deletionBegun(ctx, seat.org_id))) continue
        const { companyToBind } = await seatAccess(ctx, seat, user._id)
        if (companyToBind) {
          await ctx.db.patch(seat._id, {
            sign_in_company: companyToBind,
            sign_in_version: newUuid(),
          })
        }
      }
    }
    return await claimSeatsForLogin(ctx, {
      userId: user._id,
      email: user.email,
      emailVerified: user.emailVerified,
    })
  },
})

type RequiredSignIn = {
  org_id: string
  org_name: string
  email: string
  method: 'microsoft' | 'google'
}

export const requiredSignIns = sessionQuery({
  args: {},
  handler: async (ctx): Promise<RequiredSignIn[]> => {
    const user = ctx.authUser
    if (isDemoDeployment() || user.isAnonymous || !user.emailVerified) return []
    const mine = await seatsOf(ctx, user._id)
    const claimed = new Set(mine.map((seat) => seat.org_id))
    const pending = await pendingInvitations(ctx, user.email).collect()
    const blocked: RequiredSignIn[] = []
    for (const seat of [...mine, ...pending.filter((p) => !claimed.has(p.org_id))]) {
      if (!seat.active || !seat.email || (await deletionBegun(ctx, seat.org_id))) continue
      const { allowed, method } = await seatAccess(ctx, seat, user._id, ctx.sessionId)
      if (allowed || method === 'any') continue
      const org = await byId(ctx, 'organizations', seat.org_id)
      if (org) blocked.push({ org_id: org.id, org_name: org.name, email: seat.email, method })
    }
    return blocked
  },
})

export const companyOrganizationStatus = sessionQuery({
  args: {},
  returns: v.union(
    v.literal('none'),
    v.literal('match'),
    v.literal('returningGuest'),
    v.literal('refresh'),
    v.literal('incomplete'),
  ),
  handler: async (ctx) => {
    const user = ctx.authUser
    if (isDemoDeployment() || user.isAnonymous || !user.emailVerified) return 'none'
    const claimed = new Set<string>()
    const seats = ctx.db
      .query('profiles')
      .withIndex('by_auth', (q) => q.eq('auth_user_id', user._id))
    for await (const seat of seats) {
      if (await deletionBegun(ctx, seat.org_id)) return 'refresh'
      if (
        (seat.active || isHomeSeat(seat)) &&
        (await seatAccess(ctx, seat, user._id, ctx.sessionId)).allowed
      )
        return 'refresh'
      claimed.add(seat.org_id)
    }
    for await (const seat of pendingInvitations(ctx, user.email)) {
      if (claimed.has(seat.org_id) || (await deletionBegun(ctx, seat.org_id))) continue
      if ((await seatAccess(ctx, seat, user._id, ctx.sessionId)).allowed) return 'refresh'
    }
    const { logins, complete } = await ctx.runQuery(components.betterAuth.accounts.companyLogins, {
      userId: user._id,
    })
    // Both sides are ordered by login. Seek past unrelated admins and skip
    // every company login before the next admin in one index read.
    let next = 0
    let checked = 0
    const unavailable = new Set<string>()
    seek: while (next < logins.length) {
      const admins = ctx.db.query('profiles').withIndex('by_role_active_kind_auth', (q) =>
        q
          .eq('org_role', 'admin')
          .eq('active', true)
          .eq('kind', 'person')
          .gte('auth_user_id', logins[next])
          .lte('auth_user_id', logins[logins.length - 1]),
      )
      for await (const admin of admins) {
        if (++checked % 32 === 0 && (await usedMoreThan(ctx, 0.5))) return 'incomplete'
        const id = admin.auth_user_id
        if (!id) continue
        while (logins[next] < id) next++
        if (logins[next] !== id) continue seek
        if (admin.accepted_at === undefined || unavailable.has(admin.org_id)) continue
        if (
          !(await deletionBegun(ctx, admin.org_id)) &&
          (await byId(ctx, 'organizations', admin.org_id))
        )
          return claimed.size ? 'returningGuest' : 'match'
        unavailable.add(admin.org_id)
      }
      break
    }
    return complete ? 'none' : 'incomplete'
  },
})

export const createOrganization = authedMutation({
  args: { name: v.string(), accept_guest: v.optional(v.boolean()) },
  handler: async (ctx, { name, accept_guest }): Promise<string> => {
    refuseDemoFeature()
    const user = await requireLiveAuthUser(ctx)
    // 0118: "the gate every other reader of this address already had"
    require(user.emailVerified, rule('verify your email address before creating an organization'))
    const mine = await seatsOf(ctx, ctx.authUserId)
    require(!mine.some(isHomeSeat), rule('you already belong to an organization'))
    const claimed = new Set(mine.map((seat) => seat.org_id))
    if ((await pendingWorkHome(ctx, user.email, claimed)) && accept_guest !== true)
      throw rule('Confirm that you’ll join as a guest when you accept an earlier invitation.')
    const nm = cleanOrgName(name)
    require(nm !== '', rule('the organization needs a name'))
    // the form every seat stores (lib/email.ts), so canonical lookups find it
    const em = asciiEmail(user.email)
    /* (e) who the provider says this is, before a name is invented from an
     * address; the local part stays the password-path fallback, 'Admin' the
     * last resort. Folded, then cut to a name's length (LIMITS.personName)
     * rather than refused, because the provider chose it. */
    let who = cleanName(user.name)
    if (who === '') who = em.split('@')[0] || 'Admin'
    who = cutText(who, LIMITS.personName.max).trim()
    if (who === '') who = 'Admin'

    const now = new Date().toISOString()
    // Retention follows the person across seats (0112), including a saved
    // Never. With no prior seat, stamp the default: an absent database field
    // means Never.
    const retentionSeats = [
      ...mine,
      ...(await ctx.db
        .query('profiles')
        .withIndex('by_email', (q) => q.eq('email', em))
        .collect()),
    ].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
    const retention =
      retentionSeats.length > 0
        ? retentionSeats[0].message_retention_days
        : DEFAULT_MESSAGE_RETENTION_DAYS
    const orgId = newUuid()
    await insertOrgRows(ctx, {
      id: orgId,
      name: nm,
      slug: await generateSlug(ctx, nm),
      ...newOrgDefaults(now),
    })
    const profileId = newUuid()
    await ctx.db.insert('profiles', {
      id: profileId,
      auth_user_id: ctx.authUserId,
      org_id: orgId,
      email: em,
      ...named(who),
      initials: nameInitials(who),
      color: '#6D7BF2',
      org_role: 'admin',
      active: true,
      kind: 'person',
      message_retention_days: retention,
      accepted_at: now,
      created_at: now,
    })
    await createStarterTeam(ctx, {
      org_id: orgId,
      name: nm,
      leader: { id: profileId, name: who },
      now,
    })
    await createStarterLabels(ctx, { org_id: orgId, now })
    await enrollOrganization(ctx, orgId)
    await markBillingMembershipChanged(ctx, orgId, [em])
    return orgId
  },
})
