// @vitest-environment jsdom

import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '../components/ui/tooltip'
import { pastCloseTicks } from '../lib/discardQuestion.setup'
import { plannerFixture, type Snapshot, underProgram } from '../store/plannerFixture.setup'
import { editorOf } from './taskEditor.setup'

/* Closing the task window while it holds text the person typed and has not
   sent, on the real store and the real editors. The window closes the way
   App's close does (closeOrAsk with the window's scope), and the question
   is the one mounted at the root. Comment writes never answer, so a sent
   comment stays on its way. The last block leaves the title field unchanged. */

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

const AT = '2026-09-14T08:00:00.000Z'

let container: HTMLDivElement
let root: Root
let onClose: ReturnType<typeof vi.fn<() => void>>
let close: () => Promise<void>
/** Takes the task window away, as App does once its close goes ahead. */
let unmountTask: () => Promise<void>

/** The comment the signed-in person wrote on the task, when `open` has one. */
const COMMENT = '00000000-0000-4000-8000-000000000002'

async function open({
  embedded = false,
  title = 'Run the soak test',
  description = 'Measure the drift.',
  comment = false,
} = {}) {
  vi.resetModules()
  // the project under a top-level project, as every writer stores one
  // that holds tasks, so the navigation reads name it
  const snap: Snapshot = underProgram(plannerFixture())
  const comments = comment
    ? [
        {
          id: COMMENT,
          issue_id: 'task-a',
          author: snap.profiles[0].id,
          body: 'Check 2',
          created_at: AT,
        },
      ]
    : []
  snap.issues.push({
    id: 'task-a',
    org_id: snap.orgs[0].id,
    project_id: snap.projects[0].id,
    num: 27,
    title,
    description,
    status: 'progress',
    priority: 'medium',
    paused: false,
    created_at: AT,
    updated_at: AT,
  })
  network.onUpdate.mockImplementation((ref, _args, next) => {
    const name = getFunctionName(ref)
    if (name === 'workspace:whole') next(structuredClone(snap))
    else if (name === 'snapshot:threadComments') next({ comments, earlier: false })
    return () => {}
  })
  network.query.mockResolvedValue(null)
  network.mutation.mockReset()
  network.mutation.mockImplementation((ref) =>
    getFunctionName(ref).startsWith('comments:') ? new Promise(() => {}) : Promise.resolve(null),
  )
  const store = await import('../store/planner')
  await store.initStore()
  const { IssueDetail } = await import('./IssueDetail')
  const { closeOrAsk } = await import('../lib/discardQuestion')
  const { DiscardPrompt } = await import('../components/DiscardPrompt')
  const { createUnsentScope, UnsentScopeContext } = await import('../lib/leaveGuard')
  const scope = createUnsentScope()
  onClose = vi.fn<() => void>()
  // closes as App does, and waits for the answer: the window closed or asked
  close = async () => {
    const before = onClose.mock.calls.length
    await act(async () => {
      closeOrAsk([scope], onClose)
      await vi.waitFor(() => {
        if (question() === null && onClose.mock.calls.length === before)
          throw new Error('no answer yet')
      })
    })
  }
  const task = { id: store.P.openTask('task-a', store.P.homeOrg, null), uuid: 'task-a' }
  if (!task) throw new Error('missing the task')
  await act(async () =>
    root.render(
      <TooltipProvider>
        <UnsentScopeContext.Provider value={scope}>
          <IssueDetail issueId={task.id} onClose={close} onOpen={vi.fn()} embedded={embedded} />
        </UnsentScopeContext.Provider>
        <DiscardPrompt />
      </TooltipProvider>,
    ),
  )
  unmountTask = () =>
    act(async () =>
      root.render(
        <TooltipProvider>
          <DiscardPrompt />
        </TooltipProvider>,
      ),
    )
}

