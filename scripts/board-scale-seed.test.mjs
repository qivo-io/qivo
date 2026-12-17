import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MARKETING_DEMO } from '../convex/internal/marketingDemoData'
import { LIMITS } from '../convex/lib/limits'
import {
  apiAccountId,
  fileSeedId,
  imageSeedId,
  imagesDescription,
  inboxCommentId,
  PROJECT_STARS,
  parseSeedArgs,
  planApiAccounts,
  planArchive,
  planDelete,
  planDeletedSub,
  planFiles,
  planImages,
  planInbox,
  planLabels,
  planProjects,
  planRelations,
  planSeed,
  planThread,
  projectSeedId,
  relationId,
  runBoardScaleSeed,
  seededAgentName,
  seededFileBytes,
  seededFileProject,
  seededFileText,
  seededLabelName,
  seededProjectName,
  seededTask,
  seededTasks,
  THREAD_LABEL,
  threadCommentBody,
  threadCommentId,
  threeByteText,
} from './board-scale-seed.mjs'

/* A local backend the seed talks to: Nora and the people in `fake.people`,
   Northstar with one sub-project, the tasks `fake.issues` holds, in the
   workspace parts, the archived ones `fake.archived` holds, in the issues
   table two rows a page beside a task of another organization that carries
   a seed mark, the description rows `fake.texts` holds beside one of that
   organization's, the personal tokens, agent keys and usage rows
   `fake.tokens`, `fake.keys` and `fake.usage` hold, Billing's current
   bucket `fake.period`, the pending profile removals `fake.removals`
   holds, and every mutation it receives, with the login it came as. A
   comment whose id `fake.comments` holds is refused as taken, so is a
   profile create whose id those usage rows or removals name, and a
   project or task create whose id `fake.usedRows` (the used_ids table)
   holds, as the server refuses them, and an archive marks its task in
   `fake.issues` archived. */
const fake = vi.hoisted(() => ({
  issues: [],
  archived: [],
  texts: [],
  calls: [],
  people: [],
  comments: new Set(),
  tokens: [],
  keys: [],
  usage: [],
  // the bucket billing.usageFigures answers, a paid period's key, so a seed
  // that works the month out from the clock finds none of its rows
  period: '2026-10-20T00:00:00.000Z',
  // the profile_removals table
  removals: [],
  // the live projects Nora's organizations hold, one sub-project when null
  projects: null,
  // the issue_links table
  linkRows: [],
  // the projects, issue_attachments, deleted_rows and used_ids tables, for
  // --files
  projectRows: [],
  fileRows: [],
  storedRows: [],
  usedRows: [],
  // the deleted_tasks table, the tasks Deleted items stores, for --deleted
  deletedTasks: [],
  // the --thread task's comments and history as the thread reads page them,
  // and how many posts the next comments:create calls refuse at the rate
  threadComments: [],
  threadHistory: [],
  rateRefusals: 0,
  // the issue_labels table
  issueLabels: [],
}))
vi.mock('convex/browser', () => ({
  ConvexHttpClient: class {
    setAdminAuth(_key, identity) {
      this.login = identity?.subject
    }
    async query(ref, args) {
      const name = getFunctionName(ref)
      // a system table answers the admin itself, never a person it acts as
      if (name === '_system/cli/tableData' && this.login)
        throw new Error("You don't have permission to perform this operation.")
      // Billing's figures answer an admin only
      if (name === 'billing:usageFigures' && this.login !== 'nora-login')
        throw Object.assign(new Error('forbidden'), { data: { message: 'admin only' } })
      if (name === '_system/cli/tableData' && args.table === 'issues') {
        const rows = [
          ...fake.archived,
          {
            id: 'elsewhere',
            org_id: 'other',
            archived_at: 'x',
            description: 'Seeded by board-scale-seed as task 3.',
          },
          ...fake.issues,
        ]
        const at = Number(args.paginationOpts.cursor ?? 0)
        return {
          page: rows.slice(at, at + 2),
          isDone: at + 2 >= rows.length,
          continueCursor: String(at + 2),
        }
      }
      if (name === '_system/cli/tableData')
        return {
          page: {
            profiles: [
              {
                email: 'nora@demo.qivo.io',
                auth_user_id: 'nora-login',
                id: 'nora',
                name: 'Nora Lindqvist',
                org_id: 'org',
                kind: 'person',
                active: true,
              },
              ...fake.people,
            ],
            mcp_tokens: fake.tokens,
            issue_links: fake.linkRows,
            // the label rows the seed reads beside the workspace
            // (seedSnapshot)
            issue_labels: fake.issueLabels,
            // the live projects the seed reads beside the workspace
            // (seedSnapshot) and the stored rows the file seed counts
            // (storedIdsOf), each id once
            projects: [
              ...new Map(
                [
                  ...(fake.projects ?? [{ id: 'sub', org_id: 'org', type: 'project' }]),
                  ...fake.projectRows,
                ].map((p) => [p.id, p]),
              ).values(),
            ],
            issue_attachments: fake.fileRows,
            deleted_rows: fake.storedRows,
            used_ids: fake.usedRows,
            deleted_tasks: fake.deletedTasks,
            agent_keys: fake.keys,
            labels: [],
            billing_usage: fake.usage,
            profile_removals: fake.removals,
            issue_descriptions: [
              ...fake.texts,
              {
                issue_id: 'elsewhere',
                org_id: 'other',
                description: 'Seeded by board-scale-seed as task 3.',
              },
            ],
          }[args.table],
          isDone: true,
        }
      // the task window's thread reads, 50 a page
      const pageBefore = (rows, before) => {
        const end = before === undefined ? rows.length : rows.findIndex((r) => r.id === before)
        const from = Math.max(0, end - 50)
        return { rows: rows.slice(from, end), earlier: from > 0 }
      }
      if (name === 'snapshot:threadComments' || name === 'snapshot:commentsBefore') {
        const page = pageBefore(fake.threadComments, args.before)
        return { comments: page.rows, earlier: page.earlier }
      }
      if (name === 'snapshot:threadHistory' || name === 'snapshot:historyBefore') {
        const page = pageBefore(fake.threadHistory, args.before)
        return {
          events: page.rows,
          earlier: page.earlier,
          next: page.earlier ? page.rows[0].id : null,
        }
      }
      // the workspace's root part (convex/workspace.ts) and the reads the
      // seed asks as Nora
      return {
        'workspace:root': {
          auth_user_id: 'nora-login',
          myProfileIds: ['nora'],
          orgs: [{ id: 'org' }],
          // the caller's own rows, which the root carries
          // (convex/lib/workspaceParts.ts readRoot)
          profiles: [],
          teamMembers: [],
          teams: [],
          create: 'now',
        },
        'billing:usageFigures': { period_kind: 'paid', period_key: fake.period },
        // no label the run looks up by id is there yet
        'labels:byIds': { rows: [] },
      }[name]
    }
    async mutation(ref, fields) {
      const name = getFunctionName(ref)
      fake.calls.push([name, fields, this.login])
      if (
        (name === 'projects:create' || name === 'issues:create') &&
        fake.usedRows.some((row) => row.row_id === fields.id)
      )
        throw Object.assign(new Error('taken'), { data: { message: 'this id is already taken' } })
      // a removed profile's id stays taken while its usage or its removal
      // names it (convex/profiles.ts create)
      if (
        name === 'profiles:create' &&
        [...fake.usage, ...fake.removals].some((row) => row.profile_id === fields.id)
      )
        throw Object.assign(new Error('taken'), {
          data: { message: 'a profile with this id already exists' },
        })
      if (name === 'issues:archive') {
        const task = fake.issues.find((issue) => issue.id === fields.id)
        if (task) task.archived_at = '2026-10-29T00:00:00.000Z'
      }
      if (name === 'files:uploadUrl')
        return `http://127.0.0.1:3214/api/storage/upload?token=${fields.issue_id}`
      if (name === 'files:avatarUploadUrl')
        return `http://127.0.0.1:3214/api/storage/upload?token=${fields.profile_id}`
      if (name === 'files:attach') return { attachment: { id: fields.id } }
      if (name !== 'comments:create') return
      if (fake.rateRefusals > 0) {
        fake.rateRefusals--
        throw Object.assign(new Error('rate'), {
          data: {
            message:
              'too many comments on this task, at most 60 in any 60 seconds from one person or agent. Try again in 0 seconds.',
          },
        })
      }
      if (fake.comments.has(fields.id))
        throw Object.assign(new Error('taken'), {
          data: { message: 'a comment with this id already exists' },
        })
      fake.comments.add(fields.id)
    }
  },
}))

const local = ['--local', '--deployment', 'local-scale-3214', '--url', 'http://127.0.0.1:3214']
const env = { QIVO_FIXTURE_LOCAL: 'true', QIVO_LOCAL_ADMIN_KEY: 'local-admin-key-1111' }

