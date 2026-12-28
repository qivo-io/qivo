import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../_generated/api'
import {
  as,
  expectRefusal,
  newT,
  plantIssue,
  plantSeat,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import { keyOrg } from './nameKeys.setup'

afterEach(() => {
  vi.unstubAllEnvs()
})

async function fixture(kind: 'user_grant' | 'team_grant' | 'team_member' | 'delete_team') {
  vi.stubEnv('BETTER_AUTH_SECRET', 'removal-test-secret-for-invitation-confirmation')
  const t = newT()
  const f = await withReadingAdmin(t)
  const admin = as(t, f.admin)
  const org_id = f.org.id
  const holder = await plantSeat(t, { org_id, name: 'Sam Ellis', email: 'sam@example.test' })
  const taker = await plantSeat(t, { org_id, name: 'Ari Lee', email: 'ari@example.test' })
  await keyOrg(t, org_id)
  const project = { org_id, id: f.meta.id, level: 'user' as const }
  await admin.mutation(api.projects.setAccess, { ...project, user_id: taker.id })
  const team_id = uuid()
  const both = kind === 'team_grant' || kind === 'delete_team'
  if (kind === 'user_grant') {
    await admin.mutation(api.projects.setAccess, { ...project, user_id: holder.id })
  } else {
    await admin.mutation(api.teams.create, { org_id, id: team_id, name: 'Support' })
    await admin.mutation(api.teams.addMember, { org_id, team_id, profile_id: holder.id })
    if (both) await admin.mutation(api.teams.addMember, { org_id, team_id, profile_id: f.agent.id })
    await admin.mutation(api.projects.setAccess, { ...project, team_id })
  }
  const task = await plantIssue(t, {
    org_id,
    project_id: f.sub.id,
    assignee_id: holder.id,
    reviewer_id: both ? f.agent.id : undefined,
  })
  const correct = async (person: typeof holder) => {
    const new_email = 'replacement@example.test'
    const confirmation = await admin.query(api.profiles.invitationAccess, {
      org_id,
      profile_id: person.id,
      email: person.email ?? '',
      new_email,
    })
    await admin.mutation(api.profiles.update, {
      org_id,
      id: person.id,
      patch: { email: new_email },
      access_confirmation: confirmation ?? undefined,
    })
  }
  return { t, f, admin, org_id, team_id, holder, taker, task, correct }
}

it.each(['team_grant', 'delete_team'] as const)(
  'keeps %s intact until every new Viewer matches the reviewed recipient',
  async (kind) => {
    const { f, admin, org_id, team_id, holder, correct } = await fixture(kind)
    const project_id = f.meta.id
    const change = kind === 'team_grant' ? { kind, project_id, team_id } : { kind, team_id }
    const preview = () => admin.query(api.accessRemovals.preview, { org_id, change })
    const keep = (expected_recipients: Record<string, string | null>) => {
      const args = { org_id, on_held_tasks: 'keep_as_viewer' as const, expected_recipients }
      return kind === 'team_grant'
        ? admin.mutation(api.projects.removeAccess, { ...args, id: project_id, team_id })
        : admin.mutation(api.teams.deleteDeep, { ...args, id: team_id })
    }
    const grants = async () => {
      const users = await admin.query(api.projectSettings.users, { org_id, project_id })
      if (users.state !== 'ready') throw new Error(users.state)
      return users.rows.filter((row) => row.id === holder.id || row.id === f.agent.id)
    }
    expect(await preview()).toMatchObject({ state: 'ok', tasks: 1, keep: { allowed: true } })
    await correct(holder)
    const stale = { [holder.id]: null, [f.agent.id]: null }
    await expectRefusal(keep(stale), 'rule', /recipient changed/)
    const fresh = await preview()
    if (fresh.state !== 'ok') throw new Error(fresh.state)
    expect(fresh).toMatchObject({ pending: true, tasks: 1 })
    const person = fresh.people.find((row) => row.id === holder.id)
    expect(person).toEqual({
      id: holder.id,
      name: holder.name,
      kind: 'person',
      org_role: 'user',
      invitation_revision: expect.any(String),
    })
    const revision = person?.invitation_revision ?? null
    await expectRefusal(keep({ [holder.id]: revision }), 'rule')
    expect(await grants()).toEqual([])
    await keep({ [holder.id]: revision, [f.agent.id]: null, [f.otherAdmin.id]: 'unused' })
    expect(await grants()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: holder.id, level: 'viewer' }),
        expect.objectContaining({ id: f.agent.id, level: 'viewer' }),
      ]),
    )
  },
)

