import { describe, expect, it, vi } from 'vitest'
import type { Doc } from '../_generated/dataModel'
import { DEMO_SYNC_TIME, MARKETING_DEMO, marketingInstant } from '../internal/marketingDemoData'
import { nameKey } from '../lib/nameKey'
import { MCP_PROVENANCE } from '../machine/shared'
import { logActivity, machineDetail } from '../model/activity'
import { removeProfile } from '../model/cascade'
import { copiesOf } from '../model/projectFavorites'
import { navPageOf } from '../model/projectNavReads'
import {
  countersFor,
  expectDescriptions,
  expectLiveCounts,
  expectRefusal,
  fileState,
  NOW,
  plantIssue,
  plantProject,
  plantSeat,
  type T,
  uuid,
  withOrg,
} from './helpers.setup'
import {
  ANCHOR,
  apply,
  applyRef,
  avatarRef,
  componentRow,
  demoId,
  fixtureSnapshot,
  HUMANS,
  inspectRef,
  NEXT_ANCHOR,
  newAuthT,
  profiles,
  provision,
  reset,
  restoreRef,
  seed,
  seeded,
  storeImage,
  TARGET,
  usedIds,
  wipe,
} from './marketingDemo.setup'
import { shows } from './projectNav.setup'
import { assertNoDanglingRefs } from './refs.setup'

/* The organization's Team sync stamp rows, by person. */
const stamps = async (t: T, orgId: string) =>
  new Map(
    (
      await t.run((ctx) =>
        ctx.db
          .query('sync_stamps')
          .withIndex('by_org', (q) => q.eq('org_id', orgId))
          .collect(),
      )
    ).map((row) => [row.profile_id, row]),
  )

