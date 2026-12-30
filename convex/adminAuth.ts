/* Platform-operator auth actions — admin-auth-actions' successor (the edge
 * function needed the service role; Convex needs actions because createUser
 * hashes passwords and requestPasswordReset mints tokens).
 *
 * Gate: actions run outside the db, so the platformQuery pattern is said as
 * an internal query the caller's identity propagates into — operatorCheck,
 * run by the platformAction wrapper (lib/functions.ts) BEFORE every handler
 * here, throwing the edge's 403 sentence and handing the handler
 * ctx.operator. Better Auth adds its own second fence on ban/unban: adminMiddleware
 * wants a SESSION whose user carries role 'admin' (the operator's BA user is
 * set so at enrolment — seed.ts / admin.addOperator), and the headers from
 * getAuth carry that session. `npx convex run` has no session, so ban/unban
 * are console-only; recoveryLink/createBreakGlass use headerless endpoints
 * and also work under `npx convex run --identity` on dev deployments.
 *
 * Email → seat resolution, ported from the edge's post-0081 rules: one
 * address can hold SEVERAL profiles — a home seat plus a guest seat per
 * organization that invited it. profilesByEmail reads them all in created_at
 * order; the "owning" seat is the first non-guest one (home first), falling
 * back to the first guest.
 *
 * Every action writes its platform_audit_log row (model/admin.audit) with the
 * operator's Better Auth email as actor. delete_orphan is absent from the
 * console and lives on as the deleteOrphanLogin internal
 * mutation, run through the private with-deployment helper (see below). */

import { makeFunctionReference } from 'convex/server'
import { type ObjectType, v } from 'convex/values'
import { components, internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from './_generated/server'
import { internalMutation, internalQuery } from './_generated/server'
import { authComponent, createAuth, createCaptureAuth, type RecoveryCapture } from './auth'
import { claimSeatsForLogin } from './identity'
import { assertOrgAvailable } from './lib/billingAccess'
import { byId } from './lib/db'
import { refuseDemoFeature } from './lib/demo'
import { asciiEmail, PASSWORD_ADDR, unicodeEmail } from './lib/email'
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  type PlatformOperator,
  platformAction,
  require,
  rule,
} from './lib/functions'
import { limitedEmail } from './lib/limitRules'
import { DEFAULT_MESSAGE_RETENTION_DAYS } from './lib/limits'
import { named } from './lib/nameKey'
import { signInRequirement } from './lib/signInPolicy'
import { audit } from './model/admin'
import { newUuid } from './model/orgs'
import { assertNameShape, cleanName, organizationSeat } from './model/people'
import { clearPreferences } from './model/preferences'
import { forgetSignIns } from './model/usage'

/* Web Crypto exists in the Convex isolate; convex/tsconfig's lib is ESNext
 * only, which does not declare the global (same move as model/orgs). */
declare const crypto: { randomUUID(): string }

/* ------------------------------------------------------------------- gates */

/* The platform fence, evaluated with the CALLER's identity (it propagates
 * into runQuery). Fail-closed: no identity and no platform_admins row get the
 * same sentence — the edge's 403. */
export const operatorCheck = internalQuery({
  args: {},
  handler: async (ctx): Promise<{ auth_user_id: string }> => {
    refuseDemoFeature()
    const identity = await ctx.auth.getUserIdentity()
    if (identity === null) throw forbidden('Qivo IT administrators only')
    const operator = await ctx.db
      .query('platform_admins')
      .withIndex('by_auth_user', (q) => q.eq('auth_user_id', identity.subject))
      .unique()
    if (operator === null) throw forbidden('Qivo IT administrators only')
    return { auth_user_id: identity.subject }
  },
})

/* The gate + the audit-trail email resolution both moved into the
 * platformAction wrapper (lib/functions.ts) — handlers read ctx.operator,
 * the SQL's coalesce((select u.email from auth.users …), ''). */
type OperatorActionCtx = ActionCtx & { operator: PlatformOperator }

/* ----------------------------------------------------------------- lookups */

type SeatRow = {
  id: string
  org_id: string
  auth_user_id: string | null
  org_role: string
  name: string
  email: string | null
}

const seatRow = (p: Doc<'profiles'>): SeatRow => ({
  id: p.id,
  org_id: p.org_id,
  name: p.name,
  email: p.email ?? null,
  auth_user_id: p.auth_user_id ?? null,
  org_role: p.org_role,
})

