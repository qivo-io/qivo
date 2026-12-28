import { afterEach, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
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
  const correct = async (person: typeof holder, org_role?: 'viewer') => {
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
      patch: { email: new_email, org_role },
      access_confirmation: confirmation ?? undefined,
    })
  }
  return { t, f, admin, org_id, team_id, holder, taker, task, correct }
}

it.each(['team_grant', 'delete_team'] as const)(
  'rolls back %s when someone finishes their last task before reassignment',
  async (kind) => {
    const { t, f, admin, org_id, team_id, holder, taker, task } = await fixture(kind)
    const open = await plantIssue(t, { org_id, project_id: f.sub.id, assignee_id: holder.id })
    const transfer = (expected_holders: string[]) => {
      const args = {
        org_id,
        on_held_tasks: { reassign_to: taker.id },
        expected_holders,
        expected_recipients: { [holder.id]: null, [f.agent.id]: null, [taker.id]: null },
      }
      return kind === 'team_grant'
        ? admin.mutation(api.projects.removeAccess, { ...args, id: f.meta.id, team_id })
        : admin.mutation(api.teams.deleteDeep, { ...args, id: team_id })
    }
    await admin.mutation(api.issues.update, { org_id, id: task.id, patch: { status: 'done' } })
    await expectRefusal(transfer([holder.id, f.agent.id]), 'rule', /affected people changed/)
    expect(await t.run((ctx) => ctx.db.get(open._id))).toMatchObject({ assignee_id: holder.id })
    await transfer([holder.id])
    expect(await t.run((ctx) => ctx.db.get(open._id))).toMatchObject({ assignee_id: taker.id })
  },
)

it('checks the reviewed people even when deleting a team leaves tasks in place', async () => {
  const { f, admin, org_id, team_id, holder, taker } = await fixture('delete_team')
  const remove = (expected_holders: string[]) =>
    admin.mutation(api.teams.deleteDeep, {
      org_id,
      id: team_id,
      on_held_tasks: 'leave',
      expected_holders,
      expected_recipients: { [holder.id]: null, [f.agent.id]: null },
    })
  await expectRefusal(remove([holder.id, taker.id]), 'rule', /affected people changed/)
  await expectRefusal(remove([holder.id]), 'rule', /affected people changed/)
  await remove([f.agent.id, holder.id])
  await expectRefusal(remove([]), 'not_found')
})

it('checks every reviewed invitation before leaving tasks during a billing pause', async () => {
  const { f, admin, org_id, team_id, holder, correct } = await fixture('team_grant')
  const remove = (expected_recipients?: Record<string, string | null>) =>
    admin.mutation(api.projects.removeAccess, {
      org_id,
      id: f.meta.id,
      team_id,
      on_held_tasks: 'leave',
      expected_holders: [f.agent.id, holder.id],
      expected_recipients,
    })
  await correct(holder)
  vi.stubEnv('BILLING_ENABLED', 'true')
  const stale = { [holder.id]: null, [f.agent.id]: null }
  await expectRefusal(remove(stale), 'rule', /recipient changed/)
  await expectRefusal(remove(), 'rule', /recipient changed/)
  const preview = await admin.query(api.accessRemovals.preview, {
    org_id,
    change: { kind: 'team_grant', project_id: f.meta.id, team_id },
  })
  if (preview.state !== 'ok') throw new Error(preview.state)
  expect(preview.leave_only).toBe(true)
  const revision = preview.people.find((p) => p.id === holder.id)?.invitation_revision
  if (!revision) throw new Error('Missing recipient revision')
  await expectRefusal(remove({ [holder.id]: revision }), 'rule', /recipient changed/)
  expect(await remove({ [holder.id]: revision, [f.agent.id]: null })).toEqual({
    removed: true,
    stranded: 2,
  })
})