beforeEach(() => {
  // jsdom lays nothing out; ProseMirror measures a Range for the caret
  Range.prototype.getClientRects = () => document.createElement('div').getClientRects()
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
  window.showToast = vi.fn()
  vi.spyOn(console, 'error').mockImplementation(() => {})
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

const question = () => document.querySelector('[data-discard-prompt] h2')?.textContent ?? null
/** Waits for the discard question, which a busy worker renders later. */
const asked = (text: string) =>
  act(() => vi.waitFor(() => expect(question()).toBe(text), { timeout: 5_000 }))
/** Presses `selector`, then lets a close's two ticks pass. */
const press = (selector: string) =>
  act(async () => {
    document.querySelector<HTMLElement>(selector)?.click()
    await pastCloseTicks()
  })
/** The titles sent to the server. */
const renames = () =>
  network.mutation.mock.calls
    .filter(([ref, args]) => getFunctionName(ref) === 'issues:update' && 'title' in args.patch)
    .map(([, args]) => args.patch.title)
/** The descriptions sent to the server. */
const descriptions = () =>
  network.mutation.mock.calls
    .filter(
      ([ref, args]) => getFunctionName(ref) === 'issues:update' && 'description' in args.patch,
    )
    .map(([, args]) => args.patch.description)
const saveDescription = '[data-task-description] [data-mdactions] button:last-child'
/** Types ` Twice.` at the end of the description, with focus in its text. */
async function editDescription() {
  const description = await editorOf('Task description')
  await act(async () => {
    description.view.focus()
    const end = description.state.doc.content.size - 1
    description.chain().setTextSelection(end).insertContent(' Twice.').run()
  })
  return description
}
/** Drops the connection long enough that edits pause, once the window's
    editors have loaded, as they had after the real wait this replaces. The
    wait runs on fake timers. The status reads Date.now() when its timer
    fires, so Date is fake too. Its clock starts the wait's length in the
    past, so once the real timers are back the drop lies that far behind
    Date.now(), as after a real wait. Going back to real timers drops any
    timer still pending, so none may be. */
async function goOffline() {
  await editorOf('Task description')
  await editorOf('Leave a comment')
  const { syncStatus, OFFLINE_DELAY_MS } = await import('../lib/syncStatus')
  const wait = OFFLINE_DELAY_MS + 50
  vi.useFakeTimers({
    now: Date.now() - wait,
    toFake: ['Date', 'setTimeout', 'clearTimeout'],
    // a timer set before the wait stays real, and clearing it still works
    shouldClearNativeTimers: true,
  })
  try {
    await act(async () => {
      syncStatus.setSocket({ connected: true, everConnected: true })
      syncStatus.setSocket({ connected: false, everConnected: true })
      await vi.advanceTimersByTimeAsync(wait)
    })
    expect(vi.getTimerCount(), 'timers pending after the wait').toBe(0)
  } finally {
    vi.useRealTimers()
  }
}
/** Types `value` into the title field as React reads input. */
async function typeTitle(value: string) {
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Task title"]')
  if (!field) throw new Error('missing the title field')
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  await act(async () => {
    set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('closing the task window with unsent text', { timeout: 30_000 }, () => {
  it('asks before a typed comment is lost, keeps it on Keep editing and closes on Discard', async () => {
    await open()
    const composer = await editorOf('Leave a comment')
    await act(async () => composer.commands.insertContent('Drift is under 2%'))
    await close()
    expect(question()).toBe('Save your comment?')
    await press('[data-discard-keep]')
    expect(question()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(composer.getText()).toBe('Drift is under 2%')
    await close()
    await press('[data-discard-confirm]')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps new typing when the previous description save finishes, then returns to reading after Save', async () => {
    await open()
    let accept: () => void = () => {}
    network.mutation.mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          accept = () => resolve(null)
        }),
    )
    const description = await editDescription()
    await press(saveDescription)
    expect(descriptions()).toEqual(['Measure the drift. Twice.'])
    await act(async () => description.commands.insertContent(' Then report.'))
    await act(async () => accept())
    expect(document.querySelector('[aria-label="Task description"]')?.textContent).toContain(
      'Then report.',
    )
    await press(saveDescription)
    expect(descriptions().at(-1)).toBe('Measure the drift. Twice. Then report.')
    expect(document.querySelector('[data-task-description] .md')?.textContent).toContain(
      'Then report.',
    )
    expect(document.querySelector('[aria-label="Edit description"]')).not.toBeNull()
  })

  async function saveWhilePending() {
    await open()
    let accept: () => void = () => {}
    let refuse: () => void = () => {}
    network.mutation.mockImplementationOnce(
      () =>
        new Promise<null>((resolve, reject) => {
          accept = () => resolve(null)
          refuse = () => reject(new ConvexError({ code: 'rule', message: 'A sample rule.' }))
        }),
    )
    const description = await editDescription()
    await press(saveDescription)
    await act(async () => description.commands.insertContent(' Then report.'))
    await close()
    await press('[data-discard-save]')
    expect(document.querySelector('[data-discard-save]')?.textContent).toBe('Saving…')
    expect(descriptions()).toEqual(['Measure the drift. Twice.'])
    return { description, accept, refuse }
  }

  it('waits for the first Save, saves the newer description and then closes', async () => {
    const { accept } = await saveWhilePending()
    await act(async () => accept())
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(descriptions()).toEqual([
      'Measure the drift. Twice.',
      'Measure the drift. Twice. Then report.',
    ])
  })

  it.each(['Keep editing', 'more typing', 'a refusal'])(
    'leaves the newer description unsent after %s while the question waits',
    async (action) => {
      const { description, accept, refuse } = await saveWhilePending()
      if (action === 'Keep editing') await press('[data-discard-keep]')
      if (action === 'more typing')
        await act(async () => description.commands.insertContent(' Now.'))
      await act(async () => (action === 'a refusal' ? refuse() : accept()))
      await vi.waitFor(() => expect(question()).toBeNull())
      expect(onClose).not.toHaveBeenCalled()
      expect(descriptions()).toEqual(['Measure the drift. Twice.'])
      expect(description.getText()).toBe(
        `Measure the drift. Twice. Then report.${action === 'more typing' ? ' Now.' : ''}`,
      )
      await close()
      expect(question()).toBe('Save your description?')
    },
  )

  it('can undo removing a final image after Save trimmed the space before it', async () => {
    const withImage = 'Log ![Drift](att:9d0b7c3e-1111-4222-8333-444455556601)'
    await open({ description: withImage })
    const description = await editorOf('Task description')
    await act(async () => description.commands.deleteRange({ from: 5, to: 6 }))
    await press(saveDescription)
    expect(descriptions()).toEqual(['Log'])
    expect(document.querySelector('[aria-label="Edit description"]')).not.toBeNull()
    const reopened = await editorOf('Task description')
    await act(async () => reopened.commands.undo())
    await press(saveDescription)
    expect(descriptions()).toEqual(['Log', withImage])
  })

  it('accepts a later change in a clean reopened description even when Save trimmed a space', async () => {
    await open({ description: 'Log original' })
    const { P } = await import('../store/planner')
    const description = await editorOf('Task description')
    await act(async () => description.commands.deleteRange({ from: 5, to: 13 }))
    await press(saveDescription)
    expect(descriptions()).toEqual(['Log'])
    const reopened = await editorOf('Task description')
    expect(reopened.getText()).toBe('Log ')
    await act(() => vi.waitFor(() => expect(reopened.isFocused).toBe(true)))
    await act(async () => {
      reopened.view.dom.blur()
      await P.updateIssue(P.shownHandleOf('task-a')!, { description: 'Log changed' })
    })
    expect(reopened.isFocused).toBe(false)
    expect(P.taskShown('task-a')?.description).toBe('Log changed')
    await vi.waitFor(() => expect(reopened.getText()).toBe('Log changed'))
  })

  it('drops the old undo history when a checklist changes while reading, even if changed back', async () => {
    await open({ description: '- [ ] Measure the drift.' })
    const description = await editorOf('Task description')
    await act(async () => description.commands.insertContentAt(3, 'First, '))
    await press(saveDescription)
    const checkbox = '[data-task-description] input[type="checkbox"]'
    await press(checkbox)
    await press(checkbox)
    expect(descriptions()).toEqual([
      '- [ ] First, Measure the drift.',
      '- [x] First, Measure the drift.',
      '- [ ] First, Measure the drift.',
    ])
    const reopened = await editorOf('Task description')
    await act(async () => reopened.commands.undo())
    expect(reopened.getText().trim()).toBe('First, Measure the drift.')
  })

  it('saves a description edit from the question, then goes on with the close', async () => {
    await open()
    await editDescription()
    await close()
    expect(question()).toBe('Save your description?')
    await press('[data-discard-save]')
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(question()).toBeNull()
    expect(descriptions()).toEqual(['Measure the drift. Twice.'])
  })

  it('keeps the window and the description when the save from the question is refused', async () => {
    await open()
    await goOffline()
    const description = await editDescription()
    await close()
    expect(question()).toBe('Save your description?')
    await press('[data-discard-save]')
    await vi.waitFor(() => expect(question()).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    expect(descriptions()).toEqual([])
    expect(description.getText()).toBe('Measure the drift. Twice.')
    // back in the text, as after Keep editing
    await vi.waitFor(() => expect(description.view.hasFocus()).toBe(true))
  })

  it('keeps the window and the description when the server refuses the save from the question', async () => {
    await open()
    let refuse: (error: unknown) => void = () => {}
    network.mutation.mockImplementation((ref) =>
      getFunctionName(ref) === 'issues:update'
        ? new Promise((_resolve, reject) => {
            refuse = reject
          })
        : Promise.resolve(null),
    )
    const description = await editDescription()
    await close()
    await press('[data-discard-save]')
    // the window waits for the server's answer
    expect(descriptions()).toEqual(['Measure the drift. Twice.'])
    expect(question()).toBe('Save your description?')
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => refuse(new ConvexError({ code: 'rule', message: 'A sample rule.' })))
    await vi.waitFor(() => expect(question()).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    expect(description.getText()).toBe('Measure the drift. Twice.')
    // unsaved again, so the next close asks
    await close()
    expect(question()).toBe('Save your description?')
  })

  it('offers no Save for a comment that holds only spaces', async () => {
    await open()
    const composer = await editorOf('Leave a comment')
    await act(async () => composer.commands.insertContent({ type: 'text', text: '   ' }))
    await close()
    expect(question()).toBe('Discard your unsent comment?')
    expect(document.querySelector('[data-discard-save]')).toBeNull()
  })

  it('closes without asking when nothing was typed, or the typed text was removed', async () => {
    await open()
    const composer = await editorOf('Leave a comment')
    await close()
    expect(question()).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
    await act(async () => composer.commands.insertContent('Drift'))
    await act(async () => composer.commands.clearContent(true))
    await close()
    expect(question()).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('saves a title edit as it leaves the field, and asks about one a pause refused', async () => {
    await open()
    await press('[data-task-title]')
    await typeTitle('Run the soak test twice')
    await close()
    expect(question()).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(renames()).toEqual(['Run the soak test twice'])

    await goOffline()
    await press('[data-task-title]')
    await typeTitle('Run the soak test three times')
    await close()
    expect(question()).toBe('Discard your unsent title?')
    await press('[data-discard-keep]')
    // focus goes back to the field once the question has gone
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Task title'),
    )
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('names a description edit, and not a title typed back', async () => {
    await open()
    await goOffline()
    await press('[data-task-title]')
    await typeTitle('Run the soak test twice')
    await typeTitle('Run the soak test')
    const description = await editorOf('Task description')
    await act(async () => description.commands.insertContent(' Twice.'))
    await close()
    expect(question()).toBe('Save your description?')
    await press('[data-discard-keep]')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('asks before Escape on the composer controls throws its draft away', async () => {
    await open()
    const composer = await editorOf('Leave a comment')
    const toolbar = document
      .querySelector('[role="textbox"][aria-label="Leave a comment"]')
      ?.closest('.mdwrap')
      ?.querySelector<HTMLElement>('[aria-label="Formatting"]')
    /** Escape inside the composer's controls, past the close's two ticks. A
        focused button would show its tooltip, which passes Escape on to the
        window instead. */
    const escapeOn = () =>
      act(async () => {
        toolbar?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await pastCloseTicks()
      })
    await act(async () => composer.commands.insertContent('Drift is under 2%'))
    // an Escape that ends an input method's composition is the input method's
    await act(async () => {
      toolbar?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }),
      )
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(question()).toBeNull()
    await escapeOn()
    await asked('Save your comment?')
    await press('[data-discard-confirm]')
    expect(composer.getText()).toBe('')
    await act(async () => composer.commands.insertContent('Drift is under 3%'))
    await escapeOn()
    await asked('Save your comment?')
    await press('[data-discard-keep]')
    expect(composer.getText()).toBe('Drift is under 3%')
    // the editor's own question never closes the window
    expect(onClose).not.toHaveBeenCalled()
  })

  /** Escape inside the text of the editor labelled `label`, past the
      close's two ticks. ProseMirror reads keyCode, and takes Escape as its
      own. */
  const escapeIn = (label: string) =>
    act(async () => {
      document.querySelector(`[role="textbox"][aria-label="${label}"]`)?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          keyCode: 27,
          bubbles: true,
          cancelable: true,
        }),
      )
      await pastCloseTicks()
    })

  it('keeps the description open through Escape during Save and lets a refused draft retry', async () => {
    await open()
    let refuse: (error: unknown) => void = () => {}
    network.mutation.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = reject
        }),
    )
    const description = await editDescription()
    await press(saveDescription)
    expect(descriptions()).toEqual(['Measure the drift. Twice.'])
    await escapeIn('Task description')
    expect(document.querySelector('[aria-label="Task description"]')?.textContent).toBe(
      'Measure the drift. Twice.',
    )
    expect(document.querySelector('[data-task-description] .mdactions button:enabled')).toBeNull()
    await act(async () => description.commands.insertContent(' Then report.'))
    await press('[data-task-description] [data-mdactions] button:first-child')
    await act(async () => refuse(new ConvexError({ code: 'rule', message: 'A sample rule.' })))
    await press(saveDescription)
    expect(descriptions()).toEqual([
      'Measure the drift. Twice.',
      'Measure the drift. Twice. Then report.',
    ])
    expect(document.querySelector('[aria-label="Edit description"]')).not.toBeNull()
  })

  it('asks before Escape inside the description throws its draft away', async () => {
    await open()
    const description = await editorOf('Task description')
    await act(async () => description.commands.insertContent(' Twice.'))
    await escapeIn('Task description')
    await asked('Save your description?')
    await press('[data-discard-keep]')
    expect(description.getText()).toContain('Twice.')
    await escapeIn('Task description')
    await asked('Save your description?')
    await press('[data-discard-confirm]')
    expect(description.getText()).toBe('Measure the drift.')
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)))
    await act(async () => description.view.focus())
    expect(description.view.hasFocus()).toBe(true)
    await escapeIn('Task description')
    expect(question()).toBeNull()
    expect(document.querySelector('[aria-label="Task description"]')).toBeNull()
    expect(document.querySelector('[aria-label="Edit description"]')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('saves a description from the question Escape asks, and keeps the window and the text', async () => {
    await open()
    const description = await editDescription()
    await escapeIn('Task description')
    await asked('Save your description?')
    await press('[data-discard-save]')
    await vi.waitFor(() => expect(question()).toBeNull())
    expect(descriptions()).toEqual(['Measure the drift. Twice.'])
    expect(description.getText()).toBe('Measure the drift. Twice.')
    await vi.waitFor(() => expect(description.view.hasFocus()).toBe(true))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('takes a comment out of edit mode on Escape inside its text', async () => {
    await open({ comment: true })
    const editing = () => document.querySelector('[role="textbox"][aria-label="Edit comment"]')
    const edit = `[data-comment="${COMMENT}"] [aria-label="Edit comment"]`
    await press(edit)
    await editorOf('Edit comment')
    // unchanged, it leaves edit mode at once
    await escapeIn('Edit comment')
    expect(question()).toBeNull()
    expect(editing()).toBeNull()
    await press(edit)
    const editor = await editorOf('Edit comment')
    await act(async () => editor.commands.insertContent(' rerun'))
    await escapeIn('Edit comment')
    await asked('Save your comment?')
    await press('[data-discard-keep]')
    expect(editing()).not.toBeNull()
    expect(editor.getText()).toBe('Check 2 rerun')
    await escapeIn('Edit comment')
    await asked('Save your comment?')
    await press('[data-discard-confirm]')
    await act(() => vi.waitFor(() => expect(editing()).toBeNull(), { timeout: 5_000 }))
    expect(document.querySelector(`[data-comment="${COMMENT}"]`)?.textContent).toContain('Check 2')
    expect(document.querySelector(`[data-comment="${COMMENT}"]`)?.textContent).not.toContain(
      'rerun',
    )
    expect(onClose).not.toHaveBeenCalled()
  })

  it('asks before a description draft moves into or out of its own window', async () => {
    await open()
    const column = await editorOf('Task description')
    await act(async () => column.commands.insertContent(' Twice.'))
    await press('[data-desc-popout]')
    expect(question()).toBe('Save your description?')
    await press('[data-discard-keep]')
    expect(document.querySelector('[data-focus-window]')).toBeNull()
    await press('[data-desc-popout]')
    await press('[data-discard-confirm]')
    // the window opens on a later tick
    await vi.waitFor(() =>
      expect(document.querySelector('[data-focus-window="Description"]')).not.toBeNull(),
    )
    const lifted = await editorOf('Task description')
    await act(async () => lifted.commands.insertContent(' Three times.'))
    await press('[data-focus-close]')
    expect(question()).toBe('Save your description?')
    // Escape answers the question, Keep editing, and leaves the window open
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
      await pastCloseTicks()
    })
    expect(question()).toBeNull()
    expect(document.querySelector('[data-focus-window="Description"]')).not.toBeNull()
    expect(lifted.getText()).toContain('Three times.')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('asks before collapsing the Inbox pane description with a draft in it', async () => {
    await open({ embedded: true })
    await press('[data-desc-toggle]')
    const description = await editorOf('Task description')
    await act(async () => description.commands.insertContent(' Twice.'))
    await press('[data-desc-toggle]')
    expect(question()).toBe('Save your description?')
    await press('[data-discard-keep]')
    expect(description.getText()).toContain('Twice.')
    await press('[data-desc-toggle]')
    await press('[data-discard-confirm]')
    expect(document.querySelector('[data-desc-toggle]')?.getAttribute('aria-expanded')).toBe(
      'false',
    )
    expect(document.querySelector('[role="textbox"][aria-label="Task description"]')).toBeNull()
  })

  it('says nothing of the text the person chose to discard as the window goes', async () => {
    await open()
    const composer = await editorOf('Leave a comment')
    const description = await editorOf('Task description')
    await act(async () => composer.commands.insertContent('Drift is under 2%'))
    await act(async () => description.commands.insertContent(' Twice.'))
    await close()
    await press('[data-discard-confirm]')
    expect(onClose).toHaveBeenCalledTimes(1)
    await unmountTask()
    expect(window.showToast).not.toHaveBeenCalled()
  })

  it('says the typed text went when the window goes without a Discard', async () => {
    await open()
    const composer = await editorOf('Leave a comment')
    const description = await editorOf('Task description')
    await act(async () => composer.commands.insertContent('Drift is under 2%'))
    await act(async () => description.commands.insertContent(' Twice.'))
    // a remote delete takes the window away without asking
    await unmountTask()
    const said = vi.mocked(window.showToast).mock.calls.map(([text]) => text)
    expect(said).toContain('Unsaved comment discarded')
    expect(said).toContain('Unsaved description changes discarded')
  })

  it('does not ask about a comment on its way to the server', async () => {
    await open()
    const composer = await editorOf('Leave a comment')
    await act(async () => composer.commands.insertContent('Drift is under 2%'))
    const send = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save')
    await act(async () => send?.click())
    await close()
    expect(question()).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('leaving the title field', { timeout: 30_000 }, () => {
  it('closes a stored title over the cap left as it was without a word', async () => {
    await open({ title: 'r'.repeat(256) })
    await press('[data-task-title]')
    const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Task title"]')
    expect(field?.getAttribute('aria-invalid')).toBe('true')
    await act(async () => field?.blur())
    expect(document.querySelector('textarea[aria-label="Task title"]')).toBeNull()
    expect(window.showToast).not.toHaveBeenCalled()
    expect(renames()).toEqual([])
  })
})
