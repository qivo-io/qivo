// @vitest-environment jsdom

import { getFunctionName } from 'convex/server'
import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../components/ui/tooltip'
import { MOBILE_QUERY } from '../lib/useMobile'
import { plannerFixture, type Snapshot, underProgram } from '../store/plannerFixture.setup'
import { Appearance } from '../views/appearanceStandIn.setup'

/* Where keyboard focus goes in the Inbox when a row leaves the list: after
   the pane's Archive or delete window takes its task away, after a row's
   own menu removes or snoozes it, and after that menu or the toolbar acts
   on the whole list. Also where it goes, and what stays usable, when the
   screen's width crosses a phone's with the task open. On the real store,
   at desktop width unless a test takes a phone's, with the server
   answering every write at once unless a test holds it, and sending the
   Inbox page a row write changed before its answer, as Convex does
   (serverWrite). */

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

const AT = Date.parse('2026-09-14T08:00:00.000Z')

let container: HTMLDivElement
let root: Root
let snap: Snapshot
let onClose: ReturnType<typeof vi.fn<() => void>>
/* What messages.bulkReach answers the seat: `one` batch when it holds a
   row the action walks, unless a test sets `reach`. It waits for
   `reachGate` when a test sets one. */
let reach: 'one' | 'many' | null
let reachGate: Promise<void> | null
/* Shows or hides the Inbox's kept view, for an Inbox opened `kept`. */
let showKept: (shown: boolean) => void
/* Opens New project over the Inbox, as the sidebar's New project does. */
let openNewProject: () => void
/* Sends the workspace as the server now holds it (`snap`). */
let publishWhole: () => void = () => {}
/* The Inbox's onExit, which Escape calls once nothing else takes it. */
let onExit: ReturnType<typeof vi.fn<() => void>>

/* Renders the Inbox as App holds it with `count` tasks, one item each,
   listed task-0 first (the newest), and the pane on task `shown`, if any.
   The items of the tasks `read` are read. Answers the task uuids in list
   order. */
