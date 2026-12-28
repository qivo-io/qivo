import type { GenericDocument } from 'convex/server'
import { type Infer, v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { digestText, sealInvitationAccess } from '../lib/archiveCursorSeal'
import { refuseDemoFeature } from '../lib/demo'
import { notFound, rule } from '../lib/functions'
import { limitedEmail } from '../lib/limitRules'
import { namedCeiling, readGuard } from '../lib/namedPages'
import { organizationSeat } from './people'

export const vInvitationAccess = v.object({
  profile_id: v.string(),
  email: v.union(v.string(), v.null()),
  new_email: v.string(),
})

export async function reviewInvitationAccess(
  ctx: QueryCtx,
  orgId: string,
  args: Infer<typeof vInvitationAccess>,
  caller: 'admin' | 'operator',
): Promise<string | null> {
  refuseDemoFeature()
  const seat = await organizationSeat(ctx, args.profile_id)
  if (
    !seat ||
    seat.org_id !== orgId ||
    seat.kind !== 'person' ||
    seat.auth_user_id !== undefined ||
    (caller === 'operator' && (!seat.active || seat.org_role === 'guest'))
  ) {
    throw notFound('invitation not found')
  }
  if (args.email !== (seat.email ?? null)) {
    throw rule('The invitation changed. Reload the page and check the address again.')
  }
  const email = limitedEmail(args.new_email, 'Enter a valid email address.')
  return await accessConfirmation(ctx, seat, email)
}

async function accessConfirmation(ctx: QueryCtx, seat: Doc<'profiles'>, email: string) {
  const guard = readGuard(ctx, await namedCeiling(ctx))
  const incomplete = () =>
    rule('Qivo could not finish checking this invitation’s access. Contact support@qivo.io.')
  async function* checked<D extends GenericDocument>(rows: AsyncIterable<D>) {
    if (!(await guard.range())) throw incomplete()
    for await (const row of rows) {
      if (!(await guard.document(row))) throw incomplete()
      yield row
    }
  }

  const assignments: (string | boolean)[][] = []
  const grants = ctx.db
    .query('project_access')
    .withIndex('by_profile', (q) => q.eq('profile_id', seat.id))
  for await (const grant of checked(grants)) {
    assignments.push(['grant', grant.project_id, grant.level])
  }
  const led = ctx.db.query('projects').withIndex('by_lead', (q) => q.eq('lead_id', seat.id))
  for await (const project of checked(led)) {
    assignments.push(['lead', project.id])
  }
  const memberships = ctx.db
    .query('team_members')
    .withIndex('by_profile', (q) => q.eq('profile_id', seat.id))
  for await (const member of checked(memberships)) {
    assignments.push(['team', member.team_id, member.is_leader])
    const shares = ctx.db
      .query('project_team_access')
      .withIndex('by_team', (q) => q.eq('team_id', member.team_id))
    for await (const share of checked(shares)) {
      assignments.push(['share', member.team_id, share.project_id, share.level])
    }
  }
  if (assignments.length === 0) return null
  const state = [seat.org_id, seat._id, seat.email ?? null, email, assignments]
  return await sealInvitationAccess(await digestText(JSON.stringify(state)))
}

export async function assertInvitationAccess(
  ctx: QueryCtx,
  seat: Doc<'profiles'>,
  email: string,
  confirmation: string | undefined,
) {
  if ((confirmation ?? null) !== (await accessConfirmation(ctx, seat, email))) {
    throw rule(
      'Reload the page, review both addresses and confirm the transfer of project or team access.',
    )
  }
}
