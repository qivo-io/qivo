/* The profile domain's public surface: the org-seat
 * invitation door (create), invitation access review, the admin update door,
 * deactivation, removal, and the three self/near-self setters.
 * The OTHER invitation door,
 * inviteGuest (the cross-org project grant), lives in projects.ts.
 *
 * Deactivation and removal only take access away, so an organization admin
 * can still run them while billing has made the organization read-only
 * (accessRemovalMutation). Every other write here, reactivation included,
 * stays behind the billing gate.
 *
 * Ported bodies (final SQL state):
 *   profiles_insert / _update   is_org_admin (0081:124-126)
 *   remove_member               0100:206-222 — 'user not found' /
 *                               'you cannot remove yourself'
 *   set_plannable_hours         0094→0095→0099→0103 (final body 0103:70-100)
 *   set_display_name            0116:158-199 (+ profiles_name_narrate)
 *   set_message_retention       0110:56-77 as widened by 0112:49-76
 *   profiles_last_admin_*      model/orgs (0099) — fire conditions here
 *   profiles_viewer_leads_nothing  model/people (0102:391-411), fire
 *                               condition here
 *   trigger-filled defaults     plannable_hours (0092 as amended 0103),
 *                               message_retention_days (0110 default 7 +
 *                               0112 sibling inheritance, model/people),
 *                               initials (0116/0117)
 *
 * An invite IS a profile with an email and no accepted_at — the seat is the
 * invitation; claiming (identity.ts) stamps accepted_at/auth_user_id. A new
 * person's seat, a corrected address or method on a pending one and a reactivated
 * pending person with no delivered invitation to that address in the audit
 * log's 90 days schedule the invitation email (invites.ts).
 *
 * message_retention_days is STAMPED on every create path (7 when no sibling
 * seat exists): in this schema ABSENT means "keep forever", the opposite of
 * the shipped Postgres default — omitting the field would flip every new seat
 * to Never. The 0112 inheritance copies even a sibling's Never.
 *
 * Rename narration fires on BOTH doors: update writes ONE row (an
 * admin's authority stops at their org), setDisplayName one row per touched
 * org — and only when the value actually changed. */

import type { WithoutSystemFields } from 'convex/server'
import { type Infer, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Doc } from './_generated/dataModel'
import type { MutationCtx, QueryCtx } from './_generated/server'
import { newAgentPortrait } from './lib/agentPortraits'
import { markBillingMembershipChanged } from './lib/billableUsers'
import { assertNewRowId, byId, insertUnique } from './lib/db'
import { isDemoDeployment, refuseDemoFeature, requireActiveDemo } from './lib/demo'
import { asciiEmail } from './lib/email'
import { vOrgRole, vProfileKind } from './lib/enums'
import {
  accessRemovalMutation,
  adminMutation,
  authedMutation,
  badRequest,
  forbidden,
  notFound,
  orgMutation,
  orgQuery,
  require,
  rule,
} from './lib/functions'
import { limitedEmail, limitedWhole } from './lib/limitRules'
import { CHOSEN_TEAM_GONE, LIMITS, overText } from './lib/limits'
import { named, nameKey } from './lib/nameKey'
import { projectRightAfterUpdate } from './lib/projectCreators'
import { seatAccess, vSignInMethod } from './lib/signInPolicy'
import { logActivity } from './model/activity'
import { usageNamesProfile } from './model/billingUsage'
import { pendingRemoval, removeProfile } from './model/cascade'
import {
  assertInvitationAccess,
  reviewInvitationAccess,
  vInvitationAccess,
} from './model/invitationAccess'
import { lowerSweepDue } from './model/messages'
import { copyNameKey, inlineBudget } from './model/nameKeys'
import {
  AGENT_HAS_NO_WEEK,
  assertNotLastAdmin,
  nameInitials,
  newUuid,
  setPlannableHoursCore,
} from './model/orgs'
import {
  assertCanPromoteGuest,
  assertNameShape,
  assertProfileExpected,
  assertViewerLeadsNothing,
  avatarColor,
  byCreated,
  cleanName,
  editedInvitationMethod,
  inheritedRetention,
  invitationMatches,
  invitationMethod,
  normalizeEmail,
  organizationSeat,
  vExpectedInvitation,
  vProfileExpected,
} from './model/people'
import { countingOrg, countMemberAdded, countMemberRemoved } from './model/teamCounts'

