import { expect, it } from 'vitest'
import { api } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { as, NOW, newT, plantIssue, plantSeat, withReadingAdmin } from './helpers.setup'
import { keyOrg } from './nameKeys.setup'

async function setup() {
  const t = newT()
  const f = await withReadingAdmin(t)
  const org_id = f.org.id
  await t.run((ctx) => ctx.db.patch(f.user._id, { name: 'Robin Crew', initials: 'RC' }))
  const agent = (owner: Doc<'profiles'>, name: string, active = true) =>
    plantSeat(t, {
      org_id,
      kind: 'agent',
      name,
      initials: name.slice(0, 2).toUpperCase(),
      personal_owner_id: owner.id,
      plannable_hours: undefined,
      active,
    })
  const vega = await agent(f.user, 'Vega')
  const atlas = await agent(f.user, 'Atlas')
  const kepler = await agent(f.user, 'Kepler')
  const retired = await agent(f.user, 'Ceres', false)
  const other = await agent(f.admin, 'Atlas')
  const task = (extra: Partial<Doc<'issues'>> = {}) =>
    plantIssue(t, {
      org_id,
      project_id: f.sub.id,
      assignee_id: f.user.id,
      assignee_agent_id: atlas.id,
      reviewer_id: f.admin.id,
      reviewer_agent_id: other.id,
      ...extra,
    })
  const issue = await task()
  const args = { org_id, issue_id: issue.id }
  const user = as(t, f.user)
  const admin = as(t, f.admin)
  const guest = as(t, f.guest)
  return { t, f, org_id, vega, atlas, kepler, retired, other, task, args, user, admin, guest }
}

function ready<T extends { state: string }>(result: T): Extract<T, { state: 'ready' }> {
  expect(result.state).toBe('ready')
  return result as Extract<T, { state: 'ready' }>
}

it('pages through a person and their agents exactly once in both task pickers', async () => {
  const { t, f, org_id, args, atlas, kepler, vega, user } = await setup()
  const members: string[] = []
  for (let i = 1; i <= 23; i++) {
    const name = i === 23 ? 'Sam Crew' : `Alex Crew ${String(i).padStart(2, '0')}`
    const p = await plantSeat(t, { org_id, name })
    members.push(p.id)
    await t.run((ctx) =>
      ctx.db.insert('project_access', { project_id: f.sub.id, profile_id: p.id, level: 'user' }),
    )
  }
  await keyOrg(t, org_id)
  const expected = [...members.slice(0, 22), f.user.id, atlas.id, kepler.id, vega.id, members[22]]
  for (const kind of ['assignee', 'mention'] as const) {
    const read = async (cursors: { after?: string; through?: string } = {}) => {
      const request = { ...args, search: 'crew', ...cursors }
      return ready(
        kind === 'mention'
          ? await user.query(api.pickers.mentions, request)
          : await user.query(api.pickers.taskOwners, { ...request, field: kind }),
      )
    }
    let batch = await read()
    const ids = batch.rows.map((r) => r.id)
    for (let i = 0; i < (kind === 'mention' ? 2 : 0); i++) {
      batch = await read({ after: batch.next! })
      ids.push(...batch.rows.map((r) => r.id))
    }
    expect(ids).toEqual(expected.slice(0, kind === 'mention' ? 24 : 25))
    expect(batch.rows.at(-1)).toMatchObject({ personal_owner_id: f.user.id })
    const kept = await read({ through: batch.next! })
    expect(kept.rows.map((r) => r.id)).toEqual(ids)
    const last = await read({ after: batch.next! })
    expect([...ids, ...last.rows.map((r) => r.id)]).toEqual(expected)
    expect(last.next).toBeNull()
  }
})

it('searches by agent and owner together and returns the field’s delegate even off the page', async () => {
  const { t, f, org_id, args, atlas, kepler, other, user, admin, guest } = await setup()
  await keyOrg(t, org_id)
  const request = { ...args, field: 'assignee' as const, search: 'kepl robin' }
  const page = ready(await user.query(api.pickers.taskOwners, request))
  expect(page).toMatchObject({
    delegate_id: atlas.id,
    rows: [{ id: kepler.id, personal_owner_id: f.user.id }],
  })
  const mentions = (caller: typeof user) =>
    caller.query(api.pickers.mentions, { ...args, search: 'atlas' })
  expect(ready(await mentions(user)).rows).toMatchObject([
    { id: atlas.id, personal_owner_id: f.user.id },
  ])
  expect(ready(await mentions(admin)).rows).toMatchObject([
    { id: other.id, personal_owner_id: f.admin.id },
  ])
  expect(ready(await mentions(guest)).rows).toEqual([])
  const reviewer = { ...args, field: 'reviewer' as const, search: 'atlas' }
  expect(ready(await admin.query(api.pickers.taskOwners, reviewer))).toMatchObject({
    delegate_id: other.id,
    rows: [{ id: other.id, personal_owner_id: f.admin.id }],
  })
  expect(ready(await user.query(api.pickers.taskOwners, reviewer))).not.toHaveProperty(
    'delegate_id',
  )
  expect(ready(await guest.query(api.pickers.taskOwners, reviewer))).toEqual({
    state: 'ready',
    rows: [],
    next: null,
    stopped: false,
  })
})

