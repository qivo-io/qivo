// @vitest-environment jsdom

import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { descriptionForm, printOf, trimmedForm } from '../../convex/lib/fieldPrints'
import { moveSubtreeHolderRule } from '../../convex/model/issues'
import { TooltipProvider } from '../components/ui/tooltip'
import { type BoardArgs, boardStandIn } from '../store/boardStandIn.setup'
import {
  type LabelsByIdsArgs,
  labelPickerStandIn,
  labelsByIdsStandIn,
} from '../store/labelPagesStandIn.setup'
import { peopleSettingsStandIn } from '../store/peopleSettingsStandIn.setup'
import { plannerFixture, type Snapshot } from '../store/plannerFixture.setup'
import { editorOf } from './taskEditor.setup'

/* The task window on a task the workspace does not hold, on the real store:
   from the window's own read of the task (convex/taskWindow.ts task,
   P.taskDetail), answered by hand, editable from that answer, each write
   sending the values the window showed, an image pasted into its
   description saved once it has uploaded, and an archived task's
   read-only window. Mira leads Work, where the family task
   "Calibrate the sensor" (QN-27) lives, and only views Manuals. The far
   tasks (QN-40 on) are on the server's data with `far`, else not at all. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
const double = vi.hoisted(() => ({
  live: null as null | {
    forceProjectNav(force: 'client' | null): void
  },
}))
vi.mock('../lib/convex', async () => {
  const { liveOver } = await import('../store/guard/liveDouble.setup')
  double.live = liveOver(network, { taskWindow: 'client' })
  return { convex: network, live: double.live }
})
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: {
    getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }),
  },
  signOut: vi.fn(),
}))

type Planner = typeof import('../store/planner')['P']
type Task = Snapshot['issues'][number]
/* One subscription the store made, its answers and whether it stopped. */
type Live = {
  name: string
  args: Record<string, unknown>
  deliver: (value: unknown) => void
  fail: (e: unknown) => void
  closed: boolean
}

const AT = '2026-09-14T08:00:00.000Z'
const WAITS_FOR_CHECK = 'Available once Qivo can check this task for changes'
const FAMILY_UNKNOWN = 'Not available while Qivo cannot read every subtask of this task'
const NEEDS_EDIT = 'Needs User or Lead access to this project'
const EDITS_UNKNOWN = 'Not available while Qivo cannot tell which projects you can edit'
const STALE_SAVE =
  "Couldn't save yet. Saving is available once Qivo can check this task for changes."

/* The family task, in the first task window. */
const FAM = '01000000-0000-4000-8000-000000000027'
/* Far tasks: ids in the last of 64 task windows, which starts at fc000000,
   which a test holds back so every task is still on its way. */
const FAR = 'fd000000-0000-4000-8000-000000000040'
const FAR_RO = 'fd000000-0000-4000-8000-000000000041'
const FAR_KID = 'fd000000-0000-4000-8000-000000000042'
const FAR_KID_2 = 'fd000000-0000-4000-8000-000000000043'
/* Tasks a relation picker offers, which the workspace does not hold. */
const PICKED = 'fd000000-0000-4000-8000-000000000044'
const PICKED_2 = 'fd000000-0000-4000-8000-000000000045'
const PICKED_3 = 'fd000000-0000-4000-8000-000000000046'
// a day as YYYY-MM-DD, `days` from today
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

let P: Planner
let container: HTMLDivElement
let root: Root
let snap: Snapshot
let subs: Live[]
let publish: (next: Snapshot) => void
let onOpen: Mock<(id: string) => void>
let onClose: Mock<() => void>
// the handle the window is on now, which follows handle moves as App's does
let shownHandle: string | null

const task = (id: string, num: number, extra: Partial<Task> = {}): Task => ({
  id,
  org_id: snap.orgs[0].id,
  project_id: 'work',
  num,
  title: `Task ${num}`,
  description: '',
  status: 'todo',
  priority: 'medium',
  paused: false,
  created_at: AT,
  updated_at: AT,
  ...extra,
})
/* Task `row` as the short row an answer sends (convex/lib/taskWindow.ts). */
const short = (row: Task, has_subtasks = false) => {
  const { description: _text, parent_id: _parent, ...rest } = row
  return { ...rest, has_subtasks, level: row.project_id === 'manuals' ? 'viewer' : 'lead' }
}
/* The far task QN-40, owned by Mira, with 400 hours left and due in two
   weeks, which only her other work can say is late. */
const far = (extra: Partial<Task> = {}) =>
  task(FAR, 40, {
    title: 'Tune the antenna',
    description: 'Measure the gain at **three** heights.',
    status: 'progress',
    assignee_id: 'mira',
    remaining_hours: 400,
    due_date: day(14),
    ...extra,
  })
/* The task answer of `row` (convex/lib/taskWindow.ts readWindowTask). */
const okAnswer = (row: Task, extra: Record<string, unknown> = {}) => ({
  state: 'ok',
  task: { ...row, has_subtasks: false },
  level: row.project_id === 'manuals' ? 'viewer' : 'lead',
  labels: [],
  follow: null,
  parent: null,
  subtasks: { rows: [], complete: true },
  ...extra,
})
/* The archived answer of `row`, with its text, at `level`. */
const archivedAnswer = (row: Task, level = 'lead', is_group = false) => {
  const { description, parent_id: _parent, ...page } = row
  return {
    state: 'archived',
    task: { ...page, archived_at: '2026-09-14T09:00:00.000Z', is_group },
    description,
    labels: [{ issue_id: row.id, label_id: 'label-1' }],
    level,
  }
}
const comment = (id: string, issue: string, author: string, body: string) => ({
  id,
  issue_id: issue,
  author,
  body,
  created_at: AT,
})

/* Mira, Leo, Work under Plan (Mira leads it, with delay tracking) and
   Manuals under Docs (Mira views it), the family task, and with `withFar`
   the far tasks. */
function fixture(withFar: boolean) {
  const next = plannerFixture()
  snap = next
  const me = next.profiles[0]
  Object.assign(me, { id: 'mira', name: 'Mira Holm', org_role: 'user' })
  next.myProfileIds = ['mira']
  next.profiles.push({ ...me, id: 'leo', name: 'Leo Park', auth_user_id: 'account-leo' })
  // the fixture's lead stays with its own project, which this replaces
  const { lead_id: _lead, ...base } = next.projects[0]
  next.projects = [
    { ...base, id: 'plan', type: 'meta', key: 'PLAN', name: 'Plan', lead_id: 'mira' },
    {
      ...base,
      id: 'work',
      type: 'project',
      key: 'WORK',
      num: 2,
      name: 'Work',
      parent_id: 'plan',
      track_delay: true,
    },
    { ...base, id: 'bench', type: 'project', key: 'BEN', num: 5, name: 'Bench', parent_id: 'plan' },
    { ...base, id: 'docs', type: 'meta', key: 'DOC', num: 3, name: 'Docs', lead_id: 'leo' },
    {
      ...base,
      id: 'manuals',
      type: 'project',
      key: 'MAN',
      num: 4,
      name: 'Manuals',
      parent_id: 'docs',
    },
  ]
  next.access.push({ project_id: 'docs', profile_id: 'mira', level: 'viewer' })
  next.labels.push({
    id: 'label-1',
    org_id: next.orgs[0].id,
    name: 'Hardware',
    name_lower: 'hardware',
    color: '#335577',
    created_at: AT,
  })
  next.orgs[0].next_issue_num = 60
  next.issues.push(task(FAM, 27, { title: 'Calibrate the sensor', status: 'progress' }))
  if (withFar)
    next.issues.push(
      far(),
      task(FAR_RO, 41, { title: 'Read the far manual', project_id: 'manuals' }),
    )
  return next
}

/* Loads the store, its fixture changed by `edit`; with `withFar`, the far
   tasks are on the server too. */
async function load(withFar = false, edit?: (next: Snapshot) => void) {
  vi.resetModules()
  network.mutation.mockClear()
  snap = fixture(withFar)
  edit?.(snap)
  subs = []
  network.onUpdate.mockImplementation((ref, args, next, fail) => {
    const name = getFunctionName(ref)
    if (name === 'workspace:whole') {
      publish = (value) => next(structuredClone(value))
      next(structuredClone(snap))
      return () => {}
    }
    const live: Live = { name, args, deliver: next, fail, closed: false }
    subs.push(live)
    return () => {
      live.closed = true
    }
  })
  network.query.mockResolvedValue(null)
  network.mutation.mockResolvedValue(null)
  const store = await import('../store/planner')
  P = store.P
  await store.initStore()
}

/* The server's data arrives again, unchanged. */
const deliverAgain = () =>
  act(async () => {
    publish(snap)
  })

/* The reference Search or a related row opens task `row` by when the
   workspace does not hold it (lib/taskReference.ts), with its
   organization, number and uuid. */
async function noteTask(row: Task) {
  const { taskRef } = await import('../lib/taskReference')
  return taskRef({ org: row.org_id, num: row.num, uuid: row.id })
}

/* The reference of the server's task with uuid `id`, which a window opens
   it by, as the app opens every task. */
async function refOf(id: string) {
  return noteTask(rowOf(id))
}
/* The server's task with uuid `id`. */
function rowOf(id: string) {
  const row = snap.issues.find((t) => t.id === id)
  if (!row) throw new Error(`no task ${id}`)
  return row
}
/* Opens the window on the server's task with uuid `id` by its reference,
   and answers its read with the task, as the server would. */
async function openShown(id: string) {
  await openWindow(await refOf(id))
  await answer('taskWindow:task', okAnswer(rowOf(id)))
}

/* Opens the window on handle `first`, which follows the tasks it opens
   and, as App does, the moves of their handles (P.watchHandles), with
   `onShowOnBoard` for its crumb's press where given. */
async function openWindow(
  first: string,
  onShowOnBoard?: (projectId: string, issueKey?: string, onCloseForBoard?: () => void) => void,
) {
  const { IssueDetail } = await import('./IssueDetail')
  const { usePlannerVersion } = await import('../store/usePlannerVersion')
  function Host() {
    usePlannerVersion()
    const [issueId, setIssueId] = useState<string | null>(first)
    useEffect(
      () => P.watchHandles((moved) => setIssueId((cur) => (cur && moved.get(cur)) || cur)),
      [],
    )
    useEffect(() => {
      shownHandle = issueId
    }, [issueId])
    return (
      <IssueDetail
        issueId={issueId}
        onClose={onClose}
        onOpen={(id) => {
          onOpen(id)
          setIssueId(id)
        }}
        onShowOnBoard={onShowOnBoard}
      />
    )
  }
  await act(async () =>
    root.render(
      <TooltipProvider>
        <Host />
      </TooltipProvider>,
    ),
  )
}

/* Stubs the phone breakpoint, or the desktop one. */
const viewport = (phone: boolean) =>
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: phone, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}
  Range.prototype.getClientRects = () => document.createElement('div').getClientRects()
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  viewport(false)
  window.showToast = vi.fn()
  onOpen = vi.fn<(id: string) => void>()
  onClose = vi.fn<() => void>()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const open = (name: string) => subs.filter((s) => s.name === name && !s.closed)
const reads = () => subs.filter((s) => s.name === 'taskWindow:task')
function one(name: string): Live {
  const live = open(name)
  expect(live).toHaveLength(1)
  return live[0]
}
const answer = (name: string, value: unknown) => act(async () => one(name).deliver(value))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="region"]')
const sectionHeadings = () =>
  [...document.querySelectorAll('.task-section-head')].map((heading) => heading.textContent)
const note = () => document.querySelector<HTMLElement>('[data-task-gone] [role="status"]')
/* The field labelled `label`. Assignee and Reviewer name their holder
   too, so they are found by their field, among the field selects, as an
   owner portrait carries data-owner-field too. */
const field = (label: string) =>
  document.querySelector<HTMLButtonElement>(
    `[data-fieldselect][aria-label="${label}"], [data-fieldselect][data-owner-field="${label.toLowerCase()}"]`,
  )
const buttonNamed = (name: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === name)
async function click(element: Element | null | undefined) {
  if (!(element instanceof HTMLElement)) throw new Error('nothing to click')
  await act(async () => element.click())
}
async function press(element: Element | null) {
  if (!element) throw new Error('nothing to press')
  const events = element.matches(':disabled')
    ? ['pointerdown', 'pointerup']
    : ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']
  await act(async () => {
    for (const type of events) element.dispatchEvent(new MouseEvent(type, { bubbles: true }))
  })
}
async function clickAt(word: Element, offset: number) {
  const caret = document.createRange()
  caret.setStart(word.firstChild!, offset)
  caret.collapse(true)
  const original = Object.getOwnPropertyDescriptor(document, 'caretRangeFromPoint')
  Object.defineProperty(document, 'caretRangeFromPoint', {
    configurable: true,
    value: () => caret,
  })
  try {
    await click(word)
  } finally {
    if (original) Object.defineProperty(document, 'caretRangeFromPoint', original)
    else Reflect.deleteProperty(document, 'caretRangeFromPoint')
  }
}
async function holdSave() {
  let reply!: (error?: Error) => void
  network.mutation.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        reply = (error) => (error ? reject(error) : resolve(null))
      }),
  )
  await click(buttonNamed('Save'))
  return (error?: Error) => act(async () => reply(error))
}
/* The tooltip of `element`, which a control draws from its title, as a
   pointer over it opens it; a disabled control takes no focus. */
async function hintOf(element: Element | null | undefined) {
  const trigger = element?.closest<HTMLElement>('[data-tooltip-trigger]')
  if (!trigger) return element instanceof HTMLElement ? element.title || null : null
  const pointer = (type: string) =>
    Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType: 'mouse' })
  await act(async () => {
    trigger.dispatchEvent(pointer('pointermove'))
    await new Promise((resolve) => setTimeout(resolve, 400))
  })
  const tip = document.querySelector('[data-slot="tooltip-content"]')
  const text = tip?.firstChild?.textContent ?? null
  await act(async () => trigger.dispatchEvent(pointer('pointerleave')))
  return text
}
/* The items of the Task actions menu, by their text, once it opens. The
   window takes focus a frame after it opens, which would close a menu
   opened before; an archived task's note takes it instead. */
async function taskActions() {
  // the frame the window takes focus in can come after the project cache's
  // answer repaints the window, so it waits for it a turn at a time, each
  // turn letting React and the frame run. A field a hint focused when that
  // frame came keeps the window from taking focus, and gives it up as the
  // hint ends, so once the frame has passed the menu's own button takes
  // focus here, as a press of it would
  for (let turn = 0; turn < 10 && !dialog()?.contains(document.activeElement); turn++)
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
  if (!dialog()?.contains(document.activeElement))
    await act(async () =>
      document.querySelector<HTMLElement>('[aria-label="Task actions"]')?.focus(),
    )
  if (!dialog()?.contains(document.activeElement)) throw new Error('the window has no focus yet')
  await click(document.querySelector('[aria-label="Task actions"]'))
  return (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes(text),
    )
}
const delayChip = () => document.querySelector<HTMLElement>('[data-delay-chip]')
/* The writes of mutation `name` the store sent, their arguments in order. */
const sentArgs = (name: string) =>
  network.mutation.mock.calls
    .filter(([ref]) => getFunctionName(ref) === name)
    .map(([, args]) => args as Record<string, unknown>)
