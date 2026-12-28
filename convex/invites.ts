/* Invitation email for pending seats, shared by the operator console
 * (adminOrgs.ts) and the app's own invitations. The app sends one when an org
 * admin adds a person (profiles.create), corrects a pending person's address
 * or sign-in method, or reactivates a pending person with no delivered
 * invitation to that address in the audit log's 90 days (profiles.update),
 * or when an org admin or project lead invites a new guest (projects.inviteGuest).
 *
 * A seat whose address has a home organization elsewhere will become a guest
 * when claimed, so the letter names it as a guest too.
 *
 * Every attempt is recorded as an 'invite_email' platform audit row before it
 * is sent, with the operator as actor for console sends and 'system' for the
 * app's, whose rows carry channel 'app'.
 * adminPeople.orgDetail shows the newest one for the seat's current address,
 * and deliveries() shows it in the app, so whoever caused an app send sees
 * whether it went out. The app's sends are capped per organization, because
 * any org admin can trigger them and they leave from the shared no-reply
 * address. Past the cap, deliveries() says when the cap frees a send, which
 * sendAgain() then makes. */

import { type Infer, v } from 'convex/values'
import { components, internal } from './_generated/api'
import type { Doc, Id } from './_generated/dataModel'
import type { ActionCtx, MutationCtx, QueryCtx } from './_generated/server'
import { internalAction, internalMutation, internalQuery } from './_generated/server'
import { AUDIT_RETENTION_DAYS } from './auditRetention'
import { canManageProjectUsers } from './lib/access'
import { openInviteText, sealInviteText } from './lib/archiveCursorSeal'
import { deletionBegun } from './lib/billingAccess'
import { byId } from './lib/db'
import { isDemoDeployment, refuseDemoFeature } from './lib/demo'
import { requireSiteUrl } from './lib/deployment'
import {
  badRequest,
  forbidden,
  inviteLandingQuery,
  notFound,
  orgMutation,
  orgQuery,
  rule,
} from './lib/functions'
import { BY_IDS_MAX, INVITE_NOT_HELD, INVITE_SENDING, LIMITS } from './lib/limits'
import { type SignInMethod, signInRequirement, vSignInMethod } from './lib/signInPolicy'
import { sendInviteEmail } from './mail'
import { audit } from './model/admin'
import { newUuid } from './model/orgs'
import { homeElsewhere } from './model/people'
import { countUsage } from './model/usage'

export type InviteResult = { profile_id: string; email: string; sent: boolean }

/* The app schedules the address and explicit method it saw, so a send that
 * a later correction superseded is skipped. A reactivation sends only if
 * the audit log, which keeps 90 days, holds no delivered email to that
 * address (unless_sent). `by` is the profile whose change caused an app send,
 * which deliveries() lets see the outcome. `row` is a send sendAgain()
 * already reserved, so it is sent without reserving another. */
const vInvite = v.object({
  profile_id: v.string(),
  email: v.optional(v.string()),
  method: v.optional(vSignInMethod),
  unless_sent: v.optional(v.boolean()),
  by: v.optional(v.string()),
  row: v.optional(v.id('platform_audit_log')),
})
type ScheduledInvite = Infer<typeof vInvite>

const vActor = v.object({ auth_user_id: v.optional(v.string()), email: v.string() })
type Actor = Infer<typeof vActor>

/* The rolling window of the app's cap (lib/limits.ts
 * LIMITS.invitesPerHour), which counts console sends too. Sends in flight,
 * delivered or uncertain count. Attempts held back by the cap and sends the
 * provider never accepted (refused, or never reached) do not, because no
 * email went out. */
const CAP_WINDOW_MS = 3_600_000

type JoinTarget = {
  seat_id: Id<'profiles'>
  org_id: string
  email: string
  sign_in_method: SignInMethod
  has_account: boolean
}

type InviteTarget = JoinTarget & {
  profile_id: string
  org_name: string
  as_guest: boolean
  by?: string
  row?: Id<'platform_audit_log'>
}

type SendRow = {
  ts: string
  detail: {
    email?: unknown
    sent?: unknown
    limited?: unknown
    settled?: unknown
    uncertain?: unknown
    by?: unknown
  }
}

/* A send that counts toward the cap. It was not held back, and it is still
 * in flight, was delivered, or failed in a way that may have delivered it. */
