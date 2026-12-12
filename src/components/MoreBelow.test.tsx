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

it('brings a control that takes focus whole into view between the scroller’s top and bottom scroll padding, but not one a press there focuses, by any mouse button or a tap', async () => {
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
  // a layout: the scroller is 100px tall, with 4px of top and 28px of
  // bottom scroll padding, and each control is 32px, one below the other
  // from the scroller's top, moved by its scrollTop, which stops at 0
  const scroller = container.querySelector('[data-scroller]') as HTMLElement
  scroller.style.scrollPaddingTop = '4px'
  scroller.style.scrollPaddingBottom = '28px'
  const controls = [...scroller.querySelectorAll('a')]
  let top = 0
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, value)
    },
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === scroller) return new DOMRect(0, 0, 200, 100)
    return new DOMRect(0, controls.indexOf(this as HTMLAnchorElement) * 32 - top, 200, 32)
  })
  // the events of a press in the order browsers send them
  const send = (on: Element, type: string, init: PointerEventInit = {}) =>
    on.dispatchEvent(
      type.startsWith('pointer')
        ? new PointerEvent(type, { bubbles: true, isPrimary: true, ...init })
        : new MouseEvent(type, { bubbles: true, ...init }),
    )
  const later = () => act(() => new Promise((resolve) => setTimeout(resolve, 10)))
  // the third shows whole, its bottom 4px above the edge, inside the 28px
  act(() => controls[2].focus())
  expect(top).toBe(24)
  // a press with the right button focuses the fourth, below the edge, as
  // it goes down
  act(() => {
    send(controls[3], 'pointerdown', { pointerType: 'mouse', button: 2 })
    send(controls[3], 'mousedown', { button: 2 })
    controls[3].focus()
  })
  expect(top).toBe(24)
  // focus that code then moves, as the answer to a quick click can before
  // the press's task has ended, comes into view
  act(() => controls[0].focus())
  expect(top).toBe(0)
  await later()
  // a tap focuses the fifth with the mousedown it sends once the finger is
  // up, before its click
  send(controls[4], 'pointerdown', { pointerType: 'touch' })
  await later()
  send(controls[4], 'pointerup', { pointerType: 'touch' })
  await later()
  act(() => {
    send(controls[4], 'mousedown')
    controls[4].focus()
  })
  expect(top).toBe(0)
  await later()
  // a press in the list that focuses nothing, and focus that code then
  // gives the fourth before the press's task has ended
  send(scroller, 'mousedown')
  act(() => controls[3].focus())
  expect(top).toBe(56)
  await later()
  // a press on the control that has focus already, which moves none, and
  // focus that code then gives the first
  send(controls[3], 'mousedown')
  act(() => controls[0].focus())
  expect(top).toBe(0)
  await later()
  // a press elsewhere, as on a menu item portaled out of the list, that
  // gives focus back to a control in it, below the view
  act(() => {
    send(document.body, 'mousedown')
    controls[4].focus()
  })
  expect(top).toBe(88)
  await later()
  // a press on a control that takes no focus from it, as a button in some
  // browsers, and a later focus on that control, above the view, which
  // stops 4px below the scroller's top
  send(controls[2], 'mousedown')
  await later()
  act(() => controls[2].focus())
  expect(top).toBe(60)
  vi.restoreAllMocks()
})