async function openInbox(
  count: number,
  shown: number | null = null,
  read: number[] = [],
  { kept = false } = {},
) {
  vi.resetModules()
  // the project under a top-level project, as every writer stores one
  // that holds tasks, so the project cache answers it
  snap = underProgram(plannerFixture())
  const uuids: string[] = []
  for (let n = 0; n < count; n++) {
    const uuid = `task-${n}`
    uuids.push(uuid)
    snap.issues.push({
      id: uuid,
      org_id: snap.orgs[0].id,
      project_id: snap.projects[0].id,
      num: n + 1,
      title: `Task ${n}`,
      description: '',
      status: 'progress',
      priority: 'medium',
      paused: false,
      created_at: new Date(AT).toISOString(),
      updated_at: new Date(AT).toISOString(),
    })
    snap.messages.push({
      id: `message-${n}`,
      org_id: snap.orgs[0].id,
      recipient_id: snap.profiles[0].id,
      issue_id: uuid,
      issue_title: `Task ${n}`,
      kind: 'comment',
      detail: 'New comment',
      created_at: new Date(AT - n * 60_000).toISOString(),
      ...(read.includes(n) ? { read_at: new Date(AT).toISOString() } : {}),
    })
  }
  network.onUpdate.mockImplementation((ref, _args, next) => {
    const name = getFunctionName(ref)
    if (name === 'workspace:whole') {
      publishWhole = () => next(structuredClone(snap))
      publishWhole()
    } else if (name === 'snapshot:threadComments') next({ comments: [], earlier: false })
    return () => {}
  })
  network.query.mockReset()
  network.query.mockImplementation(async (ref, args) => {
    if (getFunctionName(ref) !== 'messages:bulkReach') return null
    if (reachGate) await reachGate
    const walked = snap.messages.some((m) => !!m.read_at === (args.action === 'remove'))
    return {
      seats: snap.orgs.map((org) => ({
        org_id: org.id,
        reach: reach ?? (walked ? 'one' : 'none'),
        before: 1,
      })),
    }
  })
  network.mutation.mockReset()
  network.mutation.mockImplementation(async (ref, args) => {
    serverWrite(getFunctionName(ref), args)
    return null
  })
  const store = await import('../store/planner')
  await store.initStore()
  const handle = (n: number) => store.P.openTask(uuids[n], store.P.homeOrg, null)
  const { Inbox } = await import('./Inbox')
  const appearance = await import('../lib/appearanceContext')
  const { NewProjectModal } = await import('./Modals')
  const { usePlannerVersion } = await import('../store/usePlannerVersion')
  const { WorkspaceShell } = await import('../components/WorkspaceShell')
  const { KeptView } = await import('../components/KeptView')
  onClose = vi.fn<() => void>()
  onExit = vi.fn<() => void>()
  /** The Inbox as App holds it, its pane on the task the address names,
      with App's New project beside it. */
  function InboxHost() {
    usePlannerVersion()
    const [openIssue, setOpenIssue] = useState<string | null>(shown === null ? null : handle(shown))
    const [creating, setCreating] = useState(false)
    useEffect(() => {
      openNewProject = () => setCreating(true)
    }, [])
    return (
      <>
        <Inbox
          showOnBoard={vi.fn()}
          onExit={onExit}
          openTask={(next: string | null) => {
            if (next === null) onClose()
            setOpenIssue(next)
          }}
          openIssue={openIssue}
          onPlanOnRoadmap={vi.fn()}
        />
        {creating && <NewProjectModal onClose={() => setCreating(false)} onCreate={vi.fn()} />}
      </>
    )
  }
  /** The Inbox in a kept view, as App keeps it beside the other pages. */
  function KeptHost() {
    const [shown, setShown] = useState(true)
    useEffect(() => {
      showKept = setShown
    }, [])
    return (
      <KeptView view="inbox" shown={shown} className="view">
        <InboxHost />
      </KeptView>
    )
  }
  await act(async () =>
    root.render(
      <TooltipProvider>
        <Appearance context={appearance}>
          <WorkspaceShell header={null}>{kept ? <KeptHost /> : <InboxHost />}</WorkspaceShell>
        </Appearance>
      </TooltipProvider>,
    ),
  )
  return uuids
}

/** Focuses `element`, as a press or Tab does, and clicks it. */
async function press(element: HTMLElement | null | undefined) {
  if (!element) throw new Error('nothing to press')
  await act(async () => {
    element.focus()
    element.click()
  })
}

/** Marks the messages `ids` read on the server and sends its rows, as
    Convex sends the results a write changed before its answer, so the
    unread summary the bulk actions follow answers again. */
function serverRead(ids: readonly string[]) {
  const at = new Date(AT).toISOString()
  snap.messages = snap.messages.map((m) => (ids.includes(m.id) ? { ...m, read_at: at } : m))
  publishWhole()
}

/** Applies write `name` with `args` to the server's rows as the server
    does, for an Inbox row's item write and a task the pane's window
    archives or deletes, which leaves the working set and so the Inbox's
    page, and sends them, before the write's answer, as Convex sends the
    results a write changed first. */
function serverWrite(name: string, args: Record<string, unknown>) {
  const ofItem = (m: Snapshot['messages'][number]) =>
    m.issue_id === args.issue_id && m.org_id === args.org_id
  const at = new Date(AT).toISOString()
  if (name === 'issues:archive' || name === 'issues:deleteDeep') {
    snap.issues = snap.issues.filter((task) => task.id !== args.id)
    snap.messages = snap.messages.filter((m) => m.issue_id !== args.id)
  } else if (name === 'messages:removeItem') snap.messages = snap.messages.filter((m) => !ofItem(m))
  else if (name === 'messages:snoozeItem')
    snap.messages = snap.messages.map((m) =>
      ofItem(m)
        ? { ...m, read_at: undefined, snoozed_until: (args.until as string | null) ?? undefined }
        : m,
    )
  else if (name === 'messages:readItem')
    snap.messages = snap.messages.map((m) => (ofItem(m) ? { ...m, read_at: at } : m))
  else if (name === 'messages:unreadItem')
    snap.messages = snap.messages.map((m) => (ofItem(m) ? { ...m, read_at: undefined } : m))
  else return
  publishWhole()
}

