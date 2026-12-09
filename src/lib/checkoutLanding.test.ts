// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/* A finished checkout's return outlasts what leaves the page in the same
   tab, such as a reload or a Google or Microsoft sign-in, for 30 minutes,
   and the app works where the tab's storage refuses. Each case imports the
   module anew, as a new page load does. */

const landing = async () => await import('./checkoutLanding')

beforeEach(() => {
  vi.resetModules()
  sessionStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-12-09T10:00:00.000Z')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the return from a finished checkout', () => {
  it('is still known after the page loads again in the same tab', async () => {
    ;(await landing()).noteCheckoutReturn('acme')
    vi.resetModules()
    const reloaded = await landing()
    expect(reloaded.returnedFromCheckout('acme')).toBe(true)
    expect(reloaded.returnedFromCheckout('other')).toBe(false)
  })

  it('stops counting 30 minutes after the tab came back', async () => {
    const { noteCheckoutReturn, returnedFromCheckout } = await landing()
    noteCheckoutReturn('acme')
    vi.setSystemTime('2026-12-09T10:29:59.000Z')
    expect(returnedFromCheckout('acme')).toBe(true)
    vi.setSystemTime('2026-12-09T10:30:00.000Z')
    expect(returnedFromCheckout('acme')).toBe(false)
    // and a reload does not bring it back
    vi.resetModules()
    expect((await landing()).returnedFromCheckout('acme')).toBe(false)
  })

  it('is kept for the page where the tab refuses its storage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    const { noteCheckoutReturn, returnedFromCheckout } = await landing()
    // as every page load asks, before any checkout
    expect(returnedFromCheckout('acme')).toBe(false)
    noteCheckoutReturn('acme')
    expect(returnedFromCheckout('acme')).toBe(true)
  })
})
