// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIMITS } from '../../convex/lib/limits'
import type { RelationCandidate, RelationKind } from '../../convex/lib/relationPicker'
import { TooltipProvider } from '../components/ui/tooltip'
import { limitSentence } from '../lib/fieldLimits'
import { parentBlock, subtaskBlock } from '../lib/relationCandidates'
import { linkBlock } from '../lib/taskCaps'
import type { RelatedTaskVM } from '../store/planner'
import { plannerFixture } from '../store/plannerFixture.setup'

/* The task window's relation picker on the real store, its batches
   (taskWindow.relationCandidates) held until each test answers them, so
   answers can come late, out of order or not at all. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../lib/convex', async () => {
  const { liveOver } = await import('../store/guard/liveDouble.setup')
  return { convex: network, live: liveOver(network) }
})
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: { getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }) },
  signOut: vi.fn(),
}))

/* One read the picker sent, with its answers. */
type Read = {
  args: Record<string, unknown>
  answer: (value: unknown) => Promise<void>
  fail: () => Promise<void>
  refuse: (code: string, message: string) => Promise<void>
}

const AT = '2026-09-14T08:00:00.000Z'
const TASK = { uuid: 'open-task', org: '', project: 'work' }

let container: HTMLDivElement
let root: Root
let reads: Read[]
let RelationPicker: typeof import('./RelationPicker')['RelationPicker']

/* A row the server offers. */
const row = (n: number, over: Partial<RelationCandidate> = {}): RelationCandidate => ({
  id: `task-${n}`,
  org_id: TASK.org,
  project_id: 'work',
  num: n,
  title: `Task ${n}`,
  status: 'todo',
  priority: 'medium',
  paused: false,
  created_at: AT,
  updated_at: AT,
  status_at: AT,
  level: 'lead',
  ...over,
})
const batch = (rows: RelationCandidate[], next: string | null = null, extra = {}) => ({
  state: 'ok',
  rows,
  next,
  all_projects: null,
  stopped: false,
  blocked: null,
  ...extra,
})
/* A task of the window's own lists. */
const relation = (n: number, title = `Task ${n}`): RelatedTaskVM & { type?: string } => ({
  uuid: `task-${n}`,
  handle: `QN-${n}`,
  org: TASK.org,
  num: n,
  title,
  project: 'work',
  status: 'todo',
  owner: undefined,
  isGroup: false,
  done: false,
  level: 'lead',
  remaining: undefined,
})

async function load() {
  vi.resetModules()
  const snap = plannerFixture()
  TASK.org = snap.orgs[0].id
  reads = []
  network.onUpdate.mockImplementation((ref, _args, next) => {
    if (getFunctionName(ref) === 'workspace:whole') next(structuredClone(snap))
    return () => {}
  })
  network.mutation.mockResolvedValue(null)
  network.query.mockImplementation((ref, args) => {
    if (getFunctionName(ref) !== 'taskWindow:relationCandidates') return Promise.resolve(null)
    return new Promise((resolve, reject) => {
      reads.push({
        args,
        answer: async (value) => {
          await act(async () => resolve(value))
        },
        fail: async () => {
          await act(async () => reject(new Error('Too many index ranges read')))
        },
        refuse: async (code, message) => {
          await act(async () => reject(new ConvexError({ code, message })))
        },
      })
    })
  })
  const store = await import('../store/planner')
  await store.initStore()
  ;({ RelationPicker } = await import('./RelationPicker'))
}

type Options = {
  kind?: RelationKind
  task?: typeof TASK
  current?: (RelatedTaskVM & { type?: string; row?: RelationCandidate; locked?: boolean })[]
  note?: string | null
  locked?: boolean
  toggle?: (...args: unknown[]) => Promise<boolean> | boolean
  onCreate?: (title: string, refused: (id: string) => void) => string | undefined
  /** what a row shows before a pick, as IssueDetail's Linked tasks
      picker reads it, in place of the Subtasks rule */
  links?: boolean
  /** the section heading the picker opens from (heading) */
  opener?: Element
  /** the point the picker opens below, 100 unless given */
  anchorY?: number
}
const picks = vi.fn<(...args: unknown[]) => Promise<boolean> | boolean>()
const created = vi.fn<(title: string) => string | undefined>()
const done = vi.fn()