it.each(['user_grant', 'team_member', 'team_grant'] as const)(
  'checks the selected replacement when a billing pause leaves tasks in place for %s',
  async (kind) => {
    const { t, f, admin, org_id, team_id, holder, taker, task } = await fixture(kind)
    const project_id = f.meta.id
    const user_id = holder.id
    const change =
      kind === 'team_grant'
        ? { kind, project_id, team_id }
        : kind === 'team_member'
          ? { kind, team_id, user_id }
          : { kind, project_id, user_id }
    const preview = () =>
      admin.query(api.accessRemovals.preview, {
        org_id,
        change,
        reassign_to: taker.id,
        expected_holder_revision: null,
      })
    const leave = (revision: string | null) => {
      const args = {
        org_id,
        on_held_tasks: 'leave' as const,
        expected_taker: taker.id,
        expected_recipients: { [user_id]: null, [f.agent.id]: null, [taker.id]: revision },
      }
      if (kind === 'team_grant') {
        return admin.mutation(api.projects.removeAccess, {
          ...args,
          id: project_id,
          team_id,
          expected_holders: [user_id, f.agent.id],
        })
      }
      return kind === 'team_member'
        ? admin.mutation(api.teams.removeMember, { ...args, team_id, profile_id: user_id })
        : admin.mutation(api.projects.removeAccess, { ...args, id: project_id, user_id })
    }
    expect(await preview()).toMatchObject({ reassign: { holder_eligible: true } })
    vi.stubEnv('BILLING_ENABLED', 'true')
    expect(await preview()).toMatchObject({ leave_only: true, tasks: 1 })
    const email = 'replacement@example.test'
    const confirmation = await admin.query(api.profiles.invitationAccess, {
      org_id,
      profile_id: taker.id,
      email: taker.email ?? '',
      new_email: email,
    })
    await t.mutation(internal.adminOrgs.updateInvite, {
      actor: { auth_user_id: uuid(), email: 'operator@example.test' },
      profile_id: taker.id,
      name: taker.name,
      email,
      access_confirmation: confirmation ?? undefined,
    })
    await expectRefusal(leave(null), 'rule', /recipient changed/)
    expect(await preview()).toMatchObject({ pending: true, tasks: 1 })
    const users = await admin.query(api.projectSettings.users, { org_id, project_id })
    if (users.state !== 'ready') throw new Error(users.state)
    const revision = users.rows.find((row) => row.id === taker.id)?.invitation_revision
    if (!revision) throw new Error('Missing recipient revision')
    await leave(revision)
    expect(await preview()).toMatchObject({ pending: false })
    expect(await t.run((ctx) => ctx.db.get(task._id))).toMatchObject({ assignee_id: holder.id })
  },
)

it('checks the replacement when the last task becomes Done before handover', async () => {
  const { f, admin, org_id, holder, taker, task, correct } = await fixture('user_grant')
  const transfer = (expected_recipients: Record<string, string | null>) =>
    admin.mutation(api.projects.removeAccess, {
      org_id,
      id: f.meta.id,
      user_id: holder.id,
      on_held_tasks: { reassign_to: taker.id },
      expected_taker: taker.id,
      expected_recipients,
    })
  await admin.mutation(api.issues.update, { org_id, id: task.id, patch: { status: 'done' } })
  await expectRefusal(transfer({ [holder.id]: null }), 'rule', /recipient changed/)
  await correct(taker)
  await expectRefusal(
    transfer({ [holder.id]: null, [taker.id]: null }),
    'rule',
    /recipient changed/,
  )
})

it('refuses unavailable replacements uniformly even when team deletion skips task review', async () => {
  const { t, f, admin, org_id, team_id, taker } = await fixture('delete_team')
  const personal = await plantSeat(t, { org_id, kind: 'agent', personal_owner_id: f.admin.id })
  const remove = (expected_taker: string) =>
    admin.mutation(api.teams.deleteDeep, {
      org_id,
      id: team_id,
      expected_taker,
      expected_recipients: { [expected_taker]: null, [f.viewer.id]: 'unused' },
    })
  for (const id of [uuid(), f.otherAdmin.id, personal.id]) {
    await expectRefusal(remove(id), 'rule', /recipient changed/)
  }
  await remove(taker.id)
  await expectRefusal(remove(taker.id), 'not_found')
})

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

async function grantPreview() {
  const setup = await fixture('user_grant')
  const { f, admin, org_id, holder } = setup
  const change = { kind: 'user_grant' as const, project_id: f.meta.id, user_id: holder.id }
  const preview = async (reassign_to: string, expected_holder_revision?: string | null) => {
    const result = await admin.query(api.accessRemovals.preview, {
      org_id,
      change,
      reassign_to,
      expected_holder_revision,
    })
    if (result.state !== 'ok') throw new Error(result.state)
    return result.reassign
  }
  return { ...setup, preview }
}