/* Seats in created_at order (0081: home seat first in). */
function seatRows(rows: Doc<'profiles'>[]): SeatRow[] {
  rows.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
  return rows.map(seatRow)
}

/* Seat `profile_id`, or null when there is none. */
export const seatById = internalQuery({
  args: { profile_id: v.string() },
  handler: async (ctx, { profile_id }): Promise<SeatRow | null> => {
    const p = await organizationSeat(ctx, profile_id)
    return p && seatRow(p)
  },
})

/* All seats carrying the address. */
export const profilesByEmail = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }): Promise<SeatRow[]> =>
    seatRows(
      await ctx.db
        .query('profiles')
        .withIndex('by_email', (q) => q.eq('email', email))
        .collect(),
    ),
})

/* All seats login `auth_user_id` holds. */
export const seatsOfLogin = internalQuery({
  args: { auth_user_id: v.string() },
  handler: async (ctx, { auth_user_id }): Promise<SeatRow[]> =>
    seatRows(
      await ctx.db
        .query('profiles')
        .withIndex('by_auth', (q) => q.eq('auth_user_id', auth_user_id))
        .collect(),
    ),
})

const owningSeat = (all: SeatRow[]): SeatRow | null =>
  all.find((p) => p.org_role !== 'guest') ?? all[0] ?? null

/* An address to look a login or seat up by, in the form Qivo stores
 * (lib/email.ts asciiEmail). */
const lookupEmail = (raw: string): string => {
  const email = asciiEmail(raw)
  require(email !== '', badRequest('email required'))
  return email
}

type ComponentUser = { _id: string; name: string; email: string }

/* The login whose address is `email`, the stored form of `raw`
 * (lookupEmail), or null. A login keeps the address its sign-in gave it,
 * which for a provider sign-in can hold a Unicode domain that profiles store
 * in punycode. So the login is looked up in the stored form, with its domain
 * written back in Unicode (unicodeEmail), and as typed, lowercased, for a
 * login whose Unicode is not in the form unicodeEmail writes. A login counts
 * only when its own stored form is that address, so a caller acts on the
 * address the login really has. */
async function loginByAddress(
  ctx: Pick<ActionCtx, 'runQuery'>,
  email: string,
  raw: string,
): Promise<ComponentUser | null> {
  const spellings = [...new Set([email, unicodeEmail(email), raw.trim().toLowerCase()])]
  let user: ComponentUser | null = null
  for (const value of spellings) {
    const found = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'user',
      where: [{ field: 'email', value }],
    })) as ComponentUser | null
    if (found !== null && asciiEmail(found.email) === email) user ??= found
  }
  return user
}

/* Whom a recovery link resets, as the server found the login: the seat's
 * name when the action came through a seat and the login's otherwise, and
 * the login's address. */
type LinkRecipient = { name: string; email: string }

/* A login an action acts on, whom it is, and the seat its audit row names,
 * or null. */
type NamedLogin = { login: ComponentUser; to: LinkRecipient; seat: SeatRow | null }

async function loginById(
  ctx: Pick<ActionCtx, 'runQuery'>,
  authUserId: string,
): Promise<ComponentUser> {
  const login = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: 'user',
    where: [{ field: '_id', value: authUserId }],
  })) as ComponentUser | null
  if (login === null) throw notFound('that login no longer exists')
  return login
}

/* The login a console row names, or null when the row names none, as a
 * console loaded before rows named their login does; the action then finds
 * the login by its address. A row for a login with no organization names the
 * login by its id, and its audit row names the owning seat among the seats
 * the login holds, if any. A seat's row names the seat, so that the action
 * reaches the login the seat holds now and the audit row names that seat.
 *
 * The address the row showed must still be the seat's, or the login's for a
 * login with no seat. A console that kept a seat as it was can show a seat
 * id that a removal freed and another person's seat took, since a seat's id
 * may come from the client, and acting on it would ban or reset someone the
 * operator did not pick. A seat with a login keeps its address, so a renamed
 * person still matches. */