/* Self-edits include inactive seats and pending invitations, but only
 * where this session satisfies the sign-in requirement. */
async function myMatchedSeats(ctx: QueryCtx & { authUserId: string }): Promise<Doc<'profiles'>[]> {
  const mine = await ctx.db
    .query('profiles')
    .withIndex('by_auth', (q) => q.eq('auth_user_id', ctx.authUserId))
    .collect()
  if (isDemoDeployment()) {
    const demo = await requireActiveDemo(ctx, ctx.authUserId)
    return mine.filter((seat) => seat.org_id === demo.org_id)
  }
  const matched: Doc<'profiles'>[] = []
  for (const seat of mine) {
    if ((await seatAccess(ctx, seat, ctx.authUserId)).allowed) matched.push(seat)
  }
  const claimed = [...matched].sort(byCreated).find((p) => p.email !== undefined)
  const em = claimed?.email
  if (em !== undefined) {
    const carriers = await ctx.db
      .query('profiles')
      .withIndex('by_email', (q) => q.eq('email', em))
      .collect()
    for (const p of carriers) {
      if (p.auth_user_id === undefined && (await seatAccess(ctx, p, ctx.authUserId)).allowed)
        matched.push(p)
    }
  }
  return matched
}

/* ----------------------------------------------------------------- create
 * P.addUser — the org-seat invitation, admin only. One mutation replaces the
 * old two-step insert (profile, then team_members): shape rules, per-org
 * address uniqueness, the trigger-filled defaults, membership
 * rows, and the 'added' narration all land or none do. A person starts on
 * `plannable_hours` when sent, else on the organization default. */
