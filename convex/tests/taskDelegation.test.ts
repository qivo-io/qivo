import { describe, expect, it } from 'vitest'
import { api, internal } from '../_generated/api'
import { byId } from '../lib/db'
import {
  activityFor,
  as,
  expectRefusal,
  NOW,
  newT,
  plantIssue,
  plantProject,
  plantSeat,
  uuid,
  withReadingAdmin,
} from './helpers.setup'

async function setup() {
  const t = newT()
  const { org, user, admin, agent, sub, sub2 } = await withReadingAdmin(t)
  const org_id = org.id
  const personal = (name: string) =>
    plantSeat(t, { org_id, kind: 'agent', name, personal_owner_id: user.id })
  const first = await personal('Finch')
  const second = await personal('Lark')
  const base = { org_id, project_id: sub.id }
  const assigned = {
    assignee_id: user.id,
    assignee_agent_id: first.id,
    reviewer_id: user.id,
    reviewer_agent_id: second.id,
  }
  const owner = as(t, user)
  const teammate = as(t, admin)
  const stored = (id: string) => t.run((ctx) => byId(ctx, 'issues', id))
  const rest = (callerId: string, ref: string, body: Record<string, unknown>) =>
    t.mutation(internal.machine.rest.updateIssue, {
      callerId,
      ref,
      keyName: 'Planner',
      access: 'write',
      body: JSON.stringify(body),
    })
  return {
    t,
    user,
    admin,
    agent,
    owner,
    teammate,
    first,
    second,
    base,
    assigned,
    sub2,
    stored,
    rest,
  }
}

