import type { GenericDocument } from 'convex/server'
import { type Infer, v } from 'convex/values'
import type { Doc } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'
import { digestText, sealInvitationAccess } from '../lib/archiveCursorSeal'
import { byId } from '../lib/db'
import { refuseDemoFeature } from '../lib/demo'
import { notFound, rule } from '../lib/functions'
import { limitedEmail } from '../lib/limitRules'
import { namedCeiling, readGuard } from '../lib/namedPages'
import { sameReference } from './deletedItems'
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

  async function lookup<D extends GenericDocument>(read: () => Promise<D | null>) {
    const doc = await guard.lookup(read)
    if (guard.full) throw incomplete()
    return doc
  }

  const items = new Map<string, Doc<'deleted_items'> | null>()
  async function retained(itemId: string) {
    const cached = items.get(itemId)
    if (cached !== undefined) return cached
    let item = await lookup(() => byId(ctx, 'deleted_items', itemId))
    if (
      !item ||
      item.org_id !== seat.org_id ||
      item.kind !== 'project' ||
      item.state === 'purging' ||
      item.state === 'stuck'
    ) {
      item = null
    } else if (item.state === 'restoring') {
      const job = await lookup(() =>
        ctx.db
          .query('deleted_item_jobs')
          .withIndex('by_item', (q) => q.eq('item_id', itemId))
          .unique(),
      )
      if (job?.phase === 'restore_grants' && job.granted) item = null
    }
    items.set(itemId, item)
    return item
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
  const storedGrants = ctx.db
    .query('deleted_rows')
    .withIndex('by_org_table_profile', (q) =>
      q.eq('org_id', seat.org_id).eq('table', 'project_access').eq('row.doc.profile_id', seat.id),
    )
  for await (const { row, item_id } of checked(storedGrants)) {
    if (row.table !== 'project_access') throw incomplete()
    const item = await retained(item_id)
    if (item && sameReference(seat, item)) {
      assignments.push(['storedGrant', item_id, row.doc.project_id, row.doc.level])
    }
  }
  const storedLeads = ctx.db
    .query('deleted_rows')
    .withIndex('by_org_lead', (q) => q.eq('org_id', seat.org_id).eq('lead_id', seat.id))
  for await (const { row, item_id } of checked(storedLeads)) {
    if (row.table !== 'projects' || row.doc.lead_id !== seat.id) throw incomplete()
    const item = await retained(item_id)
    if (item && sameReference(seat, item)) assignments.push(['storedLead', item_id, row.doc.id])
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
    const storedShares = ctx.db
      .query('deleted_rows')
      .withIndex('by_org_table_team', (q) =>
        q
          .eq('org_id', seat.org_id)
          .eq('table', 'project_team_access')
          .eq('row.doc.team_id', member.team_id),
      )
    let team: Doc<'teams'> | null | undefined
    for await (const { row, item_id } of checked(storedShares)) {
      if (row.table !== 'project_team_access') throw incomplete()
      if (team === undefined) team = await lookup(() => byId(ctx, 'teams', member.team_id))
      const item = await retained(item_id)
      if (item && sameReference(team, item)) {
        const { team_id, project_id, level } = row.doc
        assignments.push(['storedShare', item_id, team_id, project_id, level])
      }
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
