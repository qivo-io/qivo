// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { act, type ReactNode, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Input } from '../components/ui/input'
import { TooltipProvider } from '../components/ui/tooltip'
import { pastCloseTicks } from '../lib/discardQuestion.setup'
import { answerMilestones, isMilestoneRead } from '../store/milestoneStandIn.setup'
import { plannerFixture } from '../store/plannerFixture.setup'

/* Closing a dialog while a field holds text the person typed: the close
   button, Escape and Done ask first, Cancel does not. On the real store,
   with the question mounted as the app mounts it. */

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

type Modals = typeof import('./Modals')
type Prompt = typeof import('../components/DiscardPrompt')

let dialogs: Modals
let prompt: Prompt
// the fixture's sub-project, which New task names
let project: string
let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
  window.showToast = vi.fn()
  vi.resetModules()
  const snap = plannerFixture()
  project = snap.projects[0].id
  // a project the fixture's person leads, for milestones
  snap.projects.push({
    ...snap.projects[0],
    id: 'roadmap',
    type: 'meta',
    key: 'MAP',
    num: 2,
    name: 'Roadmap',
    lead_id: snap.profiles[0].id,
  })
  network.query.mockResolvedValue(null)
  network.mutation.mockResolvedValue(null)
  network.onUpdate.mockImplementation((ref, args, next, fail) => {
    // the Milestones window's sections read the server's milestones
    const name = getFunctionName(ref)
    if (isMilestoneRead(name)) answerMilestones(snap, name, args, next, fail)
    else next(structuredClone(snap))
    return () => {}
  })
  const store = await import('../store/planner')
  await store.initStore()
  dialogs = await import('./Modals')
  prompt = await import('../components/DiscardPrompt')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function render(node: ReactNode) {
  await act(async () =>
    root.render(
      <TooltipProvider>
        {node}
        <prompt.DiscardPrompt />
      </TooltipProvider>,
    ),
  )
}
function field(label: string) {
  const found = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
  if (!found) throw new Error(`missing ${label}`)
  return found
}
/** Types `value` into the field labelled `label` as React reads input. */
async function type(label: string, value: string) {
  const input = field(label)
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
/** Presses the button named `name`, then lets the close's two ticks pass. */
async function press(name: string) {
  const button = [...document.querySelectorAll('button')].find(
    (b) => b.textContent === name || b.getAttribute('aria-label') === name,
  )
  if (!button) throw new Error(`missing ${name}`)
  await act(async () => {
    button.click()
    await pastCloseTicks()
  })
}
async function pressEscape() {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await pastCloseTicks()
  })
}
const question = () => document.querySelector('[data-discard-prompt] h2')?.textContent ?? null

