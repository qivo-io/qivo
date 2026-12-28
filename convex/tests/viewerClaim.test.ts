import { describe, expect, it } from 'vitest'
import { api, internal } from '../_generated/api'
import { projectLevel } from '../lib/access'
import { byId } from '../lib/db'
import { TRASH_BUDGET } from '../model/deletedItems'
import { as, expectRefusal, NOW, newT, plantProject, plantSeat, withOrg } from './helpers.setup'
import { expectReachExact, withReach } from './projectReach.setup'
import {
  deleteProject,
  installTrashTimers,
  itemFor,
  jobFor,
  runSteps,
  step,
  storedRows,
} from './trash.setup'

installTrashTimers()

async function invitation(t = newT({ transactionLimits: true })) {
  const f = await withOrg(t)
  const org_id = f.org.id
  const email = 'alex@example.test'
  const seat = await plantSeat(t, { org_id, email })
  const admin = as(t, f.admin)
  const demote = () =>
    admin.mutation(api.profiles.update, { org_id, id: seat.id, patch: { org_role: 'viewer' } })
  const claim = async () => {
    const userId = 'alex-login'
    await plantSeat(t, { org_id: f.otherOrg.id, email, auth_user_id: userId, accepted_at: NOW })
    const claimed = await t.mutation(internal.identity.claimSeatsInternal, {
      email,
      userId,
      emailVerified: true,
    })
    expect(claimed).toBe(1)
    expect(await t.run((ctx) => ctx.db.get(seat._id))).toMatchObject({
      auth_user_id: userId,
      org_role: 'guest',
    })
  }
  const level = (id: string) =>
    t.run(async (ctx) => {
      const me = await ctx.db.get(seat._id)
      const project = await byId(ctx, 'projects', id)
      if (!me || !project) throw new Error('Missing seat or project')
      return projectLevel(ctx, me, project)
    })
  return { t, f, org_id, seat, admin, demote, claim, level }
}

describe('claiming a Viewer invitation as a guest', () => {
  it('keeps an explicit User grant when the invitation already names a guest', async () => {
    const { t, f, org_id, seat, admin, claim, level } = await invitation()
    await admin.mutation(api.profiles.update, {
      org_id,
      id: seat.id,
      patch: { org_role: 'guest' },
    })
    await t.run((ctx) =>
      ctx.db.insert('project_access', { profile_id: seat.id, project_id: f.sub.id, level: 'user' }),
    )
    await claim()
    expect(await level(f.sub.id)).toBe('user')
  })

  it('leaves the invitation and grants intact when the claim cannot finish safely', async () => {
    const { t, seat, org_id, demote, claim } = await invitation(
      newT({ transactionLimits: { documentsWritten: 40 } }),
    )
    for (let i = 0; i < 35; i++) {
      const project = await plantProject(t, { org_id })
      await t.run((ctx) =>
        ctx.db.insert('project_access', {
          profile_id: seat.id,
          project_id: project.id,
          level: 'user',
        }),
      )
    }
    await demote()
    await expectRefusal(claim(), 'rule', /invitation/)
    const pending = await t.run((ctx) => ctx.db.get(seat._id))
    expect(pending?.org_role).toBe('viewer')
    expect(pending?.auth_user_id).toBeUndefined()
    const grants = await t.run((ctx) =>
      ctx.db
        .query('project_access')
        .withIndex('by_profile', (q) => q.eq('profile_id', seat.id))
        .collect(),
    )
    expect(grants.map((g) => g.level)).toEqual(Array(35).fill('user'))
  })

  it('keeps direct access read-only, including archived projects, until a new grant', async () => {
    const { t, f, org_id, seat, admin, demote, claim, level } = await invitation()
    const archived = await plantProject(t, { org_id, archived_at: NOW })
    await t.run(async (ctx) => {
      const profile_id = seat.id
      for (const project_id of [f.sub.id, archived.id])
        await ctx.db.insert('project_access', { profile_id, project_id, level: 'user' })
      await ctx.db.insert('team_members', { profile_id, team_id: f.team.id, is_leader: false })
      await ctx.db.insert('project_team_access', {
        project_id: f.hidden.id,
        team_id: f.team.id,
        level: 'user',
      })
    })
    await withReach(t)
    await demote()
    expect(await level(f.sub.id)).toBe('viewer')
    await claim()
    expect(await level(f.sub.id)).toBe('viewer')
    expect(await level(archived.id)).toBe('viewer')
    expect(await level(f.hidden.id)).toBeNull()
    await expectReachExact(t)
    await admin.mutation(api.projects.setAccess, {
      org_id,
      id: f.sub.id,
      user_id: seat.id,
      level: 'user',
    })
    expect(await level(f.sub.id)).toBe('user')
  })

  it.each(['before', 'during'])('keeps the same access when claimed %s a restore', async (when) => {
    const { t, f, org_id, seat, demote, claim, level } = await invitation()
    await t.run(async (ctx) => {
      await ctx.db.patch(f.sub._id, { lead_id: seat.id })
      await ctx.db.insert('project_access', {
        profile_id: seat.id,
        project_id: f.sub2.id,
        level: 'user',
      })
    })
    await withReach(t)
    await deleteProject(t, f, f.meta.id)
    await runSteps(t)
    const item = await itemFor(t, f.meta.id)
    if (when === 'before') {
      const grant = (await storedRows(t, item.id)).find((r) => r.grantee === seat.id)
      if (!grant) throw new Error('Missing stored grant')
      await t.run((ctx) => ctx.db.patch(grant._id, { grantee: undefined }))
    } else {
      TRASH_BUDGET.rows = 1
    }
    const restore = () =>
      as(t, f.user).mutation(api.deletedItems.restore, { org_id, ids: [item.id] })
    if (when === 'during') {
      await restore()
      for (let i = 0; (await jobFor(t, item.id))?.phase !== 'restore_reveal'; i++) {
        expect(i).toBeLessThan(50)
        await step(t, item.id)
      }
    }
    await demote()
    await claim()
    if (when === 'before') await restore()
    await runSteps(t)
    expect(await level(f.sub2.id)).toBe('viewer')
    expect(await level(f.sub.id)).toBeNull()
    expect(await level(f.meta.id)).toBe('viewer')
    await expectReachExact(t)
  })
})
