// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createAppI18n } from '@/i18n'
import { setAppI18n } from '@/i18n/active'
import { Demos } from './Demos'

const query = vi.hoisted(() => vi.fn())
vi.mock('../../lib/convex', () => ({ convex: { query } }))

it('distinguishes the two demo reporting explanations and keeps unknown messages', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  history.replaceState(null, '', '/admin')
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    const language = await createAppI18n(['nb'])
    setAppI18n(language)
    const connect = 'Connect demo reporting to see workspace and visitor statistics here.'
    const waiting =
      'Waiting for the first demo usage report. Reports arrive every 15 minutes once connected.'
    const unknown = 'Waiting for the first demo usage report. Check the connection.'
    for (const message of [connect, waiting, unknown])
      query.mockResolvedValueOnce({ status: 'not_configured', message })
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Demos />
        </TooltipProvider>,
      ),
    )
    expect(getFunctionName(query.mock.calls[0][0])).toBe('adminDemo:metrics')
    expect(host.textContent).toContain(
      'Koble til demorapporteringen for å se statistikk om arbeidsområder og besøkende her.',
    )
    const refresh = () => act(async () => host.querySelector('button')?.click())
    await refresh()
    expect(host.textContent).toContain(
      'Venter på den første rapporten om demobruk. Når tilkoblingen er på plass, kommer det en rapport hvert 15. minutt.',
    )
    await act(async () => {
      await language.changeLanguage('en')
    })
    expect(host.textContent).toContain(waiting)
    await act(async () => {
      await language.changeLanguage('nb')
    })
    await refresh()
    expect(host.textContent).toContain(unknown)
  } finally {
    await act(async () => root.unmount())
    setAppI18n(undefined)
    history.replaceState(null, '', '/')
    vi.unstubAllGlobals()
  }
})