async function rowLogin(
  ctx: Pick<ActionCtx, 'runQuery'>,
  row: { email: string; auth_user_id?: string; profile_id?: string },
): Promise<NamedLogin | null> {
  require(row.auth_user_id === undefined || row.profile_id === undefined, badRequest(
    'name a login or a seat, not both',
  ))
  const shown = (address: string | null) =>
    require(address !== null && asciiEmail(address) === asciiEmail(row.email), conflict(
      'this row is out of date, because its seat or login now has another address. Refresh the page and try again.',
      'row_out_of_date',
    ))
  if (row.profile_id !== undefined) {
    const seat = await ctx.runQuery(internal.adminAuth.seatById, { profile_id: row.profile_id })
    if (seat === null) throw notFound('that seat no longer exists')
    shown(seat.email)
    if (seat.auth_user_id === null) throw notFound('that seat has no login')
    const login = await loginById(ctx, seat.auth_user_id)
    return { login, to: { name: seat.name, email: login.email }, seat }
  }
  if (row.auth_user_id === undefined) return null
  const login = await loginById(ctx, row.auth_user_id)
  shown(login.email)
  const seats = await ctx.runQuery(internal.adminAuth.seatsOfLogin, {
    auth_user_id: row.auth_user_id,
  })
  return { login, to: { name: login.name, email: login.email }, seat: owningSeat(seats) }
}

/* ------------------------------------------------------------------- audit */

/* The audit row of an operator action that runs as an action, which cannot
 * write it itself: a recovery link, or a ban or its end. */
export const logAction = internalMutation({
  args: {
    actor_auth_id: v.optional(v.string()),
    actor_email: v.string(),
    action: v.union(v.literal('recovery_link'), v.literal('ban'), v.literal('unban')),
    target_org_id: v.optional(v.string()),
    target_profile_id: v.optional(v.string()),
    detail: v.any(),
  },
  handler: async (ctx, args) => {
    await audit(ctx, {
      actor_email: args.actor_email,
      action: args.action,
      actor_auth_id: args.actor_auth_id,
      target_org_id: args.target_org_id,
      target_profile_id: args.target_profile_id,
      detail: args.detail as Record<string, unknown>,
    })
  },
})

/* ----------------------------------------------------------- recovery link */

/* The one-shot capture: a Better Auth instance whose sendResetPassword writes
 * into a per-action ref (auth.ts createCaptureAuth). requestPasswordReset is
 * headerless-safe (originCheck skips without a request) and awaits the
 * callback inline; an email with no user returns success WITHOUT invoking it
 * (anti-enumeration), and callback exceptions are swallowed by Better Auth —
 * so a still-null url is the one honest signal that no link was made. */
async function mintRecoveryLink(ctx: ActionCtx, email: string): Promise<RecoveryCapture> {
  const captured: RecoveryCapture = { url: null }
  const auth = createCaptureAuth(ctx, captured)
  await auth.api.requestPasswordReset({
    // ?reset=1 is the AuthGate's reset-landing marker (AuthGate.tsx): Better
    // Auth appends &token=<t> to it, and without the marker the gate strips
    // the token and shows plain sign-in — the link would be a dud.
    body: { email, redirectTo: `${process.env.SITE_URL}/app?reset=1` },
  })
  return captured
}

/* A reset link, whom it resets, and its audit row's address and seat. */
type Recovery = { link: string; to: LinkRecipient; email: string; seat: SeatRow | null }

/* The link for the login with the address, mapped to the edge's 404 sentence
 * when there is none, and the address's owning seat. */
async function addressRecovery(ctx: ActionCtx, raw: string): Promise<Recovery> {
  const email = lookupEmail(raw)
  const { url, user_id } = await mintRecoveryLink(ctx, email)
  if (url === null) throw notFound('no login found for that email')
  const login = await loginById(ctx, user_id ?? '')
  const seat = owningSeat(await ctx.runQuery(internal.adminAuth.profilesByEmail, { email }))
  return { link: url, to: { name: login.name, email: login.email }, email, seat }
}

/* The link for the login a row names itself, and its seat. Better Auth
 * finds the login to reset by an address, and its password routes take only
 * the addresses PASSWORD_ADDR describes. A login whose address they refuse,
 * which only a Google or Microsoft sign-in makes, gets no link, and so does
 * one that its own address does not find. Neither gets another login's link,
 * as the punycode spelling of a Unicode address would give. */
async function loginRecovery(ctx: ActionCtx, { login, to, seat }: NamedLogin): Promise<Recovery> {
  if (!PASSWORD_ADDR.test(login.email))
    throw rule(
      "this login's address cannot get a password login, so it has no recovery link. A Google or Microsoft sign-in made the login, and the person signs in that way.",
    )
  const minted = await mintRecoveryLink(ctx, login.email)
  if (minted.url === null || minted.user_id !== login._id)
    throw rule(
      "Qivo's password reset does not find this login under its address, so it made no recovery link for it.",
    )
  return { link: minted.url, to, email: login.email, seat }
}