describe('board-scale-seed', () => {
  it('takes a local target and a task count', () => {
    expect(parseSeedArgs([...local, '--tasks', '500'])).toMatchObject({
      target: 'local',
      deployment: 'local-scale-3214',
      tasks: 500,
    })
    expect(parseSeedArgs(local).tasks).toBe(10_000)
  })

  it('takes an inbox count up to the task count', () => {
    expect(parseSeedArgs([...local, '--tasks', '1300', '--inbox', '600']).inbox).toBe(600)
    expect(parseSeedArgs(local).inbox).toBe(0)
    expect(() => parseSeedArgs([...local, '--tasks', '100', '--inbox', '101'])).toThrow(/--inbox/)
    expect(() => parseSeedArgs([...local, '--inbox', '-1'])).toThrow(/--inbox/)
    expect(() => parseSeedArgs([...local, '--inbox', '2.5'])).toThrow(/--inbox/)
    // no tasks hold no inbox items
    expect(parseSeedArgs([...local, '--tasks', '0']).inbox).toBe(0)
    expect(() => parseSeedArgs([...local, '--tasks', '0', '--inbox', '1'])).toThrow(/--inbox/)
  })

  it('takes a label count from 0 to 500, with or without tasks', () => {
    expect(parseSeedArgs(local).labels).toBe(0)
    expect(parseSeedArgs([...local, '--tasks', '0', '--labels', '60']).labels).toBe(60)
    expect(parseSeedArgs([...local, '--labels', '500']).labels).toBe(500)
    for (const labels of ['-1', '2.5', '501', 'many'])
      expect(() => parseSeedArgs([...local, '--labels', labels])).toThrow(
        '--labels takes a whole number from 0 to 500.',
      )
    expect(() => parseSeedArgs([...local, '--labels'])).toThrow('--labels needs a value.')
  })

  it('plans labels with ordinary names on a few tasks each, and only what a run left missing', () => {
    expect([0, 1, 9, 10, 59].map(seededLabelName)).toEqual([
      'Field test 01',
      'Supplier review 01',
      'Release notes 01',
      'Field test 02',
      'Release notes 06',
    ])
    const tasks = ['t1', 't2', 't3', 't4', 't5']
    const first = planLabels({ org: 'o', count: 8, present: [], tasks, on: new Map() })
    expect(first.create).toHaveLength(8)
    expect(new Set(first.create.map((c) => c.id)).size).toBe(8)
    expect(first.create[0]).toMatchObject({ org_id: 'o', name: 'Field test 01' })
    expect(first.create.every((c) => /^#[0-9A-F]{6}$/.test(c.color))).toBe(true)
    // label n goes on n % 4 tasks, so the counts differ and some are 0
    const onEach = first.create.map((c) => first.toggle.filter((t) => t.label_id === c.id).length)
    expect(onEach).toEqual([0, 1, 2, 3, 0, 1, 2, 3])
    expect(first.toggle.every((t) => t.on === true && tasks.includes(t.issue_id))).toBe(true)
    // a second run makes and puts on nothing new; a name held in any case
    // counts as made, and its own id is used
    const held = first.create.map((c, n) => ({ id: n === 1 ? 'mine' : c.id, name: c.name }))
    held[1].name = 'SUPPLIER REVIEW 01'
    const on = new Map()
    for (const t of first.toggle) on.set(t.issue_id, [...(on.get(t.issue_id) ?? []), t.label_id])
    const again = planLabels({ org: 'o', count: 8, present: held, tasks, on })
    expect(again.create).toEqual([])
    expect(again.toggle).toEqual([
      {
        org_id: 'o',
        issue_id: first.toggle.find((t) => t.label_id === first.create[1].id).issue_id,
        label_id: 'mine',
        on: true,
      },
    ])
    // a task at the label cap takes no more
    const full = new Map([['t1', Array.from({ length: LIMITS.labels.max }, (_, i) => `x${i}`)]])
    const capped = planLabels({ org: 'o', count: 8, present: [], tasks: ['t1'], on: full })
    expect(capped.toggle).toEqual([])
    // no task: labels only
    expect(
      planLabels({ org: 'o', count: 3, present: [], tasks: [], on: new Map() }).toggle,
    ).toEqual([])
  })

  it('keeps a seeded label a person renamed and adds only the labels after it', () => {
    const tasks = ['t1', 't2', 't3', 't4', 't5']
    const first = planLabels({ org: 'o', count: 4, present: [], tasks, on: new Map() })
    const on = new Map()
    for (const t of first.toggle) on.set(t.issue_id, [...(on.get(t.issue_id) ?? []), t.label_id])
    // a person renames "Bench rig 01", seeded label 2, then a run asks for 8
    const renamed = first.create[2].id
    const present = first.create.map((c) => ({
      id: c.id,
      name: c.id === renamed ? 'Bench trials' : c.name,
    }))
    const again = planLabels({ org: 'o', count: 8, present, tasks, on })
    expect(again.create.map((c) => c.name)).toEqual([4, 5, 6, 7].map(seededLabelName))
    expect(again.create.map((c) => c.id)).not.toContain(renamed)
    // its tasks carry it already, so nothing goes on them again
    expect(again.toggle.filter((t) => t.label_id === renamed)).toEqual([])
  })

  it('takes an archived count up to the task count', () => {
    expect(parseSeedArgs([...local, '--tasks', '400', '--archived', '160']).archived).toBe(160)
    expect(parseSeedArgs([...local, '--tasks', '400', '--archived', '400']).archived).toBe(400)
    expect(parseSeedArgs(local).archived).toBe(0)
    for (const archived of ['-1', '2.5', '401', 'many'])
      expect(() => parseSeedArgs([...local, '--tasks', '400', '--archived', archived])).toThrow(
        '--archived takes a whole number from 0 up to the --tasks count.',
      )
    // no tasks hold none to archive
    expect(parseSeedArgs([...local, '--tasks', '0']).archived).toBe(0)
    expect(() => parseSeedArgs([...local, '--tasks', '0', '--archived', '1'])).toThrow(/--archived/)
  })

  it('refuses anything but a disposable local backend before it connects', async () => {
    expect(() => parseSeedArgs(['--url', 'http://127.0.0.1:3214'])).toThrow(/--local backend only/)
    expect(() => parseSeedArgs([...local, '--tasks', '-1'])).toThrow(/--tasks/)
    expect(() => parseSeedArgs([...local, '--tasks', '30001'])).toThrow(/0 to 30000/)
    expect(parseSeedArgs([...local, '--tasks', '0']).tasks).toBe(0)
    // credentials call the backend's own site origin, on loopback only
    expect(() => parseSeedArgs([...local, '--credentials', '5'])).toThrow(/--api-url/)
    expect(() =>
      parseSeedArgs([...local, '--credentials', '5', '--api-url', 'https://x.convex.site']),
    ).toThrow(/--api-url/)
    expect(() =>
      parseSeedArgs([...local, '--credentials', '501', '--api-url', 'http://127.0.0.1:3215']),
    ).toThrow(/0 to 500/)
    expect(parseSeedArgs([...local, '--tasks', '30000']).tasks).toBe(30_000)
    const refused = (args, extra = {}) =>
      runBoardScaleSeed(args, { env: { ...env, ...extra }, log: () => {} })
    await expect(
      refused(['--local', '--deployment', 'local-scale-3214', '--url', 'https://x.convex.cloud']),
    ).rejects.toThrow(/loopback/)
    await expect(refused(local, { QIVO_ENVIRONMENT: 'production' })).rejects.toThrow(/refuses/)
    await expect(refused(local, { CONVEX_DEPLOY_KEY: 'prod:qva_1111111111' })).rejects.toThrow(
      /CONVEX_DEPLOY_KEY/,
    )
    await expect(refused(local, { QIVO_FIXTURE_LOCAL: '' })).rejects.toThrow(/QIVO_FIXTURE_LOCAL/)
  })

  it('mixes statuses, owners, due dates, pauses and long titles the server accepts', () => {
    const tasks = Array.from({ length: 1000 }, (_, n) => seededTask(n, 'org', 'project', 'owner'))
    expect(new Set(tasks.map((task) => task.status)).size).toBe(5)
    expect(tasks.filter((task) => task.assignee_id === null)).toHaveLength(91)
    expect(tasks.filter((task) => task.due_date).length).toBe(143)
    expect(tasks.some((task) => task.due_date && task.due_date < new Date().toISOString())).toBe(
      true,
    )
    expect(
      tasks.filter((task) => task.paused).every((t) => !['backlog', 'done'].includes(t.status)),
    ).toBe(true)
    expect(Math.max(...tasks.map((task) => task.title.length))).toBeLessThanOrEqual(
      LIMITS.title.max,
    )
    expect(Math.max(...tasks.map((task) => task.title.length))).toBeGreaterThan(
      LIMITS.title.max - 20,
    )
    // titles read like Northstar's: words, no numbers, about 40 characters
    const short = tasks.filter((_, n) => n % 13).map((task) => task.title.length)
    const median = short.sort((a, b) => a - b)[short.length >> 1]
    expect(median).toBeGreaterThan(30)
    expect(median).toBeLessThan(55)
    expect(tasks.some((task) => /\d/.test(task.title))).toBe(false)
    expect(new Set(tasks.map((task) => task.title)).size).toBeGreaterThan(300)
    expect(tasks[41].description).toBe('Seeded by board-scale-seed as task 42.')
  })

  it('plans only the tasks still missing, family by family', () => {
    const fresh = planSeed(60, new Map())
    expect(fresh.added).toBe(60)
    // a family every 25th task: its first task, a parent and three more
    expect(fresh.list.filter((job) => job.family).map((job) => job.first)).toEqual([0, 25, 50])
    const done = (numbers, parent = 'parent') =>
      new Map(
        numbers.map((n) => [n, { task: { id: `task${n}` }, parent: n % 25 > 3 ? null : parent }]),
      )
    // a re-run finds 0 to 9 and 30 to 59, and adds 10 to 29 without repeats
    const present = done([...Array(10).keys(), ...Array.from({ length: 30 }, (_, i) => i + 30)])
    const resumed = planSeed(60, present)
    expect(resumed.list.map((job) => job.first)).toEqual([
      ...Array.from({ length: 15 }, (_, i) => i + 10),
      25,
      29,
    ])
    expect(resumed.added).toBe(20)
    expect(planSeed(60, done([...Array(60).keys()])).added).toBe(0)
  })

  it('finishes a family a stopped run left partial, under the parent it made', () => {
    // the first task and its parent, then one of three subtasks
    const partial = planSeed(
      30,
      new Map([
        ...doneUpTo(25),
        [25, { task: { id: 'h' }, parent: 'p' }],
        [26, { task: {}, parent: 'p' }],
      ]),
    )
    expect(partial.list).toEqual([
      {
        first: 25,
        family: true,
        head: false,
        existing: { id: 'h' },
        parent: 'p',
        missing: [2, 3],
        attach: [],
      },
      { first: 29, family: false },
    ])
    expect(partial.added).toBe(3)
    // the first task alone: its parent and every subtask are still to make
    const headOnly = planSeed(
      30,
      new Map([...doneUpTo(25), [25, { task: { id: 'h' }, parent: null }]]),
    )
    expect(headOnly.list[0]).toEqual({
      first: 25,
      family: true,
      head: false,
      existing: { id: 'h' },
      parent: null,
      missing: [1, 2, 3],
      attach: [],
    })
    expect(headOnly.added).toBe(4)
  })

  it('attaches the tasks a smaller --tasks seeded on their own when the family grows', () => {
    // --tasks 27 seeds 25 and 26 on their own; --tasks 30 makes them a family
    const grown = planSeed(
      30,
      new Map([
        ...doneUpTo(25),
        [25, { task: { id: 'h' }, parent: null }],
        [26, { task: { id: 's' }, parent: null }],
      ]),
    )
    expect(grown.list).toEqual([
      {
        first: 25,
        family: true,
        head: false,
        existing: { id: 'h' },
        parent: null,
        missing: [2, 3],
        attach: [{ id: 's' }],
      },
      { first: 29, family: false },
    ])
    // once attached, the family is complete
    const after = planSeed(
      30,
      new Map([
        ...doneUpTo(25),
        ...[25, 26, 27, 28, 29].map((n) => [
          n,
          { task: { id: `t${n}` }, parent: n === 29 ? null : 'p' },
        ]),
      ]),
    )
    expect(after.list).toEqual([])
  })

  it('reads the seeded tasks from their marks and old titles, not parents or other tasks', () => {
    const found = seededTasks([
      { title: 'Tune the beta checklist', description: 'Seeded by board-scale-seed as task 12.' },
      { title: 'Board scale ship task 31', parent_id: 'p' },
      { title: 'Board scale parent 26' },
      { title: 'Coordinate sensor readings' },
      { title: 'Order the pilot batch', description: 'Not seeded as task 3.' },
    ])
    expect([...found.keys()].sort((a, b) => a - b)).toEqual([11, 30])
    expect(found.get(30)?.parent).toBe('p')
    expect(found.get(11)?.parent).toBe(null)
  })
})

/** The seeded tasks before `n`, families complete: a family's first task
    and its three subtasks under one parent. */
function doneUpTo(n) {
  return Array.from({ length: n }, (_, i) => [
    i,
    { task: { id: `t${i}` }, parent: i % 25 > 3 ? null : 'p0' },
  ])
}

describe('archiving seeded tasks', () => {
  it('archives the first seeded tasks that are not parents, only those still active', () => {
    const seeded = new Map(
      [0, 1, 2, 3, 4, 5].map((n) => [
        n,
        { task: { id: `t${n}`, ...(n === 1 ? { archived_at: 'x' } : {}) }, parent: null },
      ]),
    )
    // t2 has subtasks, so t0, t1, t3 and t4 are the first four
    expect(planArchive(4, seeded, new Set(['t2']))).toEqual(['t0', 't3', 't4'])
    expect(planArchive(0, seeded, new Set())).toEqual([])
    // more than there are archives what there is
    expect(planArchive(10, seeded, new Set())).toEqual(['t0', 't2', 't3', 't4', 't5'])
  })

  it('takes one sub-project by key or name', () => {
    expect(parseSeedArgs([...local, '--sub-project', 'FW']).subProject).toBe('FW')
    expect(parseSeedArgs(local).subProject).toBeNull()
    expect(() => parseSeedArgs([...local, '--sub-project'])).toThrow('--sub-project needs a value.')
  })

  it('puts the tasks it adds into the one sub-project named, and refuses one Northstar lacks', async () => {
    fake.projects = [
      { id: 'sub', org_id: 'org', type: 'project', key: 'FW', name: 'Firmware' },
      { id: 'other', org_id: 'org', type: 'project', key: 'PCB', name: 'Boards' },
      { id: 'gone', org_id: 'org', type: 'project', key: 'OLD', name: 'Old', archived_at: 'x' },
    ]
    fake.issues = []
    fake.archived = []
    try {
      fake.calls = []
      await runBoardScaleSeed([...local, '--tasks', '30', '--sub-project', 'Boards'], {
        env,
        log: () => {},
      })
      const creates = fake.calls.filter(([name]) => name === 'issues:create')
      expect(creates.length).toBeGreaterThan(20)
      expect(new Set(creates.map(([, fields]) => fields.project_id))).toEqual(new Set(['other']))
      // without it, the same run spreads them over both live ones
      fake.calls = []
      await runBoardScaleSeed([...local, '--tasks', '30'], { env, log: () => {} })
      const spread = fake.calls.filter(([name]) => name === 'issues:create')
      expect(new Set(spread.map(([, fields]) => fields.project_id))).toEqual(
        new Set(['sub', 'other']),
      )
      fake.calls = []
      await expect(
        runBoardScaleSeed([...local, '--tasks', '8', '--sub-project', 'OLD'], {
          env,
          log: () => {},
        }),
      ).rejects.toThrow(/names no live sub-project of Northstar; it has FW \(Firmware\), PCB/)
      expect(fake.calls.filter(([name]) => name === 'issues:create')).toEqual([])
    } finally {
      fake.projects = null
    }
  })

  it('archives as it seeds, and a rerun archives and seeds nothing again', async () => {
    const seeded = (n, more = {}) => ({
      ...seededTask(n, 'org', 'sub', 'owner'),
      id: `task${n}`,
      parent_id: null,
      ...more,
    })
    const done = '2026-10-01T00:00:00.000Z'
    // tasks 0 to 1 of an earlier run, the first archived since
    fake.issues = [seeded(1)]
    fake.archived = [seeded(0, { archived_at: done })]
    fake.calls = []
    await runBoardScaleSeed([...local, '--tasks', '3', '--archived', '2'], { env, log: () => {} })
    // the archived task counts as seeded, so only task 2 is new
    const [made, ...rest] = fake.calls
    expect(made[0]).toBe('issues:create')
    expect(made[1].description).toBe('Seeded by board-scale-seed as task 3.')
    expect(rest).toEqual([['issues:archive', { id: 'task1', org_id: 'org' }, 'nora-login']])
    // once that is archived too, a rerun has nothing left to do
    fake.archived.push({ ...fake.issues[0], archived_at: done })
    fake.issues = [{ ...made[1], parent_id: null }]
    fake.calls = []
    await runBoardScaleSeed([...local, '--tasks', '3', '--archived', '2'], { env, log: () => {} })
    expect(fake.calls).toEqual([])
    // a larger count archives the next one, the task the first run made
    await runBoardScaleSeed([...local, '--tasks', '3', '--archived', '3'], { env, log: () => {} })
    expect(fake.calls).toEqual([
      ['issues:archive', { id: made[1].id, org_id: 'org' }, 'nora-login'],
    ])
    fake.issues = []
    fake.archived = []
  })

  it('archives the first seeded tasks of families as it seeds them, after every create', async () => {
    fake.issues = []
    fake.archived = []
    fake.calls = []
    await runBoardScaleSeed([...local, '--tasks', '30', '--archived', '6'], { env, log: () => {} })
    const creates = fake.calls.filter(([name]) => name === 'issues:create')
    expect(creates).toHaveLength(30)
    const idOf = new Map(creates.map(([, fields]) => [fields.description, fields.id]))
    const archives = fake.calls.filter(([name]) => name === 'issues:archive')
    // tasks 1 to 4 are a family under a parent the seed made, which is no seeded task
    expect(archives).toEqual(
      [1, 2, 3, 4, 5, 6].map((n) => [
        'issues:archive',
        { id: idOf.get(`Seeded by board-scale-seed as task ${n}.`), org_id: 'org' },
        'nora-login',
      ]),
    )
    const parents = fake.calls.filter(([name]) => name === 'issues:createParent')
    expect(parents.map(([, fields]) => fields.parent_id)).toHaveLength(2)
    for (const [, fields] of parents)
      expect(archives.map(([, a]) => a.id)).not.toContain(fields.parent_id)
    // every archive comes after the last create
    const lastCreate = fake.calls.findLastIndex(([name]) => name.startsWith('issues:create'))
    expect(fake.calls.findIndex(([name]) => name === 'issues:archive')).toBeGreaterThan(lastCreate)
  })

  it('reads an archived seeded task by its description row once its task row holds no text', async () => {
    const seeded = (n) => ({
      ...seededTask(n, 'org', 'sub', 'owner'),
      id: `task${n}`,
      parent_id: null,
    })
    // task 1 archived, its text only in its description row, as release 3 stores it
    const { description, ...bare } = seeded(1)
    fake.issues = [seeded(0)]
    fake.archived = [{ ...bare, archived_at: '2026-10-01T00:00:00.000Z' }]
    fake.texts = [{ issue_id: 'task1', org_id: 'org', description }]
    fake.calls = []
    await runBoardScaleSeed([...local, '--tasks', '3'], { env, log: () => {} })
    // only task 2 is new; another organization's seed marks count for nothing
    expect(fake.calls.map(([name, fields]) => [name, fields.description])).toEqual([
      ['issues:create', 'Seeded by board-scale-seed as task 3.'],
    ])
    fake.issues = []
    fake.archived = []
    fake.texts = []
  })

  it('leaves an archived subtask in its family on a rerun', async () => {
    // a whole family, 0 to 3 under parent0, with subtask 2 archived
    const member = (n) => ({
      ...seededTask(n, 'org', 'sub', 'owner'),
      id: `task${n}`,
      parent_id: 'parent0',
    })
    fake.issues = [member(0), member(1), member(3)]
    fake.archived = [{ ...member(2), archived_at: '2026-10-01T00:00:00.000Z' }]
    fake.calls = []
    await runBoardScaleSeed([...local, '--tasks', '4'], { env, log: () => {} })
    expect(fake.calls).toEqual([])
    fake.issues = []
    fake.archived = []
  })

  it('makes credentials, then tasks, then archives, then posts inbox comments, each as its login', async () => {
    const ana = {
      id: 'ana',
      name: 'Ana',
      auth_user_id: 'ana-login',
      org_id: 'org',
      kind: 'person',
      active: true,
      org_role: 'user',
    }
    fake.people = [ana]
    // tasks 0 and 1 are Ana's; the run adds task 2
    fake.issues = [0, 1].map((n) => ({
      ...seededTask(n, 'org', 'sub', 'ana'),
      id: `task${n}`,
      parent_id: null,
    }))
    fake.comments = new Set()
    fake.calls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, headers: new Headers() })),
    )
    try {
      await runBoardScaleSeed(
        [
          ...local,
          '--tasks',
          '3',
          '--archived',
          '1',
          '--inbox',
          '1',
          '--credentials',
          '1',
          '--api-url',
          'http://127.0.0.1:3215',
        ],
        { env, log: () => {} },
      )
    } finally {
      vi.unstubAllGlobals()
    }
    // the comment skips the task the run archived, so it arrives unread
    expect(fake.calls.map(([name, fields, as]) => [name, fields.issue_id ?? null, as])).toEqual([
      ['tokens:createMcpToken', null, 'ana-login'],
      ['issues:create', null, 'nora-login'],
      ['issues:archive', null, 'nora-login'],
      ['comments:create', 'task1', 'ana-login'],
    ])
    expect(fake.calls[2][1]).toEqual({ id: 'task0', org_id: 'org' })
    fake.people = []
    fake.issues = []
  })
})

