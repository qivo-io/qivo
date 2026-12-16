import { describe, expect, it } from 'vitest'
import { internal } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import {
  expectRefusal,
  NOW,
  newT,
  plantActivity,
  plantIssue,
  plantSeat,
  TODAY,
  uuid,
  withReadingAdmin,
} from './helpers.setup'
import { keyOrg } from './nameKeys.setup'
import { lowered, mcpPages, restPages } from './taskPages.setup'
import { plantCredential } from './trash.setup'

const { rest, mcp, records, teams } = internal.machine
const caller = (profile: Doc<'profiles'>) => ({ callerId: profile.id, access: 'write' as const })

async function setup() {
  const t = newT({ transactionLimits: true })
  const { org, user: owner, admin, sub, team } = await withReadingAdmin(t)
  const personal = (name: string, who = owner) =>
    plantSeat(t, {
      org_id: org.id,
      kind: 'agent',
      name,
      personal_owner_id: who.id,
      plannable_hours: undefined,
    })
  const maker = await personal('Builder')
  const checker = await personal('Verifier')
  const other = await personal('Verifier', admin)
  const base = { org_id: org.id, project_id: sub.id }
  return { t, owner, maker, checker, other, admin, base, team }
}

describe('personal agents over REST and MCP', () => {
  it('identifies the caller, their human owner and their own agents even with duplicate names', async () => {
    const { t, owner, maker, checker, other } = await setup()
    const credential = await plantCredential(t, maker, 'agent_keys', 'Build')
    const me = JSON.parse(await t.query(mcp.getMe, { ...caller(maker), credential }))
    const agents = [
      { id: maker.id, name: 'Builder' },
      { id: checker.id, name: 'Verifier' },
    ]
    expect(me.user).toMatchObject({
      id: maker.id,
      name: 'Builder',
      personal_owner_id: owner.id,
      personal_owner_name: owner.name,
    })
    expect(me.personal_agents).toEqual(agents)
    const human = await t.query(rest.getMe, {
      ...caller(owner),
      credential: await plantCredential(t, owner, 'mcp_tokens', 'Planning'),
    })
    expect(human).toMatchObject({ user: { id: owner.id }, personal_agents: agents })
    for (const profile of [maker, owner]) {
      const read = (ref: string) => t.query(rest.getUser, { ...caller(profile), ref })
      expect(await read(checker.id.toUpperCase())).toMatchObject({
        id: checker.id,
        personal_owner_id: owner.id,
      })
      expect(await read(owner.id)).toMatchObject({ id: owner.id, name: owner.name })
      await expectRefusal(read(other.id), 'not_found')
    }
  })

  it('keeps personal agents out of public searches, workload lookups and team changes', async () => {
    const { t, admin, maker, base, team } = await setup()
    await keyOrg(t, base.org_id)
    const who = caller(admin)
    await expectRefusal(t.query(rest.getUser, { ...who, ref: maker.id }), 'not_found')
    expect(await t.query(rest.listUsers, { ...who, search: 'Builder' })).toEqual({
      next_cursor: null,
      users: [],
    })
    const roster = await t.query(rest.listProjectUsers, { ...who, ref: base.project_id })
    expect(roster.users.map((user) => user.id)).not.toContain(maker.id)
    await expectRefusal(
      t.query(records.mcpWorkload, { ...who, today: TODAY, person: maker.id }),
      'not_found',
    )
    await expectRefusal(
      t.mutation(mcp.updateUser, { ...who, user_id: maker.id, plannable_hours: 5 }),
      'bad_request',
      /not found in your organization/,
    )
    await expectRefusal(
      t.mutation(teams.restPutMember, {
        ...who,
        ref: team.id,
        user: maker.id,
        keyName: null,
        body: '{}',
      }),
      'not_found',
    )
  })

  it.each([false, true])('pages delegated work, archived = %s', async (archived) => {
    const { t, maker, checker, owner, admin, base } = await setup()
    const task = { ...base, assignee_id: owner.id, archived_at: archived ? NOW : undefined }
    const plain = await plantIssue(t, task)
    const build = await plantIssue(t, { ...task, assignee_agent_id: maker.id })
    const review = await plantIssue(t, {
      ...task,
      assignee_agent_id: maker.id,
      reviewer_id: owner.id,
      reviewer_agent_id: checker.id,
      status: 'review',
    })
    const project = base.project_id
    const restList = { project, archived: String(archived), limit: '1' }
    const mcpList = { project, archived, limit: 1 }
    const found = await restPages(t, {
      ...caller(owner),
      ...restList,
      assignee: maker.id.toUpperCase(),
      search: 'Builder',
    })
    expect(found.rows).toHaveLength(2)
    expect(found.rows).toContainEqual(
      expect.objectContaining({
        id: review.id,
        assignee_id: maker.id,
        assignee_name: 'Builder',
        reviewer_id: checker.id,
        reviewer_name: 'Verifier',
        owner_id: checker.id,
      }),
    )
    const mine = await lowered({ page: { tasks: 1 } }, () =>
      mcpPages(t, { ...caller(maker), ...mcpList, owner_id: 'me' }),
    )
    expect(mine.rows.map((row) => row.id)).toEqual([build.id])
    const reviews = await mcpPages(t, { ...caller(checker), ...mcpList, owner_id: 'me' })
    expect(reviews.rows.map((row) => row.id)).toEqual([review.id])
    const own = await restPages(t, { ...caller(owner), ...restList, assignee: 'me' })
    expect(own.rows.map((row) => row.id)).toEqual([plain.id])
    const teammate = { ...caller(admin), ...restList }
    const visible = await restPages(t, { ...teammate, assignee: owner.id, search: owner.name })
    expect(visible.rows).toHaveLength(3)
    expect(visible.rows.every((row) => row.owner_id === owner.id)).toBe(true)
    expect((await restPages(t, { ...teammate, search: 'Builder' })).rows).toEqual([])
    expect((await restPages(t, { ...teammate, assignee: maker.id })).rows).toEqual([])
    await t.run((ctx) => ctx.db.patch(maker._id, { active: false }))
    const fallback = await restPages(t, { ...caller(owner), ...restList, assignee: 'me' })
    expect(fallback.rows).toHaveLength(3)
  })

  it('keeps groups with the delegated assignee even when the same human holds both roles', async () => {
    const { t, owner, maker, checker, base } = await setup()
    const group = await plantIssue(t, {
      ...base,
      assignee_id: owner.id,
      assignee_agent_id: maker.id,
      reviewer_id: owner.id,
      reviewer_agent_id: checker.id,
      status: 'review',
    })
    await plantIssue(t, { ...base, parent_id: group.id })
    const mine = (agent: Doc<'profiles'>) => mcpPages(t, { ...caller(agent), owner_id: 'me' })
    expect((await mine(maker)).rows).toMatchObject([
      { id: group.id, is_group: true, owner_id: maker.id },
    ])
    expect((await mine(checker)).rows).toEqual([])
  })

  it('accepts delegation by the owner and guards changes with the role the caller read', async () => {
    const { t, owner, maker, checker, admin, base } = await setup()
    const made = await t.mutation(rest.createIssue, {
      ...caller(owner),
      keyName: null,
      body: JSON.stringify({
        project: base.project_id,
        title: 'Read sensor values',
        assignee_id: maker.id.toUpperCase(),
      }),
    })
    expect(made).toMatchObject({ assignee_id: maker.id, assignee_name: 'Builder' })
    const ref = made.id
    const change = {
      ...caller(owner),
      ref,
      assignee_id: checker.id,
      expected: { assignee_id: maker.id },
    }
    await t.mutation(mcp.updateIssue, change)
    await expectRefusal(t.mutation(mcp.updateIssue, { ...change, assignee_id: 'me' }), 'conflict')
    const get = async (profile: Doc<'profiles'>) =>
      JSON.parse(await t.query(mcp.getIssue, { ...caller(profile), ref, today: TODAY }))
    expect(await get(maker)).toMatchObject({ assignee_id: checker.id, owner_id: checker.id })
    expect(await get(admin)).toMatchObject({ assignee_id: owner.id, owner_id: owner.id })
    await expectRefusal(
      t.mutation(mcp.updateIssue, { ...caller(maker), ref, reviewer_id: 'me' }),
      'bad_request',
      /not found in your organization/,
    )
  })

  it('attributes comments, edits and activity to the agent and owner after retirement', async () => {
    const { t, owner, maker, admin, base } = await setup()
    const task = await plantIssue(t, base)
    await plantActivity(t, {
      ...base,
      actor_id: maker.id,
      target_type: 'issue',
      target_id: task.id,
      label: task.title,
      verb: 'updated',
      ts: NOW,
      named_task_nums: [],
    })
    await t.run(async (ctx) => {
      await ctx.db.insert('comments', {
        id: uuid(),
        issue_id: task.id,
        author: maker.id,
        body: 'Build ready for review.',
        created_at: NOW,
        edited_at: NOW,
        edited_by: maker.id,
      })
      await ctx.db.patch(maker._id, { active: false })
    })
    const read = { ...caller(admin), ref: task.id }
    expect(await t.query(rest.listComments, read)).toMatchObject([
      {
        author_id: maker.id,
        author_name: 'Builder',
        author_personal_owner_id: owner.id,
        author_personal_owner_name: owner.name,
        edited_by_personal_owner_id: owner.id,
        edited_by_personal_owner_name: owner.name,
      },
    ])
    expect(JSON.parse(await t.query(records.mcpTaskActivity, read))).toMatchObject([
      {
        actor_id: maker.id,
        actor_name: 'Builder',
        actor_personal_owner_id: owner.id,
        actor_personal_owner_name: owner.name,
      },
    ])
  })

  it('keeps every activity row when actor and owner lookups need another page', async () => {
    const t = newT({ transactionLimits: { databaseQueries: 64 } })
    const { user, org, sub } = await withReadingAdmin(t)
    const base = { org_id: org.id, project_id: sub.id }
    const task = await plantIssue(t, base)
    const owners: string[] = []
    for (let i = 0; i < 33; i++) {
      const owner = await plantSeat(t, { org_id: org.id, name: `Reviewer ${i}` })
      const agent = await plantSeat(t, {
        org_id: org.id,
        kind: 'agent',
        personal_owner_id: owner.id,
        name: 'Proofreader',
        plannable_hours: undefined,
      })
      owners.push(owner.id)
      await plantActivity(t, {
        ...base,
        actor_id: agent.id,
        target_type: 'issue',
        target_id: task.id,
        label: task.title,
        verb: 'updated',
        ts: NOW,
        named_task_nums: [],
      })
    }
    const page = (before?: string) =>
      t.query(records.restTaskActivity, { ...caller(user), ref: task.id, before })
    const seen: (string | undefined)[] = []
    let rows = await page()
    while (rows.length > 0) {
      seen.unshift(...rows.map((row) => row.actor_personal_owner_id))
      expect(seen.length).toBeLessThanOrEqual(owners.length)
      rows = await page(rows[0].id)
    }
    expect(seen).toEqual(owners)
  })
})