async function show(o: Options = {}) {
  picks.mockImplementation(o.toggle ?? (() => true))
  await act(async () =>
    root.render(
      <TooltipProvider>
        <RelationPicker
          kind={o.kind ?? 'subtask'}
          task={o.task ?? TASK}
          anchor={{ x: 100, y: o.anchorY ?? 100, opener: o.opener }}
          onDone={done}
          placeholder="Add subtasks: ID or title…"
          current={{ rows: o.current ?? [], note: o.note ?? null, locked: o.locked }}
          linkKind={o.links ? 'blocks' : undefined}
          seenOf={(c) =>
            o.links
              ? c.current
                ? { on: true, busy: false, link: c.current.type ?? null }
                : { on: false, busy: false, link: null }
              : c.current
                ? { on: true, busy: false, parent: TASK.uuid }
                : { on: false, busy: false, parent: c.candidate?.parent_id ?? null }
          }
          toggle={(...args) => picks(...args)}
          createLabel="Create new subtask:"
          onCreate={'onCreate' in o ? o.onCreate : created}
        />
        <ol data-window-list>
          {(o.current ?? []).map((row) => (
            <li key={row.uuid} />
          ))}
        </ol>
      </TooltipProvider>,
    ),
  )
}
const hide = () => act(async () => root.render(<TooltipProvider>{null}</TooltipProvider>))

const picker = () => document.querySelector<HTMLElement>('[data-relation-picker]')
const state = () => picker()?.dataset.pickerState
const rowIds = () =>
  [...document.querySelectorAll<HTMLElement>('[data-picker-row]')].map((r) => r.dataset.pickerRow)
