// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { KeptView } from './KeptView'
import { AnchoredPop } from './qivo'

// the pop comes with the store, which would connect
vi.mock('@/lib/convex', () => ({
  convex: { mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() },
}))
vi.mock('@/lib/auth', () => ({ armConvexAuth: vi.fn(), authClient: {}, signOut: vi.fn() }))

let container: HTMLDivElement
let root: Root
let page: HTMLDivElement
let pane: HTMLDivElement
let otherPane: HTMLDivElement
let opener: HTMLButtonElement
let otherOpener: HTMLButtonElement
// where the pane and each opener stand; jsdom lays nothing out, so the test
// moves them
let paneTop = 0
let openerTop = 100
let otherOpenerTop = 300
// whether the kept view the pop opened in shows
let shown = true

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
  page = document.createElement('div')
  pane = document.createElement('div')
  otherPane = document.createElement('div')
  opener = document.createElement('button')
  otherOpener = document.createElement('button')
  pane.append(opener)
  otherPane.append(otherOpener)
  page.append(pane, otherPane)
  document.body.append(page)
  paneTop = 0
  openerTop = 100
  otherOpenerTop = 300
  pane.getBoundingClientRect = () => new DOMRect(0, paneTop, 400, 600)
  opener.getBoundingClientRect = () => new DOMRect(40, paneTop + openerTop, 120, 28)
  otherOpener.getBoundingClientRect = () => new DOMRect(40, otherOpenerTop, 120, 28)
  shown = true
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  page.remove()
  document.body.style.removeProperty('--app-scale')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Renders the pop anchored at `from` below the point `at`, in a kept view
    that shows while `shown`, as the app keeps its main pages. */
const show = (
  from: Element | null,
  onClose: () => void,
  at = { x: 100, y: 124 },
  atPointer = false,
) =>
  act(async () =>
    root.render(
      <KeptView view="inbox" shown={shown} className="view">
        <AnchoredPop x={at.x} y={at.y} opener={from} atPointer={atPointer} onClose={onClose}>
          <span data-pop />
        </AnchoredPop>
      </KeptView>,
    ),
  )

const open = async (from: Element | null) => {
  const onClose = vi.fn()
  await show(from, onClose)
  return onClose
}

/** Lets the kept view's frames and the tasks after them run. */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })

const scroll = (target: Element) =>
  act(async () => {
    target.dispatchEvent(new Event('scroll'))
  })

it('stays open through a scroll that leaves its opener in place, and closes once a scroll moved it', async () => {
  const onClose = await open(opener)
  await scroll(otherPane)
  // the browser keeping what shows in place, in the opener's own pane
  await scroll(pane)
  expect(onClose).not.toHaveBeenCalled()
  openerTop = 60
  await scroll(pane)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('stays open through a scroll of another pane after its opener moved without a scroll', async () => {
  const onClose = await open(opener)
  openerTop = 160
  await scroll(otherPane)
  expect(onClose).not.toHaveBeenCalled()
  await scroll(pane)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('stays open when the pane holding its opener slides and then scrolls with the opener in place within it', async () => {
  const onClose = await open(opener)
  paneTop = -4
  await scroll(pane)
  expect(onClose).not.toHaveBeenCalled()
  openerTop = 40
  await scroll(pane)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('watches the opener it was anchored at anew', async () => {
  const onClose = vi.fn()
  await show(opener, onClose)
  await show(otherOpener, onClose, { x: 100, y: 324 })
  openerTop = 60
  await scroll(pane)
  expect(onClose).not.toHaveBeenCalled()
  otherOpenerTop = 260
  await scroll(otherPane)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('measures its opener from where it was anchored after its view hid and showed again', async () => {
  const onClose = vi.fn()
  await show(opener, onClose)
  shown = false
  await show(opener, onClose)
  await settle()
  expect(document.querySelector('[data-pop]')).toBeNull()
  openerTop = 60
  shown = true
  await show(opener, onClose)
  await settle()
  expect(document.querySelector('[data-pop]')).not.toBeNull()
  await scroll(pane)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('closes on a scroll once its opener left the page', async () => {
  const onClose = await open(opener)
  opener.remove()
  await scroll(otherPane)
  expect(onClose).toHaveBeenCalledTimes(1)
})

it('closes on any scroll outside it without an opener', async () => {
  const onClose = await open(null)
  await scroll(otherPane)
  expect(onClose).toHaveBeenCalledTimes(1)
})

/** Lays every pop out 300 high and gives its box 95 percent of that, as a
    browser does while the pop's opening animation scales it. */
const layOutPops = () => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 300, 285),
  )
}

const popBottom = () => {
  const pop = document.querySelector<HTMLElement>('[data-floating-surface]')
  return Number.parseFloat(pop?.style.top ?? '') + 300
}

it('opens above its opener, as far from it as below, when there is no room below', async () => {
  layOutPops()
  openerTop = 700
  await show(opener, vi.fn(), { x: 100, y: 724 })
  // below, it would stand 6 px under the opener's bottom edge at 728
  expect(popBottom()).toBe(694)
})

it('keeps a scaled menu by its opener and inside the viewport on either side', async () => {
  vi.stubGlobal('innerWidth', 1120)
  vi.stubGlobal('innerHeight', 640)
  document.body.style.setProperty('--app-scale', '0.8')
  layOutPops()
  opener.getBoundingClientRect = () => new DOMRect(1020, openerTop, 80, 24)
  openerTop = 336
  await show(opener, vi.fn(), { x: 1060, y: 360 })
  const menu = document.querySelector<HTMLElement>('[data-floating-surface]')
  expect(menu?.style.left).toBe('1090px')
  expect(menu?.style.top).toBe('460px')
  openerTop = 536
  await show(opener, vi.fn(), { x: 1060, y: 560 })
  expect(popBottom()).toBe(660)
})

it('opens a menu at the pointer above the pointer when there is no room below', async () => {
  layOutPops()
  await show(pane, vi.fn(), { x: 100, y: 590 }, true)
  expect(popBottom()).toBe(580)
})

it('stands where it was placed when its view shows again after its opener moved', async () => {
  layOutPops()
  openerTop = 600
  const onClose = vi.fn()
  await show(opener, onClose, { x: 100, y: 624 })
  expect(popBottom()).toBe(594)
  shown = false
  await show(opener, onClose, { x: 100, y: 624 })
  await settle()
  openerTop = 700
  shown = true
  await show(opener, onClose, { x: 100, y: 624 })
  await settle()
  expect(popBottom()).toBe(594)
})