export const create = adminMutation({
  args: {
    id: v.string(),
    name: v.string(),
    email: v.optional(v.union(v.string(), v.null())),
    sign_in_method: v.optional(vSignInMethod),
    org_role: vOrgRole,
    kind: vProfileKind,
    color: v.string(),
    teams: v.optional(v.array(v.string())),
    plannable_hours: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    refuseDemoFeature()
    assertNewRowId(args.id)
    const now = new Date().toISOString()
    const org = await byId(ctx, 'organizations', ctx.me.org_id)
    require(org !== null, notFound('organization not found'))
    const name = cleanName(args.name)
    assertNameShape(name)
    const color = avatarColor(args.color)
    const isAgent = args.kind === 'agent'
    let email: string | undefined
    if (isAgent) {
      if (args.sign_in_method !== undefined) throw rule('An agent has no sign-in method.')
      // profiles_agent_shape (0102:421-426): no mailbox, no login, and only
      // user/viewer — the one readable sentence in the family is 0102:443's
      if (normalizeEmail(args.email) !== undefined) {
        throw rule('An agent has no email address. Its login is a key')
      }
      if (args.org_role === 'admin') {
        throw rule(
          'an agent cannot be an organization admin, because it reaches only the projects it is added to',
        )
      }
      if (args.org_role === 'guest')
        throw badRequest('an agent is a user or a viewer, never a guest')
      if (args.plannable_hours !== undefined) throw rule(AGENT_HAS_NO_WEEK)
    } else {
      email = limitedEmail(
        args.email ?? '',
        'A person needs an email address. It is what they sign in with',
      )
      const held = email
      const dup = await ctx.db
        .query('profiles')
        .withIndex('by_org_email', (q) => q.eq('org_id', org.id).eq('email', held))
        .first()
      if (dup !== null) throw rule(`${email} already has a seat in this organization`)
    }
    const hours =
      args.plannable_hours === undefined
        ? undefined
        : limitedWhole(LIMITS.plannableHours, args.plannable_hours)
    const teams: Doc<'teams'>[] = []
    for (const tid of new Set(args.teams ?? [])) {
      const team = await byId(ctx, 'teams', tid)
      if (team === null || team.org_id !== org.id) throw rule(CHOSEN_TEAM_GONE)
      teams.push(team)
    }
    if (teams.length > 0 && args.org_role === 'guest')
      throw forbidden('a guest is never a team member')
    // A removed profile keeps its id until its background cleanup ends, so
    // a new seat cannot inherit the history that still names it. Its API
    // usage names it for good, so the id stays taken in its organization.
    if (
      (await pendingRemoval(ctx, args.id)) !== null ||
      (await usageNamesProfile(ctx, org.id, args.id))
    )
      throw badRequest('a profile with this id already exists')
    const sign_in_method = await invitationMethod(ctx, org.id, email, args.sign_in_method)
    await insertUnique(
      ctx,
      'profiles',
      'by_uuid',
      { id: args.id },
      {
        id: args.id,
        org_id: org.id,
        email,
        sign_in_method,
        invitation_revision: newUuid(),
        ...named(name),
        initials: nameInitials(name),
        color,
        org_role: args.org_role,
        active: true,
        kind: args.kind,
        ...(isAgent && { agent_default_portrait: newAgentPortrait(args.id) }),
        // (kind='agent') = (hours is null), 0103
        plannable_hours: isAgent ? undefined : (hours ?? org.default_plannable_hours),
        message_retention_days: await inheritedRetention(ctx, { email }),
        // accepted_at ABSENT: the seat IS the invitation (0118's kept column)
        created_at: now,
      },
      badRequest('a profile with this id already exists'),
    )
    for (const team of teams) {
      await ctx.db.insert('team_members', {
        team_id: team.id,
        profile_id: args.id,
        is_leader: false,
        name_key: nameKey(name),
      })
      await countMemberAdded(ctx, team.id, countingOrg({ org_id: org.id, org_role: args.org_role }))
    }
    await logActivity(ctx, {
      org_id: org.id,
      actor_id: ctx.me.id,
      verb: 'added',
      target_type: 'user',
      target_id: args.id,
      label: name,
      detail: isAgent ? 'to the organization as an agent' : 'to the organization',
      ts: now,
    })
    await markBillingMembershipChanged(ctx, org.id, email === undefined ? [] : [email])
    // A person's seat is an invitation; email it once this mutation commits.
    if (!isAgent && email !== undefined) {
      await ctx.scheduler.runAfter(0, internal.invites.sendFromApp, {
        invites: [{ profile_id: args.id, email, method: sign_in_method ?? 'any', by: ctx.me.id }],
      })
    }
    return null
  },
})

export const invitationAccess = orgQuery({
  args: vInvitationAccess.fields,
  returns: v.union(v.string(), v.null()),
  handler: (ctx, args) => {
    if (ctx.me.org_role !== 'admin') throw forbidden('admin only')
    return reviewInvitationAccess(ctx, ctx.me.org_id, args, 'admin')
  },
})

/* ----------------------------------------------------------------- update
 * P.updateUser minus plannableHours (its own fn below) — admin only. Guard
 * order: agent shape → project-creation right → last-admin →
 * viewer-leads-nothing → name → email → teams fences; then the writes.
 * Becoming a guest, or changing a guest's teams, must leave no team, and
 * leaving the guest role drops memberships kept from before. A role change
 * clears can_create_projects unless the same patch keeps a standard user
 * and turns it on. Role, active, email, the project-creation right and the
 * teams diff narrate NOTHING; a real name change writes the
 * profiles_name_narrate row (ONE row — the admin's authority stops here). */
const vProfilePatch = v.object({
  sign_in_method: v.optional(vSignInMethod),
  org_role: v.optional(vOrgRole),
  active: v.optional(v.boolean()),
  name: v.optional(v.string()),
  email: v.optional(v.union(v.string(), v.null())),
  teams: v.optional(v.array(v.string())),
  can_create_projects: v.optional(v.boolean()),
})

const vInvitationEmail = v.optional(v.union(v.string(), v.null()))

