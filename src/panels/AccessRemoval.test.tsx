// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { TooltipProvider } from '../components/ui/tooltip'
import { CONFIRM_IGNORE_MS } from '../lib/useConfirmArm'
import type { AccessRemoval, ReassignChoices, RemovalAnswer } from '../store/planner'
import { plannerFixture } from '../store/plannerFixture.setup'
import { isProjectSettingsRead, projectSettingsServer } from '../store/projectSettingsStandIn.setup'
import { isTeamSettingsRead, teamSettingsServer } from '../store/teamSettingsStandIn.setup'

/* The removal window and its press on the real store, fed one snapshot.
   The signed-in Planner is an organization admin; Leo edits the project and
   is assigned to one open task in it. The network double answers the
   server's preview (accessRemovals.preview) with `preview`, its Reassign
   picker (accessRemovals.reassignChoices) with `choices`, and records each
   read and write; a write is refused with `refusal` when one is set. A
   project's page reads its settings and lists from the project settings
   stand-in over the snapshot last delivered, which an accepted grant
   removal changes before it answers, as Convex delivers a write's results
   first. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../lib/convex', async () => ({
  convex: network,
  live: (await import('../store/guard/liveDouble.setup')).liveOver(network),
}))
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))

type Planner = typeof import('../store/planner')['P']
type Args = Record<string, unknown>

const AT = '2026-09-14T08:00:00.000Z'
const UNCHECKED = "Couldn't check which tasks this removal affects. Nothing was removed."

let P: Planner
let snap: ReturnType<typeof plannerFixture>
let deliver: (snapshot: ReturnType<typeof plannerFixture>) => void
let container: HTMLDivElement
let root: Root
let work: string
let refusal: unknown
// what the server's two reads answer, by their arguments
let preview: (args: Args) => Promise<unknown>
let choices: (args: Args) => Promise<unknown>

/** A preview the server answers (accessRemovals.preview), from its own
    type: Leo loses sight of his task in Work, both choices allowed,
    unless `o` says otherwise. */
function answer(
  o: Partial<Omit<RemovalAnswer, 'keep' | 'reassign'>> & {
    keep?: Partial<RemovalAnswer['keep']>
    reassign?: Partial<RemovalAnswer['reassign']>
  } = {},
): RemovalAnswer {
  const { keep, reassign, ...rest } = o
  return {
    state: 'ok',
    pending: true,
    leave_only: false,
    people: [{ id: 'leo', name: 'Leo Berg', kind: 'person', org_role: 'user' }],
    tasks: 1,
    items: [
      {
        task_id: 't1',
        num: 1,
        title: 'Ship it',
        project_id: work,
        holder_id: 'leo',
        role: 'assignee',
      },
    ],
    items_total: 1,
    hidden: 0,
    projects: [{ id: work, name: 'Work', key: 'TEST', parent_id: null }],
    ...rest,
    keep: {
      targets: [work],
      changers: [],
      allowed: true,
      refusal: null,
      offered: true,
      permitted: true,
      ...keep,
    },
    reassign: { allowed: true, refusal: null, permitted: true, ...reassign },
  }
}

/** One batch of the Reassign picker, from the server's type. */
const batch = (names: string[], next: string | null = null, stopped = false): ReassignChoices => ({
  state: 'ready',
  rows: names.map((name) => ({
    id: name.toLowerCase().replace(/\W+/g, '-'),
    name,
    org_role: 'user',
    kind: 'person',
    active: true,
    pending: false,
  })),
  next,
  stopped,
})

/* `viaTeam` gives Leo his access through the Crew team, one of two teams,
   instead of a grant. With `ada`, Ada Berg, who holds no task, has a User
   grant of her own. */
async function load({ viaTeam = false, ada = false, lead = true, invited = false } = {}) {
  vi.resetModules()
  snap = plannerFixture()
  const org = snap.orgs[0].id
  work = snap.projects[0].id
  snap.projects[0].type = 'meta'
  snap.projects[0].name = 'Work'
  // without its lead, the signed-in admin manages Work by admin status alone
  if (!lead) delete snap.projects[0].lead_id
  snap.profiles.push({
    ...snap.profiles[0],
    id: 'leo',
    auth_user_id: invited ? undefined : 'account-leo',
    ...(invited && { invitation_revision: 'shown' }),
    name: 'Leo Berg',
    org_role: 'user',
  })
  if (viaTeam) {
    for (const id of ['crew', 'bench'])
      snap.teams.push({
        id,
        org_id: org,
        name: id === 'crew' ? 'Crew' : 'Bench',
        track_delay_default: false,
        created_at: AT,
      })
    snap.teamMembers.push({ team_id: 'crew', profile_id: 'leo', is_leader: false })
    snap.teamAccess.push({ project_id: work, team_id: 'crew', level: 'user' })
  } else snap.access.push({ project_id: work, profile_id: 'leo', level: 'user' })
  if (ada) {
    snap.profiles.push({
      ...snap.profiles[0],
      id: 'ada-berg',
      auth_user_id: 'account-ada',
      name: 'Ada Berg',
      org_role: 'user',
    })
    snap.access.push({ project_id: work, profile_id: 'ada-berg', level: 'user' })
  }
  snap.issues.push({
    id: 't1',
    org_id: org,
    project_id: work,
    num: 1,
    title: 'Ship it',
    description: '',
    status: 'todo',
    priority: 'low',
    paused: false,
    assignee_id: 'leo',
    created_at: AT,
    updated_at: AT,
  })
  network.query.mockImplementation((ref, args) => {
    const name = getFunctionName(ref)
    if (name === 'accessRemovals:preview') return preview(args)
    if (name === 'accessRemovals:reassignChoices') return choices(args)
    return Promise.resolve(null)
  })
  // what the server holds: the snapshot last delivered
  let held = snap
  const settings = projectSettingsServer(() => held)
  const teams = teamSettingsServer(() => held)
  network.onUpdate.mockImplementation((ref, args, next, fail) => {
    const name = getFunctionName(ref)
    if (isProjectSettingsRead(name)) return settings.watch(name, args, next, fail)
    if (isTeamSettingsRead(name)) return teams.watch(name, args, next, fail)
    if (name === 'workspace:whole') {
      deliver = (snapshot) => {
        held = structuredClone(snapshot)
        next(structuredClone(snapshot))
        settings.rerun()
        teams.rerun()
      }
      deliver(snap)
    }
    return () => {}
  })
  network.mutation.mockImplementation((ref, args) => {
    if (refusal && args.on_held_tasks !== undefined) return Promise.reject(refusal)
    // a grant's removal reaches the workspace and the project's lists
    // before its answer, as Convex delivers a write's results first
    if (getFunctionName(ref) === 'projects:removeAccess' && args.user_id) {
      const keep = args.on_held_tasks === 'keep_as_viewer'
      const next = structuredClone(held)
      next.access = next.access.flatMap((a) =>
        a.project_id === args.id && a.profile_id === args.user_id
          ? keep
            ? [{ ...a, level: 'viewer' as const }]
            : []
          : [a],
      )
      next.delivered_at = '2026-09-15T09:00:00.000Z'
      deliver(next)
    }
    // a member's removal and a team's deletion reach the workspace and the
    // team pages' reads before their answers too
    const team = getFunctionName(ref)
    if (team === 'teams:removeMember' || team === 'teams:deleteDeep') {
      const next = structuredClone(held)
      const id = args.team_id ?? args.id
      next.teamMembers = next.teamMembers.filter(
        (m) =>
          m.team_id !== id || (team === 'teams:removeMember' && m.profile_id !== args.profile_id),
      )
      if (team === 'teams:deleteDeep') {
        next.teams = next.teams.filter((t) => t.id !== id)
        next.teamAccess = next.teamAccess.filter((s) => s.team_id !== id)
      }
      next.delivered_at = '2026-09-15T09:00:00.000Z'
      deliver(next)
    }
    return Promise.resolve(null)
  })
  const store = await import('../store/planner')
  P = store.P
  await store.initStore()
  // the settings page that opens the window names its project, which the
  // removal takes its organization from
  await (await import('../store/oracleScope.setup')).nameProjects(P, snap)
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.spyOn(console, 'error').mockImplementation(() => {})
  window.showToast = vi.fn()
  refusal = null
  preview = async () => answer()
  choices = async () => batch(['Ada Berg', 'Dan Berg'])
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await load()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  network.mutation.mockReset()
  network.query.mockReset()
  network.onUpdate.mockReset()
})

const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)))
}
/* Waits out the search delay (250 ms) and the read it sends. */
const rest = async () => {
  await act(async () => await new Promise((r) => setTimeout(r, 300)))
  await settle()
}
const writes = () =>
  network.mutation.mock.calls
    .map(([ref, args]) => [getFunctionName(ref), args.on_held_tasks])
    .filter(([name]) => name !== 'identity:claimMySeats')
const reads = (name: string) =>
  network.query.mock.calls.filter(([ref]) => getFunctionName(ref) === name).map(([, a]) => a)
function find<T extends Element = HTMLElement>(selector: string, scope: ParentNode = document) {
  const element = scope.querySelector<T>(selector)
  if (!element) throw new Error(`Missing ${selector}`)
  return element
}
const shellButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-modal-shell] button')].find(
    (b) => b.textContent === label,
  )