it('allows checks only for the caller’s active agents in owner fields and keeps them off rosters', async () => {
  const { t, f, org_id, args, atlas, other, retired, user, admin } = await setup()
  await keyOrg(t, org_id)
  const checks = async (field: 'assignee' | 'reviewer' | 'recipient') =>
    ready(
      await user.query(api.pickers.canOwn, {
        ...args,
        field,
        ids: [atlas.id, other.id, retired.id, atlas.id],
      }),
    ).rows
  const hidden = (id: string) => ({ id, person: null, eligible: false })
  for (const role of ['assignee', 'reviewer'] as const)
    expect(await checks(role)).toMatchObject([
      { id: atlas.id, person: { id: atlas.id, personal_owner_id: f.user.id }, eligible: true },
      hidden(other.id),
      hidden(retired.id),
    ])
  expect(await checks('recipient')).toEqual([
    hidden(atlas.id),
    hidden(other.id),
    hidden(retired.id),
  ])
  const roster = ready(await admin.query(api.people.settingsPage, { org_id }))
  expect(roster.rows.map((p) => p.id).sort()).toEqual(
    [f.user.id, f.admin.id, f.agent.id, f.viewer.id, f.guest.id].sort(),
  )
})

it('attributes a retired agent to its owner in history without losing the organization agent', async () => {
  const { f, org_id, retired, guest } = await setup()
  const result = await guest.query(api.people.byIds, {
    org_id,
    ids: [retired.id, f.agent.id, retired.id, f.otherAdmin.id],
  })
  expect(result.rows).toMatchObject([
    {
      id: retired.id,
      active: false,
      personal_owner_id: f.user.id,
      personal_owner_name: 'Robin Crew',
    },
    { id: f.agent.id, name: 'Relay' },
  ])
  expect(result.rows[1]).not.toHaveProperty('personal_owner_id')
  expect(result.rows[1]).not.toHaveProperty('personal_owner_name')
})

it('shows only a caller’s own delegation on the opened task and keeps lists human-only', async () => {
  const { f, org_id, task, args, atlas, kepler, other, user, admin, guest } = await setup()
  const detail = async (caller: typeof user, ref = args.issue_id) => {
    const result = await caller.query(api.taskWindow.task, { org_id, ref })
    if (result.state !== 'ok') throw new Error(result.state)
    return result
  }
  const publicRoles = { assignee_id: f.user.id, reviewer_id: f.admin.id }
  const visible = (await detail(guest)).task
  expect(visible).toMatchObject(publicRoles)
  expect(visible).not.toHaveProperty('assignee_agent_id')
  expect(visible).not.toHaveProperty('reviewer_agent_id')
  expect((await detail(user)).task).toEqual({ ...visible, assignee_agent_id: atlas.id })
  expect((await detail(admin)).task).toEqual({ ...visible, reviewer_agent_id: other.id })
  const group = await task({ reviewer_id: undefined, reviewer_agent_id: undefined })
  const child = await task({
    parent_id: group.id,
    reviewer_id: f.user.id,
    reviewer_agent_id: kepler.id,
  })
  const opened = await detail(user, child.id)
  expect(opened.task).toMatchObject({ assignee_agent_id: atlas.id, reviewer_agent_id: kepler.id })
  expect(opened.parent).toMatchObject({ id: group.id, assignee_id: f.user.id })
  expect(opened.parent).not.toHaveProperty('assignee_agent_id')
  const children = (await detail(user, group.id)).subtasks.rows
  expect(children).toMatchObject([{ id: child.id, assignee_id: f.user.id, reviewer_id: f.user.id }])
  expect(children[0]).not.toHaveProperty('assignee_agent_id')
  expect(children[0]).not.toHaveProperty('reviewer_agent_id')
})

it('keeps archive lists private and drops mismatched or retired delegates from task controls', async () => {
  const { t, f, org_id, task, args, atlas, other, retired, user } = await setup()
  await keyOrg(t, org_id)
  const archived = await task({ archived_at: NOW })
  const result = await user.query(api.taskWindow.task, { org_id, ref: archived.id })
  if (result.state !== 'archived') throw new Error(result.state)
  expect(result.task).toMatchObject({ assignee_agent_id: atlas.id, reviewer_id: f.admin.id })
  expect(result.task).not.toHaveProperty('reviewer_agent_id')
  const page = await user.query(api.issues.archivedPage, {
    scope: { org_id, project_ids: [f.sub.id] },
  })
  expect(page.rows).toMatchObject([{ id: archived.id, assignee_id: f.user.id }])
  expect(page.rows[0]).not.toHaveProperty('assignee_agent_id')
  expect(page.rows[0]).not.toHaveProperty('reviewer_agent_id')
  const stale = await task({
    assignee_agent_id: retired.id,
    reviewer_id: f.user.id,
    reviewer_agent_id: other.id,
  })
  const detail = await user.query(api.taskWindow.task, { org_id, ref: stale.id })
  if (detail.state !== 'ok') throw new Error(detail.state)
  expect(detail.task).toMatchObject({ assignee_id: f.user.id, reviewer_id: f.user.id })
  expect(detail.task).not.toHaveProperty('assignee_agent_id')
  expect(detail.task).not.toHaveProperty('reviewer_agent_id')
  for (const field of ['assignee', 'reviewer'] as const) {
    const batch = ready(
      await user.query(api.pickers.taskOwners, { ...args, issue_id: stale.id, field }),
    )
    expect(batch.rows.map((p) => p.id)).toContain(atlas.id)
    expect(batch).not.toHaveProperty('delegate_id')
  }
})