/* The arguments of an action on a login: its address, and the login or seat
 * the console row names (rowLogin). */
const loginArgs = {
  email: v.string(),
  auth_user_id: v.optional(v.string()),
  profile_id: v.optional(v.string()),
}
type LoginArgs = ObjectType<typeof loginArgs>

/* One-time password-recovery link, returned to the console and never stored,
 * with whom it resets, which the console shows beside it. It is for the
 * login the row names, or without one, for the login with the address. The
 * audit row keeps the address and names the seat.
 * → { link, name, email } */
export const recoveryLink = platformAction({
  args: loginArgs,
  handler: async (ctx, args): Promise<{ link: string } & LinkRecipient> => {
    const named = await rowLogin(ctx, args)
    const { link, to, email, seat } =
      named === null ? await addressRecovery(ctx, args.email) : await loginRecovery(ctx, named)
    await ctx.runMutation(internal.adminAuth.logAction, {
      actor_auth_id: ctx.operator.auth_user_id,
      actor_email: ctx.operator.email,
      action: 'recovery_link',
      ...(seat !== null ? { target_org_id: seat.org_id, target_profile_id: seat.id } : {}),
      detail: { email },
    })
    return { link, ...to }
  },
})

/* ------------------------------------------------------------- ban / unban */

/* Session-bound: banUser/unbanUser run Better Auth's adminMiddleware against
 * the headers getAuth builds from the caller's session. No banExpiresIn ⇒ the
 * ban never expires — the '87600h' idiom's successor — and banUser also
 * revokes the target's live sessions (stronger than GoTrue's ban was). A ban
 * then revokes every access token of the login (revokeLoginAccess), so none
 * issued before it works again after an unban. Its MCP refresh tokens stay,
 * as at sign-out, and issue nothing while the ban lasts
 * (oauthConnections.ts claimIssuance).
 *
 * The login is the one the console row names (rowLogin). Without one, it is
 * the owning seat's, or, when that seat has none, the login with the
 * address. The audit row keeps the address and names the seat that login
 * holds, if any. */
async function setBan(
  ctx: OperatorActionCtx,
  args: LoginArgs,
  ban: boolean,
): Promise<{ ok: boolean }> {
  const { userId, email, seat: target } = await banTarget(ctx, args)
  const { auth, headers } = await authComponent.getAuth(createAuth, ctx)
  if (ban) await auth.api.banUser({ body: { userId }, headers })
  else await auth.api.unbanUser({ body: { userId }, headers })
  await ctx.runMutation(internal.adminAuth.logAction, {
    actor_auth_id: ctx.operator.auth_user_id,
    actor_email: ctx.operator.email,
    action: ban ? 'ban' : 'unban',
    ...(target !== null ? { target_org_id: target.org_id, target_profile_id: target.id } : {}),
    detail: { email },
  })
  if (ban) await revokeLoginAccess(ctx, userId)
  return { ok: true }
}

async function banTarget(
  ctx: OperatorActionCtx,
  args: LoginArgs,
): Promise<{ userId: string; email: string; seat: SeatRow | null }> {
  const named = await rowLogin(ctx, args)
  if (named !== null) return { userId: named.login._id, email: named.login.email, seat: named.seat }
  const email = lookupEmail(args.email)
  const seats = await ctx.runQuery(internal.adminAuth.profilesByEmail, { email })
  const owner = owningSeat(seats)
  const userId = owner?.auth_user_id ?? (await loginByAddress(ctx, email, args.email))?._id
  if (userId === undefined) throw notFound('no login found for that email')
  const seat =
    owner?.auth_user_id === userId ? owner : (seats.find((s) => s.auth_user_id === userId) ?? null)
  return { userId, email, seat }
}

/** Access tokens of a login one revocation step reads. */
const REVOKE_PAGE = 500

/* Revokes every access token of login `authUserId` that is still valid. A
 * ban ends the login's sessions, and with them the tokens issued in each,
 * but a token a refresh issued after its session had already ended, by a
 * sign-out or the nightly cleanup of expired sessions (authRetention.ts),
 * belongs to no session left to end. The ban refuses those while it lasts
 * (oauthAccess.ts lookupAccess); this keeps them refused after an
 * unban. Each page is its own transaction, and the ban holds already. */
