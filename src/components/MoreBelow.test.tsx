// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MoreBelow } from './MoreBelow'

/* MoreBelow at the end of a scroller, with IntersectionObserver, which
   jsdom lacks, standing in for the browser's layout: the test reports
   whether the end shows in the scroller. */

type Seen = {
  root: Element | null | undefined
  targets: Element[]
  report: (inView: boolean) => void
  disconnected: boolean
}
let observers: Seen[]
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  observers = []
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      seen: Seen
      constructor(
        receive: (entries: { isIntersecting: boolean }[]) => void,
        options?: IntersectionObserverInit,
      ) {
        this.seen = {
          root: options?.root as Element | null | undefined,
          targets: [],
          report: (inView) => receive([{ isIntersecting: inView }]),
          disconnected: false,
        }
        observers.push(this.seen)
      }
      observe(target: Element) {
        this.seen.targets.push(target)
      }
      disconnect() {
        this.seen.disconnected = true
      }
    },
  )
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  container.remove()
  vi.unstubAllGlobals()
})

it('marks its scroller while its end lies below the scroller’s edge, and leaves no mark once gone', async () => {
  await act(async () =>
    root.render(
      <div data-scroller="">
        <p>Row</p>
        <MoreBelow />
      </div>,
    ),
  )
  const scroller = container.querySelector('[data-scroller]') as HTMLElement
  expect(observers).toHaveLength(1)
  const [seen] = observers
  // watched against the scroller, not the window, from the scroller's end
  expect(seen.root).toBe(scroller)
  expect(seen.targets).toEqual([scroller.lastElementChild])
  act(() => seen.report(false))
  expect(scroller.hasAttribute('data-more-below')).toBe(true)
  act(() => seen.report(true))
  expect(scroller.hasAttribute('data-more-below')).toBe(false)
  act(() => seen.report(false))
  await act(async () =>
    root.render(
      <div data-scroller="">
        <p>Row</p>
      </div>,
    ),
  )
  expect(scroller.hasAttribute('data-more-below')).toBe(false)
  expect(seen.disconnected).toBe(true)
  await act(async () => root.unmount())
})
