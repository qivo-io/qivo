// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { expect, it, vi } from 'vitest'
import { createAppI18n } from '../i18n'
import { DateInput } from './qivo'
import { TooltipProvider } from './ui/tooltip'

vi.mock('@/lib/convex', () => ({ convex: {} }))
vi.mock('@/lib/auth', () => ({ armConvexAuth: vi.fn(), authClient: {}, signOut: vi.fn() }))

it('names the calendar month alongside the year in European Portuguese', async () => {
  const i18n = await createAppI18n(['pt-PT'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <TooltipProvider>
            <DateInput value="2026-10-15" onChange={vi.fn()} />
          </TooltipProvider>
        </I18nextProvider>,
      ),
    )
    await act(async () => container.querySelector('button')!.click())
    expect(document.querySelector('[data-calendar]')?.textContent).toContain('outubro de 2026')
  } finally {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})