it('distinguishes a changed Viewer from an unchanged or unavailable taker without revealing a revision', async () => {
  const { t, f, admin, org_id, taker, correct, preview } = await grantPreview()
  const unavailable = { allowed: true, permitted: true, refusal: null, holder_eligible: false }
  const personal = await plantSeat(t, { org_id, kind: 'agent', personal_owner_id: f.admin.id })
  for (const id of [uuid(), f.otherAdmin.id, personal.id]) {
    expect(await preview(id, 'picked')).toEqual(unavailable)
  }
  expect(await preview(f.viewer.id, null)).toEqual(unavailable)
  await correct(taker, 'viewer')
  expect(await preview(taker.id, null)).toEqual({ ...unavailable, holder_changed: true })
  expect(await preview(taker.id)).toEqual(unavailable)
  await admin.mutation(api.profiles.update, { org_id, id: taker.id, patch: { org_role: 'user' } })
  const eligible = await preview(taker.id, null)
  expect(eligible).toMatchObject({
    holder_eligible: true,
    holder_changed: true,
    holder_revision: expect.any(String),
  })
  expect(await preview(taker.id, eligible.holder_revision)).toEqual({
    ...unavailable,
    holder_eligible: true,
    holder_revision: eligible.holder_revision,
  })
})

it('reports a corrected invitation without a revision after the admin loses Edit', async () => {
  const { t, f, admin, org_id, taker, correct, preview } = await grantPreview()
  expect(await preview(taker.id, null)).toMatchObject({ allowed: true, holder_eligible: true })
  await admin.mutation(api.projects.setAccess, {
    org_id,
    id: f.meta.id,
    user_id: f.admin.id,
    level: 'viewer',
  })
  const disabled = {
    allowed: false,
    permitted: false,
    refusal: 'no write access to this project',
    holder_eligible: false,
  }
  expect(await preview(taker.id, null)).toEqual(disabled)
  await correct(taker)
  expect(await preview(taker.id)).toEqual(disabled)
  const personal = await plantSeat(t, { org_id, kind: 'agent', personal_owner_id: f.admin.id })
  for (const id of [uuid(), f.otherAdmin.id, personal.id]) {
    expect(await preview(id, 'picked')).toEqual(disabled)
  }
  expect(await preview(taker.id, null)).toEqual({ ...disabled, holder_changed: true })
})

it('refuses a stale handover before checking the new Viewer’s eligibility and rolls back removal', async () => {
  const { t, f, admin, org_id, holder, taker, task, correct } = await fixture('user_grant')
  const transfer = (reassign_to: string, revision: string | null) =>
    admin.mutation(api.projects.removeAccess, {
      org_id,
      id: f.meta.id,
      user_id: holder.id,
      on_held_tasks: { reassign_to },
      expected_recipients: { [holder.id]: null, [reassign_to]: revision },
    })
  const personal = await plantSeat(t, { org_id, kind: 'agent', personal_owner_id: f.admin.id })
  for (const id of [uuid(), f.otherAdmin.id, personal.id]) {
    await expectRefusal(transfer(id, 'picked'), 'rule', /only be assigned/)
  }
  await correct(taker, 'viewer')
  await expectRefusal(transfer(taker.id, null), 'rule', /recipient changed/)
  const rows = await admin.query(api.projectSettings.users, { org_id, project_id: f.meta.id })
  if (rows.state !== 'ready') throw new Error(rows.state)
  const revision = rows.rows.find((row) => row.id === taker.id)?.invitation_revision
  if (!revision) throw new Error('Missing recipient revision')
  await expectRefusal(transfer(taker.id, revision), 'rule', /only be assigned/)
  expect(await t.run((ctx) => ctx.db.get(task._id))).toMatchObject({ assignee_id: holder.id })
  await admin.mutation(api.profiles.update, { org_id, id: taker.id, patch: { org_role: 'user' } })
  expect(await transfer(taker.id, revision)).toEqual({ removed: true, stranded: 0 })
  expect(await t.run((ctx) => ctx.db.get(task._id))).toMatchObject({ assignee_id: taker.id })
})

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