function invitationRecipientMatches(
  row: Doc<'profiles'>,
  expected: Infer<typeof vInvitationEmail>,
) {
  return (
    expected === undefined ||
    (row.kind === 'person' && row.auth_user_id === undefined && (row.email ?? null) === expected)
  )
}

const vProfileUpdate = v.object({
  id: v.string(),
  patch: vProfilePatch,
  expected: v.optional(vProfileExpected),
  expected_invitation: v.optional(vExpectedInvitation),
  expected_invitation_email: vInvitationEmail,
  access_confirmation: v.optional(v.string()),
})

export const update = adminMutation({
  args: vProfileUpdate.fields,
  handler: (ctx, args) => updateProfile(ctx, args),
})

/* ------------------------------------------------------------- deactivate
 * The Users page's Inactive choice. It applies update's {active: false}
 * alone, with the same guards (last admin included). It has its own door so
 * an admin can still shut a person or agent out while billing has made the
 * organization read-only. Reactivation goes through update and stays behind
 * the gate. */
export const deactivate = accessRemovalMutation({
  args: { id: v.string(), expected_invitation_email: vInvitationEmail },
  handler: async (ctx, args) => {
    if (ctx.me.org_role !== 'admin') throw forbidden('admin only')
    return await updateProfile(ctx, { ...args, patch: { active: false } })
  },
})

/* The body of update and deactivate. The caller has checked that ctx.me is
 * an organization admin. */
