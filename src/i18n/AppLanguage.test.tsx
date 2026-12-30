// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { useTranslation } from 'react-i18next'
import { expect, it, vi } from 'vitest'
import { AppLanguage } from './AppLanguage'

vi.mock('./locales/en/common.json', () => {
  throw new TypeError('Could not download module')
})

function Notice() {
  const { t } = useTranslation('common')
  return `${t('actions.hideNotice')} / ${t('appUpdates.updateNow')}`
}

it('keeps a private link in the page across failed and timed-out retries', async () => {
  type CatalogModule = { default: typeof import('./locales/en/common.json') }
  const { default: common } = await vi.importActual<CatalogModule>('./locales/en/common.json')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const reload = vi.fn()
  const download = vi.fn<typeof fetch>()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('location', { reload })
  vi.stubGlobal('fetch', download)
  const container = document.createElement('div')
  const root = createRoot(container)
  const retry = async () => {
    const button = container.querySelector('button')
    expect(button?.textContent).toBe('Try again')
    await act(async () => button?.click())
    await act(async () => vi.advanceTimersByTimeAsync(0))
  }
  try {
    await act(async () =>
      root.render(
        <AppLanguage preserveLanding>
          <Notice />
        </AppLanguage>,
      ),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
      await vi.dynamicImportSettled()
    })
    expect(download).not.toHaveBeenCalled()
    download.mockResolvedValueOnce(Response.json({ error: 'Offline' }, { status: 503 }))
    await retry()
    expect(reload).not.toHaveBeenCalled()
    expect(download).toHaveBeenCalledWith(
      expect.stringContaining('/locales/en/common.json'),
      expect.objectContaining({ mode: 'same-origin' }),
    )

    let finish!: (response: Response) => void
    download.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await retry()
    await act(async () => vi.advanceTimersByTimeAsync(15_000))
    expect(download.mock.calls[1][1]?.signal?.aborted).toBe(true)
    await act(async () => finish(Response.json({ ...common, actions: { hideNotice: 'Late' } })))
    expect(container.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')

    download.mockResolvedValueOnce(Response.json({ ...common, actions: { hideNotice: '' } }))
    await retry()
    expect(container.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')

    const messages = { ...common.appUpdates.messages, offline: undefined }
    download.mockResolvedValueOnce(
      Response.json({ ...common, appUpdates: { ...common.appUpdates, messages } }),
    )
    await retry()
    expect(container.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')

    download.mockResolvedValueOnce(Response.json({ error: 'Offline' }))
    await retry()
    expect(container.querySelector('[role=alert]')?.textContent).toContain('couldn’t load')

    download.mockResolvedValueOnce(Response.json(common))
    await retry()
    expect(container.textContent).toBe('Hide notice / Update now')
    expect(reload).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