describe('a rerun of board-scale-seed', () => {
  it('finds the active tasks it seeded by their description rows, so it adds none and archives and posts on them', async () => {
    fake.people = [
      { id: 'ana', name: 'Ana', auth_user_id: 'ana-login', org_id: 'org', org_role: 'user' },
    ]
    // tasks 0 and 1 of an earlier run, their text only in their description
    // rows, as the server stores every task's
    const tasks = [0, 1].map((n) => ({
      ...seededTask(n, 'org', 'sub', 'ana'),
      id: `task${n}`,
      parent_id: null,
    }))
    fake.issues = tasks.map(({ description: _, ...row }) => row)
    fake.texts = tasks.map(({ id, description }) => ({ issue_id: id, org_id: 'org', description }))
    fake.comments = new Set()
    fake.calls = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '2', '--archived', '1', '--inbox', '1'], {
        env,
        log: () => {},
      })
    } finally {
      fake.people = []
      fake.issues = []
      fake.texts = []
    }
    expect(
      fake.calls.map(([name, fields, as]) => [name, fields.issue_id ?? fields.id, as]),
    ).toEqual([
      ['issues:archive', 'task0', 'nora-login'],
      ['comments:create', 'task1', 'ana-login'],
    ])
  })

  it('finishes a partial family under the parent it made, with the existing task', async () => {
    // tasks 0 to 29 are all there but family 25: its first task alone
    const seeded = (n, more = {}) => ({
      ...seededTask(n, 'org', 'sub', 'owner'),
      id: `task${n}`,
      parent_id: n === 0 ? 'parent0' : null,
      ...more,
    })
    fake.issues = Array.from({ length: 30 }, (_, n) => seeded(n)).filter((_, n) => n < 26 || n > 28)
    // Family 0's subtasks name their parent
    for (const task of fake.issues)
      if (/as task [234]\./.test(task.description)) task.parent_id = 'parent0'
    fake.calls = []
    await runBoardScaleSeed([...local, '--tasks', '30'], { env, log: () => {} })
    const [parent, ...rest] = fake.calls
    expect(parent[0]).toBe('issues:createParent')
    expect(parent[1]).toMatchObject({ id: 'task25', org_id: 'org' })
    expect(rest.map(([name, fields]) => [name, fields.description, fields.parent_id])).toEqual([
      ['issues:create', 'Seeded by board-scale-seed as task 27.', parent[1].parent_id],
      ['issues:create', 'Seeded by board-scale-seed as task 28.', parent[1].parent_id],
      ['issues:create', 'Seeded by board-scale-seed as task 29.', parent[1].parent_id],
    ])
    for (const [, fields] of rest) expect(fields.project_id).toBe('sub')
  })

  it('moves a task seeded on its own into the family it joins, then attaches it', async () => {
    // a run with --tasks 27 left 25 and 26 on their own, 26 in another project
    fake.issues = Array.from({ length: 27 }, (_, n) => ({
      ...seededTask(n, 'org', n === 26 ? 'other' : 'sub', 'owner'),
      id: `task${n}`,
      parent_id: n % 25 === 0 && n < 25 ? 'parent0' : null,
    }))
    for (const task of fake.issues)
      if (/as task [234]\./.test(task.description)) task.parent_id = 'parent0'
    fake.calls = []
    await runBoardScaleSeed([...local, '--tasks', '30'], { env, log: () => {} })
    const parent = fake.calls[0][1].parent_id
    expect(fake.calls.map(([name, fields]) => [name, fields.description ?? fields.id])).toEqual([
      ['issues:createParent', 'task25'],
      ['issues:create', 'Seeded by board-scale-seed as task 28.'],
      ['issues:create', 'Seeded by board-scale-seed as task 29.'],
      ['issues:move', 'task26'],
      ['issues:update', 'task26'],
      ['issues:create', 'Seeded by board-scale-seed as task 30.'],
    ])
    expect(fake.calls[3][1]).toEqual({
      id: 'task26',
      org_id: 'org',
      project_id: 'sub',
      detach_parent: true,
    })
    expect(fake.calls[4][1]).toEqual({ id: 'task26', org_id: 'org', patch: { parent_id: parent } })
  })
})

describe('board-scale-seed --inbox', () => {
  const sub = (n, more = {}) => ({
    ...seededTask(n, 'org', 'sub', n % 2 ? 'ana' : 'bo'),
    id: `task${n}`,
    parent_id: null,
    ...more,
  })
  const people = [
    { id: 'ana', name: 'Ana', auth_user_id: 'ana-login', org_id: 'org', org_role: 'user' },
    { id: 'bo', name: 'Bo', auth_user_id: 'bo-login', org_id: 'org', org_role: 'admin' },
    // an agent has no login, and a viewer cannot comment
    { id: 'relay', name: 'Relay', org_id: 'org', org_role: 'user' },
    { id: 'vi', name: 'Vi', auth_user_id: 'vi-login', org_id: 'org', org_role: 'viewer' },
  ]

  it('mentions Nora on the first tasks that are not archived, each as an owner with a login', () => {
    const present = seededTasks([
      sub(2),
      sub(0),
      sub(1, { archived_at: '2026-10-01T00:00:00.000Z' }),
      sub(3),
      { ...sub(4), project_id: 'empty' },
    ])
    const posters = new Map([['sub', people.slice(0, 2)]])
    const plan = planInbox(3, present, posters, { id: 'nora-id', name: 'Nora Lindqvist' })
    expect(plan.map(({ task, poster }) => [task.id, poster.id])).toEqual([
      ['task0', 'ana'],
      ['task2', 'ana'],
      ['task3', 'bo'],
    ])
    for (const { fields, task } of plan) {
      expect(fields).toMatchObject({
        id: inboxCommentId(task.id),
        issue_id: task.id,
        org_id: 'org',
      })
      expect(fields.body).toMatch(/^@\[Nora Lindqvist\]\(user:nora-id\) \S/)
    }
    // the same task always gets the same comment id, a lowercase UUID
    expect(inboxCommentId('task0')).toBe(inboxCommentId('task0'))
    expect(inboxCommentId('task0')).not.toBe(inboxCommentId('task1'))
    expect(inboxCommentId('task0')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
  })

  it('posts as the owners, never Nora, a viewer or an agent, and a rerun adds only what is missing', async () => {
    fake.people = people
    fake.issues = Array.from({ length: 6 }, (_, n) =>
      sub(n, { assignee_id: ['ana', 'bo', 'relay', 'vi', 'nora', 'ana'][n] }),
    )
    fake.comments = new Set()
    fake.calls = []
    const lines = []
    await runBoardScaleSeed([...local, '--tasks', '6', '--inbox', '4'], {
      env,
      log: (line) => lines.push(line),
    })
    const comments = () => fake.calls.filter(([name]) => name === 'comments:create')
    expect(comments().map(([, fields, login]) => [fields.issue_id, login])).toEqual([
      ['task0', 'ana-login'],
      ['task1', 'bo-login'],
      ['task2', 'ana-login'],
      ['task3', 'bo-login'],
    ])
    expect(lines.at(-1)).toBe('Done: 4 inbox comments posted for Nora, 0 there before.')
    // a larger count posts on the next tasks only
    fake.calls = []
    await runBoardScaleSeed([...local, '--tasks', '6', '--inbox', '6'], {
      env,
      log: (line) => lines.push(line),
    })
    expect(comments().map(([, fields]) => fields.issue_id)).toEqual([
      'task0',
      'task1',
      'task2',
      'task3',
      'task4',
      'task5',
    ])
    expect(fake.comments.size).toBe(6)
    expect(lines.at(-1)).toBe('Done: 2 inbox comments posted for Nora, 4 there before.')
    fake.people = []
  })
})

describe('board-scale-seed credentials', () => {
  // a person with a login and an agent beside Nora
  beforeEach(() => {
    fake.people = [
      { auth_user_id: 'leo-login', id: 'leo', org_id: 'org', kind: 'person', active: true },
      { id: 'atlas', org_id: 'org', kind: 'agent', active: true },
    ]
  })
  afterEach(() => {
    fake.people = []
  })

  it('adds tokens as their owners and agent keys as Nora, each with its calls, and only the missing ones again', async () => {
    fake.calls = []
    fake.issues = []
    // number 1 made its two calls in an earlier run
    fake.tokens = [{ id: 'made', name: 'Raycast (scale 1)', profile_id: 'leo' }]
    fake.usage = [{ org_id: 'org', credential_id: 'mcp_tokens:made', calls: 2 }]
    const fetched = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        fetched.push([url, init.headers.Authorization.slice(0, 4)])
        return { ok: true, status: 200, headers: new Headers() }
      }),
    )
    await runBoardScaleSeed(
      [...local, '--tasks', '0', '--credentials', '4', '--api-url', 'http://127.0.0.1:3215'],
      { env, log: () => {} },
    )
    vi.unstubAllGlobals()
    // number 1 is there already; 2 and 3 are tokens, 4 an agent key
    expect(fake.calls.map(([name, fields, as]) => [name, fields.name, as])).toEqual([
      ['tokens:createMcpToken', 'Zed (scale 2)', 'nora-login'],
      ['tokens:createMcpToken', 'Sheets sync (scale 3)', 'leo-login'],
      ['tokens:createAgentKey', 'Nightly build (scale 4)', 'nora-login'],
    ])
    expect(fake.calls[0][1]).toMatchObject({ profile_id: 'nora', access: 'read' })
    expect(fake.calls[0][1].token_prefix).toMatch(/^qvt_[0-9a-f]{7}$/)
    expect(fake.calls[2][1]).toMatchObject({ org_id: 'org', agent_id: 'atlas' })
    expect(fake.calls[2][1].key_prefix).toMatch(/^qva_[0-9a-f]{3}\.\.\.[0-9a-f]{5}$/)
    // 1 + n % 4 calls each, with the new secrets, on the site origin
    expect(fetched.map(([, scheme]) => scheme)).toEqual([
      ...Array(3).fill('Bear'),
      ...Array(4).fill('Bear'),
      'Bear',
    ])
    expect(new Set(fetched.map(([url]) => url))).toEqual(new Set(['http://127.0.0.1:3215/v1/me']))
  })

  /* Runs the credentials seed for `count` numbers against the fake backend,
     and answers the URLs it called. */
  async function seedCalls(count) {
    fake.calls = []
    const fetched = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        fetched.push(url)
        return { ok: true, status: 200, headers: new Headers() }
      }),
    )
    try {
      await runBoardScaleSeed(
        [
          ...local,
          '--tasks',
          '0',
          '--credentials',
          String(count),
          '--api-url',
          'http://127.0.0.1:3215',
        ],
        { env, log: () => {} },
      )
    } finally {
      vi.unstubAllGlobals()
    }
    return fetched
  }

  it('gives a number a stopped run left short a new credential under its next try, and leaves the short one', async () => {
    // number 2 was saved but made one of its three calls; number 3 has made
    // none in two tries
    fake.tokens = [
      { id: 'short', name: 'Zed (scale 2)', profile_id: 'nora' },
      { id: 'bare', name: 'Sheets sync (scale 3)', profile_id: 'leo' },
      { id: 'bare-again', name: 'Sheets sync (scale 3, try 2)', profile_id: 'leo' },
    ]
    fake.usage = [
      { org_id: 'org', credential_id: 'mcp_tokens:short', calls: 1 },
      // another organization's calls of the same id count for nothing here
      { org_id: 'elsewhere', credential_id: 'mcp_tokens:bare', calls: 9 },
    ]
    const fetched = await seedCalls(3)
    // nothing is deleted or changed, only made
    expect(fake.calls.map(([name]) => name)).toEqual([
      'tokens:createMcpToken',
      'tokens:createMcpToken',
      'tokens:createMcpToken',
    ])
    expect(fake.calls.map(([, f, as]) => [f.name, as])).toEqual([
      ['Raycast (scale 1)', 'leo-login'],
      ['Zed (scale 2, try 2)', 'nora-login'],
      ['Sheets sync (scale 3, try 3)', 'leo-login'],
    ])
    // every new credential makes all its calls: 2, 3 and 4
    expect(fetched).toHaveLength(9)
    // a later run finds them made
    fake.tokens.push(
      ...fake.calls.map(([, f]) => ({ id: f.id, name: f.name, profile_id: f.profile_id })),
    )
    fake.usage.push(
      ...fake.calls.map(([, f], i) => ({
        org_id: 'org',
        credential_id: `mcp_tokens:${f.id}`,
        calls: [2, 3, 4][i],
      })),
    )
    expect(await seedCalls(3)).toEqual([])
    expect(fake.calls).toEqual([])
    fake.tokens = []
    fake.usage = []
  })

  it('leaves a token and an agent key a person named like the seed’s alone', async () => {
    // made by hand in the app, with no calls
    fake.tokens = [{ id: 'by-hand', name: 'Cursor (scale 1)', profile_id: 'nora' }]
    fake.keys = [{ id: 'key-by-hand', name: 'Nightly build (scale 4)', profile_id: 'atlas' }]
    await seedCalls(4)
    expect(fake.calls.map(([name]) => name)).not.toContain('tokens:deleteMcpToken')
    expect(fake.calls.map(([name]) => name)).not.toContain('tokens:deleteAgentKey')
    // no call names them; their numbers get credentials of their own
    for (const [, fields] of fake.calls) {
      expect(fields.id).not.toBe('by-hand')
      expect(fields.id).not.toBe('key-by-hand')
    }
    expect(fake.calls.map(([name, f]) => [name, f.name])).toEqual([
      ['tokens:createMcpToken', 'Raycast (scale 1, try 2)'],
      ['tokens:createMcpToken', 'Zed (scale 2)'],
      ['tokens:createMcpToken', 'Sheets sync (scale 3)'],
      ['tokens:createAgentKey', 'Nightly build (scale 4, try 2)'],
    ])
    fake.tokens = []
    fake.keys = []
  })
})