/** Lets the timers the closing layers queued run. */
const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 20)))

/** What has focus: a row's open button, by its task, the search field,
    the page, or else the element's start. */
function focused() {
  const element = document.activeElement
  if (!element || element === document.body) return 'the page'
  const row = element.closest<HTMLElement>('[data-message]')
  if (row && element.matches('.inbox-message-open')) return `row ${row.dataset.message}`
  if (element.matches('[data-inbox-search]')) return 'the search field'
  if (element.matches('[data-inbox-empty]')) return 'the empty list'
  return element.outerHTML.slice(0, 120)
}

const rowOpen = (uuid: string) =>
  document.querySelector<HTMLElement>(`[data-message="${uuid}"] .inbox-message-open`)
/** The Archive or delete window's submit button for `fate`. */
const submit = (fate: 'Archive' | 'Delete') =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-modal-shell] button')].find((b) =>
    fate === 'Archive' ? b.textContent === 'Archive' : b.textContent?.startsWith('Delete '),
  )

/* Archives or deletes the pane's task through its Archive or delete window,
   with the keyboard focus a person's presses leave, and waits for the pane
   to close. */
async function leaveFromPane(fate: 'Archive' | 'Delete') {
  await press(document.querySelector<HTMLElement>('[aria-label="Task actions"]'))
  await press(document.querySelector<HTMLElement>('[data-task-fate]'))
  if (fate === 'Delete')
    await press(
      document.querySelector<HTMLElement>('[data-fate-card="delete"] input[type="radio"]'),
    )
  const reason = document.querySelector<HTMLTextAreaElement>('[data-fate-reason]')
  if (!reason) throw new Error('the Archive or delete window did not open')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      reason,
      'Done elsewhere',
    )
    reason.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press(submit(fate))
  await act(async () => {
    await vi.waitFor(() => {
      if (!onClose.mock.calls.length) throw new Error('the pane has not closed yet')
    })
  })
  await settle()
}

/** A write the test answers or refuses. */
type Held = { answer: (value: unknown) => void; refuse: (error: Error) => void }

/** Takes a phone's width: only the phone breakpoint matches. */
function onPhone() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query === MOBILE_QUERY,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
}

/** Opens the row menu of `uuid`'s row from its open button, as the context
    menu key or a right click does. */