/* Types `value` into a field as a person does, which React hears. */
const typeInto = (field: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
/* Lets the next animation frame run, where a picker measures its place. */
const nextFrame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
const expectFocusedText = (label: string, text: string) =>
  vi.waitFor(async () => {
    await nextFrame()
    const focused = document.querySelector(`[role="textbox"][aria-label="${label}"]:focus`)
    expect(focused?.textContent).toBe(text)
  })
async function focusControl(control: HTMLElement | null) {
  if (!control) throw new Error('nothing to focus')
  await act(async () => control.focus())
  await nextFrame()
  expect(document.activeElement).toBe(control)
}
async function expectTaskFocus(title: string) {
  await nextFrame()
  const taskWindow = dialog()
  expect(taskWindow?.querySelector('[data-task-title]')?.textContent).toBe(title)
  const focused = taskWindow?.querySelector<HTMLElement>(':focus:not(:disabled)')
  expect(focused?.tabIndex ?? -1).toBeGreaterThanOrEqual(0)
}
const parentCrumb = () => document.querySelector<HTMLAnchorElement>('a[data-task-crumb-parent]')
/* The window's relation controls. */
const relationButtons = () =>
  ['Set parent', 'Add subtask', 'Link task'].map((label) =>
    document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`),
  )
/* The relation pickers' reads, held until the test answers each. */
function holdRelations() {
  const held: { args: Record<string, unknown>; answer: (value: unknown) => Promise<void> }[] = []
  network.query.mockImplementation((ref, args) =>
    getFunctionName(ref) === 'taskWindow:relationCandidates'
      ? new Promise((resolve) =>
          held.push({ args, answer: (value) => act(async () => resolve(value)) }),
        )
      : Promise.resolve(null),
  )
  return held
}
/* Task `row` as a relation picker's row, and an ended batch of `rows`. */
const pickerRow = (row: Task) => {
  const { has_subtasks: _group, ...rest } = short(row)
  return rest
}
const pickerBatch = (rows: unknown[]) => ({
  state: 'ok',
  rows,
  next: null,
  all_projects: null,
  stopped: false,
  blocked: null,
})
const dueText = () =>
  [...document.querySelectorAll('.task-field')]
    .find((f) => f.querySelector('.task-field-label')?.textContent === 'Due')
    ?.querySelector('.task-field-value')?.textContent

describe('the task window on a task the workspace does not hold', { timeout: 30_000 }, () => {
  it('shows each state of its read apart', async () => {
    await load()
    const handle = await noteTask(far())
    await openWindow(handle)
    // opened by its reference and never shown, before the read answers:
    // its key, and no title the server did not send
    expect(note()?.textContent).toBe('Loading QN-40…')
    expect(document.querySelector('[data-task-gone-task]')?.textContent).toBe('QN-40')
    expect(document.querySelector('[data-task-gone]')?.hasAttribute('data-task-loading')).toBe(true)
    expect(one('taskWindow:task').args).toEqual({ org_id: snap.orgs[0].id, ref: FAR })
    // a failed read, with Retry, which reads it again
    await act(async () => one('taskWindow:task').fail(new Error('Server Error')))
    expect(note()?.textContent).toBe("Couldn't open QN-40.")
    await click(buttonNamed('Retry'))
    expect(note()?.textContent).toBe('Loading QN-40…')
    expect(reads()).toHaveLength(2)
    await answer('taskWindow:task', okAnswer(far()))
    expect(document.querySelector('[data-task-gone]')).toBeNull()
    expect(document.querySelector('[data-task-title]')?.textContent).toBe('Tune the antenna')
    expect(dialog()?.textContent).toContain('three')
    // archived meanwhile: the note above the task, read-only
    await answer('taskWindow:task', archivedAnswer(far()))
    expect(dialog()?.dataset.taskArchived).toBe('')
    expect(note()?.textContent).toBe(
      'QN-40 was archived. Restore it to bring it back to the board.',
    )
    // gone: what the server says of every task it will not show
    await answer('taskWindow:task', { state: 'unavailable' })
    expect(note()?.textContent).toBe(
      'QN-40 is no longer here. It was deleted, or you can no longer open it.',
    )
    expect(dialog()?.textContent).not.toContain('three')
  })

  it('opens nothing for a handle it knows nothing of', async () => {
    await load()
    await openWindow('QN-99')
    expect(dialog()?.getAttribute('aria-hidden')).toBe('true')
    expect(document.querySelector('[data-task-loading], [data-task-gone]')).toBeNull()
  })

  it('says a task it showed is no longer on the board once its read says so, and loads it again on Retry', async () => {
    await load()
    const handle = await noteTask(far())
    await openWindow(handle)
    await answer('taskWindow:task', okAnswer(far()))
    await answer('taskWindow:task', { state: 'unavailable' })
    await act(async () => one('taskWindow:task').fail(new Error('Server Error')))
    expect(note()?.textContent).toBe("QN-40 is no longer on the board. Couldn't check the archive.")
    await click(buttonNamed('Retry'))
    await answer('taskWindow:task', okAnswer(far()))
  })

  it('keeps a task and the comment typed for it through a failed read and its Retry, until the server says it is gone', async () => {
    await load()
    const handle = await noteTask(far())
    await openWindow(handle)
    await answer('taskWindow:task', okAnswer(far()))
    await answer('snapshot:threadComments', { comments: [], earlier: false })
    const composer = await editorOf('Leave a comment')
    await act(async () => composer.commands.insertContent('Gain looks low'))
    const stale = () => document.querySelector<HTMLElement>('[data-task-stale]')
    // the read fails: the task stays as it last loaded, with the draft
    await act(async () => one('taskWindow:task').fail(new Error('Server Error')))
    expect(stale()?.dataset.taskStale).toBe('failed')
    expect(stale()?.textContent).toContain(
      "Couldn't check QN-40 for changes, so it shows as it was last loaded.",
    )
    expect(document.querySelector('[data-task-gone]')).toBeNull()
    expect(document.querySelector('[data-task-title]')?.textContent).toBe('Tune the antenna')
    expect((await editorOf('Leave a comment')).getText()).toBe('Gain looks low')
    expect(composer.isDestroyed).toBe(false)
    // Retry reads it again, and the draft stays meanwhile; focus moves
    // from Retry, which leaves, to the note
    const retry = buttonNamed('Retry', stale() ?? document)
    act(() => retry?.focus())
    await click(retry)
    expect(document.activeElement).toBe(stale()?.querySelector('[role="status"]'))
    expect(stale()?.dataset.taskStale).toBe('retrying')
    expect(stale()?.textContent).toBe('Checking QN-40 for changes…')
    expect(reads()).toHaveLength(2)
    expect(composer.getText()).toBe('Gain looks low')
    await answer('taskWindow:task', okAnswer(far({ title: 'Tune the antenna again' })))
    expect(stale()).toBeNull()
    expect(document.querySelector('[data-task-title]')?.textContent).toBe('Tune the antenna again')
    expect(composer.isDestroyed).toBe(false)
    expect(composer.getText()).toBe('Gain looks low')
    expect(window.showToast).not.toHaveBeenCalledWith('Unsaved comment discarded', 'error')
    // gone for good: its note replaces the task, and the draft with it
    await answer('taskWindow:task', { state: 'unavailable' })
    expect(note()?.textContent).toBe(
      'QN-40 is no longer here. It was deleted, or you can no longer open it.',
    )
    expect(document.querySelector('[role="textbox"][aria-label="Leave a comment"]')).toBeNull()
    expect(stale()).toBeNull()
  })

  it('edits the description at the clicked word but leaves links and text selection alone', async () => {
    await load()
    const row = far({
      description: 'Measure **gain** with [the meter](https://example.com/meter).',
    })
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    await click(document.querySelector('[data-task-description] a'))
    expect(document.querySelector('[aria-label="Edit description"]')).not.toBeNull()
    const word = document.querySelector('[data-task-description] strong')!
    const selection = window.getSelection()!
    selection.selectAllChildren(word)
    await click(word)
    expect(selection.toString()).toBe('gain')
    selection.removeAllRanges()
    await clickAt(word, 2)
    await expectFocusedText('Task description', 'Measure gain with the meter.')
    const editor = await editorOf('Task description')
    await act(async () => editor.commands.insertContent('-'))
    expect(editor.getText()).toBe('Measure ga-in with the meter.')
  })

  it('lets a Viewer click to edit only their own comment, leaving the task read-only', async () => {
    await load()
    const row = task(FAR_RO, 41, { project_id: 'manuals', description: 'Read the manual.' })
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    await answer('snapshot:threadComments', {
      comments: [
        comment('c-1', FAR_RO, 'leo', 'See page 5'),
        comment('c-2', FAR_RO, 'mira', 'Found it'),
      ],
      earlier: false,
    })
    await click(document.querySelector('[data-task-description] p'))
    await click(document.querySelector('[data-comment="c-1"] p'))
    expect(document.querySelector('[data-task-description] [role="textbox"]')).toBeNull()
    expect(document.querySelector('[data-comment] [role="textbox"]')).toBeNull()
    await click(document.querySelector('[data-comment="c-2"] p'))
    await expectFocusedText('Edit comment', 'Found it')
  })

  async function openTwoComments() {
    await load(true)
    await openShown(FAR)
    await answer('snapshot:threadComments', {
      comments: [
        comment('c-1', FAR, 'leo', 'Gain measured'),
        comment('c-2', FAR, 'mira', 'Repeat'),
      ],
      earlier: false,
    })
  }

  it('returns focus to the edited comment’s pencil on Escape after switching comments', async () => {
    await openTwoComments()
    await click(document.querySelector('[data-comment="c-1"] p'))
    await expectFocusedText('Edit comment', 'Gain measured')
    await click(document.querySelector('[data-comment="c-2"] [aria-label="Edit comment"]'))
    await expectFocusedText('Edit comment', 'Repeat')
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
    )
    await nextFrame()
    const pencil = document.querySelector('[data-comment="c-2"] button[aria-label="Edit comment"]')
    expect(document.activeElement).toBe(pencil)
  })

  it('keeps a refused edit for retry when opening Activity or editing another comment during save', async () => {
    await openTwoComments()
    await click(document.querySelector('[data-comment="c-1"] p'))
    const editor = await editorOf('Edit comment')
    await act(async () => editor.commands.setContent('Gain measured twice'))
    const reply = await holdSave()
    await click(document.querySelector('[data-comment="c-2"] [aria-label="Edit comment"]'))
    await click(document.querySelector('[data-act-popout]'))
    await click(document.querySelector('[data-comment="c-2"] p'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await reply(new ConvexError({ code: 'rule', message: 'Refused' }))
    expect((await editorOf('Edit comment')).getText()).toBe('Gain measured twice')
    expect(document.querySelector('[data-focus-window="Activity"]')).toBeNull()
    expect(vi.mocked(window.showToast).mock.calls.filter(([, type]) => type === 'info')).toEqual([
      ['Wait for the comment to save before editing another comment.', 'info'],
      ['Wait for the comment to save before opening Activity in a window.', 'info'],
      ['Wait for the comment to save before editing another comment.', 'info'],
    ])
    await click(buttonNamed('Save'))
    expect(sentArgs('comments:update').map(({ id, body }) => [id, body])).toEqual([
      ['c-1', 'Gain measured twice'],
      ['c-1', 'Gain measured twice'],
    ])
  })

  it.each(['header', 'backdrop'])(
    'closes only Insert when clicking the Activity window’s %s',
    async (target) => {
      await load(true)
      await openShown(FAR)
      await answer('snapshot:threadComments', { comments: [], earlier: false })
      await click(document.querySelector('[data-act-popout]'))
      await editorOf('Leave a comment')
      const frame = document.querySelector('[data-focus-window="Activity"]')
      if (!frame) throw new Error('missing Activity window')
      const insert = frame.querySelector('[aria-label="Insert"]')
      await click(insert)
      await nextFrame()
      expect(insert?.getAttribute('aria-expanded')).toBe('true')
      await press(target === 'header' ? frame.querySelector('[data-issue-header]') : frame)
      expect(document.querySelector('[data-focus-window="Activity"]')).not.toBeNull()
      expect(insert?.getAttribute('aria-expanded')).toBe('false')
      await press(frame)
      expect(document.querySelector('[data-focus-window]')).toBeNull()
      expect(onClose).not.toHaveBeenCalled()
    },
  )

  it('keeps a new comment for retry when closing Activity during a refused save', async () => {
    await load(true)
    await openShown(FAR)
    await answer('snapshot:threadComments', { comments: [], earlier: false })
    await click(document.querySelector('[data-act-popout]'))
    const composer = await editorOf('Leave a comment')
    await act(async () => composer.commands.insertContent('How high was the gain?'))
    const reply = await holdSave()
    await click(document.querySelector('[data-focus-close]'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await reply(new ConvexError({ code: 'rule', message: 'Refused' }))
    expect((await editorOf('Leave a comment')).getText()).toBe('How high was the gain?')
    expect(window.showToast).toHaveBeenCalledWith(
      'Wait for the comment to save before closing Activity.',
      'info',
    )
    await click(buttonNamed('Save'))
    expect(sentArgs('comments:create').map(({ body }) => body)).toEqual([
      'How high was the gain?',
      'How high was the gain?',
    ])
    await click(document.querySelector('[data-focus-close]'))
    expect(document.querySelector('[data-focus-window="Activity"]')).toBeNull()
  })

  it('keeps unsaved text when closing the description window during a refused save', async () => {
    await load(true)
    await openShown(FAR)
    await click(document.querySelector('[data-desc-popout]'))
    const editor = await editorOf('Task description')
    await act(async () => editor.commands.setContent('Measure at four heights.'))
    const reply = await holdSave()
    await click(document.querySelector('[data-focus-close]'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await reply(new ConvexError({ code: 'rule', message: 'Refused' }))
    const text = document.querySelector('[data-focus-window="Description"] [role="textbox"]')
    expect(text?.textContent).toBe('Measure at four heights.')
    await click(buttonNamed('Save'))
    expect(sentArgs('issues:update').at(1)?.patch).toEqual({
      description: 'Measure at four heights.',
    })
  })

  it('starts typing at the end after moving a clicked description into its window', async () => {
    await load(true)
    await openShown(FAR)
    await clickAt(document.querySelector('[data-task-description] strong')!, 2)
    await expectFocusedText('Task description', 'Measure the gain at three heights.')
    await click(document.querySelector('[data-desc-popout]'))
    await expectFocusedText('Task description', 'Measure the gain at three heights.')
    const editor = await editorOf('Task description')
    await act(async () => editor.commands.insertContent(' Twice.'))
    expect(editor.getText()).toBe('Measure the gain at three heights. Twice.')
  })

  it('starts typing at the end after moving a clicked comment back from Activity', async () => {
    await load(true)
    await openShown(FAR)
    await answer('snapshot:threadComments', {
      comments: [comment('c-1', FAR, 'mira', 'Gain measured')],
      earlier: false,
    })
    await click(document.querySelector('[data-act-popout]'))
    await clickAt(document.querySelector('[data-comment="c-1"] p')!, 2)
    await expectFocusedText('Edit comment', 'Gain measured')
    await click(document.querySelector('[data-focus-close]'))
    await expectFocusedText('Edit comment', 'Gain measured')
    const editor = await editorOf('Edit comment')
    await act(async () => editor.commands.insertContent(' twice'))
    expect(editor.getText()).toBe('Gain measured twice')
  })

  it('lets a Lead click to edit another author’s comment and asks before replacing a draft', async () => {
    await openTwoComments()
    const composer = await editorOf('Leave a comment')
    await act(async () => composer.commands.insertContent('What was the result?'))
    await click(document.querySelector('[data-comment="c-1"] p'))
    await expectFocusedText('Edit comment', 'Gain measured')
    const editor = await editorOf('Edit comment')
    await act(async () => editor.commands.setContent('Gain measured twice'))
    const { currentQuestion, closeQuestion } = await import('../lib/discardQuestion')
    await click(document.querySelector('[data-comment="c-2"] p'))
    await vi.waitFor(() => expect(currentQuestion()?.what).toEqual(['comment']))
    expect(currentQuestion()?.saves).toHaveLength(1)
    await act(async () => closeQuestion())
    expect((await editorOf('Edit comment')).getText()).toBe('Gain measured twice')
    expect(sentArgs('comments:update')).toEqual([])
  })

  it('ticks the requested item against the text on screen without rewriting the rest of the task or comment', async () => {
    await load()
    const description = 'Steps\n\n- [ ] **Try**\n  - [ ] Repeat'
    const body = ' # Trace\n\n```\n- [ ] sample\n```\n\n- [x] Log'
    const task = { ...far(), description }
    await openWindow(await noteTask(task))
    await answer('taskWindow:task', okAnswer(task))
    await answer('snapshot:threadComments', {
      comments: [comment('c-1', FAR, 'mira', body)],
      earlier: false,
    })
    const boxes = document.querySelectorAll('[data-task-description] input[type=checkbox]')
    expect(boxes).toHaveLength(2)
    await click(boxes[1])
    expect(sentArgs('issues:update').at(-1)).toMatchObject({
      id: FAR,
      patch: { description: 'Steps\n\n- [ ] **Try**\n  - [x] Repeat' },
      expected: { description: printOf(descriptionForm(description)) },
    })
    await click(document.querySelector('[data-comment="c-1"] input[type=checkbox]'))
    expect(sentArgs('comments:update').at(-1)).toMatchObject({
      id: 'c-1',
      body: body.replace('[x]', '[ ]'),
      expected: { body: printOf(body) },
    })
  })

  it('edits a task from its answer, each write sending the values the window showed', async () => {
    await load()
    const handle = await noteTask(far())
    await openWindow(handle)
    await answer(
      'taskWindow:task',
      okAnswer(far(), { follow: { issue_id: FAR, profile_id: 'mira', created_at: AT } }),
    )
    await answer('snapshot:threadComments', {
      comments: [comment('c-1', FAR, 'mira', 'Measured at one metre')],
      earlier: false,
    })
    for (const label of ['Status', 'Priority', 'Assignee', 'Reviewer'])
      expect(field(label)?.disabled, label).toBe(false)
    const update = () => sentArgs('issues:update').at(-1)
    // the title, from the one it began from
    await click(document.querySelector('[data-task-title]'))
    const title = document.querySelector<HTMLTextAreaElement>('[aria-label="Task title"]')
    if (!title) throw new Error('the title field did not open')
    await typeInto(title, 'Tune the antenna twice')
    await act(async () => title.blur())
    expect(update()).toEqual({
      org_id: snap.orgs[0].id,
      id: FAR,
      patch: { title: 'Tune the antenna twice' },
      expected: { title: printOf(trimmedForm('Tune the antenna')) },
    })
    expect(document.querySelector('[data-task-title]')?.textContent).toBe('Tune the antenna twice')
    // the description, through its editor's Save
    const description = await editorOf('Task description')
    await act(async () => description.chain().focus('end').insertContent(' Twice.').run())
    // Tiptap's focus command focuses the editor only in the next animation
    // frame, which would otherwise take the focus from the Remaining field
    // below before the field's own blur, so that the field saves nothing
    await nextFrame()
    expect(document.activeElement).toBe(description.view.dom)
    await click(buttonNamed('Save'))
    expect(update()).toMatchObject({
      patch: { description: 'Measure the gain at **three** heights. Twice.' },
      expected: { description: printOf(descriptionForm('Measure the gain at **three** heights.')) },
    })
    // Remaining, as it blurs
    const remaining = document.querySelector<HTMLInputElement>('[data-remaining-input]')
    if (!remaining) throw new Error('missing the Remaining field')
    expect(remaining.disabled).toBe(false)
    await act(async () => remaining.focus())
    await typeInto(remaining, '12')
    await act(async () => remaining.blur())
    expect(update()).toMatchObject({
      patch: { remaining_hours: 12 },
      expected: { remaining_hours: 400 },
    })
    // the due date, from its calendar
    const due = [...document.querySelectorAll('.task-field')]
      .find((f) => f.querySelector('.task-field-label')?.textContent === 'Due')
      ?.querySelector<HTMLButtonElement>('[data-field-trigger]')
    expect(due?.disabled).toBe(false)
    await click(due)
    const pick = [...document.querySelectorAll<HTMLButtonElement>('[data-cal-day]')].find(
      (b) => b.dataset.calDay !== day(14) && !b.disabled,
    )
    await click(pick)
    expect(update()).toMatchObject({
      patch: { due_date: pick?.dataset.calDay },
      expected: { due_date: day(14) },
    })
    // a label, from the picker, which lists the server's batch
    network.query.mockImplementation(async (ref, args) =>
      getFunctionName(ref) === 'labels:picker' ? labelPickerStandIn(snap, args) : null,
    )
    await click(document.querySelector('button[aria-label="Add label"]'))
    await nextFrame()
    await click(buttonNamed('Hardware'))
    expect(sentArgs('labels:toggle')).toEqual([
      { org_id: snap.orgs[0].id, issue_id: FAR, label_id: 'label-1', on: true },
    ])
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    // Plan on roadmap, for a task from a current answer
    const roadmap = document.querySelector<HTMLButtonElement>('[data-plan-on-roadmap]')
    expect(roadmap?.disabled).toBe(false)
    // the relations change from the answer too (the next case)
    expect(sectionHeadings()).toEqual(expect.arrayContaining(['Parent', 'Subtasks']))
    expect(dialog()?.textContent).toContain('No parent task.')
    for (const control of relationButtons())
      expect(control?.disabled, control?.getAttribute('aria-label') ?? '').toBe(false)
    // the composer stays
    expect(document.querySelector('[data-composer]')).not.toBeNull()
    // Move and Archive or delete open, from the answer's whole subtask list
    await act(async () =>
      document.querySelector<HTMLElement>('[aria-label="Task actions"]')?.focus(),
    )
    const item = await taskActions()
    for (const text of ['Move to sub-project…', 'Archive or delete…']) {
      const control = item(text)
      expect(control instanceof HTMLButtonElement && control.disabled, text).toBe(false)
    }
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    // the eye follows, and opens Followers from the answer
    const eye = document.querySelector<HTMLButtonElement>('[data-task-subscribe]')
    expect(eye?.dataset.taskSubscribe).toBe('on')
    expect(eye?.disabled).toBe(false)
    await click(eye)
    expect(document.querySelector('[data-task-subscribers]')).not.toBeNull()
    expect(one('issues:subscribers').args).toEqual({ org_id: snap.orgs[0].id, issue_id: FAR })
  })

  it('changes the parent, subtasks and links of a task shown from its answer, sending what the window showed', async () => {
    await load()
    const held = holdRelations()
    const handle = await noteTask(far())
    await openWindow(handle)
    await answer('taskWindow:task', okAnswer(far()))
    const org = snap.orgs[0].id
    // Set parent reads the Parent picker's batch for this task
    await click(document.querySelector('[aria-label="Set parent"]'))
    await nextFrame()
    expect(held.at(-1)?.args).toEqual({ org_id: org, issue_id: FAR, kind: 'parent' })
    const mast = pickerRow(task(PICKED, 44, { title: 'Build the mast' }))
    await held.at(-1)?.answer(pickerBatch([mast]))
    await click(document.querySelector(`[data-picker-row="${PICKED}"]`))
    expect(sentArgs('issues:update').at(-1)).toEqual({
      org_id: org,
      id: FAR,
      patch: { parent_id: PICKED },
      expected: { parent_id: null },
    })
    // the Parent row shows the new parent at once
    const parentRow = document.querySelector(`[data-related-task="QN-44"]`)
    expect(parentRow?.textContent).toContain('Build the mast')
    // a later answer: no parent, and a subtask the workspace does not hold
    const kid = task(FAR_KID, 42, { title: 'Mount the antenna', parent_id: FAR })
    await answer(
      'taskWindow:task',
      okAnswer(far(), { subtasks: { rows: [short(kid)], complete: true } }),
    )
    // a subtask's × detaches it from the row as the window showed it
    const remove = document.querySelector<HTMLButtonElement>(
      '[data-section="subtasks"] [data-related-task="QN-42"] .task-related-remove',
    )
    expect(remove?.disabled).toBe(false)
    await focusControl(remove)
    await click(remove)
    expect(sentArgs('issues:update').at(-1)).toEqual({
      org_id: org,
      id: FAR_KID,
      patch: { parent_id: null },
      expected: { parent_id: FAR },
    })
    expect(
      document.querySelector('[data-section="subtasks"] [data-related-task="QN-42"]'),
    ).toBeNull()
    await expectTaskFocus('Tune the antenna')
    // Link task links a task the picker offered, in the stored form
    await click(document.querySelector('[aria-label="Link task"]'))
    await nextFrame()
    expect(held.at(-1)?.args).toEqual({ org_id: org, issue_id: FAR, kind: 'link' })
    await held.at(-1)?.answer(pickerBatch([pickerRow(task(PICKED_2, 45, { title: 'Wire it' }))]))
    await click(document.querySelector(`[data-picker-row="${PICKED_2}"]`))
    expect(sentArgs('issues:addLink').at(-1)).toMatchObject({
      org_id: org,
      source_id: PICKED_2,
      target_id: FAR,
      type: 'blocks',
    })
  })

  it('picks a subtask with the parent its row showed and takes off a link with the kind its list showed, for a task shown from its answer', async () => {
    await load()
    const held = holdRelations()
    network.mutation.mockImplementation(() => new Promise(() => {}))
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    // a link that blocks this task, to a task the workspace does not hold
    const blocker = task(PICKED_2, 45, { title: 'Wire it' })
    await answer('taskWindow:links', {
      state: 'ok',
      links: [
        { id: 'link-far', source_id: PICKED_2, target_id: FAR, type: 'blocks', created_at: AT },
      ],
      tasks: [short(blocker)],
      complete: true,
    })
    const org = snap.orgs[0].id
    // Add subtask offers a task that is another task's subtask today
    await click(document.querySelector('[aria-label="Add subtask"]'))
    await nextFrame()
    expect(held.at(-1)?.args).toEqual({ org_id: org, issue_id: FAR, kind: 'subtask' })
    const cable = pickerRow(task(PICKED_3, 46, { title: 'Coil the cable' }))
    await held.at(-1)?.answer(pickerBatch([{ ...cable, parent_id: FAR_KID_2 }]))
    await click(document.querySelector(`[data-picker-row="${PICKED_3}"]`))
    // the move, with the parent the row showed as the one expected
    expect(sentArgs('issues:update').at(-1)).toEqual({
      org_id: org,
      id: PICKED_3,
      patch: { parent_id: FAR },
      expected: { parent_id: FAR_KID_2 },
    })
    // the window's Subtasks list shows it at once
    expect(
      document.querySelector('[data-section="subtasks"] [data-related-task="QN-46"]'),
    ).not.toBeNull()
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    expect(document.querySelector('[data-relation-picker]')).toBeNull()
    // Link task lists the current link first, checked, and a press takes it off
    await click(document.querySelector('[aria-label="Link task"]'))
    await nextFrame()
    expect(held.at(-1)?.args).toEqual({ org_id: org, issue_id: FAR, kind: 'link' })
    await held.at(-1)?.answer(pickerBatch([]))
    const current = document.querySelector<HTMLElement>(
      `[data-picker-row="${PICKED_2}"][data-picker-current]`,
    )
    expect(current?.getAttribute('aria-pressed')).toBe('true')
    await click(current)
    // with the relation the list showed, seen from this task
    expect(sentArgs('issues:removeLink')).toEqual([
      { org_id: org, a: FAR, b: PICKED_2, expected: { kind: 'blocked_by' } },
    ])
  })

  it('keeps a current subtask checked and locked in the Subtasks picker once access to it drops while the picker is open', async () => {
    await load()
    const held = holdRelations()
    await openWindow(await noteTask(far()))
    const kid = task(FAR_KID, 42, { title: 'Mount the antenna', parent_id: FAR })
    const withKid = (level: string) =>
      okAnswer(far(), { subtasks: { rows: [{ ...short(kid), level }], complete: true } })
    await answer('taskWindow:task', withKid('lead'))
    await click(document.querySelector('[aria-label="Add subtask"]'))
    await nextFrame()
    await held.at(-1)?.answer(pickerBatch([]))
    const rowOf = () => document.querySelector<HTMLButtonElement>(`[data-picker-row="${FAR_KID}"]`)
    expect(rowOf()?.dataset.pickerCurrent).toBe('')
    expect(rowOf()?.getAttribute('aria-pressed')).toBe('true')
    expect(rowOf()?.disabled).toBe(false)
    // the window's next answer says Mira only views QN-42's project now
    await answer('taskWindow:task', withKid('viewer'))
    // it is still a subtask, so it stays checked, and takes no press
    expect(rowOf()?.dataset.pickerCurrent).toBe('')
    expect(rowOf()?.getAttribute('aria-pressed')).toBe('true')
    expect(rowOf()?.disabled).toBe(true)
    await click(rowOf())
    expect(sentArgs('issues:update')).toEqual([])
  })

  it('keeps a link that only its Edit on the task takes off listed, checked and locked, while the read of a task shown from its answer fails', async () => {
    await load()
    const held = holdRelations()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    // a link to a task in Manuals, which Mira only views, so only her Edit
    // on this task takes it off
    const manual = task(PICKED_2, 45, { title: 'Proof the manual', project_id: 'manuals' })
    await answer('taskWindow:links', {
      state: 'ok',
      links: [
        { id: 'link-ro', source_id: FAR, target_id: PICKED_2, type: 'relates', created_at: AT },
      ],
      tasks: [short(manual)],
      complete: true,
    })
    await click(document.querySelector('[aria-label="Link task"]'))
    await nextFrame()
    await held.at(-1)?.answer(pickerBatch([]))
    const rowOf = () => document.querySelector<HTMLButtonElement>(`[data-picker-row="${PICKED_2}"]`)
    expect(rowOf()?.dataset.pickerCurrent).toBe('')
    expect(rowOf()?.getAttribute('aria-pressed')).toBe('true')
    expect(rowOf()?.disabled).toBe(false)
    // the window's read fails, so Qivo cannot check the task for changes
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => one('taskWindow:task').fail(new Error('Server Error')))
    expect(document.querySelector<HTMLElement>('[data-task-stale]')?.dataset.taskStale).toBe(
      'failed',
    )
    // the link stays current and checked, without a press
    expect(rowOf()?.dataset.pickerCurrent).toBe('')
    expect(rowOf()?.getAttribute('aria-pressed')).toBe('true')
    expect(rowOf()?.disabled).toBe(true)
  })

  it('offers a Viewer of a task shown from its answer only Link task, to a task they can edit', async () => {
    await load()
    holdRelations()
    const row = task(FAR_RO, 41, { title: 'Read the far manual', project_id: 'manuals' })
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    const [parent, subtask, link] = relationButtons()
    for (const control of [parent, subtask]) {
      expect(control?.disabled, control?.getAttribute('aria-label') ?? '').toBe(true)
      expect(await hintOf(control)).toBe(NEEDS_EDIT)
    }
    // Link task waits for the first batch of the sub-projects the person
    // may add tasks to in the task's organization (projectNav.targets),
    // says a link needs Edit on either task once that batch ends empty, and
    // is offered once it holds a row
    expect(relationButtons()[2]?.disabled).toBe(true)
    expect(await hintOf(relationButtons()[2])).toBe(EDITS_UNKNOWN)
    expect(one('projectNav:targets').args).toEqual({ org_id: snap.orgs[0].id })
    await answer('projectNav:targets', { state: 'ok', rows: [], next: null, stopped: false })
    expect(relationButtons()[2]?.disabled).toBe(true)
    expect(await hintOf(relationButtons()[2])).toBe(
      "Needs User or Lead access to either task's project",
    )
    await answer('projectNav:targets', {
      state: 'ok',
      rows: [
        {
          id: 'work',
          org_id: snap.orgs[0].id,
          name: 'Work',
          num: 2,
          parent_id: 'plan',
          parent_name: 'Plan',
          parent_num: 1,
        },
      ],
      next: null,
      stopped: false,
    })
    await act(async () => vi.waitFor(() => expect(relationButtons()[2]?.disabled).toBe(false)))
    expect(link).toBeDefined()
    // the read stops while the page is hidden, and the offer waits for it
    // again once the page shows
    const targetsOpen = () =>
      subs.filter((x) => x.name === 'projectNav:targets' && !x.closed).length
    const setHidden = async (hidden: boolean) => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => (hidden ? 'hidden' : 'visible'),
      })
      await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    }
    try {
      await setHidden(true)
      expect(targetsOpen()).toBe(0)
      await setHidden(false)
      expect(targetsOpen()).toBe(1)
      expect(relationButtons()[2]?.disabled).toBe(true)
    } finally {
      Reflect.deleteProperty(document, 'visibilityState')
    }
  })

  it('waits with the check sentence while its read fails, keeping comments and a typed title', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    await answer('snapshot:threadComments', { comments: [], earlier: false })
    await click(document.querySelector('[data-task-title]'))
    const title = document.querySelector<HTMLTextAreaElement>('[aria-label="Task title"]')
    if (!title) throw new Error('the title field did not open')
    await typeInto(title, 'Tune the antenna twice')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => one('taskWindow:task').fail(new Error('Server Error')))
    expect(document.querySelector<HTMLElement>('[data-task-stale]')?.dataset.taskStale).toBe(
      'failed',
    )
    // the title stays, and its save waits with the reason
    await act(async () => title.blur())
    expect(window.showToast).toHaveBeenCalledWith(STALE_SAVE, 'error')
    expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Task title"]')?.value).toBe(
      'Tune the antenna twice',
    )
    // an image pasted into the description waits with the reason too, and
    // never shows as uploading
    const description = await editorOf('Task description')
    const changes = vi.fn()
    description.on('update', changes)
    window.showToast = vi.fn()
    const image = new File(['png'], 'photo.png', { type: 'image/png' })
    const paste = {
      clipboardData: { files: [image], getData: () => '' },
      preventDefault: () => {},
    } as unknown as ClipboardEvent
    await act(async () => {
      description.view.pasteHTML('', paste)
    })
    expect(changes).not.toHaveBeenCalled()
    expect(window.showToast).toHaveBeenCalledWith(STALE_SAVE, 'error')
    expect(sentArgs('files:uploadUrl')).toEqual([])
    for (const label of ['Status', 'Priority', 'Assignee']) {
      expect(field(label)?.disabled, label).toBe(true)
      expect(await hintOf(field(label)), label).toBe(WAITS_FOR_CHECK)
    }
    const eye = document.querySelector<HTMLButtonElement>('[data-task-subscribe]')
    expect(eye?.disabled).toBe(true)
    expect(await hintOf(eye)).toBe(WAITS_FOR_CHECK)
    const roadmap = document.querySelector<HTMLButtonElement>('[data-plan-on-roadmap]')
    expect(roadmap?.disabled).toBe(true)
    expect(await hintOf(roadmap)).toBe(WAITS_FOR_CHECK)
    // the relation changes wait the same way, Link task included
    for (const control of relationButtons()) {
      expect(control?.disabled, control?.getAttribute('aria-label') ?? '').toBe(true)
      expect(await hintOf(control)).toBe(WAITS_FOR_CHECK)
    }
    // comments still work
    expect(document.querySelector('[data-composer]')).not.toBeNull()
    await act(async () =>
      document.querySelector<HTMLElement>('[aria-label="Task actions"]')?.focus(),
    )
    const item = await taskActions()
    for (const text of ['Move to sub-project…', 'Archive or delete…']) {
      const control = item(text)
      expect(control instanceof HTMLButtonElement && control.disabled, text).toBe(true)
      expect(await hintOf(control), text).toBe(WAITS_FOR_CHECK)
    }
    expect(sentArgs('issues:update')).toEqual([])
  })

  it('shows a task whose subtask list is not whole as a group, with its own fields still editable', async () => {
    await load()
    await openWindow(await noteTask(far()))
    const kid = short(task(FAR_KID, 42, { parent_id: FAR }))
    await answer(
      'taskWindow:task',
      okAnswer(far(), {
        task: { ...far(), has_subtasks: true },
        subtasks: { rows: [kid], complete: false },
      }),
    )
    // a group: no status or reviewer of its own
    expect(field('Status')).toBeNull()
    expect(field('Reviewer')).toBeNull()
    for (const label of ['Priority', 'Assignee']) expect(field(label)?.disabled, label).toBe(false)
    expect(document.querySelector('button[aria-label="Add label"]')).not.toBeNull()
    expect(buttonNamed('browse')).toBeDefined()
    // what Move and Archive or delete take along is unknown
    const item = await taskActions()
    for (const text of ['Move to sub-project…', 'Archive or delete…']) {
      const control = item(text)
      expect(control instanceof HTMLButtonElement && control.disabled, text).toBe(true)
      expect(await hintOf(control), text).toBe(FAMILY_UNKNOWN)
    }
  })

  it('shows a task in a project the person views without a composer, saying it is read-only', async () => {
    await load()
    const row = task(FAR_RO, 41, { title: 'Read the far manual', project_id: 'manuals' })
    const handle = await noteTask(row)
    await openWindow(handle)
    await answer('taskWindow:task', okAnswer(row))
    await answer('snapshot:threadComments', {
      comments: [comment('c-1', FAR_RO, 'mira', 'Mine'), comment('c-2', FAR_RO, 'leo', 'Theirs')],
      earlier: false,
    })
    expect(await hintOf(field('Priority'))).toBe(NEEDS_EDIT)
    // the Roadmap opens a task of a project the person views
    const roadmap = document.querySelector<HTMLButtonElement>('[data-plan-on-roadmap]')
    expect(roadmap?.disabled).toBe(false)
    // the eye follows from the answer, which needs only sight
    expect(document.querySelector<HTMLButtonElement>('[data-task-subscribe]')?.disabled).toBe(false)
    expect(document.querySelector('[data-composer]')).toBeNull()
    // an author edits their own comment; a viewer no one else's
    expect(
      document.querySelector('[data-comment="c-1"] [aria-label="Edit comment"]'),
    ).not.toBeNull()
    expect(document.querySelector('[data-comment="c-2"] [aria-label^="Edit comment"]')).toBeNull()
    const item = await taskActions()
    expect(item('Archive or delete…')).toBeUndefined()
  })

  it('waits for appearance before offering to plan Backlog, without blocking other open tasks', async () => {
    await load()
    const row = far({ status: 'backlog' })
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    const roadmap = () => document.querySelector<HTMLButtonElement>('[data-plan-on-roadmap]')
    expect(roadmap()?.disabled).toBe(true)
    expect(await hintOf(roadmap())).toBe('Loading Roadmap preferences…')
    await answer('taskWindow:task', okAnswer({ ...row, status: 'todo' }))
    expect(roadmap()?.disabled).toBe(false)
  })

  it('turns Plan on roadmap off for a Done task without dates, saying why, and on once it has dates', async () => {
    await load()
    const row = far({ status: 'done' })
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    const roadmap = () => document.querySelector<HTMLButtonElement>('[data-plan-on-roadmap]')
    expect(roadmap()?.textContent).toBe('Plan on roadmap')
    expect(roadmap()?.disabled).toBe(true)
    expect(await hintOf(roadmap())).toBe(
      'A Done task without dates has nothing to plan on the Roadmap.',
    )
    // the same task once someone gives it dates
    const { TODAY_WEEK, weekToISO } = await import('../lib/dates')
    await answer(
      'taskWindow:task',
      okAnswer({ ...row, start_week: weekToISO(TODAY_WEEK), end_week: weekToISO(TODAY_WEEK + 1) }),
    )
    expect(roadmap()?.disabled).toBe(false)
    expect(await hintOf(roadmap())).toBeNull()
  })

  it("shows a group's Progress, Remaining and Plan from a complete list, and unknown from an incomplete one", async () => {
    await load()
    const handle = await noteTask(far())
    await openWindow(handle)
    const kid = (id: string, num: number, extra: Partial<Task>) =>
      short(task(id, num, { parent_id: FAR, ...extra }))
    const kids = [
      kid(FAR_KID, 42, {
        status: 'done',
        remaining_hours: 2,
        start_week: '2026-03-02',
        end_week: '2026-03-09',
      }),
      kid(FAR_KID_2, 43, { remaining_hours: 3, start_week: '2026-03-16', end_week: '2026-03-16' }),
    ]
    const group = { ...far(), has_subtasks: true }
    await answer(
      'taskWindow:task',
      okAnswer(far(), { task: group, subtasks: { rows: kids, complete: true } }),
    )
    const progress = () => document.querySelector('[data-progress]')?.textContent
    expect(progress()).toContain('1 of 2 tasks done, 50%')
    expect(document.querySelector('[data-remaining-rollup]')?.textContent).toBe('Σ 3h')
    expect(document.querySelector('[data-plan-unknown]')).toBeNull()
    const start = document.querySelector<HTMLButtonElement>('[aria-label="Plan start"] button')
    const end = document.querySelector<HTMLButtonElement>('[aria-label="Plan end"] button')
    expect(start?.textContent).toBe('2026-03-02')
    expect(end?.textContent).toBe('2026-03-16')
    expect(start?.disabled).toBe(true)
    expect(end?.disabled).toBe(true)
    expect(dialog()?.textContent).toContain('3w')
    expect(document.querySelector('[data-plan-on-roadmap]')).toBeNull()
    const [setParent, addSubtask] = relationButtons()
    expect(sectionHeadings()).not.toContain('Parent')
    expect(setParent).toBeNull()
    expect(dialog()?.textContent).not.toContain('No parent task.')
    expect(addSubtask?.disabled).toBe(false)
    // the subtasks are rows of the section, from the same read
    expect(
      [...document.querySelectorAll('[data-section="subtasks"] [data-related-task]')].map((r) =>
        r.getAttribute('data-related-task'),
      ),
    ).toEqual(['QN-42', 'QN-43'])
    expect(reads()).toHaveLength(1)
    await answer(
      'taskWindow:task',
      okAnswer(far(), {
        task: group,
        subtasks: { rows: kids.slice(0, 1), complete: false },
      }),
    )
    expect(progress()).toContain('Completion unknown.')
    expect(document.querySelector('[data-remaining-rollup]')?.textContent).toBe('Unknown')
    expect(document.querySelector('[data-plan-unknown]')?.textContent).toBe('Unknown')
    expect(document.querySelector('[data-plan-on-roadmap]')).toBeNull()
    expect(sectionHeadings()).not.toContain('Parent')
  })

  it('offers no relation change over a number address until the task side answers, then offers them', async () => {
    await load()
    holdRelations()
    const { taskRef } = await import('../lib/taskReference')
    const org = snap.orgs[0].id
    await openWindow(taskRef({ org, num: 40 }))
    // the read of the reference by its number serves the window first
    const byNumber = one('taskWindow:task')
    expect(byNumber.args).toEqual({ org_id: org, ref: 'QN-40' })
    await act(async () => byNumber.deliver(okAnswer(far())))
    expect(document.querySelector('[data-task-title]')?.textContent).toBe('Tune the antenna')
    // the task side reads it by its uuid, and until it answers the window
    // takes no relation change, Link task included
    const side = open('taskWindow:task').find((s) => s.args.ref === FAR)
    expect(side?.args).toEqual({ org_id: org, ref: FAR })
    for (const control of relationButtons()) {
      expect(control?.disabled, control?.getAttribute('aria-label') ?? '').toBe(true)
      expect(await hintOf(control)).toBe(WAITS_FOR_CHECK)
    }
    await act(async () => side?.deliver(okAnswer(far())))
    for (const control of relationButtons())
      expect(control?.disabled, control?.getAttribute('aria-label') ?? '').toBe(false)
  })

  it('opens a related task the workspace does not hold from its own read, and names its organization in the address', async () => {
    await load()
    await openWindow(await noteTask(snap.issues[0]))
    const kidRow = task(FAR_KID, 42, { title: 'Wind the coil', parent_id: FAM })
    await answer(
      'taskWindow:task',
      okAnswer(snap.issues[0], {
        task: { ...snap.issues[0], has_subtasks: true },
        subtasks: { rows: [short(kidRow)], complete: true },
      }),
    )
    const row = document.querySelector('[data-section="subtasks"] [data-related-task="QN-42"]')
    await click(row?.querySelector('button'))
    // by a reference that names its organization, number and uuid
    const ref = await noteTask(kidRow)
    expect(onOpen).toHaveBeenCalledWith(ref)
    // the window reads it, in its organization
    expect(one('taskWindow:task').args).toEqual({ org_id: snap.orgs[0].id, ref: FAR_KID })
    const { buildPath, issueLink } = await import('../lib/router')
    expect(buildPath({ view: 'kanban', openIssue: ref })).toBe('/app/testbed/board/tasks/qn-42')
    expect(issueLink(ref)).toBe('/app/testbed/tasks/qn-42')
    await answer('taskWindow:task', okAnswer(kidRow, { parent: short(snap.issues[0], true) }))
    expect(document.querySelector('[data-task-title]')?.textContent).toBe('Wind the coil')
    // its Parent row is the held family task
    expect(document.querySelector('[data-related-task="QN-27"]')?.textContent).toContain(
      'Calibrate the sensor',
    )
  })

  async function createPendingParent() {
    await load()
    const held = holdRelations()
    const showBoard = vi.fn()
    await openWindow(await noteTask(far()), showBoard)
    await answer('taskWindow:task', okAnswer(far()))
    await click(document.querySelector('[aria-label="Set parent"]'))
    await nextFrame()
    await held.at(-1)?.answer(pickerBatch([]))
    const search = document.querySelector<HTMLInputElement>('[data-relation-picker] input')
    if (!search) throw new Error('no picker search')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await typeInto(search, 'Build the mast')
      act(() => {
        vi.runOnlyPendingTimers()
      })
    } finally {
      // The search render can queue a jsdom frame. Dropping its timer stalls later frames.
      vi.runOnlyPendingTimers()
      vi.useRealTimers()
    }
    await held.at(-1)?.answer(pickerBatch([]))
    let confirm!: (num: number) => void
    let refuse!: () => void
    network.mutation.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          confirm = (num) => resolve({ parent_num: num })
          refuse = () => reject(new Error('The task already has a parent'))
        }),
    )
    await click(document.querySelector('[data-picker-create]'))
    const uuid = sentArgs('issues:createParent').at(-1)?.parent_id
    if (typeof uuid !== 'string') throw new Error('Missing new parent ID')
    return { uuid, confirm, refuse, showBoard }
  }

  it('links a new parent by its UUID until the server confirms its number', async () => {
    const { uuid, confirm } = await createPendingParent()
    expect(parentCrumb()?.textContent).toBe('Build the mast')
    expect(parentCrumb()?.getAttribute('href')).toBe(`/app/testbed/tasks/${uuid}`)
    await act(async () => confirm(62))
    expect(parentCrumb()?.getAttribute('href')).toBe('/app/testbed/tasks/qn-62')
  })

  async function followPendingParentToBoard() {
    const pending = await createPendingParent()
    await click(parentCrumb())
    await nextFrame()
    const project = document.querySelector('[data-task-crumb-project="plan"]')
    expect(project?.getAttribute('href')).toBe('/app/testbed/board/p/1')
    await click(project)
    expect(pending.showBoard).toHaveBeenCalledTimes(1)
    const [projectId, reveal] = pending.showBoard.mock.calls[0]
    const { refParts } = await import('../lib/taskReference')
    expect(refParts(reveal)).toEqual({ org: snap.orgs[0].id, uuid: pending.uuid })
    await act(async () => root.render(null))
    const args: BoardArgs = {
      scope: { kind: 'project', org_id: snap.orgs[0].id, project_id: projectId },
      filters: {
        mine: false,
        owners: [],
        priority: null,
        stale_before: null,
        focus: false,
        search: '',
      },
    }
    const { boardRevealHandle } = await import('../views/board/useBoardView')
    await act(async () => P.watchBoard('board:desktop', JSON.stringify(args)))
    snap.issues.push(task(PICKED, 61, { title: 'Check the fixtures' }))
    const show = async () => {
      await answer('tasks:board', boardStandIn(snap, args))
      return boardRevealHandle('desktop', reveal)
    }
    return { ...pending, show }
  }

  it('reveals the saved parent when another task took its temporary number', async () => {
    const { uuid, confirm, show } = await followPendingParentToBoard()
    await act(async () => confirm(62))
    snap.issues.push(task(uuid, 62, { title: 'Build the mast' }), far({ parent_id: uuid }))
    expect(await show()).toBe('QN-62')
  })

  it('does not reveal a different task when the server refuses the new parent', async () => {
    const { uuid, refuse, show } = await followPendingParentToBoard()
    await act(async () => refuse())
    expect(P.refusedCreate(uuid)).toBe(true)
    expect(await show()).toBeUndefined()
    expect(P.viewTask('board:desktop', PICKED)?.id).toBe('QN-61')
  })

  it('copies a link to a new parent but only offers its task ID once confirmed', async () => {
    const { uuid, confirm } = await createPendingParent()
    await click(parentCrumb())
    await nextFrame()
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const taskId = () => document.querySelector('[data-issue-key]')
    await click(taskId())
    expect(writeText).not.toHaveBeenCalled()
    const menu = await taskActions()
    expect.soft(menu('Copy task ID')?.disabled).toBe(true)
    await click(menu('Copy link'))
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/app/testbed/tasks/${uuid}`)
    expect.soft(window.showToast).toHaveBeenCalledWith('Copied task link')
    await act(async () => confirm(62))
    const saved = await taskActions()
    await click(saved('Copy task ID'))
    expect(writeText).toHaveBeenLastCalledWith('QN-62')
    writeText.mockClear()
    await click(taskId())
    expect(writeText).toHaveBeenCalledExactlyOnceWith('QN-62')
  })

  it("opens a subtask's parent from its title after the project and sub-project in Task location", async () => {
    await load()
    const kid = task(FAR_KID, 42, { title: 'Mount the antenna', parent_id: FAR })
    await openWindow(await noteTask(kid))
    await answer('taskWindow:task', okAnswer(kid, { parent: short(far(), true) }))
    const links = () => [
      ...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Task location"] a[href]'),
    ]
    expect(links().map((link) => link.textContent)).toEqual(['Plan', 'Work', 'Tune the antenna'])
    expect(links().map((link) => link.getAttribute('href'))).toEqual([
      '/app/testbed/board/p/1',
      '/app/testbed/board/p/2',
      '/app/testbed/tasks/qn-40',
    ])
    expect(buttonNamed('Plan on roadmap')?.disabled).toBe(false)
    expect(sectionHeadings()).toContain('Parent')
    const changeParent = document.querySelector<HTMLButtonElement>('[aria-label="Change parent"]')
    expect(changeParent?.disabled).toBe(false)
    expect(document.querySelector('[data-section="subtasks"]')).toBeNull()
    await focusControl(links()[2])
    await click(links()[2])
    expect(one('taskWindow:task').args).toEqual({ org_id: snap.orgs[0].id, ref: FAR })
    await answer(
      'taskWindow:task',
      okAnswer(far(), {
        task: { ...far(), has_subtasks: true },
        subtasks: { rows: [short(kid)], complete: true },
      }),
    )
    await expectTaskFocus('Tune the antenna')
    expect(links().map((link) => link.textContent)).toEqual(['Plan', 'Work'])
  })

  it.each(['Remove parent', 'a remote edit'])(
    'keeps focus in the subtask when %s detaches it',
    async (action) => {
      await load()
      const kid = task(FAR_KID, 42, { title: 'Mount the antenna' })
      await openWindow(await noteTask(kid))
      await answer(
        'taskWindow:task',
        okAnswer({ ...kid, parent_id: FAR }, { parent: short(far(), true) }),
      )
      if (action === 'Remove parent') {
        const remove = document.querySelector<HTMLButtonElement>('[aria-label="Remove parent"]')
        await focusControl(remove)
        await click(remove)
      } else {
        await focusControl(parentCrumb())
        await answer('taskWindow:task', okAnswer(kid))
      }
      expect(parentCrumb()).toBeNull()
      await expectTaskFocus('Mount the antenna')
    },
  )

  it('keeps the read and the view when a phone switches from Details back to Activity', async () => {
    viewport(true)
    await load()
    const handle = await noteTask(far())
    await openWindow(handle)
    await answer('taskWindow:task', okAnswer(far()))
    const read = one('taskWindow:task')
    await click(buttonNamed('Details'))
    expect(one('taskWindow:links')).toBeDefined()
    expect(one('taskWindow:task')).toBe(read)
    await click(buttonNamed('Activity'))
    expect(open('taskWindow:links')).toEqual([])
    expect(one('taskWindow:task')).toBe(read)
    expect(document.querySelector('[data-task-title]')?.textContent).toBe('Tune the antenna')
  })

  it("holds focus on a phone while its task's read is asked, and gives it to Back once the task shows", async () => {
    viewport(true)
    await load()
    // the phone list's row the task opened from
    const row = document.body.appendChild(document.createElement('button'))
    row.focus()
    await openWindow(await noteTask(far()))
    await act(async () => vi.waitFor(() => expect(document.activeElement).toBe(dialog())))
    expect(note()?.textContent).toBe('Loading QN-40…')
    await answer('taskWindow:task', okAnswer(far()))
    expect(document.activeElement?.matches('[data-mobile-task-back]')).toBe(true)
  })

  it('gives focus to Back again on a phone once the window shows a related task it switched to', async () => {
    viewport(true)
    await load()
    await openWindow(await noteTask(snap.issues[0]))
    const kidRow = task(FAR_KID, 42, { title: 'Wind the coil', parent_id: FAM })
    await answer(
      'taskWindow:task',
      okAnswer(snap.issues[0], {
        task: { ...snap.issues[0], has_subtasks: true },
        subtasks: { rows: [short(kidRow)], complete: true },
      }),
    )
    // the focus the window gives once after it opened is spent on this task
    await act(async () =>
      vi.waitFor(() =>
        expect(document.activeElement?.matches('[data-mobile-task-back]')).toBe(true),
      ),
    )
    await click(buttonNamed('Details'))
    const row = document.querySelector('[data-section="subtasks"] [data-related-task="QN-42"]')
    await click(row?.querySelector('button'))
    expect(note()?.textContent).toBe('Loading QN-42…')
    await answer('taskWindow:task', okAnswer(kidRow, { parent: short(snap.issues[0], true) }))
    expect(document.querySelector('[data-task-title]')?.textContent).toBe('Wind the coil')
    expect(document.activeElement?.matches('[data-mobile-task-back]')).toBe(true)
  })
})

