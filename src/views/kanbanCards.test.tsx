// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Snapshot } from '../store/plannerFixture.setup'
import { BOARD_TEST_TIMEOUT, loadBoard, taskRow } from './boardFixture.setup'

/* Board cards mount no Radix tooltip or popover roots until someone uses
   them, and a card that goes live renders the same DOM. The mock counts
   the roots mounted at any moment. */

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
const roots = vi.hoisted(() => ({ tooltip: 0, popover: 0 }))
vi.mock('radix-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('radix-ui')>()
  const React = await import('react')
  /** `Root`, counted in `roots[kind]` while it is mounted. */
  const counted = <P extends object>(Root: React.ComponentType<P>, kind: keyof typeof roots) =>
    function Counted(props: P) {
      React.useEffect(() => {
        roots[kind]++
        return () => {
          roots[kind]--
        }
      }, [])
      return React.createElement(Root, props)
    }
  return {
    ...actual,
    Tooltip: { ...actual.Tooltip, Root: counted(actual.Tooltip.Root, 'tooltip') },
    Popover: { ...actual.Popover, Root: counted(actual.Popover.Root, 'popover') },
  }
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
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
  // cmdk scrolls its chosen row into view
  Element.prototype.scrollIntoView = () => {}
  window.showToast = vi.fn()
  roots.tooltip = 0
  roots.popover = 0
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  delete document.documentElement.dataset.focusModality
  vi.unstubAllGlobals()
})

/** A pointer event of `type` from a `pointerType` pointer with no button held. */
function pointer(type: string, pointerType = 'mouse') {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'pointerType', { value: pointerType })
  return event
}

const cards = () => [...document.querySelectorAll<HTMLElement>('.board-card')]
/** Every card's markup, without the live mark and with React's ids made equal. */
const markup = () =>
  cards().map((card) =>
    card.outerHTML.replace(/ data-card-live=""/g, '').replace(/«[^»]*»|_r_[0-9a-z]+_/g, 'ID'),
  )
const focusKeys = () =>
  cards().map((card) =>
    [...card.querySelectorAll<HTMLElement>('[data-focus-key]')].map((el) => el.dataset.focusKey),
  )

/** Twenty writable tasks in To Do. */
const twenty = (snap: Snapshot) => {
  for (let n = 0; n < 20; n++) snap.issues.push(taskRow(snap, `t${n}`, 'todo', n + 1))
}

