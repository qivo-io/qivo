import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { milestoneWeekTaken } from '../../convex/lib/limits'
import { roadmapRequest } from '../views/roadmap/roadmapArgs'
import { viewReadsOver } from './guard/viewReads.setup'
import { openScope } from './oracleScope.setup'
import type { IssueFilters } from './planner'
import type { Snapshot } from './plannerFixture.setup'

/* The Roadmap's undo history through the client store, over the tasks of
   the Roadmap's own answer (tasks.roadmap, answered by the views' stand-in
   from the published test workspace): which writes join the visit's
   journal, which end it, and how a refusal, an earlier visit's late answer
   or a failing workspace leaves the history and the rows on screen. */

type Planner = typeof import('./planner')['P']

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../lib/convex', async () => ({
  convex: network,
  live: (await import('./guard/liveDouble.setup')).liveOver(network),
}))
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))

const NOW = '2026-09-14T08:00:00.000Z'

/** The Roadmap's filter row with nothing set. */
const ROW: IssueFilters = {
  mine: false,
  assignees: [],
  priority: null,
  stale: false,
  focus: false,
  search: '',
}

/** One admin's organization with a program the admin leads, its project
    and two tasks there with eight hours each over the weeks of NOW. */
function fixture(): Snapshot {
  const org = crypto.randomUUID()
  const profile = crypto.randomUUID()
  const program = crypto.randomUUID()
  const project = crypto.randomUUID()
  return {
    auth_user_id: 'test-account',
    myProfileIds: [profile],
    orgs: [
      {
        id: org,
        name: 'Testbed Labs',
        slug: 'testbed',
        created_at: NOW,
        next_issue_num: 2,
        date_format: 'iso',
        week_start: 1,
        week_one_rule: 'first4day',
        default_plannable_hours: 40,
      },
    ],
    profiles: [
      {
        id: profile,
        org_id: org,
        auth_user_id: 'test-account',
        name: 'Planner',
        initials: 'PL',
        color: '#335577',
        org_role: 'admin',
        active: true,
        kind: 'person',
        created_at: NOW,
      },
    ],
    projects: [
      {
        id: project,
        org_id: org,
        type: 'project',
        parent_id: program,
        key: 'PLAN',
        num: 1,
        name: 'Planning fixture',
        description: '',
        sort_order: 0,
        track_delay: false,
        created_at: NOW,
      },
      {
        id: program,
        org_id: org,
        type: 'meta',
        key: 'PROG',
        num: 9,
        name: 'Planning program',
        description: '',
        sort_order: 1,
        track_delay: false,
        lead_id: profile,
        created_at: NOW,
      },
    ],
    issues: [1, 2].map((num) => ({
      id: crypto.randomUUID(),
      org_id: org,
      project_id: project,
      num,
      title: `Planning task ${num}`,
      description: '',
      status: 'todo',
      priority: 'low',
      start_week: '2026-09-14',
      end_week: '2026-09-21',
      remaining_hours: 8,
      remaining_set_at: NOW,
      paused: false,
      created_at: NOW,
      updated_at: NOW,
    })),
    teams: [],
    teamMembers: [],
    access: [],
    teamAccess: [],
    links: [],
    milestones: [],
    labels: [],
    issueLabels: [],
    issueSubs: [],
    attachments: [],
    orgLoad: [],
    messages: [],
    delivered_at: '2026-09-15T08:00:00.000Z',
  }
}