async function openRowMenu(uuid: string) {
  const open = rowOpen(uuid)
  if (!open) throw new Error('no such row')
  await act(async () => {
    open.focus()
    open.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
  if (!document.querySelector('[data-msg-menu]')) throw new Error('the row menu did not open')
}

beforeEach(() => {
  Range.prototype.getClientRects = () => document.createElement('div').getClientRects()
  Range.prototype.getBoundingClientRect = () => new DOMRect()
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
  window.showToast = vi.fn()
  reach = null
  reachGate = null
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Inbox focus when a row leaves', { timeout: 20_000 }, () => {
  it("gives focus to the next row after the pane's window archives its task", async () => {
    const uuids = await openInbox(3, 1)
    await leaveFromPane('Archive')
    expect(rowOpen(uuids[1])).toBeNull()
    expect(focused()).toBe(`row ${uuids[2]}`)
  })

  it("gives focus to the search field after the pane's window deletes the only task", async () => {
    await openInbox(1, 0)
    await leaveFromPane('Delete')
    expect(document.querySelector('[data-message]')).toBeNull()
    expect(focused()).toBe('the search field')
  })

  it('gives focus to the row in its place after its menu removes it', async () => {
    const uuids = await openInbox(3)
    await openRowMenu(uuids[0])
    const remove = [...document.querySelectorAll<HTMLElement>('[data-msg-menu] button')].find(
      (b) => b.textContent === 'Remove notification',
    )
    await press(remove)
    await settle()
    expect(rowOpen(uuids[0])).toBeNull()
    expect(focused()).toBe(`row ${uuids[1]}`)
  })

  it('gives focus to the first row still listed after the row menu removes all read', async () => {
    onPhone()
    const uuids = await openInbox(3, null, [0])
    network.mutation.mockImplementation(async (ref) => {
      if (getFunctionName(ref) !== 'messages:removeRead') return null
      // the server removes the read one, and sends the page before the answer
      snap.messages = snap.messages.filter((m) => m.id !== 'message-0')
      publishWhole()
      return { ids: ['message-0'], hasMore: false }
    })
    await openRowMenu(uuids[2])
    await press(document.querySelector<HTMLElement>('[data-msg-menu-remove-read]'))
    await settle()
    expect(rowOpen(uuids[0])).toBeNull()
    expect(focused()).toBe(`row ${uuids[1]}`)
  })

  /* Runs the toolbar's Mark all as read with the server's answer held, and
     settles it with `settleWrite` once focus left the button. A browser
     takes focus from the button as it disables itself; jsdom keeps it there
     and will not blur a disabled button, so focus goes to a stand-in that
     then leaves: focus is nowhere while the write runs, as in a browser. */
  async function markAllReadFromToolbar(settleWrite: (held: Held) => void) {
    let held: Held = { answer: () => {}, refuse: () => {} }
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'messages:markAllRead'
        ? new Promise((answer, refuse) => {
            held = { answer, refuse }
          })
        : Promise.resolve(null),
    )
    const button = document.querySelector<HTMLButtonElement>('[data-inbox-mark-all-read]')
    await press(button)
    expect(button?.disabled).toBe(true)
    await act(async () => {
      const standIn = document.body.appendChild(document.createElement('button'))
      standIn.focus()
      standIn.remove()
    })
    expect(document.activeElement).toBe(document.body)
    await act(async () => settleWrite(held))
    await settle()
    return button
  }

  it('gives focus back to the toolbar button once its refused action ends', async () => {
    onPhone()
    await openInbox(3)
    const button = await markAllReadFromToolbar((held) => held.refuse(new Error('offline')))
    expect(button?.disabled).toBe(false)
    expect(document.activeElement).toBe(button)
  })

  it('gives focus to the first row after the toolbar button stays disabled', async () => {
    onPhone()
    const uuids = await openInbox(3)
    const button = await markAllReadFromToolbar((held) => {
      // the summary answers before the batch does, with nothing unread
      serverRead(['message-0', 'message-1', 'message-2'])
      held.answer({ ids: ['message-0', 'message-1', 'message-2'], hasMore: false })
    })
    expect(button?.disabled).toBe(true)
    expect(focused()).toBe(`row ${uuids[0]}`)
  })

  it("gives focus to the empty list's line on a phone after the task window deletes the only task", async () => {
    onPhone()
    await openInbox(1, 0)
    expect(document.querySelector('[data-inbox-search]')).toBeNull()
    // the window takes focus a frame after it opens, which would close a
    // menu opened before
    await act(async () => {
      await vi.waitFor(() => {
        if (!document.activeElement?.matches('[data-mobile-task-back]'))
          throw new Error('the window has no focus yet')
      })
    })
    await leaveFromPane('Delete')
    expect(focused()).toBe('the empty list')
  })

  it("gives focus to the empty list's line on a phone after the row menu removes the last row", async () => {
    onPhone()
    const [uuid] = await openInbox(1)
    expect(document.querySelector('[data-inbox-search]')).toBeNull()
    await press(document.querySelector<HTMLElement>('.inbox-message-actions'))
    const remove = [...document.querySelectorAll<HTMLElement>('[data-msg-menu] button')].find(
      (b) => b.textContent === 'Remove notification',
    )
    await press(remove)
    await settle()
    expect(rowOpen(uuid)).toBeNull()
    expect(focused()).toBe('the empty list')
  })

  it('gives focus to the row before it after its menu snoozes the last row', async () => {
    const uuids = await openInbox(3)
    await openRowMenu(uuids[2])
    await press(document.querySelector<HTMLElement>('[data-msg-snooze-go]'))
    await settle()
    expect(rowOpen(uuids[2])).toBeNull()
    expect(focused()).toBe(`row ${uuids[1]}`)
  })
})

/** The writes of Mark all as read the test holds, in the order sent. */
function holdMarkAllRead() {
  const held: Held[] = []
  network.mutation.mockImplementation((ref) =>
    getFunctionName(ref) === 'messages:markAllRead'
      ? new Promise((answer, refuse) => held.push({ answer, refuse }))
      : Promise.resolve(null),
  )
  return held
}

const markAllButton = () => document.querySelector<HTMLButtonElement>('[data-inbox-mark-all-read]')
const notice = () => document.querySelector<HTMLElement>('[data-inbox-notice]')
const progress = () => document.querySelector<HTMLElement>('[data-inbox-progress]')
const sentMarks = () =>
  network.mutation.mock.calls.filter(([ref]) => getFunctionName(ref) === 'messages:markAllRead')

describe('Phone Inbox bulk actions that take more than one round', { timeout: 20_000 }, () => {
  beforeEach(onPhone)
  it('asks first, sends nothing on Cancel and gives focus back to the button', async () => {
    await openInbox(3)
    reach = 'many'
    holdMarkAllRead()
    await press(markAllButton())
    await settle()
    expect(notice()?.textContent).toContain('Keep Qivo open')
    expect(notice()?.textContent).toContain(
      'Mark all as read covers many messages and runs in steps. Keep Qivo open until it finishes. Closing or reloading Qivo stops it, and the steps already done stay done.',
    )
    // the buttons wait for the answer, and nothing is sent or painted
    expect(markAllButton()?.disabled).toBe(true)
    expect(sentMarks()).toEqual([])
    expect(document.querySelectorAll('[data-message][data-unread]').length).toBe(
      document.querySelectorAll('[data-message]').length,
    )
    await press(document.querySelector<HTMLElement>('[data-inbox-notice-cancel]'))
    await settle()
    expect(notice()).toBeNull()
    expect(sentMarks()).toEqual([])
    expect(markAllButton()?.disabled).toBe(false)
    expect(document.activeElement).toBe(markAllButton())
  })

  it('gives focus to the first row after Cancel when the row menu opened the notice', async () => {
    const uuids = await openInbox(3)
    reach = 'many'
    await openRowMenu(uuids[2])
    await press(document.querySelector<HTMLElement>('[data-msg-menu-mark-all-read]'))
    await settle()
    expect(notice()).not.toBeNull()
    await press(document.querySelector<HTMLElement>('[data-inbox-notice-cancel]'))
    await settle()
    expect(sentMarks()).toEqual([])
    expect(focused()).toBe(`row ${uuids[0]}`)
  })

  it('shows its progress with every action disabled once confirmed, also in an Inbox mounted again', async () => {
    const uuids = await openInbox(3)
    reach = 'many'
    const held = holdMarkAllRead()
    await press(markAllButton())
    await settle()
    expect(progress()?.textContent).toBe('')
    await press(document.querySelector<HTMLElement>('[data-inbox-notice-confirm]'))
    await settle()
    expect(notice()).toBeNull()
    expect(sentMarks()).toHaveLength(1)
    expect(progress()?.getAttribute('aria-live')).toBe('polite')
    expect(progress()?.textContent).toBe('Marking messages read, 0 done')
    await act(async () =>
      held[0].answer({ marked: 2, ids: ['message-0', 'message-1'], hasMore: true, before: 1 }),
    )
    await settle()
    expect(progress()?.textContent).toBe('Marking messages read, 2 done')
    expect(markAllButton()?.disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[data-inbox-remove-read]')?.disabled).toBe(
      true,
    )
    await openRowMenu(uuids[2])
    for (const item of ['[data-msg-menu-mark-all-read]', '[data-msg-menu-remove-read]'])
      expect(document.querySelector<HTMLButtonElement>(item)?.disabled).toBe(true)
    // leaving the Inbox and coming back keeps the action and its progress
    const { Inbox } = await import('./Inbox')
    await act(async () => root.render(<TooltipProvider>{null}</TooltipProvider>))
    expect(progress()).toBeNull()
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Inbox
            showOnBoard={vi.fn()}
            onExit={vi.fn()}
            openTask={vi.fn()}
            openIssue={null}
            onPlanOnRoadmap={vi.fn()}
          />
        </TooltipProvider>,
      ),
    )
    expect(progress()?.textContent).toBe('Marking messages read, 2 done')
    await vi.waitFor(() => expect(held).toHaveLength(2))
    await act(async () =>
      held[1].answer({ marked: 1, ids: ['message-2'], hasMore: false, before: 1 }),
    )
    await settle()
    expect(progress()?.textContent).toBe('')
    expect(window.showToast).toHaveBeenCalledWith('Marked 3 messages as read.', 'success')
  })

  it('closes the notice on Escape, sends nothing, keeps the Inbox and gives focus back', async () => {
    await openInbox(3)
    reach = 'many'
    await press(markAllButton())
    await settle()
    expect(notice()).not.toBeNull()
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    await settle()
    expect(notice()).toBeNull()
    expect(sentMarks()).toEqual([])
    expect(onExit).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(markAllButton())
  })

  it('runs from the row menu after Confirm and gives focus to the first row still listed', async () => {
    const uuids = await openInbox(3)
    reach = 'many'
    const held = holdMarkAllRead()
    await openRowMenu(uuids[2])
    await press(document.querySelector<HTMLElement>('[data-msg-menu-mark-all-read]'))
    await settle()
    expect(notice()).not.toBeNull()
    // the menu that opened it is gone
    expect(document.querySelector('[data-msg-menu]')).toBeNull()
    await press(document.querySelector<HTMLElement>('[data-inbox-notice-confirm]'))
    await settle()
    expect(notice()).toBeNull()
    expect(sentMarks()).toHaveLength(1)
    expect(focused()).toBe(`row ${uuids[0]}`)
    await act(async () =>
      held[0].answer({ marked: 3, ids: ['message-0', 'message-1', 'message-2'], hasMore: false }),
    )
    await settle()
    expect(progress()?.textContent).toBe('')
    expect(focused()).toBe(`row ${uuids[0]}`)
  })

  it('gives focus back once an action answered before the notice finished closing', async () => {
    const uuids = await openInbox(3)
    reach = 'many'
    // every batch answers at once, so the action ends as the notice closes
    network.mutation.mockImplementation(async (ref) => {
      if (getFunctionName(ref) !== 'messages:markAllRead') return null
      // the server runs the batch after the store sent it, and the summary
      // answers before the batch does, with nothing unread
      await Promise.resolve()
      serverRead(['message-0', 'message-1', 'message-2'])
      return { marked: 3, ids: ['message-0', 'message-1', 'message-2'], hasMore: false, before: 1 }
    })
    await press(markAllButton())
    await settle()
    await press(document.querySelector<HTMLElement>('[data-inbox-notice-confirm]'))
    await settle()
    expect(notice()).toBeNull()
    expect(window.showToast).toHaveBeenCalledWith('Marked 3 messages as read.', 'success')
    // the button stays disabled with nothing unread, so the first row has it
    expect(markAllButton()?.disabled).toBe(true)
    expect(focused()).toBe(`row ${uuids[0]}`)
  })

  it('gives focus to the first row at once after a row menu press, before bulkReach answers', async () => {
    const uuids = await openInbox(3)
    let open: () => void = () => {}
    reachGate = new Promise((resolve) => {
      open = resolve
    })
    await openRowMenu(uuids[2])
    await press(document.querySelector<HTMLElement>('[data-msg-menu-mark-all-read]'))
    await settle()
    expect(focused()).toBe(`row ${uuids[0]}`)
    await act(async () => open())
    await settle()
  })

  it('does not open the notice over a field the person types in, and ends the action', async () => {
    await openInbox(3)
    reach = 'many'
    let open: () => void = () => {}
    reachGate = new Promise((resolve) => {
      open = resolve
    })
    await press(markAllButton())
    const search = document.createElement('input')
    document.body.append(search)
    await act(async () => search.focus())
    await act(async () => open())
    await settle()
    expect(notice()).toBeNull()
    expect(sentMarks()).toEqual([])
    expect(markAllButton()?.disabled).toBe(false)
    expect(document.activeElement).toBe(search)
  })

  it('closes a row menu opened while the press waited, before the notice opens', async () => {
    const uuids = await openInbox(3)
    reach = 'many'
    let open: () => void = () => {}
    reachGate = new Promise((resolve) => {
      open = resolve
    })
    await press(markAllButton())
    await openRowMenu(uuids[1])
    await act(async () => open())
    await settle()
    expect(document.querySelector('[data-msg-menu]')).toBeNull()
    expect(notice()).not.toBeNull()
    await press(document.querySelector<HTMLElement>('[data-inbox-notice-cancel]'))
  })

  it.each(['notice', 'asking'] as const)(
    'sends nothing and shows no notice later when the kept Inbox hides while it is %s',
    async (state) => {
      await openInbox(3, null, [], { kept: true })
      reach = 'many'
      let open: () => void = () => {}
      if (state === 'asking')
        reachGate = new Promise((resolve) => {
          open = resolve
        })
      await press(markAllButton())
      await settle()
      const { P } = await import('../store/planner')
      expect(P.inboxBulk?.state).toBe(state)
      await act(async () => showKept(false))
      await settle()
      await act(async () => open())
      await settle()
      expect(P.inboxBulk).toBeNull()
      // shown again, nothing waits to ask and nothing was sent
      await act(async () => showKept(true))
      await settle()
      expect(notice()).toBeNull()
      expect(sentMarks()).toEqual([])
      expect(markAllButton()?.disabled).toBe(false)
    },
  )

  it('opens no notice for a press made before the kept Inbox hid and showed again', async () => {
    await openInbox(3, null, [], { kept: true })
    reach = 'many'
    let open: () => void = () => {}
    reachGate = new Promise((resolve) => {
      open = resolve
    })
    await press(markAllButton())
    await settle()
    await act(async () => showKept(false))
    await settle()
    // shown again while the old press still waits for bulkReach
    await act(async () => showKept(true))
    await settle()
    await act(async () => open())
    await settle()
    expect(notice()).toBeNull()
    expect(sentMarks()).toEqual([])
    expect(markAllButton()?.disabled).toBe(false)
  })
})

