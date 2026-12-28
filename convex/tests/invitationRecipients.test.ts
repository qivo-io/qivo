import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { api, internal } from '../_generated/api'
import { as, expectRefusal, newT, plantIssue, plantSeat, uuid, withOrg } from './helpers.setup'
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
  const change = async (new_email: string, org_role?: 'viewer' | 'guest') => {
    const confirmation = await admin.query(api.profiles.invitationAccess, {
      org_id,
      profile_id: seat.id,
      email,
      new_email,
    })
    await admin.mutation(api.profiles.update, {
      org_id,
      id: seat.id,
      patch: { email: new_email, org_role },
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

it.each(['project lead', 'User grant', 'team leader', 'team membership'])(
  'reports a changed recipient when the new role also prevents the selected %s',
  async (role) => {
    const { admin, member, seat, project, change } = await fixture()
    if (role === 'team leader') await admin.mutation(api.teams.addMember, member)
    await change('replacement@example.test', role === 'team membership' ? 'guest' : 'viewer')
    const save = (expected_recipient?: string | null) => {
      if (role === 'project lead')
        return admin.mutation(api.projects.update, {
          ...project,
          patch: { lead_id: seat.id },
          expected_recipient,
        })
      if (role === 'User grant')
        return admin.mutation(api.projects.setAccess, {
          ...project,
          user_id: seat.id,
          level: 'user',
          expected_recipient,
        })
      if (role === 'team leader')
        return admin.mutation(api.teams.setLeader, {
          ...member,
          is_leader: true,
          expected_recipient,
        })
      return admin.mutation(api.teams.addMember, { ...member, expected_recipient })
    }
    await stale(save(null))
    await expectRefusal(
      save(),
      role === 'project lead' ? 'rule' : 'forbidden',
      role === 'team membership' ? /guest/ : /viewer/,
    )
  },
)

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
  const current = choice.invitation_revision ?? null
  await add(current)
  await stale(add(null))
  expect(await add(current)).toBeNull()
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
  const current = row.invitation_revision ?? null
  await promote(current)
  await stale(promote(null))
  expect(await promote(current)).toBeNull()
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
  const current = choice.invitation_revision ?? null
  expect(await grant(current)).toEqual({ changed: true })
  await stale(grant(null))
  expect(await grant(current)).toEqual({ changed: false })
  const users = await admin.query(api.projectSettings.users, args)
  expect(selected(users, seat.id)).toMatchObject({
    level: 'user',
    invitation_revision: choice.invitation_revision,
  })
})

it('does not invite a guest at a corrected-away address until a fresh lookup finds no one', async () => {
  const { admin, project, org_id, change, seat } = await fixture()
  const args = { org_id, project_id: project.id, email: 'original@example.test' }
  const lookup = () => admin.query(api.projectSettings.inviteTarget, args)
  expect(await lookup()).toMatchObject({ state: 'ready', person: { id: seat.id }, level: null })
  await change('corrected@example.test')
  const invite = { ...args, level: 'viewer', expected: { level: null } }
  await stale(
    admin.mutation(api.projects.inviteGuest, {
      ...invite,
      expected_target: { profile_id: seat.id, invitation_revision: null },
    }),
  )
  expect(await lookup()).toEqual({ state: 'ready', person: null, level: null })
  expect(
    await admin.mutation(api.projects.inviteGuest, { ...invite, expected_target: null }),
  ).toMatchObject({ emailed: true })
})

it('does not grant access to a new holder of the address after a guest lookup', async () => {
  const { admin, project, org_id, change, seat } = await fixture()
  const args = { org_id, project_id: project.id, email: 'corrected@example.test' }
  const lookup = () => admin.query(api.projectSettings.inviteTarget, args)
  expect(await lookup()).toEqual({ state: 'ready', person: null, level: null })
  await change(args.email)
  const invite = { ...args, level: 'user', expected: { level: null } }
  await stale(admin.mutation(api.projects.inviteGuest, { ...invite, expected_target: null }))
  const found = await lookup()
  if (found.state !== 'ready' || !found.person) throw new Error('Expected the corrected invitation')
  expect(found).toMatchObject({
    person: { id: seat.id, invitation_revision: expect.any(String) },
    level: null,
  })
  const expected_target = {
    profile_id: found.person.id,
    invitation_revision: found.person.invitation_revision ?? null,
  }
  expect(await admin.mutation(api.projects.inviteGuest, { ...invite, expected_target })).toEqual({
    id: seat.id,
    emailed: false,
  })
})

it.each(['a replacement profile', 'the corrected profile'])(
  'does not grant access after the same address returns to %s',
  async (holder) => {
    const { t, admin, project, org_id, change, seat } = await fixture()
    const email = 'original@example.test'
    await change('corrected@example.test')
    if (holder === 'a replacement profile') await plantSeat(t, { org_id, email })
    else {
      await t.mutation(internal.adminOrgs.updateInvite, {
        profile_id: seat.id,
        name: seat.name,
        email,
        actor: { auth_user_id: uuid(), email: 'operator@example.test' },
      })
    }
    const args = { org_id, project_id: project.id, email }
    await stale(
      admin.mutation(api.projects.inviteGuest, {
        ...args,
        level: 'viewer',
        expected: { level: null },
        expected_target: { profile_id: seat.id, invitation_revision: null },
      }),
    )
    expect(await admin.query(api.projectSettings.inviteTarget, args)).toMatchObject({
      state: 'ready',
      person: { id: expect.any(String) },
      level: null,
    })
  },
)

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
  await stale(assign(first))
  expect(await assign(current)).toBeNull()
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
    const refusal = await stale(create(null))
    expect(refusal.data).toEqual({
      code: 'rule',
      message: 'The invitation recipient changed. Select the person again before saving.',
      changed_recipient: seat.id,
    })
    const rows = await admin.query(api.projectSettings.leadCandidates, { org_id })
    const choice = selected(rows, seat.id)
    expect(await create(choice.invitation_revision ?? null)).toMatchObject({ id })
  },
)

