// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderInEnglish } from '../i18n/english.setup'
import { createSyncStatus, OFFLINE_DELAY_MS, SLOW_SAVE_MS } from '../lib/syncStatus'

/* The operator console's notice (./SavePauseNotice) on a status the test
   drives, and the console's modules, which must not load the planner store
   (the store runs its own page logic). */

vi.mock('../lib/convex', () => ({ convex: {} }))
vi.mock('../store/planner', () => {
  throw new Error('the operator console loaded the planner store')
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.querySelector('[data-float-stack]')?.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const shown = () => document.querySelector<HTMLElement>('[data-snapshot-notice]')
async function hide() {
  const button = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-snapshot-notice] button'),
  ].find((element) => element.textContent === 'Hide notice')
  if (!button) throw new Error('the notice offers no Hide notice')
  await act(async () => button.click())
}
/** Renders the notice on a connected status and lets a write wait into the
    slow pause. Answers the status and the write's settle. */
async function slowPause() {
  const { SavePauseNotice } = await import('./SavePauseNotice')
  const status = createSyncStatus()
  status.setSocket({ connected: true, everConnected: true })
  await renderInEnglish(root, <SavePauseNotice status={status} />)
  const settle = status.track(true)
  await act(async () => vi.advanceTimersByTime(SLOW_SAVE_MS))
  expect(shown()?.dataset.snapshotNotice).toBe('slow')
  return { status, settle }
}

describe('the console notice', () => {
  it('says why changes pause, counts the waiting ones, and goes when saving can go on', async () => {
    const { SavePauseNotice } = await import('./SavePauseNotice')
    const status = createSyncStatus()
    status.setSocket({ connected: true, everConnected: true })
    await renderInEnglish(root, <SavePauseNotice status={status} />)
    expect(shown()).toBeNull()
    expect(document.querySelector('[data-float-slot="snapshot"] [aria-live]')).not.toBeNull()

    const settle = status.track(true)
    await act(async () => vi.advanceTimersByTime(SLOW_SAVE_MS))
    expect(shown()?.dataset.snapshotNotice).toBe('slow')
    expect(shown()?.textContent).toContain('1 change is still saving.')

    await act(async () => {
      status.setSocket({ connected: false, everConnected: true })
      vi.advanceTimersByTime(OFFLINE_DELAY_MS)
    })
    expect(status.pause()).toEqual({ kind: 'offline', waiting: 1 })
    expect(shown()).toBeNull()
    await act(async () => status.interact())
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    expect(shown()?.textContent).toContain(
      '1 change made before the connection dropped will save when it is back.',
    )

    await act(async () => {
      status.setSocket({ connected: true, everConnected: true })
      settle()
    })
    expect(shown()).toBeNull()
  })

  it('shows a new outage after dismissal even if the earlier save is still pending', async () => {
    const { SavePauseNotice } = await import('./SavePauseNotice')
    const status = createSyncStatus()
    status.setSocket({ connected: true, everConnected: true })
    status.track(true)
    await renderInEnglish(root, <SavePauseNotice status={status} />)
    const drop = () =>
      act(async () => {
        status.setSocket({ connected: false, everConnected: true })
        status.interact()
        vi.advanceTimersByTime(2_000)
      })
    await drop()
    await hide()
    await act(async () => status.setSocket({ connected: true, everConnected: true }))
    expect(shown()).toBeNull()
    expect(status.pause()?.waiting).toBe(1)
    await drop()
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
  })

  it('keeps a hidden notice hidden while the same pause lasts, in its live region', async () => {
    const { status } = await slowPause()
    await hide()
    expect(shown()).toBeNull()
    expect(document.querySelector('[data-float-slot="snapshot"] [aria-live]')).not.toBeNull()
    await act(async () => {
      status.track(true)
      vi.advanceTimersByTime(SLOW_SAVE_MS)
    })
    expect(status.pause()).toEqual({ kind: 'slow', waiting: 2 })
    expect(shown()).toBeNull()
  })

  it('hides only the slow save when the connection drops during the press', async () => {
    const { status } = await slowPause()
    status.setSocket({ connected: false, everConnected: true })
    await act(async () => vi.advanceTimersByTime(1_800))
    const button = shown()?.querySelector('button')
    if (!button) throw new Error('Missing Hide notice')
    const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }
    button.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
    await act(async () => {
      status.interact()
      vi.advanceTimersByTime(300)
    })
    const duringPress = shown()?.textContent
    button.dispatchEvent(new PointerEvent('pointerup', pointer))
    await act(async () => button.click())
    await act(async () => vi.advanceTimersByTime(0))
    expect(duringPress).toContain('Saving is taking longer than usual')
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    expect(shown()?.textContent).toContain('1 change made before the connection dropped')
  })

  it('shows a hidden notice again when the pause turns into another', async () => {
    const { status } = await slowPause()
    await hide()
    await act(async () => {
      status.setSocket({ connected: false, everConnected: true })
      status.interact()
      vi.advanceTimersByTime(OFFLINE_DELAY_MS)
    })
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
  })

  it('shows a hidden notice again when the pause ends and a new one starts', async () => {
    const { status, settle } = await slowPause()
    await hide()
    await act(async () => settle())
    expect(status.pause()).toBeNull()
    status.track(true)
    await act(async () => vi.advanceTimersByTime(SLOW_SAVE_MS))
    expect(shown()?.dataset.snapshotNotice).toBe('slow')
  })

  it('loads without the planner store, as the console does', async () => {
    // the console's sign-in reads the backend's address as it loads
    vi.stubEnv('VITE_CONVEX_URL', 'http://127.0.0.1:3210')
    vi.stubEnv('VITE_CONVEX_SITE_URL', 'http://127.0.0.1:3211')
    await expect(import('./SavePauseNotice')).resolves.toBeDefined()
    await expect(import('./AppUpdates')).resolves.toBeDefined()
    await expect(import('../admin/AdminGate')).resolves.toBeDefined()
  })
})