async function revokeLoginAccess(ctx: ActionCtx, authUserId: string) {
  const now = Date.now()
  let cursor: string | null = null
  do
    cursor = await ctx.runMutation(components.betterAuth.oauth.revokeAccessTokens, {
      userId: authUserId,
      now,
      cursor,
      numItems: REVOKE_PAGE,
    })
  while (cursor !== null)
}

export const banUser = platformAction({
  args: loginArgs,
  handler: (ctx, args): Promise<{ ok: boolean }> => setBan(ctx, args, true),
})

export const unbanUser = platformAction({
  args: loginArgs,
  handler: (ctx, args): Promise<{ ok: boolean }> => setBan(ctx, args, false),
})

/* ------------------------------------------------------------- break-glass */

async function assertBreakGlass(ctx: QueryCtx, org_id: string, email: string) {
  refuseDemoFeature()
  const clash = await ctx.db
    .query('profiles')
    .withIndex('by_email', (q) => q.eq('email', email))
    .first()
  if (clash !== null) throw conflict('a member with that email already exists', 'member_exists')
  if (!(await byId(ctx, 'organizations', org_id))) throw notFound('organization not found')
  await assertOrgAvailable(ctx, org_id)
  const requirement = await signInRequirement(ctx, { org_id, email })
  if (requirement.method !== 'any')
    throw rule('Use an address outside the company domain for the recovery admin.')
}

export const checkBreakGlass = internalQuery({
  args: { org_id: v.string(), email: v.string() },
  handler: async (ctx, { org_id, email }) => {
    await assertBreakGlass(ctx, org_id, email)
    return null
  },
})

/* "Creates a new org-admin member with a login and returns a one-time
 * recovery link. Use when nobody in the organization can sign in; hand the
 * link to the customer out-of-band and have them remove the account
 * afterwards." (console copy, verbatim contract)
 *
 * Order vs the edge: login first (headerless createUser — the one admin route
 * allowed without a session; the throwaway password dies in this frame), then
 * ONE mutation inserting the profile, claiming the seat explicitly
 * (claimSeatsForLogin — the on-auth-signup trigger's successor, same
 * transaction) and auditing. If the mutation refuses (race, missing
 * org), the just-minted login is compensated away so no orphan survives.
 * → { link, name, email }, with the new login's name and address */
export const createBreakGlass = platformAction({
  args: { org_id: v.string(), email: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ link: string } & LinkRecipient> => {
    require(args.org_id !== '' && args.email.trim() !== '', badRequest('org_id and email required'))
    const email = limitedEmail(args.email, 'that does not look like an email address')
    await ctx.runQuery(internal.adminAuth.checkBreakGlass, { org_id: args.org_id, email })
    const name = cleanName(args.name ?? '') || 'Recovery Admin'
    assertNameShape(name)
    const auth = createAuth(ctx)
    const { user } = await auth.api.createUser({
      body: {
        email,
        // never known to anyone: the recovery link is the only way in
        password: crypto.randomUUID() + crypto.randomUUID(),
        name,
        // spreads onto the user row — a verified login, no confirmation mail.
        // NOT role admin: the customer gets an ORG admin seat, not platform rights.
        data: { emailVerified: true },
      },
    })
    try {
      await ctx.runMutation(internal.adminAuth.insertBreakGlass, {
        org_id: args.org_id,
        email,
        name,
        auth_user_id: user.id,
        actor: { auth_user_id: ctx.operator.auth_user_id, email: ctx.operator.email },
      })
    } catch (e) {
      await ctx.runMutation(internal.adminAuth.removeAuthUser, { auth_user_id: user.id })
      throw e
    }
    const { url } = await mintRecoveryLink(ctx, email)
    if (url === null) throw notFound('no login found for that email')
    return { link: url, name: user.name, email: user.email }
  },
})

/* A seat or a sign-in requirement can appear while the login is being
 * created. Check both again in the transaction that grants access. */