describe('closing a dialog with typed text', { timeout: 20_000 }, () => {
  it('asks before New task drops its title, and closes on Discard', async () => {
    const onClose = vi.fn()
    await render(<dialogs.NewIssueModal init={{ project }} onClose={onClose} onCreate={vi.fn()} />)
    await type('Title', 'Calibrate the sensor')
    await pressEscape()
    expect(question()).toBe('Discard your unsent title?')
    await press('Keep editing')
    expect(onClose).not.toHaveBeenCalled()
    expect(field('Title').value).toBe('Calibrate the sensor')
    await press('Close')
    expect(question()).toBe('Discard your unsent title?')
    await press('Discard')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes at once with nothing typed, and on Cancel', async () => {
    const onClose = vi.fn()
    await render(<dialogs.NewIssueModal init={{ project }} onClose={onClose} onCreate={vi.fn()} />)
    await type('Title', 'Calibrate')
    await type('Title', '  ')
    await pressEscape()
    expect(question()).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
    await type('Title', 'Calibrate the sensor')
    await press('Cancel')
    expect(question()).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('asks on a phone Back, keeps the Back step, and closes through it on Discard', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    )
    // the page's history and the layers' listener, as main.tsx and App add them
    const pageHistory = await import('../lib/pageHistory')
    const removeHistory = pageHistory.installPageHistory()
    onTestFinished(pageHistory.listenBackLayers())
    onTestFinished(removeHistory)
    const onClose = vi.fn()
    await render(<dialogs.NewIssueModal init={{ project }} onClose={onClose} onCreate={vi.fn()} />)
    // the dialog's Back step is pushed after mounting
    await act(async () => await Promise.resolve())
    await type('Title', 'Calibrate the sensor')
    const back = () =>
      act(async () => {
        history.back()
        await vi.waitFor(() => {
          if (question() === null && !onClose.mock.calls.length) throw new Error('waiting')
        })
      })
    await back()
    expect(question()).toBe('Discard your unsent title?')
    await press('Keep editing')
    expect(onClose).not.toHaveBeenCalled()
    expect(history.state?.qivoLayer).toBeTruthy()
    await back()
    await press('Discard')
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('closes at once on a phone Cancel, so a Create pressed right after creates nothing', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    )
    const pageHistory = await import('../lib/pageHistory')
    const removeHistory = pageHistory.installPageHistory()
    onTestFinished(pageHistory.listenBackLayers())
    onTestFinished(removeHistory)
    // a page with one before it, so its spare is not over the first entry
    history.pushState(null, '', '/before')
    history.pushState(null, '', '/page')
    const onCreate = vi.fn()
    // the page around the dialog, which unmounts it on its close as App does
    function Page() {
      const [open, setOpen] = useState(true)
      return open ? (
        <dialogs.ModalShell
          icon="key"
          title="New token"
          onClose={() => setOpen(false)}
          onSubmit={onCreate}
          canSubmit
          submitLabel="Create"
          unsent={['token name']}
        >
          <Input aria-label="Name" />
        </dialogs.ModalShell>
      ) : null
    }
    await render(<Page />)
    await act(async () => await Promise.resolve())
    const marker = history.state?.qivoLayer
    const entries = history.length
    expect(marker).toBeTruthy()
    await type('Name', 'Deploy bot')
    const create = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Create')
    const cancel = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')
    expect(create?.disabled).toBe(false)
    // the press lands before any history step could
    await act(async () => cancel?.click())
    expect(document.querySelector('[data-modal-shell]')).toBeNull()
    await act(async () => create?.click())
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
    expect(onCreate).not.toHaveBeenCalled()
    // no step: the dialog's marker stays as a spare
    expect(history.length).toBe(entries)
    expect(history.state?.qivoLayer).toBe(marker)
  })

  it('asks again after a Cancel the dialog refused', async () => {
    // busy for the first close, as a dialog waiting for the server is
    const onClose = vi.fn().mockReturnValueOnce(false)
    await render(
      <dialogs.ModalShell icon="key" title="New token" onClose={onClose} unsent={['token name']}>
        <Input aria-label="Name" />
      </dialogs.ModalShell>,
    )
    await press('Cancel')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(question()).toBeNull()
    await press('Close')
    expect(question()).toBe('Discard your unsent token name?')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('asks before Done drops a milestone name that was not added', async () => {
    const onClose = vi.fn()
    await render(<dialogs.MilestoneModal init={{ project: 'roadmap' }} onClose={onClose} />)
    await press('Done')
    expect(onClose).toHaveBeenCalledTimes(1)
    // the window names its project with the project cache, and shows its
    // add row once the cache answers that the person may add milestones,
    // as App draws it again on the store's change
    const { P } = await import('../store/planner')
    await vi.waitFor(() => expect(P.projectState('roadmap')).toBe('ok'))
    await render(<dialogs.MilestoneModal init={{ project: 'roadmap' }} onClose={onClose} />)
    await type('New milestone', 'Beta')
    await press('Done')
    expect(question()).toBe('Discard your unsent milestone name?')
    await press('Discard')
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