type Pending = {
  name: string
  args: Record<string, unknown>
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

/** Answers `network`'s reads over `snap`: the workspace's root part with
    `snap` itself, and every view read through the views' stand-ins, which
    answer again whenever the root delivers. Hands `root` the root's
    delivery and failure. */
function serve(
  snap: Snapshot,
  root: (deliver: (value: Snapshot) => void, failed: (error: Error) => void) => void,
) {
  const views = viewReadsOver(snap, () => ({ sees: () => true, writes: () => true }))
  network.query.mockImplementation(async (ref, args) => views.query(getFunctionName(ref), args))
  network.onUpdate.mockImplementation((ref, args, next, failed) => {
    const name = getFunctionName(ref)
    if (name !== 'workspace:whole') return views.watch(name, args, next, failed) ?? (() => {})
    root((value) => {
      next(value)
      views.answerAll()
    }, failed)
    next(structuredClone(snap))
    return () => {}
  })
}

/** Opens store `P`'s Roadmap read on `snap`'s project over the weeks from
    August to the end of 2026, as the Roadmap asks for it. */
function openRoadmap(P: Planner, snap: Snapshot) {
  const id = snap.projects[0].id
  openScope(P, snap, id)
  const info = P.scopeInfo(id)
  if (!info) throw new Error('no scope')
  const win = { w0: P.isoToWeek('2026-08-31'), w1: P.isoToWeek('2026-12-28') }
  const request = roadmapRequest(info, ROW, win, null)
  if (request.kind !== 'ask') throw new Error('asks nothing')
  P.watchRoadmap(request.key, 0, 1)
}

/** Store `P`'s model of the task stored as `uuid` on the Roadmap. */
function shaped(P: Planner, uuid: string) {
  const it = P.viewTask('roadmap', uuid)
  if (!it) throw new Error(`no model of ${uuid}`)
  return it
}

describe('roadmap undo through the client store', () => {
  let P: Planner
  // the Roadmap's two slots of its range reads (ROADMAP_MILESTONE_SLOTS)
  let roadmapSlots: readonly string[]
  let snap: Snapshot
  let publish: (value: Snapshot) => void
  let fail: (error: Error) => void
  let requests: Pending[]
  let showToast: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    showToast = vi.fn()
    vi.stubGlobal('window', { showToast })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    snap = fixture()
    requests = []
    serve(snap, (deliver, failed) => {
      publish = deliver
      fail = failed
    })
    network.mutation.mockImplementation((ref, args) => {
      const name = getFunctionName(ref)
      if (name === 'identity:claimMySeats') return Promise.resolve(null)
      return new Promise((resolve, reject) => requests.push({ name, args, resolve, reject }))
    })
    const store = await import('./planner')
    P = store.P
    roadmapSlots = store.ROADMAP_MILESTONE_SLOTS
    await store.initStore()
    P.roadmapContext(true, false)
    openRoadmap(P, snap)
    await vi.waitFor(() => expect(P.roadmapRead().value?.state).toBe('ok'))
  })

  afterEach(() => {
    P?.roadmapContext(false, false)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const settled = () => vi.waitFor(() => expect(P.roadmapUndo.busy).toBe(false))
  const task = () => shaped(P, snap.issues[0].id)
  const latest = () => requests.at(-1)!
  const iso = (week: number) => P.isoFromDate(P.weekToDate(week))
  /** The dates `by` weeks after the ones `it` holds. */
  const moved = (it: { start: number | null; end: number | null }, by: number) => ({
    start: (it.start ?? 0) + by,
    end: (it.end ?? 0) + by,
  })

  it('expires a long-open visit without reviving its cleared server journal', async () => {
    await savePlan()
    const sent = requests.length
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 60 * 60 * 1000 + 1)
    P.undoRoadmap(true)
    expect(requests).toHaveLength(sent)
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: true })
    // An expired history is a notice, not a failure.
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Roadmap undo history expired. Leave Roadmap and return to start a new history.',
      'info',
    )
    P.updateIssue(task().id, moved(task(), 1))
    expect(latest().name).toBe('issues:update')
    latest().resolve(null)
    await settled()
  })

  /** Saves a date change of the first task in the visit's history. */
  async function savePlan() {
    const plan = moved(task(), 1)
    P.updateIssue(task().id, plan)
    expect(latest().name).toBe('roadmap:change')
    snap.issues[0].start_week = iso(plan.start)
    snap.issues[0].end_week = iso(plan.end)
    publish(structuredClone(snap))
    latest().resolve({ count: 1 })
    await settled()
  }

  async function useHindi() {
    const { createAppI18n } = await import('../i18n')
    const { setAppI18n } = await import('../i18n/active')
    setAppI18n(await createAppI18n(['hi']))
  }

  it('ends the Hindi reason for a refused undo with a single full stop', async () => {
    await savePlan()
    await useHindi()
    P.undoRoadmap()
    latest().reject(
      new ConvexError({
        code: 'forbidden',
        reason: 'billing_required',
        message: 'This organization is read-only.',
      }),
    )
    await settled()
    expect(showToast).toHaveBeenCalledWith(
      'बदलाव वापस नहीं लिया जा सका। वजह: इस संगठन में आप सिर्फ़ पढ़ सकते हैं। संगठन के ऐडमिन, बिलिंग में सदस्यता ले सकते हैं या भुगतान की जानकारी अपडेट कर सकते हैं। कोई बदलाव वापस नहीं लिया गया।',
      'error',
    )
  })

  const takenWeek = {
    kind: 'week_taken',
    milestone: 'Gamma & {{date}}',
    first: '2026-12-27',
    number: 1,
    date_format: 'D MMM YYYY',
  }

  it('explains an occupied week in Hindi when adding a milestone and keeps the undo history', async () => {
    await savePlan()
    await useHindi()
    const project = snap.projects[1].id
    P.nameProjects('the roadmap', [project])
    await vi.waitFor(() => expect(P.projectState(project)).toBe('ok'))
    const saved = P.addMilestone({ project, name: 'Beta', week: P.isoToWeek('2026-12-28') })
    expect(latest()).toMatchObject({
      name: 'roadmap:change',
      args: { operations: [{ kind: 'milestone_create', name: 'Beta' }] },
    })
    latest().reject(
      new ConvexError({
        code: 'rule',
        reason: 'milestone_week_taken',
        roadmap_change: takenWeek,
        message: milestoneWeekTaken('the week of 27 Dec 2026 (W1)', takenWeek.milestone),
      }),
    )
    expect(await saved).toBe(false)
    expect(showToast).toHaveBeenCalledWith(
      'इस प्रोजेक्ट में 27 दिस॰ 2026 से शुरू होने वाले हफ़्ते (ह॰1) में पहले से ही माइलस्टोन “Gamma & {{date}}” है। किसी प्रोजेक्ट में एक हफ़्ते में सिर्फ़ एक माइलस्टोन हो सकता है। कोई दूसरा हफ़्ता चुनें या पहले उस माइलस्टोन को किसी और हफ़्ते में ले जाएँ। बदलाव वापस लिया गया।',
      'error',
    )
    expect(P.roadmapUndo).toEqual({ count: 1, busy: false, disabled: false })
  })

  it.each([
    {
      cause: 'edits elsewhere',
      data: {
        reason: 'roadmap_changed',
        roadmap_change: { kind: 'stale' },
        message:
          'Some roadmap changes were edited elsewhere. Leave and reopen the roadmap to start a new undo history.',
      },
      reason:
        'रोडमैप के कुछ बदलावों को कहीं और से संपादित किया गया है। नया इतिहास शुरू करने के लिए रोडमैप से बाहर निकलकर वापस आएँ',
    },
    {
      cause: 'a milestone in the original week',
      data: {
        reason: 'roadmap_changed',
        roadmap_change: takenWeek,
        message:
          'the milestone “Gamma & {{date}}” has taken the week of 27 Dec 2026 (W1) since that change, and a project can have at most 1 milestone a week. Leave and reopen the roadmap to start a new undo history.',
      },
      reason:
        'उस बदलाव के बाद माइलस्टोन “Gamma & {{date}}” को 27 दिस॰ 2026 से शुरू होने वाले हफ़्ते (ह॰1) में रखा गया है। किसी प्रोजेक्ट में एक हफ़्ते में सिर्फ़ एक माइलस्टोन हो सकता है। नया इतिहास शुरू करने के लिए रोडमैप से बाहर निकलकर वापस आएँ',
    },
    {
      cause: 'expired history',
      data: {
        reason: 'roadmap_expired',
        message:
          'This roadmap undo history has expired. Leave and reopen the roadmap to start again.',
      },
      reason:
        'रोडमैप में बदलाव वापस लेने की अवधि खत्म हो गई है। नया इतिहास शुरू करने के लिए रोडमैप से बाहर निकलकर वापस आएँ',
    },
    {
      cause: 'an unidentified change',
      data: { reason: 'roadmap_changed', message: 'An earlier edit is unavailable.' },
      reason: 'An earlier edit is unavailable',
    },
    {
      cause: 'an unrecognized date format',
      data: {
        reason: 'roadmap_changed',
        roadmap_change: { ...takenWeek, date_format: 'YYYY/MM/DD' },
        message: 'The week of 2026/12/27 is occupied.',
      },
      reason: 'The week of 2026/12/27 is occupied',
    },
  ])('shows the Hindi undo refusal for $cause and ends the history', async ({ data, reason }) => {
    await savePlan()
    await useHindi()
    P.undoRoadmap()
    latest().reject(new ConvexError({ code: 'conflict', ...data }))
    await settled()
    expect(showToast).toHaveBeenCalledWith(
      `बदलाव वापस नहीं लिया जा सका। वजह: ${reason}। कोई बदलाव वापस नहीं लिया गया।`,
      'error',
    )
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: true })
  })

  it('ends the history after an undo refused because a milestone took the week since', async () => {
    await savePlan()
    // the server's refusal of an undo into a week another milestone took
    // (convex/roadmap.ts weekTakenSince): freeing the week on the Roadmap
    // would be one more step, which the next undo takes back
    const sentence =
      'the milestone “Gamma” has taken the week of 2026-09-14 (W38) since that change, and a project can have at most 1 milestone a week. Leave and reopen the roadmap to start a new undo history.'
    P.undoRoadmap()
    expect(latest().name).toBe('roadmap:undo')
    latest().reject(
      new ConvexError({ code: 'conflict', reason: 'roadmap_changed', message: sentence }),
    )
    await settled()
    expect(showToast).toHaveBeenCalledWith(
      `Couldn't undo: ${sentence.slice(0, -1)}. No changes reverted.`,
      'error',
    )
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: true })
  })

  it('takes back a Roadmap milestone move refused over an occupied week, and keeps the history', async () => {
    await savePlan()
    // milestones sit on a top-level project, here the program the planner
    // leads above the fixture's project, which the Roadmap names with the
    // project cache, so a flag's move finds its organization
    const program = snap.projects[1]
    P.nameProjects('the roadmap', [program.id])
    await vi.waitFor(() => expect(P.projectState(program.id)).toBe('ok'))
    const id = crypto.randomUUID()
    snap.milestones.push({
      id,
      project_id: program.id,
      name: 'Beta',
      week: '2026-09-21',
      created_at: NOW,
    })
    // the Roadmap's range read of the weeks on screen shows its flag, the
    // only copy of the milestone the store holds
    const slot = roadmapSlots[0]
    P.watchMilestones(slot, {
      kind: 'between',
      projects: [program.id],
      from: '2026-09-07',
      to: '2026-10-05',
    })
    await vi.waitFor(() => expect(P.milestoneRead(slot).state).toBe('ok'))
    await settled()
    const milestone = () => {
      const read = P.milestoneRead(slot)
      return read.state === 'ok' ? read.answer.rows.find((m) => m.id === id) : undefined
    }
    const week = milestone()?.week ?? 0
    expect(week).toBe(P.isoToWeek('2026-09-21'))
    P.setMilestone(id, week - 1)
    expect(latest()).toMatchObject({
      name: 'roadmap:change',
      args: { operations: [{ kind: 'milestone_update', id, patch: { week: '2026-09-14' } }] },
    })
    expect(milestone()?.week).toBe(week - 1)
    const sentence = milestoneWeekTaken('the week of 2026-09-14 (W38)', 'Gamma')
    latest().reject(
      new ConvexError({ code: 'rule', reason: 'milestone_week_taken', message: sentence }),
    )
    await settled()
    expect(showToast).toHaveBeenCalledWith(
      `This project already has the milestone “Gamma” in the week of 2026-09-14 (W38), and a project can have at most 1 milestone a week. Pick another week, or move that milestone first. Change reverted.`,
      'error',
    )
    expect(milestone()?.week).toBe(week)
    expect(P.roadmapUndo).toEqual({ count: 1, busy: false, disabled: false })
    P.releaseMilestones(slot)
  })

  it('keeps a late response from an earlier visit out of a newly entered roadmap', async () => {
    P.updateIssue(task().id, moved(task(), 1))
    const earlier = latest()
    expect(P.roadmapUndo).toEqual({ count: 0, busy: true, disabled: false })

    P.roadmapContext(false, false)
    P.roadmapContext(true, false)
    P.updateIssue(task().id, moved(task(), 1))
    const current = latest()
    expect(current.args.session_id).not.toBe(earlier.args.session_id)

    earlier.resolve({ count: 5 })
    await vi.waitFor(() => expect(P.roadmapUndo.count).toBe(0))
    current.resolve({ count: 1 })
    await settled()
    expect(P.roadmapUndo).toEqual({ count: 1, busy: false, disabled: false })

    P.undoRoadmap()
    expect(latest()).toMatchObject({
      name: 'roadmap:undo',
      args: { session_id: current.args.session_id, all: false },
    })
    latest().resolve({ count: 0 })
    await settled()
    expect(showToast).toHaveBeenCalledExactlyOnceWith('Roadmap change undone', 'success')
  })

  it('retains history while inspecting a task and after a refused task edit, then disables it after a saved edit', async () => {
    await savePlan()
    const visit = latest().args.session_id
    P.roadmapContext(true, true)
    P.roadmapContext(true, false)
    expect(P.roadmapUndo.count).toBe(1)

    P.roadmapContext(true, true)
    const planned = { start: task().start, end: task().end }
    P.updateIssue(task().id, moved(planned, 1))
    expect(latest().name).toBe('issues:update')
    expect(task()).toMatchObject(moved(planned, 1))
    // The refusal changes no server data, so there is no new snapshot to
    // rescue the optimistic value: rollback must use the last saved one.
    latest().reject(new ConvexError({ code: 'forbidden', message: 'no write access' }))
    await settled()
    expect(task()).toMatchObject(planned)
    expect(showToast).toHaveBeenCalledWith(
      "You don't have permission for that. Change reverted.",
      'error',
    )
    expect(P.roadmapUndo).toEqual({ count: 1, busy: false, disabled: false })

    P.updateIssue(task().id, moved(planned, 2))
    expect(latest().name).toBe('issues:update')
    latest().resolve(null)
    await settled()
    P.roadmapContext(true, false)
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: true })
    const sent = requests.length
    P.undoRoadmap(true)
    expect(requests).toHaveLength(sent)

    P.updateIssue(task().id, moved(planned, 3))
    expect(latest().name).toBe('issues:update')
    latest().resolve(null)
    await settled()
    P.roadmapContext(false, false)
    P.roadmapContext(true, false)
    await savePlan()
    expect(latest().args.session_id).not.toBe(visit)
    expect(P.roadmapUndo.disabled).toBe(false)
  })

  it('keeps Undo busy while a comment from a task opened on Roadmap waits', async () => {
    await savePlan()
    expect(P.roadmapUndo).toEqual({ count: 1, busy: false, disabled: false })
    // a comment paints only the thread of the task, and clears the history
    // once the server accepts it
    void P.addComment(task().uuid, 'Posted from Roadmap')
    expect(latest().name).toBe('comments:create')
    expect(P.roadmapUndo.busy).toBe(true)
    const sent = requests.length
    P.undoRoadmap()
    expect(requests).toHaveLength(sent)
    latest().resolve(null)
    await settled()
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: true })
  })

  it('renders Undo busy while a write that paints nothing waits, and ready once it answers', async () => {
    await savePlan()
    // what Undo showed at each render the store asked for
    const shown: boolean[] = []
    const stop = P.subscribe(() => shown.push(P.roadmapUndo.busy))
    P.saveUINow({ roadmapWin: P.DEFAULT_WIN })
    expect(latest().name).toBe('prefs:save')
    expect(shown).toEqual([true])
    latest().resolve(null)
    await settled()
    expect(shown).toEqual([true, false])
    stop()
    expect(P.roadmapUndo).toEqual({ count: 1, busy: false, disabled: false })
  })

  it('does not let an ordinary task write from an earlier visit disable the new visit', async () => {
    await savePlan()
    P.roadmapContext(true, true)
    P.updateIssue(task().id, { status: 'progress' })
    const detail = latest()
    expect(detail.name).toBe('issues:update')
    P.roadmapContext(false, false)
    P.roadmapContext(true, false)
    detail.resolve(null)
    await settled()
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: false })
  })

  it('sends nothing for hours that round to the stored ones', async () => {
    const sent = requests.length
    // the server stores hours to the tenth, so 8.01 is the eight hours shown
    expect(await P.updateIssue(task().id, { remaining: 8.01 })).toBe(true)
    expect(requests).toHaveLength(sent)
    expect(task().remaining).toBe(8)
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: false })
  })

  it('sends Remaining as an ordinary task write, which ends the history once it saves', async () => {
    await savePlan()
    P.updateIssue(task().id, { remaining: 9.04 })
    expect(task().remaining).toBe(9)
    expect(latest()).toMatchObject({ name: 'issues:update', args: { id: task().uuid } })
    // rounded as the server stores them, with the hours on screen as expected
    expect([latest().args.patch, latest().args.expected]).toEqual([
      { remaining_hours: 9 },
      { remaining_hours: 8 },
    ])
    expect(P.roadmapUndo).toEqual({ count: 1, busy: true, disabled: false })
    latest().resolve(null)
    await settled()
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: true })
  })

  it('drops a planning no-op during trouble and keeps a saved edit on screen', async () => {
    // someone else stored these dates meanwhile, so the server changes
    // nothing and answers the unchanged history count
    const planned = { start: task().start, end: task().end }
    P.updateIssue(task().id, moved(planned, 1))
    const change = latest()
    expect(change.name).toBe('roadmap:change')
    const other = shaped(P, snap.issues[1].id)
    P.updateIssue(other.id, { status: 'progress' })
    const rename = latest()
    expect(rename.name).toBe('issues:update')
    fail(new Error('[CONVEX Q(workspace:whole)] Server Error'))
    // saved, but the failing snapshot never delivers it
    rename.resolve(null)
    change.resolve({ count: 0 })
    await settled()
    expect(shaped(P, other.uuid).status).toBe('progress')
    // the server changed nothing, so the dates last delivered are right
    expect(task()).toMatchObject(planned)
  })

  it('rolls back a refused roadmap change of a subtask without another snapshot', async () => {
    // the group's own stored dates are far away and stay dormant
    const parent = {
      ...snap.issues[1],
      id: crypto.randomUUID(),
      num: 3,
      title: 'Parent planning task',
      start_week: '2026-12-07',
      end_week: '2026-12-14',
    }
    delete parent.remaining_hours
    delete parent.remaining_set_at
    snap.issues[0].parent_id = parent.id
    snap.issues.push(parent)
    publish(structuredClone(snap))
    await vi.waitFor(() => expect(P.viewTask('roadmap', parent.id)?.isGroup).toBe(true))
    const child = task()
    const group = () => shaped(P, parent.id)
    const original = { start: child.start, end: child.end }
    const proposed = { start: (child.start ?? 0) - 1, end: (child.end ?? 0) + 1 }
    expect(group()).toMatchObject(original)

    P.updateIssue(child.id, proposed)
    expect(requests).toHaveLength(1)
    expect(latest()).toMatchObject({
      name: 'roadmap:change',
      args: { operations: [{ kind: 'task', id: child.uuid }] },
    })
    expect(latest().args.operations).toHaveLength(1)
    expect(task()).toMatchObject(proposed)
    expect(showToast).not.toHaveBeenCalled()
    latest().reject(new ConvexError({ code: 'forbidden', message: 'no write access' }))
    await settled()

    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      "You don't have permission for that. Change reverted.",
      'error',
    )
    expect(requests).toHaveLength(1)
    expect(task()).toMatchObject(original)
    expect(group()).toMatchObject(original)
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: false })
  })

  it("answers a recorded date change, alone or in a batch, with the server's answer", async () => {
    const [first, second] = [task(), shaped(P, snap.issues[1].id)]
    let alone: boolean | undefined
    void P.updateIssue(first.id, { start: first.start + 1, end: first.end + 1 }).then((saved) => {
      alone = saved
    })
    await Promise.resolve()
    // nothing is claimed before the server answers
    expect(alone).toBeUndefined()
    latest().reject(new ConvexError({ code: 'forbidden', message: 'no write access' }))
    await settled()
    expect(alone).toBe(false)
    let batched: Promise<boolean>[] = []
    const whole = P.batchRoadmapChanges(() => {
      batched = [
        P.updateIssue(first.id, moved(first, 1)),
        P.updateIssue(second.id, moved(second, 2)),
      ]
    })
    expect(requests).toHaveLength(2)
    latest().resolve({ count: 1 })
    expect(await Promise.all(batched)).toEqual([true, true])
    expect(await whole).toBe(true)
  })

  it('refuses a batch inside another rather than answer it never', () => {
    expect(() => P.batchRoadmapChanges(() => void P.batchRoadmapChanges(() => {}))).toThrow(
      'P.batchRoadmapChanges ran inside another batch',
    )
    expect(requests).toHaveLength(0)
  })

  it('sends no batch without a recording visit, also when the 24 hours end at the press', async () => {
    const [first, second] = [task(), shaped(P, snap.issues[1].id)]
    const both = () =>
      P.batchRoadmapChanges(() => {
        P.updateIssue(first.id, moved(first, 1))
        P.updateIssue(second.id, moved(second, 2))
      })
    // must fail for a fallback that sends each move as its own write
    P.roadmapContext(true, true)
    expect(both()).toBeNull()
    expect(requests).toHaveLength(0)
    P.roadmapContext(true, false)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 60 * 60 * 1000 + 1)
    expect(both()).toBeNull()
    expect(requests).toHaveLength(0)
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Roadmap undo history expired. Leave Roadmap and return to start a new history.',
      'info',
    )
    expect(task()).toMatchObject({ start: first.start, end: first.end })
    // once cleared, it stays so for the visit
    expect(both()).toBeNull()
    expect(requests).toHaveLength(0)
  })

  it('groups a planning action into one step and waits for all saves before undo or revert all', async () => {
    const [first, second] = [task(), shaped(P, snap.issues[1].id)]
    const plan = (it: typeof first, by: number) => ({
      start_week: iso(moved(it, by).start),
      end_week: iso(moved(it, by).end),
    })
    P.batchRoadmapChanges(() => {
      P.updateIssue(first.id, moved(first, 1))
      P.updateIssue(second.id, moved(second, 2))
    })
    expect(requests).toHaveLength(1)
    expect(latest()).toMatchObject({
      name: 'roadmap:change',
      args: {
        operations: [
          { kind: 'task', id: first.uuid, patch: plan(first, 1) },
          { kind: 'task', id: second.uuid, patch: plan(second, 2) },
        ],
      },
    })
    const batch = latest()
    P.updateIssue(first.id, moved(first, 3))
    const next = latest()
    P.undoRoadmap()
    expect(requests).toHaveLength(2)

    batch.resolve({ count: 1 })
    await vi.waitFor(() => expect(P.roadmapUndo.count).toBe(1))
    expect(P.roadmapUndo.busy).toBe(true)
    P.undoRoadmap(true)
    expect(requests).toHaveLength(2)
    next.resolve({ count: 2 })
    await settled()

    // A remounted Roadmap in another scope still belongs to the same visit.
    P.roadmapContext(true, false)
    P.undoRoadmap()
    expect(latest()).toMatchObject({
      name: 'roadmap:undo',
      args: { session_id: batch.args.session_id, all: false },
    })
    expect(P.roadmapUndo.busy).toBe(true)
    P.undoRoadmap(true)
    expect(requests).toHaveLength(3)
    Object.assign(snap.issues[0], plan(first, 1))
    Object.assign(snap.issues[1], plan(second, 2))
    publish(structuredClone(snap))
    latest().resolve({ count: 1 })
    await settled()
    expect(shaped(P, first.uuid)).toMatchObject(moved(first, 1))
    expect(shaped(P, second.uuid)).toMatchObject(moved(second, 2))
    expect(P.roadmapUndo.count).toBe(1)

    P.undoRoadmap(true)
    expect(latest()).toMatchObject({
      name: 'roadmap:undo',
      args: { session_id: batch.args.session_id, all: true },
    })
    Object.assign(snap.issues[0], plan(first, 0))
    Object.assign(snap.issues[1], plan(second, 0))
    publish(structuredClone(snap))
    latest().resolve({ count: 0 })
    await settled()
    expect(shaped(P, first.uuid)).toMatchObject(moved(first, 0))
    expect(shaped(P, second.uuid)).toMatchObject(moved(second, 0))
    expect(P.roadmapUndo).toEqual({ count: 0, busy: false, disabled: false })
  })
})