describe('an image pasted into a description shown from its answer', { timeout: 30_000 }, () => {
  const image = () => new File(['png'], 'photo.png', { type: 'image/png' })
  const paste = (editor: Awaited<ReturnType<typeof editorOf>>, ...files: File[]) =>
    act(async () => {
      editor.view.pasteHTML('', {
        clipboardData: { files, getData: () => '' },
        preventDefault: () => {},
      } as unknown as ClipboardEvent)
    })
  /* Hold the URL until post, finish or fail. Only finish answers the attach,
     so a discard after post can race a server that already has the file. */
  function holdUpload() {
    const upload: { resolve?: (url: string) => void; reject?: (error: unknown) => void } = {}
    let attach: (() => void) | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ storageId: 'st-1' }) })),
    )
    network.query.mockImplementation((ref) =>
      Promise.resolve(
        getFunctionName(ref) === 'files:mintUrls' ? { attachments: {}, avatars: {} } : null,
      ),
    )
    network.mutation.mockImplementation((ref, args) => {
      const name = getFunctionName(ref)
      if (name === 'files:uploadUrl')
        return new Promise((resolve, reject) => Object.assign(upload, { resolve, reject }))
      if (name === 'files:attach')
        return new Promise((resolve) => {
          attach = () =>
            resolve({
              attachment: {
                id: args.id,
                issue_id: args.issue_id,
                name: args.name,
                mime: args.mime,
                size_bytes: 3,
                storage_id: 'st-1',
                inline: true,
                created_at: AT,
              },
            })
        })
      return Promise.resolve(null)
    })
    const asked = () =>
      vi.waitFor(() => {
        if (!upload.resolve) throw new Error('the upload has not asked for its URL')
      })
    const settle = (step: () => void) =>
      act(async () => {
        step()
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    const post = async () => {
      await asked()
      await settle(() => upload.resolve?.('https://convex.example/upload'))
    }
    return {
      asked,
      post,
      finish: async () => {
        if (!attach) await post()
        const reply = await vi.waitFor(() => {
          if (!attach) throw new Error('the upload did not attach')
          return attach
        })
        const id = String(sentArgs('files:attach').at(-1)?.id)
        attach = undefined
        await settle(reply)
        return id
      },
      fail: async () => {
        await asked()
        await settle(() => upload.reject?.(new Error('Server Error')))
      },
    }
  }
  /* The descriptions the window saved, in order. */
  const descriptions = () =>
    sentArgs('issues:update').map(({ patch }) =>
      String((patch as { description?: string }).description),
    )
  /* Whether description `text` holds the image `attId`, the words typed
     with it, and no placeholder. */
  const holdsImage = (text: string | undefined, attId: string) =>
    !!text?.includes(`(att:${attId})`) && text.includes('Twice.') && !text.includes('uploading:')

  const uploadStatus = () => document.querySelector('[data-task-description] [role="status"]')

  function expectUploading() {
    expect(uploadStatus()?.textContent).toBe('Uploading file')
    expect(buttonNamed('Save')?.disabled).toBe(true)
    expect(buttonNamed('Discard changes')?.disabled).toBe(false)
  }

  async function pasteOverDraft() {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () =>
      description.chain().focus('end').insertContent(' Twice.').selectAll().run(),
    )
    await paste(description, image(), image())
    await upload.asked()
    return upload
  }

  it('saves the selected draft intact when every replacement image fails', async () => {
    const upload = await pasteOverDraft()
    expectUploading()
    await click(buttonNamed('Save'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await upload.fail()
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    expect(descriptions()).toEqual([])
    await upload.fail()
    expect(descriptions()).toEqual([])
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual(['Measure the gain at **three** heights. Twice.'])
    expect(uploadStatus()).toBeNull()
  })

  it('saves the entire code block when an image fails at a caret inside it', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () =>
      description.chain().setContent('<pre><code>gain = 3</code></pre>').setTextSelection(5).run(),
    )
    await paste(description, image())
    await upload.asked()
    expectUploading()
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await upload.fail()
    expect(descriptions()).toEqual([])
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([['```', 'gain = 3', '```'].join('\n')])
  })

  it('keeps the caret and both Undo and Redo when every image fails', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () => description.chain().focus('end').insertContent(' Twice.').run())
    await act(async () => description.commands.insertContentAt(1, 'First, '))
    await act(async () => description.commands.undo())
    await act(async () => description.commands.setTextSelection(7))
    await paste(description, image(), image())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await upload.fail()
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    await upload.fail()
    expect(description.state.selection).toMatchObject({ from: 7, to: 7 })
    await act(async () => description.commands.undo())
    expect(description.getText()).toBe('Measure the gain at three heights.')
    await act(async () => description.commands.redo())
    expect(description.getText()).toBe('Measure the gain at three heights. Twice.')
    await act(async () => description.commands.redo())
    expect(description.getText()).toBe('First, Measure the gain at three heights. Twice.')
  })

  it('undoes typing after a paste separately from all the successful images in order', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () => description.chain().focus('end').insertContent(' Twice.').run())
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(AT))
    await paste(description, image(), image(), image())
    const first = await upload.finish()
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await upload.fail()
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(3))
    const last = await upload.finish()
    await act(async () => description.commands.insertContent(' Again.'))
    now.mockRestore()
    await act(async () => description.commands.undo())
    await click(buttonNamed('Save'))
    const draft = 'Measure the gain at **three** heights. Twice.'
    expect(descriptions()).toEqual([`${draft}![photo.png](att:${first})![photo.png](att:${last})`])
    const reopened = await editorOf('Task description')
    await act(async () => reopened.commands.undo())
    await click(buttonNamed('Save'))
    expect(descriptions()[1]).toBe(draft)
  })

  it('keeps a failed replacement across checklist items out of Undo and Redo', async () => {
    await load()
    const task = far({ description: '- [x] Alpha\n- [ ] Beta' })
    await openWindow(await noteTask(task))
    await answer('taskWindow:task', okAnswer(task))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    const { view } = description
    const [alpha, beta] = view.dom.querySelectorAll('li p')
    const from = view.posAtDOM(alpha, 0) + 2
    const to = view.posAtDOM(beta, 0) + 2
    await act(async () => description.commands.setTextSelection({ from, to }))
    await paste(description, image())
    expectUploading()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await upload.fail()
    await act(async () => description.commands.undo())
    await act(async () => description.commands.redo())
    expect(Array.from(view.dom.querySelectorAll('li p'), (p) => p.textContent)).toEqual([
      'Alpha',
      'Beta',
    ])
    expect(view.state.selection).toMatchObject({ from, to })
    expect(document.querySelector('[data-task-description] .mdactions')?.textContent).toBe('Done')
  })

  it('replaces a selection only with successful images and undoes the replacement in one step', async () => {
    const upload = await pasteOverDraft()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await upload.fail()
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    expectUploading()
    expect(descriptions()).toEqual([])
    const id = await upload.finish()
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([`![photo.png](att:${id})`])
    const reopened = await editorOf('Task description')
    await act(async () => reopened.commands.undo())
    await click(buttonNamed('Save'))
    expect(descriptions()[1]).toBe('Measure the gain at **three** heights. Twice.')
  })

  it('saves an upload example in a code block without waiting for a file', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const description = await editorOf('Task description')
    const example = '![preview](uploading:12345678)'
    await act(async () => description.commands.setContent(`<pre><code>${example}</code></pre>`))
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([['```', example, '```'].join('\n')])
    expect(sentArgs('files:uploadUrl')).toEqual([])
  })

  async function openInboxPane() {
    await load()
    const { IssueDetail } = await import('./IssueDetail')
    const props = { issueId: await noteTask(far()), onOpen, onClose }
    const render = (popOut: boolean) =>
      act(async () =>
        root.render(
          <TooltipProvider>
            <IssueDetail {...props} embedded />
            {popOut && <IssueDetail {...props} holdThread />}
          </TooltipProvider>,
        ),
      )
    await render(false)
    await answer('taskWindow:task', okAnswer(far()))
    const toggle = document.querySelector('[data-desc-toggle]')
    if (toggle) await click(toggle)
    return render
  }

  it('keeps the Inbox description draft and its image when Details widens to a pane', async () => {
    viewport(true)
    const render = await openInboxPane()
    await click(buttonNamed('Details'))
    await click(document.querySelector('[data-task-description] p'))
    const description = await editorOf('Task description')
    await act(async () => description.chain().focus('end').insertContent(' Twice.').run())
    const upload = holdUpload()
    await paste(description, image())
    const id = await upload.finish()
    viewport(false)
    await render(false)
    expect(document.querySelector('[data-desc-toggle]')?.getAttribute('aria-expanded')).toBe('true')
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([
      `Measure the gain at **three** heights. Twice.![photo.png](att:${id})`,
    ])
    expect(sentArgs('files:removeAttachment')).toEqual([])
  })

  it('keeps an Inbox description for retry when collapsing it during a refused save', async () => {
    await openInboxPane()
    const editor = await editorOf('Task description')
    await act(async () => editor.commands.setContent('Measure at four heights.'))
    const reply = await holdSave()
    await click(document.querySelector('[data-desc-toggle]'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await reply(new ConvexError({ code: 'rule', message: 'Refused' }))
    const text = document.querySelector('[data-task-description] [role="textbox"]')
    expect(text?.textContent).toBe('Measure at four heights.')
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual(['Measure at four heights.', 'Measure at four heights.'])
  })

  it('saves the Inbox pane’s image after closing the same task’s pop-out editor', async () => {
    const render = await openInboxPane()
    const description = await editorOf('Task description')
    await render(true)
    await click(document.querySelector('[role="dialog"] [aria-label="Edit description"]'))
    await click(buttonNamed('Done', document.querySelector('[role="dialog"]')!))
    await render(false)
    const upload = holdUpload()
    await act(async () => description.commands.focus('end'))
    await paste(description, image())
    await upload.asked()
    const id = await upload.finish()
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([
      `Measure the gain at **three** heights.![photo.png](att:${id})`,
    ])
    expect(sentArgs('files:removeAttachment')).toEqual([])
    expect(uploadStatus()).toBeNull()
  })

  it('locks only the description until the last image settles and leaves focus in the comment', async () => {
    await load()
    const task = far({ description: '- [ ] Log' })
    await openWindow(await noteTask(task))
    await answer('taskWindow:task', okAnswer(task))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    const text = description.view.dom
    const bold = document.querySelector<HTMLButtonElement>(
      '[data-task-description] button[aria-label^="Bold"]',
    )!
    await act(async () => {
      description.commands.focus('end')
      description.view.focus()
    })
    await paste(description, image(), image())
    await upload.asked()
    expectUploading()
    expect(document.activeElement).toBe(uploadStatus())
    expect(text.getAttribute('contenteditable')).toBe('false')
    expect(bold.disabled).toBe(true)
    await click(text.querySelector('input[type="checkbox"]'))
    await paste(description, image())
    await act(async () =>
      description.view.pasteText('Replacement', new Event('paste') as ClipboardEvent),
    )
    const id = await upload.finish()
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    expectUploading()
    expect(text.getAttribute('contenteditable')).toBe('false')
    const composer = await editorOf('Leave a comment')
    await act(async () => {
      composer.view.focus()
      composer.view.pasteText('Check again.', new Event('paste') as ClipboardEvent)
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await upload.fail()
    expect(uploadStatus()).toBeNull()
    expect(text.getAttribute('contenteditable')).toBe('true')
    expect(bold.disabled).toBe(false)
    expect(document.activeElement).toBe(composer.view.dom)
    expect(composer.getText()).toBe('Check again.')
    await click(buttonNamed('Save', document.querySelector('[data-task-description]')!))
    expect(descriptions()).toEqual([`- [ ] Log![photo.png](att:${id})`])
  })

  it('saves the draft and the next image when preparing the first image fails', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () => description.chain().focus('end').insertContent(' Twice.').run())
    const broken = image()
    vi.spyOn(broken, 'size', 'get').mockImplementation(() => {
      throw new DOMException('Cannot read this file', 'NotReadableError')
    })
    await paste(description, broken, image())
    await upload.asked()
    expectUploading()
    expect(descriptions()).toEqual([])
    const id = await upload.finish()
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([
      `Measure the gain at **three** heights. Twice.![photo.png](att:${id})`,
    ])
    expect(uploadStatus()).toBeNull()
  })

  it('discards all edits, removes the first image, aborts the next and skips the rest', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () => description.chain().focus('end').insertContent(' Twice.').run())
    const queued = image()
    const read = vi.spyOn(queued, 'size', 'get')
    await paste(description, image(), image(), queued)
    const first = await upload.finish()
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    vi.mocked(fetch).mockImplementationOnce(
      (_url, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
        }),
    )
    await upload.post()
    const posts = vi.mocked(fetch).mock.calls
    const signal = posts[1][1]?.signal
    await click(buttonNamed('Discard changes'))
    expect(signal?.aborted).toBe(true)
    expect(posts[0][1]?.signal).toBe(signal)
    expect(read).not.toHaveBeenCalled()
    expect(sentArgs('files:uploadUrl')).toHaveLength(2)
    expect(sentArgs('files:removeAttachment')).toEqual([{ org_id: snap.orgs[0].id, id: first }])
    expect(window.showToast).not.toHaveBeenCalled()
    expect(descriptions()).toEqual([])
    expect(uploadStatus()).toBeNull()
    const reopened = await editorOf('Task description')
    await act(async () => reopened.commands.redo())
    expect(reopened.getText()).toBe('Measure the gain at three heights.')
    expect(reopened.view.dom.querySelector('img, [data-att]')).toBeNull()
  })

  it('offers no Save on close and cancels a pending paste when the editor closes', async () => {
    const upload = await pasteOverDraft()
    const { currentQuestion, discardAndClose } = await import('../lib/discardQuestion')
    await click(document.querySelector('[data-desc-popout]'))
    const question = await vi.waitFor(() => {
      const ask = currentQuestion()
      if (!ask) throw new Error('Missing discard question')
      return ask
    })
    expect(question.what).toEqual(['description'])
    expect(question.saves).toBeNull()
    await act(async () => discardAndClose(question))
    await upload.post()
    expect(fetch).not.toHaveBeenCalled()
    expect(sentArgs('files:uploadUrl')).toHaveLength(1)
    expect(window.showToast).not.toHaveBeenCalled()
    const reopened = await editorOf('Task description')
    expect(reopened.getText()).toBe('Measure the gain at three heights.')
  })

  it('keeps the image for retry when opening the description window during a refused save', async () => {
    const { upload } = await pasteIntoList()
    const id = await upload.finish()
    const reply = await holdSave()
    await click(document.querySelector('[data-desc-popout]'))
    const editor = await editorOf('Task description')
    await act(async () => editor.chain().focus('end').insertContent(' Again.').run())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await reply(new ConvexError({ code: 'rule', message: 'Refused' }))
    expect(sentArgs('files:removeAttachment')).toEqual([])
    await click(buttonNamed('Save'))
    const text = `- Log![photo.png](att:${id})`
    expect(descriptions()).toEqual([text, `${text} Again.`])
    await click(document.querySelector('[data-desc-popout]'))
    const saved = document.querySelector('[data-focus-window="Description"] [data-att]')
    expect(saved?.getAttribute('data-att')).toBe(id)
  })

  it('shows the Inbox pane’s new image in a second task window only once saved', async () => {
    const render = await openInboxPane()
    const description = await editorOf('Task description')
    const upload = holdUpload()
    await act(async () => description.commands.focus('end'))
    await paste(description, image())
    const id = await upload.finish()
    const reply = await holdSave()
    await render(true)
    const other = document.querySelector('[role="dialog"] [data-task-description]')!
    expect(other.textContent).toContain('Measure the gain at three heights.')
    expect(other.querySelector('[data-att]')).toBeNull()
    const url = `https://files.test/files/${id}`
    network.query.mockClear().mockResolvedValueOnce({
      attachments: { [id]: { url, exp: Date.now() / 1000 + 600 } },
      avatars: {},
    })
    vi.mocked(fetch).mockRejectedValue(new TypeError('Cross-origin image'))
    await reply()
    const mints = network.query.mock.calls
      .filter(([ref]) => getFunctionName(ref) === 'files:mintUrls')
      .map(([, args]) => args)
    expect(mints).toEqual([{ org_id: snap.orgs[0].id, attachment_ids: [id] }])
    expect(other.querySelector('img')?.src).toBe(url)
  })

  it('can discard an upload started while the previous description save is pending', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () => description.chain().focus('end').insertContent(' Twice.').run())
    await paste(description, image())
    const saved = await upload.finish()
    const reply = await holdSave()
    await act(async () => description.commands.insertContent(' Then report.'))
    await paste(description, image())
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    await click(buttonNamed('Discard changes'))
    expect(uploadStatus()).toBeNull()
    await upload.post()
    expect(fetch).toHaveBeenCalledTimes(1)
    await reply()
    expect(descriptions()).toEqual([
      `Measure the gain at **three** heights. Twice.![photo.png](att:${saved})`,
    ])
    expect(sentArgs('files:removeAttachment')).toEqual([])
    const reopened = await editorOf('Task description')
    expect(reopened.getText()).toBe('Measure the gain at three heights. Twice.')
  })

  it('keeps a new draft locked when an upload from the discarded draft finishes', async () => {
    const { upload: old } = await pasteIntoList()
    await old.post()
    expect(sentArgs('files:attach')).toHaveLength(1)
    await click(buttonNamed('Discard changes'))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () => {
      description.commands.focus('end')
      description.view.focus()
    })
    await paste(description, image())
    await upload.asked()
    const discarded = await old.finish()
    expect(sentArgs('files:removeAttachment')).toEqual([{ org_id: snap.orgs[0].id, id: discarded }])
    expect(uploadStatus()?.textContent).toBe('Uploading file')
    expect(description.view.dom.getAttribute('contenteditable')).toBe('false')
    const id = await upload.finish()
    expect(document.activeElement).toBe(description.view.dom)
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([`- Log![photo.png](att:${id})`])
  })

  async function pasteIntoList() {
    await load()
    const task = { ...far(), description: '- Log' }
    await openWindow(await noteTask(task))
    await answer('taskWindow:task', okAnswer(task))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () => description.commands.focus('end'))
    await paste(description, image())
    await upload.asked()
    return { description, upload }
  }

  const descriptionConflict = () =>
    new ConvexError({
      code: 'conflict',
      reason: 'field_changed',
      message: 'description of QN-40 changed since you read it',
      changes: [{ record: 'task', id: FAR, field: 'description', by: 'leo', at: AT }],
    })

  async function refuseSaveOver(text: string) {
    await answer('taskWindow:task', okAnswer(far({ description: text })))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    network.mutation.mockRejectedValueOnce(descriptionConflict())
    await click(buttonNamed('Save'))
  }

  it('removes a refused image when a save conflict arrives after discarding the next upload', async () => {
    const { description, upload } = await pasteIntoList()
    const id = await upload.finish()
    const reply = await holdSave()
    expect(descriptions()).toEqual([`- Log![photo.png](att:${id})`])
    await paste(description, image())
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    await click(buttonNamed('Discard changes'))
    await upload.post()
    expect(sentArgs('files:removeAttachment')).toEqual([])
    await answer('taskWindow:task', okAnswer(far({ description: 'Their log' })))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await reply(descriptionConflict())
    expect(sentArgs('files:removeAttachment')).toEqual([{ org_id: snap.orgs[0].id, id }])
    expect((await editorOf('Task description')).getText()).toBe('Their log')
  })

  it('removes an image in its original organization when the save fails after the task window closes', async () => {
    const { upload } = await pasteIntoList()
    const id = await upload.finish()
    const reply = await holdSave()
    await act(async () => root.render(<TooltipProvider>{null}</TooltipProvider>))
    expect(open('taskWindow:task')).toEqual([])
    expect(sentArgs('files:removeAttachment')).toEqual([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await reply(new ConvexError({ code: 'rule', message: 'Refused' }))
    expect(sentArgs('files:removeAttachment')).toEqual([{ org_id: snap.orgs[0].id, id }])
  })

  it('does not bring back a discarded draft when a pending save fails with the editor still open', async () => {
    const { description, upload } = await pasteIntoList()
    const id = await upload.finish()
    const reply = await holdSave()
    await paste(description, image())
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    const { currentQuestion, discardAndClose } = await import('../lib/discardQuestion')
    await act(async () => {
      uploadStatus()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    const question = await vi.waitFor(() => {
      const ask = currentQuestion()
      if (!ask) throw new Error('Missing discard question')
      return ask
    })
    await act(async () => discardAndClose(question))
    await upload.post()
    expect(sentArgs('files:removeAttachment')).toEqual([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await reply(new ConvexError({ code: 'rule', message: 'Refused' }))
    expect(sentArgs('files:removeAttachment')).toEqual([{ org_id: snap.orgs[0].id, id }])
    expect(description.view.dom.querySelector('img, [data-att]')).toBeNull()
    expect(description.view.dom.querySelector('li')?.textContent).toBe('Log')
    expect(buttonNamed('Save')).toBeUndefined()
  })

  it('discards only the image no saved description took after a save conflict', async () => {
    const { description, upload } = await pasteIntoList()
    const saved = await upload.finish()
    await paste(description, image())
    await vi.waitFor(() => expect(sentArgs('files:uploadUrl')).toHaveLength(2))
    const draft = await upload.finish()
    await refuseSaveOver(`Their log ![photo.png](att:${saved})`)
    expect(descriptions()).toEqual([`- Log![photo.png](att:${saved})![photo.png](att:${draft})`])
    await answer('taskWindow:task', okAnswer(far({ description: 'Updated log' })))
    await click(buttonNamed('Discard changes'))
    expect(sentArgs('files:removeAttachment')).toEqual([{ org_id: snap.orgs[0].id, id: draft }])
  })

  it('keeps a copied draft image through a save conflict, another refusal and a retry', async () => {
    const { description, upload } = await pasteIntoList()
    const id = await upload.finish()
    const text = `- Log![photo.png](att:${id})`
    await refuseSaveOver('Their log')
    const copy = description.getHTML()
    const pasteBack = () =>
      act(async () => {
        description.commands.selectAll()
        description.view.pasteHTML(copy, new Event('paste') as ClipboardEvent)
      })
    await pasteBack()
    network.mutation.mockRejectedValueOnce(new ConvexError({ code: 'rule', message: 'Refused' }))
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([text, text])
    await pasteBack()
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([text, text, text])
    expect(sentArgs('issues:update')[2].expected).toEqual({
      description: printOf(descriptionForm('Their log')),
    })
    expect(sentArgs('files:removeAttachment')).toEqual([])
  })

  it('keeps the uploaded image when undoing a list conversion after saving and reopening', async () => {
    const { description, upload } = await pasteIntoList()
    await act(async () => description.commands.toggleTaskList())
    const id = await upload.finish()
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([`- [ ] Log![photo.png](att:${id})`])
    const reopened = await editorOf('Task description')
    await act(async () => reopened.commands.undo())
    await act(async () => reopened.commands.redo())
    expect(document.querySelector('[data-task-description] .mdactions')?.textContent).toBe('Done')
    await act(async () => reopened.commands.undo())
    await click(buttonNamed('Save'))
    expect(descriptions()[1]).toBe(`- Log![photo.png](att:${id})`)
  })

  it('undoes a list conversion without reviving an upload that failed', async () => {
    const { description, upload } = await pasteIntoList()
    await act(async () => description.commands.toggleTaskList())
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await upload.fail()
    await act(async () => description.commands.undo())
    expect(description.view.dom.querySelector('ul li')?.textContent).toBe('Log')
    expect(document.querySelector('[data-task-description] .mdactions')?.textContent).toBe('Done')
  })

  it.each(['before replacement', 'after replacement'])(
    'restores replaced text without a deleted image that finished uploading %s',
    async (when) => {
      const { description, upload } = await pasteIntoList()
      if (when === 'before replacement') await upload.finish()
      await act(async () => description.chain().toggleTaskList().setContent('Summary').run())
      if (when === 'after replacement') {
        expectUploading()
        await click(buttonNamed('Save'))
        expect(descriptions()).toEqual([])
        await upload.finish()
      }
      await click(buttonNamed('Save'))
      expect(descriptions()).toEqual(['Summary'])
      const reopened = await editorOf('Task description')
      expect(sentArgs('files:removeAttachment')).toEqual([
        { org_id: snap.orgs[0].id, id: sentArgs('files:attach')[0].id },
      ])
      await act(async () => reopened.commands.undo())
      await click(buttonNamed('Save'))
      expect(descriptions()[1]).toBe('- Log')
    },
  )

  it('requires Save after uploading and lets Undo remove later typing without undoing the upload', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () => description.chain().focus('end').insertContent(' Twice.').run())
    await paste(description, image())
    await upload.asked()
    await act(async () => description.commands.insertContentAt(1, 'First, '))
    await act(async () => {
      uploadStatus()?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }),
      )
    })
    await click(buttonNamed('Save'))
    expect(window.showToast).not.toHaveBeenCalled()
    expect(descriptions()).toEqual([])
    const attId = await upload.finish()
    expect(descriptions()).toEqual([])
    await click(buttonNamed('Save'))
    expect(descriptions()).toHaveLength(1)
    expect(holdsImage(descriptions()[0], attId)).toBe(true)
    expect(descriptions()[0]).toMatch(/^First, Measure/)
    const reopened = await editorOf('Task description')
    await act(async () => reopened.commands.undo())
    await click(buttonNamed('Save'))
    expect(descriptions()[1]).toMatch(/^Measure/)
    expect(holdsImage(descriptions()[1], attId)).toBe(true)
  })

  it('removes an image whose draft was discarded, in the task’s organization, though the window closed before it uploaded', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await paste(description, image())
    await upload.post()
    expect(sentArgs('files:attach')).toHaveLength(1)
    await click(buttonNamed('Discard changes'))
    await act(async () => root.render(<TooltipProvider>{null}</TooltipProvider>))
    expect(open('taskWindow:task')).toEqual([])
    const attId = await upload.finish()
    expect(descriptions()).toEqual([])
    expect(sentArgs('files:removeAttachment')).toEqual([{ org_id: snap.orgs[0].id, id: attId }])
  })

  it('keeps the draft for an explicit Save without the image when its upload fails', async () => {
    await load()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    const upload = holdUpload()
    const description = await editorOf('Task description')
    await act(async () => description.chain().focus('end').insertContent(' Twice.').run())
    await paste(description, image())
    await upload.asked()
    await click(buttonNamed('Save'))
    expect(descriptions()).toEqual([])
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await upload.fail()
    expect(descriptions()).toEqual([])
    await click(buttonNamed('Save'))
    expect(descriptions()).toHaveLength(1)
    expect(descriptions()[0]).toContain('Measure the gain at **three** heights. Twice.')
    expect(descriptions()[0]).not.toMatch(/uploading:|att:/)
    expect(sentArgs('files:attach')).toEqual([])
  })
})

