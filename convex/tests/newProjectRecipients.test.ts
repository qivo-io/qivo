import { expect, it } from 'vitest'
import { api } from '../_generated/api'
import { as, expectRefusal, newT, plantSeat, uuid, withOrg } from './helpers.setup'

async function fixture() {
  const t = newT()
  const { org, admin, otherAdmin, meta } = await withOrg(t)
  const caller = as(t, admin)
  const org_id = org.id
  const seat = await plantSeat(t, { org_id, name: 'Sam Ellis', email: 'sam@example.test' })
  const project = { org_id, id: uuid(), type: 'meta' as const, key: 'DOCS', name: 'Documentation' }
  const create = (
    id: string,
    role: 'lead' | 'user' | 'sub-project lead',
    revision: string | null = null,
  ) =>
    caller.mutation(api.projects.create, {
      ...project,
      ...(role === 'sub-project lead' && { type: 'project' as const, parent_id: meta.id }),
      ...(role === 'user' ? { access: { [id]: role } } : { lead_id: id }),
      expected_recipients: { [id]: revision },
    })
  return { t, caller, project, org_id, seat, admin, otherAdmin, create }
}

it.each(['lead', 'user'] as const)(
  'identifies a cancelled %s selection without distinguishing a foreign profile from a missing one',
  async (role) => {
    const { t, caller, project, org_id, seat, admin, otherAdmin, create } = await fixture()
    const personal = await plantSeat(t, { org_id, kind: 'agent', personal_owner_id: admin.id })
    await caller.mutation(api.profiles.remove, {
      org_id,
      id: seat.id,
      expected_invitation_email: seat.email,
    })
    for (const id of [seat.id, otherAdmin.id, personal.id, uuid()]) {
      const refusal = await expectRefusal(create(id, role, 'picked'), 'rule')
      expect(refusal.data).toEqual({
        code: 'rule',
        reason: 'recipient_unavailable',
        changed_recipient: id,
        message: 'A selected person is no longer available for that role.',
      })
    }
    expect(await caller.mutation(api.projects.create, project)).toMatchObject({ id: project.id })
  },
)

it.each(['lead', 'user', 'sub-project lead'] as const)(
  'reports both the changed recipient and the unavailable %s role after a demotion to Viewer',
  async (role) => {
    const { caller, org_id, seat, create } = await fixture()
    await caller.mutation(api.profiles.update, {
      org_id,
      id: seat.id,
      patch: { email: 'replacement@example.test', org_role: 'viewer' },
    })
    const refusal = await expectRefusal(create(seat.id, role), 'rule')
    expect(refusal.data).toEqual({
      code: 'rule',
      reason: 'recipient_unavailable',
      changed_recipient: seat.id,
      recipient_changed: true,
      message: 'The invitation recipient changed and can no longer receive that role.',
    })
  },
)

it('refuses a selected grant when the person becomes inactive before creation', async () => {
  const { caller, org_id, seat, create } = await fixture()
  await caller.mutation(api.profiles.deactivate, { org_id, id: seat.id })
  const refusal = await expectRefusal(create(seat.id, 'user'), 'rule')
  expect(refusal.data).toEqual({
    code: 'rule',
    reason: 'recipient_unavailable',
    changed_recipient: seat.id,
    message: 'A selected person is no longer available for that role.',
  })
})