async function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error('Missing element')
  await act(async () => element.click())
  await settle()
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const windowText = () => document.querySelector('[data-access-removal]')?.textContent ?? ''
const pickerButton = () => find<HTMLButtonElement>('[data-reassign-to]')
const pickerNames = () =>
  [...document.querySelectorAll('[data-reassign-choice]')].map((b) => b.textContent)
const pickerText = () => document.querySelector('[data-reassign-people]')?.textContent ?? ''

// as the project's access editor presses it, with the name it showed, as
// the store holds nobody but the signed-in person
const leoGrant = (): AccessRemoval => ({
  kind: 'userGrant',
  projectId: work,
  userId: 'leo',
  label: 'Leo Berg',
})

/* Opens the window for removing Leo from the project with `shown`, as the
   press does once the preview asks, in a root of its own. */
async function open(shown: RemovalAnswer = answer(), change: AccessRemoval = leoGrant()) {
  const dialogs = await import('./Modals')
  const onClose = vi.fn()
  await act(async () => root.unmount())
  root = createRoot(container)
  await act(async () =>
    root.render(
      <TooltipProvider>
        <dialogs.AccessRemovalModal change={change} answer={shown} onClose={onClose} />
      </TooltipProvider>,
    ),
  )
  await settle()
  return onClose
}

describe('the removal window from the server preview', () => {
  it('shows the names, places and tasks of the answer, never the tasks the workspace holds', async () => {
    await open(
      answer({
        people: [
          { id: 'leo', name: 'Leo Berg', kind: 'person', org_role: 'user' },
          { id: 'ada-berg', name: 'Ada Berg', kind: 'person', org_role: 'user' },
        ],
        tasks: 2,
        items: [
          {
            task_id: 'x1',
            num: 41,
            title: 'Only on the server',
            project_id: work,
            holder_id: 'leo',
            role: 'assignee',
          },
          {
            task_id: 'x2',
            num: 42,
            title: 'Reviewed there',
            project_id: work,
            holder_id: 'ada-berg',
            role: 'reviewer',
          },
        ],
        items_total: 2,
      }),
    )
    expect(windowText()).toContain(
      'Leo Berg and Ada Berg are assigned to or reviewing 2 tasks in Work.',
    )
    const rows = [...document.querySelectorAll('[data-access-removal-task]')].map(
      (r) => r.textContent,
    )
    expect(rows).toEqual([
      'QN-41Only on the serverLeo, Assignee',
      'QN-42Reviewed thereAda, Reviewer',
    ])
    // the workspace's own task is not listed
    expect(windowText()).not.toContain('Ship it')
    expect(reads('accessRemovals:reassignChoices')).toEqual([])
  })

  it('says how many more tasks it does not list and how many it cannot show', async () => {
    const items = Array.from({ length: 120 }, (_, i) => ({
      task_id: `t${i}`,
      num: i + 1,
      title: `Task ${i}`,
      project_id: work,
      holder_id: 'leo',
      role: 'assignee' as const,
    }))
    await open(answer({ tasks: 127, hidden: 2, items, items_total: 125 }))
    expect(windowText()).toContain('and 5 more tasks')
    expect(find('[data-access-removal-hidden]').textContent).toBe(
      "2 tasks in projects you can't see",
    )
  })

  it('offers only Reassign for a removed Viewer grant', async () => {
    await open(
      answer({
        keep: {
          offered: false,
          allowed: false,
          refusal: 'a Viewer grant cannot be kept as Viewer; leave the tasks or reassign them',
        },
      }),
    )
    expect(document.querySelector('[data-access-removal-keep]')).toBeNull()
    expect(document.querySelector('[data-access-removal] input[type="radio"]')).toBeNull()
    expect(shellButton('Reassign and remove')?.disabled).toBe(false)
  })

  it("disables a choice the server refuses, with the server's sentence, and both with only Cancel", async () => {
    await open(
      answer({
        keep: { allowed: false, refusal: 'no permission to manage users on this project' },
      }),
    )
    const keep = find('[data-access-removal-keep]')
    expect(keep.textContent).toContain('No permission to manage users on this project.')
    expect(find<HTMLInputElement>('input', keep).disabled).toBe(true)
    // Reassign is chosen first
    expect(shellButton('Reassign and remove')?.disabled).toBe(false)
    await open(
      answer({
        keep: { allowed: false, refusal: 'no permission to manage users on this project' },
        reassign: {
          allowed: false,
          refusal:
            'a removal can reassign at most 120 tasks at once, fewer when the change is too large for one request. Reassign some of the tasks first.',
        },
      }),
    )
    expect(find('[data-access-removal-reassign]').textContent).toContain(
      'A removal can reassign at most 120 tasks at once',
    )
    expect(pickerButton().disabled).toBe(true)
    expect(shellButton('Reassign and remove')?.disabled).toBe(true)
    expect(shellButton('Cancel')?.disabled).toBe(false)
  })

  it('offers Keep as Viewer alone to a caller who may not reassign, with the refusal and the hidden count', async () => {
    // an organization admin who manages Work without Edit on its tasks
    await open(
      answer({
        hidden: 1,
        reassign: { allowed: false, refusal: 'no write access to this project', permitted: false },
      }),
    )
    const keep = find('[data-access-removal-keep]')
    expect(find<HTMLInputElement>('input', keep).checked).toBe(true)
    expect(find<HTMLInputElement>('input', keep).disabled).toBe(false)
    const reassign = find('[data-access-removal-reassign]')
    expect(reassign.textContent).toContain('No write access to this project.')
    expect(find<HTMLInputElement>('input', reassign).disabled).toBe(true)
    expect(pickerButton().disabled).toBe(true)
    expect(find('[data-access-removal-hidden]').textContent).toBe(
      "1 task in projects you can't see",
    )
    expect(shellButton('Change to Viewer')?.disabled).toBe(false)
  })
})