describe('the task window when the home organization changes', { timeout: 30_000 }, () => {
  const BETA = 'org-beta'
  /* Mira also holds a seat in Beta, which holds its own QN-40. */
  const withBeta = (next: Snapshot) => {
    const org = next.orgs[0]
    next.orgs.push({ ...org, id: BETA, slug: 'beta', name: 'Beta' })
    const mira = next.profiles.find((p) => p.id === 'mira')
    if (!mira) throw new Error('missing Mira')
    next.profiles.push({ ...mira, id: 'mira-beta', org_id: BETA, org_role: 'user' })
    next.myProfileIds.push('mira-beta')
    const work = next.projects.find((p) => p.id === 'work')
    if (!work) throw new Error('missing Work')
    next.projects.push(
      {
        ...work,
        id: 'beta-plan',
        org_id: BETA,
        type: 'meta',
        key: 'BP',
        num: 1,
        name: 'Beta plan',
        parent_id: undefined,
        lead_id: 'mira-beta',
      },
      {
        ...work,
        id: 'beta-work',
        org_id: BETA,
        key: 'BW',
        num: 2,
        name: 'Beta work',
        parent_id: 'beta-plan',
      },
    )
    next.issues.push(
      task('beta-40', 40, { org_id: BETA, project_id: 'beta-work', title: 'Beta task 40' }),
    )
  }

  for (const state of ['ok', 'archived'] as const)
    it(`keeps showing ${state === 'ok' ? 'a task from its answer' : 'an archived task'}, and its address names it, when the new home holds its number`, async () => {
      await load(false, withBeta)
      expect(P.homeOrg).toBe(snap.orgs[0].id)
      const ref = await noteTask(far())
      await openWindow(ref)
      expect(shownHandle).toBe(ref)
      await answer('taskWindow:task', state === 'ok' ? okAnswer(far()) : archivedAnswer(far()))
      const { buildPath, issueLink } = await import('../lib/router')
      const address = () => buildPath({ view: 'kanban', openIssue: shownHandle })
      expect(address()).toBe('/app/testbed/board/tasks/qn-40')
      // Mira's Testbed seat becomes a guest one: Beta is her home now,
      // where QN-40 is Beta's own task
      const next = structuredClone(snap)
      for (const p of next.profiles) if (p.id === 'mira') p.org_role = 'guest'
      await act(async () => publish(next))
      expect(P.homeOrg).toBe(BETA)
      // the reference names its organization by id, so it does not move,
      // and the window goes on showing the task
      expect(shownHandle).toBe(ref)
      expect(document.querySelector('[data-task-title]')?.textContent).toBe('Tune the antenna')
      expect(dialog()?.hasAttribute('data-task-archived')).toBe(state === 'archived')
      expect(one('taskWindow:task').args).toEqual({ org_id: snap.orgs[0].id, ref: FAR })
      // and the address and Copy link name it in Testbed
      expect(address()).toBe('/app/testbed/board/tasks/qn-40')
      expect(issueLink(FAR)).toBe('/app/testbed/tasks/qn-40')
    })
})