export const insertBreakGlass = internalMutation({
  args: {
    org_id: v.string(),
    email: v.string(),
    name: v.string(),
    auth_user_id: v.string(),
    actor: v.object({ auth_user_id: v.string(), email: v.string() }),
  },
  handler: async (ctx, a): Promise<{ profile_id: string }> => {
    const email = limitedEmail(a.email, 'that does not look like an email address')
    await assertBreakGlass(ctx, a.org_id, email)
    const now = new Date().toISOString()
    const id = newUuid()
    await ctx.db.insert('profiles', {
      id,
      org_id: a.org_id,
      email,
      ...named(a.name),
      initials: 'RA',
      color: '#DC2626',
      org_role: 'admin',
      active: true,
      kind: 'person',
      message_retention_days: DEFAULT_MESSAGE_RETENTION_DAYS,
      created_at: now,
    })
    // Claiming also schedules the new active member's billing recount.
    const claimed = await claimSeatsForLogin(ctx, {
      userId: a.auth_user_id,
      email,
      emailVerified: true,
    })
    require(claimed === 1, rule('Could not create the recovery admin.'))
    await audit(ctx, {
      actor_auth_id: a.actor.auth_user_id,
      actor_email: a.actor.email,
      action: 'create_break_glass',
      target_org_id: a.org_id,
      target_profile_id: id,
      detail: { email, name: a.name },
    })
    return { profile_id: id }
  },
})

/* ----------------------------------------------------------- delete orphan */

/* Adapter-level removal of a Better Auth user and every row keyed by its id
 * (auth.api.removeUser needs an admin session; internal mutations have
 * none). That covers its accounts and the MCP OAuth provider's consents in
 * the same transaction, and its sessions, OAuth access and refresh tokens
 * and roadmap undo receipts in bounded steps (purgeLoginTokens). The app side
 * also loses the login's preferences, appearance settings and custom backgrounds, which
 * only that login could use, and its notification setting, session rows and
 * delivery records (notifications.ts forgetLogin), whose session rows go
 * there because the session purge here runs no session delete trigger.
 * Verification rows are keyed by identifier, not
 * userId, and expire on their own, as removeUser leaves them too. An OAuth
 * client registered while the login was signed in keeps its row, because
 * other logins may hold grants through the same client. */
async function removeAuthUserRows(ctx: MutationCtx, userId: string): Promise<void> {
  await clearPreferences(ctx, userId)
  await ctx.runMutation(internal.appearance.clearForDeletedLogin, { auth_user_id: userId })
  await ctx.runMutation(internal.notifications.forgetLogin, { auth_user_id: userId })
  await forgetSignIns(ctx, userId)
  for (const model of ['oauthConsent', 'account'] as const) {
    let cursor: string | null = null
    for (;;) {
      const res = (await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
        input: { model, where: [{ field: 'userId', value: userId }] },
        paginationOpts: { numItems: 100, cursor },
      })) as { isDone: boolean; continueCursor: string }
      if (res.isDone) break
      cursor = res.continueCursor
    }
  }
  await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
    input: { model: 'user', where: [{ field: '_id', value: userId }] },
  })
  await purgeTokenRows(ctx, userId)
}

/* Rows a login piles up. Better Auth keeps an expired session until someone
 * presents it or the nightly cleanup deletes it, and every MCP token refresh
 * adds an access token and a refresh token, keeping the used refresh token
 * as revoked, until the nightly cleanup deletes the spent ones
 * (authRetention.ts). Roadmap undo receipts expire within a day but allow
 * 1,000 per session key. */
const LOGIN_TOKEN_MODELS = ['session', 'oauthAccessToken', 'oauthRefreshToken'] as const

/** Size of one token purge step. Tests lower it. */
export const LOGIN_PURGE = {
  /** Session and token rows one step deletes at most, far below Convex's
   * write limits. */
  rows: 2000,
  /** Roadmap undo receipts one step deletes at most. A receipt's changes
   * have no cap below Convex's 1 MiB document limit, so 8 keep a step's
   * reads under half of the 16 MiB a transaction may read. */
  receipts: 8,
}

const purgeLoginTokensRef = makeFunctionReference<'mutation', { auth_user_id: string }, null>(
  'adminAuth:purgeLoginTokens',
)

/* Deletes up to LOGIN_PURGE.rows of a deleted login's sessions and tokens,
 * then up to LOGIN_PURGE.receipts of its roadmap undo receipts, and schedules
 * the next step while any remain. They grant nothing once the user row is
 * gone: Better Auth answers no session for a missing user, and
 * oauthAccess.lookupAccess requires the user. */