describe('board-scale-seed --relations', () => {
  const KEYS = [
    'ELEC',
    'FW',
    'MECH',
    'TEST',
    'MFG',
    'UX',
    'WEB',
    'API',
    'REL',
    'CUST',
    'BRAND',
    'CS',
  ]
  const projects = new Map(KEYS.map((key) => [key, `project-${key}`]))
  const people = new Map(
    ['nora', 'leo', 'aisha', 'emil', 'daniel', 'sofia', 'ben'].map((key) => [key, `person-${key}`]),
  )
  const nothing = () => ({ projects: new Set(), tasks: new Set(), links: new Set() })
  const plan = (present = nothing()) => planRelations({ org: 'org', projects, people, present })
  const count = (list, key) => {
    const out = {}
    for (const item of list) out[item[key]] = (out[item[key]] ?? 0) + 1
    return out
  }

  it('takes --relations without a value', () => {
    expect(parseSeedArgs(local).relations).toBe(false)
    expect(parseSeedArgs([...local, '--tasks', '0', '--relations'])).toMatchObject({
      tasks: 0,
      relations: true,
    })
    expect(() => parseSeedArgs([...local, '--relation'])).toThrow('Unknown option --relation.')
  })

  it('plans a Firmware task at both caps, with every status, owner and relation kind', () => {
    const all = plan()
    const family = relationId('family')
    expect(all.projects.map((p) => [p.key, p.type, p.lead_id, p.org_id])).toEqual([
      ['PART', 'meta', 'person-nora', 'org'],
      ['PFLD', 'project', 'person-nora', 'org'],
    ])
    expect(all.tasks[0]).toMatchObject({
      id: family,
      project_id: 'project-FW',
      title: 'Coordinate the pilot firmware release',
      status: 'progress',
      assignee_id: 'person-aisha',
    })
    const kids = all.tasks.filter((t) => t.parent_id === family)
    expect(kids).toHaveLength(LIMITS.subtasks.max)
    expect(new Set(kids.map((t) => t.project_id))).toEqual(new Set(['project-FW']))
    expect(count(kids, 'status')).toEqual({
      backlog: 20,
      todo: 20,
      progress: 20,
      review: 20,
      done: 20,
    })
    expect(Object.values(count(kids, 'assignee_id'))).toEqual([20, 20, 20, 20, 20])
    // a reviewer, never the assignee, owns each subtask In Review
    for (const kid of kids)
      if (kid.status === 'review') expect(kid.reviewer_id).not.toBe(kid.assignee_id)
      else expect(kid.reviewer_id).toBeNull()
    expect(kids.filter((t) => t.remaining_hours !== null)).toHaveLength(34)
    // each subtask's text is at the cap, three bytes a letter, and the
    // task's leaves room for pasted images
    for (const t of kids) {
      expect(t.description).toHaveLength(LIMITS.description.max)
      expect(Buffer.byteLength(t.description)).toBe(3 * LIMITS.description.max)
    }
    expect(all.tasks[0].description).toHaveLength(LIMITS.description.max - 500)
    // one link to each task made for it, in turn Blocks, Blocked by and Relates to
    expect(all.links).toHaveLength(LIMITS.links.max)
    const ends = all.links.map((l) => (l.source_id === family ? l.target_id : l.source_id))
    expect(new Set(ends).size).toBe(LIMITS.links.max)
    expect(all.links.every((l) => l.source_id === family || l.target_id === family)).toBe(true)
    const kinds = all.links.map((l) =>
      l.type === 'relates' ? 'relates' : l.source_id === family ? 'blocks' : 'blocked_by',
    )
    expect(
      count(
        kinds.map((kind) => ({ kind })),
        'kind',
      ),
    ).toEqual({
      blocks: 34,
      blocked_by: 33,
      relates: 33,
    })
    for (const l of all.links.filter((x) => x.type === 'relates'))
      expect(l.source_id < l.target_id).toBe(true)
    const byId = new Map(all.tasks.map((t) => [t.id, t]))
    const places = ends.map((id) => byId.get(id).project_id)
    const sensor = ['ELEC', 'FW', 'MECH', 'TEST', 'MFG'].map((k) => `project-${k}`)
    expect(places.filter((p) => sensor.includes(p))).toHaveLength(70)
    expect(places.filter((p) => p === relationId('sub-project'))).toHaveLength(15)
    expect(
      places.filter((p) => !sensor.includes(p) && p !== relationId('sub-project')),
    ).toHaveLength(15)
    expect(new Set(ends.map((id) => byId.get(id).status)).size).toBe(5)
    // five linked tasks are groups with one subtask each
    const groups = all.tasks.filter((t) => t.parent_id && t.parent_id !== family)
    expect(groups).toHaveLength(5)
    expect(new Set(groups.map((t) => t.parent_id)).size).toBe(5)
    for (const sub of groups) expect(sub.project_id).toBe(byId.get(sub.parent_id).project_id)
    // the partner tasks are named apart, for a search of what reaches others
    const partner = all.tasks.filter((t) => t.project_id === relationId('sub-project'))
    expect(partner.every((t) => t.title.includes('Fjordline'))).toBe(true)
    expect(all.tasks.filter((t) => t.title.includes('Fjordline'))).toEqual(partner)
    // 20 Done subtasks; the open hours count review time for In Review ones
    expect(all.expected).toEqual({
      family,
      subtasks: 100,
      links: 100,
      done: 20,
      total: 100,
      remaining: 133,
    })
    expect(all.tasks).toHaveLength(206)
    expect(new Set(all.tasks.map((t) => t.id)).size).toBe(206)
  })

  it('adds only what a rerun finds missing, with the same ids', () => {
    const first = plan()
    expect(plan().tasks.map((t) => t.id)).toEqual(first.tasks.map((t) => t.id))
    const half = {
      projects: new Set(first.projects.map((p) => p.id)),
      tasks: new Set(first.tasks.slice(0, 103).map((t) => t.id)),
      links: new Set(first.links.slice(0, 40).map((l) => l.id)),
    }
    const rest = plan(half)
    expect(rest.projects).toEqual([])
    expect(rest.tasks.map((t) => t.id)).toEqual(first.tasks.slice(103).map((t) => t.id))
    expect(rest.links.map((l) => l.id)).toEqual(first.links.slice(40).map((l) => l.id))
    // the totals describe the whole family, whatever is missing
    expect(rest.expected).toEqual(first.expected)
    const full = {
      projects: half.projects,
      tasks: new Set(first.tasks.map((t) => t.id)),
      links: new Set(first.links.map((l) => l.id)),
    }
    expect(plan(full)).toMatchObject({ projects: [], tasks: [], links: [] })
  })

  it('writes three-byte text of the length asked', () => {
    expect(threeByteText(0)).toBe('')
    expect(threeByteText(5)).toHaveLength(5)
    expect(Buffer.byteLength(threeByteText(1000))).toBe(3000)
  })

  it('makes the projects, then the tasks, then the links, as Nora', async () => {
    fake.projects = KEYS.map((key) => ({
      id: `project-${key}`,
      key,
      org_id: 'org',
      type: 'project',
    }))
    fake.people = ['leo', 'aisha', 'emil', 'daniel', 'sofia', 'ben'].map((key) => ({
      id: `person-${key}`,
      email: `${key}@demo.qivo.io`,
      auth_user_id: `${key}-login`,
      org_id: 'org',
      kind: 'person',
      active: true,
    }))
    fake.issues = []
    fake.calls = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--relations'], { env, log: () => {} })
    } finally {
      fake.projects = null
      fake.people = []
    }
    const names = fake.calls.map(([name]) => name)
    expect(
      count(
        names.map((name) => ({ name })),
        'name',
      ),
    ).toEqual({
      'projects:create': 2,
      'issues:create': 206,
      'issues:addLink': 100,
    })
    expect(names.slice(0, 3)).toEqual(['projects:create', 'projects:create', 'issues:create'])
    expect(names.at(-1)).toBe('issues:addLink')
    expect(new Set(fake.calls.map(([, , as]) => as))).toEqual(new Set(['nora-login']))
    const subtask = fake.calls.find(([name, f]) => name === 'issues:create' && f.parent_id)
    expect(subtask[1]).toMatchObject({ assignee_id: 'person-aisha', project_id: 'project-FW' })
  })

  it('leaves archived subtasks and linked tasks archived on a rerun, and says so', async () => {
    const all = plan()
    const family = relationId('family')
    const kids = all.tasks.filter((t) => t.parent_id === family).slice(0, 3)
    const link = all.links[0]
    const end = link.source_id === family ? link.target_id : link.source_id
    fake.projects = KEYS.map((key) => ({
      id: `project-${key}`,
      key,
      org_id: 'org',
      type: 'project',
    }))
    // the archived tasks and the link to one, which the workspace leaves out
    fake.archived = [...kids.map((t) => t.id), end].map((id) => ({
      id,
      org_id: 'org',
      archived_at: '2026-10-29T00:00:00.000Z',
    }))
    fake.linkRows = [
      { id: link.id, org_id: 'org' },
      { id: 'elsewhere-link', org_id: 'other' },
    ]
    fake.calls = []
    const lines = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--relations'], {
        env,
        log: (line) => lines.push(line),
      })
    } finally {
      fake.projects = null
      fake.archived = []
      fake.linkRows = []
    }
    const created = new Set(fake.calls.filter(([n]) => n === 'issues:create').map(([, f]) => f.id))
    expect(created.size).toBe(206 - 4)
    for (const id of [...kids.map((t) => t.id), end]) expect(created.has(id)).toBe(false)
    const linked = fake.calls.filter(([n]) => n === 'issues:addLink').map(([, f]) => f.id)
    expect(linked).toHaveLength(99)
    expect(linked).not.toContain(link.id)
    expect(fake.calls.some(([n]) => n === 'issues:unarchive')).toBe(false)
    expect(lines).toContain(
      '3 of its subtasks and 1 of its linked tasks are archived, and the seed leaves them so.',
    )
    expect(lines.find((l) => l.startsWith('Done: the task'))).toContain(
      'has 97 active subtasks and 99 links to active tasks',
    )
  })

  it('leaves an archived --relations task and its rows alone', async () => {
    fake.projects = KEYS.map((key) => ({
      id: `project-${key}`,
      key,
      org_id: 'org',
      type: 'project',
    }))
    fake.archived = [
      { id: relationId('family'), org_id: 'org', archived_at: '2026-10-29T00:00:00.000Z' },
    ]
    fake.calls = []
    const lines = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--relations'], {
        env,
        log: (line) => lines.push(line),
      })
    } finally {
      fake.projects = null
      fake.archived = []
    }
    expect(fake.calls).toEqual([])
    expect(lines).toContain(
      'The --relations task is archived; the seed leaves it and its rows as they are.',
    )
  })

  it('ends the relations run with what the task holds', async () => {
    fake.projects = KEYS.map((key) => ({
      id: `project-${key}`,
      key,
      org_id: 'org',
      type: 'project',
    }))
    fake.issues = [{ id: relationId('family'), org_id: 'org', project_id: 'project-FW' }]
    fake.calls = []
    const lines = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--relations'], {
        env,
        log: (line) => lines.push(line),
      })
    } finally {
      fake.projects = null
      fake.issues = []
    }
    expect(fake.calls.filter(([name]) => name === 'issues:create')).toHaveLength(205)
    expect(lines.at(-1)).toMatch(/^Done: the task /)
  })
})