describe('the delay of a task the window cannot judge', { timeout: 30_000 }, () => {
  it("judges from the owner's load from the server, and keeps the verdict through a delivery", async () => {
    await load(true)
    const handle = await noteTask(far())
    await openWindow(handle)
    await answer('taskWindow:task', okAnswer(far()))
    // the window asks for the owner's other work, as a Board card does,
    // once the project cache says the task's project tracks delays, and
    // shows no mark while it is on its way
    await act(async () => vi.waitFor(() => one('planning:ownerLoads')))
    expect(one('planning:ownerLoads').args).toEqual({
      org_id: snap.orgs[0].id,
      owner_ids: ['mira'],
    })
    expect(delayChip()).toBeNull()
    // Delay unknown only where that work cannot be read
    await answer('planning:ownerLoads', {
      hidden: 'counted',
      owners: [{ owner_id: 'mira', state: 'unavailable' }],
    })
    expect(delayChip()?.dataset.delayChip).toBe('unknown')
    expect(delayChip()?.textContent).toBe('Delay unknown')
    expect(await hintOf(delayChip())).toBe("Qivo could not read the owner's other work.")
    // 400 hours do not fit in two weeks of Mira's time
    await answer('planning:ownerLoads', {
      hidden: 'counted',
      owners: [{ owner_id: 'mira', state: 'ok', spans: [], paused: [] }],
    })
    expect(delayChip()?.dataset.delayChip).toBe('late')
    await deliverAgain()
    // 400 hours do not fit in two weeks of Mira's time
    expect(delayChip()?.dataset.delayChip).toBe('late')
    expect(delayChip()?.textContent).toBe('Late')
  })

  it('judges a group shown from its answer only from a complete subtask list', async () => {
    await load(true)
    await openWindow(await noteTask(far()))
    const late = short(task(FAR_KID, 42, { parent_id: FAR, start_week: day(0), end_week: day(28) }))
    // a list the server could not read whole: even a span past the due
    // date leaves the delay unknown
    await answer(
      'taskWindow:task',
      okAnswer(far(), {
        task: { ...far(), has_subtasks: true },
        subtasks: { rows: [late], complete: false },
      }),
    )
    expect(delayChip()?.dataset.delayChip).toBe('unknown')
    // the same span of a complete list proves it late
    await answer(
      'taskWindow:task',
      okAnswer(far(), {
        task: { ...far(), has_subtasks: true },
        subtasks: { rows: [late], complete: true },
      }),
    )
    expect(delayChip()?.dataset.delayChip).toBe('late')
  })

  it('says Late for a passed due date, as for a task the workspace holds, and nothing for a Done task or one without a due date or plan', async () => {
    await load()
    const handle = await noteTask(far())
    await openWindow(handle)
    await answer('taskWindow:task', okAnswer(far({ due_date: day(-2) })))
    expect(delayChip()?.dataset.delayChip).toBe('late')
    expect(await hintOf(delayChip())).toBe('Late, the due date has passed')
    await answer('taskWindow:task', okAnswer(far({ status: 'done' })))
    expect(delayChip()).toBeNull()
    expect(dueText()).not.toContain('Overdue')
    await answer('taskWindow:task', okAnswer(far({ due_date: undefined })))
    expect(delayChip()).toBeNull()
    // without an owner, the plan alone judges it, exactly
    await answer(
      'taskWindow:task',
      okAnswer(
        far({
          assignee_id: undefined,
          start_week: day(-28),
          end_week: day(-21),
          due_date: day(28),
        }),
      ),
    )
    expect(delayChip()?.dataset.delayChip).toBe('behind')
  })
})