const countsTowardCap = (r: SendRow) =>
  r.detail.limited !== true &&
  (r.detail.settled !== true || r.detail.sent === true || r.detail.uncertain === true)

/* invite_email rows since `since` for one organization or one seat. */
async function recentSends(
  ctx: QueryCtx,
  by: { org_id: string } | { profile_id: string },
  since: string,
): Promise<SendRow[]> {
  const rows =
    'org_id' in by
      ? ctx.db
          .query('platform_audit_log')
          .withIndex('by_target_org', (q) => q.eq('target_org_id', by.org_id).gt('ts', since))
      : ctx.db
          .query('platform_audit_log')
          .withIndex('by_target_profile', (q) =>
            q.eq('target_profile_id', by.profile_id).gt('ts', since),
          )
  const out: SendRow[] = []
  for await (const row of rows) {
    if (row.action === 'invite_email') out.push(row as SendRow)
  }
  return out
}

/* When organization `orgId`'s hourly cap lets the app send again: null when
 * it may send now, else the instant the oldest counted send that keeps the
 * hour full leaves the window. */
async function capFreesAt(ctx: QueryCtx, orgId: string): Promise<string | null> {
  const now = Date.now()
  const since = new Date(now - CAP_WINDOW_MS).toISOString()
  const counted = (await recentSends(ctx, { org_id: orgId }, since))
    .filter(countsTowardCap)
    .map((r) => r.ts)
    .sort()
  if (counted.length < LIMITS.invitesPerHour.max) return null
  const keeping = counted[counted.length - LIMITS.invitesPerHour.max]
  return new Date(Date.parse(keeping) + CAP_WINDOW_MS).toISOString()
}

/* An active person seat with an address and no login yet. The operator never
 * emails a guest seat. */
const isInvitation = (seat: Doc<'profiles'> | null, operator: boolean): seat is Doc<'profiles'> =>
  seat !== null &&
  seat.email !== undefined &&
  seat.kind === 'person' &&
  seat.auth_user_id === undefined &&
  seat.active &&
  !(operator && seat.org_role === 'guest')

async function joinTarget(
  ctx: QueryCtx,
  seat: Doc<'profiles'>,
  email: string,
): Promise<JoinTarget> {
  const { method } = await signInRequirement(ctx, seat)
  const account =
    method === 'any'
      ? await ctx.runQuery(components.betterAuth.adapter.findOne, {
          model: 'user',
          where: [{ field: 'email', value: email }],
        })
      : null
  return {
    seat_id: seat._id,
    org_id: seat.org_id,
    email,
    sign_in_method: method,
    has_account: account !== null,
  }
}

/* The seats to email. An invitation is an active person seat with an address
 * and no login yet. The operator never emails a guest seat, because org
 * admins and project leads invite guests. With `strict` (an explicit resend
 * or edit) anything else is uniformly not found. Otherwise a seat that stopped
 * being an invitation since it was saved, for example one claimed at once, is
 * skipped. For the app, a seat readdressed before its scheduled send is
 * skipped too. */
export const targets = internalQuery({
  args: { invites: v.array(vInvite), operator: v.boolean(), strict: v.boolean() },
  handler: async (ctx, { invites, operator, strict }): Promise<InviteTarget[]> => {
    const out: InviteTarget[] = []
    for (const invite of invites) {
      const seat = await byId(ctx, 'profiles', invite.profile_id)
      const email = seat?.email
      if (!isInvitation(seat, operator) || email === undefined) {
        if (strict) throw notFound('invitation not found')
        continue
      }
      const org = await byId(ctx, 'organizations', seat.org_id)
      if (org === null) {
        if (strict) throw notFound('organization not found')
        continue
      }
      if (!operator) {
        if (invite.email !== undefined && invite.email !== email) continue
        if (invite.method !== undefined && invite.method !== (seat.sign_in_method ?? 'any'))
          continue
        if (invite.unless_sent) {
          const retained = await recentSends(ctx, { profile_id: seat.id }, '')
          if (retained.some((r) => r.detail.email === email && r.detail.sent === true)) continue
        }
      }
      out.push({
        ...(await joinTarget(ctx, seat, email)),
        profile_id: seat.id,
        org_name: org.name,
        as_guest:
          seat.org_role === 'guest' ||
          (await homeElsewhere(ctx, email, seat.org_id, seat)) !== null,
        ...(invite.by !== undefined ? { by: invite.by } : {}),
        ...(invite.row !== undefined ? { row: invite.row } : {}),
      })
    }
    return out
  },
})

