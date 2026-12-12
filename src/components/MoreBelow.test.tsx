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

it('brings a control that takes focus whole into view above the scroller’s bottom scroll padding, and leaves one a press focuses', async () => {
  await act(async () =>
    root.render(
      <div data-scroller="">
        {[0, 1, 2, 3, 4].map((i) => (
          <a key={i} href={`#row-${i}`}>
            {i}
          </a>
        ))}
        <MoreBelow />
      </div>,
    ),
  )
  // a layout: the scroller is 100px tall, with 28px of bottom scroll
  // padding, and each control is 32px, one below the other from the
  // scroller's top, moved by its scrollTop
  const scroller = container.querySelector('[data-scroller]') as HTMLElement
  scroller.style.scrollPaddingBottom = '28px'
  const controls = [...scroller.querySelectorAll('a')]
  let top = 0
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value
    },
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === scroller) return new DOMRect(0, 0, 200, 100)
    return new DOMRect(0, controls.indexOf(this as HTMLAnchorElement) * 32 - top, 200, 32)
  })
  // the third shows whole, its bottom 4px above the edge, inside the 28px
  act(() => controls[2].focus())
  expect(top).toBe(24)
  // a press leaves the fourth where it is, below the edge
  act(() => {
    controls[3].dispatchEvent(new Event('pointerdown', { bubbles: true }))
    controls[3].focus()
  })
  expect(top).toBe(24)
  // once the press is over, one above the view comes down to the
  // scroller's top
  await act(() => new Promise((resolve) => setTimeout(resolve)))
  act(() => controls[0].focus())
  expect(top).toBe(0)
  vi.restoreAllMocks()
})