async function updateProfile(
  ctx: MutationCtx & { me: Doc<'profiles'> },
  args: Infer<typeof vProfileUpdate>,
): Promise<null> {
  const { id, patch, expected, expected_invitation: invitation } = args
  const now = new Date().toISOString()
  const row = await organizationSeat(ctx, id)
  if (row === null || row.org_id !== ctx.me.org_id) throw notFound('user not found')
  if (!invitationRecipientMatches(row, args.expected_invitation_email)) {
    throw rule('The invitation changed. Check the recipient and try again.')
  }
  const org = await byId(ctx, 'organizations', ctx.me.org_id)
  require(org !== null, notFound('organization not found'))
  // teams is a list the server diffs, not a field the check compares
  const { teams: _teams, ...fields } = patch
  await assertProfileExpected(ctx, { me: ctx.me, seat: row, expected, next: fields })
  const newRole = patch.org_role ?? row.org_role
  const newActive = patch.active ?? row.active

  if (row.kind === 'agent' && newRole === 'admin') {
    throw rule(
      'an agent cannot be an organization admin, because it reaches only the projects it is added to',
    )
  }
  if (row.kind === 'agent' && newRole === 'guest') {
    throw badRequest('an agent is a user or a viewer, never a guest')
  }
  // The project-creation right belongs to a standard user, person or agent
  // (lib/projectCreators.ts). Turning it off is always accepted.
  if (patch.can_create_projects === true && newRole !== 'user') {
    throw rule('only a standard user can be allowed to create projects')
  }

  const upd: Partial<WithoutSystemFields<Doc<'profiles'>>> = {}
  let renamedFrom: string | undefined
  if (patch.name !== undefined) {
    const name = cleanName(patch.name)
    assertNameShape(name)
    if (name !== row.name) {
      Object.assign(upd, named(name))
      upd.initials = nameInitials(name)
      renamedFrom = row.name
    }
  }
  // the viewer-leads sentence names the person — by their post-patch name,
  // as the BEFORE trigger's new.name did
  const effectiveName = upd.name ?? row.name

  // last admin: fires when (old admin AND active) stops being (new admin AND
  // active) — demotion and deactivation share the sentence (0099)
  if (row.org_role === 'admin' && row.active && !(newRole === 'admin' && newActive)) {
    await assertNotLastAdmin(ctx, row, 'demote')
  }

  // viewer-leads-nothing (0102:391-411), agents included
  if (newRole === 'viewer' && row.org_role !== 'viewer') {
    await assertViewerLeadsNothing(ctx, row, effectiveName)
  }

  if (patch.org_role !== undefined && patch.org_role !== row.org_role) upd.org_role = patch.org_role
  if (patch.active !== undefined && patch.active !== row.active) upd.active = patch.active
  // A role change clears the right unless this patch turns it on for a
  // standard user, so a stale value never returns (lib/projectCreators.ts).
  const right = projectRightAfterUpdate(row, patch)
  if (right !== row.can_create_projects) upd.can_create_projects = right

  if (patch.email !== undefined) {
    refuseDemoFeature()
    // only while the seat is UNCLAIMED; corrected, never emptied (0104).
    // Client sentences, now server-owned
    if (row.kind === 'agent') throw rule('An agent has no email address. Its login is a key')
    if (row.auth_user_id !== undefined) {
      throw rule('This seat has been claimed. Its address is the one they signed in with')
    }
    // the stored address is not checked again, so a patch that carries it
    // unchanged passes even when it predates the address rule
    const email =
      asciiEmail(patch.email ?? '') === row.email
        ? row.email
        : limitedEmail(
            patch.email ?? '',
            'A person needs an email address. It is what they sign in with',
          )
    if (email !== row.email) {
      const dup = await ctx.db
        .query('profiles')
        .withIndex('by_org_email', (q) => q.eq('org_id', row.org_id).eq('email', email))
        .first()
      if (dup !== null) throw rule(`${email} already has a seat in this organization`)
      upd.email = email
      upd.invitation_revision = newUuid()
    }
  }

  const email = upd.email ?? row.email
  if (
    invitation &&
    !(await invitationMatches(ctx, row, invitation, patch.email === undefined ? undefined : email))
  ) {
    throw rule('The invitation or sign-in settings changed. Check the invitation and try again.')
  }
  if (upd.email !== undefined || patch.sign_in_method !== undefined) {
    refuseDemoFeature()
    if (row.kind !== 'person' || row.auth_user_id !== undefined) {
      throw rule('Only pending invitations can change sign-in method.')
    }
    const method = await editedInvitationMethod(ctx, row, email, patch.sign_in_method)
    if (method !== row.sign_in_method) upd.sign_in_method = method
  }
  if (upd.email !== undefined) {
    await assertInvitationAccess(ctx, row, upd.email, args.access_confirmation)
  }

  // teams diff — untouched memberships keep their is_leader; adds arrive
  // as plain members; removals drop leadership with the row. No narration
  // (the old updateUser wrote none — unlike teams.addMember; keep the
  // asymmetry)
  let dels: Doc<'team_members'>[] = []
  const adds: Doc<'teams'>[] = []
  const becomesGuest = newRole === 'guest' && row.org_role !== 'guest'
  const leavesGuest = row.org_role === 'guest' && newRole !== 'guest'
  if (leavesGuest) await assertCanPromoteGuest(ctx, row)
  // An unrelated edit to a guest that still has a stale membership skips
  // this block, so it is never refused.
  if (patch.teams !== undefined || becomesGuest || leavesGuest) {
    const mine = await ctx.db
      .query('team_members')
      .withIndex('by_profile', (q) => q.eq('profile_id', row.id))
      .collect()
    // A guest's memberships are stale, so they never carry over: leaving
    // the guest role starts from no team, and listed teams arrive as plain
    // members.
    const kept = leavesGuest ? [] : mine
    const held = new Set(kept.map((m) => m.team_id))
    const next = patch.teams === undefined ? held : new Set(patch.teams)
    dels = mine.filter((m) => !held.has(m.team_id) || !next.has(m.team_id))
    for (const tid of next) {
      if (held.has(tid)) continue
      const team = await byId(ctx, 'teams', tid)
      if (team === null || team.org_id !== row.org_id) throw notFound('team not found')
      adds.push(team)
    }
    // A guest is never a team member. Sending teams: [] with the role
    // change drops them.
    if (newRole === 'guest' && next.size > 0) throw forbidden('a guest is never a team member')
  }

  if (Object.keys(upd).length > 0) await ctx.db.patch(row._id, upd)
  if (renamedFrom !== undefined) {
    await logActivity(ctx, {
      org_id: row.org_id,
      actor_id: ctx.me.id,
      verb: 'renamed',
      target_type: 'user',
      target_id: row.id,
      label: upd.name as string,
      detail: `from “${renamedFrom}”`,
      ts: now,
    })
  }
  // the team counts take the deleted memberships off by the role they were
  // held under, and count the new ones by the role the patch stored
  for (const m of dels) {
    await ctx.db.delete(m._id)
    await countMemberRemoved(ctx, m, countingOrg(row))
  }
  for (const team of adds) {
    await ctx.db.insert('team_members', {
      team_id: team.id,
      profile_id: row.id,
      is_leader: false,
      name_key: nameKey(effectiveName),
    })
    await countMemberAdded(ctx, team.id, countingOrg({ org_id: row.org_id, org_role: newRole }))
  }
  // the memberships and grants copy the name key (model/nameKeys.ts)
  if (renamedFrom !== undefined)
    await copyNameKey(ctx, 'profiles', { ...row, name: effectiveName }, inlineBudget())
  if (upd.active !== undefined || upd.org_role !== undefined || upd.email !== undefined) {
    await markBillingMembershipChanged(
      ctx,
      row.org_id,
      [row.email, upd.email].filter((email): email is string => email !== undefined),
    )
  }
  const methodChanged = Object.hasOwn(upd, 'sign_in_method')
  if (email !== undefined && (upd.email !== undefined || methodChanged)) {
    const method = (methodChanged ? upd.sign_in_method : row.sign_in_method) ?? 'any'
    await ctx.scheduler.runAfter(0, internal.invites.sendFromApp, {
      invites: [{ profile_id: row.id, email, method, by: ctx.me.id }],
    })
  } else if (
    upd.active === true &&
    row.kind === 'person' &&
    row.auth_user_id === undefined &&
    row.email !== undefined
  ) {
    await ctx.scheduler.runAfter(0, internal.invites.sendFromApp, {
      invites: [{ profile_id: row.id, email: row.email, unless_sent: true, by: ctx.me.id }],
    })
  }
  return null
}