const vReserve = v.object({
  profile_id: v.string(),
  org_id: v.string(),
  email: v.string(),
  resend: v.boolean(),
  actor: vActor,
  app: v.boolean(),
  by: v.optional(v.string()),
})

/* Records one send before it happens (reserve(), and sendAgain(), which
 * reserves its send itself), as not sent yet, and settle() records
 * the outcome. For the app, the count and the new row commit in one
 * transaction, so concurrent sends cannot both take the last slot under the
 * cap. An app send over the cap is recorded as held back, and allowed is
 * false. The seat is read again first, because an edit or cancellation may
 * have committed since targets() read it. A seat that is no longer the same
 * invitation gets no row and no send (row is null). App rows carry channel
 * 'app', which keeps them out of the operator's audit listing. */
async function reserveSend(
  ctx: MutationCtx,
  a: Infer<typeof vReserve>,
): Promise<{ row: Id<'platform_audit_log'> | null; allowed: boolean }> {
  const seat = await byId(ctx, 'profiles', a.profile_id)
  if (!isInvitation(seat, !a.app) || seat.org_id !== a.org_id || seat.email !== a.email) {
    return { row: null, allowed: false }
  }
  let allowed = true
  if (a.app) allowed = (await capFreesAt(ctx, a.org_id)) === null
  const row = await audit(ctx, {
    ...(a.actor.auth_user_id !== undefined ? { actor_auth_id: a.actor.auth_user_id } : {}),
    actor_email: a.actor.email,
    action: 'invite_email',
    target_org_id: a.org_id,
    target_profile_id: a.profile_id,
    ...(a.app ? { channel: 'app' as const } : {}),
    detail: {
      email: a.email,
      sent: false,
      resend: a.resend,
      ...(allowed ? {} : { limited: true }),
      ...(a.by !== undefined ? { by: a.by } : {}),
    },
  })
  return { row, allowed }
}

/* reserveSend() for sendInvites(), one transaction per send. */
export const reserve = internalMutation({
  args: vReserve,
  handler: async (ctx, a): Promise<{ row: Id<'platform_audit_log'> | null; allowed: boolean }> =>
    await reserveSend(ctx, a),
})

/* Records how a reserved send ended. A send that was refused or never reached
 * the provider stops counting toward the cap, and an uncertain one keeps
 * counting. A delivered one counts once in the organization's mail usage. */
export const settle = internalMutation({
  args: { row: v.id('platform_audit_log'), sent: v.boolean(), uncertain: v.boolean() },
  handler: async (ctx, { row, sent, uncertain }) => {
    const entry = await ctx.db.get(row)
    if (entry === null) return
    const before = entry.detail as { sent?: boolean; settled?: boolean }
    if (sent && !(before.settled && before.sent) && entry.target_org_id !== undefined)
      await countUsage(ctx, { org_id: entry.target_org_id, metric: 'mail_invitations' })
    await ctx.db.patch(row, {
      detail: {
        ...(entry.detail as object),
        sent,
        settled: true,
        ...(uncertain ? { uncertain: true } : {}),
      },
    })
  },
})

async function joinUrl(target: JoinTarget) {
  const page = target.sign_in_method !== 'any' || target.has_account ? 'signin' : 'signup'
  const token = await sealInviteText([target.seat_id, target.org_id, target.email].join('\n'))
  return `${requireSiteUrl()}/app#${page}?invite=${token}`
}

export const landing = inviteLandingQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      email: v.string(),
      org_id: v.string(),
      org_name: v.string(),
      sign_in_method: vSignInMethod,
    }),
  ),
  handler: async (ctx) => {
    if (ctx.inviteToken === null) return null
    const invitation = await openInviteText(ctx.inviteToken)
    if (invitation === null) return null
    const [id, orgId, email] = invitation.split('\n')
    const seatId = ctx.db.normalizeId('profiles', id)
    if (seatId === null) return null
    const seat = await ctx.db.get(seatId)
    if (!isInvitation(seat, false) || seat.org_id !== orgId || seat.email !== email) return null
    if (await deletionBegun(ctx, orgId)) return null
    const org = await byId(ctx, 'organizations', orgId)
    if (org === null) return null
    const { method } = await signInRequirement(ctx, seat)
    return { email, org_id: org.id, org_name: org.name, sign_in_method: method }
  },
})

