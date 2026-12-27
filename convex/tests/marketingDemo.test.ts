import { describe, expect, it, vi } from 'vitest'
import { components } from '../_generated/api'
import type { Doc } from '../_generated/dataModel'
import { MARKETING_DEMO, marketingDate } from '../internal/marketingDemoData'
import { canSeeProject, hasProjectLevel } from '../lib/access'
import { nameKeysReady } from '../model/nameKeys'
import { newOrgDefaults, newTeamDefaults } from '../model/orgs'
import { navReady } from '../model/projectNav'
import { expectRefusal, NOW, plantIssue, type T, withOrg } from './helpers.setup'
import {
  ANCHOR,
  apply,
  CREDENTIAL_SET,
  componentRow,
  demoId,
  HASH,
  HASHES,
  HUMANS,
  inspectRef,
  NEXT_ANCHOR,
  newAuthT,
  OTHER_CREDENTIAL_SET,
  profiles,
  provision,
  provisionRef,
  reset,
  seeded,
  TARGET,
} from './marketingDemo.setup'
import { expectExact } from './nameKeys.setup'
import { expectReachExact, expectReachMatchesAccess } from './projectReach.setup'
import { assertNoDanglingRefs } from './refs.setup'

async function assertUnprovisioned(t: T) {
  expect(await t.run(async (ctx) => ctx.db.query('marketing_demo').collect())).toEqual([])
  expect(await t.query(inspectRef, TARGET)).toMatchObject({ state: 'absent' })
  for (const key of HUMANS) {
    expect(await componentRow(t, 'user', 'email', `${key}@demo.qivo.io`)).toBeNull()
  }
}