describe('board-scale-seed --files', () => {
  /* Two top-level projects of Northstar, the first with 28 live
     sub-projects and an archived one, the second with three, and an
     archived top-level project, which takes none. */
  const tops = () => {
    const rows = [
      { id: 'luma', org_id: 'org', type: 'meta', sort_order: 1 },
      { id: 'cloud', org_id: 'org', type: 'meta', sort_order: 2 },
      { id: 'old', org_id: 'org', type: 'meta', sort_order: 0, archived_at: 'x' },
    ]
    for (let i = 0; i < 28; i++)
      rows.push({ id: `luma-${i}`, org_id: 'org', type: 'project', parent_id: 'luma' })
    rows.push({ id: 'luma-x', org_id: 'org', type: 'project', parent_id: 'luma', archived_at: 'x' })
    for (let i = 0; i < 3; i++)
      rows.push({ id: `cloud-${i}`, org_id: 'org', type: 'project', parent_id: 'cloud' })
    return rows
  }
  const none = { projects: new Set(), tasks: new Set(), files: new Set() }
  const summed = [
    { id: 'luma', subs: 4 },
    { id: 'cloud', subs: 3 },
    { id: 'pilot', subs: 5 },
  ]
  /** How many of `projects` go under each parent. */
  const perParent = (projects) => {
    const out = {}
    for (const p of projects) out[p.parent_id] = (out[p.parent_id] ?? 0) + 1
    return out
  }

  it('takes a file count from 0 to the places Northstar has left, 30 under one project', () => {
    const tops = MARKETING_DEMO.projects.filter((p) => !p.parent).length
    const subs = MARKETING_DEMO.projects.filter((p) => p.parent).length
    const most = tops * 30 - subs
    expect(most).toBe(78)
    expect(parseSeedArgs(local).files).toBe(0)
    expect(parseSeedArgs([...local, '--tasks', '0', '--files', '60']).files).toBe(60)
    expect(parseSeedArgs([...local, '--files', String(most)]).files).toBe(most)
    for (const files of ['-1', '2.5', String(most + 1), 'many'])
      expect(() => parseSeedArgs([...local, '--files', files])).toThrow(
        `--files takes a whole number from 0 to ${most}.`,
      )
  })

  it('plans sub-projects under the project with the fewest, never past 30, with varied sizes and the search names', () => {
    const plan = planFiles({ org: 'org', count: 60, tops: summed, present: none, rows: none })
    expect(plan.projects).toHaveLength(60)
    // the fewest first, ties in Northstar's order, so all end at 24
    expect(perParent(plan.projects)).toEqual({ luma: 20, cloud: 21, pilot: 19 })
    // 27 more under Luma would pass the 30 one project may hold
    expect(() =>
      planFiles({
        org: 'org',
        count: 27,
        tops: [{ id: 'luma', subs: 4 }],
        present: none,
        rows: none,
      }),
    ).toThrow(
      "--files 27 needs 27 new sub-projects, but Northstar's live top-level projects have room for 26, at most 30 under one.",
    )
    // Northstar as seeded holds 78, and one more refuses
    expect(
      planFiles({ org: 'org', count: 78, tops: summed, present: none, rows: none }).projects,
    ).toHaveLength(78)
    expect(() =>
      planFiles({ org: 'org', count: 79, tops: summed, present: none, rows: none }),
    ).toThrow(/needs 79 new sub-projects, but .* have room for 78,/)
    expect(
      perParent(
        planFiles({
          org: 'org',
          count: 26,
          tops: [{ id: 'luma', subs: 4 }],
          present: none,
          rows: none,
        }).projects,
      ),
    ).toEqual({ luma: 26 })
    expect(plan.projects.slice(0, 2).map((p) => p.name)).toEqual([
      'Café pilot photos',
      'Zephyrine bench archive',
    ])
    expect(seededFileProject(10)).toBe('Field photos 02')
    // only the second name holds its word
    const names = plan.projects.map((p) => p.name.toLowerCase())
    expect(names.filter((name) => name.includes('zephyrine'))).toHaveLength(1)
    expect(new Set(plan.projects.map((p) => p.key)).size).toBe(60)
    expect(plan.projects.every((p) => /^[A-Z0-9]{1,5}$/.test(p.key))).toBe(true)
    const sizes = plan.files.map((f) => f.bytes)
    expect(new Set(sizes).size).toBe(60)
    expect(sizes).not.toEqual([...sizes].sort((a, b) => a - b))
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(1000)
    expect(Math.max(...sizes)).toBeLessThan(100_000)
    expect(plan.files[0]).toMatchObject({ name: 'cafe-pilot-photos.csv', mime: 'text/csv' })
    expect(plan.tasks.map((t) => t.project_id)).toEqual(plan.projects.map((p) => p.id))
    expect(plan.files.map((f) => f.issue_id)).toEqual(plan.tasks.map((t) => t.id))
    expect(seededFileText(seededFileBytes(5))).toHaveLength(seededFileBytes(5))
  })

  it('adds only what a run left missing, nothing where a sub-project or task has no row, and refuses when no project has room', () => {
    const present = {
      projects: new Set([fileSeedId('project', 0), fileSeedId('project', 1)]),
      tasks: new Set([fileSeedId('task', 0)]),
      files: new Set([fileSeedId('file', 0)]),
    }
    const rows = { projects: new Set(present.projects), tasks: new Set(present.tasks) }
    const plan = planFiles({ org: 'org', count: 3, tops: summed, present, rows })
    expect(plan.projects.map((p) => p.id)).toEqual([fileSeedId('project', 2)])
    expect(plan.tasks.map((t) => t.id)).toEqual([fileSeedId('task', 1), fileSeedId('task', 2)])
    expect(plan.files.map((f) => f.id)).toEqual([fileSeedId('file', 1), fileSeedId('file', 2)])
    // sub-project 1 without its row, in Deleted items or deleted for good,
    // takes no task and no file, and task 0 without its row takes no file
    const gone = planFiles({
      org: 'org',
      count: 3,
      tops: summed,
      present: { ...present, files: new Set() },
      rows: { projects: new Set([fileSeedId('project', 0)]), tasks: new Set() },
    })
    expect(gone.tasks.map((t) => t.id)).toEqual([fileSeedId('task', 2)])
    expect(gone.files.map((f) => f.id)).toEqual([fileSeedId('file', 2)])
    expect(() =>
      planFiles({
        org: 'org',
        count: 3,
        tops: [{ id: 'luma', subs: 29 }],
        present: none,
        rows: none,
      }),
    ).toThrow(/needs 3 new sub-projects, but .* have room for 1,/)
    // the sub-projects made already take no place, so the one missing fits
    expect(
      planFiles({ org: 'org', count: 3, tops: [{ id: 'luma', subs: 29 }], present, rows }).projects,
    ).toHaveLength(1)
  })

  it('refuses a count whose sub-projects do not fit before it seeds anything', async () => {
    fake.projects = tops()
    fake.issues = []
    fake.calls = []
    try {
      // Luma has 2 places left and Cloud 27, so 30 new sub-projects do not fit
      await expect(
        runBoardScaleSeed([...local, '--tasks', '5', '--files', '30'], { env, log: () => {} }),
      ).rejects.toThrow(
        "--files 30 needs 30 new sub-projects, but Northstar's live top-level projects have room for 29, at most 30 under one.",
      )
    } finally {
      fake.projects = null
    }
    expect(fake.calls).toEqual([])
  })

  it('counts a sub-project or task deleted for good as made on a rerun, skips its task and file, and makes a removed file again', async () => {
    const posted = []
    vi.stubGlobal('fetch', async (_url, init) => {
      posted.push(init.body.length)
      return new Response(JSON.stringify({ storageId: `storage-${posted.length}` }), {
        status: 200,
      })
    })
    const sub = (n) => ({
      id: fileSeedId('project', n),
      org_id: 'org',
      type: 'project',
      parent_id: 'cloud',
    })
    const used = (table, what, n) => ({ table, row_id: fileSeedId(what, n), org_id: 'org' })
    // an earlier run made fixtures 0 to 2. File 0 was removed in the task
    // window, sub-project 1 was deleted for good with its task, and task 2
    // was deleted for good on its own. Only used_ids holds their ids now.
    fake.projects = [...tops(), sub(0), sub(2)]
    fake.projectRows = [sub(0), sub(2)]
    fake.issues = [{ id: fileSeedId('task', 0), org_id: 'org', project_id: sub(0).id }]
    fake.usedRows = [0, 1, 2].flatMap((n) => [
      used('projects', 'project', n),
      used('issues', 'task', n),
    ])
    fake.calls = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--files', '4'], { env, log: () => {} })
    } finally {
      vi.unstubAllGlobals()
      fake.projects = null
      fake.projectRows = []
      fake.issues = []
      fake.usedRows = []
    }
    expect(fake.calls.map(([name, fields]) => [name, fields.id ?? fields.issue_id])).toEqual([
      ['projects:create', fileSeedId('project', 3)],
      ['issues:create', fileSeedId('task', 3)],
      ['files:uploadUrl', fileSeedId('task', 0)],
      ['files:attach', fileSeedId('file', 0)],
      ['files:uploadUrl', fileSeedId('task', 3)],
      ['files:attach', fileSeedId('file', 3)],
    ])
    expect(posted).toEqual([seededFileBytes(0), seededFileBytes(3)])
  })

  it('makes the sub-projects, then the tasks, then uploads and attaches each file as Nora, and counts a deleted or archived one as made', async () => {
    const posted = []
    vi.stubGlobal('fetch', async (url, init) => {
      posted.push({ url, size: init.body.length, type: init.headers['Content-Type'] })
      return new Response(JSON.stringify({ storageId: `storage-${posted.length}` }), {
        status: 200,
      })
    })
    fake.projects = tops()
    fake.issues = []
    fake.calls = []
    // the second sub-project went to Deleted items with its task and file
    fake.storedRows = [
      { org_id: 'org', table: 'projects', row_id: fileSeedId('project', 1) },
      { org_id: 'org', table: 'issues', row_id: fileSeedId('task', 1) },
      { org_id: 'org', table: 'issue_attachments', row_id: fileSeedId('file', 1) },
      { org_id: 'other', table: 'projects', row_id: fileSeedId('project', 2) },
    ]
    // the third one's task is in an archived sub-project, which the
    // workspace leaves out and which stamps no archived_at on the task
    fake.archived = [{ id: fileSeedId('task', 2), org_id: 'org' }]
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--files', '3'], { env, log: () => {} })
    } finally {
      vi.unstubAllGlobals()
      fake.projects = null
      fake.storedRows = []
      fake.archived = []
    }
    expect(fake.calls.map(([name]) => name)).toEqual([
      'projects:create',
      'projects:create',
      'issues:create',
      'files:uploadUrl',
      'files:attach',
      'files:uploadUrl',
      'files:attach',
    ])
    expect(new Set(fake.calls.map(([, , as]) => as))).toEqual(new Set(['nora-login']))
    expect(fake.calls[0][1]).toMatchObject({ parent_id: 'cloud', name: 'Café pilot photos' })
    expect(posted.map((p) => p.size)).toEqual([seededFileBytes(0), seededFileBytes(2)])
    expect(posted[0]).toMatchObject({ type: 'text/csv' })
    // each upload declares the size it posts and the file's name
    const uploads = fake.calls.filter(([name]) => name === 'files:uploadUrl').map(([, f]) => f)
    expect(uploads.map((f) => f.size)).toEqual(posted.map((p) => p.size))
    expect(uploads.map((f) => f.name)).toEqual(
      fake.calls.filter(([name]) => name === 'files:attach').map(([, f]) => f.name),
    )
    expect(fake.calls[4][1]).toMatchObject({
      id: fileSeedId('file', 0),
      issue_id: fileSeedId('task', 0),
      storage_id: 'storage-1',
      inline: false,
    })
  })
})