describe('saving the removal window', () => {
  it('shows the deletion deadline in the current language on removal, in Reassign and on recheck', async () => {
    await load({ viaTeam: true })
    const change: AccessRemoval = {
      kind: 'deleteTeam',
      teamId: 'crew',
      label: 'Crew',
      orgId: snap.orgs[0].id,
    }
    const { createAppI18n } = await import('../i18n')
    const { setAppI18n } = await import('../i18n/active')
    setAppI18n(await createAppI18n(['zh-Hans']))
    const refused = async () => ({
      state: 'refused',
      message: 'This organization is read-only.',
      reason: 'deletion_scheduled',
      delete_after: '2026-10-31T23:59:37.000Z',
    })
    preview = refused
    choices = refused
    const warning = '此组织处于只读状态，计划于 2026年10月31日 23:59:37 UTC 删除。'
    expect(await P.startRemoval(change, () => true)).toBeNull()
    expect(window.showToast).toHaveBeenLastCalledWith(expect.stringContaining(warning), 'error')
    const onClose = await open(answer(), change)
    await click(pickerButton())
    expect(pickerText()).toContain(warning)
    await click(find('[data-reassign-choice=""]'))
    await click(shellButton('重新分配并删除'))
    expect(window.showToast).toHaveBeenCalledTimes(2)
    expect(window.showToast).toHaveBeenLastCalledWith(expect.stringContaining(warning), 'error')
    expect(onClose).toHaveBeenCalledOnce()
    expect(writes()).toEqual([])
  })

  it('explains the billing block for both disabled choices when a removal needs another review', async () => {
    const { createAppI18n } = await import('../i18n')
    const { setAppI18n } = await import('../i18n/active')
    setAppI18n(await createAppI18n(['zh-Hans']))
    const blocked = { allowed: false, refusal: 'This organization is read-only.' }
    await open(
      answer({ leave_only: true, reason: 'billing_required', keep: blocked, reassign: blocked }),
    )
    const warning = '此组织处于只读状态。组织管理员可以在“账单”中订阅或更新付款信息。'
    expect(find('[data-access-removal-keep]').textContent).toContain(warning)
    expect(find('[data-access-removal-reassign]').textContent).toContain(warning)
  })

  it('checks again before it saves, and saves the choice for the answer it showed', async () => {
    const onClose = await open()
    await click(shellButton('Change to Viewer'))
    expect(reads('accessRemovals:preview')).toHaveLength(1)
    expect(writes()).toEqual([['projects:removeAccess', 'keep_as_viewer']])
    expect(onClose).toHaveBeenCalled()
    // the store holds no one else's level; the requests say what changed
  })

  it('says Saving… from the press, and keeps the choice on screen while it checks', async () => {
    let answered: (value: unknown) => void = () => {}
    preview = () => new Promise((resolve) => (answered = resolve))
    await open()
    await click(shellButton('Change to Viewer'))
    expect(shellButton('Saving…')).toBeDefined()
    const radios = [
      ...document.querySelectorAll<HTMLInputElement>('[data-access-removal] input[type="radio"]'),
    ]
    expect(radios.map((r) => r.disabled)).toEqual([true, true])
    expect(pickerButton().disabled).toBe(true)
    await click(radios[1])
    expect(radios.map((r) => r.checked)).toEqual([true, false])
    expect(writes()).toEqual([])
    await act(async () => answered(answer()))
    await settle()
    expect(writes()).toEqual([['projects:removeAccess', 'keep_as_viewer']])
  })

  it('moves the choice to Reassign when the answer it shows again refuses Keep as Viewer', async () => {
    await open()
    preview = async () =>
      answer({ keep: { allowed: false, refusal: 'no permission to manage users on this project' } })
    await click(shellButton('Change to Viewer'))
    expect(windowText()).toContain('Access or tasks changed while this window was open.')
    const radios = [
      ...document.querySelectorAll<HTMLInputElement>('[data-access-removal] input[type="radio"]'),
    ]
    expect(radios.map((r) => r.checked)).toEqual([false, true])
    expect(shellButton('Reassign and remove')).toBeDefined()
    expect(writes()).toEqual([])
  })

  it('removes nothing and stays open when the check fails or cannot be read', async () => {
    for (const fails of [
      () => Promise.reject(new Error('offline')),
      async () => ({
        ...answer(),
        keep: { targets: [], changers: [], allowed: true, refusal: null },
      }),
    ]) {
      preview = fails
      const onClose = await open()
      await click(shellButton('Change to Viewer'))
      expect(onClose).not.toHaveBeenCalled()
      expect(window.showToast).toHaveBeenLastCalledWith(UNCHECKED, 'error')
      expect(shellButton('Change to Viewer')?.disabled).toBe(false)
    }
    expect(writes()).toEqual([])
  })

  it('closes with a sentence when the access is gone or the server refuses, and stays when it is too large', async () => {
    for (const [said, gone] of [
      ['Leo Berg no longer has this access. Nothing was changed.', { state: 'unavailable' }],
      ['Leo Berg no longer has this access. Nothing was changed.', answer({ pending: false })],
      [
        'Only organization admins can do that.',
        { state: 'refused', message: 'only organization admins can do that' },
      ],
    ] as const) {
      preview = async () => gone
      const onClose = await open()
      await click(shellButton('Change to Viewer'))
      expect(onClose).toHaveBeenCalled()
      expect(window.showToast).toHaveBeenLastCalledWith(
        said,
        gone.state === 'refused' ? 'error' : 'info',
      )
    }
    preview = async () => ({ state: 'too_large', message: 'a removal can check only so much' })
    const onClose = await open()
    await click(shellButton('Change to Viewer'))
    expect(onClose).not.toHaveBeenCalled()
    expect(window.showToast).toHaveBeenLastCalledWith('A removal can check only so much.', 'error')
    expect(writes()).toEqual([])
  })

  it('removes and leaves the tasks with a notice when the organization turned read-only for its admin', async () => {
    const onClose = await open()
    preview = async () =>
      answer({ leave_only: true, keep: { allowed: false }, reassign: { allowed: false } })
    await click(shellButton('Change to Viewer'))
    expect(onClose).toHaveBeenCalled()
    expect(writes()).toEqual([['projects:removeAccess', 'leave']])
    expect(window.showToast).toHaveBeenLastCalledWith(
      'Leo Berg can no longer see a task they are assigned to or reviewing. A project lead can reassign it.',
      'info',
    )
    // the store holds no one else's level; the requests say what changed
  })

  it('takes the plain removal when nobody loses sight of a task any more', async () => {
    const onClose = await open()
    preview = async () => answer({ tasks: 0, people: [], items: [], items_total: 0 })
    await click(shellButton('Change to Viewer'))
    expect(writes()).toEqual([['projects:removeAccess', 'leave']])
    expect(onClose).toHaveBeenCalled()
  })

  it.each([
    ['teamGrant', 'Change to Viewer'],
    ['deleteTeam', 'Keep as Viewer and delete'],
  ] as const)('stops %s when the last person drops out of the review', async (kind, save) => {
    await load({ viaTeam: true, invited: true })
    const change = { teamId: 'crew', label: 'Crew', orgId: snap.orgs[0].id }
    const onClose = await open(
      answer({ people: [{ ...answer().people[0], invitation_revision: 'shown' }] }),
      kind === 'teamGrant' ? { ...change, kind, projectId: work } : { ...change, kind },
    )
    preview = async () =>
      answer({
        tasks: 0,
        people: [],
        items: [],
        items_total: 0,
        projects: [],
        keep: { targets: [] },
      })
    await click(shellButton(save))
    expect(writes()).toEqual([])
    expect(onClose).not.toHaveBeenCalled()
    const notice = find('[data-access-removal-notice]')
    expect(document.activeElement).toBe(notice)
    expect(notice.textContent).toContain('The list of affected people changed.')
    expect(notice.textContent).toContain('Start the removal again')
    expect(windowText()).not.toMatch(/invitation recipient|Leo Berg|Ship it|0 tasks/i)
    await click(shellButton('Cancel'))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each(['new reviewer', 'replacement after a refused write'] as const)(
    'does not remove team access when editing pauses with a %s',
    async (when) => {
      await load({ viaTeam: true, invited: true })
      const leo = { ...answer().people[0], invitation_revision: 'shown' }
      const ada = { ...answer().people[0], id: 'ada-berg', name: 'Ada Berg' }
      const shown = answer({ people: [leo] })
      const onClose = await open(shown, {
        kind: 'teamGrant',
        teamId: 'crew',
        label: 'Crew',
        projectId: work,
        orgId: snap.orgs[0].id,
      })
      const refused = when === 'replacement after a refused write'
      if (refused) {
        await click(pickerButton())
        await click(find('[data-reassign-choice=""]'))
        refusal = new ConvexError({ code: 'rule', message: 'Editing is paused.' })
      }
      const paused = { allowed: false, refusal: 'Editing is paused.' }
      preview = async () =>
        refused && !writes().length
          ? shown
          : answer({
              leave_only: true,
              people: refused ? [ada] : [ada, leo],
              items: [
                ...(refused ? [] : shown.items),
                { ...shown.items[0], holder_id: ada.id, role: 'reviewer' },
              ],
              items_total: refused ? 1 : 2,
              keep: paused,
              reassign: paused,
            })
      await click(shellButton(refused ? 'Reassign and remove' : 'Change to Viewer'))
      expect(writes()).toEqual(refused ? [['projects:removeAccess', { reassign_to: null }]] : [])
      expect(onClose).not.toHaveBeenCalled()
      const notice = find('[data-access-removal-notice]')
      expect(notice.textContent).toContain('The list of affected people changed.')
      expect(notice.textContent).not.toContain('invitation recipient')
      expect(notice.textContent).toContain('Start the removal again')
      expect(shellButton('Cancel')?.disabled).toBe(false)
    },
  )

  it('stops a paused team removal when the last task becomes Done during the write', async () => {
    await load({ viaTeam: true, invited: true })
    const leo = { ...answer().people[0], invitation_revision: 'shown' }
    const ada = { ...answer().people[0], id: 'ada-berg', name: 'Ada Berg' }
    const shown = answer({
      people: [leo, ada],
      items: [...answer().items, { ...answer().items[0], holder_id: ada.id, role: 'reviewer' }],
      items_total: 2,
    })
    const onClose = await open(shown, {
      kind: 'teamGrant',
      teamId: 'crew',
      label: 'Crew',
      projectId: work,
      orgId: snap.orgs[0].id,
    })
    const paused = { allowed: false, refusal: 'Editing is paused.' }
    preview = async () =>
      answer({
        ...shown,
        leave_only: true,
        keep: paused,
        reassign: paused,
        ...(writes().length ? { tasks: 0, people: [], items: [], items_total: 0 } : {}),
      })
    refusal = new ConvexError({ code: 'rule', message: 'The list of affected people changed.' })
    await click(shellButton('Change to Viewer'))
    expect(writes()).toEqual([['projects:removeAccess', 'leave']])
    expect(network.mutation.mock.calls.at(-1)?.[1]).toMatchObject({
      expected_holders: ['leo', 'ada-berg'],
      expected_recipients: { leo: 'shown', 'ada-berg': null },
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(windowText()).toContain('The list of affected people changed.')
    expect(windowText()).toContain('Start the removal again')
    await click(shellButton('Cancel'))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('does not retry a refused team removal if a later check allows leaving tasks', async () => {
    await load({ viaTeam: true })
    const onClose = await open(answer(), {
      kind: 'teamGrant',
      teamId: 'crew',
      label: 'Crew',
      projectId: work,
      orgId: snap.orgs[0].id,
    })
    const paused = { allowed: false, refusal: 'Editing is paused.' }
    preview = async () =>
      writes().length ? answer({ leave_only: true, keep: paused, reassign: paused }) : answer()
    refusal = new ConvexError({ code: 'rule', message: 'The list of affected people changed.' })
    await click(shellButton('Change to Viewer'))
    expect(writes()).toEqual([['projects:removeAccess', 'keep_as_viewer']])
    expect(onClose).not.toHaveBeenCalled()
    expect(windowText()).toContain('Start the removal again')
  })

  it('lets an admin review and keep the remaining member with a corrected invitation', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    await load({ viaTeam: true, invited: true })
    const leo = { ...answer().people[0], invitation_revision: 'shown' }
    const ada = { ...answer().people[0], id: 'ada-berg', name: 'Ada Berg' }
    const onClose = await open(
      answer({
        people: [ada, leo],
        items: [...answer().items, { ...answer().items[0], holder_id: ada.id, role: 'reviewer' }],
        items_total: 2,
      }),
      { kind: 'deleteTeam', teamId: 'crew', label: 'Crew', orgId: snap.orgs[0].id },
    )
    preview = async () => answer({ people: [{ ...leo, invitation_revision: 'corrected' }] })
    await click(shellButton('Keep as Viewers and delete'))
    expect(writes()).toEqual([])
    const notice = find('[data-access-removal-notice]')
    expect(notice.textContent).toContain('The list of affected people changed.')
    expect(notice.textContent).toContain('The invitation recipient for Leo Berg changed.')
    expect(windowText()).not.toContain('Ada Berg')
    vi.setSystemTime(Date.now() + 1000)
    await click(shellButton('Keep as Viewer and delete'))
    expect(writes()).toEqual([['teams:deleteDeep', 'keep_as_viewer']])
    expect(network.mutation.mock.calls.at(-1)?.[1].expected_recipients).toEqual({
      leo: 'corrected',
    })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('asks again when the tasks changed, and ignores the click right after', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    await open()
    const changed = answer({
      tasks: 2,
      items: [
        ...answer().items,
        {
          task_id: 't9',
          num: 9,
          title: 'New since',
          project_id: work,
          holder_id: 'leo',
          role: 'assignee',
        },
      ],
      items_total: 2,
    })
    preview = async () => changed
    await click(shellButton('Change to Viewer'))
    expect(windowText()).toContain(
      'Access or tasks changed while this window was open. Check them and choose again.',
    )
    expect(windowText()).toContain('New since')
    expect(writes()).toEqual([])
    // a double click does not apply to the answer nobody has read yet
    await click(shellButton('Change to Viewer'))
    expect(reads('accessRemovals:preview')).toHaveLength(1)
    vi.setSystemTime(Date.now() + 1000)
    await click(shellButton('Change to Viewer'))
    expect(writes()).toEqual([['projects:removeAccess', 'keep_as_viewer']])
  })

  it('asks again when the holders of tasks it does not list or what they can still change differ', async () => {
    // Ada's task sits in a project the caller cannot see, so the window
    // names her and counts the task without listing it
    const leo = answer().people[0]
    const ada = { id: 'ada-berg', name: 'Ada Berg', kind: 'person', org_role: 'user' } as const
    const shown = answer({ people: [leo, ada], tasks: 2, hidden: 1 })
    for (const now of [
      // that task went from Ada to Carl, whom Keep as Viewer would grant Viewer
      answer({ people: [leo, { ...ada, id: 'carl', name: 'Carl Berg' }], tasks: 2, hidden: 1 }),
      // Ada can still change Work once the access is gone
      answer({
        people: [leo, ada],
        tasks: 2,
        hidden: 1,
        keep: { changers: [{ id: 'ada-berg', projects: [work], more: 0 }] },
      }),
    ]) {
      preview = async () => now
      const onClose = await open(shown)
      await click(shellButton('Change to Viewer'))
      expect(windowText()).toContain(
        'Access or tasks changed while this window was open. Check them and choose again.',
      )
      expect(onClose).not.toHaveBeenCalled()
    }
    expect(writes()).toEqual([])
  })

  it.each([
    ['teamGrant', 'Change to Viewer', 'keep_as_viewer'],
    ['deleteTeam', 'Reassign and delete', { reassign_to: null }],
  ] as const)('rechecks an unlisted holder’s invitation for %s', async (kind, save, held) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    await load({ viaTeam: true })
    const change = { teamId: 'crew', label: 'Crew', orgId: snap.orgs[0].id }
    const shown = (revision: string) =>
      answer({
        people: [
          ...answer().people,
          { ...answer().people[0], id: 'ada', name: 'Ada Berg', invitation_revision: revision },
        ],
        tasks: 2,
        hidden: 1,
      })
    const onClose = await open(
      shown('original'),
      kind === 'teamGrant' ? { ...change, kind, projectId: work } : { ...change, kind },
    )
    if (kind === 'deleteTeam') {
      await click(pickerButton())
      await click(find('[data-reassign-choice=""]'))
    }
    preview = async () => shown('corrected')
    await click(shellButton(save))
    expect(writes()).toEqual([])
    expect(onClose).not.toHaveBeenCalled()
    const notice = find('[data-access-removal-notice]')
    expect(notice.textContent).toContain('The invitation recipient for Ada Berg changed.')
    expect(document.activeElement).toBe(notice)
    await click(shellButton(save))
    expect(writes()).toEqual([])
    vi.setSystemTime(Date.now() + 1000)
    await click(shellButton(save))
    expect(network.mutation.mock.calls.at(-1)?.[1]).toMatchObject({
      on_held_tasks: held,
      expected_holders: ['leo', 'ada'],
      expected_recipients: { leo: null, ada: 'corrected' },
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('names all holders of hidden tasks and warns only about changed invitation recipients', async () => {
    await load({ viaTeam: true, lead: false })
    const leo = answer().people[0]
    const names = ['Ada Berg', 'Ben Holm', 'Cara Lee', 'Dan Park']
    const shown = (revision: string) =>
      answer({
        people: [
          ...names.map((name) => ({
            ...leo,
            id: name.toLowerCase().replace(' ', '-'),
            name,
            invitation_revision: revision,
          })),
          leo,
        ],
        tasks: 5,
        hidden: 5,
        items: [],
        items_total: 0,
        reassign: { allowed: false, refusal: 'no write access to this project', permitted: false },
      })
    await open(shown('original'), {
      kind: 'deleteTeam',
      teamId: 'crew',
      label: 'Crew',
      orgId: snap.orgs[0].id,
    })
    const checkHolders = () => {
      expect(windowText()).toContain('5 people are assigned to or reviewing 5 tasks in Work.')
      const details = find('[aria-label="Affected people and tasks"]')
      for (const name of [...names, 'Leo Berg']) expect(details.textContent).toContain(name)
      expect(details.textContent).toContain("5 tasks in projects you can't see")
      expect(windowText()).not.toContain('Ship it')
    }
    checkHolders()
    preview = async () => shown('corrected')
    await click(shellButton('Keep as Viewers and delete'))
    expect(writes()).toEqual([])
    checkHolders()
    const notice = find('[data-access-removal-notice]')
    expect(document.activeElement).toBe(notice)
    for (const name of names) expect(notice.textContent).toContain(name)
    expect(notice.textContent).not.toContain('Leo Berg')
  })

  const invitedAda = (revision: string) => {
    const page = batch(['Ada Berg'])
    if (page.state !== 'ready') throw new Error('Missing Ada')
    return {
      ...page,
      rows: [{ ...page.rows[0], pending: true, invitation_revision: revision }],
    }
  }

  it.each([
    ['userGrant', 'editing pauses'],
    ['teamMember', 'editing pauses'],
    ['teamGrant', 'editing pauses'],
    ['userGrant', 'the last task becomes Done'],
    ['teamMember', 'editing pauses during reassignment'],
  ] as const)(
    'checks the chosen invitation through the %s write that leaves tasks when %s',
    async (kind, when) => {
      if (kind !== 'userGrant') await load({ viaTeam: true })
      const onClose = await open(
        answer(),
        kind === 'userGrant'
          ? leoGrant()
          : kind === 'teamMember'
            ? { kind, teamId: 'crew', userId: 'leo', orgId: snap.orgs[0].id }
            : { kind, teamId: 'crew', projectId: work },
      )
      choices = async () => invitedAda('original')
      await click(pickerButton())
      await click(find('[data-reassign-choice="ada-berg"]'))
      const done = when === 'the last task becomes Done'
      const retry = when === 'editing pauses during reassignment'
      const paused = { allowed: false, refusal: 'Editing is paused.' }
      preview = async () => {
        if (retry && !writes().length)
          return answer({ reassign: { holder_eligible: true, holder_revision: 'original' } })
        const changed = writes().at(-1)?.[1] === 'leave'
        return done
          ? answer({
              tasks: 0,
              people: [],
              items: [],
              items_total: 0,
              reassign: {
                holder_eligible: true,
                holder_revision: changed ? 'corrected' : 'original',
              },
            })
          : answer({
              leave_only: true,
              keep: paused,
              reassign: { ...paused, holder_eligible: false, holder_changed: changed || undefined },
            })
      }
      if (retry)
        network.mutation.mockRejectedValueOnce(
          new ConvexError({ code: 'rule', message: 'Editing is paused.' }),
        )
      refusal = new ConvexError({ code: 'rule', message: 'The invitation recipient changed.' })
      await click(shellButton('Reassign and remove'))
      const mutation = kind === 'teamMember' ? 'teams:removeMember' : 'projects:removeAccess'
      expect(writes()).toEqual([
        ...(retry ? [[mutation, { reassign_to: 'ada-berg' }]] : []),
        [mutation, 'leave'],
      ])
      expect(network.mutation.mock.calls.at(-1)?.[1]).toMatchObject({
        expected_taker: 'ada-berg',
        expected_recipients: { 'ada-berg': 'original' },
        ...(kind === 'teamGrant' && { expected_holders: ['leo'] }),
      })
      expect(onClose).not.toHaveBeenCalled()
      expect(windowText()).toContain('The invitation recipient for Ada Berg changed.')
      expect(windowText()).toContain('Only Cancel is available.')
    },
  )

  it.each([
    ['before saving', false, false],
    ['after a refused write', true, true],
  ] as const)(
    'does not switch to leaving tasks when the chosen recipient changes and editing pauses %s',
    async (_, refused, holderChanged) => {
      await load({ viaTeam: true, invited: true })
      const leo = { ...answer().people[0], invitation_revision: 'shown' }
      const onClose = await open(answer({ people: [leo] }), {
        kind: 'teamGrant',
        teamId: 'crew',
        label: 'Crew',
        projectId: work,
        orgId: snap.orgs[0].id,
      })
      choices = async () => invitedAda('original')
      await click(pickerButton())
      await click(find('[data-reassign-choice="ada-berg"]'))
      if (refused)
        refusal = new ConvexError({ code: 'rule', message: 'The invitation recipient changed.' })
      preview = async () =>
        refused && !writes().length
          ? answer({
              people: [leo],
              reassign: { holder_eligible: true, holder_revision: 'original' },
            })
          : answer({
              leave_only: true,
              people: [holderChanged ? { ...leo, invitation_revision: 'corrected' } : leo],
              keep: { allowed: false, refusal: 'editing is paused' },
              reassign: {
                allowed: false,
                refusal: 'editing is paused',
                holder_eligible: false,
                holder_changed: true,
              },
            })
      await click(shellButton('Reassign and remove'))
      expect(writes()).toEqual(
        refused ? [['projects:removeAccess', { reassign_to: 'ada-berg' }]] : [],
      )
      expect(onClose).not.toHaveBeenCalled()
      const notice = find('[data-access-removal-notice]')
      expect(document.activeElement).toBe(notice)
      expect(notice.textContent).toContain('The invitation recipient for Ada Berg changed.')
      if (holderChanged)
        expect(notice.textContent).toContain('The invitation recipient for Leo Berg changed.')
      else expect(notice.textContent).not.toContain('Leo Berg')
      expect(notice.textContent).toContain('Only Cancel is available.')
      expect(notice.textContent).not.toMatch(/choose|Unassigned|can no longer take/i)
      expect(pickerButton().disabled).toBe(true)
      expect(shellButton('Reassign and remove')?.disabled).toBe(true)
      await click(shellButton('Cancel'))
      expect(onClose).toHaveBeenCalledOnce()
    },
  )

  it.each(['permission', 'read-only'] as const)(
    'offers only Cancel when Keep as Viewer was the last choice and is lost (%s)',
    async (reason) => {
      await load({ viaTeam: true, invited: true })
      const leo = { ...answer().people[0], invitation_revision: 'shown' }
      const reassign = { allowed: false, permitted: false, refusal: 'no write access' }
      const onClose = await open(answer({ people: [leo], reassign }), {
        kind: 'teamGrant',
        teamId: 'crew',
        label: 'Crew',
        projectId: work,
        orgId: snap.orgs[0].id,
      })
      const paused = reason === 'read-only'
      preview = async () =>
        answer({
          leave_only: paused,
          people: [paused ? { ...leo, invitation_revision: 'corrected' } : leo],
          keep: { allowed: false, refusal: paused ? 'editing is paused' : 'no permission' },
          reassign,
        })
      await click(shellButton('Change to Viewer'))
      expect(writes()).toEqual([])
      expect(onClose).not.toHaveBeenCalled()
      const notice = find('[data-access-removal-notice]')
      if (paused)
        expect(notice.textContent).toContain('The invitation recipient for Leo Berg changed.')
      expect(notice.textContent).toContain('Only Cancel is available.')
      expect(notice.textContent).not.toMatch(
        /choose|Unassigned|before saving|Reassign is no longer/i,
      )
      expect(pickerButton().disabled).toBe(true)
      expect(shellButton('Change to Viewer')?.disabled).toBe(true)
      expect(shellButton('Cancel')?.disabled).toBe(false)
    },
  )

  it('stops a handover to a changed recipient even if no tasks still need it', async () => {
    const onClose = await open()
    choices = async () => invitedAda('original')
    await click(pickerButton())
    await click(find('[data-reassign-choice="ada-berg"]'))
    preview = async () =>
      answer({
        tasks: 0,
        items: [],
        items_total: 0,
        people: [],
        reassign: { holder_eligible: true, holder_changed: true, holder_revision: 'corrected' },
      })
    await click(shellButton('Reassign and remove'))
    expect(writes()).toEqual([])
    expect(onClose).not.toHaveBeenCalled()
    const notice = find('[data-access-removal-notice]')
    expect(notice.textContent).toContain('The invitation recipient for Ada Berg changed.')
    expect(notice.textContent).toContain('Only Cancel is available.')
    expect(document.activeElement).toBe(notice)
    expect(windowText()).not.toMatch(/Unassigned|choose|0 tasks/i)
    await click(shellButton('Cancel'))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each(['before saving', 'during the write'])(
    'requires a fresh Reassign choice when the invitation changes %s',
    async (when) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      onTestFinished(() => {
        vi.useRealTimers()
      })
      await load({ ada: true })
      const onClose = await open()
      let revision = 'original'
      choices = async () => invitedAda(revision)
      const pick = async () => {
        await click(pickerButton())
        await click(find('[data-reassign-choice="ada-berg"]'))
      }
      await pick()
      const refused = when === 'during the write'
      if (refused) {
        refusal = new ConvexError({ code: 'rule', message: 'The invitation recipient changed.' })
      }
      revision = 'corrected'
      preview = async (args) =>
        answer({
          reassign: {
            holder_eligible: args.reassign_to === 'ada-berg',
            holder_revision: refused && !writes().length ? 'original' : revision,
          },
        })
      await click(shellButton('Reassign and remove'))
      expect(writes()).toHaveLength(refused ? 1 : 0)
      const checks = reads('accessRemovals:preview')
      expect(checks).toHaveLength(refused ? 2 : 1)
      for (const check of checks)
        expect(check).toMatchObject({
          reassign_to: 'ada-berg',
          expected_holder_revision: 'original',
        })
      if (refused)
        expect(network.mutation.mock.calls.at(-1)?.[1].expected_recipients).toEqual({
          leo: null,
          'ada-berg': 'original',
        })
      expect(onClose).not.toHaveBeenCalled()
      expect(windowText()).toContain('The invitation recipient for Ada Berg changed.')
      expect(windowText()).not.toContain('can no longer take')
      expect(pickerButton().getAttribute('aria-label')).toBe('New assignee: Unassigned')
      expect(shellButton('Reassign and remove')?.disabled).toBe(true)
      refusal = null
      vi.setSystemTime(Date.now() + 1000)
      await pick()
      await click(shellButton('Reassign and remove'))
      expect(network.mutation.mock.calls.at(-1)?.[1]).toMatchObject({
        expected_taker: 'ada-berg',
        expected_recipients: { leo: null, 'ada-berg': 'corrected' },
        on_held_tasks: { reassign_to: 'ada-berg' },
      })
      expect(onClose).toHaveBeenCalled()
    },
  )

  it.each([false, true])('drops an ineligible choice (recipient changed: %s)', async (changed) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    await load({ ada: true })
    await open()
    choices = async () => invitedAda('original')
    await click(pickerButton())
    await click(find('[data-reassign-choice="ada-berg"]'))
    expect(pickerButton().getAttribute('aria-label')).toBe('New assignee: Ada Berg')
    preview = async () =>
      answer({ reassign: { holder_eligible: false, ...(changed && { holder_changed: true }) } })
    await click(shellButton('Reassign and remove'))
    // a live region the window held from the start says who was dropped
    const notice = find('[data-access-removal-notice]')
    expect(notice.getAttribute('role')).toBe('status')
    expect(document.activeElement).toBe(notice)
    if (changed)
      expect(notice.textContent).toContain('The invitation recipient for Ada Berg changed.')
    else {
      expect(notice.textContent).toContain('Access or tasks changed')
      expect(notice.textContent).not.toContain('invitation recipient')
    }
    expect(notice.textContent).toContain(
      'Ada Berg can no longer take the task. Choose someone else or Unassigned.',
    )
    expect(reads('accessRemovals:preview').at(-1)).toMatchObject({
      reassign_to: 'ada-berg',
      expected_holder_revision: 'original',
    })
    expect(pickerButton().getAttribute('aria-label')).toBe('New assignee: Unassigned')
    // the Unassigned the window fell back to is no choice until made
    vi.setSystemTime(Date.now() + 1000)
    expect(shellButton('Reassign and remove')?.disabled).toBe(true)
    await click(pickerButton())
    await click(find('[data-reassign-choice=""]'))
    expect(notice.textContent).not.toContain('Ada Berg')
    expect(writes()).toEqual([])
    preview = async () => answer()
    await click(shellButton('Reassign and remove'))
    expect(writes()).toEqual([['projects:removeAccess', { reassign_to: null }]])
  })

  it.each([true, false])(
    'offers only remaining choices when Reassign becomes unavailable (recipient changed: %s)',
    async (changed) => {
      await load({ viaTeam: true, invited: true })
      const shown = answer({ people: [{ ...answer().people[0], invitation_revision: 'shown' }] })
      const onClose = await open(shown, {
        kind: 'teamGrant',
        teamId: 'crew',
        label: 'Crew',
        projectId: work,
        orgId: snap.orgs[0].id,
      })
      choices = async () => invitedAda('original')
      await click(pickerButton())
      await click(find('[data-reassign-choice="ada-berg"]'))
      preview = async () =>
        answer({
          people: [{ ...answer().people[0], invitation_revision: 'corrected' }],
          reassign: {
            allowed: false,
            permitted: false,
            refusal: 'no write access to this project',
            holder_eligible: false,
            ...(changed && { holder_changed: true }),
          },
        })
      await click(shellButton('Reassign and remove'))
      const notice = find('[data-access-removal-notice]')
      expect(notice.textContent).toContain('The invitation recipient for Leo Berg changed.')
      if (changed)
        expect(notice.textContent).toContain('The invitation recipient for Ada Berg changed.')
      else expect(notice.textContent).not.toContain('Ada Berg')
      expect(notice.textContent).toContain('Reassign is no longer available.')
      expect(notice.textContent).toContain('Keep as Viewer or Cancel')
      expect(notice.textContent).not.toMatch(/can no longer take|Unassigned/)
      expect(pickerButton().disabled).toBe(true)
      expect(pickerButton().getAttribute('aria-label')).toBe('New assignee: Unassigned')
      expect(shellButton('Change to Viewer')?.disabled).toBe(false)
      expect(onClose).not.toHaveBeenCalled()
      expect(writes()).toEqual([])
    },
  )

  it('only offers Cancel when a Viewer grant can no longer be removed with Reassign', async () => {
    const keep = {
      offered: false,
      allowed: false,
      refusal: 'a Viewer grant cannot be kept as Viewer; leave the tasks or reassign them',
    }
    await open(answer({ keep }))
    await click(pickerButton())
    await click(find('[data-reassign-choice="ada-berg"]'))
    preview = async () =>
      answer({
        keep,
        reassign: {
          allowed: false,
          permitted: false,
          refusal: 'no write access to this project',
          holder_eligible: false,
        },
      })
    await click(shellButton('Reassign and remove'))
    const notice = find('[data-access-removal-notice]')
    expect(notice.textContent).toContain('Cancel')
    expect(notice.textContent).not.toMatch(/Keep as Viewer|choose again|Unassigned|Ada Berg/)
    expect(pickerButton().disabled).toBe(true)
    expect(shellButton('Reassign and remove')?.disabled).toBe(true)
    expect(shellButton('Cancel')?.disabled).toBe(false)
    expect(writes()).toEqual([])
  })

  it('hands the tasks to the chosen person the server accepts', async () => {
    await load({ ada: true })
    const onClose = await open()
    await click(pickerButton())
    await click(find('[data-reassign-choice="ada-berg"]'))
    preview = async () => answer({ reassign: { holder_eligible: true } })
    await click(shellButton('Reassign and remove'))
    expect(reads('accessRemovals:preview').at(-1)).toMatchObject({
      reassign_to: 'ada-berg',
      expected_holder_revision: null,
    })
    expect(writes()).toEqual([['projects:removeAccess', { reassign_to: 'ada-berg' }]])
    expect(onClose).toHaveBeenCalled()
  })

  it('restores focus when a refused write cannot be checked again', async () => {
    const onClose = await open()
    refusal = new ConvexError({ code: 'rule', message: 'The invitation recipient changed.' })
    let fail = (_: unknown) => {}
    preview = async () => (writes().length ? new Promise((_, reject) => (fail = reject)) : answer())
    const button = shellButton('Change to Viewer')
    button?.focus()
    await act(async () => {
      button?.click()
      button?.blur()
    })
    expect(shellButton('Saving…')?.disabled).toBe(true)
    expect(document.activeElement).toBe(document.body)
    await act(async () => fail(new Error('offline')))
    expect(onClose).not.toHaveBeenCalled()
    expect(shellButton('Change to Viewer')?.disabled).toBe(false)
    expect(document.activeElement).toBe(button)
  })

  it('reads the preview again after a refused write: stays with a new answer, closes on a refusal', async () => {
    let onClose = await open()
    refusal = new ConvexError({ code: 'rule', message: 'refused', reason: 'held_tasks' })
    preview = async (args) =>
      args.reassign_to === undefined && writes().length > 0
        ? answer({ tasks: 1, items: [{ ...answer().items[0], title: 'Still held' }] })
        : answer()
    await click(shellButton('Change to Viewer'))
    expect(onClose).not.toHaveBeenCalled()
    expect(writes()).toEqual([['projects:removeAccess', 'keep_as_viewer']])
    expect(windowText()).toContain('Still held')
    onClose = await open()
    preview = async () =>
      writes().length > 1
        ? { state: 'refused', message: 'This organization is read-only.' }
        : answer()
    await click(shellButton('Change to Viewer'))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('the Reassign picker', () => {
  it('reads one batch when it opens, none with the window, and drops them when it closes', async () => {
    await open()
    expect(reads('accessRemovals:reassignChoices')).toEqual([])
    await click(pickerButton())
    expect(reads('accessRemovals:reassignChoices')).toEqual([
      {
        org_id: snap.orgs[0].id,
        change: { kind: 'user_grant', project_id: work, user_id: 'leo', expected_recipient: null },
      },
    ])
    expect(pickerNames()).toEqual(['Unassigned', 'Ada Berg', 'Dan Berg'])
    await click(find('[data-reassign-choice=""]'))
    expect(pickerButton().getAttribute('aria-label')).toBe('New assignee: Unassigned')
    // Reassign is chosen with the pick
    expect(shellButton('Reassign and remove')).toBeDefined()
    await click(pickerButton())
    expect(reads('accessRemovals:reassignChoices')).toHaveLength(2)
  })

  it('starts again for a settled search, and keeps the chosen person named when a search does not hold them', async () => {
    choices = async (args) =>
      args.search === 'zz'
        ? batch([])
        : args.search === 'dan'
          ? batch(['Dan Berg'])
          : batch(['Ada Berg', 'Dan Berg'])
    await open()
    await click(pickerButton())
    await click(find('[data-reassign-choice="ada-berg"]'))
    await click(pickerButton())
    await type(find<HTMLInputElement>('[data-reassign-search]'), 'dan')
    await rest()
    expect(reads('accessRemovals:reassignChoices').at(-1)).toMatchObject({ search: 'dan' })
    expect(pickerNames()).toEqual(['Unassigned', 'Dan Berg'])
    await type(find<HTMLInputElement>('[data-reassign-search]'), 'zz')
    await rest()
    expect(pickerText()).toContain('No one matches.')
    expect(pickerButton().getAttribute('aria-label')).toBe('New assignee: Ada Berg')
  })

  it('loads more after the last batch, says when a batch stopped, and never reads a stopped batch as no match', async () => {
    choices = async (args) =>
      args.after === undefined
        ? batch(['Ada Berg'], 'one', true)
        : args.after === 'one'
          ? batch([], 'two', true)
          : batch(['Dan Berg'])
    await open()
    await click(pickerButton())
    expect(pickerText()).toContain('Showing the people found so far.')
    await click(find('[data-reassign-more]'))
    expect(reads('accessRemovals:reassignChoices').at(-1)).toMatchObject({ after: 'one' })
    expect(pickerText()).not.toContain('No one matches.')
    expect(pickerText()).toContain('Load more')
    await click(find('[data-reassign-more]'))
    expect(pickerNames()).toEqual(['Unassigned', 'Ada Berg', 'Dan Berg'])
    expect(pickerText()).not.toContain('Load more')
  })

  it('says why it lists nobody, and offers Try again after a failure', async () => {
    for (const [held, said] of [
      [{ state: 'not_ready' }, "People can't be listed yet."],
      [
        { state: 'refused', message: 'no write access to this project' },
        'No write access to this project.',
      ],
      [{ state: 'unavailable' }, 'This removal can no longer be checked.'],
    ] as const) {
      choices = async () => held
      await open()
      await click(pickerButton())
      expect(find('[data-reassign-held]').textContent).toBe(said)
      expect(pickerText()).not.toContain('No one matches.')
    }
    choices = () => Promise.reject(new Error('offline'))
    await open()
    await click(pickerButton())
    const alert = find('[data-reassign-people] [role="alert"]')
    expect(alert.textContent).toContain("Couldn't load people.")
    choices = async () => batch(['Ada Berg'])
    const before = reads('accessRemovals:reassignChoices').length
    await click([...alert.querySelectorAll('button')].find((b) => b.textContent === 'Try again'))
    expect(reads('accessRemovals:reassignChoices')).toHaveLength(before + 1)
    expect(pickerNames()).toEqual(['Unassigned', 'Ada Berg'])
  })

  it('says why a Load more lists nobody, rather than a failure that Try again repeats', async () => {
    choices = async (args) =>
      args.after === undefined
        ? batch(['Ada Berg'], 'one')
        : { state: 'refused', message: 'no write access to this project' }
    await open()
    await click(pickerButton())
    await click(find('[data-reassign-more]'))
    expect(find('[data-reassign-held]').textContent).toBe('No write access to this project.')
    expect(pickerText()).not.toContain("Couldn't load people.")
    expect(pickerNames()).toEqual(['Unassigned', 'Ada Berg'])
  })

  it('asks for a search past 500 people', async () => {
    let n = 0
    choices = async () =>
      batch(
        Array.from({ length: 25 }, () => `Person ${String(n++).padStart(3, '0')}`),
        `c${n}`,
      )
    await open()
    await click(pickerButton())
    for (let i = 1; i < 20; i++) await click(find('[data-reassign-more]'))
    expect(pickerNames()).toHaveLength(501)
    expect(pickerText()).toContain('Search to narrow the list.')
    expect(document.querySelector('[data-reassign-more]')).toBeNull()
  })

  it('clears the search on Escape, then closes the list, never the window', async () => {
    const onClose = await open()
    await click(pickerButton())
    const search = find<HTMLInputElement>('[data-reassign-search]')
    search.focus()
    await type(search, 'da')
    const pressEscape = async () => {
      await act(async () =>
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        ),
      )
      await settle()
    }
    await pressEscape()
    expect(document.querySelector('[data-reassign-people]')).not.toBeNull()
    expect(find<HTMLInputElement>('[data-reassign-search]').value).toBe('')
    await pressEscape()
    expect(document.querySelector('[data-reassign-people]')).toBeNull()
    expect(document.querySelector('[data-access-removal]')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('the removal window on a phone', () => {
  it('keeps its Back step through a Cancel pressed while it saves, and Back closes it after a refused save', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    )
    // the page's history and the layers' listener, as main.tsx and App add them
    const pageHistory = await import('../lib/pageHistory')
    const removeHistory = pageHistory.installPageHistory()
    onTestFinished(pageHistory.listenBackLayers())
    onTestFinished(removeHistory)
    history.pushState(null, '', '/before')
    history.pushState(null, '', '/settings')
    let refuse = (_: unknown) => {}
    network.mutation.mockImplementation((_ref, args) =>
      args.on_held_tasks === undefined
        ? Promise.resolve(null)
        : new Promise((_, reject) => {
            refuse = reject
          }),
    )
    const onClose = await open()
    expect(history.state?.qivoLayer).toBeTruthy()
    await click(shellButton('Change to Viewer'))
    // Cancel while the removal saves is refused, and the Back step stays
    await click(shellButton('Cancel'))
    expect(onClose).not.toHaveBeenCalled()
    expect(history.state?.qivoLayer).toBeTruthy()
    // the server refuses for another reason, so the window stays open
    await act(async () =>
      refuse(new ConvexError({ code: 'rule', message: 'refused', reason: 'held_tasks' })),
    )
    await settle()
    expect(document.querySelector('[data-access-removal]')).toBeTruthy()
    // and Back closes the window, not the page
    await act(async () => {
      history.back()
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    await settle()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(location.pathname).toBe('/settings')
  })

  it('closes the open picker on Back before the window', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    )
    const pageHistory = await import('../lib/pageHistory')
    const removeHistory = pageHistory.installPageHistory()
    onTestFinished(pageHistory.listenBackLayers())
    onTestFinished(removeHistory)
    history.pushState(null, '', '/before')
    history.pushState(null, '', '/settings')
    const onClose = await open()
    await click(pickerButton())
    expect(document.querySelector('[data-reassign-people]')).not.toBeNull()
    await act(async () => {
      history.back()
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    await settle()
    expect(document.querySelector('[data-reassign-people]')).toBeNull()
    expect(document.querySelector('[data-access-removal]')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('the press on the Settings pages', () => {
  /* Renders `page` on the live store, as Settings does. */
  async function show(page: () => React.ReactNode) {
    const version = await import('../store/usePlannerVersion')
    function Live() {
      version.usePlannerVersion()
      return page()
    }
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Live />
        </TooltipProvider>,
      ),
    )
    await settle()
  }
  const press = async (button: HTMLButtonElement | null | undefined) => {
    if (!button) throw new Error('Missing button')
    button.focus()
    await act(async () => button.click())
    await settle()
  }
  const remove = (id: string) =>
    document.querySelector<HTMLButtonElement>(
      `[data-project-access-user="${id}"] [data-project-access-remove]`,
    )
  async function projectPage() {
    const settings = await import('./settings/ProjectSettings')
    await show(() => <settings.ProjectPage project={work} setPage={vi.fn()} />)
  }

  it('keeps the recipient from the project removal press through the task review and write', async () => {
    await load({ invited: true })
    const leo = snap.profiles.find((p) => p.id === 'leo')
    if (!leo) throw new Error('missing Leo')
    await projectPage()
    await act(async () => {
      remove('leo')?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    leo.invitation_revision = 'corrected'
    await act(async () => deliver({ ...snap, delivered_at: '2026-09-15T09:00:00.000Z' }))
    await press(remove('leo'))
    await click(shellButton('Change to Viewer'))
    expect(reads('accessRemovals:preview')).toMatchObject([
      { change: { user_id: 'leo', expected_recipient: 'shown' } },
      { change: { user_id: 'leo', expected_recipient: 'shown' } },
    ])
    expect(network.mutation.mock.calls.at(-1)?.[1]).toMatchObject({
      user_id: 'leo',
      expected_recipient: 'shown',
      on_held_tasks: 'keep_as_viewer',
    })
  })

  it('requires a new confirmation when a team member’s invitation changes between presses', async () => {
    await load({ viaTeam: true, invited: true })
    const leo = snap.profiles.find((p) => p.id === 'leo')
    if (!leo) throw new Error('missing Leo')
    const settings = await import('./settings/TeamSettings')
    await show(() => <settings.TeamPage teamId="crew" setPage={vi.fn()} />)
    const button = () => find<HTMLButtonElement>('[data-team-member-remove]')
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    preview = async () => answer({ tasks: 0, items: [], items_total: 0, people: [] })
    await press(button())
    leo.invitation_revision = 'corrected'
    await act(async () => deliver({ ...snap, delivered_at: '2026-09-15T09:00:00.000Z' }))
    vi.setSystemTime(Date.now() + CONFIRM_IGNORE_MS)
    await press(button())
    expect(reads('accessRemovals:preview')).toEqual([])
    vi.setSystemTime(Date.now() + CONFIRM_IGNORE_MS)
    await press(button())
    expect(reads('accessRemovals:preview')).toMatchObject([
      { change: { user_id: 'leo', expected_recipient: 'corrected' } },
    ])
    expect(network.mutation.mock.calls.at(-1)?.[1]).toMatchObject({
      profile_id: 'leo',
      expected_recipient: 'corrected',
      on_held_tasks: 'leave',
    })
  })

  it.each([
    [
      "a person's grant",
      {},
      async () => {
        await projectPage()
        return () => remove('leo')
      },
    ],
    [
      'a team member',
      { viaTeam: true },
      async () => {
        const settings = await import('./settings/TeamSettings')
        await show(() => <settings.TeamPage teamId="crew" setPage={vi.fn()} />)
        return () =>
          document.querySelector<HTMLButtonElement>(
            '[data-settings-team-member="leo"] [data-team-member-remove]',
          )
      },
    ],
    [
      'a team',
      { viaTeam: true },
      async () => {
        const settings = await import('./settings/TeamSettings')
        await show(() => <settings.OrgTeamsPage setPage={vi.fn()} />)
        return () =>
          document.querySelector<HTMLButtonElement>('[data-team-row="crew"] [data-team-delete]')
      },
    ],
  ])(
    'shows that removing %s is being checked, and sends nothing on a second press',
    async (_, options, page) => {
      await load(options)
      vi.useFakeTimers({ toFake: ['Date'] })
      onTestFinished(() => {
        vi.useRealTimers()
      })
      let answered: (value: unknown) => void = () => {}
      preview = () => new Promise((resolve) => (answered = resolve))
      const control = await page()
      await press(control())
      // a member's Remove and a team's Delete ask for a second click
      if (!reads('accessRemovals:preview').length) {
        vi.setSystemTime(Date.now() + CONFIRM_IGNORE_MS)
        await press(control())
      }
      expect(reads('accessRemovals:preview')).toHaveLength(1)
      const busy = control()
      expect(busy?.disabled).toBe(true)
      expect(busy?.getAttribute('aria-busy')).toBe('true')
      await act(async () => busy?.click())
      await settle()
      expect(reads('accessRemovals:preview')).toHaveLength(1)
      await act(async () => answered(answer()))
      await settle()
      expect(document.querySelector('[data-access-removal]')).not.toBeNull()
      expect(control()?.disabled).toBe(false)
      expect(writes()).toEqual([])
    },
  )

  it('says so and sends nothing when another row is pressed while a removal is being checked', async () => {
    await load({ ada: true })
    let answered: (value: unknown) => void = () => {}
    preview = () => new Promise((resolve) => (answered = resolve))
    await projectPage()
    await press(remove('leo'))
    expect(remove('ada-berg')?.disabled).toBe(false)
    await press(remove('ada-berg'))
    expect(window.showToast).toHaveBeenLastCalledWith(
      'Another removal is still being checked. Try again once it finishes.',
      'info',
    )
    expect(reads('accessRemovals:preview')).toHaveLength(1)
    await act(async () => answered(answer()))
    await settle()
    expect(windowText()).toContain('Leo Berg is assigned to or reviewing 1 task')
    expect(writes()).toEqual([])
  })

  it("gives focus to the row's own Remove after Change to Viewer, and to the next row's once the row leaves", async () => {
    await load({ ada: true })
    await projectPage()
    await press(remove('leo'))
    await press(shellButton('Change to Viewer'))
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    // the store holds no one else's level; the requests say what changed
    expect(document.activeElement).toBe(remove('leo'))
    // his grant is Viewer now, which Keep as Viewer cannot keep; Ada is
    // listed before Leo, so she is the row before his
    preview = async () =>
      answer({
        keep: {
          offered: false,
          allowed: false,
          refusal: 'a Viewer grant cannot be kept as Viewer; leave the tasks or reassign them',
        },
      })
    await press(remove('leo'))
    await press(shellButton('Reassign and remove'))
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    expect(remove('leo')).toBeNull()
    expect(document.activeElement).toBe(remove('ada-berg'))
  })

  it('gives focus to the empty list once someone else removed the access meanwhile', async () => {
    // no lead, so the list of individual users empties
    await load({ lead: false })
    await projectPage()
    await press(remove('leo'))
    snap.access = snap.access.filter((a) => a.profile_id !== 'leo')
    await act(async () => deliver({ ...snap, delivered_at: '2026-09-15T09:00:00.000Z' }))
    preview = async () => ({ state: 'ok', ...answer(), pending: false })
    await press(shellButton('Change to Viewer'))
    expect(window.showToast).toHaveBeenCalledWith(
      'Leo Berg no longer has this access. Nothing was changed.',
      'info',
    )
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    expect(document.activeElement?.textContent).toBe('No individual users added.')
  })

  it('gives focus back to the pressed Remove when the check fails, and removes nothing', async () => {
    await load({ ada: true })
    await projectPage()
    preview = () => Promise.reject(new Error('offline'))
    await press(remove('leo'))
    expect(window.showToast).toHaveBeenLastCalledWith(UNCHECKED, 'error')
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    expect(writes()).toEqual([])
    expect(document.activeElement).toBe(remove('leo'))
  })

  it.each([
    [
      "a person's grant",
      { ada: true },
      async () => {
        await projectPage()
        return { press: remove('leo'), left: () => remove('leo'), next: () => remove('ada-berg') }
      },
    ],
    [
      'a team member',
      { viaTeam: true },
      async () => {
        const settings = await import('./settings/TeamSettings')
        await show(() => <settings.TeamPage teamId="crew" setPage={vi.fn()} />)
        const row = '[data-settings-team-member="leo"]'
        return {
          press: document.querySelector<HTMLButtonElement>(`${row} [data-team-member-remove]`),
          left: () => document.querySelector(row),
          next: () => document.querySelector('[data-team-members-none]'),
        }
      },
    ],
    [
      'a team',
      { viaTeam: true },
      async () => {
        const settings = await import('./settings/TeamSettings')
        await show(() => <settings.OrgTeamsPage setPage={vi.fn()} />)
        return {
          press: document.querySelector<HTMLButtonElement>(
            '[data-team-row="crew"] [data-team-delete]',
          ),
          left: () => document.querySelector('[data-team-row="crew"]'),
          next: () => document.querySelector('[data-team-row="bench"] [data-team-open]'),
        }
      },
    ],
  ])(
    'gives focus to the same targets when removing %s needs no window',
    async (_, options, open) => {
      // nobody loses sight of a task, so nothing asks first
      await load(options)
      preview = async () => answer({ tasks: 0, people: [], items: [], items_total: 0 })
      vi.useFakeTimers({ toFake: ['Date'] })
      onTestFinished(() => {
        vi.useRealTimers()
      })
      const { press: button, left, next } = await open()
      await press(button)
      // a member's Remove and a team's Delete ask for a second click
      if (left() && !reads('accessRemovals:preview').length) {
        vi.setSystemTime(Date.now() + CONFIRM_IGNORE_MS)
        await press(button)
      }
      expect(document.querySelector('[data-modal-shell]')).toBeNull()
      expect(left()).toBeNull()
      expect(document.activeElement).toBe(next())
      expect(writes().map(([, held]) => held)).toEqual(['leave'])
    },
  )

  it("gives focus to the empty list's line once the last member leaves a team", async () => {
    await load({ viaTeam: true })
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const settings = await import('./settings/TeamSettings')
    await show(() => <settings.TeamPage teamId="crew" setPage={vi.fn()} />)
    const leave = document.querySelector<HTMLButtonElement>(
      '[data-settings-team-member="leo"] [data-team-member-remove]',
    )
    await press(leave)
    vi.setSystemTime(Date.now() + CONFIRM_IGNORE_MS)
    await press(leave)
    await press(shellButton('Keep as Viewer and remove'))
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    expect(document.querySelector('[data-settings-team-member="leo"]')).toBeNull()
    expect(document.activeElement?.textContent).toBe('No members yet.')
  })

  it("gives focus to the next team's name once a deleted team leaves, as the last team's Delete is disabled", async () => {
    await load({ viaTeam: true })
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const settings = await import('./settings/TeamSettings')
    await show(() => <settings.OrgTeamsPage setPage={vi.fn()} />)
    const del = document.querySelector<HTMLButtonElement>(
      '[data-team-row="crew"] [data-team-delete]',
    )
    await press(del)
    vi.setSystemTime(Date.now() + CONFIRM_IGNORE_MS)
    await press(del)
    await press(shellButton('Keep as Viewer and delete'))
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    expect(document.querySelector('[data-team-row="crew"]')).toBeNull()
    expect(document.querySelector('[data-team-row="bench"] [data-team-delete]')).toHaveProperty(
      'disabled',
      true,
    )
    expect(document.activeElement).toBe(
      document.querySelector('[data-team-row="bench"] [data-team-open]'),
    )
  })
})

describe("the removal window's names and a press's outcome, from the page", () => {
  const shellText = () => document.querySelector('[data-modal-shell]')?.textContent ?? ''

  it('names a person the preview and the store do not hold from the change, and says Someone without a name', async () => {
    const { grantRemoval } = await import('../store/planner')
    const org = P.homeOrg
    await open(answer({ people: [] }), grantRemoval('user', work, 'gina', org, false, 'Gina Ghost'))
    expect(shellText()).toContain('Remove Gina Ghost?')
    await open(answer({ people: [] }), grantRemoval('user', work, 'gina', org, false))
    expect(shellText()).toContain('Remove Someone?')
  })

  it('names a team the store does not hold from the change, for its grant and its deletion', async () => {
    const { grantRemoval, teamRemoval } = await import('../store/planner')
    const org = P.homeOrg
    await open(answer(), grantRemoval('team', work, 'night', org, false, 'Night shift'))
    expect(shellText()).toContain('Remove the Night shift team?')
    await open(answer(), teamRemoval('night', null, org, 'Night shift'))
    expect(shellText()).toContain('Delete the Night shift team?')
    // without a name, and with no team the store holds, it says "team"
    await open(answer(), grantRemoval('team', work, 'night', org, false))
    expect(shellText()).toContain('Remove the team?')
  })

  /* A component that holds one removal press, as a Settings page does. */
  async function pressHost() {
    const { useAccessRemoval } = await import('./useAccessRemoval')
    const hook: { current: ReturnType<typeof useAccessRemoval> | null } = { current: null }
    function Host() {
      const removal = useAccessRemoval()
      // published after the commit, as a render may not write outside itself
      useEffect(() => {
        hook.current = removal
      })
      return <>{removal.window}</>
    }
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Host />
        </TooltipProvider>,
      ),
    )
    const removal = () => {
      if (!hook.current) throw new Error('the host did not render')
      return hook.current
    }
    return removal
  }

  it("tells a press made with a name from its check without one, and from another member's", async () => {
    await load({ viaTeam: true })
    const { teamRemoval } = await import('../store/planner')
    const org = P.homeOrg
    let answered: (value: unknown) => void = () => {}
    preview = () => new Promise((resolve) => (answered = resolve))
    const removal = await pressHost()
    await act(async () => removal().press(teamRemoval('crew', 'leo', org, 'Leo Berg'), () => null))
    expect(removal().checking(teamRemoval('crew', 'leo', org, ''))).toBe(true)
    expect(removal().checking(teamRemoval('crew', 'ada-berg', org, ''))).toBe(false)
    expect(removal().checking(teamRemoval('bench', 'leo', org, ''))).toBe(false)
    await act(async () => answered({ state: 'unavailable' }))
    await settle()
    expect(removal().checking(teamRemoval('crew', 'leo', org, ''))).toBe(false)
  })

  it('reports a removal that went through, and not one the server refused', async () => {
    await load({ viaTeam: true })
    const { teamRemoval } = await import('../store/planner')
    const org = P.homeOrg
    const change = () => teamRemoval('crew', 'leo', org, 'Leo Berg')
    const removal = await pressHost()
    const removed = vi.fn()
    // the plain removal, refused and then accepted
    preview = async () => answer({ tasks: 0, people: [], items: [], items_total: 0 })
    refusal = new ConvexError({ code: 'rule', message: 'the server said no' })
    await act(async () => removal().press(change(), () => null, removed))
    await settle()
    expect(writes()).toEqual([['teams:removeMember', 'leave']])
    expect(removed).not.toHaveBeenCalled()
    refusal = null
    await act(async () => removal().press(change(), () => null, removed))
    await settle()
    expect(removed).toHaveBeenCalledOnce()
    // the access was gone already
    preview = async () => ({ state: 'unavailable' })
    await act(async () => removal().press(change(), () => null, removed))
    await settle()
    expect(removed).toHaveBeenCalledTimes(2)
    // the window's choice, once the server accepts it
    preview = async () => answer()
    await act(async () => removal().press(change(), () => null, removed))
    await settle()
    expect(removed).toHaveBeenCalledTimes(2)
    await click(shellButton('Keep as Viewer and remove'))
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    expect(removed).toHaveBeenCalledTimes(3)
  })
})
