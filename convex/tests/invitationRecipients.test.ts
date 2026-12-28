import { afterEach, expect, it, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import { as, expectRefusal, newT, plantSeat, uuid, withOrg } from './helpers.setup'
import { keyOrg } from './nameKeys.setup'
import { sectionRows } from './orgExport.setup'

afterEach(() => {
  vi.unstubAllEnvs()
})

async function fixture() {
  vi.stubEnv('BETTER_AUTH_SECRET', 'recipient-test-secret-for-invitation-confirmation')
  const t = newT()
  const f = await withOrg(t)
  const org_id = f.org.id
  const admin = as(t, f.admin)
  const email = 'original@example.test'
  const seat = await plantSeat(t, { org_id, name: 'Sam Ellis', email })
  await keyOrg(t, org_id)
  const team = { org_id, team_id: f.team.id }
  const member = { ...team, profile_id: seat.id }
  const project = { org_id, id: f.meta.id }
  const change = async (new_email: string) => {
    const confirmation = await admin.query(api.profiles.invitationAccess, {
      org_id,
      profile_id: seat.id,
      email,
      new_email,
    })
    await admin.mutation(api.profiles.update, {
      org_id,
      id: seat.id,
      patch: { email: new_email },
      access_confirmation: confirmation ?? undefined,
    })
  }
  return { t, f, admin, org_id, seat, team, member, project, change }
}

function selected<R extends { id: string }>(result: { state: string; rows?: R[] }, id: string) {
  const row = result.rows?.find((person) => person.id === id)
  if (!row) throw new Error(`Missing choice in ${result.state} list`)
  return row
}

const stale = (call: Promise<unknown>) => expectRefusal(call, 'rule', /recipient changed/)

it('keeps a team selection tied to its recipient through a correction and claim', async () => {
  const { t, admin, team, member, seat, change } = await fixture()
  const choices = () => admin.query(api.teams.addable, team)
  expect(selected(await choices(), seat.id)).not.toHaveProperty('invitation_revision')
  const email = 'corrected@example.test'
  await change(email)
  const pending = selected(await choices(), seat.id)
  await t.mutation(internal.identity.claimSeatsInternal, {
    userId: uuid(),
    email,
    emailVerified: true,
  })
  const add = (expected_recipient: string | null) =>
    admin.mutation(api.teams.addMember, { ...member, expected_recipient })
  await stale(add(null))
  const choice = selected(await choices(), seat.id)
  expect(choice).toMatchObject({ pending: false, invitation_revision: expect.any(String) })
  expect(choice.invitation_revision).toBe(pending.invitation_revision)
  expect(choice).not.toHaveProperty('email')
  await add(choice.invitation_revision ?? null)
  expect(selected(await admin.query(api.teams.members, team), seat.id)).toMatchObject({
    is_leader: false,
    invitation_revision: choice.invitation_revision,
  })
})

it('rejects a stale promotion after a team membership transfers to another recipient', async () => {
  const { admin, team, member, seat, change } = await fixture()
  await admin.mutation(api.teams.addMember, { ...member, expected_recipient: null })
  await change('replacement@example.test')
  const promote = (expected_recipient: string | null) =>
    admin.mutation(api.teams.setLeader, { ...member, is_leader: true, expected_recipient })
  await stale(promote(null))
  const read = async () => selected(await admin.query(api.teams.members, team), seat.id)
  const row = await read()
  expect(row.is_leader).toBe(false)
  await promote(row.invitation_revision ?? null)
  expect((await read()).is_leader).toBe(true)
})

it('rejects a stale grant and preserves a fresh choice across a case-only email edit', async () => {
  const { t, f, admin, project, seat, change, org_id } = await fixture()
  const grant = (expected_recipient: string | null, caller = admin) =>
    caller.mutation(api.projects.setAccess, {
      ...project,
      user_id: seat.id,
      level: 'user',
      expected_recipient,
    })
  await change('second@example.test')
  await expectRefusal(grant(null, as(t, f.viewer)), 'forbidden')
  await stale(grant(null))
  const args = { org_id, project_id: project.id }
  const picker = await admin.query(api.projectSettings.candidates, args)
  const choice = selected(picker, seat.id)
  if (choice.type !== 'user') throw new Error('Expected a user')
  expect(choice).not.toHaveProperty('email')
  await admin.mutation(api.profiles.update, {
    org_id,
    id: seat.id,
    patch: { email: 'SECOND@example.test' },
  })
  expect(await grant(choice.invitation_revision ?? null)).toEqual({ changed: true })
  const users = await admin.query(api.projectSettings.users, args)
  expect(selected(users, seat.id)).toMatchObject({
    level: 'user',
    invitation_revision: choice.invitation_revision,
  })
})

it('refuses a lead chosen before a second correction in Qivo Admin', async () => {
  const { t, admin, org_id, project, seat, change } = await fixture()
  const lead = async () => {
    const rows = await admin.query(api.projectSettings.leadCandidates, {
      org_id,
      project_id: project.id,
    })
    return selected(rows, seat.id).invitation_revision ?? null
  }
  await change('second@example.test')
  const first = await lead()
  await t.mutation(internal.adminOrgs.updateInvite, {
    profile_id: seat.id,
    name: seat.name,
    email: 'original@example.test',
    actor: { auth_user_id: uuid(), email: 'operator@example.test' },
  })
  const assign = (expected_recipient: string | null) =>
    admin.mutation(api.projects.update, {
      ...project,
      patch: { lead_id: seat.id },
      expected_recipient,
    })
  await stale(assign(first))
  expect(first).toEqual(expect.any(String))
  const current = await lead()
  expect(current).toEqual(expect.any(String))
  expect(current).not.toBe(first)
  await assign(current)
  expect(await admin.query(api.projectSettings.get, { id: project.id })).toMatchObject({
    state: 'ok',
    lead: { id: seat.id, invitation_revision: current },
  })
})

it.each(['project lead', 'sub-project lead', 'direct grant'])(
  'refuses creation with a stale %s and accepts the same project after reselection',
  async (role) => {
    const { admin, org_id, project, seat, change } = await fixture()
    await change('corrected@example.test')
    const id = uuid()
    const create = (expected_recipient: string | null) =>
      admin.mutation(api.projects.create, {
        org_id,
        id,
        name: 'Navigation',
        key: 'NAV',
        type: role === 'sub-project lead' ? 'project' : 'meta',
        ...(role === 'sub-project lead' && { parent_id: project.id }),
        ...(role === 'direct grant'
          ? { access: { [seat.id]: 'user' as const } }
          : { lead_id: seat.id }),
        expected_recipients: { [seat.id]: expected_recipient, [uuid()]: 'unused' },
      })
    await stale(create(null))
    const rows = await admin.query(api.projectSettings.leadCandidates, { org_id })
    const choice = selected(rows, seat.id)
    expect(await create(choice.invitation_revision ?? null)).toMatchObject({ id })
  },
)

it('keeps the recipient revision out of exported profile data', async () => {
  const { t, seat, org_id } = await fixture()
  await t.run((ctx) => ctx.db.patch(seat._id, { invitation_revision: uuid() }))
  const rows = await sectionRows(t, org_id, 'profiles')
  const exported = rows.find((row) => row.id === seat.id)
  expect(exported).toMatchObject({ name: seat.name })
  expect(exported).not.toHaveProperty('invitation_revision')
})
