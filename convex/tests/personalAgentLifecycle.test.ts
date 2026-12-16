import { expect, it } from 'vitest'
import { api, internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { REMOVAL_BUDGET } from '../model/cascade'
import {
  as,
  expectRefusal,
  NOW,
  newT,
  plantIssue,
  plantMessage,
  plantSeat,
  type T,
  uuid,
  withOrg,
  withReadingAdmin,
} from './helpers.setup'
import { archiveOf, exportAs, settle } from './orgExport.setup'
import { assertNoDanglingRefs } from './refs.setup'
import { deleteTask, installTrashTimers, itemFor, liveTask, runSteps } from './trash.setup'

installTrashTimers()

const personal = (t: T, owner: Doc<'profiles'>, name: string, active = true) =>
  plantSeat(t, {
    org_id: owner.org_id,
    personal_owner_id: owner.id,
    kind: 'agent',
    plannable_hours: undefined,
    name,
    active,
    created_at: new Date().toISOString(),
  })

it('keeps personal agents out of user settings and refuses direct edits, reactivation and removal', async () => {
  const t = newT()
  const f = await withOrg(t)
  const admin = as(t, f.admin)
  const org_id = f.org.id
  const active = await personal(t, f.user, 'Editor')
  const retired = await personal(t, f.user, 'Translator', false)
  for (const { id } of [active, retired]) {
    expect(await admin.query(api.people.get, { org_id, id })).toEqual({ state: 'unavailable' })
    await expectRefusal(
      admin.mutation(api.profiles.update, { org_id, id, patch: { active: true, name: 'Proxy' } }),
      'not_found',
    )
    await expectRefusal(admin.mutation(api.profiles.deactivate, { org_id, id }), 'not_found')
    await expectRefusal(admin.mutation(api.profiles.remove, { org_id, id }), 'rule')
    await expectRefusal(admin.mutation(api.files.clearAvatar, { profile_id: id }), 'forbidden')
  }
  await admin.mutation(api.profiles.update, { org_id, id: f.agent.id, patch: { name: 'Relay 2' } })
  expect(await admin.query(api.people.get, { org_id, id: f.agent.id })).toMatchObject({
    state: 'ok',
    person: { name: 'Relay 2' },
  })
})

it('allows only organization agents to join teams, receive grants or become project lead', async () => {
  const t = newT()
  const f = await withOrg(t)
  const admin = as(t, f.admin)
  const agent = await personal(t, f.user, 'Editor')
  const org_id = f.org.id
  const add = (profile_id: string) =>
    admin.mutation(api.teams.addMember, { org_id, team_id: f.team.id, profile_id })
  const grant = (user_id: string) =>
    admin.mutation(api.projects.setAccess, { org_id, id: f.meta.id, user_id, level: 'user' })
  const lead = (lead_id: string) =>
    admin.mutation(api.projects.update, { org_id, id: f.meta.id, patch: { lead_id } })
  await expectRefusal(add(agent.id), 'not_found')
  await expectRefusal(
    admin.mutation(api.teamSync.stamp, { org_id, profile_id: agent.id }),
    'not_found',
  )
  await expectRefusal(grant(agent.id), 'not_found')
  await expectRefusal(lead(agent.id), 'rule')
  await expectRefusal(
    admin.mutation(api.projects.create, {
      org_id,
      id: uuid(),
      type: 'meta',
      name: 'Documentation',
      key: 'DOC',
      access: { [agent.id]: 'user' },
    }),
    'forbidden',
  )
  await add(f.agent.id)
  await grant(f.agent.id)
  expect(await t.run((ctx) => ctx.db.query('project_access').collect())).toContainEqual(
    expect.objectContaining({ profile_id: f.agent.id, project_id: f.meta.id, level: 'user' }),
  )
  await lead(f.agent.id)
  expect(await t.run((ctx) => ctx.db.get(f.meta._id))).toMatchObject({ lead_id: f.agent.id })
})

it('hands off work on access removal only to a seat and clears the old delegation', async () => {
  const t = newT()
  const f = await withReadingAdmin(t)
  const org_id = f.org.id
  const former = await personal(t, f.admin, 'Editor')
  const own = await personal(t, f.user, 'Translator')
  const task = await plantIssue(t, {
    org_id,
    project_id: f.sub.id,
    assignee_id: f.admin.id,
    assignee_agent_id: former.id,
  })
  const handOver = (reassign_to: string) =>
    as(t, f.user).mutation(api.projects.removeAccess, {
      org_id,
      id: f.meta.id,
      user_id: f.admin.id,
      on_held_tasks: { reassign_to },
    })
  await expectRefusal(handOver(own.id), 'rule')
  expect(await liveTask(t, task.id)).toMatchObject({
    assignee_id: f.admin.id,
    assignee_agent_id: former.id,
  })
  expect(await handOver(f.user.id)).toEqual({ removed: true, stranded: 0 })
  const handed = await liveTask(t, task.id)
  expect(handed?.assignee_id).toBe(f.user.id)
  expect(handed?.assignee_agent_id).toBeUndefined()
})

it('leaves personal profiles out of platform membership and prevents operator role changes', async () => {
  const t = newT()
  const f = await withOrg(t)
  await t.run((ctx) =>
    ctx.db.insert('platform_admins', {
      auth_user_id: f.admin.auth_user_id!,
      note: 'test',
      created_at: NOW,
    }),
  )
  const operator = as(t, f.admin)
  const org_id = f.org.id
  const before = await operator.action(api.adminStats.platformStats, {})
  const agent = await personal(t, f.user, 'Editor')
  await personal(t, f.user, 'Translator', false)
  const after = await operator.action(api.adminStats.platformStats, {})
  expect(after.totals.members).toBe(before.totals.members)
  expect(after.weekly).toEqual(before.weekly)
  expect(after.totals.db_total_bytes).toBeGreaterThan(before.totals.db_total_bytes)
  const orgs = await operator.action(api.adminStats.listOrgs, {})
  expect(orgs.find((o) => o.id === org_id)).toMatchObject({ member_count: 4, guest_count: 1 })
  const detail = await operator.action(api.adminPeople.orgDetail, { org_id })
  const users = await operator.action(api.adminPeople.userPage, { search: '', cursor: null })
  const seats = [f.admin, f.user, f.viewer, f.guest, f.agent].map((p) => p.id)
  expect(detail.members.map((p) => p.profile_id).sort()).toEqual(seats.sort())
  expect(users.rows.map((p) => p.profile_id).sort()).toEqual([...seats, f.otherAdmin.id].sort())
  await expectRefusal(
    operator.mutation(api.adminOrgs.setMemberRole, { profile_id: agent.id, role: 'viewer' }),
    'not_found',
  )
})

it('ends access on owner removal and clears current and retired agents over bounded steps', async () => {
  const t = newT()
  const f = await withOrg(t)
  const org_id = f.org.id
  const agent = await personal(t, f.user, 'Editor')
  const retired = await personal(t, f.user, 'Translator', false)
  const earlier = await personal(t, f.user, 'Indexer', false)
  const other = await personal(t, f.admin, 'Editor')
  const task = await plantIssue(t, {
    org_id,
    project_id: f.sub.id,
    assignee_id: f.user.id,
    assignee_agent_id: agent.id,
    reviewer_id: f.user.id,
    reviewer_agent_id: retired.id,
    created_by: retired.id,
  })
  const hash = uuid()
  await t.run(async (ctx) => {
    await ctx.db.insert('agent_keys', {
      id: uuid(),
      org_id,
      profile_id: agent.id,
      personal_owner_id: f.user.id,
      created_by: f.user.id,
      name: 'Editing',
      key_hash: hash,
      key_prefix: 'qva_012...abcde',
      created_at: NOW,
    })
    await ctx.db.insert('comments', {
      id: uuid(),
      issue_id: task.id,
      author: retired.id,
      edited_by: agent.id,
      body: 'Ready to publish',
      created_at: NOW,
    })
  })
  for (const p of [agent, retired, other]) {
    await plantMessage(t, { org_id, issue_id: task.id, recipient_id: p.id })
  }
  const login = () =>
    t.query(internal.machine.auth.lookupCredential, { hash, now: NOW, isAgent: true })
  expect(await login()).toMatchObject({ ok: true, cred: { profileId: agent.id } })
  REMOVAL_BUDGET.rows = 1
  const admin = as(t, f.admin)
  await admin.mutation(api.profiles.remove, { org_id, id: f.user.id })
  expect(await login()).toMatchObject({ ok: false, why: 'unknown' })
  expect(await t.run((ctx) => ctx.db.get(agent._id))).toBeNull()
  await t.mutation(internal.profileRemovals.step, { profile_id: f.user.id })
  const old = await t.run((ctx) => Promise.all([ctx.db.get(retired._id), ctx.db.get(earlier._id)]))
  expect(old.filter(Boolean)).toHaveLength(1)
  const replace = () =>
    admin.mutation(api.profiles.create, {
      org_id,
      id: f.user.id,
      name: 'Replacement',
      email: 'replacement@testbed.test',
      org_role: 'user',
      color: '#7a7ad0',
      kind: 'person',
    })
  await expectRefusal(replace(), 'bad_request')
  await runSteps(t)
  await assertNoDanglingRefs(t, 'after owner removal')
  await replace()
  expect(await t.run((ctx) => ctx.db.query('profile_removals').collect())).toEqual([])
  expect(await t.run((ctx) => ctx.db.query('agent_keys').collect())).toEqual([])
  expect(await t.run((ctx) => ctx.db.get(retired._id))).toBeNull()
  expect(await t.run((ctx) => ctx.db.get(earlier._id))).toBeNull()
  const messages = await t.run((ctx) => ctx.db.query('messages').collect())
  expect(messages.map((m) => m.recipient_id)).toEqual([other.id])
  const comments = await t.run((ctx) => ctx.db.query('comments').collect())
  expect(comments.map((c) => [c.body, c.author, c.edited_by])).toEqual([
    ['Ready to publish', undefined, undefined],
  ])
  const saved = await liveTask(t, task.id)
  expect(saved?.title).toBe(task.title)
  expect(saved?.created_by).toBeUndefined()
  expect(saved?.assignee_id).toBeUndefined()
  expect(saved?.assignee_agent_id).toBeUndefined()
  expect(saved?.reviewer_id).toBeUndefined()
  expect(saved?.reviewer_agent_id).toBeUndefined()
})

it('restores only delegations that still belong to an eligible holder and active agent', async () => {
  const t = newT()
  const f = await withOrg(t)
  const org_id = f.org.id
  const editor = await personal(t, f.user, 'Editor')
  const reviewer = await personal(t, f.user, 'Reviewer')
  const task = await plantIssue(t, {
    org_id,
    project_id: f.sub.id,
    assignee_id: f.user.id,
    assignee_agent_id: editor.id,
    reviewer_id: f.user.id,
    reviewer_agent_id: reviewer.id,
  })
  await deleteTask(t, f, task.id)
  await runSteps(t)
  const item = await itemFor(t, task.id)
  await t.run((ctx) => ctx.db.patch(reviewer._id, { active: false }))
  await as(t, f.user).mutation(api.deletedItems.restore, { org_id, ids: [item.id] })
  await runSteps(t)
  const saved = await liveTask(t, task.id)
  expect(saved).toMatchObject({
    assignee_id: f.user.id,
    assignee_agent_id: editor.id,
    reviewer_id: f.user.id,
  })
  expect(saved?.reviewer_agent_id).toBeUndefined()
})

it('exports human task holders without private delegation for live and deleted tasks', async () => {
  const t = newT()
  const f = await withOrg(t)
  const agent = await personal(t, f.user, 'Editor')
  const fields = {
    org_id: f.org.id,
    project_id: f.sub.id,
    assignee_id: f.user.id,
    assignee_agent_id: agent.id,
    reviewer_id: f.user.id,
    reviewer_agent_id: agent.id,
    created_by: agent.id,
  }
  const live = await plantIssue(t, fields)
  const deleted = await plantIssue(t, fields)
  await deleteTask(t, f, deleted.id)
  await settle(t)
  const archive = await archiveOf(t, await exportAs(t, f.admin, f.org.id))
  const profile = archive.tables.profiles.find((p) => p.id === agent.id)
  expect(profile).toMatchObject({ personal_owner_id: f.user.id, name: agent.name })
  for (const [section, id] of [
    ['tasks', live.id],
    ['deleted/tasks', deleted.id],
  ]) {
    const row = archive.tables[section].find((r) => r.id === id)
    expect(row).toMatchObject({
      assignee_id: f.user.id,
      reviewer_id: f.user.id,
      created_by: agent.id,
    })
    expect(row).not.toHaveProperty('assignee_agent_id')
    expect(row).not.toHaveProperty('reviewer_agent_id')
  }
})