describe('delegating task roles', () => {
  it('keeps the human workload through a teammate’s edit and move, then clears both delegates on replacement', async () => {
    const { t, owner, teammate, admin, first, second, base, assigned, sub2, stored } = await setup()
    const task = { org_id: base.org_id, id: uuid() }
    const made = await owner.mutation(api.issues.create, {
      ...task,
      ...base,
      title: 'Verify the firmware build',
      assignee_id: first.id,
      reviewer_id: second.id,
    })
    expect(made).toMatchObject(assigned)
    expect((await activityFor(t, base.org_id))[0].detail).toMatch(/Finch.*Lark/)
    const other = await teammate.mutation(api.issues.update, {
      ...task,
      patch: {
        assignee_id: assigned.assignee_id,
        reviewer_id: assigned.reviewer_id,
        status: 'review',
      },
    })
    expect(other).not.toHaveProperty('assignee_agent_id')
    expect(other).not.toHaveProperty('reviewer_agent_id')
    const moved = await teammate.mutation(api.issues.move, { ...task, project_id: sub2.id })
    expect(moved).not.toHaveProperty('assignee_agent_id')
    expect(await stored(task.id)).toMatchObject({
      ...assigned,
      project_id: sub2.id,
      status: 'review',
    })
    await teammate.mutation(api.issues.update, {
      ...task,
      patch: { assignee_id: admin.id, reviewer_id: null },
    })
    const changed = await stored(task.id)
    expect(changed?.assignee_id).toBe(admin.id)
    expect(changed).not.toHaveProperty('reviewer_id')
    expect(changed).not.toHaveProperty('assignee_agent_id')
    expect(changed).not.toHaveProperty('reviewer_agent_id')
  })

  it('refuses another person or any agent naming a private agent directly, including its own ID', async () => {
    const { t, teammate, admin, agent, first, second, base, rest, stored } = await setup()
    await t.run((ctx) =>
      ctx.db.insert('project_access', {
        project_id: base.project_id,
        profile_id: agent.id,
        level: 'user',
      }),
    )
    const row = await plantIssue(t, base)
    await expectRefusal(
      teammate.mutation(api.issues.create, {
        ...base,
        id: uuid(),
        title: 'Private review',
        reviewer_id: first.id,
      }),
      'rule',
    )
    for (const actor of [admin, agent, first, second]) {
      await expectRefusal(
        rest(actor.id, row.id, { assignee_id: first.id }),
        'bad_request',
        /not found in your organization/,
      )
    }
    expect(await stored(row.id)).toEqual(row)
    expect(await activityFor(t, base.org_id)).toEqual([])
  })

  it('records an agent-only change, rejects stale choices and lets the owner take the review back', async () => {
    const { t, owner, user, first, second, base, assigned, stored } = await setup()
    const row = await plantIssue(t, { ...base, ...assigned, status: 'review', review_at: NOW })
    const expected = { reviewer_id: user.id, reviewer_agent_id: second.id }
    const task = { org_id: base.org_id, id: row.id }
    const changed = await owner.mutation(api.issues.update, {
      ...task,
      patch: { reviewer_id: first.id },
      expected,
    })
    expect(changed).toMatchObject({ reviewer_id: user.id, reviewer_agent_id: first.id })
    expect(changed.review_at).toBe(changed.updated_at)
    expect((await activityFor(t, base.org_id)).map((e) => e.detail)).toEqual([
      expect.stringMatching(/Finch.*Lark/),
    ])
    const stale = await expectRefusal(
      owner.mutation(api.issues.update, {
        ...task,
        patch: { reviewer_id: user.id, title: 'Do not land' },
        expected,
      }),
      'conflict',
    )
    expect(stale.data.changes).toMatchObject([{ field: 'reviewer_id', by: user.id }])
    await owner.mutation(api.issues.update, {
      ...task,
      patch: { reviewer_id: first.id },
      expected,
    })
    await owner.mutation(api.issues.update, {
      ...task,
      patch: { reviewer_id: user.id },
      expected: { reviewer_id: user.id, reviewer_agent_id: first.id },
    })
    const mine = await stored(row.id)
    expect(mine).toMatchObject({
      title: row.title,
      reviewer_id: user.id,
      assignee_agent_id: first.id,
    })
    expect(mine).not.toHaveProperty('reviewer_agent_id')
    expect(await activityFor(t, base.org_id)).toHaveLength(2)
    await expectRefusal(
      owner.mutation(api.issues.update, { ...task, patch: { reviewer_id: null }, expected }),
      'conflict',
    )
  })

  it('compares machine edits to the effective role each caller can read', async () => {
    const { t, user, admin, first, second, base, assigned, rest, stored } = await setup()
    const row = await plantIssue(t, { ...base, ...assigned })
    const change = { assignee_id: second.id, expected: { assignee_id: first.id } }
    await rest(user.id, row.id, change)
    expect((await stored(row.id))?.assignee_agent_id).toBe(second.id)
    expect((await activityFor(t, base.org_id))[0].detail).toMatch(/Finch.*Lark.*REST/)
    for (const actor of [user, first]) {
      await expectRefusal(
        rest(actor.id, row.id, { assignee_id: null, expected: { assignee_id: first.id } }),
        'conflict',
      )
    }
    await rest(first.id, row.id, { assignee_id: user.id, expected: { assignee_id: second.id } })
    expect((await stored(row.id))?.assignee_agent_id).toBe(second.id)
    await rest(admin.id, row.id, { assignee_id: admin.id, expected: { assignee_id: user.id } })
    const taken = await stored(row.id)
    expect(taken?.assignee_id).toBe(admin.id)
    expect(taken).not.toHaveProperty('assignee_agent_id')
  })

  it('ignores a retired delegate for edits and conflict checks without allowing a new assignment to it', async () => {
    const { t, user, owner, first, second, base, assigned, rest } = await setup()
    const row = await plantIssue(t, { ...base, ...assigned })
    await t.run((ctx) => ctx.db.patch(first._id, { active: false }))
    const task = { org_id: base.org_id, id: row.id }
    const edited = await owner.mutation(api.issues.update, { ...task, patch: { priority: 'high' } })
    expect(edited).toMatchObject({ priority: 'high', assignee_id: user.id })
    expect(edited).not.toHaveProperty('assignee_agent_id')
    await expectRefusal(
      owner.mutation(api.issues.update, { ...task, patch: { assignee_id: first.id } }),
      'rule',
    )
    await rest(user.id, row.id, { assignee_id: second.id, expected: { assignee_id: user.id } })
    const detail = (await activityFor(t, base.org_id)).at(-1)?.detail
    expect(detail).toContain('Lark')
    expect(detail).not.toContain('Finch')
  })

  it('drops the dormant review delegate with an ineligible group reviewer on a move', async () => {
    const { t, admin, user, teammate, second, base, stored } = await setup()
    const meta = await plantProject(t, { org_id: base.org_id, lead_id: admin.id })
    const away = await plantProject(t, { org_id: base.org_id, type: 'project', parent_id: meta.id })
    const group = await plantIssue(t, {
      ...base,
      reviewer_id: user.id,
      reviewer_agent_id: second.id,
    })
    await plantIssue(t, { ...base, parent_id: group.id })
    await teammate.mutation(api.issues.move, {
      org_id: base.org_id,
      id: group.id,
      project_id: away.id,
    })
    const moved = await stored(group.id)
    expect(moved?.project_id).toBe(away.id)
    expect(moved).not.toHaveProperty('reviewer_id')
    expect(moved).not.toHaveProperty('reviewer_agent_id')
  })

  it('lets the owner withdraw a dormant delegation without handing the group to review', async () => {
    const { t, owner, user, second, base } = await setup()
    const group = await plantIssue(t, {
      ...base,
      status: 'review',
      reviewer_id: user.id,
      reviewer_agent_id: second.id,
    })
    await plantIssue(t, { ...base, parent_id: group.id })
    const changed = await owner.mutation(api.issues.update, {
      org_id: base.org_id,
      id: group.id,
      patch: { reviewer_id: user.id },
    })
    expect(changed.reviewer_id).toBe(user.id)
    expect(changed).not.toHaveProperty('reviewer_agent_id')
    expect(changed).not.toHaveProperty('review_at')
  })

  it('attributes a personal agent’s task to the agent and keeps its owner as reporter', async () => {
    const { t, first, user, base, stored } = await setup()
    const create = (reporter_id?: string) =>
      t.mutation(internal.machine.rest.createIssue, {
        callerId: first.id,
        keyName: 'Planner',
        access: 'write',
        body: JSON.stringify({ project: 'FW', title: 'Read sensor values', reporter_id }),
      })
    const made = await create()
    expect(await stored(made.id)).toMatchObject({ created_by: first.id, reporter_id: user.id })
    expect((await activityFor(t, base.org_id))[0].actor_id).toBe(first.id)
    await expectRefusal(create(first.id), 'bad_request', /not found in your organization/)
  })
})
