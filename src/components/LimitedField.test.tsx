// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LIMITS } from '../../convex/lib/limits'
import { LimitedInput } from './LimitedField'
import { TooltipProvider } from './ui/tooltip'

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

it('is described by its tooltip until its counter shows, and then by the counter alone', async () => {
  const hint = 'Rename Ann Lee in this organization'
  const show = (value: string) =>
    act(async () =>
      root.render(
        <TooltipProvider>
          <LimitedInput
            limit={LIMITS.personName}
            value={value}
            onChange={() => {}}
            aria-label="Display name for Ann Lee"
            title={hint}
          />
        </TooltipProvider>,
      ),
    )
  await show('Ann Lee')
  const field = container.querySelector('input') as HTMLInputElement
  await act(async () => field.focus())
  const tooltip = document.querySelector('[role="tooltip"]')
  expect(tooltip?.textContent).toBe(hint)
  expect(field.getAttribute('aria-describedby')).toBe(tooltip?.id)
  await show('x'.repeat(LIMITS.personName.max))
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(hint)
  expect(field.getAttribute('aria-describedby')).toBe(
    container.querySelector('[data-limit-count]')?.id,
  )
})