describe('marketing demo provisioning', () => {
  it('creates eight private logins and one agent, exactly one org admin, and no emails or operator privileges', async () => {
    const t = newAuthT()
    const first = await provision(t)
    expect(first).toMatchObject({
      state: 'empty',
      credential_set_id: CREDENTIAL_SET,
      counts: { users: 9, tasks: 0, avatars: 1 },
    })
    const roster = await profiles(t, first.org_id)
    expect(roster.filter((p) => p.org_role === 'admin').map((p) => p.name)).toEqual(['Nora Berg'])
    expect(roster.filter((p) => p.kind === 'agent')).toHaveLength(1)
    expect(roster.find((p) => p.kind === 'agent')).toMatchObject({
      id: await demoId('person:atlas'),
      name: 'Code Reviewer',
      initials: 'CR',
      sample_avatar: 'atlas',
    })
    expect(roster.find((p) => p.kind === 'agent')?.auth_user_id).toBeUndefined()
    for (const key of HUMANS) {
      const person = roster.find((p) => p.email === `${key}@demo.qivo.io`)
      expect(person?.auth_user_id).toBeDefined()
      expect(person?.message_retention_days).toBe(7)
      expect(person?.plannable_hours).toBe(newOrgDefaults(NOW).default_plannable_hours)
      const user = await componentRow(t, 'user', 'email', `${key}@demo.qivo.io`)
      expect(user).toMatchObject({ _id: person?.auth_user_id, emailVerified: true, role: 'user' })
      expect(await componentRow(t, 'account', 'userId', person!.auth_user_id!)).toMatchObject({
        providerId: 'credential',
        password: HASH,
      })
    }
    expect(await t.run(async (ctx) => ctx.db.query('platform_admins').collect())).toEqual([])
    expect(
      await t.run(async (ctx) => ctx.db.system.query('_scheduled_functions').collect()),
    ).toEqual([])
    // A second provisioning call adopts only the receipt it created and leaves
    // every profile document and auth identity byte-for-byte unchanged.
    expect(await provision(t)).toEqual(first)
    expect(await profiles(t, first.org_id)).toEqual(roster)
  })

  it('concurrent provision retries using the same credential receipt create one roster', async () => {
    const t = newAuthT()
    const [first, second] = await Promise.all([provision(t), provision(t)])
    expect(first).toEqual(second)
    expect(first.credential_set_id).toBe(CREDENTIAL_SET)
    expect(await profiles(t, first.org_id)).toHaveLength(9)
    expect(await t.run(async (ctx) => ctx.db.query('marketing_demo').collect())).toHaveLength(1)
    expect(await t.query(inspectRef, TARGET)).toEqual(first)
  })

  it('concurrent clones with different credential receipts have exactly one owner', async () => {
    const t = newAuthT()
    const attempts = await Promise.allSettled([
      provision(t, CREDENTIAL_SET),
      provision(t, OTHER_CREDENTIAL_SET),
    ])
    const successes = attempts.filter((result) => result.status === 'fulfilled')
    const failures = attempts.filter((result) => result.status === 'rejected')
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(1)
    const winner = successes[0].value
    const loser = failures[0].reason
    const refusal = await expectRefusal(Promise.reject(loser), 'conflict', /credential set/)
    expect(refusal.data.reason).toBe('demo_credentials_mismatch')
    expect(await t.query(inspectRef, TARGET)).toEqual(winner)
    expect(await profiles(t, winner.org_id)).toHaveLength(9)
    const before = await profiles(t, winner.org_id)
    await provision(t, winner.credential_set_id!)
    const losingSet =
      winner.credential_set_id === CREDENTIAL_SET ? OTHER_CREDENTIAL_SET : CREDENTIAL_SET
    await expectRefusal(provision(t, losingSet), 'conflict', /credential set/)
    expect(await profiles(t, winner.org_id)).toEqual(before)
  })

  it('rejects an invalid last password hash before creating any login or organization', async () => {
    const t = newAuthT()
    await expectRefusal(
      t.mutation(provisionRef, {
        ...TARGET,
        credential_set_id: CREDENTIAL_SET,
        password_hashes: { ...HASHES, ingrid: 'invalid' },
      }),
      'bad_request',
      /invalid password hash/,
    )
    await assertUnprovisioned(t)
    expect(await t.run(async (ctx) => ctx.db.query('organizations').collect())).toEqual([])
    expect(await t.run(async (ctx) => ctx.db.query('profiles').collect())).toEqual([])
  })

  it.each(['slug', 'id'] as const)(
    'refuses an unowned organization %s without adopting or changing it',
    async (collision) => {
      const t = newAuthT()
      const f = await withOrg(t)
      const orgId = await demoId('org')
      await t.run(async (ctx) =>
        ctx.db.patch(f.org._id, collision === 'slug' ? { slug: 'northstar-labs' } : { id: orgId }),
      )
      const before = await t.run(async (ctx) => ctx.db.query('organizations').collect())
      await expectRefusal(provision(t), 'conflict', /unowned organization/)
      expect(await t.run(async (ctx) => ctx.db.query('organizations').collect())).toEqual(before)
      expect(await t.run(async (ctx) => ctx.db.query('marketing_demo').collect())).toEqual([])
      expect(await componentRow(t, 'user', 'email', 'nora@demo.qivo.io')).toBeNull()
    },
  )

  it.each(['profile', 'login'] as const)(
    'refuses an email already owned by a foreign %s',
    async (collision) => {
      const t = newAuthT()
      const f = await withOrg(t)
      if (collision === 'profile') {
        await t.run(async (ctx) => ctx.db.patch(f.user._id, { email: 'ben@demo.qivo.io' }))
      } else {
        await t.run(async (ctx) =>
          ctx.runMutation(components.betterAuth.adapter.create, {
            input: {
              model: 'user',
              data: {
                name: 'Existing login',
                email: 'ben@demo.qivo.io',
                emailVerified: true,
                createdAt: Date.now(),
                updatedAt: Date.now(),
              },
            },
          }),
        )
      }
      await expectRefusal(provision(t), 'conflict', /unowned account/)
      expect(await t.query(inspectRef, TARGET)).toMatchObject({ state: 'absent' })
      expect(await componentRow(t, 'user', 'email', 'nora@demo.qivo.io')).toBeNull()
      expect(await t.run(async (ctx) => ctx.db.query('marketing_demo').collect())).toEqual([])
    },
  )

  it('refuses a reserved profile UUID held by another organization', async () => {
    const t = newAuthT()
    const f = await withOrg(t)
    const reserved = await demoId('person:nora')
    await t.run(async (ctx) => ctx.db.patch(f.user._id, { id: reserved }))
    await expectRefusal(provision(t), 'conflict', /profile|id|UUID/i)
    await assertUnprovisioned(t)
    expect(await t.run(async (ctx) => ctx.db.get(f.user._id))).toMatchObject({
      id: reserved,
      org_id: f.org.id,
    })
  })

  it('requires an exact site match and refuses production regardless of its hostname', async () => {
    const t = newAuthT()
    await expectRefusal(
      t.mutation(provisionRef, {
        ...TARGET,
        expected_site_url: 'https://other.example',
        password_hashes: HASHES,
        credential_set_id: CREDENTIAL_SET,
      }),
      'rule',
      /SITE_URL does not match/,
    )
    vi.stubEnv('QIVO_ENVIRONMENT', 'production')
    await expect(provision(t)).rejects.toThrow(/production/)
    vi.stubEnv('QIVO_ENVIRONMENT', '')
    await expect(provision(t)).rejects.toThrow(/QIVO_ENVIRONMENT/)
    vi.stubEnv('QIVO_ENVIRONMENT', 'staging')
    vi.stubEnv('APP_MODE', 'demo')
    await expect(provision(t)).rejects.toThrow(/public demo/)
    vi.stubEnv('APP_MODE', '')
    vi.stubEnv('SITE_URL', 'https://qivo.io')
    await expect(t.query(inspectRef, { expected_site_url: 'https://qivo.io' })).rejects.toThrow(
      /production/,
    )
    expect(await t.run(async (ctx) => ctx.db.query('organizations').collect())).toEqual([])
  })
})