describe('static Board cards', { timeout: BOARD_TEST_TIMEOUT }, () => {
  it('mount no tooltip or popover roots until a mouse points at one', async () => {
    // the Board's own controls, and one card: a card adds none, so twenty add none
    const chrome = await loadBoard(network, (snap) => {
      snap.issues.push(taskRow(snap, 'lone', 'done', 1))
    })
    await chrome.render(root)
    const own = { ...roots }
    await act(async () => root.unmount())
    root = createRoot(container)
    const board = await loadBoard(network, twenty)
    await board.render(root)
    expect(cards()).toHaveLength(20)
    expect(roots).toEqual(own)
    await act(async () => {
      cards()[3].querySelector('[data-focus-key="title"]')?.dispatchEvent(pointer('pointermove'))
    })
    // the priority, the place, the owner button and its portrait; the picker
    expect(roots).toEqual({ tooltip: own.tooltip + 4, popover: own.popover + 1 })
    expect(cards()[3].hasAttribute('data-card-live')).toBe(true)
    expect(cards().filter((card) => card.hasAttribute('data-card-live'))).toHaveLength(1)
  })

  it('give only a title long enough to be clamped a tooltip with its whole text', async () => {
    const long = `Investigate ${'intermittent pairing failures '.repeat(8)}`.trim()
    const board = await loadBoard(network, (snap) => {
      snap.issues.push({ ...taskRow(snap, 'short', 'todo', 1) })
      snap.issues.push({ ...taskRow(snap, 'long', 'todo', 2), title: long })
    })
    await board.render(root)
    const titles = [
      ...container.querySelectorAll<HTMLElement>('[data-focus-key="title"] .line-clamp-4'),
    ]
    // only the long title is a tooltip trigger
    expect(titles.map((el) => [el.textContent, el.hasAttribute('data-tooltip-trigger')])).toEqual([
      ['Task short', false],
      [long, true],
    ])
    // the button carries the title for keyboard users, so the text takes no tab stop
    expect(titles[1].getAttribute('tabindex')).toBe('-1')
  })

  it('stay static under a touch', async () => {
    const board = await loadBoard(network, twenty)
    await board.render(root)
    const before = { ...roots }
    await act(async () => {
      cards()[0].dispatchEvent(pointer('pointerover', 'touch'))
      cards()[0].dispatchEvent(pointer('pointermove', 'touch'))
    })
    expect(cards()[0].hasAttribute('data-card-live')).toBe(false)
    expect(roots).toEqual(before)
  })

  it('show the whole subtask title on hover when a narrower column cuts it off', async () => {
    const title = 'Implement automated deployment progress summaries'
    const board = await loadBoard(network, (snap) => {
      snap.issues.push(taskRow(snap, 'parent', 'todo', 1), {
        ...taskRow(snap, 'child', 'todo', 2),
        parent_id: 'parent',
        title,
      })
    })
    await board.render(root)
    const text = () => container.querySelector<HTMLElement>('[data-child-row] .line-clamp-4')!
    await act(async () => {
      text().dispatchEvent(pointer('pointerover'))
    })
    const span = text()
    // At fractional zoom the browser can round the two heights differently.
    let fullHeight = 77
    Object.defineProperties(span, {
      clientHeight: { value: 76 },
      scrollHeight: { get: () => fullHeight },
    })
    const hover = () =>
      act(async () => {
        span.dispatchEvent(pointer('pointermove'))
        await vi.advanceTimersByTimeAsync(400)
      })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await hover()
      expect(document.querySelector('[role="tooltip"]')).toBeNull()
      await act(async () => {
        span.dispatchEvent(pointer('pointerout'))
      })
      fullHeight = 94
      await hover()
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(title)
    } finally {
      vi.useRealTimers()
    }
  })

  it('omit the tooltip when focus returns to a fully visible title', async () => {
    const title = 'Review release notes'
    const board = await loadBoard(network, (snap) => {
      snap.issues.push({ ...taskRow(snap, 'review', 'todo', 1), title })
    })
    await board.render(root)
    const text = () => container.querySelector<HTMLElement>('.board-card .line-clamp-4')!
    await act(async () => {
      text().dispatchEvent(pointer('pointerover'))
    })
    await act(async () => text().focus())
    expect(document.activeElement?.textContent).toBe(title)
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
  })

  it('keep keyboard focus on the same title node when a card goes live', async () => {
    const board = await loadBoard(network, twenty)
    await board.render(root)
    const title = cards()[5].querySelector<HTMLElement>('[data-focus-key="title"]')
    await act(async () => title?.focus())
    expect(cards()[5].hasAttribute('data-card-live')).toBe(true)
    expect(document.activeElement).toBe(title)
    expect(title?.isConnected).toBe(true)
  })

  it('put keyboard focus back on the owner button the switch remounted', async () => {
    const board = await loadBoard(network, twenty)
    await board.render(root)
    const owner = cards()[2].querySelector<HTMLElement>('[data-focus-key="owner"]')
    await act(async () => owner?.focus())
    const live = cards()[2].querySelector<HTMLElement>('[data-focus-key="owner"]')
    expect(cards()[2].hasAttribute('data-card-live')).toBe(true)
    expect(document.activeElement).toBe(live)
  })

  it('open the owner picker on one press of a static owner button', async () => {
    const board = await loadBoard(network, twenty)
    await board.render(root)
    // a tap: focus from a pointer does not make the card live by itself
    document.documentElement.dataset.focusModality = 'pointer'
    const owner = cards()[7].querySelector<HTMLElement>('[data-focus-key="owner"]')
    expect(owner?.getAttribute('aria-expanded')).toBe('false')
    await act(async () => owner?.click())
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.contains(document.activeElement)).toBe(true)
    expect(
      cards()[7].querySelector('[data-focus-key="owner"]')?.getAttribute('aria-expanded'),
    ).toBe('true')
  })

  it('keep the control a press lands on when it comes right after the pointer', async () => {
    const board = await loadBoard(network, twenty)
    await board.render(root)
    // the mouse arrives and React gets to the update in its own time, as on
    // a busy page: the control under the mouse when the press lands must be
    // the one the click reaches, not a static one the live card replaces
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
    cards()[6].querySelector('[data-focus-key="owner"]')?.dispatchEvent(pointer('pointerover'))
    const pressed = cards()[6].querySelector<HTMLElement>('[data-focus-key="owner"]')
    await new Promise((resolve) => setTimeout(resolve, 50))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    expect(cards()[6].hasAttribute('data-card-live')).toBe(true)
    expect(pressed?.isConnected).toBe(true)
    // so is keyboard focus that lands on it
    await act(async () => pressed?.focus())
    expect(document.activeElement).toBe(pressed)
    await act(async () => pressed?.click())
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('open the owner picker when keyboard focus and a press both land before the card renders live', async () => {
    const board = await loadBoard(network, twenty)
    await board.render(root)
    const owner = cards()[3].querySelector<HTMLElement>('[data-focus-key="owner"]')
    // two ways in, in one task: the second joins the switch the first began
    await act(async () => {
      owner?.focus()
      owner?.click()
    })
    expect(cards()[3].hasAttribute('data-card-live')).toBe(true)
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.contains(document.activeElement)).toBe(true)
  })

  it('render the same markup and tab stops static and live, for every card shape', async () => {
    const shapes = (readOnly: boolean) => async () => {
      const board = await loadBoard(network, (snap) => {
        const { TODAY_WEEK, weekToISO } = dates
        snap.projects[0].track_delay = true
        const add = (id: string, change: Partial<Snapshot['issues'][number]> = {}) =>
          snap.issues.push({ ...taskRow(snap, id, 'todo', snap.issues.length + 1), ...change })
        add('plain')
        add('unassigned', { assignee_id: undefined })
        add('paused', { paused: true })
        add('due', { due_date: '2026-01-05' })
        add('long', { title: 'A long title '.repeat(8) })
        add('late', {
          start_week: weekToISO(TODAY_WEEK),
          end_week: weekToISO(TODAY_WEEK),
          due_date: weekToISO(TODAY_WEEK),
          remaining_hours: 400,
          remaining_set_at: new Date().toISOString(),
        })
        add('parent', { due_date: '2026-12-01' })
        add('child-a', { parent_id: 'parent' })
        add('child-b', { parent_id: 'parent', paused: true })
      })
      if (readOnly) vi.spyOn(board.P, 'canWrite').mockReturnValue(false)
      await board.render(root)
      const html = document.body.innerHTML
      // every shape is on the Board
      for (const shape of ['data-paused', 'data-focus-key="due"', 'data-parent-heading'])
        expect(html).toContain(shape)
      expect(html).toContain('Unassigned')
      expect(document.querySelector('[data-delay="late"]')?.textContent).toBe('Late')
      expect(document.querySelectorAll('[data-focus-key="owner"]').length > 0).toBe(!readOnly)
      const staticMarkup = markup()
      const staticKeys = focusKeys()
      await act(async () => {
        for (const card of cards()) card.dispatchEvent(pointer('pointerover'))
      })
      expect(cards().every((card) => card.hasAttribute('data-card-live'))).toBe(true)
      expect(markup()).toEqual(staticMarkup)
      expect(focusKeys()).toEqual(staticKeys)
    }
    const dates = await import('../lib/dates')
    await shapes(false)()
    await act(async () => root.unmount())
    root = createRoot(container)
    await shapes(true)()
  })

  it("show Paused while the pointer rests on a paused card's mark", async () => {
    const board = await loadBoard(network, (snap) => {
      snap.issues.push({ ...taskRow(snap, 'paused', 'todo', 1), paused: true })
    })
    await board.render(root)
    const mark = () => cards()[0].querySelector<HTMLElement>('[data-paused]')
    // the first move makes the card live, and the live mark takes the next
    await act(async () => {
      mark()?.dispatchEvent(pointer('pointermove'))
    })
    expect(cards()[0].hasAttribute('data-card-live')).toBe(true)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await act(async () => {
        mark()?.dispatchEvent(pointer('pointermove'))
        // the tooltips' hover delay (ui/tooltip.tsx)
        await vi.advanceTimersByTimeAsync(400)
      })
    } finally {
      vi.useRealTimers()
    }
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Paused')
    // the mark is named Paused, and the tooltip does not say it again
    expect(mark()?.getAttribute('aria-describedby')).toBeNull()
  })
})