describe('private demo store disposal', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('discards cached content and refuses late snapshots and write responses after expiry', async () => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.stubEnv('VITE_APP_MODE', 'demo')
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    })
    vi.stubGlobal('window', { showToast: vi.fn(), clearTimeout })
    const snap = fixture()
    let publish: (snapshot: Snapshot) => void
    let rejectWrite: (error: unknown) => void
    serve(snap, (deliver) => {
      publish = deliver
    })
    // the root part's subscription, which disposal stops
    const unsubscribe = vi.fn()
    const served = network.onUpdate.getMockImplementation()
    network.onUpdate.mockImplementation((ref, args, next, failed) => {
      const stop = served?.(ref, args, next, failed)
      return getFunctionName(ref) === 'workspace:whole' ? unsubscribe : stop
    })
    network.mutation.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectWrite = reject
        }),
    )
    const { P, initStore, disposeDemoStore } = await import('./planner')
    await initStore()
    expect(network.mutation).not.toHaveBeenCalled() // no normal seat-claim path
    const prefKey = `planner.ui.v1:${P.CURRENT_USER}`
    stored.set(prefKey, JSON.stringify({ draft: 'private data' }))
    stored.set('unrelated-app', 'keep')
    openRoadmap(P, snap)
    const uuid = snap.issues[0].id
    await vi.waitFor(() => expect(P.viewTask('roadmap', uuid)).toBeDefined())
    P.updateIssue(shaped(P, uuid).id, { remaining: 20 })
    expect(shaped(P, uuid).remaining).toBe(20)
    disposeDemoStore()
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(P.loaded).toBe(false)
    // the disposed store shows no task and no person
    expect(P.viewTask('roadmap', uuid)).toBeUndefined()
    expect(P.users).toEqual([])
    expect(P.projectTags.size).toBe(0)
    expect(stored.has(prefKey)).toBe(false)
    expect(stored.get('unrelated-app')).toBe('keep')
    publish!(structuredClone(snap))
    rejectWrite!(new ConvexError({ code: 'forbidden', message: 'Expired demo' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(P.viewTask('roadmap', uuid)).toBeUndefined()
    expect(P.users).toEqual([])
    expect(P.roadmapUndo.busy).toBe(false)
  })
})