describe('marketing demo rebuild ownership', () => {
  it('reset shifts dates and clears manual work/files while retaining identities, avatars, and all other organization data', async () => {
    const t = newAuthT()
    const foreign = await withOrg(t)
    const foreignTask = await plantIssue(t, {
      org_id: foreign.org.id,
      project_id: foreign.sub.id,
      title: 'Real unrelated work',
    })
    const result = await seeded(t)
    const roster = await profiles(t, result.org_id)
    const nora = roster.find((p) => p.email === 'nora@demo.qivo.io')!
    const avatar = await storeImage(t)
    await t.mutation(avatarRef, { ...TARGET, person: 'nora', storage_id: avatar })
    const stableProfiles = await profiles(t, result.org_id)
    const authBefore = await Promise.all(
      HUMANS.map((key) => componentRow(t, 'user', 'email', `${key}@demo.qivo.io`)),
    )
    const accountsBefore = await Promise.all(
      stableProfiles
        .filter((p) => p.auth_user_id)
        .map((p) => componentRow(t, 'account', 'userId', p.auth_user_id!)),
    )
    const projectsBefore = await t.run(async (ctx) =>
      ctx.db
        .query('projects')
        .withIndex('by_org', (q) => q.eq('org_id', result.org_id))
        .collect(),
    )
    const tasksBefore = await t.run(async (ctx) =>
      ctx.db
        .query('issues')
        .withIndex('by_org', (q) => q.eq('org_id', result.org_id))
        .collect(),
    )
    const manual = await plantIssue(t, {
      org_id: result.org_id,
      project_id: projectsBefore[0].id,
      title: 'Delete this manual addition',
    })
    const file = await storeImage(t)
    const commentId = await t.run(async (ctx) => {
      await ctx.db.insert('issue_attachments', {
        org_id: manual.org_id,
        id: uuid(),
        issue_id: manual.id,
        name: 'demo.jpg',
        size_bytes: 13,
        mime: 'image/jpeg',
        storage_id: file,
        inline: false,
        uploaded_by: nora.id,
        created_at: NOW,
      })
      return await ctx.db.insert('comments', {
        id: uuid(),
        issue_id: manual.id,
        author: nora.id,
        body: 'A manually added discussion',
        created_at: NOW,
      })
    })
    const foreignBefore = await t.run(async (ctx) => ({
      org: await ctx.db.get(foreign.org._id),
      team: await ctx.db.get(foreign.team._id),
      task: await ctx.db.get(foreignTask._id),
      profiles: await ctx.db
        .query('profiles')
        .withIndex('by_org', (q) => q.eq('org_id', foreign.org.id))
        .collect(),
      projects: await ctx.db
        .query('projects')
        .withIndex('by_org', (q) => q.eq('org_id', foreign.org.id))
        .collect(),
    }))
    await reset(t, NEXT_ANCHOR)
    await assertNoDanglingRefs(t, 'marketing demo reset')
    // Identities are retained; only the dated Team sync stamps, which live
    // off the profiles, follow the anchor.
    const profilesAfter = await profiles(t, result.org_id)
    expect(profilesAfter).toEqual(stableProfiles)
    const stampsAfter = await stamps(t, result.org_id)
    for (const person of MARKETING_DEMO.people) {
      const profile = profilesAfter.find((p) => p.name === person.name)
      expect(stampsAfter.get(profile?.id ?? '')?.at, person.key).toBe(
        person.syncDay === undefined
          ? undefined
          : marketingInstant(NEXT_ANCHOR, person.syncDay, DEMO_SYNC_TIME),
      )
    }
    expect(
      await Promise.all(
        HUMANS.map((key) => componentRow(t, 'user', 'email', `${key}@demo.qivo.io`)),
      ),
    ).toEqual(authBefore)
    expect(
      await Promise.all(
        stableProfiles
          .filter((p) => p.auth_user_id)
          .map((p) => componentRow(t, 'account', 'userId', p.auth_user_id!)),
      ),
    ).toEqual(accountsBefore)
    const projectsAfter = await t.run(async (ctx) =>
      ctx.db
        .query('projects')
        .withIndex('by_org', (q) => q.eq('org_id', result.org_id))
        .collect(),
    )
    const tasksAfter = await t.run(async (ctx) =>
      ctx.db
        .query('issues')
        .withIndex('by_org', (q) => q.eq('org_id', result.org_id))
        .collect(),
    )
    expect(projectsAfter.map((p) => p.id)).toEqual(projectsBefore.map((p) => p.id))
    expect(tasksAfter.map((i) => i.id)).toEqual(tasksBefore.map((i) => i.id))
    const scheduled = tasksBefore.find((i) => i.start_week !== undefined)!
    expect(scheduled).toBeDefined()
    const moved = tasksAfter.find((i) => i.id === scheduled.id)!
    expect(Date.parse(moved.start_week!) - Date.parse(scheduled.start_week!)).toBe(56 * 86_400_000)
    expect(await t.run(async (ctx) => ctx.db.get(manual._id))).toBeNull()
    expect(await t.run(async (ctx) => ctx.db.get(commentId))).toBeNull()
    expect(await fileState(t, file)).toBe('held')
    expect(await t.run(async (ctx) => ctx.db.system.get(avatar))).not.toBeNull()
    expect(
      await t.run(async (ctx) => ({
        org: await ctx.db.get(foreign.org._id),
        team: await ctx.db.get(foreign.team._id),
        task: await ctx.db.get(foreignTask._id),
        profiles: await ctx.db
          .query('profiles')
          .withIndex('by_org', (q) => q.eq('org_id', foreign.org.id))
          .collect(),
        projects: await ctx.db
          .query('projects')
          .withIndex('by_org', (q) => q.eq('org_id', foreign.org.id))
          .collect(),
      })),
    ).toEqual(foreignBefore)
  }, 30_000)

  it('reset replaces conversations, inbox history, subscriptions, and team grants without accumulating rows', async () => {
    const t = newAuthT()
    const result = await seeded(t)
    const snapshot = () =>
      t.run(async (ctx) => ({
        messages: await ctx.db.query('messages').collect(),
        comments: await ctx.db.query('comments').collect(),
        subscriptions: await ctx.db.query('issue_subscriptions').collect(),
        teams: await ctx.db.query('teams').collect(),
        memberships: await ctx.db.query('team_members').collect(),
        grants: await ctx.db.query('project_team_access').collect(),
        individual: await ctx.db.query('project_access').collect(),
      }))
    const original = await snapshot()
    const noraId = await demoId('person:nora')
    const leoId = await demoId('person:leo')
    const task = (await t.run(async (ctx) => ctx.db.query('issues').collect()))[0]
    await t.run(async (ctx) => {
      const nora = (await ctx.db
        .query('profiles')
        .withIndex('by_uuid', (q) => q.eq('id', noraId))
        .unique())!
      await ctx.db.patch(nora._id, { message_retention_days: undefined })
      // Team sync stamps from interactive use, on a person the seed leaves unstamped
      await ctx.db.insert('sync_stamps', {
        org_id: result.org_id,
        profile_id: noraId,
        at: NOW,
        since: NOW,
      })
      // Who can create projects, changed in the demo
      const leo = (await ctx.db
        .query('profiles')
        .withIndex('by_uuid', (q) => q.eq('id', leoId))
        .unique())!
      await ctx.db.patch(leo._id, { can_create_projects: true })
      const org = (await ctx.db
        .query('organizations')
        .withIndex('by_uuid', (q) => q.eq('id', result.org_id))
        .unique())!
      await ctx.db.patch(org._id, { project_creators: 'selected' })
      await ctx.db.patch(original.messages[0]._id, { read_at: NOW })
      await ctx.db.patch(original.comments[0]._id, { body: 'Manually edited conversation' })
      await ctx.db.insert('messages', {
        id: uuid(),
        org_id: result.org_id,
        recipient_id: noraId,
        issue_id: task.id,
        issue_title: task.title,
        kind: 'change',
        detail: 'Manual inbox history that reset must remove',
        created_at: NOW,
      })
      await ctx.db.insert('project_access', {
        project_id: original.grants[0].project_id,
        profile_id: noraId,
        level: 'user',
      })
    })
    let before = await snapshot()
    for (const anchor of [NEXT_ANCHOR, ANCHOR]) {
      await reset(t, anchor)
      const after = await snapshot()
      const roster = await profiles(t, result.org_id)
      expect(
        roster.filter((p) => p.kind === 'person').every((p) => p.message_retention_days === 7),
      ).toBe(true)
      // A reset keeps neither who can create projects nor a person's right to.
      expect(roster.filter((p) => p.can_create_projects !== undefined)).toEqual([])
      const org = await t.run(async (ctx) =>
        ctx.db
          .query('organizations')
          .withIndex('by_uuid', (q) => q.eq('id', result.org_id))
          .unique(),
      )
      expect(org?.project_creators).toBeUndefined()
      // Every stamp is set or cleared from the dataset, following the anchor.
      const stamped = await stamps(t, result.org_id)
      for (const person of MARKETING_DEMO.people) {
        const row = roster.find((p) => p.name === person.name)
        const stamp = stamped.get(row?.id ?? '')
        expect(stamp?.at, person.key).toBe(
          person.syncDay === undefined
            ? undefined
            : marketingInstant(anchor, person.syncDay, DEMO_SYNC_TIME),
        )
        expect(stamp?.since, person.key).toBeUndefined()
      }
      for (const table of [
        'messages',
        'comments',
        'subscriptions',
        'teams',
        'memberships',
        'grants',
        'individual',
      ] as const) {
        expect(after[table], table).toHaveLength(original[table].length)
        const oldIds = new Set(before[table].map((row) => row._id))
        expect(
          after[table].some((row) => oldIds.has(row._id)),
          table,
        ).toBe(false)
      }
      // the reset restores the seed's read state, where only messages about
      // archived tasks are read, because they arrive read
      const archivedTasks = new Set(
        (await t.run(async (ctx) => ctx.db.query('issues').collect()))
          .filter((issue) => issue.archived_at)
          .map((issue) => issue.id),
      )
      expect(archivedTasks.size).toBeGreaterThan(0)
      for (const message of after.messages) {
        expect(message.read_at !== undefined, message.detail).toBe(
          archivedTasks.has(message.issue_id),
        )
      }
      const conversation = (rows: Doc<'comments'>[]) =>
        rows
          .map((comment) => ({
            id: comment.id,
            task: comment.issue_id,
            author: comment.author,
            body: comment.body,
            time: comment.created_at.slice(10),
          }))
          .sort((a, b) => a.id.localeCompare(b.id))
      expect(conversation(after.comments)).toEqual(conversation(original.comments))
      expect(new Set(after.comments.map((comment) => comment.id)).size).toBe(after.comments.length)
      expect(
        after.messages.some((message) => message.detail.includes('Manual inbox history')),
      ).toBe(false)
      expect(
        new Set(after.grants.map((grant) => `${grant.project_id}:${grant.team_id}`)).size,
      ).toBe(6)
      expect(
        new Set(
          after.subscriptions.map(
            (subscription) => `${subscription.issue_id}:${subscription.profile_id}`,
          ),
        ).size,
      ).toBe(after.subscriptions.length)
      before = after
    }
    await assertNoDanglingRefs(t, 'marketing demo repeat reset')
  }, 30_000)

  it("writes each task's import row and short history in order, with stamps that agree", async () => {
    const t = newAuthT()
    const result = await seeded(t)
    const { rows, tasks, links } = await t.run(async (ctx) => ({
      rows: await ctx.db
        .query('activity_events')
        .withIndex('by_org_ts', (q) => q.eq('org_id', result.org_id))
        .collect(),
      tasks: await ctx.db
        .query('issues')
        .withIndex('by_org', (q) => q.eq('org_id', result.org_id))
        .collect(),
      links: await ctx.db.query('issue_links').collect(),
    }))
    expect(rows.length).toBe(MARKETING_DEMO.issues.length + MARKETING_DEMO.history.length)
    const atlas = await demoId('person:atlas')
    for (const issue of MARKETING_DEMO.issues) {
      const id = await demoId(`issue:${issue.key}`)
      const task = tasks.find((row) => row.id === id)!
      // in insertion order, which the task window pages by
      const own = rows
        .filter((row) => row.target_id === id)
        .sort((x, y) => x._creationTime - y._creationTime)
      for (const [i, row] of own.entries()) if (i > 0) expect(row.ts >= own[i - 1].ts).toBe(true)
      // the import row comes first, at the task's creation
      expect(own[0]).toMatchObject({
        id: await demoId(`activity:import:${issue.key}`),
        actor_id: atlas,
      })
      expect(own[0].ts, issue.key).toBe(task.created_at)
      const changes = MARKETING_DEMO.history.filter((c) => c.issue === issue.key)
      for (const [i, c] of changes.entries()) {
        expect(own[i + 1].id, c.key).toBe(await demoId(`activity:change:${c.key}`))
      }
      // the stamps agree with the history
      expect(task.updated_at >= task.status_at!, issue.key).toBe(true)
      const lastMove = own.filter((row) => ['moved', 'changed'].includes(row.verb)).at(-1)
      if (issue.status === 'done') expect(task.status_at, issue.key).toBe(task.done_at)
      else if (issue.status === 'review' && task.review_at !== undefined)
        expect(task.status_at, issue.key).toBe(task.review_at)
      else if (!lastMove) expect(task.status_at, issue.key).toBe(task.created_at)
      if (lastMove) expect(task.status_at, issue.key).toBe(lastMove.ts)
    }
    const byKey = new Map<string, (typeof rows)[number]>()
    for (const c of MARKETING_DEMO.history) {
      const id = await demoId(`activity:change:${c.key}`)
      byKey.set(c.key, rows.find((row) => row.id === id)!)
    }
    expect(byKey.get('pcb-review-started')).toMatchObject({
      verb: 'moved',
      detail: 'from To Do to In Progress',
      named_task_nums: [],
    })
    expect(byKey.get('accessibility-audit-started')).toMatchObject({
      verb: 'changed',
      detail: machineDetail('(status To Do → In Progress)', MCP_PROVENANCE),
      actor_id: atlas,
    })
    expect(byKey.get('offline-buffer-reliability')).toMatchObject({
      verb: 'labeled',
      detail: '“Reliability”',
      named_task_nums: [],
    })
    const ingestionId = await demoId('issue:ingestion')
    const ingestion = tasks.find((row) => row.id === ingestionId)!
    expect(ingestion.num).toBe(58)
    const linked = byKey.get('telemetry-contract-blocks-ingestion')!
    expect(linked).toMatchObject({
      verb: 'linked',
      detail: `(blocks QN-${ingestion.num})`,
      named_task_nums: [ingestion.num],
    })
    // only the link row names a task
    expect(rows.filter((row) => row.named_task_nums?.length).map((row) => row.id)).toEqual([
      linked.id,
    ])
    const linkId = await demoId('link:telemetry-contract:ingestion')
    expect(links.find((l) => l.id === linkId)?.created_at).toBe(linked.ts)
    // the next change to a task follows its seeded rows
    const target = linked.target_id
    const before = rows.filter((row) => row.target_id === target).length
    await t.run((ctx) =>
      logActivity(ctx, {
        org_id: result.org_id,
        actor_id: undefined,
        verb: 'renamed',
        target_type: 'issue',
        target_id: target,
        label: linked.label,
        ts: NOW,
        named_task_nums: [],
      }),
    )
    const history = await t.run((ctx) =>
      ctx.db
        .query('activity_events')
        .withIndex('by_target', (q) =>
          q.eq('org_id', result.org_id).eq('target_type', 'issue').eq('target_id', target),
        )
        .collect(),
    )
    expect(history).toHaveLength(before + 1)
    expect(history.at(-1)?.verb).toBe('renamed')
  }, 30_000)

  it('wipe removes work but preserves the roster and allows reseeding with stable issue UUIDs', async () => {
    const t = newAuthT()
    const result = await seeded(t)
    const counted = await expectLiveCounts(t, result.org_id)
    // every seeded task has its description row, and the wipe takes them
    const described = await expectDescriptions(t, result.org_id)
    expect(described).toBeGreaterThanOrEqual(counted.active_tasks)
    const roster = await profiles(t, result.org_id)
    const issueIds = (await t.run(async (ctx) => ctx.db.query('issues').collect())).map((i) => i.id)
    // every seeded task and project holds its id in used_ids, which the wipe
    // lets go and the reseed takes again
    const ids = await usedIds(t, result.org_id)
    expect(ids).toHaveLength(MARKETING_DEMO.issues.length + MARKETING_DEMO.projects.length)
    // the seed's anchor lies weeks back, so it asked the nightly archive to
    // check the projects of its Done tasks, which the wipe takes too
    expect(await t.run(async (ctx) => ctx.db.query('archive_rechecks').collect())).not.toEqual([])
    expect(await wipe(t)).toMatchObject({
      state: 'empty',
      wipe_done: true,
      counts: { projects: 0, tasks: 0, users: 9 },
    })
    await assertNoDanglingRefs(t, 'marketing demo wipe')
    await t.run(async (ctx) => {
      for (const table of [
        'teams',
        'team_members',
        'project_team_access',
        'project_access',
        'messages',
        'issue_subscriptions',
        'archive_rechecks',
      ] as const)
        expect(await ctx.db.query(table).collect(), table).toEqual([])
    })
    expect(await profiles(t, result.org_id)).toEqual(roster)
    for (const person of roster.filter((p) => p.kind === 'person')) {
      expect(await componentRow(t, 'account', 'userId', person.auth_user_id!)).not.toBeNull()
    }
    await t.run(async (ctx) => {
      await logActivity(ctx, {
        org_id: result.org_id,
        actor_id: undefined,
        verb: 'updated',
        target_type: 'org',
        target_id: result.org_id,
        label: 'After wipe',
        ts: NOW,
      })
      expect(
        await ctx.db
          .query('activity_events')
          .withIndex('by_org_ts', (q) => q.eq('org_id', result.org_id))
          .collect(),
      ).toHaveLength(1)
    })
    // the wipe rewinds the counters, so the reseed numbers tasks from 1, and
    // the live counts follow the rows it deleted and writes
    expect(await countersFor(t, result.org_id)).toEqual({ next_issue_num: 0, next_project_num: 0 })
    expect(await expectLiveCounts(t, result.org_id)).toEqual({ active_tasks: 0, live_projects: 0 })
    expect(await expectDescriptions(t, result.org_id)).toBe(0)
    expect(await usedIds(t, result.org_id)).toEqual([])
    await seed(t, NEXT_ANCHOR)
    expect((await usedIds(t, result.org_id)).map((row) => row.row_id).sort()).toEqual(
      ids.map((row) => row.row_id).sort(),
    )
    expect(await expectLiveCounts(t, result.org_id)).toEqual(counted)
    expect(await expectDescriptions(t, result.org_id)).toBe(described)
    expect((await t.run(async (ctx) => ctx.db.query('issues').collect())).map((i) => i.id)).toEqual(
      issueIds,
    )
  }, 30_000)

  it("seeds each person's favorites with their project's copies, each shown by the reader rule, and again on reset", async () => {
    const t = newAuthT()
    const { org_id } = await seeded(t)
    /** Each favorites row of the organization, named by person and project. */
    const starred = () =>
      t.run(async (ctx) => {
        const rows = (await ctx.db.query('project_favorites').collect()).filter(
          (row) => row.org_id === org_id,
        )
        return await Promise.all(
          rows.map(async (row) => {
            const profile = await ctx.db
              .query('profiles')
              .withIndex('by_uuid', (q) => q.eq('id', row.profile_id))
              .unique()
            const project = await ctx.db
              .query('projects')
              .withIndex('by_uuid', (q) => q.eq('id', row.project_id))
              .unique()
            return { row, profile, project }
          }),
        )
      })
    const expected = new Set([
      'Nora Berg on Pilot & Launch',
      'Leo Martins on Luma Sensor',
      'Daniel Park on Luma Cloud',
      'Ben Carter on Pilot & Launch',
    ])
    const check = async () => {
      const rows = await starred()
      expect(new Set(rows.map((r) => `${r.profile?.name} on ${r.project?.name}`))).toEqual(expected)
      for (const { row, profile, project } of rows) {
        if (!profile || !project) throw new Error('a favorite names no seat or project')
        // a top-level project's row with its copies, as a star writes it
        expect(project.parent_id).toBeUndefined()
        expect({ name_key: row.name_key, live: row.live }).toEqual(copiesOf(project))
        expect(row.org_id).toBe(profile.org_id)
        expect(row.created_at >= profile.created_at).toBe(true)
        // which every reader shows
        expect(await shows(t, row), `${profile.name} on ${project.name}`).toBe(true)
      }
      // Nora's star puts the last project by name first
      const nora = rows.find((r) => r.profile?.name === 'Nora Berg')?.profile
      if (!nora) throw new Error('no Nora')
      const page = await t.run((ctx) => navPageOf(ctx, new Map([[org_id, nora]]), {}))
      if (page.state !== 'ok') throw new Error(`no page: ${JSON.stringify(page)}`)
      expect(page.rows.map((r) => [r.name, r.favorite])).toEqual([
        ['Pilot & Launch', true],
        ['Luma Cloud', false],
        ['Luma Sensor', false],
      ])
    }
    await check()
    await reset(t, NEXT_ANCHOR)
    await check()
  })

  it('stamps a seeded star no earlier than its seat, so the favorites repair keeps a seat put back mid-seed', async () => {
    const t = newAuthT()
    const { org_id } = await provision(t)
    // the seed's first call stores the time every step writes with
    expect(await apply(t, 'seed')).toMatchObject({ state: 'seeding' })
    const began = (await t.run((ctx) => ctx.db.query('marketing_demo').first()))?.seed?.now
    if (!began) throw new Error('the seed stored no time')
    // Nora's seat, put back after the seed began as restoreSeat writes it,
    // is newer than the seed's time
    const later = new Date(Date.parse(began) + 60_000).toISOString()
    const nora = (await profiles(t, org_id)).find((p) => p.name === 'Nora Berg')
    if (!nora) throw new Error('no Nora')
    await t.run((ctx) => ctx.db.patch(nora._id, { created_at: later }))
    await seed(t)
    const rows = await t.run(async (ctx) =>
      (await ctx.db.query('project_favorites').collect()).filter((r) => r.org_id === org_id),
    )
    expect(rows).toHaveLength(4)
    for (const row of rows)
      expect(row.created_at, row.profile_id).toBe(row.profile_id === nora.id ? later : began)
  }, 30_000)

  it("wipes the seats' favorites with the projects, and refuses a seed while one is left", async () => {
    const t = newAuthT()
    const result = await seeded(t)
    const ofOrg = () =>
      t.run(async (ctx) =>
        (await ctx.db.query('project_favorites').collect()).filter(
          (row) => row.org_id === result.org_id,
        ),
      )
    const { seat, project } = await t.run(async (ctx) => ({
      seat: (await ctx.db
        .query('profiles')
        .withIndex('by_org', (q) => q.eq('org_id', result.org_id))
        .first())!,
      project: (
        await ctx.db
          .query('projects')
          .withIndex('by_org', (q) => q.eq('org_id', result.org_id))
          .collect()
      ).find((p) => p.parent_id === undefined)!,
    }))
    /* A favorite of the seat on the Northstar project's id. */
    const plant = () =>
      t.run((ctx) =>
        ctx.db.insert('project_favorites', {
          org_id: result.org_id,
          profile_id: seat.id,
          project_id: project.id,
          name_key: nameKey(project.name),
          live: true,
          created_at: NOW,
        }),
      )
    await plant()
    await wipe(t)
    expect(await ofOrg()).toEqual([])
    // one an earlier release's wipe left would name an id the seed writes
    // again
    await plant()
    await expectRefusal(
      apply(t, 'seed', NEXT_ANCHOR),
      'rule',
      /work was added after wipe.*use reset/,
    )
    expect(await reset(t, NEXT_ANCHOR)).toMatchObject({ state: 'ready' })
    // the reset's seed writes the dataset's four stars again, and only them
    const after = await ofOrg()
    expect(after).toHaveLength(
      MARKETING_DEMO.people.reduce((n, p) => n + (p.favorites?.length ?? 0), 0),
    )
    await assertNoDanglingRefs(t, 'marketing demo reset after a favorite')
  }, 30_000)

  it('does not treat an empty receipt as permission to erase manual work added after wipe', async () => {
    const t = newAuthT()
    const demo = await seeded(t)
    await wipe(t)
    const manualProject = await plantProject(t, {
      org_id: demo.org_id,
      name: 'A manually prepared walkthrough',
    })
    const manualIssue = await plantIssue(t, {
      org_id: demo.org_id,
      project_id: manualProject.id,
      title: 'Keep these meeting notes',
    })
    await expectRefusal(
      apply(t, 'seed', NEXT_ANCHOR),
      'rule',
      /work was added after wipe.*use reset/,
    )
    expect(await t.run(async (ctx) => ctx.db.get(manualProject._id))).toEqual(manualProject)
    expect(await t.run(async (ctx) => ctx.db.get(manualIssue._id))).toEqual(manualIssue)
    expect(await t.query(inspectRef, TARGET)).toMatchObject({
      state: 'empty',
      counts: { tasks: 1 },
    })
    // An explicit reset (wipe, then seed) is the authorized replacement, and
    // repeating it is how an operator recovers from a seed that failed.
    expect(await reset(t, NEXT_ANCHOR)).toMatchObject({
      state: 'ready',
      anchor: NEXT_ANCHOR,
    })
    expect(await t.run(async (ctx) => ctx.db.get(manualProject._id))).toBeNull()
    expect(await t.run(async (ctx) => ctx.db.get(manualIssue._id))).toBeNull()
    await assertNoDanglingRefs(t, 'reset after manual work in empty demo')
  }, 30_000)

  it('has no single-call reset: the validator refuses that mode', async () => {
    // A retired wire value a typed caller can no longer send. Were the union
    // to accept it again, this call would reach the ownership check (no demo
    // is provisioned) and refuse with a typed error instead.
    const retired = 'reset' as unknown as 'seed'
    await expect(
      newAuthT().mutation(applyRef, { ...TARGET, mode: retired, anchor: ANCHOR }),
    ).rejects.toThrowError(/Validator error/)
  })

  it.each(['northstar', 'cloud-launch'])(
    'refuses reset when reserved team %s belongs to another organization before clearing work',
    async (key) => {
      const t = newAuthT()
      const foreign = await withOrg(t)
      await seeded(t)
      const id = await demoId(`team:${key}`)
      await t.run(async (ctx) => {
        const team = await ctx.db
          .query('teams')
          .withIndex('by_uuid', (q) => q.eq('id', id))
          .unique()
        await ctx.db.patch(team!._id, { org_id: foreign.org.id })
      })
      const before = await fixtureSnapshot(t)
      const refusal = await expectRefusal(
        reset(t),
        'conflict',
        /reserved team id belongs to another organization/,
      )
      expect(refusal.data.reason).toBe('demo_id_collision')
      expect(await fixtureSnapshot(t)).toEqual(before)
    },
  )

  it.each(['comment', 'milestone', 'link', 'activity', 'history'] as const)(
    'refuses reset when a reserved %s UUID now belongs to foreign work, before any deletion',
    async (collision) => {
      const t = newAuthT()
      const foreign = await withOrg(t)
      const foreignTask = await plantIssue(t, {
        org_id: foreign.org.id,
        project_id: foreign.sub.id,
        title: 'Customer production work',
      })
      const secondTask = await plantIssue(t, {
        org_id: foreign.org.id,
        project_id: foreign.sub.id,
        title: 'Customer dependency',
      })
      await seeded(t)
      // Move an actual reserved row under foreign ownership without creating
      // duplicate app UUIDs. A rebuild must refuse to reuse that UUID even
      // though all of the ordinary project/task collision checks still pass.
      await t.run(async (ctx) => {
        if (collision === 'comment') {
          const id = await demoId(`comment:${MARKETING_DEMO.comments[0].key}`)
          const row = await ctx.db
            .query('comments')
            .withIndex('by_uuid', (q) => q.eq('id', id))
            .unique()
          await ctx.db.patch(row!._id, { issue_id: foreignTask.id, author: foreign.admin.id })
        } else if (collision === 'milestone') {
          const id = await demoId(`milestone:${MARKETING_DEMO.milestones[0].key}`)
          const row = await ctx.db
            .query('milestones')
            .withIndex('by_uuid', (q) => q.eq('id', id))
            .unique()
          await ctx.db.patch(row!._id, { project_id: foreign.meta.id })
        } else if (collision === 'link') {
          const first = MARKETING_DEMO.links[0]
          const id = await demoId(`link:${first.source}:${first.target}`)
          const row = await ctx.db
            .query('issue_links')
            .withIndex('by_uuid', (q) => q.eq('id', id))
            .unique()
          await ctx.db.patch(row!._id, {
            source_id: foreignTask.id,
            target_id: secondTask.id,
            pair_key: [foreignTask.id, secondTask.id].sort().join(':'),
          })
        } else {
          const id = await demoId(
            collision === 'activity'
              ? `activity:import:${MARKETING_DEMO.issues[0].key}`
              : `activity:change:${MARKETING_DEMO.history[0].key}`,
          )
          const row = await ctx.db
            .query('activity_events')
            .withIndex('by_uuid', (q) => q.eq('id', id))
            .unique()
          await ctx.db.patch(row!._id, {
            org_id: foreign.org.id,
            project_id: foreign.meta.id,
            actor_id: foreign.admin.id,
            target_id: foreignTask.id,
          })
        }
      })
      const snapshot = () =>
        t.run(async (ctx) => ({
          projects: await ctx.db.query('projects').collect(),
          issues: await ctx.db.query('issues').collect(),
          comments: await ctx.db.query('comments').collect(),
          milestones: await ctx.db.query('milestones').collect(),
          links: await ctx.db.query('issue_links').collect(),
          activities: await ctx.db.query('activity_events').collect(),
          receipt: await ctx.db.query('marketing_demo').collect(),
        }))
      const before = await snapshot()
      const refusal = await expectRefusal(
        reset(t, NEXT_ANCHOR),
        'conflict',
        /reserved|another organization/,
      )
      expect(refusal.data.reason).toBe('demo_id_collision')
      expect(await snapshot()).toEqual(before)
      await assertNoDanglingRefs(t, `refused ${collision} collision`)
    },
  )

  it('puts back a removed seat with its reserved id and login, so a reset accepts the roster', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const t = newAuthT()
    const result = await seeded(t)
    const roster = await profiles(t, result.org_id)
    const atlas = roster.find((p) => p.kind === 'agent')!
    const leo = roster.find((p) => p.email === 'leo@demo.qivo.io')!
    // both have API usage in the seed, which keeps their ids taken
    const named = await t.run(async (ctx) =>
      (await ctx.db.query('billing_usage').collect()).map((row) => row.profile_id),
    )
    expect(named).toEqual(expect.arrayContaining([atlas.id, leo.id]))
    for (const profile of [atlas, leo])
      await t.run((ctx) => removeProfile(ctx, { profile, now: new Date().toISOString() }))
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    vi.useRealTimers()
    await expectRefusal(reset(t, NEXT_ANCHOR), 'rule', /roster changed; restore a removed seat/)

    const restore = (person: string) => t.mutation(restoreRef, { ...TARGET, person })
    await expectRefusal(restore('nobody'), 'bad_request', /unknown person/)
    // a login that is not the receipt's cannot take the seat back
    const receipt = await t.run(async (ctx) => (await ctx.db.query('marketing_demo').unique())!)
    await t.run((ctx) =>
      ctx.db.patch(receipt._id, { auth_ids: { ...receipt.auth_ids, leo: 'another-login' } }),
    )
    await expectRefusal(restore('leo'), 'rule', /login ownership changed/)
    await t.run((ctx) => ctx.db.patch(receipt._id, { auth_ids: receipt.auth_ids }))
    expect(await restore('atlas')).toEqual({ profile_id: atlas.id })
    await restore('leo')
    await expectRefusal(restore('atlas'), 'conflict', /in place or still being removed/)
    const strip = ({ _id, _creationTime, created_at, accepted_at, ...row }: Doc<'profiles'>) => row
    const back = await profiles(t, result.org_id)
    for (const before of [atlas, leo])
      expect(strip(back.find((p) => p.id === before.id)!)).toEqual(strip(before))
    expect(await reset(t, NEXT_ANCHOR)).toMatchObject({ state: 'ready', anchor: NEXT_ANCHOR })
  })

  it.each(['extra-person', 'changed-login'] as const)(
    'refuses reset when ownership changed through %s',
    async (change) => {
      const t = newAuthT()
      const result = await seeded(t)
      if (change === 'extra-person') {
        await plantSeat(t, { org_id: result.org_id, name: 'Invited real customer' })
      } else {
        const nora = (await profiles(t, result.org_id)).find(
          (p) => p.email === 'nora@demo.qivo.io',
        )!
        await t.run(async (ctx) => ctx.db.patch(nora._id, { auth_user_id: 'different-real-login' }))
      }
      const workBefore = await t.run(async (ctx) => ctx.db.query('issues').collect())
      await expectRefusal(reset(t, NEXT_ANCHOR), 'rule', /roster changed|login ownership changed/)
      expect(await t.run(async (ctx) => ctx.db.query('issues').collect())).toEqual(workBefore)
    },
  )
})
