import { describe, expect, it } from 'vitest'
import { api } from '../_generated/api'
import { byId } from '../lib/db'
import { TRASH_BUDGET } from '../model/deletedItems'
import { as, expectRefusal, newT, plantSeat, withOrg } from './helpers.setup'
import {
  DAY,
  deleteProject,
  installTrashTimers,
  itemFor,
  runSteps,
  START,
  step,
  storedRows,
} from './trash.setup'

installTrashTimers()

async function invitation() {
  const t = newT({ transactionLimits: true })
  const f = await withOrg(t)
  const admin = as(t, f.admin)
  const org_id = f.org.id
  const email = 'anna@example.se'
  const new_email = 'anna.l@example.se'
  const seat = await plantSeat(t, { org_id, email })
  const review = () =>
    admin.query(api.profiles.invitationAccess, { org_id, profile_id: seat.id, email, new_email })
  const edit = (access_confirmation?: string) =>
    admin.mutation(api.profiles.update, {
      org_id,
      id: seat.id,
      patch: { email: new_email },
      access_confirmation,
    })
  const remove = async () => {
    await deleteProject(t, f, f.meta.id)
    await runSteps(t)
    return await itemFor(t, f.meta.id)
  }
  return { t, f, seat, admin, org_id, review, edit, remove }
}

const later = new Date(START + DAY).toISOString()

describe('correcting an invitation with access in Deleted items', () => {
  it('requires confirmation for an older grant and ignores a previous holder of the same id', async () => {
    const { t, f, seat, review, edit, remove } = await invitation()
    await t.run((ctx) =>
      ctx.db.insert('project_access', {
        project_id: f.sub.id,
        profile_id: seat.id,
        level: 'viewer',
      }),
    )
    const item = await remove()
    const grant = (await storedRows(t, item.id)).find((r) => r.grantee === seat.id)
    if (grant?.row.table !== 'project_access') throw new Error('Missing deleted grant')
    await t.run((ctx) => ctx.db.patch(grant._id, { grantee: undefined }))
    await expectRefusal(edit(), 'rule', /confirm/)
    const confirmation = await review()
    if (!confirmation) throw new Error('Expected to confirm the stored grant')
    const doc = grant.row.doc
    await t.run((ctx) =>
      ctx.db.patch(grant._id, { row: { table: 'project_access', doc: { ...doc, level: 'user' } } }),
    )
    await expectRefusal(edit(confirmation), 'rule', /confirm/)
    await t.run((ctx) => ctx.db.patch(seat._id, { created_at: later }))
    expect(await review()).toBeNull()
  })

  it('requires confirmation for a sub-project lead while the project is being restored', async () => {
    const { t, f, seat, admin, org_id, review, edit, remove } = await invitation()
    await t.run((ctx) => ctx.db.patch(f.sub._id, { lead_id: seat.id }))
    const item = await remove()
    TRASH_BUDGET.rows = 1
    await admin.mutation(api.deletedItems.restore, { org_id, ids: [item.id] })
    expect((await itemFor(t, f.meta.id)).state).toBe('restoring')
    await expectRefusal(edit(), 'rule', /confirm/)
    const confirmation = await review()
    if (!confirmation) throw new Error('Expected to confirm the stored lead')
    await edit(confirmation)
    expect(await admin.query(api.people.get, { org_id, id: seat.id })).toMatchObject({
      person: { email: 'anna.l@example.se' },
    })
  })

  it('rejects a stale confirmation when a deleted share no longer names the same team', async () => {
    const { t, f, seat, review, edit, remove } = await invitation()
    const team_id = f.team.id
    await t.run(async (ctx) => {
      await ctx.db.insert('team_members', { profile_id: seat.id, team_id, is_leader: false })
      await ctx.db.insert('project_team_access', { project_id: f.sub.id, team_id, level: 'user' })
    })
    await remove()
    const confirmation = await review()
    if (!confirmation) throw new Error('Expected to confirm membership')
    await t.run((ctx) => ctx.db.patch(f.team._id, { created_at: later }))
    await expectRefusal(edit(confirmation), 'rule', /confirm/)
  })

  it('checks a stored grant until reveal and ignores its cleanup copy after revocation', async () => {
    const { t, f, seat, admin, org_id, review, remove } = await invitation()
    await t.run(async (ctx) => {
      for (const project of [f.sub, f.sub2]) {
        await ctx.db.insert('project_access', {
          project_id: project.id,
          profile_id: seat.id,
          level: 'user',
        })
      }
    })
    const item = await remove()
    expect(await review()).toMatch(/^[a-f0-9]+$/)
    TRASH_BUDGET.rows = 1
    await admin.mutation(api.deletedItems.restore, { org_id, ids: [item.id] })
    for (let i = 0; !(await t.run((ctx) => byId(ctx, 'projects', f.sub.id))); i++) {
      expect(i).toBeLessThan(30)
      await step(t, item.id)
    }
    await t.run(async (ctx) => {
      const grants = await ctx.db
        .query('project_access')
        .withIndex('by_profile', (q) => q.eq('profile_id', seat.id))
        .collect()
      expect(grants).toHaveLength(2)
      for (const grant of grants) await ctx.db.delete(grant._id)
    })
    expect((await storedRows(t, item.id)).some((row) => row.grantee === seat.id)).toBe(true)
    expect(await review()).toBeNull()
  })
})