/* ----------------------------------------------------------------- remove
 * P.removeUser → rpc remove_member (0100). It uses accessRemovalMutation, NOT
 * adminMutation, because the SQL folded "no such row", "not your org" and
 * "not an admin" into ONE raised sentence. A stranger probing uuids learns
 * nothing. The wrapper also lets an admin remove a seat while billing has
 * made the organization read-only. The cascade (model/cascade.removeProfile)
 * owns every FK edge incl. the avatar bytes. It ends access in this
 * transaction and leaves the profile's history to bounded background steps
 * (profileRemovals.ts). The 'removed' narration is the caller's, after the
 * cascade. */
export const remove = accessRemovalMutation({
  args: { id: v.string(), expected_invitation_email: vInvitationEmail },
  handler: async (ctx, { id, expected_invitation_email }) => {
    const now = new Date().toISOString()
    const target = await organizationSeat(ctx, id)
    if (target === null || target.org_id !== ctx.me.org_id || ctx.me.org_role !== 'admin') {
      throw rule('user not found')
    }
    if (target.id === ctx.me.id) throw rule('you cannot remove yourself')
    if (!invitationRecipientMatches(target, expected_invitation_email)) {
      throw rule('The invitation changed. Check the recipient before removing them.')
    }
    if (target.org_role === 'admin' && target.active)
      await assertNotLastAdmin(ctx, target, 'remove')
    await removeProfile(ctx, { profile: target, now })
    await logActivity(ctx, {
      org_id: target.org_id,
      actor_id: ctx.me.id,
      verb: 'removed',
      target_type: 'user',
      target_id: target.id,
      label: target.name,
      detail: 'from the organization',
      ts: now,
    })
    await markBillingMembershipChanged(
      ctx,
      target.org_id,
      target.email === undefined ? [] : [target.email],
    )
    return null
  },
})

/* ------------------------------------------------------- setPlannableHours
 * The ONE write path for the column (0094→0095→0099→0103). orgMutation, not
 * adminMutation: a mere team leader qualifies. The rule body — rights /
 * agent / range, in that order — lives in model/orgs.setPlannableHoursCore,
 * shared verbatim with MCP's update_user (phase 8). */