it.each(['user_grant', 'team_member'] as const)(
  'refuses a stale or missing Reassign choice during %s removal and accepts a fresh pick',
  async (kind) => {
    const { t, f, admin, org_id, team_id, holder, taker, task, correct } = await fixture(kind)
    const user_id = holder.id
    const change =
      kind === 'user_grant' ? { kind, project_id: f.meta.id, user_id } : { kind, team_id, user_id }
    const choices = async () => {
      const list = await admin.query(api.accessRemovals.reassignChoices, { org_id, change })
      if (list.state !== 'ready') throw new Error(list.state)
      return list.rows.find((row) => row.id === taker.id)
    }
    const transfer = (expected_recipients: Record<string, string | null>) => {
      const args = { org_id, on_held_tasks: { reassign_to: taker.id }, expected_recipients }
      return kind === 'user_grant'
        ? admin.mutation(api.projects.removeAccess, { ...args, id: f.meta.id, user_id })
        : admin.mutation(api.teams.removeMember, { ...args, team_id, profile_id: user_id })
    }
    expect(await choices()).not.toHaveProperty('invitation_revision')
    await correct(taker)
    const stale = { [user_id]: null, [taker.id]: null }
    await expectRefusal(transfer(stale), 'rule', /recipient changed/)
    await expectRefusal(transfer({ [user_id]: null }), 'rule')
    expect(await t.run((ctx) => ctx.db.get(task._id))).toMatchObject({ assignee_id: user_id })
    const choice = await choices()
    expect(choice).toMatchObject({ id: taker.id, invitation_revision: expect.any(String) })
    expect(choice).not.toHaveProperty('email')
    const revision = choice?.invitation_revision ?? null
    expect(
      await admin.query(api.accessRemovals.preview, { org_id, change, reassign_to: taker.id }),
    ).toMatchObject({
      state: 'ok',
      pending: true,
      tasks: 1,
      reassign: { holder_eligible: true, holder_revision: revision },
    })
    await transfer({ [user_id]: null, [taker.id]: revision })
    expect(await t.run((ctx) => ctx.db.get(task._id))).toMatchObject({ assignee_id: taker.id })
  },
)

it('checks the losing holder even when the task will be unassigned', async () => {
  const { t, f, admin, org_id, holder, task, correct } = await fixture('user_grant')
  const unassign = (expected_recipients: Record<string, string | null>) =>
    admin.mutation(api.projects.removeAccess, {
      org_id,
      id: f.meta.id,
      user_id: holder.id,
      on_held_tasks: { reassign_to: null },
      expected_recipients,
    })
  await expectRefusal(unassign({}), 'rule')
  await correct(holder)
  await expectRefusal(unassign({ [holder.id]: null }), 'rule', /recipient changed/)
  const preview = await admin.query(api.accessRemovals.preview, {
    org_id,
    change: { kind: 'user_grant', project_id: f.meta.id, user_id: holder.id },
    reassign_to: holder.id,
  })
  if (preview.state !== 'ok') throw new Error(preview.state)
  expect(preview.reassign.holder_eligible).toBe(false)
  expect(preview.reassign).not.toHaveProperty('holder_revision')
  expect(await unassign({ [holder.id]: preview.people[0].invitation_revision ?? null })).toEqual({
    removed: true,
    stranded: 0,
  })
  expect(await t.run((ctx) => ctx.db.get(task._id))).not.toHaveProperty('assignee_id')
})