async function purgeTokenRows(ctx: MutationCtx, userId: string): Promise<void> {
  let left = LOGIN_PURGE.rows
  const more = () => ctx.scheduler.runAfter(0, purgeLoginTokensRef, { auth_user_id: userId })
  for (const model of LOGIN_TOKEN_MODELS) {
    for (;;) {
      if (left <= 0) {
        await more()
        return
      }
      const res = (await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
        input: { model, where: [{ field: 'userId', value: userId }] },
        paginationOpts: { numItems: left, cursor: null },
      })) as { count: number; isDone: boolean }
      // never let an adapter change turn a bounded step into an endless one
      require(Number.isSafeInteger(res.count) &&
        res.count >= 0 &&
        (res.isDone || res.count > 0), rule('Invalid token purge result'))
      left -= res.count
      if (res.isDone) break
    }
  }
  if (left <= 0) {
    await more()
    return
  }
  const receipts = await ctx.db
    .query('roadmap_history')
    .withIndex('by_owner_session', (q) => q.eq('auth_user_id', userId))
    .take(LOGIN_PURGE.receipts + 1)
  for (const row of receipts.slice(0, LOGIN_PURGE.receipts)) await ctx.db.delete(row._id)
  if (receipts.length > LOGIN_PURGE.receipts) await more()
}

/** One step of a deleted login's token purge (removeAuthUserRows). Safe to
 * run twice or for a login whose rows are already gone. Refuses a login that
 * still exists, so a mistaken run cannot sign anyone out. */
export const purgeLoginTokens = internalMutation({
  args: { auth_user_id: v.string() },
  handler: async (ctx, { auth_user_id }) => {
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: 'user',
      where: [{ field: '_id', value: auth_user_id }],
    })
    require(user === null, rule('That login still exists; delete it with deleteOrphanLogin'))
    await purgeTokenRows(ctx, auth_user_id)
    return null
  },
})

/* createBreakGlass's compensation arm — no fences, no audit: the login it
 * removes was minted a moment ago by the same action and never handed out. */
export const removeAuthUser = internalMutation({
  args: { auth_user_id: v.string() },
  handler: async (ctx, { auth_user_id }) => {
    await removeAuthUserRows(ctx, auth_user_id)
  },
})

/* Sign-up leftovers: a login no profile references. Cut from the console;
 * the edge's 20-page listUsers walk becomes one indexed lookup. A platform
 * operator's login is refused too, because its platform_admins row would
 * outlive it and admin:removeOperator owns the last-operator guard. Name the
 * deployment with the private helper, which refuses to run without the
 * target's key, because a bare `npx convex run` lands on the deployment in
 * .env.local. TARGET is development, staging or production:
 *   "${QIVO_INTERNAL_DIR:-$HOME/projects/qivo-internal}/scripts/with-deployment" \
 *     TARGET npx convex run adminAuth:deleteOrphanLogin '{"email":"…"}'
 * The demo backend's stored key cannot run internal functions, so on the
 * demo the private with-temp-deploy-key helper runs it with a short-lived key
 * (qivo-internal docs/public-demo-operations.md):
 *   "${QIVO_INTERNAL_DIR:-$HOME/projects/qivo-internal}/scripts/with-temp-deploy-key" \
 *     demo --allow deployment:functions:runInternalMutations --purpose orphan-login -- \
 *     npx convex run adminAuth:deleteOrphanLogin '{"email":"…"}' */
export const deleteOrphanLogin = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, args) => {
    const email = lookupEmail(args.email)
    const user = await loginByAddress(ctx, email, args.email)
    if (user === null) throw notFound('no auth account with that email')
    /* ANY profile — home or guest — means this login is not an orphan; the
     * by_auth probe is belt-and-braces for a seat whose email moved on. */
    const byEmail = await ctx.db
      .query('profiles')
      .withIndex('by_email', (q) => q.eq('email', email))
      .first()
    const byAuth = await ctx.db
      .query('profiles')
      .withIndex('by_auth', (q) => q.eq('auth_user_id', user._id))
      .first()
    if (byEmail !== null || byAuth !== null) {
      throw conflict('that login belongs to a member, so remove the member instead', 'login_in_use')
    }
    const operator = await ctx.db
      .query('platform_admins')
      .withIndex('by_auth_user', (q) => q.eq('auth_user_id', user._id))
      .first()
    if (operator !== null) {
      throw conflict(
        'that login is a Qivo IT administrator; run admin:removeOperator first',
        'operator_login',
      )
    }
    await removeAuthUserRows(ctx, user._id)
    await audit(ctx, { actor_email: 'cli', action: 'delete_orphan', detail: { email } })
  },
})