export const setPlannableHours = orgMutation({
  args: {
    profile_id: v.string(),
    hours: v.number(),
    expected: v.optional(v.object({ plannable_hours: v.union(v.number(), v.null()) })),
  },
  handler: async (ctx, { profile_id, hours, expected }) => {
    await setPlannableHoursCore(ctx, { me: ctx.me, profile_id, hours, expected })
    return null
  },
})

/* --------------------------------------------------------- setDisplayName
 * set_display_name (0116) — awaited by the client, which capitalizes and
 * shows whatever sentence comes back. Null means it landed. Renames the
 * seats this session matches and re-derives the initials. One 'renamed' row per
 * touched org — the narration trigger fired only where the value actually
 * moved, so an already-matching seat is a silent no-op (T15). The actor is
 * the caller's profile in THAT org (for a self-rename, the renamed row
 * itself); an org where the caller holds no active claimed seat narrates
 * with no actor — the feed's neutral "Someone". */
export const setDisplayName = authedMutation({
  args: {
    name: v.string(),
    // the seat the app showed and the name it read there: only that seat
    // is checked, because the person's seats may carry different names
    expected: v.optional(v.object({ profile_id: v.string(), name: v.string() })),
  },
  handler: async (ctx, args): Promise<string | null> => {
    const now = new Date().toISOString()
    const name = cleanName(args.name)
    if (name === '') return 'a name cannot be blank'
    if (overText(LIMITS.personName, name)) return LIMITS.personName.refusal
    const matched = await myMatchedSeats(ctx)
    if (matched.length === 0) return 'no profile for this account'
    const seen = args.expected
    const shown = seen && matched.find((p) => p.id === seen.profile_id)
    if (seen && !shown) throw badRequest('expected.profile_id must name one of your seats')
    if (seen && shown) {
      await assertProfileExpected(ctx, {
        me: ctx.myProfiles.get(shown.org_id) ?? shown,
        seat: shown,
        expected: { name: seen.name },
        next: { name },
      })
    }
    const initials = nameInitials(name)
    // every seat's memberships and grants copy its name key, within one
    // budget for the whole rename (model/nameKeys.ts)
    const copies = inlineBudget()
    for (const p of matched) {
      if (p.name === name) continue
      await ctx.db.patch(p._id, { ...named(name), initials })
      await copyNameKey(ctx, 'profiles', { ...p, name }, copies)
      await logActivity(ctx, {
        org_id: p.org_id,
        actor_id: ctx.myProfiles.get(p.org_id)?.id,
        verb: 'renamed',
        target_type: 'user',
        target_id: p.id,
        label: name,
        detail: `from “${p.name}”`,
        ts: now,
      })
    }
    return null
  },
})

/* ---------------------------------------------------- setMessageRetention
 * set_message_retention (0110 as widened by 0112): retention follows the
 * person across seats this session matches, unclaimed invites included.
 * null = Never, stored as ABSENT (the field is removed). An agent
 * has no login, so this can never reach one. No narration. Each changed
 * seat's read-message sweep falls due now (model/messages.ts
 * lowerSweepDue), so a shorter period takes effect the next night. */
export const setMessageRetention = authedMutation({
  args: { days: v.union(v.number(), v.null()) },
  handler: async (ctx, { days }) => {
    if (days !== null) limitedWhole(LIMITS.messageRetention, days)
    const matched = await myMatchedSeats(ctx)
    if (matched.length === 0) throw rule('no profile for this account')
    const value = days ?? undefined
    const now = new Date().toISOString()
    for (const p of matched) {
      if (p.message_retention_days === value) continue
      await ctx.db.patch(p._id, { message_retention_days: value })
      await lowerSweepDue(ctx, p.id, now)
    }
    return null
  },
})

/* inviteGuest (invite_project_guest) lives in projects.ts: the cross-org
 * invitation belongs with the project surface it
 * fences through; the guest-seat traps it carries (T2 retention stamp, T13
 * upper(left(local-part,2)) initials, the T12 'lead, member or viewer'
 * sentence) are honored there. */