/* A screen whose width a test changes: the phone breakpoint matches while
   `phoneWidth` holds, and resize() tells the app, as a browser tells it of
   a resize across that breakpoint. */
let phoneWidth = false
const breakpointHeard = new Set<() => void>()
function resizableScreen(phone: boolean) {
  phoneWidth = phone
  breakpointHeard.clear()
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      get matches() {
        return query === MOBILE_QUERY && phoneWidth
      },
      addEventListener: (_type: string, heard: () => void) => {
        if (query === MOBILE_QUERY) breakpointHeard.add(heard)
      },
      removeEventListener: (_type: string, heard: () => void) => breakpointHeard.delete(heard),
    })),
  )
}
async function resize(phone: boolean) {
  await act(async () => {
    phoneWidth = phone
    for (const heard of breakpointHeard) heard()
  })
  // the window's focus step, a timer and then a frame after the change
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
}

/** Whether the window made `element` or a branch holding it inert, which
    the browser makes unusable as a whole. */
function inert(element: Element | null | undefined) {
  for (let node = element ?? null; node; node = node.parentElement)
    if (node instanceof HTMLElement && node.inert) return true
  return false
}
const back = () => document.querySelector<HTMLElement>('[data-mobile-task-back]')
const menuItem = (text: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="popover-content"] button')].find((b) =>
    b.textContent?.includes(text),
  )