it.each([
  { role: 'direct grant', kind: 'person' },
  { role: 'lead', kind: 'agent' },
] as const)('rejects a stale $role after ID reuse by a new $kind', async ({ role, kind }) => {
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { t, admin, org_id, seat } = await fixture()
  const choose = async () => {
    if (role === 'lead') {
      const rows = await admin.query(api.projectSettings.leadCandidates, { org_id })
      return selected(rows, seat.id).invitation_revision ?? null
    }
    const row = selected(await admin.query(api.projectSettings.candidates, { org_id }), seat.id)
    if (row.type !== 'user') throw new Error('Expected a user')
    return row.invitation_revision ?? null
  }
  const original = await choose()
  await admin.mutation(api.profiles.remove, {
    org_id,
    id: seat.id,
    expected_invitation_email: seat.email,
  })
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  await admin.mutation(api.profiles.create, {
    org_id,
    id: seat.id,
    kind,
    name: 'Taylor',
    email: kind === 'person' ? 'taylor@example.test' : undefined,
    org_role: 'user',
    color: '#7a7ad0',
  })
  const id = uuid()
  const create = (revision: string | null) =>
    admin.mutation(api.projects.create, {
      org_id,
      id,
      type: 'meta',
      name: 'Navigation',
      key: 'NAV',
      ...(role === 'lead' ? { lead_id: seat.id } : { access: { [seat.id]: 'user' as const } }),
      expected_recipients: { [seat.id]: revision },
    })
  const refusal = await stale(create(original))
  expect(refusal.data).toMatchObject({ changed_recipient: seat.id })
  expect(await create(await choose())).toMatchObject({ id })
})

it('refuses to remove a transferred team membership until the corrected recipient is selected', async () => {
  const { admin, org_id, team, member, seat, change } = await fixture()
  await admin.mutation(api.teams.addMember, { ...member, expected_recipient: null })
  const preview = (expected_recipient: string | null) =>
    admin.query(api.accessRemovals.preview, {
      org_id,
      change: { kind: 'team_member', team_id: team.team_id, user_id: seat.id, expected_recipient },
    })
  const remove = (expected_recipient: string | null) =>
    admin.mutation(api.teams.removeMember, {
      ...member,
      expected_recipient,
      on_held_tasks: 'leave',
    })
  expect(await preview(null)).toMatchObject({ state: 'ok', pending: true, tasks: 0 })
  await change('replacement@example.test')
  await stale(remove(null))
  expect(await preview(null)).toMatchObject({
    state: 'refused',
    message: expect.stringMatching(/recipient changed/),
  })
  const row = selected(await admin.query(api.teams.members, team), seat.id)
  await remove(row.invitation_revision ?? null)
  expect(await preview(row.invitation_revision ?? null)).toMatchObject({
    state: 'ok',
    pending: false,
  })
})

it('refuses to turn a transferred grant into Viewer access from a stale task review', async () => {
  const { t, f, admin, org_id, project, seat, change } = await fixture()
  const grant = { ...project, user_id: seat.id }
  await admin.mutation(api.projects.setAccess, {
    ...grant,
    expected_recipient: null,
    level: 'user',
  })
  await plantIssue(t, { org_id, project_id: f.sub.id, assignee_id: seat.id })
  const preview = () =>
    admin.query(api.accessRemovals.preview, {
      org_id,
      change: {
        kind: 'user_grant',
        project_id: project.id,
        user_id: seat.id,
        expected_recipient: null,
      },
    })
  const remove = (expected_recipient: string | null) =>
    admin.mutation(api.projects.removeAccess, {
      ...grant,
      expected_recipient,
      on_held_tasks: 'keep_as_viewer',
    })
  expect(await preview()).toMatchObject({ state: 'ok', tasks: 1, keep: { allowed: true } })
  await change('replacement@example.test')
  await stale(remove(null))
  expect(await preview()).toMatchObject({
    state: 'refused',
    message: expect.stringMatching(/recipient changed/),
  })
  const read = async () =>
    selected(
      await admin.query(api.projectSettings.users, { org_id, project_id: project.id }),
      seat.id,
    )
  const row = await read()
  expect(row.level).toBe('user')
  await remove(row.invitation_revision ?? null)
  expect((await read()).level).toBe('viewer')
})

it('keeps the recipient revision out of exported profile data', async () => {
  const { t, seat, org_id } = await fixture()
  await t.run((ctx) => ctx.db.patch(seat._id, { invitation_revision: uuid() }))
  const rows = await sectionRows(t, org_id, 'profiles')
  const exported = rows.find((row) => row.id === seat.id)
  expect(exported).toMatchObject({ name: seat.name })
  expect(exported).not.toHaveProperty('invitation_revision')
})
