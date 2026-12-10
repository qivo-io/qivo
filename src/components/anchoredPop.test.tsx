// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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
// where the opener stands; jsdom lays nothing out, so the test moves it
let openerTop = 100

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
  pane.append(opener)
  page.append(pane, otherPane)
  document.body.append(page)
  openerTop = 100
  opener.getBoundingClientRect = () => new DOMRect(40, openerTop, 120, 28)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  page.remove()
  vi.unstubAllGlobals()
})

const open = async (from: Element | null) => {
  const onClose = vi.fn()
  await act(async () =>
    root.render(
      <AnchoredPop x={100} y={124} opener={from} onClose={onClose}>
        <span data-pop />
      </AnchoredPop>,
    ),
  )
  return onClose
}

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