const newProject = () => document.querySelector<HTMLElement>('[data-modal-shell]')

/** Opens the task of the Inbox's first row from that row on a phone, and
    waits for Back to take focus. */
async function openOnPhone() {
  const [uuid] = await openInbox(2)
  await press(rowOpen(uuid))
  await act(async () => {
    await vi.waitFor(() => {
      if (document.activeElement !== back()) throw new Error('Back has no focus yet')
    })
  })
  return uuid
}

describe("The Inbox's task when the screen's width crosses a phone's", { timeout: 20_000 }, () => {
  it("keeps the pane's open Task actions usable and focused as the pane becomes the phone's window", async () => {
    resizableScreen(false)
    const uuids = await openInbox(2, 0)
    await press(document.querySelector<HTMLElement>('[aria-label="Task actions"]'))
    const copy = menuItem('Copy link')
    await act(async () => copy?.focus())
    await resize(true)
    expect(inert(rowOpen(uuids[1]))).toBe(true)
    expect(document.activeElement).toBe(copy)
    expect(inert(copy)).toBe(false)
  })

  it("closes the desktop actions menu and gives Back focus as the pane becomes the phone's window", async () => {
    resizableScreen(false)
    await openInbox(2, 0)
    await press(document.querySelector<HTMLElement>('[data-inbox-actions]'))
    const removeAction = document.querySelector<HTMLButtonElement>(
      '[data-displayed-action="remove"]',
    )
    await act(async () => vi.waitFor(() => expect(removeAction?.disabled).toBe(false)))
    await act(async () => removeAction?.focus())
    expect(document.activeElement).toBe(removeAction)
    await resize(true)
    expect(document.activeElement).toBe(back())
    expect(removeAction?.isConnected).toBe(false)
  })

  it("keeps the Lead picker of New project above the pane usable and focused as the pane becomes the phone's window", async () => {
    resizableScreen(false)
    const uuids = await openInbox(2, 0)
    await act(async () => openNewProject())
    await press(newProject()?.querySelector<HTMLElement>('[data-project-lead-picker]'))
    const search = document.querySelector<HTMLInputElement>('[data-lead-picker-search]')
    await act(async () => search?.focus())
    await resize(true)
    expect(inert(rowOpen(uuids[1]))).toBe(true)
    expect(document.activeElement).toBe(search)
    expect(inert(search)).toBe(false)
    expect(inert(newProject())).toBe(false)
  })

  it("leaves the name typed in New project above the pane unselected as the pane becomes the phone's window", async () => {
    resizableScreen(false)
    const uuids = await openInbox(2, 0)
    await act(async () => openNewProject())
    const name = newProject()?.querySelector<HTMLInputElement>('input[aria-label="Name"]')
    if (!name) throw new Error('New project has no Name field')
    await act(async () => {
      name.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        name,
        'Website',
      )
      name.dispatchEvent(new Event('input', { bubbles: true }))
      name.setSelectionRange(7, 7)
    })
    await resize(true)
    expect(inert(rowOpen(uuids[1]))).toBe(true)
    expect(document.activeElement).toBe(name)
    expect([name.value, name.selectionStart, name.selectionEnd]).toEqual(['Website', 7, 7])
  })

  it('keeps the open Task actions and their focus as the phone window widens into the pane', async () => {
    resizableScreen(true)
    const uuid = await openOnPhone()
    await press(document.querySelector<HTMLElement>('[aria-label="Task actions"]'))
    const copy = menuItem('Copy link')
    await act(async () => copy?.focus())
    await resize(false)
    expect(back()).toBeNull()
    expect(document.activeElement).toBe(copy)
    expect(inert(rowOpen(uuid))).toBe(false)
  })

  it("gives focus back to the task's row as the phone window widens with focus on Back", async () => {
    resizableScreen(true)
    const uuid = await openOnPhone()
    await resize(false)
    expect(back()).toBeNull()
    expect(focused()).toBe(`row ${uuid}`)
    expect(inert(rowOpen(uuid))).toBe(false)
  })

  it("gives focus back to the task's row as the phone window widens with focus on the window itself", async () => {
    resizableScreen(true)
    const uuid = await openOnPhone()
    // where focus is while the window shows no Back, as while its task
    // loads: on the window, which takes it for as long as it is modal
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    if (!dialog) throw new Error('no task window')
    dialog.tabIndex = -1
    await act(async () => dialog.focus())
    expect(document.activeElement).toBe(dialog)
    await resize(false)
    expect(focused()).toBe(`row ${uuid}`)
  })
})
