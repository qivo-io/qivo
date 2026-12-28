import { expect, it } from 'vitest'
import { api } from '../_generated/api'
import { LIMITS } from '../lib/limits'
import { as, expectRefusal, NOW, newT, plantIssue, withOrg } from './helpers.setup'

it('counts a group assignee and a reviewer who keeps access once each, without the dormant reviewer', async () => {
  const t = newT({ transactionLimits: true })
  const f = await withOrg(t)
  const lead = as(t, f.user)
  const org_id = f.org.id
  const team_id = f.team.id
  const project_id = f.meta.id
  await lead.mutation(api.teams.addMember, { org_id, team_id, profile_id: f.agent.id })
  await lead.mutation(api.projects.setAccess, { org_id, id: project_id, team_id, level: 'user' })
  const sub = { org_id, project_id: f.sub.id }
  const group = await plantIssue(t, {
    ...sub,
    status: 'done',
    assignee_id: f.admin.id,
    reviewer_id: f.agent.id,
  })
  await plantIssue(t, { ...sub, parent_id: group.id, status: 'done' })
  await plantIssue(t, { ...sub, parent_id: group.id })
  await plantIssue(t, { ...sub, parent_id: group.id, status: 'done' })
  for (const project of [f.sub, f.sub2]) {
    const task = { org_id, project_id: project.id }
    const leaf = await plantIssue(t, { ...task, reviewer_id: f.user.id, status: 'review' })
    await plantIssue(t, { ...task, parent_id: leaf.id, archived_at: NOW })
  }

  const preview = () =>
    lead.query(api.accessRemovals.preview, {
      org_id,
      change: { kind: 'team_grant', project_id, team_id },
    })
  const keep = () =>
    lead.mutation(api.projects.removeAccess, {
      org_id,
      id: project_id,
      team_id,
      on_held_tasks: 'keep_as_viewer',
      expected_holders: [f.admin.id],
      expected_recipients: { [f.admin.id]: null },
    })
  const { max, refusal } = LIMITS.removalHolders
  try {
    Object.assign(LIMITS.removalHolders, { max: 1 })
    expect(await preview()).toMatchObject({
      state: 'ok',
      keep: { allowed: false, refusal },
      reassign: { allowed: false, refusal },
    })
    expect((await expectRefusal(keep(), 'rule')).data.message).toBe(refusal)

    const finished = await plantIssue(t, { ...sub, assignee_id: f.agent.id })
    await plantIssue(t, { ...sub, parent_id: finished.id, status: 'done' })
    Object.assign(LIMITS.removalHolders, { max: 2 })
    expect(await preview()).toMatchObject({
      state: 'ok',
      items: [{ task_id: group.id, role: 'assignee', holder_id: f.admin.id }],
      keep: { allowed: true },
      reassign: { allowed: true },
    })
    expect(await keep()).toEqual({ removed: true, stranded: 0 })
  } finally {
    Object.assign(LIMITS.removalHolders, { max })
  }
})

it('reassigns only groups with unfinished active subtasks regardless of the saved status', async () => {
  const t = newT({ transactionLimits: true })
  const f = await withOrg(t)
  const lead = as(t, f.user)
  const org_id = f.org.id
  const sub = { org_id, project_id: f.sub.id }
  const open = await plantIssue(t, { ...sub, assignee_id: f.guest.id, status: 'done' })
  await plantIssue(t, { ...sub, parent_id: open.id })
  const finished = await plantIssue(t, { ...sub, assignee_id: f.guest.id })
  await plantIssue(t, { ...sub, parent_id: finished.id, status: 'done' })
  await plantIssue(t, { ...sub, parent_id: finished.id, archived_at: NOW })

  await lead.mutation(api.projects.removeAccess, {
    org_id,
    id: f.meta.id,
    user_id: f.guest.id,
    on_held_tasks: { reassign_to: f.user.id },
    expected_recipients: { [f.guest.id]: null, [f.user.id]: null },
  })
  const groups = await t.run(async (ctx) => [
    await ctx.db.get(open._id),
    await ctx.db.get(finished._id),
  ])
  expect(groups).toMatchObject([{ assignee_id: f.user.id }, { assignee_id: f.guest.id }])
})
