import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { components, internal } from '../_generated/api'
import {
  canBeAssignedFor,
  canManageOwnProjectAccess,
  canSeeProjectFor,
  canWriteOrgLabels,
  profileCanBeAssigned,
  projectLevel,
  projectLevelsForPeople,
  projectLevelsForProfiles,
  projectSightForProfiles,
} from '../lib/access'
import { CALLER_DEACTIVATED } from '../lib/core'
import { sha256hex } from '../machine/auth'
import { MILESTONE_NAV, milestoneProjects } from '../model/milestones'
import { emitTaskEvent } from '../model/taskEvents'
import {
  expectRefusal,
  flushWebhookEvents,
  NOW,
  newT,
  plantIssue,
  plantSeat,
  restTasks,
  uuid,
  withOrg,
} from './helpers.setup'
import { mcpPage, restPage } from './machineProjects.setup'
import { withReach } from './projectReach.setup'
import { plantCredential } from './trash.setup'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

async function fixture(role: 'admin' | 'user' = 'user') {
  const t = newT({ transactionLimits: true })
  const f = await withOrg(t)
  const owner = f[role]
  const agent = await plantSeat(t, {
    org_id: f.org.id,
    name: 'Code review',
    kind: 'agent',
    personal_owner_id: owner.id,
    plannable_hours: undefined,
  })
  const id = uuid()
  const secret = `qva_${uuid()}`
  const hash = await sha256hex(secret)
  const row = await t.run((ctx) =>
    ctx.db.insert('agent_keys', {
      id,
      org_id: f.org.id,
      profile_id: agent.id,
      personal_owner_id: owner.id,
      name: 'Reviewer',
      key_prefix: 'qva_test',
      key_hash: hash,
      created_at: NOW,
    }),
  )
  const credential = {
    profile_id: agent.id,
    credential_table: 'agent_keys' as const,
    credential_id: id,
    credential_row_id: row,
  }
  const caller = { callerId: agent.id, access: 'write' as const }
  const lookup = () =>
    t.query(internal.machine.auth.lookupCredential, { hash, isAgent: true, now: NOW })
  const touch = () =>
    t.mutation(internal.machine.auth.touchCredential, {
      table: 'agent_keys',
      profileId: agent.id,
      tokenId: id,
      rowId: row,
      now: NOW,
    })
  return { t, f, owner, agent, caller, credential, lookup, touch, secret }
}

it('lists the owner’s current individual and team grants, never a private agent’s own grant or an admin override', async () => {
  const { t, f, owner, agent, caller } = await fixture('admin')
  const share = await t.run(async (ctx) => {
    await ctx.db.insert('project_access', {
      project_id: f.sub.id,
      profile_id: owner.id,
      level: 'viewer',
    })
    await ctx.db.insert('project_access', {
      project_id: f.hidden.id,
      profile_id: agent.id,
      level: 'user',
    })
    return await ctx.db.insert('project_team_access', {
      project_id: f.sub2.id,
      team_id: f.team.id,
      level: 'user',
    })
  })
  const task = await plantIssue(t, { org_id: f.org.id, project_id: f.sub2.id })
  await withReach(t)
  expect((await restPage(t, agent, 'write')).projects.map((p) => [p.key, p.access.write])).toEqual([
    ['TBED', false],
    ['FW', false],
    ['PCB', true],
  ])
  expect((await restTasks(t, caller)).map((row) => row.id)).toEqual([task.id])
  await expectRefusal(
    t.query(internal.machine.rest.getProject, { ...caller, ref: f.hidden.id }),
    'not_found',
  )
  expect(await t.run((ctx) => canWriteOrgLabels(ctx, agent))).toBe(false)
  await t.run((ctx) => ctx.db.delete(share))
  expect((await mcpPage(t, agent, 'write')).projects.map((p) => p.key)).toEqual(['TBED', 'FW'])
  expect(await restTasks(t, caller)).toEqual([])
  const limit = MILESTONE_NAV.children
  MILESTONE_NAV.children = 1
  try {
    const seats = new Map([[f.org.id, agent]])
    expect(await t.run((ctx) => milestoneProjects(ctx, seats, [f.meta.id]))).toEqual([f.meta.id])
  } finally {
    MILESTONE_NAV.children = limit
  }
})

