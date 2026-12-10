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
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('closes when the page under it scrolls, not when a page out of use behind a task window does', async () => {
  const onClose = vi.fn()
  await act(async () =>
    root.render(
      <>
        <div inert>
          <div data-sidebar-tree />
        </div>
        <div data-task-window-body />
        <AnchoredPop x={10} y={10} onClose={onClose}>
          <span data-pop />
        </AnchoredPop>
      </>,
    ),
  )
  const scroll = (selector: string) =>
    act(async () => {
      container.querySelector(selector)?.dispatchEvent(new Event('scroll'))
    })
  await scroll('[data-sidebar-tree]')
  expect(onClose).not.toHaveBeenCalled()
  await scroll('[data-task-window-body]')
  expect(onClose).toHaveBeenCalledTimes(1)
})