describe('the archived task window', { timeout: 30_000 }, () => {
  /* Opens the archived far task as Search does, answered at `level`. */
  async function openArchived(level = 'lead', is_group = false) {
    await load()
    const handle = await noteTask(far())
    await openWindow(handle)
    await answer('taskWindow:task', archivedAnswer(far(), level, is_group))
    await answer('snapshot:threadComments', {
      comments: [comment('c-1', FAR, 'mira', 'Mounted the antenna')],
      earlier: false,
    })
  }

  it('shows the task read-only under its note, with its history under All, and restores it', async () => {
    await openArchived()
    expect(dialog()?.dataset.taskArchived).toBe('')
    expect(document.querySelector('[data-task-title]')?.textContent).toBe('Tune the antenna')
    expect(note()?.textContent).toBe(
      'QN-40 was archived. Restore it to bring it back to the board.',
    )
    expect(document.querySelector('[data-task-description]')?.textContent).toContain('three')
    // the store holds no label: the window names the task's by id
    await answer(
      'labels:byIds',
      labelsByIdsStandIn(snap, one('labels:byIds').args as LabelsByIdsArgs),
    )
    expect(document.querySelector('.task-labels')?.textContent).toContain('Hardware')
    expect(field('Priority')?.disabled).toBe(true)
    expect(await hintOf(field('Priority'))).toBe('Restore this task to change it')
    expect(document.querySelector('[data-task-gone-archived]')?.textContent).toMatch(/^Archived/)
    // no files, parent, subtasks, links, follow eye or delay
    for (const name of ['attachments', 'subtasks', 'links'])
      expect(document.querySelector(`[data-section="${name}"]`)).toBeNull()
    expect(document.querySelector('[data-task-subscribe]')).toBeNull()
    expect(delayChip()).toBeNull()
    // its comments read-only
    expect(document.querySelector('[data-comment="c-1"]')?.textContent).toContain(
      'Mounted the antenna',
    )
    expect(document.querySelector('[data-comment="c-1"] [aria-label^="Edit comment"]')).toBeNull()
    expect(document.querySelector('[data-composer]')).toBeNull()
    // the menu copies, and moves or archives nothing
    const item = await taskActions()
    expect(item('Copy link')).toBeDefined()
    expect(item('Move to sub-project…')).toBeUndefined()
    expect(item('Archive or delete…')).toBeUndefined()
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    // All reads its history
    await click(buttonNamed('All'))
    expect(one('snapshot:threadHistory').args).toEqual({ org_id: snap.orgs[0].id, issue_id: FAR })
    await answer('snapshot:threadHistory', {
      events: [
        {
          id: 'ev-1',
          org_id: snap.orgs[0].id,
          ts: AT,
          actor_id: 'leo',
          verb: 'archived',
          target_type: 'issue',
          target_id: FAR,
          label: 'QN-40',
        },
      ],
      earlier: false,
      next: null,
    })
    expect(document.querySelector('[data-event="ev-1"]')?.textContent).toContain('archived')
    // Restore, through the task's own organization; the restored task
    // comes back editable
    await click(buttonNamed('Restore'))
    const restores = network.mutation.mock.calls.filter(
      ([ref]) => getFunctionName(ref) === 'issues:unarchive',
    )
    expect(restores.map(([, args]) => args)).toEqual([{ org_id: snap.orgs[0].id, id: FAR }])
    await answer('taskWindow:task', okAnswer(far()))
    expect(document.querySelector('[data-task-gone]')).toBeNull()
    expect(field('Priority')?.disabled).toBe(false)
  })

  it('keeps the archived window, its note and Restore through a failed read', async () => {
    await openArchived()
    await act(async () => one('taskWindow:task').fail(new Error('Server Error')))
    expect(dialog()?.dataset.taskArchived).toBe('')
    expect(document.querySelector('[data-task-stale]')?.textContent).toContain(
      "Couldn't check QN-40 for changes",
    )
    expect(note()?.textContent).toBe(
      'QN-40 was archived. Restore it to bring it back to the board.',
    )
    expect(buttonNamed('Restore')).toBeDefined()
    expect(document.querySelector('[data-comment="c-1"]')).not.toBeNull()
    await click(buttonNamed('Retry', document.querySelector('[data-task-stale]') ?? document))
    await answer('taskWindow:task', archivedAnswer(far()))
    expect(document.querySelector('[data-task-stale]')).toBeNull()
    expect(dialog()?.dataset.taskArchived).toBe('')
  })

  it('offers no Restore to someone who views its project, and says who can', async () => {
    await openArchived('viewer')
    expect(note()?.textContent).toBe(
      'QN-40 was archived. Someone who can edit its project can restore it from Archived tasks.',
    )
    expect(buttonNamed('Restore')).toBeUndefined()
    expect(await hintOf(field('Priority'))).toBe(NEEDS_EDIT)
  })

  it("says an archived group's Progress, Remaining and Plan are unknown", async () => {
    await openArchived('lead', true)
    expect(document.querySelector('[data-progress]')?.textContent).toContain('Completion unknown.')
    expect(document.querySelector('[data-remaining-rollup]')?.textContent).toBe('Unknown')
    expect(document.querySelector('[data-plan-unknown]')?.textContent).toBe('Unknown')
    expect(await hintOf(document.querySelector('[data-plan-unknown]'))).toBe(
      'Dates come from subtasks, which an archived task does not show',
    )
    // a group has no status of its own
    expect(field('Status')).toBeNull()
  })
})