describe('board-scale-seed --projects', () => {
  it('takes a project count from 0 to 200', () => {
    expect(parseSeedArgs(local).projects).toBe(0)
    expect(parseSeedArgs([...local, '--tasks', '0', '--projects', '200']).projects).toBe(200)
    for (const projects of ['-1', '2.5', '201', 'many'])
      expect(() => parseSeedArgs([...local, '--projects', projects])).toThrow(
        '--projects takes a whole number from 0 to 200.',
      )
  })

  it('counts every live top-level project toward the count and makes the rest, with no sub-project', () => {
    // Northstar's three and Partner pilot
    const tops = ['luma', 'cloud', 'pilot', relationId('project')]
    const plan = planProjects({ org: 'org', count: 200, tops, present: new Set(tops) })
    expect(plan.projects).toHaveLength(196)
    expect(plan.projects.every((p) => p.type === 'meta' && p.parent_id === undefined)).toBe(true)
    expect(plan.projects.map((p) => p.id)).toEqual(
      Array.from({ length: 196 }, (_, n) => projectSeedId(n)),
    )
    // led by the caller, Nora, with the search's names first
    expect(plan.projects[0]).not.toHaveProperty('lead_id')
    expect(plan.projects.slice(0, 3).map((p) => p.name)).toEqual([
      'Café network pilot',
      'Vantorre depot trial',
      seededProjectName(2),
    ])
    expect(new Set(plan.projects.map((p) => p.name)).size).toBe(196)
    expect(plan.stars).toEqual(PROJECT_STARS.map(projectSeedId))
    expect(plan.short).toBe(0)
    // past the count nothing is made
    expect(planProjects({ org: 'org', count: 3, tops, present: new Set(tops) }).projects).toEqual(
      [],
    )
  })

  it('adds only what a rerun finds missing, and skips a number an archived or deleted project holds', () => {
    const made = Array.from({ length: 4 }, (_, n) => projectSeedId(n))
    // number 4 was archived, or went to Deleted items, by a check
    const present = new Set(['luma', ...made, projectSeedId(4)])
    const plan = planProjects({ org: 'org', count: 8, tops: ['luma', ...made], present })
    expect(plan.projects.map((p) => p.id)).toEqual([5, 6, 7].map(projectSeedId))
    // the first star is live, the later ones were never made
    expect(plan.stars).toEqual([projectSeedId(2)])
    const again = planProjects({
      org: 'org',
      count: 8,
      tops: ['luma', ...made, ...plan.projects.map((p) => p.id)],
      present: new Set([...present, ...plan.projects.map((p) => p.id)]),
    })
    expect(again.projects).toEqual([])
  })

  it('says how many it falls short once every number is taken, archived and deleted ones included', async () => {
    // a first run made all 200 numbers; a check archived or deleted five
    const made = Array.from({ length: 200 }, (_, n) => projectSeedId(n))
    const live = made.slice(5)
    const plan = planProjects({
      org: 'org',
      count: 200,
      tops: ['luma', ...live],
      present: new Set(['luma', ...made]),
    })
    // Luma Sensor and 195 live make 196, and no number is left for the rest
    expect(plan.projects).toEqual([])
    expect(plan.short).toBe(4)
    // and a run says so
    fake.projects = [
      { id: 'luma', org_id: 'org', type: 'meta', sort_order: 1 },
      { id: 'sub', org_id: 'org', type: 'project', parent_id: 'luma' },
      ...live.map((id, n) => ({ id, org_id: 'org', type: 'meta', sort_order: 205 + n })),
    ]
    fake.projectRows = [...fake.projects, ...made.slice(0, 5).map((id) => ({ id, org_id: 'org' }))]
    fake.issues = []
    fake.calls = []
    const said = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--projects', '200'], {
        env,
        log: (line) => said.push(line),
      })
    } finally {
      fake.projects = null
      fake.projectRows = []
    }
    expect(fake.calls.filter(([name]) => name === 'projects:create')).toEqual([])
    expect(said).toContain(
      '--projects fell 4 short of its count, as all 200 of its numbers are taken, archived and deleted ones included.',
    )
  })

  it('makes the projects as Nora and stars a few, and --files keeps to Northstar’s own projects', async () => {
    vi.stubGlobal(
      'fetch',
      async () => new Response(JSON.stringify({ storageId: 'storage-1' }), { status: 200 }),
    )
    // a project an earlier --projects run made, with room, which --files
    // must pass over for Northstar's own
    fake.projects = [
      { id: 'luma', org_id: 'org', type: 'meta', sort_order: 1 },
      { id: 'sub', org_id: 'org', type: 'project', parent_id: 'luma' },
      { id: projectSeedId(0), org_id: 'org', type: 'meta', sort_order: 0 },
    ]
    fake.issues = []
    fake.calls = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--projects', '4', '--files', '1'], {
        env,
        log: () => {},
      })
    } finally {
      vi.unstubAllGlobals()
      fake.projects = null
    }
    const creates = fake.calls.filter(([name]) => name === 'projects:create')
    // two more top-level projects make four, then the file's sub-project
    expect(creates.map(([, fields]) => [fields.id, fields.parent_id])).toEqual([
      [projectSeedId(1), undefined],
      [projectSeedId(2), undefined],
      [fileSeedId('project', 0), 'luma'],
    ])
    const stars = fake.calls.filter(([name]) => name === 'projectNav:setFavorite')
    expect(stars.map(([, fields]) => fields)).toEqual([
      { org_id: 'org', project_id: projectSeedId(2), favorite: true },
    ])
    expect(new Set(fake.calls.map(([, , as]) => as))).toEqual(new Set(['nora-login']))
  })

  it('counts Partner pilot, which --relations makes in the same run, toward the count', async () => {
    // Northstar's three and one sub-project for the --relations tasks,
    // which the fake takes wherever they go
    fake.projects = [
      ...['luma', 'cloud', 'pilot'].map((id, n) => ({
        id,
        org_id: 'org',
        type: 'meta',
        sort_order: n,
      })),
      { id: 'project-FW', key: 'FW', org_id: 'org', type: 'project', parent_id: 'luma' },
    ]
    fake.issues = []
    fake.calls = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--relations', '--projects', '6'], {
        env,
        log: () => {},
      })
    } finally {
      fake.projects = null
    }
    // Partner pilot and its sub-project, then two more top-level projects
    // make six with Northstar's three and Partner pilot
    expect(fake.calls.filter(([name]) => name === 'projects:create').map(([, f]) => f.id)).toEqual([
      relationId('project'),
      relationId('sub-project'),
      projectSeedId(0),
      projectSeedId(1),
    ])
  })
})

describe('board-scale-seed --api-accounts', () => {
  const api = ['--api-url', 'http://127.0.0.1:3215']

  it('takes an agent count from 0 to 100 with the local site origin', () => {
    expect(parseSeedArgs(local).apiAccounts).toBe(0)
    expect(parseSeedArgs([...local, '--api-accounts', '90', ...api]).apiAccounts).toBe(90)
    expect(parseSeedArgs([...local, '--api-accounts', '100', ...api]).apiAccounts).toBe(100)
    for (const count of ['101', '-1', '2.5', 'many'])
      expect(() => parseSeedArgs([...local, '--api-accounts', count, ...api])).toThrow(
        '--api-accounts takes a whole number from 0 to 100.',
      )
    // its calls go to the backend's own site origin, on loopback only
    expect(() => parseSeedArgs([...local, '--api-accounts', '5'])).toThrow(/--api-url/)
    expect(() =>
      parseSeedArgs([...local, '--api-accounts', '5', '--api-url', 'https://x.convex.site']),
    ).toThrow(/--api-url/)
  })

  it('plans agents named for the searches, 1 to 7 calls each, every third set inactive', () => {
    const plan = planApiAccounts({ org: 'org', count: 7, profiles: new Map(), used: new Map() })
    expect(plan.map((step) => [step.name, step.calls, step.deactivate, step.create])).toEqual([
      ['Zoë relay 01', 2, false, true],
      ['Quillon importer 02', 3, false, true],
      ['Backup checker 03', 4, true, true],
      ['Support triage bot 04', 5, false, true],
      ['Calendar sync agent 05', 6, false, true],
      ['Report writer 06', 7, true, true],
      ['Build relay 07', 1, false, true],
    ])
    // ids from their numbers, the same for every run and apart per organization
    expect(plan[0].id).toBe(apiAccountId('org', 1))
    expect(apiAccountId('org', 1)).not.toBe(apiAccountId('other', 1))
    expect(new Set(plan.map((step) => step.id)).size).toBe(7)
    // the unique word is in no other name up to the bound
    const names = Array.from({ length: 100 }, (_, i) => seededAgentName(i + 1).toLowerCase())
    expect(names.filter((name) => name.includes('quillon'))).toEqual(['quillon importer 02'])
    expect(names.filter((name) => name.includes('zoë'))).toEqual(['zoë relay 01'])
  })

  it('plans only what a stopped run left missing', () => {
    const id = (n) => apiAccountId('org', n)
    const profiles = new Map([
      // 1 done; 2 made with one call of its three; 3 done but still active;
      // 6 already inactive, whatever its calls
      [id(1), { id: id(1), active: true }],
      [id(2), { id: id(2), active: true }],
      [id(3), { id: id(3), active: true }],
      [id(6), { id: id(6), active: false }],
    ])
    const used = new Map([
      [id(1), 2],
      [id(2), 1],
      [id(3), 4],
    ])
    const plan = planApiAccounts({ org: 'org', count: 6, profiles, used })
    expect(plan.map((step) => [step.n, step.create, step.calls, step.deactivate])).toEqual([
      [2, false, 2, false],
      [3, false, 0, true],
      [4, true, 5, false],
      [5, true, 6, false],
    ])
  })

  it('makes each agent, its key and its calls as Nora, then sets every third inactive, and a rerun adds nothing', async () => {
    fake.calls = []
    fake.issues = []
    fake.people = []
    fake.usage = []
    const fetched = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        fetched.push([url, init.headers.Authorization.slice(0, 11)])
        return { ok: true, status: 200, headers: new Headers() }
      }),
    )
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--api-accounts', '3', ...api], {
        env,
        log: () => {},
      })
    } finally {
      vi.unstubAllGlobals()
    }
    expect(fake.calls.map(([name, fields, as]) => [name, fields.name ?? fields.id, as])).toEqual([
      ['profiles:create', 'Zoë relay 01', 'nora-login'],
      ['tokens:createAgentKey', 'Billing load key 01', 'nora-login'],
      ['profiles:create', 'Quillon importer 02', 'nora-login'],
      ['tokens:createAgentKey', 'Billing load key 02', 'nora-login'],
      ['profiles:create', 'Backup checker 03', 'nora-login'],
      ['tokens:createAgentKey', 'Billing load key 03', 'nora-login'],
      ['profiles:deactivate', apiAccountId('org', 3), 'nora-login'],
    ])
    expect(fake.calls[0][1]).toEqual({
      org_id: 'org',
      id: apiAccountId('org', 1),
      name: 'Zoë relay 01',
      org_role: 'user',
      kind: 'agent',
      color: expect.stringMatching(/^#[0-9A-F]{6}$/),
    })
    expect(fake.calls[1][1]).toMatchObject({ org_id: 'org', agent_id: apiAccountId('org', 1) })
    // 2, 3 and 4 calls, each with its agent's new key, on the site origin
    expect(fetched).toHaveLength(9)
    expect(new Set(fetched.map(([url]) => url))).toEqual(new Set(['http://127.0.0.1:3215/v1/me']))
    expect(new Set(fetched.map(([, auth]) => auth))).toEqual(new Set(['Bearer qva_']))

    // a rerun finds the agents, their calls and the inactive one, and adds nothing
    fake.people = [1, 2, 3].map((n) => ({
      id: apiAccountId('org', n),
      org_id: 'org',
      kind: 'agent',
      active: n !== 3,
    }))
    fake.usage = [1, 2, 3].map((n) => ({
      org_id: 'org',
      profile_id: apiAccountId('org', n),
      credential_id: `agent_keys:${n}`,
      credential_name: `Billing load key 0${n}`,
      period_start: fake.period,
      calls: 1 + (n % 7),
    }))
    fake.calls = []
    vi.stubGlobal('fetch', vi.fn())
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--api-accounts', '3', ...api], {
        env,
        log: () => {},
      })
    } finally {
      vi.unstubAllGlobals()
      fake.people = []
      fake.usage = []
    }
    expect(fake.calls).toEqual([])
  })

  it('counts only the calls its own keys made in the bucket Billing shows now', async () => {
    const id = (n) => apiAccountId('org', n)
    fake.calls = []
    fake.issues = []
    fake.people = [1, 2].map((n) => ({ id: id(n), org_id: 'org', kind: 'agent', active: true }))
    fake.usage = [
      // agent 1 made both its calls last month and 1 of them so far this month
      {
        org_id: 'org',
        profile_id: id(1),
        credential_id: 'agent_keys:1',
        credential_name: 'Billing load key 01',
        period_start: 'month:2026-10',
        calls: 2,
      },
      {
        org_id: 'org',
        profile_id: id(1),
        credential_id: 'agent_keys:2',
        credential_name: 'Billing load key 01',
        period_start: fake.period,
        calls: 1,
      },
      // agent 2's 3 calls this month came from a key --credentials gave it
      {
        org_id: 'org',
        profile_id: id(2),
        credential_id: 'agent_keys:3',
        credential_name: 'Nightly build (scale 4)',
        period_start: fake.period,
        calls: 3,
      },
    ]
    const fetched = vi.fn(async () => ({ ok: true, status: 200, headers: new Headers() }))
    vi.stubGlobal('fetch', fetched)
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--api-accounts', '2', ...api], {
        env,
        log: () => {},
      })
    } finally {
      vi.unstubAllGlobals()
      fake.people = []
      fake.usage = []
    }
    // each gets a new key with only the calls the current bucket lacks
    expect(fake.calls.map(([name, fields]) => [name, fields.name, fields.agent_id])).toEqual([
      ['tokens:createAgentKey', 'Billing load key 01', id(1)],
      ['tokens:createAgentKey', 'Billing load key 02', id(2)],
    ])
    expect(fetched).toHaveBeenCalledTimes(1 + 3)
  })

  it('leaves a seeded agent removed through Users removed on a rerun', async () => {
    const id = (n) => apiAccountId('org', n)
    fake.calls = []
    fake.issues = []
    // agents 1 and 2 were removed. Agent 1's usage keeps its id, and agent 2's
    // removal is still running. Agent 3 was never made.
    fake.people = []
    fake.usage = [
      {
        org_id: 'org',
        profile_id: id(1),
        credential_id: 'agent_keys:1',
        credential_name: 'Billing load key 01',
        period_start: 'month:2026-10',
        calls: 2,
      },
    ]
    fake.removals = [{ profile_id: id(2), phase: 'access' }]
    const lines = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, headers: new Headers() })),
    )
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--api-accounts', '3', ...api], {
        env,
        log: (line) => lines.push(line),
      })
    } finally {
      vi.unstubAllGlobals()
      fake.usage = []
      fake.removals = []
    }
    expect(fake.calls.map(([name, fields]) => [name, fields.name ?? fields.id])).toEqual([
      ['profiles:create', 'Backup checker 03'],
      ['tokens:createAgentKey', 'Billing load key 03'],
      ['profiles:deactivate', id(3)],
    ])
    expect(lines).toContain(
      '2 seeded agents were removed through Users and stay removed (Zoë relay 01, Quillon importer 02).',
    )
  })
})