const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-picker-row="${id}"]`)
const text = () => picker()?.textContent ?? ''
const input = () => {
  const found = picker()?.querySelector('input')
  if (!found) throw new Error('missing the search box')
  return found
}
/* Types `value` into the search box as a person does. */
const typeInto = (value: string) =>
  act(async () => {
    const field = input()
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
/* Lets typing rest past the search delay. */
const rest = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 300)))
const enter = () =>
  act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
const click = (element: Element | null | undefined) =>
  act(async () => {
    if (!(element instanceof HTMLElement)) throw new Error('nothing to click')
    element.click()
  })
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label)

/* How far something other than the window's list moved the heading. */
let moved = 0
/* The section heading the picker opens from, in a pane of the window. jsdom
   lays nothing out, so the heading stands lower by a row for each row of
   the window's list (show), as the page lays it out once React wrote the
   list, and by `moved`, from `base`. */
function heading(base = 100) {
  const pane = document.createElement('div')
  const head = document.createElement('div')
  pane.append(head)
  document.body.append(pane)
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 400, 600)
  head.getBoundingClientRect = () =>
    new DOMRect(
      40,
      base + 40 * document.querySelectorAll('[data-window-list] li').length + moved,
      300,
      28,
    )
  return { pane, head }
}
/* The scroll the browser fires once it laid out a change. */
const scroll = (target: Element) =>
  act(async () => {
    target.dispatchEvent(new Event('scroll'))
  })
const popTop = () => picker()?.closest<HTMLElement>('[data-floating-surface]')?.style.top

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  )
  window.showToast = vi.fn()
  picks.mockReset()
  created.mockReset()
  done.mockReset()
  moved = 0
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

describe('the relation picker', { timeout: 20_000 }, () => {
  it('reads at once without a text and once typing rests, and drops an older text’s answer', async () => {
    await load()
    await show()
    expect(reads.map((r) => r.args)).toEqual([
      { org_id: TASK.org, issue_id: TASK.uuid, kind: 'subtask' },
    ])
    expect(state()).toBe('loading')
    expect(text()).toContain('Loading tasks…')
    await typeInto('ma')
    await typeInto('mast')
    // nothing goes before typing rests
    expect(reads).toHaveLength(1)
    await rest()
    expect(reads.map((r) => r.args.search)).toEqual([undefined, 'mast'])
    await reads[1].answer(batch([row(2, { title: 'Build the mast' })]))
    // the empty text's answer comes last, and lands nowhere
    await reads[0].answer(batch([row(1)]))
    expect(rowIds()).toEqual(['task-2'])
    expect(state()).toBe('ready')
  })

  it('acts on Enter only for the typed text once its list has ended', async () => {
    await load()
    await show()
    await reads[0].answer(batch([row(1), row(2)]))
    // Enter without a text picks nothing
    await enter()
    expect(picks).not.toHaveBeenCalled()
    // a list that goes on proves no single match
    await typeInto('task')
    await rest()
    await reads[1].answer(batch([row(1)], 'more'))
    await enter()
    expect(picks).not.toHaveBeenCalled()
    // Enter pressed while the answer is on its way acts once it arrives
    await typeInto('task 2')
    await enter()
    await rest()
    expect(picks).not.toHaveBeenCalled()
    await reads[2].answer(batch([row(2)]))
    expect(picks).toHaveBeenCalledTimes(1)
    expect(picks.mock.calls[0]?.[0]).toMatchObject({ uuid: 'task-2' })
    // an ended empty list creates
    await typeInto('fresh step')
    await rest()
    await reads[3].answer(batch([]))
    await enter()
    expect(created).toHaveBeenCalledWith('fresh step', expect.any(Function))
  })

  it('picks the task a typed task ID names whatever the list’s end', async () => {
    await load()
    await show({ kind: 'link' })
    await typeInto('QN-45')
    await rest()
    await reads[1].answer(batch([row(45, { exact: true })], 'more'))
    await enter()
    expect(picks.mock.calls[0]?.[0]).toMatchObject({ uuid: 'task-45' })
  })

  it('reads one Load more at a time, says Loading… on its button, and adds the batch', async () => {
    await load()
    await show()
    await reads[0].answer(batch([row(1)], 'cursor-1'))
    expect(state()).toBe('ready')
    const more = document.querySelector<HTMLButtonElement>('[data-picker-more]')
    await click(more)
    await click(more)
    expect(reads.map((r) => r.args.cursor)).toEqual([undefined, 'cursor-1'])
    expect(state()).toBe('more')
    expect(more?.getAttribute('aria-disabled')).toBe('true')
    expect(more?.textContent).toBe('Loading…')
    await reads[1].answer(batch([row(2)]))
    expect(rowIds()).toEqual(['task-1', 'task-2'])
    expect(picker()?.dataset.pickerEnd).toBe('')
    expect(document.querySelector('[data-picker-more]')).toBeNull()
  })

  it('offers Retry after a failed first batch and after a failed Load more, keeping the rows', async () => {
    await load()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await show()
    await reads[0].fail()
    expect(state()).toBe('failed')
    expect(text()).toContain("Couldn't load tasks.")
    await click(button('Retry'))
    expect(reads).toHaveLength(2)
    await reads[1].answer(batch([row(1)], 'cursor-1'))
    await click(document.querySelector('[data-picker-more]'))
    await reads[2].fail()
    expect(text()).toContain("Couldn't load more tasks.")
    expect(rowIds()).toEqual(['task-1'])
    await click(button('Retry'))
    expect(reads[3].args.cursor).toBe('cursor-1')
  })

  it('says when Qivo checked part of the tasks, and asks for a search past 200 rows', async () => {
    await load()
    await show()
    await reads[0].answer(batch([], 'cursor-0', { stopped: true }))
    expect(document.querySelector('[data-picker-stopped]')?.textContent).toBe(
      'Qivo checked part of the tasks. Load more continues.',
    )
    // no claim of an empty list while the batch stopped
    expect(text()).not.toContain('No eligible tasks.')
    for (let b = 0; b < 8; b++) {
      await click(document.querySelector('[data-picker-more]'))
      await reads[b + 1].answer(
        batch(
          Array.from({ length: 25 }, (_, n) => row(100 + b * 25 + n)),
          `cursor-${b + 1}`,
        ),
      )
    }
    expect(rowIds()).toHaveLength(200)
    expect(text()).toContain('Search to find more tasks.')
    expect(document.querySelector('[data-picker-more]')).toBeNull()
  })

  it('says No matching tasks only once the list ended, beside the create row', async () => {
    await load()
    await show()
    await reads[0].answer(batch([]))
    expect(text()).toContain('No eligible tasks.')
    await typeInto('zzz')
    await rest()
    // on its way: no word yet, and no create row
    expect(text()).not.toContain('No matching tasks.')
    expect(document.querySelector('[data-picker-create]')).toBeNull()
    await reads[1].answer(batch([], 'cursor-1'))
    expect(text()).not.toContain('No matching tasks.')
    await click(document.querySelector('[data-picker-more]'))
    await reads[2].answer(batch([]))
    expect(text()).toContain('No matching tasks.')
    expect(document.querySelector('[data-picker-create]')?.textContent).toContain('“zzz”')
  })

  it('goes on into all your projects only when the person chooses it', async () => {
    await load()
    await show({ kind: 'link' })
    await typeInto('rare')
    await rest()
    await reads[1].answer(batch([], null, { all_projects: 'all-1' }))
    expect(text()).toContain('No matching tasks in this project.')
    expect(text()).not.toContain('No matching tasks.')
    expect(reads).toHaveLength(2)
    await click(document.querySelector('[data-picker-all]'))
    expect(reads[2].args).toMatchObject({ kind: 'link', search: 'rare', cursor: 'all-1' })
    await reads[2].answer(batch([row(70, { title: 'A rare part' })]))
    expect(rowIds()).toEqual(['task-70'])
  })

  it('acts on Enter at the family’s end of Linked tasks as the create row does, and Search all your projects stays', async () => {
    await load()
    await show({ kind: 'link' })
    await typeInto('mast')
    await rest()
    await reads[1].answer(
      batch([row(5, { title: 'Build the mast' })], null, { all_projects: 'all-1' }),
    )
    expect(document.querySelector('[data-picker-all]')).not.toBeNull()
    await enter()
    expect(picks).toHaveBeenCalledTimes(1)
    expect(picks.mock.calls[0]?.[0]).toMatchObject({ uuid: 'task-5' })
    // the button still goes on, and Enter read nothing more
    expect(document.querySelector('[data-picker-all]')).not.toBeNull()
    expect(reads).toHaveLength(2)
    // with none in the project, Enter creates, as the row beside the button does
    await typeInto('fresh wire')
    await rest()
    await reads[2].answer(batch([], null, { all_projects: 'all-2' }))
    expect(text()).toContain('No matching tasks in this project.')
    expect(document.querySelector('[data-picker-create]')).not.toBeNull()
    await enter()
    expect(created).toHaveBeenCalledWith('fresh wire', expect.any(Function))
  })

  it('claims no end and creates nothing on Enter while the current relations are not whole', async () => {
    await load()
    await show({ note: 'Loading the current subtasks…' })
    await reads[0].answer(batch([]))
    expect(text()).not.toContain('No eligible tasks.')
    await typeInto('mount the board')
    await rest()
    await reads[1].answer(batch([]))
    // the note says why, in place of a claim that nothing matches
    expect(text()).toContain('Loading the current subtasks…')
    expect(text()).not.toContain('No matching tasks.')
    expect(picker()?.dataset.pickerEnd).toBeUndefined()
    await enter()
    expect(created).not.toHaveBeenCalled()
    // the same at the family's end of Linked tasks
    await hide()
    await load()
    await show({ kind: 'link', note: 'Some current linked tasks could not be loaded.' })
    await typeInto('wire')
    await rest()
    await reads[1].answer(batch([], null, { all_projects: 'all-1' }))
    expect(text()).not.toContain('No matching tasks in this project.')
    await enter()
    expect(created).not.toHaveBeenCalled()
    // a typed task ID still picks the task the server found by its number
    await typeInto('QN-45')
    await rest()
    await reads[2].answer(batch([row(45, { exact: true })], 'more'))
    await enter()
    expect(picks.mock.calls[0]?.[0]).toMatchObject({ uuid: 'task-45' })
    // once whole, the list ends
    await show({ kind: 'link', note: null })
    expect(picker()?.dataset.pickerEnd).toBeUndefined()
    await typeInto('wire')
    await rest()
    await reads[3].answer(batch([]))
    expect(picker()?.dataset.pickerEnd).toBe('')
    expect(text()).toContain('No matching tasks.')
  })

  it('shows the current rows checked and takes no press while their removal waits', async () => {
    await load()
    await show({
      kind: 'link',
      current: [{ ...relation(45, 'Mount the board'), type: 'blocks' }],
      note: 'Some current linked tasks could not be loaded.',
      locked: true,
    })
    await reads[0].answer(batch([row(46)]))
    expect(rowIds()).toEqual(['task-45', 'task-46'])
    const locked = rowOf('task-45') as HTMLButtonElement | null
    expect(locked?.getAttribute('aria-pressed')).toBe('true')
    expect(locked?.disabled).toBe(true)
    await click(locked)
    expect(picks).not.toHaveBeenCalled()
    // a candidate still takes its pick
    await click(rowOf('task-46'))
    expect(picks.mock.calls[0]?.[0]).toMatchObject({ uuid: 'task-46' })
  })

  it('keeps a current row the person took off, unchecked, so it can be chosen again', async () => {
    await load()
    const kid = { ...relation(45, 'Mount the board'), row: row(45, { title: 'Mount the board' }) }
    await show({ current: [kid] })
    await reads[0].answer(batch([]))
    await typeInto('mount')
    await rest()
    await reads[1].answer(batch([]))
    expect(rowIds()).toEqual(['task-45'])
    await click(rowOf('task-45'))
    expect(picks.mock.calls[0]?.slice(1, 3)).toEqual([
      false,
      { on: true, busy: false, parent: TASK.uuid },
    ])
    // the window's list drops it at once, as its paint does
    await show({ current: [] })
    expect(rowIds()).toEqual(['task-45'])
    expect(rowOf('task-45')?.getAttribute('aria-pressed')).toBe('false')
    expect(rowOf('task-45')?.dataset.pickerCurrent).toBeUndefined()
    // a row is on screen, so no claim that nothing matches
    expect(text()).not.toContain('No matching tasks.')
    // pressed again, it goes back with the row it showed and no parent
    await click(rowOf('task-45'))
    expect(picks.mock.calls[1]?.[0]).toMatchObject({ uuid: 'task-45', candidate: kid.row })
    expect(picks.mock.calls[1]?.slice(1, 3)).toEqual([
      true,
      { on: false, busy: false, parent: null },
    ])
    expect(rowOf('task-45')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('takes no parent for a row taken off from a batch read before it was current, and one from a batch read since', async () => {
    await load()
    // the batch serves QN-45 under another parent, QN-9
    await show()
    await reads[0].answer(batch([row(45, { parent_id: 'task-9' })]))
    await click(rowOf('task-45'))
    expect(picks.mock.calls[0]?.slice(1, 3)).toEqual([
      true,
      { on: false, busy: false, parent: 'task-9' },
    ])
    // the window lists it, and the person takes it off again
    await show({ current: [relation(45)] })
    await click(rowOf('task-45'))
    expect(picks.mock.calls[1]?.slice(1, 3)).toEqual([
      false,
      { on: true, busy: false, parent: TASK.uuid },
    ])
    await show({ current: [] })
    expect(rowOf('task-45')?.getAttribute('aria-pressed')).toBe('false')
    // the batch's row predates the first pick, so the next press sends the
    // parent the person's removal left, none, rather than QN-9
    await click(rowOf('task-45'))
    expect(picks.mock.calls[2]?.slice(1, 3)).toEqual([
      true,
      { on: false, busy: false, parent: null },
    ])
    // someone else moves it under QN-7, and the window's list drops it
    await show({ current: [relation(45)] })
    await show({ current: [] })
    // a batch read since shows that parent, which the next press sends
    await typeInto('task 45')
    await rest()
    await reads[1].answer(batch([row(45, { parent_id: 'task-7' })]))
    expect(rowOf('task-45')?.getAttribute('aria-pressed')).toBe('false')
    await click(rowOf('task-45'))
    expect(picks.mock.calls[3]?.slice(1, 3)).toEqual([
      true,
      { on: false, busy: false, parent: 'task-7' },
    ])
  })

  it('keeps a current row checked and locked once the person can no longer change it, and lists one they never could not at all', async () => {
    await load()
    const kid = relation(45, 'Mount the board')
    await show({ current: [kid, { ...relation(47, 'Seal the case'), locked: true }] })
    await reads[0].answer(batch([row(47, { title: 'Seal the case' })]))
    // QN-47 is a subtask the person cannot change, so the picker lists it
    // from no source, neither as current nor as a task to pick
    expect(rowIds()).toEqual(['task-45'])
    expect((rowOf('task-45') as HTMLButtonElement | null)?.disabled).toBe(false)
    // their access to QN-45 drops while the picker is open; it is still a
    // subtask, so it stays checked, and takes no press
    await show({ current: [{ ...kid, locked: true }] })
    const locked = rowOf('task-45') as HTMLButtonElement | null
    expect(locked?.dataset.pickerCurrent).toBe('')
    expect(locked?.getAttribute('aria-pressed')).toBe('true')
    expect(locked?.disabled).toBe(true)
    await click(locked)
    expect(picks).not.toHaveBeenCalled()
    // someone else takes it off meanwhile, so it shows unchecked, and it
    // still takes no press, which the server would refuse
    await show({ current: [] })
    const gone = rowOf('task-45') as HTMLButtonElement | null
    expect(gone?.dataset.pickerCurrent).toBeUndefined()
    expect(gone?.getAttribute('aria-pressed')).toBe('false')
    expect(gone?.disabled).toBe(true)
    await click(gone)
    expect(picks).not.toHaveBeenCalled()
    // a batch read since offers it, which the server does only for a task
    // the person may pick, so it takes a press again
    await typeInto('mount')
    await rest()
    await reads[1].answer(batch([row(45, { title: 'Mount the board' })]))
    expect((rowOf('task-45') as HTMLButtonElement | null)?.disabled).toBe(false)
    // their access comes back, and it takes a press again
    await show({ current: [kid] })
    expect((rowOf('task-45') as HTMLButtonElement | null)?.disabled).toBe(false)
    // it leaves the window's list, a removal, so it shows as one to pick
    await show({ current: [] })
    expect(rowOf('task-45')?.dataset.pickerCurrent).toBeUndefined()
    expect(rowOf('task-45')?.getAttribute('aria-pressed')).toBe('false')
    expect((rowOf('task-45') as HTMLButtonElement | null)?.disabled).toBe(false)
  })

  it('reads the list again from its start once the task moves to another project', async () => {
    await load()
    await show({ kind: 'link' })
    await reads[0].answer(batch([row(1)], 'cursor-1'))
    expect(rowIds()).toEqual(['task-1'])
    // the server refuses a cursor read before the move, so the list starts
    // again rather than asking with it
    await show({ kind: 'link', task: { ...TASK, project: 'bench' } })
    expect(reads).toHaveLength(2)
    expect(reads[1].args).toEqual({ org_id: TASK.org, issue_id: TASK.uuid, kind: 'link' })
    expect(state()).toBe('loading')
    await reads[1].answer(batch([row(2)]))
    expect(rowIds()).toEqual(['task-2'])
  })

  it('shows the search limit’s sentence and reads nothing for a longer text, and the create rules', async () => {
    await load()
    await show()
    await reads[0].answer(batch([row(1, { title: 'Order parts' })]))
    await typeInto('x'.repeat(LIMITS.search.max + 1))
    await rest()
    expect(reads).toHaveLength(1)
    expect(text()).toContain(limitSentence(LIMITS.search))
    expect(rowIds()).toEqual([])
    // a title may be longer than a search
    expect(document.querySelector('[data-picker-create]')).not.toBeNull()
    await typeInto('x'.repeat(LIMITS.title.max + 1))
    expect(document.querySelector('[data-picker-refusal]')?.textContent).toBe(
      limitSentence(LIMITS.title),
    )
    // a row of the current text with exactly that title hides the create row
    await typeInto('order parts')
    await rest()
    await reads[1].answer(batch([row(1, { title: 'Order parts' })]))
    expect(document.querySelector('[data-picker-create]')).toBeNull()
    await typeInto('order')
    await rest()
    await reads[2].answer(batch([row(1, { title: 'Order parts' })]))
    expect(document.querySelector('[data-picker-create]')).not.toBeNull()
  })

  it('lists the window’s current relations first, once each, matched by the text', async () => {
    await load()
    await show({
      current: [relation(45, 'Mount the board')],
      note: 'Loading the current subtasks…',
    })
    await reads[0].answer(batch([row(45), row(46)]))
    expect(rowIds()).toEqual(['task-45', 'task-46'])
    expect(rowOf('task-45')?.dataset.pickerCurrent).toBe('')
    expect(rowOf('task-45')?.getAttribute('aria-pressed')).toBe('true')
    expect(rowOf('task-46')?.getAttribute('aria-pressed')).toBe('false')
    expect(text()).toContain('Loading the current subtasks…')
    await typeInto('order')
    expect(rowIds()).toEqual([])
    await typeInto('board')
    expect(rowIds()).toEqual(['task-45'])
  })

  it('toggles a pick at once, busy until its write answers, back on a refusal, and sends what the row now shows', async () => {
    await load()
    let settle: (ok: boolean) => void = () => {}
    await show({ toggle: () => new Promise<boolean>((resolve) => (settle = resolve)) })
    await reads[0].answer(batch([row(46, { parent_id: 'old' })]))
    await click(rowOf('task-46'))
    expect(rowOf('task-46')?.getAttribute('aria-pressed')).toBe('true')
    expect(rowOf('task-46')?.dataset.pickerBusy).toBe('')
    // a second press while busy sends nothing
    await click(rowOf('task-46'))
    expect(picks).toHaveBeenCalledTimes(1)
    await act(async () => settle(false))
    expect(rowOf('task-46')?.getAttribute('aria-pressed')).toBe('false')
    expect(rowOf('task-46')?.dataset.pickerBusy).toBeUndefined()
    await click(rowOf('task-46'))
    await act(async () => settle(true))
    expect(rowOf('task-46')?.getAttribute('aria-pressed')).toBe('true')
    // the next press takes it off with the open task as the parent it shows
    await click(rowOf('task-46'))
    expect(picks.mock.calls.at(-1)?.slice(1, 3)).toEqual([
      false,
      { on: true, busy: false, parent: TASK.uuid, link: null },
    ])
  })

  it('shows a relation someone else changed since a pick, so the next press sends what is there now', async () => {
    await load()
    const relationOf = (type: string) => ({ ...relation(46, 'Wire it'), type })
    await show({ kind: 'link', links: true })
    await reads[0].answer(batch([row(46, { title: 'Wire it' })]))
    await click(rowOf('task-46'))
    expect(picks.mock.calls[0]?.slice(1, 3)).toEqual([true, { on: false, busy: false, link: null }])
    expect(rowOf('task-46')?.getAttribute('aria-pressed')).toBe('true')
    // the window's list shows the new link, and then someone else makes it
    // relate, so a removal names that kind
    await show({ kind: 'link', links: true, current: [relationOf('blocks')] })
    await show({ kind: 'link', links: true, current: [relationOf('relates')] })
    expect(rowOf('task-46')?.getAttribute('aria-pressed')).toBe('true')
    // then they take it off, so it shows as not linked, and a press links
    // it again rather than removing a link that is gone
    await show({ kind: 'link', links: true, current: [] })
    expect(rowOf('task-46')?.getAttribute('aria-pressed')).toBe('false')
    await click(rowOf('task-46'))
    expect(picks.mock.calls[1]?.slice(1, 3)).toEqual([true, { on: false, busy: false, link: null }])
    // a pick whose write is on its way keeps showing, whatever the list says
    let settle: (ok: boolean) => void = () => {}
    const toggle = () => new Promise<boolean>((resolve) => (settle = resolve))
    await show({ kind: 'link', links: true, current: [relationOf('blocks')], toggle })
    await click(rowOf('task-46'))
    expect(picks.mock.calls[2]?.slice(1, 3)).toEqual([
      false,
      { on: true, busy: false, link: 'blocks' },
    ])
    await show({ kind: 'link', links: true, current: [relationOf('relates')], toggle })
    expect(rowOf('task-46')?.getAttribute('aria-pressed')).toBe('false')
    expect(rowOf('task-46')?.dataset.pickerBusy).toBe('')
    // the store refuses the removal over the kind the person saw, and the
    // row then shows the list's link, which the next press names
    await act(async () => settle(false))
    expect(rowOf('task-46')?.getAttribute('aria-pressed')).toBe('true')
    expect(rowOf('task-46')?.dataset.pickerBusy).toBeUndefined()
    await click(rowOf('task-46'))
    expect(picks.mock.calls[3]?.slice(1, 3)).toEqual([
      false,
      { on: true, busy: false, link: 'relates' },
    ])
  })

  it('drops an answer once the picker closed', async () => {
    await load()
    await show()
    await hide()
    await show()
    expect(reads).toHaveLength(2)
    await reads[0].answer(batch([row(1)]))
    expect(rowIds()).toEqual([])
    expect(state()).toBe('loading')
  })

  it('says each answer that lists nothing in its own sentence, with no create row beside a block', async () => {
    const cases: [RelationKind, unknown, string, string][] = [
      ['subtask', { state: 'unavailable' }, 'unavailable', 'Qivo cannot list tasks for this task.'],
      [
        'subtask',
        { state: 'unavailable', reason: 'access_unchecked', message: 'qivo could not check this' },
        'unavailable',
        'Qivo could not check this.',
      ],
      ['parent', { state: 'refused', message: 'no write access' }, 'refused', 'No write access.'],
      [
        'link',
        { state: 'over_budget' },
        'over_budget',
        "Qivo could not list tasks here within the picker's limits.",
      ],
      [
        'subtask',
        batch([], null, { blocked: 'full' }),
        'ready',
        subtaskBlock({ id: '', org: '', project: '', children: Array(100).fill('x') }) ?? '',
      ],
      [
        'subtask',
        batch([], null, { blocked: 'is_subtask' }),
        'ready',
        'A subtask cannot have subtasks',
      ],
      [
        'parent',
        batch([], null, { blocked: 'has_subtasks' }),
        'ready',
        parentBlock({ id: '', org: '', project: '', isGroup: true }) ?? '',
      ],
      [
        'link',
        batch([], null, { blocked: 'full' }),
        'ready',
        linkBlock(Array(LIMITS.links.max)) ?? '',
      ],
    ]
    for (const [kind, answer, mark, sentence] of cases) {
      await load()
      await show({ kind })
      await typeInto('new task')
      await rest()
      await reads[1].answer(answer)
      expect(state(), sentence).toBe(mark)
      expect(text(), sentence).toContain(sentence)
      expect(document.querySelector('[data-picker-create]'), sentence).toBeNull()
      await hide()
    }
    // a search the server refuses says the server's sentence
    await load()
    await show()
    await typeInto('stale')
    await rest()
    await reads[1].refuse('bad_request', 'This list changed. Search again to go on.')
    expect(state()).toBe('refused')
    expect(text()).toContain('This list changed. Search again to go on.')
  })

  it('fits a phone: the popup takes the width less its gutters', async () => {
    await load()
    vi.stubGlobal('innerWidth', 320)
    await show()
    const surface = picker()?.closest<HTMLElement>('[data-floating-surface]')
    expect(surface?.style.width).toBe('296px')
  })
})

describe('the relation picker over a heading that moves', () => {
  const linked = [1, 2, 3].map((n) => ({ ...relation(n), type: 'relates' }))
  const far = { ...relation(4), type: 'relates' }
  /** Opens the picker of `kind` under its heading, with the window's list
      `current` and its batch answered, and returns the heading's pane, how
      the window shows its next list, how the server answers the `n`th
      pick's write, which waits until then, and how the store says that it
      refused that write, which it does before it takes the paint back. */
  async function openOver(
    current = linked,
    kind: RelationKind = 'link',
    onCreate?: Options['onCreate'],
  ) {
    await load()
    const { pane, head } = heading()
    const writes: ((ok: boolean) => void)[] = []
    const toggle = () => new Promise<boolean>((resolve) => writes.push(resolve))
    const deliver = (rows: typeof linked) =>
      show({ kind, links: kind === 'link', current: rows, opener: head, toggle, onCreate })
    await deliver(current)
    await reads[0].answer(batch([row(4)]))
    const answer = (n: number, ok: boolean) => act(async () => writes[n]?.(ok))
    const refuse = (n: number) =>
      act(async () => {
        const refused = picks.mock.calls[n]?.[3]
        if (typeof refused === 'function') refused()
      })
    return { pane, deliver, answer, refuse }
  }

  it('moves with its heading and stays open after its own pick moved the heading', async () => {
    const { pane, deliver } = await openOver()
    expect(popTop()).toBe('110px')
    await click(rowOf('task-2'))
    // the window's next delivery drops the link, a row above the heading
    await deliver([linked[0], linked[2]])
    await scroll(pane)
    expect(done).not.toHaveBeenCalled()
    expect(popTop()).toBe('70px')
    // a scroll that moves the heading from there still closes it
    moved = 30
    await scroll(pane)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('stays above its heading, where it opens from there, after its own pick moved the heading', async () => {
    // the picker lays out 300 high, more than the room below the heading
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300)
    await load()
    const { pane, head } = heading(600)
    const deliver = (rows: typeof linked) =>
      show({
        kind: 'link',
        links: true,
        current: rows,
        opener: head,
        anchorY: 744,
        toggle: () => new Promise<boolean>(() => {}),
      })
    await deliver(linked)
    await reads[0].answer(batch([row(4)]))
    // 6 px above the heading's top edge at 720, as far as it would stand
    // below the bottom edge
    expect(popTop()).toBe('414px')
    await click(rowOf('task-2'))
    await deliver([linked[0], linked[2]])
    await scroll(pane)
    expect(done).not.toHaveBeenCalled()
    // 6 px above the heading's top edge, now at 680
    expect(popTop()).toBe('374px')
  })

  it('closes when someone else’s change moves its heading', async () => {
    const { pane, deliver } = await openOver()
    await deliver([linked[0], linked[2]])
    await scroll(pane)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('closes when its own pick arrives together with someone else’s change', async () => {
    const { pane, deliver } = await openOver()
    await click(rowOf('task-2'))
    await deliver([linked[2]])
    await scroll(pane)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('still counts a move of its heading from before its own pick', async () => {
    const { pane, deliver } = await openOver()
    // someone else's change moved the heading, with no scroll yet
    moved = 30
    await click(rowOf('task-2'))
    await deliver([linked[0], linked[2]])
    await scroll(pane)
    expect(done).toHaveBeenCalledTimes(1)
  })

  it('moves with its heading after its own pick that the server accepted before the window showed it', async () => {
    const { pane, deliver, answer } = await openOver()
    await click(rowOf('task-2'))
    // the answer comes first, and the links answer that drops the link later
    await answer(0, true)
    await deliver([linked[0], linked[2]])
    await scroll(pane)
    expect(done).not.toHaveBeenCalled()
    expect(popTop()).toBe('70px')
  })

  it('moves back with its heading when the server refuses its own pick that showed', async () => {
    const { pane, deliver, refuse } = await openOver([], 'subtask')
    await click(rowOf('task-4'))
    // the window paints the new subtask at once, a row above the heading
    await deliver([far])
    expect(popTop()).toBe('150px')
    // the store says the server refused it, then takes the paint back
    await refuse(0)
    await deliver([])
    await scroll(pane)
    expect(done).not.toHaveBeenCalled()
    expect(popTop()).toBe('110px')
  })

  it('closes when someone else takes back its own pick while its write is on its way', async () => {
    const { pane, deliver } = await openOver([], 'subtask')
    await click(rowOf('task-4'))
    await deliver([far])
    // the store says nothing was refused, so this is someone else's change
    await deliver([])
    await scroll(pane)
    expect(done).toHaveBeenCalledTimes(1)
  })

  /** Creates a task titled `title` in the open picker with Enter. */
  async function createWithEnter(title: string) {
    await typeInto(title)
    await rest()
    await reads[1].answer(batch([]))
    await enter()
    expect(input().value).toBe('')
  }

  it('moves with its heading and stays open after its own create moved the heading', async () => {
    const { pane, deliver } = await openOver([], 'subtask', () => 'task-9')
    await createWithEnter('Mount the probe')
    // the window shows the new subtask at once, a row above the heading
    await deliver([{ ...relation(9), type: 'relates' }])
    await scroll(pane)
    expect(done).not.toHaveBeenCalled()
    expect(popTop()).toBe('150px')
  })

  it('moves back with its heading when the server refuses its own create that showed', async () => {
    let refuse: (id: string) => void = () => {}
    const { pane, deliver } = await openOver([], 'subtask', (_title, refused) => {
      refuse = refused
      return 'task-9'
    })
    await createWithEnter('Mount the probe')
    await deliver([{ ...relation(9), type: 'relates' }])
    expect(popTop()).toBe('150px')
    // the store hears the refusal, then the window takes the new subtask back
    await act(async () => refuse('task-9'))
    await deliver([])
    await scroll(pane)
    expect(done).not.toHaveBeenCalled()
    expect(popTop()).toBe('110px')
  })

  it('takes no later change for its own pick the server refused', async () => {
    const { pane, deliver, refuse } = await openOver([])
    await click(rowOf('task-4'))
    expect(picks).toHaveBeenCalledTimes(1)
    await refuse(0)
    // someone else links the same task
    await deliver([far])
    await scroll(pane)
    expect(done).toHaveBeenCalledTimes(1)
  })
})