describe('the task window in a session that never asked for every task', {
  timeout: 30_000,
}, () => {
  beforeEach(async () => {})
  afterEach(async () => {
    // no write went out on a path that needs every task, and no paint threw
    const { __layerProbe } = await import('../store/planner')
    expect(__layerProbe?.faults()).toEqual([])
  })

  it('opens nothing for a handle it knows nothing of, and never says it loads', async () => {
    // the far tasks are on the server; no task window is subscribed
    await load(true)
    await openWindow('QN-99')
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
    // no load is on its way that could bring it, so the window does not wait
    expect(document.querySelector('[data-task-loading], [data-task-gone]')).toBeNull()
    expect(dialog()?.getAttribute('aria-hidden')).toBe('true')
    expect(reads()).toEqual([])
  })

  it("opens the Parent, Subtasks and Linked tasks pickers of a task shown from its answer on the server's candidates, with no ask", async () => {
    await load(true)
    const held = holdRelations()
    const handle = await noteTask(far())
    await openWindow(handle)
    await answer('taskWindow:task', okAnswer(far()))
    const org = snap.orgs[0].id
    for (const [label, kind, picked] of [
      ['Add subtask', 'subtask', task(PICKED_2, 45, { title: 'Wire it' })],
      ['Link task', 'link', task(PICKED_3, 46, { title: 'Test the range' })],
      ['Set parent', 'parent', task(PICKED, 44, { title: 'Build the mast' })],
    ] as const) {
      await click(document.querySelector(`[aria-label="${label}"]`))
      await nextFrame()
      expect(held.at(-1)?.args).toEqual({ org_id: org, issue_id: FAR, kind })
      await held.at(-1)?.answer(pickerBatch([pickerRow(picked)]))
      expect(document.querySelector(`[data-picker-row="${picked.id}"]`)).not.toBeNull()
      // a parent picked from the answer goes out marked, with no ask
      if (kind === 'parent') {
        await click(document.querySelector(`[data-picker-row="${picked.id}"]`))
        expect(sentArgs('issues:update').at(-1)).toMatchObject({
          id: FAR,
          patch: { parent_id: PICKED },
        })
      }
    }
  })
})

describe('the task window’s Assignee and Reviewer', { timeout: 30_000 }, () => {
  /** every pickers: read, oldest first */
  let asked: { name: string; args: Record<string, unknown> }[]
  /* Answers the people pickers through their stand-in, and the other
     one-shot reads with nothing. */
  async function pickersAnswer() {
    asked = []
    const { isOwnerPickerRead, ownerPickersStandIn } = await import(
      '../store/ownerPickersStandIn.setup'
    )
    network.query.mockImplementation(async (ref, args) => {
      const name = getFunctionName(ref)
      if (!isOwnerPickerRead(name)) return null
      asked.push({ name, args })
      return structuredClone(ownerPickersStandIn(snap, name, args))
    })
  }
  const settle = async () => {
    for (let i = 0; i < 3; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)))
  }
  /* Opens the window on `handle` and waits the frame in which it takes
     focus, as a person does before a press. */
  const openSettled = async (id: string) => {
    await openShown(id)
    await act(async () => await new Promise((r) => setTimeout(r, 50)))
  }
  const fieldName = (label: string) =>
    field(label)?.querySelector('[data-owner-name]')?.textContent ?? null
  const byIds = () => subs.filter((s) => s.name === 'people:byIds' && !s.closed)
  /* The store repaints the faces an answer brings once a frame
     (store/planner.ts showPortraits). */
  const repaint = () => act(async () => await new Promise((r) => setTimeout(r, 40)))
  /* Answers the open people:byIds reads from the server's people, as the
     store holds nobody but the signed-in person. */
  const faces = async () => {
    for (const read of byIds())
      await act(async () =>
        read.deliver(
          peopleSettingsStandIn(snap, 'people:byIds', read.args as Record<string, unknown>),
        ),
      )
    await repaint()
  }
  /* Gina is a person of the organization the workspace does not hold. */
  const GINA = {
    id: 'gina',
    name: 'Gina Ghost',
    org_role: 'user',
    kind: 'person',
    active: true,
    pending: false,
    color: '#335577',
    initials: 'GG',
    avatar: null,
    sample_avatar: null,
    plannable_hours: 32,
  }
  const scout = {
    ...GINA,
    id: 'scout',
    name: 'Scout',
    initials: 'S',
    kind: 'agent',
    personal_owner_id: 'mira',
    personal_owner_name: 'Mira Holm',
    plannable_hours: null,
  }

  it('lets the owner take a delegated task back from their agent', async () => {
    await load()
    const row = far({ assignee_agent_id: 'scout' })
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    for (const read of byIds()) await act(async () => read.deliver({ rows: [scout] }))
    await repaint()
    expect(field('Assignee')?.getAttribute('aria-label')).toBe('Assignee, Scout, for Mira Holm')
    const me = { ...GINA, id: 'mira', name: 'Mira Holm' }
    network.query.mockImplementation(async (ref) =>
      getFunctionName(ref) === 'pickers:taskOwners'
        ? { state: 'ready', rows: [me, scout], next: null, stopped: false, delegate_id: 'scout' }
        : { state: 'ready', rows: [{ id: 'mira', person: me, eligible: true }] },
    )
    await click(field('Assignee'))
    await settle()
    expect(document.querySelector('[data-owner-holder]')?.textContent).toContain('Scout')
    await click(document.querySelector('[data-owner-choice="mira"]'))
    expect(sentArgs('issues:update').at(-1)).toMatchObject({
      patch: { assignee_id: 'mira' },
      expected: { assignee_id: 'mira', assignee_agent_id: 'scout' },
    })
  })

  it('keeps a selected agent under its owner when the next page contains the agent', async () => {
    await load()
    const row = far({ assignee_agent_id: 'scout' })
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    for (const read of byIds()) await act(async () => read.deliver({ rows: [scout] }))
    await repaint()
    const me = { ...GINA, id: 'mira', name: 'Mira Holm' }
    let page = 0
    network.query.mockImplementation(async (ref) => {
      if (getFunctionName(ref) !== 'pickers:taskOwners')
        return { state: 'ready', rows: [{ id: 'scout', person: scout, eligible: true }] }
      const batch = { state: 'ready', stopped: false, delegate_id: 'scout' }
      return page++ === 0
        ? { ...batch, rows: [GINA, me], next: 'more' }
        : { ...batch, rows: [scout], next: null }
    })
    await click(field('Assignee'))
    await settle()
    const check = () => {
      const selected = document.querySelectorAll('[data-owner-holder]')
      expect(selected).toHaveLength(1)
      expect(selected[0].textContent).toContain('Scout')
      expect(selected[0].previousElementSibling?.textContent).toContain('Mira Holm')
      expect(selected[0].hasAttribute('data-agent-child')).toBe(true)
    }
    check()
    await click(document.querySelector('[data-picker-more]'))
    await settle()
    expect(page).toBe(2)
    check()
  })

  it('distinguishes a retired author from a replacement with the same name', async () => {
    await load()
    const row = far()
    const retired = { ...scout, active: false, id: '1d2c344b-0582-4d69-b0b8-386afb323383' }
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    await answer('snapshot:threadComments', {
      comments: [
        comment('c-1', FAR, retired.id, 'Ready to review.'),
        comment('c-2', FAR, scout.id, 'Reviewed.'),
      ],
      earlier: false,
    })
    for (const read of byIds()) await act(async () => read.deliver({ rows: [retired, scout] }))
    await repaint()
    expect(document.querySelector('[data-comment="c-1"]')?.textContent).toContain(
      'Scout · Mira Holm’s agent · Retired (1d2c344b)',
    )
    const current = document.querySelector('[data-comment="c-2"]')?.textContent
    expect(current).toContain('Scout · Mira Holm’s agent')
    expect(current).not.toContain('Retired')
  })

  it('keeps owners distinct in author and editor text when names contain the separator', async () => {
    await load()
    const row = far()
    const first = {
      ...scout,
      id: '5128ba71-32d8-427e-bb4f-925b13434bb1',
      personal_owner_name: 'Platform · Mira Holm',
    }
    const second = {
      ...scout,
      id: '607dd08d-27f3-4f3d-b8e9-6d3fcf4f64ef',
      name: 'Scout · Platform',
      personal_owner_id: 'mira2',
    }
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    await answer('snapshot:threadComments', {
      comments: [
        {
          ...comment('c-1', FAR, first.id, 'Ready for review.'),
          edited_by: second.id,
          edited_at: AT,
        },
        comment('c-2', FAR, second.id, 'Reviewed.'),
      ],
      earlier: false,
    })
    for (const read of byIds()) await act(async () => read.deliver({ rows: [first, second] }))
    await repaint()
    const labels = (id: string) =>
      Array.from(document.querySelectorAll(`[data-comment="${id}"] span`), (s) => s.textContent)
    expect(labels('c-1')).toContain(' · Platform · Mira Holm’s agent (5128ba71)')
    expect(labels('c-2')).toContain(' · Mira Holm’s agent (607dd08d)')
    expect(document.querySelector('[data-edited="c-1"]')?.getAttribute('aria-label')).toContain(
      'by Scout · Platform · Mira Holm’s agent (607dd08d)',
    )
  })

  it.each([
    ['a word joiner', { ...scout, name: 'Scout\u2060' }],
    ['a human name', { ...GINA, name: 'Scout · Mira Holm’s agent' }],
    [
      'an organization agent name',
      { ...GINA, name: 'Scout · Mira Holm’s agent', kind: 'agent', plannable_hours: null },
    ],
  ] as const)('distinguishes a matching label with %s', async (_, profile) => {
    await load()
    const row = far()
    const first = { ...scout, id: '5128ba71-32d8-427e-bb4f-925b13434bb1' }
    const second = { ...profile, id: '607dd08d-27f3-4f3d-b8e9-6d3fcf4f64ef' }
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    await answer('snapshot:threadComments', {
      comments: [
        comment('c-1', FAR, first.id, 'Ready for review.'),
        comment('c-2', FAR, second.id, 'Reviewed.'),
      ],
      earlier: false,
    })
    for (const read of byIds()) await act(async () => read.deliver({ rows: [first, second] }))
    await repaint()
    expect(document.querySelector('[data-comment="c-1"]')?.textContent).toContain(
      'Scout · Mira Holm’s agent (5128ba71)',
    )
    expect(document.querySelector('[data-comment="c-2"]')?.textContent).toContain(
      profile.name === 'Scout\u2060'
        ? 'Scout\u2060 · Mira Holm’s agent (607dd08d)'
        : 'Scout · Mira Holm’s agent (607dd08d)',
    )
  })

  it('keeps a retired agent distinct from someone using its complete label as a name', async () => {
    await load()
    const row = far()
    const retired = { ...scout, active: false, id: '5128ba71-32d8-427e-bb4f-925b13434bb1' }
    const person = { ...GINA, name: 'Scout · Mira Holm’s agent · Retired (5128ba71)' }
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    await answer('snapshot:threadComments', {
      comments: [
        comment('c-1', FAR, retired.id, 'Ready for review.'),
        comment('c-2', FAR, person.id, 'Reviewed.'),
      ],
      earlier: false,
    })
    for (const read of byIds()) await act(async () => read.deliver({ rows: [retired, person] }))
    await repaint()
    expect(document.querySelector('[data-comment="c-1"]')?.textContent).toContain(
      'Scout · Mira Holm’s agent · Retired (5128ba71-32d8)',
    )
    expect(document.querySelector('[data-comment="c-2"]')?.textContent).toContain(person.name)
  })

  it('distinguishes agents whose names and owners’ names match across comments and history', async () => {
    await load()
    const row = far()
    const first = { ...scout, id: '535e421f-a215-4e56-993d-ae835533e562' }
    const second = {
      ...scout,
      id: 'b6f530c0-d6de-4e17-85e9-a0ec842daa5c',
      personal_owner_id: 'mira2',
    }
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    await answer('snapshot:threadComments', {
      comments: [comment('c-1', FAR, first.id, 'Ready for review.')],
      earlier: false,
    })
    await click(buttonNamed('All'))
    await answer('snapshot:threadHistory', {
      events: [
        {
          id: 'ev-1',
          org_id: snap.orgs[0].id,
          ts: AT,
          actor_id: second.id,
          verb: 'created',
          target_type: 'issue',
          target_id: FAR,
          label: 'QN-40',
        },
      ],
      earlier: false,
      next: null,
    })
    for (const read of byIds()) await act(async () => read.deliver({ rows: [first, second] }))
    await repaint()
    expect(document.querySelector('[data-comment="c-1"]')?.textContent).toContain(
      'Scout · Mira Holm’s agent (535e421f)',
    )
    expect(document.querySelector('[data-event="ev-1"]')?.textContent).toContain(
      'Scout · Mira Holm’s agent (b6f530c0)',
    )
  })

  it('names another person’s agent on comments and activity while showing the human assignee', async () => {
    await load()
    const row = far({ assignee_id: 'leo' })
    await openWindow(await noteTask(row))
    await answer('taskWindow:task', okAnswer(row))
    await answer('snapshot:threadComments', {
      comments: [comment('c-1', FAR, 'scout', 'Ready to review.')],
      earlier: false,
    })
    await click(buttonNamed('All'))
    await answer('snapshot:threadHistory', {
      events: [
        {
          id: 'ev-1',
          org_id: snap.orgs[0].id,
          ts: AT,
          actor_id: 'scout',
          verb: 'created',
          target_type: 'issue',
          target_id: FAR,
          label: 'QN-40',
        },
      ],
      earlier: false,
      next: null,
    })
    for (const read of byIds()) {
      await act(async () =>
        read.deliver({
          rows: [
            { ...GINA, id: 'leo', name: 'Leo Park' },
            { ...scout, personal_owner_id: 'leo', personal_owner_name: 'Leo Park' },
          ],
        }),
      )
    }
    await repaint()
    expect(fieldName('Assignee')).toBe('Leo Park')
    for (const selector of ['[data-comment="c-1"]', '[data-event="ev-1"]'])
      expect(document.querySelector(selector)?.textContent).toContain('Scout · Leo Park’s agent')
  })

  it('opens the shared owner list in a popover, keeping the field’s hooks, and writes a pick', async () => {
    await load(false, (next) => {
      const fam = next.issues.find((t) => t.id === FAM)
      if (fam) fam.assignee_id = 'leo'
    })
    await pickersAnswer()
    await openSettled(FAM)
    expect(field('Assignee')?.disabled).toBe(false)
    // the store holds nobody but the signed-in person, so the window names
    // Leo by id, and shows that it waits for the name meanwhile
    expect(byIds().flatMap((read) => read.args.ids as string[])).toContain('leo')
    expect(fieldName('Assignee')).toBe('Loading…')
    await faces()
    expect(fieldName('Assignee')).toBe('Leo Park')
    expect(fieldName('Reviewer')).toBe('No reviewer')
    // a screen reader hears the field and its holder, as the menu said
    expect(field('Assignee')?.getAttribute('aria-label')).toBe('Assignee, Leo Park')
    expect(field('Reviewer')?.getAttribute('aria-label')).toBe('Reviewer, No reviewer')
    // nothing is read before a list opens but the names
    expect(asked).toEqual([])
    await click(field('Assignee'))
    await settle()
    expect(document.querySelector('[data-owner-list="assignee"]')).not.toBeNull()
    expect(asked.find((a) => a.name === 'pickers:taskOwners')?.args).toEqual({
      org_id: snap.orgs[0].id,
      issue_id: FAM,
      field: 'assignee',
    })
    expect(document.querySelector('[data-owner-holder]')?.textContent).toContain('Leo Park')
    await click(document.querySelector('[data-owner-choice="mira"]'))
    expect(sentArgs('issues:update').at(-1)).toMatchObject({
      id: FAM,
      patch: { assignee_id: 'mira' },
    })
  })

  it('closes the owner list without a pick when clicking elsewhere in the task window', async () => {
    await load()
    await pickersAnswer()
    await openShown(FAM)
    await nextFrame()
    for (const label of ['Assignee', 'Reviewer']) {
      await click(field(label))
      await settle()
      expect(field(label)?.getAttribute('aria-expanded')).toBe('true')
      await press(dialog())
      expect(field(label)?.getAttribute('aria-expanded')).toBe('false')
    }
    expect(onClose).not.toHaveBeenCalled()
    expect(sentArgs('issues:update')).toHaveLength(0)
  })

  it('closes the owner list on a disabled task control', async () => {
    await load(false, (next) => next.issues.push(far({ status: 'done' })))
    await pickersAnswer()
    await openShown(FAR)
    await nextFrame()
    await click(field('Assignee'))
    await settle()
    expect(field('Assignee')?.getAttribute('aria-expanded')).toBe('true')
    await press(document.querySelector('[data-plan-on-roadmap]:disabled'))
    expect(field('Assignee')?.getAttribute('aria-expanded')).toBe('false')
    expect(onClose).not.toHaveBeenCalled()
    expect(sentArgs('issues:update')).toHaveLength(0)
  })

  it('shows a reader without Edit the holder’s name, read-only, with nothing read', async () => {
    await load(false, (next) => {
      next.issues.push(
        task('01000000-0000-4000-8000-000000000031', 31, {
          project_id: 'manuals',
          assignee_id: 'leo',
          status: 'progress',
        }),
      )
    })
    await pickersAnswer()
    await openShown('01000000-0000-4000-8000-000000000031')
    expect(field('Assignee')?.disabled).toBe(true)
    expect(await hintOf(field('Assignee'))).toBe(NEEDS_EDIT)
    await faces()
    expect(fieldName('Assignee')).toBe('Leo Park')
    const named = byIds().length
    await click(field('Assignee'))
    await settle()
    // no list and no other name is read
    expect(asked).toEqual([])
    expect(byIds()).toHaveLength(named)
  })

  it('names a holder the workspace does not hold by id, loading until the answer', async () => {
    await load(false, (next) => {
      const fam = next.issues.find((t) => t.id === FAM)
      if (fam) fam.assignee_id = 'gina'
    })
    await pickersAnswer()
    await openSettled(FAM)
    expect(fieldName('Assignee')).toBe('Loading…')
    expect(field('Assignee')?.getAttribute('aria-label')).toBe('Assignee, Loading…')
    expect(byIds().map((s) => s.args)).toEqual([{ org_id: snap.orgs[0].id, ids: ['gina'] }])
    await act(async () => byIds()[0].deliver({ rows: [GINA] }))
    await repaint()
    expect(fieldName('Assignee')).toBe('Gina Ghost')
    expect(field('Assignee')?.getAttribute('aria-label')).toBe('Assignee, Gina Ghost')
  })

  it('says Unassigned for a holder only on an answer that leaves them out, and a failed name as failed', async () => {
    await load(false, (next) => {
      const fam = next.issues.find((t) => t.id === FAM)
      if (fam) fam.assignee_id = 'gone-person'
    })
    await pickersAnswer()
    await openSettled(FAM)
    expect(fieldName('Assignee')).toBe('Loading…')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => byIds()[0].fail(new Error('Server Error')))
    await repaint()
    expect(fieldName('Assignee')).toBe("Couldn't load this person")
    // the list still opens
    await click(field('Assignee'))
    await settle()
    expect(document.querySelector('[data-owner-list="assignee"]')).not.toBeNull()
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    // a fresh window's answer that leaves the id out
    await load(false, (next) => {
      const fam = next.issues.find((t) => t.id === FAM)
      if (fam) fam.assignee_id = 'gone-person'
    })
    await openSettled(FAM)
    await act(async () => byIds()[0].deliver({ rows: [] }))
    await repaint()
    expect(fieldName('Assignee')).toBe('Unassigned')
  })

  it('names the Inbox pane’s owner the same way', async () => {
    await load(false, (next) => {
      const fam = next.issues.find((t) => t.id === FAM)
      if (fam) fam.assignee_id = 'gina'
    })
    const ref = await refOf(FAM)
    const { IssueDetail } = await import('./IssueDetail')
    await act(async () =>
      root.render(
        <TooltipProvider>
          <IssueDetail issueId={ref} onClose={onClose} onOpen={onOpen} embedded />
        </TooltipProvider>,
      ),
    )
    await answer('taskWindow:task', okAnswer(rowOf(FAM)))
    const owner = () => document.querySelector('[data-task-assignee-name]')?.textContent
    expect(owner()).toBe('Loading…')
    await act(async () => byIds()[0].deliver({ rows: [GINA] }))
    await repaint()
    expect(owner()).toBe('Gina Ghost')
  })

  it('writes a pick on a task shown from its answer through that answer', async () => {
    await load()
    await pickersAnswer()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    await click(field('Assignee'))
    await settle()
    await click(document.querySelector('[data-owner-choice="leo"]'))
    expect(sentArgs('issues:update').at(-1)).toMatchObject({
      org_id: snap.orgs[0].id,
      id: FAR,
      patch: { assignee_id: 'leo' },
    })
    expect(sentArgs('issues:update').at(-1)).toHaveProperty('expected')
  })

  it('closes an open list as the field turns off, and its rows then write nothing', async () => {
    await load()
    await pickersAnswer()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    await answer('snapshot:threadComments', { comments: [], earlier: false })
    await click(field('Assignee'))
    await settle()
    const leo = document.querySelector<HTMLElement>('[data-owner-choice="leo"]')
    expect(leo).not.toBeNull()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => one('taskWindow:task').fail(new Error('Server Error')))
    await settle()
    expect(field('Assignee')?.disabled).toBe(true)
    expect(document.querySelector('[data-owner-list]')).toBeNull()
    const sent = sentArgs('issues:update').length
    await click(leo)
    expect(sentArgs('issues:update')).toHaveLength(sent)
  })
})