describe('board-scale-seed --deleted', () => {
  const task = (n, more = {}) => ({
    task: { id: `t${n}`, project_id: 'sub', ...more },
    parent: null,
  })

  it('takes a deleted count up to the task count', () => {
    expect(parseSeedArgs([...local, '--tasks', '120', '--deleted', '70']).deleted).toBe(70)
    expect(parseSeedArgs(local).deleted).toBe(0)
    expect(() => parseSeedArgs([...local, '--tasks', '10', '--deleted', '11'])).toThrow(
      '--deleted takes a whole number from 0 up to the --tasks count.',
    )
    expect(() => parseSeedArgs([...local, '--deleted', '-1'])).toThrow('--deleted')
  })

  it('deletes the first tasks that are neither parents, in a family nor archived, each as its deleter', () => {
    const seeded = new Map(Array.from({ length: 22 }, (_, n) => [n, task(n)]))
    seeded.set(5, task(5, { archived_at: 'x' }))
    seeded.set(8, task(8, { deleted: true }))
    const plan = planDelete(14, seeded, new Set(['t6']), { agent: true, leads: () => true })
    // 0 to 3 are a family, t5 is archived and t6 a parent; t8 is in Deleted
    // items already
    expect(plan.map((job) => job.id)).toEqual([
      't4',
      't7',
      't9',
      't10',
      't11',
      't12',
      't13',
      't14',
      't15',
      't16',
      't17',
      't18',
      't19',
    ])
    const by = Object.fromEntries(plan.map((job) => [job.id, job.by]))
    // every third Leo, every seventh the agent, Nora the rest, counting t8
    expect(by.t11).toBe('leo')
    expect(by.t12).toBe('agent')
    expect(by.t4).toBe('nora')
    expect(by.t9).toBe('nora')
    // without the agent's key, or a project Leo leads, Nora deletes them
    const plain = planDelete(14, seeded, new Set(['t6']), { agent: false, leads: () => false })
    expect(new Set(plain.map((job) => job.by))).toEqual(new Set(['nora']))
    expect(planDelete(0, seeded, new Set(), { agent: true, leads: () => true })).toEqual([])
  })

  it('makes the deleted sub-project under the top-level project with the fewest, once', () => {
    const tops = [
      { id: 'a', subs: 4 },
      { id: 'b', subs: 2 },
    ]
    const plan = planDeletedSub({ org: 'org', tops, present: new Set() })
    expect(plan?.project).toMatchObject({ parent_id: 'b', name: 'Retired bench fixtures' })
    expect(plan?.tasks).toHaveLength(3)
    expect(plan?.tasks.every((t) => t.project_id === plan.project.id)).toBe(true)
    expect(planDeletedSub({ org: 'org', tops, present: new Set([plan?.project.id]) })).toBeNull()
    expect(
      planDeletedSub({ org: 'org', tops: [{ id: 'a', subs: 30 }], present: new Set() }),
    ).toBeNull()
  })

  it('leaves the tasks it archived in the same run and deletes as Leo where he leads, and a rerun does nothing', async () => {
    fake.projects = [
      { id: 'top', org_id: 'org', type: 'meta', key: 'LUMA', name: 'Luma Sensor', lead_id: 'leo' },
      { id: 'sub', org_id: 'org', type: 'project', parent_id: 'top', key: 'FW', name: 'Firmware' },
    ]
    fake.people = [
      {
        email: 'leo@demo.qivo.io',
        auth_user_id: 'leo-login',
        id: 'leo',
        name: 'Leo Martins',
        org_id: 'org',
        kind: 'person',
        active: true,
      },
    ]
    fake.issues = []
    fake.archived = []
    fake.deletedTasks = []
    const args = [...local, '--tasks', '12', '--archived', '6', '--deleted', '4']
    try {
      fake.calls = []
      await runBoardScaleSeed(args, { env, log: () => {} })
      const of = (name) => fake.calls.filter(([call]) => call === name).map(([, fields]) => fields)
      const made = of('issues:create').filter((f) => f.description?.startsWith('Seeded by'))
      const idOf = (n) =>
        made.find((f) => f.description === `Seeded by board-scale-seed as task ${n + 1}.`).id
      expect(of('issues:archive').map((f) => f.id)).toEqual([0, 1, 2, 3, 4, 5].map(idOf))
      // tasks 0 to 3 are a family and 4 and 5 archived now, so 6 to 9 go,
      // the third as Leo, who leads their top-level project
      const deletes = fake.calls.filter(([name]) => name === 'issues:deleteDeep')
      expect(deletes.map(([, fields, login]) => [fields.id, login])).toEqual([
        [idOf(6), 'nora-login'],
        [idOf(7), 'nora-login'],
        [idOf(8), 'leo-login'],
        [idOf(9), 'nora-login'],
      ])
      // the backend as the run left it
      const [parent] = of('issues:createParent')
      const rows = made.map((f) => ({
        ...f,
        org_id: 'org',
        parent_id: f.parent_id ?? (f.id === parent.id ? parent.parent_id : null),
      }))
      const archivedIds = new Set(of('issues:archive').map((f) => f.id))
      const deletedIds = new Set(deletes.map(([, f]) => f.id))
      fake.archived = rows
        .filter((row) => archivedIds.has(row.id))
        .map((row) => ({ ...row, archived_at: '2026-10-29T00:00:00.000Z' }))
      fake.deletedTasks = rows
        .filter((row) => deletedIds.has(row.id))
        .map((row) => ({
          org_id: 'org',
          task_id: row.id,
          title: row.title,
          search_text: `${row.title}\n${row.description}`,
          project_id: row.project_id,
        }))
      fake.issues = rows.filter((row) => !archivedIds.has(row.id) && !deletedIds.has(row.id))
      const sub = of('projects:create')[0]
      fake.usedRows = [{ org_id: 'org', table: 'projects', row_id: sub.id }]
      fake.calls = []
      await runBoardScaleSeed(args, { env, log: () => {} })
      expect(fake.calls).toEqual([])
    } finally {
      fake.projects = null
      fake.people = []
      fake.issues = []
      fake.archived = []
      fake.deletedTasks = []
      fake.usedRows = []
    }
  })

  it('deletes as Nora and Leo, makes and deletes the sub-project, and no rerun makes, deletes or archives those tasks again', async () => {
    fake.projects = [
      { id: 'top', org_id: 'org', type: 'meta', key: 'LUMA', name: 'Luma Sensor', lead_id: 'leo' },
      { id: 'sub', org_id: 'org', type: 'project', parent_id: 'top', key: 'FW', name: 'Firmware' },
    ]
    fake.people = [
      {
        email: 'leo@demo.qivo.io',
        auth_user_id: 'leo-login',
        id: 'leo',
        name: 'Leo Martins',
        org_id: 'org',
        kind: 'person',
        active: true,
      },
    ]
    // the family of task 0 is whole, under its parent p0
    fake.issues = Array.from({ length: 10 }, (_, n) => ({
      ...seededTask(n, 'org', 'sub', 'owner'),
      id: `task${n}`,
      parent_id: n < 4 ? 'p0' : null,
    }))
    fake.archived = []
    fake.deletedTasks = []
    try {
      fake.calls = []
      await runBoardScaleSeed([...local, '--tasks', '10', '--deleted', '4'], { env, log: () => {} })
      const deletes = fake.calls.filter(([name]) => name === 'issues:deleteDeep')
      expect(deletes.map(([, fields, login]) => [fields.id, login])).toEqual([
        ['task4', 'nora-login'],
        ['task5', 'nora-login'],
        ['task6', 'leo-login'],
        ['task7', 'nora-login'],
      ])
      // no agent key without --api-url
      expect(fake.calls.some(([name]) => name === 'tokens:createAgentKey')).toBe(false)
      const sub = fake.calls.find(([name]) => name === 'projects:create')
      expect(sub?.[1]).toMatchObject({ name: 'Retired bench fixtures', parent_id: 'top' })
      const after = fake.calls.findIndex(([name]) => name === 'projects:deleteDeep')
      expect(fake.calls[after][1]).toEqual({ org_id: 'org', id: sub?.[1].id })
      expect(fake.calls.slice(after + 1)).toEqual([])
      // Deleted items now holds them, and the sub-project's id is used
      fake.deletedTasks = deletes.map(([, fields]) => {
        const row = fake.issues.find((t) => t.id === fields.id)
        return {
          org_id: 'org',
          task_id: row.id,
          title: row.title,
          search_text: `${row.title}\n${row.description}`,
          project_id: 'sub',
        }
      })
      fake.issues = fake.issues.filter((t) => !deletes.some(([, f]) => f.id === t.id))
      fake.usedRows = [{ org_id: 'org', table: 'projects', row_id: sub?.[1].id }]
      fake.calls = []
      await runBoardScaleSeed([...local, '--tasks', '10', '--deleted', '4'], { env, log: () => {} })
      // nothing seeded again, nothing more deleted
      expect(fake.calls).toEqual([])
      // a run without --deleted reads Deleted items too, so it makes none of
      // those tasks again
      await runBoardScaleSeed([...local, '--tasks', '10'], { env, log: () => {} })
      expect(fake.calls).toEqual([])
      // and --archived passes over them to the next live tasks
      await runBoardScaleSeed([...local, '--tasks', '10', '--archived', '6'], {
        env,
        log: () => {},
      })
      expect(fake.calls).toEqual(
        ['task0', 'task1', 'task2', 'task3', 'task8', 'task9'].map((id) => [
          'issues:archive',
          { id, org_id: 'org' },
          'nora-login',
        ]),
      )
    } finally {
      fake.projects = null
      fake.people = []
      fake.issues = []
      fake.deletedTasks = []
      fake.usedRows = []
    }
  })
})