describe('marketing demo rebuild ownership', () => {
  it('seeds three projects with 2–5 subprojects each, and repeat seed preserves manual edits', async () => {
    const t = newAuthT()
    const result = await seeded(t)
    expect(result).toMatchObject({
      state: 'ready',
      anchor: ANCHOR,
      counts: {
        projects: 3,
        subprojects: 12,
        tasks: MARKETING_DEMO.issues.length,
        users: 9,
      },
    })
    const projects = await t.run(async (ctx) => ctx.db.query('projects').collect())
    for (const meta of projects.filter((p) => p.type === 'meta')) {
      const children = projects.filter((p) => p.parent_id === meta.id)
      expect(children.length).toBeGreaterThanOrEqual(2)
      expect(children.length).toBeLessThanOrEqual(5)
    }
    const task = (await t.run(async (ctx) => ctx.db.query('issues').collect()))[0]
    await t.run(async (ctx) => ctx.db.patch(task._id, { title: 'Customer walkthrough adjustment' }))
    const manual = await plantIssue(t, {
      org_id: result.org_id,
      project_id: task.project_id,
      title: 'Manual demo task',
    })
    const before = await t.run(async (ctx) => ctx.db.query('issues').collect())
    await apply(t, 'seed')
    expect(await t.run(async (ctx) => ctx.db.query('issues').collect())).toEqual(before)
    expect(await t.run(async (ctx) => ctx.db.get(manual._id))).not.toBeNull()
    await expectRefusal(apply(t, 'seed', NEXT_ANCHOR), 'rule', /use reset to change dates/)
  })

  it('gives every row its name key and puts a renamed person back on reset', async () => {
    const t = newAuthT()
    const { org_id } = await seeded(t)
    expect(await t.run((ctx) => nameKeysReady(ctx, org_id))).toBe(true)
    await expectExact(t, org_id)
    const [person] = await profiles(t, org_id)
    await t.run((ctx) => ctx.db.patch(person._id, { name: 'Renamed', name_key: 'renamed' }))
    await reset(t, NEXT_ANCHOR)
    expect((await t.run((ctx) => ctx.db.get(person._id)))?.name_key).toBe(person.name_key)
    await expectExact(t, org_id)
  })

  it('seeds ranked usage whose account rows and month totals stay exact across a later reseed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-09-20T12:00:00.000Z'))
    const t = newAuthT()
    await seeded(t)
    const first = await t.run(async (ctx) => ctx.db.query('billing_usage').collect())
    expect(new Set(first.map((row) => row.period_start)).size).toBe(6)
    expect(first.every((row) => row.neg_calls === -row.calls)).toBe(true)
    // a month later the reseed moves every month's calls and adds one month
    vi.setSystemTime(Date.parse('2026-10-20T12:00:00.000Z'))
    await reset(t, NEXT_ANCHOR)
    const second = await t.run(async (ctx) => ctx.db.query('billing_usage').collect())
    expect(new Set(second.map((row) => row.period_start)).size).toBe(7)
    expect(second.every((row) => row.neg_calls === -row.calls)).toBe(true)
    vi.useRealTimers()
  })

  it('writes the reach rows of every lead and share it seeds, and again on reset', async () => {
    const t = newAuthT()
    const { org_id } = await seeded(t)
    expect(await t.run((ctx) => navReady(ctx, org_id))).toBe(true)
    await expectReachExact(t)
    await expectReachMatchesAccess(t, org_id)
    const states = await t.run(async (ctx) =>
      (
        await ctx.db
          .query('projects')
          .withIndex('by_org', (q) => q.eq('org_id', org_id))
          .collect()
      ).map((p) => p.archive_state),
    )
    expect(new Set(states)).toEqual(new Set(['live']))
    await reset(t, NEXT_ANCHOR)
    await expectReachExact(t)
  })

  it('seeds two teams with separate leaders, partial membership overlap, default settings, and inherited project access', async () => {
    const t = newAuthT()
    await seeded(t)
    await t.run(async (ctx) => {
      const teams = await ctx.db.query('teams').collect()
      const memberships = await ctx.db.query('team_members').collect()
      const roster = await ctx.db.query('profiles').collect()
      const projects = await ctx.db.query('projects').collect()
      const grants = await ctx.db.query('project_team_access').collect()
      expect(teams).toHaveLength(2)
      const leaders = memberships.filter((member) => member.is_leader)
      expect(leaders).toHaveLength(2)
      expect(new Set(leaders.map((leader) => leader.profile_id)).size).toBe(2)
      const memberIds = teams.map(
        (team) =>
          new Set(
            memberships
              .filter((member) => member.team_id === team.id)
              .map((member) => member.profile_id),
          ),
      )
      expect([...memberIds[0]].some((person) => memberIds[1].has(person))).toBe(true)
      expect([...memberIds[0]].some((person) => !memberIds[1].has(person))).toBe(true)
      expect([...memberIds[1]].some((person) => !memberIds[0].has(person))).toBe(true)
      for (const team of teams) expect(team).toMatchObject(newTeamDefaults(team.created_at))
      expect(await ctx.db.query('project_access').collect()).toEqual([])
      expect(grants).toHaveLength(6)
      for (const project of projects) {
        const root = project.parent_id
          ? projects.find((candidate) => candidate.id === project.parent_id)!
          : project
        expect(project.team_id, `${project.name} has no owning team`).toBeUndefined()
        const userTeams = teams.filter((team) =>
          grants.some(
            (grant) =>
              grant.project_id === root.id && grant.team_id === team.id && grant.level === 'user',
          ),
        )
        for (const team of teams) {
          expect(
            grants.find((grant) => grant.project_id === root.id && grant.team_id === team.id),
          ).toBeDefined()
        }
        for (const person of roster) {
          expect(await canSeeProject(ctx, person, project), `${person.name}: ${project.name}`).toBe(
            true,
          )
          // a Viewer's role caps the level any team share gives them
          const ownsProject =
            person.org_role !== 'viewer' &&
            (person.id === project.lead_id ||
              person.id === root.lead_id ||
              userTeams.some((team) =>
                memberships.some(
                  (member) => member.profile_id === person.id && member.team_id === team.id,
                ),
              ))
          expect(
            await hasProjectLevel(ctx, person, project.id, 'user'),
            `${person.name}: ${project.name}`,
          ).toBe(ownsProject)
        }
      }
    })
  })

  it('seeds team-lead reporters, two archived tasks per main project, complete parents, and feasible dates', async () => {
    const t = newAuthT()
    await seeded(t)
    await t.run(async (ctx) => {
      const projects = await ctx.db.query('projects').collect()
      const tasks = await ctx.db.query('issues').collect()
      const links = await ctx.db.query('issue_links').collect()
      for (const root of projects.filter((project) => project.type === 'meta')) {
        const projectIds = new Set(
          projects.filter((project) => project.parent_id === root.id).map((project) => project.id),
        )
        const projectTasks = tasks.filter((task) => projectIds.has(task.project_id))
        expect(
          projectTasks.filter((task) => task.archived_at !== undefined),
          root.name,
        ).toHaveLength(2)
        const lead = projects.find((project) => project.id === root.id)?.lead_id
        expect(
          projectTasks.filter((task) => task.reporter_id === lead).length,
          root.name,
        ).toBeGreaterThan(projectTasks.length / 2)
      }
      // The planned end the app shows. A group's is the latest end of its
      // scheduled, unarchived subtasks, never a stored date.
      const endOf = (task: Doc<'issues'>): string | undefined => {
        const kids = tasks.filter((c) => c.parent_id === task.id && c.archived_at === undefined)
        if (!kids.length) return task.end_week ?? task.start_week
        let end: string | undefined
        for (const kid of kids) {
          const kidEnd = endOf(kid)
          if (kidEnd !== undefined && (end === undefined || kidEnd > end)) end = kidEnd
        }
        return end
      }
      for (const task of tasks) {
        const children = tasks.filter((child) => child.parent_id === task.id)
        const plannedEnd = endOf(task)
        if (children.length) {
          expect(children.length, task.title).toBeGreaterThanOrEqual(2)
          expect(children.length, task.title).toBeLessThanOrEqual(4)
          expect(task.remaining_hours).toBeUndefined()
          expect(task.start_week, task.title).toBeUndefined()
          expect(task.end_week, task.title).toBeUndefined()
          expect(plannedEnd, task.title).toBeDefined()
        }
        if (task.archived_at !== undefined) expect(task.status).toBe('done')
        if (plannedEnd !== undefined && task.due_date !== undefined) {
          // A scheduled week includes Friday, the latest planned working day.
          const friday = Date.parse(plannedEnd) + 4 * 86_400_000
          expect(friday, task.title).toBeLessThanOrEqual(Date.parse(task.due_date))
        }
      }
      for (const link of links.filter((link) => link.type === 'blocks')) {
        const blocker = tasks.find((task) => task.id === link.source_id)!
        const dependent = tasks.find((task) => task.id === link.target_id)!
        expect(blocker.end_week, blocker.title).toBeDefined()
        expect(dependent.start_week, dependent.title).toBeDefined()
        expect(Date.parse(dependent.start_week!), dependent.title).toBeGreaterThan(
          Date.parse(blocker.end_week!),
        )
      }
    })
  })

  it('marks the labels, links and follows of archived tasks as the archive steps would, and no other row', async () => {
    const t = newAuthT()
    await seeded(t)
    await t.run(async (ctx) => {
      const tasks = await ctx.db.query('issues').collect()
      const archived = new Set(
        tasks.filter((task) => task.archived_at !== undefined).map((task) => task.id),
      )
      const labels = await ctx.db.query('issue_labels').collect()
      const follows = await ctx.db.query('issue_subscriptions').collect()
      for (const row of [...labels, ...follows]) {
        expect(row.task_archived === true, row.issue_id).toBe(archived.has(row.issue_id))
      }
      for (const link of await ctx.db.query('issue_links').collect()) {
        expect(link.task_archived === true, link.id).toBe(
          archived.has(link.source_id) || archived.has(link.target_id),
        )
      }
      expect(labels.filter((row) => row.task_archived).length).toBeGreaterThan(0)
      expect(follows.filter((row) => row.task_archived).length).toBeGreaterThan(0)
      // every archived task here has a follow, so each carries the flag
      for (const task of tasks) {
        expect(task.relations_marked === true, task.title).toBe(archived.has(task.id))
      }
    })
  })

  it('gives every human but the Viewer, and Code Reviewer, unread notifications for tasks they can see, using real assignment, review and comment events', async () => {
    const t = newAuthT()
    await seeded(t)
    await t.run(async (ctx) => {
      const roster = await ctx.db.query('profiles').collect()
      const messages = await ctx.db.query('messages').collect()
      const tasks = await ctx.db.query('issues').collect()
      const projects = await ctx.db.query('projects').collect()
      for (const person of roster) {
        const inbox = messages.filter((message) => message.recipient_id === person.id)
        // the Viewer holds no work, writes nothing and is mentioned nowhere
        if (person.org_role !== 'viewer') {
          expect(inbox.length, person.name).toBeGreaterThan(0)
          expect(
            inbox.some((message) => message.read_at === undefined),
            person.name,
          ).toBe(true)
        }
        for (const message of inbox) {
          const task = tasks.find((task) => task.id === message.issue_id)!
          const project = projects.find((project) => project.id === task.project_id)!
          expect(await canSeeProject(ctx, person, project)).toBe(true)
          expect(message.actor_id).not.toBe(person.id)
          expect(message.detail).toMatch(
            /Assigned to you|New comment|Mentioned you|Ready for your review/,
          )
        }
      }
      const atlas = roster.find((person) => person.kind === 'agent')!
      expect(
        messages.some((message) => message.recipient_id === atlas.id && message.kind === 'comment'),
      ).toBe(true)
    })
    await assertNoDanglingRefs(t, 'marketing demo inbox')
  })

  it('persists every task conversation with distinct timestamps and notifies its other participants', async () => {
    const t = newAuthT()
    await seeded(t)
    const commentIds = new Map(
      await Promise.all(
        MARKETING_DEMO.comments.map(
          async (comment) => [comment.key, await demoId(`comment:${comment.key}`)] as const,
        ),
      ),
    )
    const taskIds = new Map(
      await Promise.all(
        MARKETING_DEMO.issues.map(
          async (task) => [task.key, await demoId(`issue:${task.key}`)] as const,
        ),
      ),
    )
    const personIds = new Map<string, string>(
      await Promise.all(
        MARKETING_DEMO.people.map(
          async (person) => [person.key, await demoId(`person:${person.key}`)] as const,
        ),
      ),
    )
    await t.run(async (ctx) => {
      const tasks = await ctx.db.query('issues').collect()
      const comments = await ctx.db.query('comments').collect()
      const roster = await ctx.db.query('profiles').collect()
      const messages = await ctx.db.query('messages').collect()
      const subscriptions = await ctx.db.query('issue_subscriptions').collect()
      expect(comments).toHaveLength(MARKETING_DEMO.comments.length)
      expect(new Set(comments.map((comment) => comment.id)).size).toBe(comments.length)
      for (const task of tasks) {
        const thread = comments.filter((comment) => comment.issue_id === task.id)
        expect(thread.length, task.title).toBeGreaterThanOrEqual(1)
        expect(thread.length, task.title).toBeLessThanOrEqual(5)
        expect(new Set(thread.map((comment) => comment.created_at)).size, task.title).toBe(
          thread.length,
        )
      }
      // The import follows each task for its assignee, and for its reviewer
      // when the task is seeded In Review, before any comment is written.
      const expectedRecipients = new Map<string, Set<string>>(
        tasks.map((task) => {
          const followers = new Set(task.assignee_id ? [task.assignee_id] : [])
          if (task.status === 'review' && task.reviewer_id) followers.add(task.reviewer_id)
          return [task.id, followers]
        }),
      )
      const expectedMessages: string[] = []
      for (const sample of MARKETING_DEMO.comments) {
        const comment = comments.find((row) => row.id === commentIds.get(sample.key))!
        const task = tasks.find((row) => row.id === comment.issue_id)!
        const author = roster.find((person) => person.id === comment.author)!
        expect(comment).toMatchObject({
          issue_id: taskIds.get(sample.issue),
          author: personIds.get(sample.author),
          body: sample.body,
        })
        expect(comment.created_at.slice(0, 10)).toBe(marketingDate(ANCHOR, sample.day))
        expect(await hasProjectLevel(ctx, author, task.project_id, 'user')).toBe(true)
      }
      // A reply reaches the followers above and authors who have already joined
      // the dated conversation, never its own author or a later participant.
      // Messages about an archived task arrive read, so the prune keeps one
      // per participant; the exact list covers the active tasks.
      const archived = new Set(tasks.filter((task) => task.archived_at).map((task) => task.id))
      const archivedItems = new Set<string>()
      for (const comment of comments.toSorted((a, b) => a.created_at.localeCompare(b.created_at))) {
        if (comment.author === undefined) throw new Error('Seeded comment is missing its author')
        const participants = expectedRecipients.get(comment.issue_id)!
        participants.add(comment.author)
        for (const participant of participants) {
          if (participant === comment.author) continue
          if (archived.has(comment.issue_id)) {
            archivedItems.add(JSON.stringify([comment.issue_id, participant]))
          } else {
            expectedMessages.push(
              JSON.stringify([comment.issue_id, comment.author, participant, comment.created_at]),
            )
          }
        }
      }
      expect(archivedItems.size).toBeGreaterThan(0)
      for (const key of archivedItems) {
        const [issueId, recipientId] = JSON.parse(key) as [string, string]
        const item = messages.filter(
          (message) => message.issue_id === issueId && message.recipient_id === recipientId,
        )
        expect(item, key).toHaveLength(1)
        expect(item[0].read_at, key).toBeDefined()
      }
      expect(
        messages
          .filter((message) => message.kind === 'comment' && !archived.has(message.issue_id))
          .map((message) =>
            JSON.stringify([
              message.issue_id,
              message.actor_id,
              message.recipient_id,
              message.created_at,
            ]),
          )
          .sort(),
      ).toEqual(expectedMessages.sort())
      expect(
        subscriptions
          .map((subscription) => `${subscription.issue_id}:${subscription.profile_id}`)
          .sort(),
      ).toEqual(
        [...expectedRecipients]
          .flatMap(([task, participants]) => [...participants].map((person) => `${task}:${person}`))
          .sort(),
      )
    })
    await assertNoDanglingRefs(t, 'marketing demo conversations')
  })

  it('tells Leo of the mention of him in a seeded description, from Code Reviewer, and no one else', async () => {
    const t = newAuthT()
    await seeded(t)
    const task = await demoId('issue:offline-buffer')
    const leo = await demoId('person:leo')
    const atlas = await demoId('person:atlas')
    await t.run(async (ctx) => {
      const messages = await ctx.db.query('messages').collect()
      expect(
        messages
          .filter((message) => message.kind === 'mention')
          .map((message) => [
            message.issue_id,
            message.recipient_id,
            message.actor_id,
            message.detail,
          ]),
      ).toEqual([[task, leo, atlas, 'Mentioned you in the description']])
      const follows = await ctx.db.query('issue_subscriptions').collect()
      expect(follows.filter((row) => row.issue_id === task && row.profile_id === leo)).toHaveLength(
        1,
      )
    })
  })

  it('hands seeded Review tasks to their reviewers and leaves In Progress and Done reviewers unnotified', async () => {
    const t = newAuthT()
    await seeded(t)
    const expected = await Promise.all(
      MARKETING_DEMO.issues.map(async (task) => ({
        key: task.key,
        status: task.status,
        id: await demoId(`issue:${task.key}`),
        reviewer: task.reviewer ? await demoId(`person:${task.reviewer}`) : undefined,
        // a mention in the description makes its person follow at import
        mentionsReviewer:
          task.reviewer !== undefined && task.description.includes(`](person:${task.reviewer})`),
      })),
    )
    await t.run(async (ctx) => {
      const tasks = await ctx.db.query('issues').collect()
      const messages = await ctx.db.query('messages').collect()
      const subscriptions = await ctx.db.query('issue_subscriptions').collect()
      // the seed instant: some tasks carry an earlier, dated last write
      const seededAt = (await ctx.db.query('projects').first())!.created_at
      for (const { key, id, reviewer } of expected) {
        expect(tasks.find((task) => task.id === id)?.reviewer_id, key).toBe(reviewer)
      }
      const reviewed = expected.filter((task) => task.reviewer !== undefined)
      expect(reviewed.filter((task) => task.status === 'review').length).toBeGreaterThan(0)
      expect(reviewed.filter((task) => task.status === 'progress').length).toBeGreaterThan(0)
      expect(reviewed.filter((task) => task.status === 'done').length).toBeGreaterThan(0)
      // the data mentions a reviewer of a task in progress, who follows it
      // for the mention and still gets no handoff
      expect(reviewed.some((task) => task.status === 'progress' && task.mentionsReviewer)).toBe(
        true,
      )
      for (const { key, status, id, reviewer, mentionsReviewer } of reviewed) {
        const handoffs = messages.filter(
          (message) =>
            message.issue_id === id &&
            message.recipient_id === reviewer &&
            message.kind === 'change',
        )
        // The import subscribes at the seed instant; a comment subscribes
        // its author at the comment's earlier dated time.
        const followsFromImport = subscriptions.some(
          (row) =>
            row.issue_id === id && row.profile_id === reviewer && row.created_at === seededAt,
        )
        if (status === 'review') {
          expect(
            handoffs.map((message) => message.detail),
            key,
          ).toEqual(['Ready for your review'])
          expect(followsFromImport, key).toBe(true)
        } else {
          expect(handoffs, key).toEqual([])
          expect(followsFromImport, key).toBe(mentionsReviewer)
        }
      }
    })
  })
})