describe('the task window’s Move', { timeout: 30_000 }, () => {
  /* Opens the Move window from Task actions and chooses Bench, beside
     Work under Plan, which Mira leads. */
  async function moveToBench() {
    const item = await taskActions()
    await click(item('Move to sub-project…'))
    // the window lists the sub-projects Mira may add tasks to in the
    // task's organization (projectNav.targets), and names the chosen one
    // with the project cache, whose answer Move waits for
    const row = (id: string, name: string, num: number) => ({
      id,
      org_id: snap.orgs[0].id,
      name,
      num,
      parent_id: 'plan',
      parent_name: 'Plan',
      parent_num: 1,
    })
    await answer('projectNav:targets', {
      state: 'ok',
      rows: [row('bench', 'Bench', 5), row('work', 'Work', 2)],
      next: null,
      stopped: false,
    })
    const bench = await act(() =>
      vi.waitFor(() => {
        const input = document.querySelector<HTMLInputElement>(
          '[data-target="bench"] input:not(:disabled)',
        )
        if (!input) throw new Error('the Move window did not list Bench')
        return input
      }),
    )
    await act(async () => bench.click())
    await act(() => vi.waitFor(() => expect(buttonNamed('Move')?.disabled).toBe(false)))
    await click(buttonNamed('Move'))
  }
  const movedToasts = () =>
    vi
      .mocked(window.showToast)
      .mock.calls.filter(([text]) => typeof text === 'string' && text.startsWith('Moved '))
  const settle = async () => {
    for (let i = 0; i < 3; i++) await act(async () => await new Promise((r) => setTimeout(r, 0)))
  }

  it('says the task moved only once the server took the move, and never after its refusal', async () => {
    await load()
    await openShown(FAM)
    // the server refuses: someone on a subtask the move carries cannot work
    // there, which the store logs
    vi.spyOn(console, 'error').mockImplementation(() => {})
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'issues:move'
        ? Promise.reject(
            new ConvexError({
              code: 'rule',
              message: moveSubtreeHolderRule([{ name: 'Rita Lund', tasks: ['QN-7'] }]),
            }),
          )
        : Promise.resolve(null),
    )
    await moveToBench()
    await settle()
    expect(sentArgs('issues:move')).toEqual([
      { org_id: snap.orgs[0].id, id: FAM, project_id: 'bench', expected: { project_id: 'work' } },
    ])
    expect(window.showToast).toHaveBeenCalledWith(
      expect.stringContaining('cannot edit that sub-project'),
      'error',
    )
    expect(movedToasts()).toEqual([])
    // the server takes the next move, which is not said while it is on
    // its way, and is once it saved
    let save: (value: null) => void = () => {}
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'issues:move'
        ? new Promise((resolve) => {
            save = resolve
          })
        : Promise.resolve(null),
    )
    await moveToBench()
    await settle()
    expect(sentArgs('issues:move')).toHaveLength(2)
    expect(movedToasts()).toEqual([])
    await act(async () => save(null))
    await settle()
    expect(movedToasts()).toEqual([['Moved QN-27 to Bench']])
  })
})

describe('the task window on a task whose project the workspace does not hold', {
  timeout: 30_000,
}, () => {
  const GONE_NOTE = "You can't open this project."
  /* Lab, a top-level project, and Lab work under it, which the projects
     part leaves out while the project cache reads them by id; the far
     task lives in Lab work. */
  const withLab = (next: Snapshot) => {
    const base = next.projects.find((p) => p.id === 'plan')
    if (!base) throw new Error('no Plan')
    const { lead_id: _lead, ...rest } = base
    next.projects.push(
      { ...rest, id: 'lab', type: 'meta', key: 'LAB', num: 6, name: 'Lab' },
      {
        ...rest,
        id: 'lab-work',
        type: 'project',
        key: 'LABW',
        num: 7,
        name: 'Lab work',
        parent_id: 'lab',
      },
    )
    next.access.push({ project_id: 'lab-work', profile_id: 'mira', level: 'user' })
  }
  const inLab = () => far({ project_id: 'lab-work' })
  /* The store on `withLab`, its project cache's later reads left to the
     test, which answers them through the client by hand. */
  const loadLab = async () => {
    await load(false, withLab)
    double.live?.forceProjectNav('client')
  }
  afterEach(() => double.live?.forceProjectNav(null))
  /* projectNav.byIds' answer of Lab work, which Mira edits, with Lab, which
     she sees only for navigation. */
  const labRows = () => {
    const row = (id: string, name: string, num: number, parent: string | null, level: string) => ({
      id,
      org_id: snap.orgs[0].id,
      name,
      num,
      parent_id: parent,
      level,
      track_delay: true,
      lead_id: null,
      review_hours: 2,
    })
    return {
      rows: [row('lab-work', 'Lab work', 7, 'lab', 'user'), row('lab', 'Lab', 6, null, 'viewer')],
      unchecked: [],
      message: null,
    }
  }
  /* Whether the Subtasks picker offers to create a subtask titled `title`,
     once its search for it answered. */
  async function offersNewSubtask(held: ReturnType<typeof holdRelations>, title: string) {
    await click(document.querySelector('[aria-label="Add subtask"]'))
    await nextFrame()
    await held.at(-1)?.answer(pickerBatch([]))
    const search = document.querySelector<HTMLInputElement>('[data-relation-picker] input')
    if (!search) throw new Error('no picker search')
    await typeInto(search, title)
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    await held.at(-1)?.answer(pickerBatch([]))
    return document.querySelector('[data-picker-create]') !== null
  }

  it("takes the answer's level while the project loads, and turns off once the cache answers it gone", async () => {
    await loadLab()
    await openWindow(await noteTask(inLab()))
    await answer('taskWindow:task', okAnswer(inLab()))
    await answer('snapshot:threadComments', { comments: [], earlier: false })
    // the window names its task's project, which joins the cache's read
    // beside the held tasks' project and has no answer yet
    expect(one('projectNav:byIds').args.ids).toContain('lab-work')
    expect(P.projectState('lab-work')).toBe('loading')
    for (const label of ['Status', 'Priority', 'Assignee'])
      expect(field(label)?.disabled, label).toBe(false)
    // the server's answer leaves the project out, as after access went
    await answer('projectNav:byIds', { rows: [], unchecked: [], message: null })
    expect(P.projectState('lab-work')).toBe('gone')
    // the window shows it with the cache's repaint, a frame later
    await act(() => vi.waitFor(() => expect(field('Priority')?.disabled).toBe(true)))
    expect(await hintOf(field('Priority'))).toBe(GONE_NOTE)
  })

  it('offers a new subtask in a project the workspace holds', async () => {
    await load()
    const held = holdRelations()
    await openWindow(await noteTask(far()))
    await answer('taskWindow:task', okAnswer(far()))
    expect(await offersNewSubtask(held, 'Wire the mast')).toBe(true)
  })

  it('offers a new subtask in a project the project cache answers writable, as it holds every project', async () => {
    await loadLab()
    const held = holdRelations()
    await openWindow(await noteTask(inLab()))
    await answer('taskWindow:task', okAnswer(inLab()))
    await answer('snapshot:threadComments', { comments: [], earlier: false })
    await answer('projectNav:byIds', labRows())
    await act(() => vi.waitFor(() => expect(P.canWrite('lab-work')).toBe(true)))
    expect(await offersNewSubtask(held, 'Wire the mast')).toBe(true)
  })

  it('handles a plain project link click by asking to show the task on the Board and close its window', async () => {
    await loadLab()
    const shown = vi.fn()
    const ref = await noteTask(inLab())
    await openWindow(ref, shown)
    await answer('taskWindow:task', okAnswer(inLab()))
    await answer('snapshot:threadComments', { comments: [], earlier: false })
    await answer('projectNav:byIds', labRows())
    const crumb = await act(() =>
      vi.waitFor(() => {
        const found = document.querySelector('[data-task-crumb-project="lab-work"]')
        if (!found) throw new Error('no crumb of Lab work')
        return found
      }),
    )
    const press = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    await act(async () => crumb.dispatchEvent(press))
    expect(press.defaultPrevented).toBe(true)
    expect(shown).toHaveBeenCalledTimes(1)
    expect(shown).toHaveBeenCalledWith('lab-work', ref, expect.any(Function))
  })

  it("says it is read-only where the task's answer gives View, while the project loads", async () => {
    await loadLab()
    await openWindow(await noteTask(inLab()))
    await answer('taskWindow:task', okAnswer(inLab(), { level: 'viewer' }))
    await answer('snapshot:threadComments', { comments: [], earlier: false })
    expect(P.projectState('lab-work')).toBe('loading')
    expect(field('Priority')?.disabled).toBe(true)
    expect(await hintOf(field('Priority'))).toBe(NEEDS_EDIT)
  })
})