it('writes and follows under its own name with access from a named lead', async () => {
  const { t, f, agent, secret } = await fixture()
  const task = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
  const http = t as unknown as {
    fetch(
      path: string,
      init: { method: string; headers: Record<string, string>; body: string },
    ): Promise<Response>
  }
  const reply = await http.fetch(`/v1/tasks/${task.id}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: 'Ready to review' }),
  })
  expect(reply.status).toBe(201)
  expect(JSON.parse(await reply.text())).toMatchObject({
    author_id: agent.id,
    author_name: 'Code review',
  })
  expect(await t.run((ctx) => ctx.db.query('issue_subscriptions').collect())).toMatchObject([
    { profile_id: agent.id, issue_id: task.id },
  ])
  expect(await t.run((ctx) => canWriteOrgLabels(ctx, agent))).toBe(true)
})

it('cannot create or manage projects or hold workload independently of its owner', async () => {
  const { t, f, agent, caller, credential } = await fixture()
  const create = (parent?: string) =>
    t.mutation(internal.machine.projects.mcpCreateProject, { ...caller, name: 'Launch', parent })
  await expectRefusal(create(), 'forbidden')
  await expectRefusal(create(f.meta.key), 'forbidden')
  expect(await t.query(internal.machine.rest.getMe, { ...caller, credential })).toMatchObject({
    user: { id: agent.id, kind: 'agent', org_role: 'user' },
    organization: { can_create_projects: false },
  })
  await t.run(async (ctx) => {
    expect(await projectLevel(ctx, agent, f.meta)).toBe('lead')
    expect(await canManageOwnProjectAccess(ctx, agent, f.meta)).toBe(false)
    expect(await profileCanBeAssigned(ctx, agent, f.sub)).toBe(false)
  })
})

it('uses the owner’s team for follower notices, private choices and access removal previews', async () => {
  const { t, f, agent, owner } = await fixture('admin')
  await t.run(async (ctx) => {
    await ctx.db.insert('project_team_access', {
      team_id: f.team.id,
      project_id: f.sub.id,
      level: 'user',
    })
    const projects = [f.meta, f.sub, f.sub2]
    const levels = await projectLevelsForPeople(ctx, [agent], projects)
    expect(levels.get(agent.id)?.levelOf(f.sub)).toBe('user')
    const without = { membership: { team_id: f.team.id, profile_id: owner.id } }
    const after = await projectLevelsForPeople(ctx, [agent], projects, async () => {}, without)
    expect(after.get(agent.id)?.levelOf(f.sub)).toBeNull()
    expect(await (await projectSightForProfiles(ctx, f.sub))(agent)).toBe(true)
    const own = { personalOwner: owner }
    expect((await projectLevelsForProfiles(ctx, f.sub, own))(agent)).toBe('user')
    expect((await canSeeProjectFor(ctx, f.meta, own))(agent)).toBe(true)
    expect((await canBeAssignedFor(ctx, f.sub, own))(agent)).toBe(true)
    expect((await canBeAssignedFor(ctx, f.sub))(agent)).toBe(false)
    expect((await canSeeProjectFor(ctx, f.sub, { personalOwner: f.user }))(agent)).toBe(false)
  })
})

it('refuses keys, dispatch and webhook subscriptions if the owner loses eligibility', async () => {
  const { t, f, owner, agent, caller, credential, lookup } = await fixture()
  const authorize = () => t.query(internal.webhooks.authorize, { owner: credential, filters: {} })
  expect(await lookup()).toMatchObject({ ok: true, cred: { profileId: agent.id, access: 'write' } })
  expect(await authorize()).toBeNull()
  for (const patch of [
    { active: false },
    { org_role: 'guest' },
    { org_role: 'viewer' },
    { auth_user_id: undefined },
    { kind: 'agent' },
    { org_id: f.otherOrg.id },
    { id: uuid() },
  ] as const) {
    await t.run((ctx) => ctx.db.patch(owner._id, patch))
    expect(await lookup()).toMatchObject({ ok: false, why: 'inactive' })
    await expectRefusal(authorize(), 'forbidden')
    const e = await expectRefusal(
      t.query(internal.machine.rest.getMe, { ...caller, credential }),
      'forbidden',
    )
    expect(e.data.reason).toBe(CALLER_DEACTIVATED)
    expect(await t.run((ctx) => projectLevel(ctx, agent, f.sub))).toBeNull()
    await t.run((ctx) => ctx.db.replace(owner._id, owner))
  }
  expect(await lookup()).toMatchObject({ ok: true })
})

it('rejects a personal key whose owner or organization no longer matches the agent', async () => {
  const { t, f, owner, credential, lookup, touch } = await fixture()
  for (const patch of [
    { personal_owner_id: f.admin.id },
    { personal_owner_id: undefined },
    { personal_owner_id: owner.id, org_id: f.otherOrg.id },
  ]) {
    await t.run((ctx) => ctx.db.patch(credential.credential_row_id, patch))
    expect(await lookup()).toMatchObject({ ok: false, why: 'inactive' })
    expect(await touch()).toBeNull()
    await expectRefusal(
      t.query(internal.webhooks.authorize, { owner: credential, filters: {} }),
      'forbidden',
    )
  }
})

it('stops key use and queued deliveries on a login ban, resumes on expiry and stops again on login deletion', async () => {
  const { t, f, owner, caller, credential, lookup, touch } = await fixture()
  const where = [{ field: '_id' as const, value: owner.auth_user_id! }]
  const ban = (banExpires: number | null) =>
    t.mutation(components.betterAuth.adapter.updateOne, {
      input: { model: 'user', where, update: { banned: true, banExpires } },
    })
  const issue = await plantIssue(t, { org_id: f.org.id, project_id: f.sub.id })
  const admin = await plantCredential(t, f.admin, 'mcp_tokens', 'Webhook admin')
  const list = () => t.query(internal.webhooks.listOrganization, { owner: admin })
  const subscription = await t.mutation(internal.webhooks.save, {
    owner: credential,
    id: uuid(),
    name: 'task.created',
    filters: { project_id: f.sub.id },
    url: 'https://receiver.example/events',
    encrypted_secret: 'encrypted-test-key',
  })
  const emit = async () => {
    await t.run((ctx) => emitTaskEvent(ctx, { name: 'task.created', issue, now: NOW }))
    await flushWebhookEvents(t)
    return await t.run((ctx) => ctx.db.query('webhook_deliveries').collect())
  }
  const [delivery] = await emit()
  expect(delivery.subscription_id).toBe(subscription.id)
  await ban(null)
  expect(await lookup()).toMatchObject({ ok: false, why: 'inactive' })
  expect(await touch()).toBeNull()
  await expectRefusal(t.query(internal.machine.rest.getMe, { ...caller, credential }), 'forbidden')
  expect(await t.mutation(internal.webhooks.claim, { id: delivery.id })).toBeNull()
  expect(await emit()).toMatchObject([{ id: delivery.id, status: 'failed' }])
  expect(await list()).toMatchObject([{ id: subscription.id, status: 'suspended' }])
  await ban(Date.parse(NOW) - 1)
  expect(await lookup()).toMatchObject({ ok: true })
  expect(await emit()).toHaveLength(2)
  await t.mutation(components.betterAuth.adapter.deleteOne, { input: { model: 'user', where } })
  expect(await lookup()).toMatchObject({ ok: false, why: 'inactive' })
  expect(await emit()).toHaveLength(2)
  expect(await list()).toMatchObject([{ id: subscription.id, status: 'unauthorized' }])
})