describe('board-scale-seed --thread', () => {
  const task = { id: 'task-1', org_id: 'org', title: 'Calibrate the pilot sensors', num: 1 }
  const posters = [{ id: 'aisha' }, { id: 'leo' }, { id: 'nora' }]

  beforeEach(() => {
    fake.calls = []
    fake.issues = []
    fake.people = []
    fake.comments = new Set()
    fake.threadComments = []
    fake.threadHistory = []
    fake.rateRefusals = 0
    fake.issueLabels = []
  })

  it('takes a comment count up to the comment cap', () => {
    expect(parseSeedArgs([...local, '--thread', '300']).thread).toBe(300)
    expect(parseSeedArgs([...local, '--thread', String(LIMITS.comments.max)]).thread).toBe(1000)
    for (const bad of [String(LIMITS.comments.max + 1), '-1', '2.5', 'x'])
      expect(() => parseSeedArgs([...local, '--thread', bad])).toThrow(
        '--thread takes a whole number from 0 to 1000, the comment cap.',
      )
  })

  it('plans the missing comments in ordinary text, posters in turn, and toggles up to the count', () => {
    const plan = planThread(6, { task, present: new Set(), posters, history: 2, labels: [] })
    expect(plan.comments.map((c) => c.poster.id)).toEqual([
      'aisha',
      'leo',
      'nora',
      'aisha',
      'leo',
      'nora',
    ])
    expect(plan.comments.map((c) => c.fields.id)).toEqual(
      Array.from({ length: 6 }, (_, n) => threadCommentId('task-1', n)),
    )
    for (const { fields } of plan.comments) {
      expect(fields).toMatchObject({ org_id: 'org', issue_id: 'task-1' })
      expect(fields.body.length).toBeGreaterThan(100)
      expect(fields.body.length).toBeLessThan(LIMITS.comment.max)
    }
    expect(threadCommentBody(4)).toContain('\n- ')
    expect(threadCommentBody(2)).toContain('](https://')
    // four changes bring a history of two to six, on and off in turn
    expect(plan.toggles.map((t) => t.on)).toEqual([true, false, true, false])
    expect(plan.toggles.every((t) => t.label_id === THREAD_LABEL)).toBe(true)
    // a rerun posts only what is missing and adds no change
    const again = planThread(6, {
      task,
      present: new Set(plan.comments.slice(0, 4).map((c) => c.fields.id)),
      posters,
      history: 6,
      labels: [],
    })
    expect(again.comments.map((c) => c.fields.id)).toEqual(
      plan.comments.slice(4).map((c) => c.fields.id),
    )
    expect(again.toggles).toEqual([])
  })

  it('refuses a count that would take the task past the cap with the comments it holds', () => {
    const others = new Set(Array.from({ length: 30 }, (_, n) => `northstar-${n}`))
    expect(() =>
      planThread(971, { task, present: others, posters, history: 0, labels: [] }),
    ).toThrow(
      '--thread 971 would take "Calibrate the pilot sensors" past 1000 comments; it holds 30 already.',
    )
    expect(
      planThread(970, { task, present: others, posters, history: 0, labels: [] }).comments,
    ).toHaveLength(970)
    expect(() =>
      planThread(5, { task, present: new Set(), posters: [], history: 0, labels: [] }),
    ).toThrow('Nobody with a login can post on')
  })

  it('toggles the first of the task’s own labels by id when the task has no free label slot', () => {
    const full = Array.from(
      { length: LIMITS.labels.max },
      (_, n) => `label-${String(n).padStart(2, '0')}`,
    ).reverse()
    const plan = (labels) =>
      planThread(3, { task, present: new Set(), posters, history: 0, labels }).toggles.map((t) => [
        t.label_id,
        t.on,
      ])
    // label-00 is on the task, so it goes off first
    expect(plan(full)).toEqual([
      ['label-00', false],
      ['label-00', true],
      ['label-00', false],
    ])
    // a free slot keeps it
    expect(plan(full.slice(1))).toEqual([
      [THREAD_LABEL, true],
      [THREAD_LABEL, false],
      [THREAD_LABEL, true],
    ])
    // so does the seed's own label among the full set; a-label-NN sorts
    // before THREAD_LABEL, so only the carried check keeps it
    const early = full.slice(1).map((id) => `a-${id}`)
    expect(plan([...early, THREAD_LABEL])).toEqual([
      [THREAD_LABEL, false],
      [THREAD_LABEL, true],
      [THREAD_LABEL, false],
    ])
  })

  it('posts as Nora and the sub-project owners in turn, waits out the posting rate, and toggles the label', async () => {
    fake.people = [
      { id: 'aisha', auth_user_id: 'aisha-login', org_id: 'org', name: 'Aisha', active: true },
      { id: 'viewer', auth_user_id: 'viewer-login', org_id: 'org', name: 'V', org_role: 'viewer' },
    ]
    fake.issues = [
      {
        id: 'task-2',
        org_id: 'org',
        project_id: 'sub',
        num: 2,
        title: 'Second',
        assignee_id: 'viewer',
      },
      {
        id: 'task-1',
        org_id: 'org',
        project_id: 'sub',
        num: 1,
        title: 'First',
        assignee_id: 'aisha',
      },
    ]
    fake.threadHistory = Array.from({ length: 3 }, (_, n) => ({ id: `event-${n}` }))
    fake.rateRefusals = 1
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const run = runBoardScaleSeed([...local, '--tasks', '0', '--thread', '5'], {
      env,
      log: () => {},
    })
    await vi.runAllTimersAsync()
    await run
    vi.useRealTimers()
    const posts = fake.calls.filter(([name]) => name === 'comments:create')
    // the refused post came again, so six calls made five comments, on the
    // first task by number, as Aisha and Nora in turn, never the viewer
    expect(posts).toHaveLength(6)
    expect(posts.every(([, fields]) => fields.issue_id === 'task-1')).toBe(true)
    expect(new Set(posts.map(([, , login]) => login))).toEqual(
      new Set(['aisha-login', 'nora-login']),
    )
    expect(fake.comments.size).toBe(5)
    const toggles = fake.calls.filter(([name]) => name === 'labels:toggle')
    expect(toggles.map(([, call]) => call.on)).toEqual([true, false])
    expect(
      fake.calls.some(([name, call]) => name === 'labels:create' && call.id === THREAD_LABEL),
    ).toBe(true)
  })

  it('toggles one of the task’s own labels and makes none when the task carries the most labels', async () => {
    fake.issues = [
      { id: 'task-1', org_id: 'org', project_id: 'sub', num: 1, title: 'First', assignee_id: 'x' },
    ]
    // --labels can fill the task's slots before the thread step runs
    fake.issueLabels = Array.from({ length: LIMITS.labels.max }, (_, n) => ({
      org_id: 'org',
      issue_id: 'task-1',
      label_id: `label-${String(n).padStart(2, '0')}`,
    }))
    await runBoardScaleSeed([...local, '--tasks', '0', '--thread', '3'], { env, log: () => {} })
    expect(fake.comments.size).toBe(3)
    const toggles = fake.calls.filter(([name]) => name === 'labels:toggle')
    expect(toggles.map(([, call]) => [call.issue_id, call.label_id, call.on])).toEqual([
      ['task-1', 'label-00', false],
      ['task-1', 'label-00', true],
      ['task-1', 'label-00', false],
    ])
    expect(fake.calls.some(([name]) => name === 'labels:create')).toBe(false)
  })
})

describe('board-scale-seed --images and --pictures', () => {
  const none = () => ({
    tasks: new Set(),
    files: new Set(),
    rows: { tasks: new Set(), projects: new Set(), archived: new Set() },
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    fake.people = []
    fake.fileRows = []
    fake.issues = []
    fake.calls = []
  })

  it('takes an image count up to the per-task limit, and --pictures without a value', () => {
    expect(parseSeedArgs([...local, '--images', '100']).images).toBe(100)
    expect(parseSeedArgs(local)).toMatchObject({ images: 0, pictures: false })
    expect(parseSeedArgs([...local, '--pictures']).pictures).toBe(true)
    for (const images of ['101', '-1', '2.5', 'many'])
      expect(() => parseSeedArgs([...local, '--images', images])).toThrow(
        `--images takes a whole number from 0 to ${LIMITS.attachments.max}.`,
      )
  })

  it('plans the task, the images still missing and a description that shows them one a paragraph', () => {
    const plan = planImages({ org: 'org', count: 6, project: 'sub', stored: none() })
    expect(plan.task).toMatchObject({
      id: imageSeedId('task'),
      org_id: 'org',
      project_id: 'sub',
      title: 'Review the bench rig photos',
    })
    expect(plan.uploads.map((u) => u.id)).toEqual(
      [0, 1, 2, 3, 4, 5].map((n) => imageSeedId('image', n)),
    )
    const paragraphs = plan.description.split('\n\n')
    expect(paragraphs).toHaveLength(12)
    expect(paragraphs.filter((p) => p.startsWith('![')).map((p) => p.slice(-37, -1))).toEqual(
      plan.uploads.map((u) => u.id),
    )
    expect(imagesDescription(6)).toBe(plan.description)
    // a rerun: the task and the first four images are there
    const stored = none()
    stored.tasks.add(imageSeedId('task'))
    stored.rows.tasks.add(imageSeedId('task'))
    for (let n = 0; n < 4; n++) stored.files.add(imageSeedId('image', n))
    const rerun = planImages({ org: 'org', count: 6, project: 'sub', stored })
    expect(rerun.task).toBeNull()
    expect(rerun.uploads.map((u) => u.n)).toEqual([4, 5])
    // an archived task gets nothing
    stored.rows.archived.add(imageSeedId('task'))
    expect(planImages({ org: 'org', count: 6, project: 'sub', stored })).toBeNull()
    // a task in Deleted items gets nothing
    stored.rows.archived.clear()
    stored.rows.tasks.clear()
    expect(planImages({ org: 'org', count: 6, project: 'sub', stored })).toBeNull()
  })

  it.each([
    ['archived', { archived_at: '2026-10-29T00:00:00.000Z' }, []],
    // the task's sub-project beside the live one the run fills
    [
      'in an archived sub-project',
      { project_id: 'shelved' },
      [{ id: 'shelved', org_id: 'org', archived_at: '2026-10-29T00:00:00.000Z' }],
    ],
    [
      'under an archived top-level project',
      { project_id: 'shelved' },
      [
        { id: 'shelved', org_id: 'org', parent_id: 'top' },
        { id: 'top', org_id: 'org', archived_at: '2026-10-29T00:00:00.000Z' },
      ],
    ],
  ])('leaves an --images task %s untouched on a rerun', async (_, task, projects) => {
    // six images seeded before, then the task or its project archived
    fake.archived = [
      {
        id: imageSeedId('task'),
        org_id: 'org',
        project_id: 'sub',
        title: 'Review the bench rig photos',
        ...task,
      },
    ]
    fake.projectRows = projects
    fake.fileRows = Array.from({ length: 6 }, (_, n) => ({
      id: imageSeedId('image', n),
      org_id: 'org',
    }))
    const logged = []
    try {
      await runBoardScaleSeed([...local, '--tasks', '0', '--images', '8'], {
        env,
        log: (line) => logged.push(line),
      })
    } finally {
      fake.archived = []
      fake.projectRows = []
    }
    expect(fake.calls.map(([name]) => name)).toEqual([])
    expect(logged).toContain(
      'The --images task is archived, in Deleted items or deleted for good; skipped.',
    )
  })

  it('saves the task with inline images, then adds pictures only to eligible people and untouched organization agents', async () => {
    const posted = []
    vi.stubGlobal('fetch', async (url, init) => {
      posted.push({ url, type: init.headers['Content-Type'], size: init.body.length })
      return new Response(JSON.stringify({ storageId: `storage-${posted.length}` }), {
        status: 200,
      })
    })
    const agent = { org_id: 'org', kind: 'agent', active: true }
    fake.people = [
      { id: 'aisha', org_id: 'org', kind: 'person', active: true, name: 'Aisha', email: 'a@x' },
      { ...agent, id: 'atlas', name: 'Atlas' },
      { ...agent, id: 'robot', name: 'Reviewer', agent_portrait: 3 },
      { ...agent, id: 'reset', name: 'Planner', agent_picture_version: 'after-reset' },
      { ...agent, id: 'sample', name: 'Guide', sample_avatar: 'atlas' },
      { ...agent, id: 'personal', name: 'Assistant', personal_owner_id: 'aisha' },
      {
        id: 'leo',
        org_id: 'org',
        kind: 'person',
        active: true,
        name: 'Leo',
        avatar_storage_id: 'has-one',
      },
      { id: 'gone', org_id: 'org', kind: 'person', active: false, name: 'Gone' },
      { id: 'stranger', org_id: 'other', kind: 'person', active: true, name: 'Stranger' },
    ]
    await runBoardScaleSeed([...local, '--tasks', '0', '--images', '3', '--pictures'], {
      env,
      log: () => {},
    })
    const names = fake.calls.map(([name]) => name)
    expect(names).toEqual([
      'issues:create',
      'files:uploadUrl',
      'files:attach',
      'files:uploadUrl',
      'files:attach',
      'files:uploadUrl',
      'files:attach',
      'issues:update',
      'files:avatarUploadUrl',
      'files:setAvatar',
      'files:avatarUploadUrl',
      'files:setAvatar',
      'files:avatarUploadUrl',
      'files:setAvatar',
    ])
    const attaches = fake.calls.filter(([name]) => name === 'files:attach').map(([, f]) => f)
    expect(attaches.every((f) => f.inline && f.mime === 'image/png')).toBe(true)
    const update = fake.calls.find(([name]) => name === 'issues:update')?.[1]
    expect(update).toEqual({
      org_id: 'org',
      id: imageSeedId('task'),
      patch: { description: imagesDescription(3) },
    })
    const pictured = fake.calls.filter(([name]) => name === 'files:setAvatar')
    expect(pictured.map(([, f]) => f.profile_id)).toEqual(['nora', 'aisha', 'atlas'])
    expect(pictured.every(([, , login]) => login === 'nora-login')).toBe(true)
    expect(
      posted.every((p) => p.type === 'image/png' && p.url.startsWith('http://127.0.0.1:3214/')),
    ).toBe(true)
    expect(posted.slice(3).every((p) => p.size < 256 * 1024)).toBe(true)
  })
})