/* Bounds a batch's wait. Letters still unsent when the budget runs out count
 * as not sent. */
const SEND_BUDGET_MS = 60_000
const SEND_CONCURRENCY = 5

/* One email per seat, a few at a time, results in input order. Mail never
 * fails the caller. The seats exist already, so an unsent invitation is
 * reported and recorded, not thrown. Without an operator the actor is
 * 'system', the app's cap applies, and seats that are no longer invitations
 * are skipped. With an operator, `strict` refuses them instead. */
export async function sendInvites(
  ctx: ActionCtx,
  invites: ScheduledInvite[],
  opts: {
    resend: boolean
    operator?: { auth_user_id: string; email: string }
    strict?: boolean
  },
): Promise<InviteResult[]> {
  if (invites.length === 0) return []
  const app = opts.operator === undefined
  const list = await ctx.runQuery(internal.invites.targets, {
    invites,
    operator: !app,
    strict: opts.strict === true,
  })
  const deadline = Date.now() + SEND_BUDGET_MS
  const actor: Actor = opts.operator ?? { email: 'system' }
  const results: InviteResult[] = []
  const sendOne = async (target: InviteTarget, i: number) => {
    // a send sendAgain() reserved under the cap goes as it is
    const { row, allowed } =
      target.row !== undefined
        ? { row: target.row, allowed: true }
        : await ctx.runMutation(internal.invites.reserve, {
            profile_id: target.profile_id,
            org_id: target.org_id,
            email: target.email,
            resend: opts.resend,
            actor,
            app,
            ...(app && target.by !== undefined ? { by: target.by } : {}),
          })
    if (row === null) {
      if (opts.strict) throw notFound('invitation not found')
      return
    }
    let sent = false
    if (allowed) {
      const outcome = await sendInviteEmail({
        to: target.email,
        org_name: target.org_name,
        sign_in_method: target.sign_in_method,
        as_guest: target.as_guest,
        url: await joinUrl(target),
        send_key: `invite:${target.profile_id}:${newUuid()}`,
        deadline,
      })
      sent = outcome === 'sent'
      await ctx.runMutation(internal.invites.settle, {
        row,
        sent,
        uncertain: outcome === 'uncertain',
      })
    }
    results[i] = { profile_id: target.profile_id, email: target.email, sent }
  }
  let next = 0
  const worker = async () => {
    while (next < list.length) {
      const i = next++
      await sendOne(list[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(SEND_CONCURRENCY, list.length) }, worker))
  // A reserved send whose seat stopped being that invitation goes nowhere,
  // and stops counting toward the cap.
  const listed = new Set(list.map((target) => target.row))
  for (const invite of invites) {
    if (invite.row !== undefined && !listed.has(invite.row))
      await ctx.runMutation(internal.invites.settle, {
        row: invite.row,
        sent: false,
        uncertain: false,
      })
  }
  // A seat that changed between targets() and reserve() leaves a gap.
  return results.filter((r): r is InviteResult => r !== undefined)
}

/** How a seat's newest invitation email went: in flight, delivered, refused
 * or never reached the provider ('unsent'), possibly delivered ('uncertain'),
 * or held back by the hourly cap ('held'). */
type InviteDelivery = 'sending' | 'sent' | 'unsent' | 'uncertain' | 'held'

/* A send still unsettled this long after it was reserved will not settle:
 * its action died between reserve() and settle(). It is reported as
 * uncertain, since the letter may have gone out. The batch budget is a minute.
 * A query does not run again as time passes, so the app also turns a
 * 'sending' row uncertain at this age (src/lib/inviteDeliveries.ts). */
const STALE_SEND_MS = 5 * 60_000

const deliveryOf = (row: SendRow & { ts: string }, now: number): InviteDelivery =>
  row.detail.limited === true
    ? 'held'
    : row.detail.settled !== true
      ? now - Date.parse(row.ts) > STALE_SEND_MS
        ? 'uncertain'
        : 'sending'
      : row.detail.sent === true
        ? 'sent'
        : row.detail.uncertain === true
          ? 'uncertain'
          : 'unsent'

/* Pending seat `profileId`'s newest invitation email to `email`, its
 * current address. */
async function newestSend(
  ctx: QueryCtx,
  profileId: string,
  email: string,
): Promise<SendRow | undefined> {
  const sends = ctx.db
    .query('platform_audit_log')
    .withIndex('by_target_profile_action', (q) =>
      q.eq('target_profile_id', profileId).eq('action', 'invite_email'),
    )
    .order('desc')
  for await (const row of sends) {
    if ((row as SendRow).detail.email === email) return row as SendRow
  }
  return undefined
}

export async function unsentInviteLink(
  ctx: QueryCtx,
  { profile_id, email, at }: { profile_id: string; email: string; at: string },
): Promise<string> {
  const seat = await byId(ctx, 'profiles', profile_id)
  if (!isInvitation(seat, true) || seat.email !== email) throw notFound('invitation not found')
  const send = await newestSend(ctx, profile_id, email)
  const now = Date.now()
  if (
    !send ||
    send.ts !== at ||
    send.detail.sent !== false ||
    deliveryOf(send, now) === 'sending' ||
    Date.parse(at) < now - AUDIT_RETENTION_DAYS * 86_400_000 ||
    (await deletionBegun(ctx, seat.org_id)) ||
    !(await byId(ctx, 'organizations', seat.org_id))
  ) {
    throw notFound('invitation not found')
  }
  return joinUrl(await joinTarget(ctx, seat, email))
}

/** One pending seat's invitation email, as deliveries() reports it, with
 * when the send was reserved. A send held back by the cap or one that failed,
 * the ones sendAgain() takes, carries `free_at`, when the organization may
 * send again, or null when it may now. */
export type InviteDeliveryRow = {
  profile_id: string
  email: string
  state: InviteDelivery
  since: string
  free_at?: string | null
}

/* The pending seats deliveries() reports on. With `ids` they are each
 * distinct one that names a profile of organization `orgId`, looked up by
 * id, else every seat of the organization without a login. The caller keeps the
 * invitations among them (isInvitation). */
async function* deliverySeats(
  ctx: QueryCtx,
  orgId: string,
  ids: readonly string[] | undefined,
): AsyncGenerator<Doc<'profiles'>> {
  if (ids === undefined) {
    yield* ctx.db
      .query('profiles')
      .withIndex('by_org_auth', (q) => q.eq('org_id', orgId).eq('auth_user_id', undefined))
    return
  }
  for (const id of new Set(ids)) {
    const seat = await byId(ctx, 'profiles', id)
    if (seat !== null && seat.org_id === orgId) yield seat
  }
}

/** The newest invitation email to each pending seat's current address in
 * the caller's organization, so the app can say when one was not delivered.
 * An org admin sees every pending seat. Anyone else sees only the sends
 * their own change caused, such as a project lead's guest invitation. Seats
 * with no invitation email recorded are left out. Each seat reads only its
 * invitation rows, newest first, so other audit entries cannot hide one.
 *
 * With `profile_ids`, it reports on those seats alone, each looked up by id
 * under the same rules, so a page asks for the pending rows it shows
 * (Settings › Users) or the seat it just made (a project's invite form):
 * an id of another organization, a claimed seat and an unknown id are left
 * out, an empty list answers nothing, and more than BY_IDS_MAX (100) ids
 * are refused. Without it, it walks every pending seat, for apps from
 * before the argument. */
export const deliveries = orgQuery({
  args: { profile_ids: v.optional(v.array(v.string())) },
  handler: async (ctx, { profile_ids }): Promise<InviteDeliveryRow[]> => {
    if (profile_ids !== undefined && profile_ids.length > BY_IDS_MAX)
      throw badRequest(`profile_ids must name at most ${BY_IDS_MAX} seats`)
    if (isDemoDeployment()) return []
    const admin = ctx.me.org_role === 'admin'
    const out: InviteDeliveryRow[] = []
    // read once, for the first send that can go again
    let freeAt: Promise<string | null> | undefined
    for await (const seat of deliverySeats(ctx, ctx.me.org_id, profile_ids)) {
      if (!isInvitation(seat, false) || seat.email === undefined) continue
      const newest = await newestSend(ctx, seat.id, seat.email)
      if (newest === undefined || (!admin && newest.detail.by !== ctx.me.id)) continue
      const row = {
        profile_id: seat.id,
        email: seat.email,
        state: deliveryOf(newest, Date.now()),
        since: newest.ts,
      }
      // a send that can go again says when the cap lets it
      if (row.state !== 'held' && row.state !== 'unsent') {
        out.push(row)
        continue
      }
      freeAt ??= capFreesAt(ctx, ctx.me.org_id)
      out.push({ ...row, free_at: await freeAt })
    }
    return out
  },
})

/**
/* Whether `me`, not an org admin, may send `seat`'s invitation again: their
 * own change caused its newest send, and they still lead a project the seat
 * holds a grant on, the right inviteGuest asked for. */
async function mayInviteAgain(
  ctx: QueryCtx,
  me: Doc<'profiles'>,
  seat: Doc<'profiles'>,
  newest: SendRow | undefined,
): Promise<boolean> {
  if (newest?.detail.by !== me.id) return false
  const grants = ctx.db
    .query('project_access')
    .withIndex('by_profile', (q) => q.eq('profile_id', seat.id))
  for await (const grant of grants) {
    const project = await byId(ctx, 'projects', grant.project_id)
    if (project !== null && (await canManageProjectUsers(ctx, me, project))) return true
  }
  return false
}

/**
 * Sends the invitation email to pending seat `profile_id` again, as the app
 * sends one. It counts toward the organization's hourly cap, and
 * deliveries() reports how it went. Org admins may send any pending seat's,
 * others only one whose newest send their own change caused, the rows
 * deliveries() shows them, while they still lead a project the seat holds
 * a grant on. Only a send held back by the cap or one that failed goes
 * again (INVITE_NOT_HELD otherwise), so nobody can email one address over
 * and over. Refuses with INVITE_SENDING while the seat's newest send is in
 * flight, so two requests send one email, with LIMITS.invitesPerHour's
 * refusal while the hour is full, so a held send is not recorded again, and
 * anything that is not a pending invitation as not found. A public demo
 * refuses it, as every other invitation write.
 */
export const sendAgain = orgMutation({
  args: { profile_id: v.string() },
  handler: async (ctx, { profile_id }): Promise<null> => {
    refuseDemoFeature()
    const seat = await byId(ctx, 'profiles', profile_id)
    if (!isInvitation(seat, false) || seat.org_id !== ctx.me.org_id || seat.email === undefined)
      throw notFound('invitation not found')
    const newest = await newestSend(ctx, seat.id, seat.email)
    if (ctx.me.org_role !== 'admin' && !(await mayInviteAgain(ctx, ctx.me, seat, newest)))
      throw forbidden('only an organization admin or the project lead who invited them can send it')
    const state = newest === undefined ? undefined : deliveryOf(newest, Date.now())
    // one send at a time: a second click, or another admin's, waits for it
    if (state === 'sending') throw rule(INVITE_SENDING)
    // only a send that did not go out goes again, so nobody can email one
    // address over and over through this
    if (state !== 'held' && state !== 'unsent') throw rule(INVITE_NOT_HELD)
    if ((await capFreesAt(ctx, seat.org_id)) !== null) throw rule(LIMITS.invitesPerHour.refusal)
    // Reserved here, in the same transaction as the checks, so the seat
    // shows the send in flight at once and a second request sees it.
    const { row } = await reserveSend(ctx, {
      profile_id: seat.id,
      org_id: seat.org_id,
      email: seat.email,
      resend: true,
      actor: { email: 'system' },
      app: true,
      by: ctx.me.id,
    })
    if (row === null) throw notFound('invitation not found')
    await ctx.scheduler.runAfter(0, internal.invites.sendFromApp, {
      invites: [{ profile_id: seat.id, email: seat.email, by: ctx.me.id, row }],
      resend: true,
    })
    return null
  },
})

/* The app's invitations, scheduled by the mutation that created, corrected
 * or reactivated the seat once it commits, or that sends one again
 * (sendAgain, `resend`). A public demo sends and records
 * nothing. Its sample people cannot be emailed, and demo cleanup never
 * purges the audit table. */
export const sendFromApp = internalAction({
  args: { invites: v.array(vInvite), resend: v.optional(v.boolean()) },
  handler: async (ctx, { invites, resend }): Promise<null> => {
    if (isDemoDeployment()) return null
    await sendInvites(ctx, invites, { resend: resend === true })
    return null
  },
})
