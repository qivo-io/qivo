// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Seatless } from '../../convex/lib/workspaceJoin'
import { renderInEnglish } from '../i18n/english.setup'
import { asOfText } from '../lib/noticeText'
import { createPageDouble } from '../lib/notificationTabs.setup'
import { type Toast, withToast } from '../lib/toasts'
import { SEATS_DELETING } from '../store/guard/liveDouble.setup'
import { plannerFixture, type Snapshot } from '../store/plannerFixture.setup'
import { TooltipProvider } from './ui/tooltip'

/* The snapshot notice on the real store. The network double delivers the
   first snapshot and keeps each snapshot subscription's callbacks, so a test
   can fail the live query or deliver a later result mid-session. */

const network = vi.hoisted(() => ({ mutation: vi.fn(), query: vi.fn(), onUpdate: vi.fn() }))
vi.mock('../lib/convex', async () => ({
  convex: network,
  live: (await import('../store/guard/liveDouble.setup')).liveOver(network),
}))
// The note of the page under test. Each boot opens a new page, and every
// other page has closed (Web Locks). Mocked modules outlive resetModules, so
// the mock forwards to the page's own note.
const page = vi.hoisted(() => ({
  note: null as null | ReturnType<typeof import('../lib/unconfirmedNote')['createUnconfirmedNote']>,
}))
vi.mock('../lib/unconfirmedNote', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/unconfirmedNote')>()
  const open = () =>
    (page.note = original.createUnconfirmedNote({
      storage: () => localStorage,
      page: crypto.randomUUID(),
      livePages: async () => new Set(),
    }))
  return {
    ...original,
    unconfirmedNote: {
      add: (...args: Parameters<NonNullable<typeof page.note>['add']>) =>
        (page.note ?? open()).add(...args),
      forgetAll: () => (page.note ?? open()).forgetAll(),
      collect: (scopes: Iterable<string>) => (page.note ?? open()).collect(scopes),
    },
  }
})
vi.mock('../lib/auth', () => ({
  armConvexAuth: async () => true,
  authClient: { getSession: async () => ({ data: { session: {}, user: { id: 'test-account' } } }) },
  signOut: vi.fn(),
}))

// Imported after resetModules, so they share the store's module instances.
let notice: typeof import('./SnapshotNotice')
let store: typeof import('../store/planner')
let fail: (error: Error) => void
let deliverLater: (snap: Snapshot | Seatless | null) => void
let subscribed: number
let firstSnapshot: Snapshot
let container: HTMLDivElement
let root: Root

// 14:32 local time on the day the tests run
const AS_OF = new Date(2026, 9, 16, 14, 32)

beforeEach(async () => {
  vi.resetModules()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 9, 16, 15, 5))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  window.showToast = vi.fn()
  const snap: Snapshot = plannerFixture()
  snap.delivered_at = AS_OF.toISOString()
  firstSnapshot = snap
  subscribed = 0
  network.query.mockResolvedValue(null)
  network.mutation.mockResolvedValue(null)
  network.onUpdate.mockImplementation((ref, _args, deliver, onError) => {
    if (getFunctionName(ref) === 'workspace:whole') {
      subscribed++
      fail = onError
      deliverLater = deliver
      if (subscribed === 1) deliver(structuredClone(snap))
    }
    return () => {}
  })
  store = await import('../store/planner')
  await store.initStore()
  notice = await import('./SnapshotNotice')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await renderInEnglish(
    root,
    <TooltipProvider>
      <notice.SnapshotNotice />
    </TooltipProvider>,
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.querySelector('[data-float-stack]')?.remove()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const shown = () => document.querySelector<HTMLElement>('[data-snapshot-notice]')
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-snapshot-notice] button')].find(
    (element) => element.textContent === label,
  )
async function failWith(error: Error) {
  await act(async () => fail(error))
}
/** Presses the mouse on `target` and answers whether the notice kept focus
    where it was (the default action prevented). */
function pressKeepsFocus(target: Element | null | undefined) {
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  target?.dispatchEvent(press)
  return press.defaultPrevented
}

describe('SnapshotNotice', () => {
  it('renders nothing while the snapshot is current', () => {
    expect(shown()).toBeNull()
    // the live region is in place before any trouble, in the floating column
    expect(document.querySelector('[data-float-slot="snapshot"] [aria-live="polite"]')).not.toBe(
      null,
    )
  })

  it('says when the view was current, that editing is paused, and shows the error on request', async () => {
    await failWith(new Error('[CONVEX Q(workspace:tasks)] [Request ID: 3f9c] Server Error'))
    expect(shown()?.textContent).toContain('Qivo can’t load the latest changes')
    expect(shown()?.textContent).toContain(
      'You’re seeing your workspace as of 14:32. Editing is paused until it loads again. Qivo keeps trying.',
    )
    expect(shown()?.textContent).not.toContain('Request ID')
    await act(async () => button('Details')?.click())
    expect(shown()?.textContent).toContain(
      '[CONVEX Q(workspace:tasks)] [Request ID: 3f9c] Server Error',
    )
    expect(button('Hide details')?.getAttribute('aria-expanded')).toBe('true')
    // the error text stays selectable for copying
    expect(
      pressKeepsFocus(
        document.getElementById(button('Hide details')?.getAttribute('aria-controls') ?? ''),
      ),
    ).toBe(false)
  })

  it('shows the sentence of a part that refused to load, as text, and does not promise to keep trying', async () => {
    const sentence =
      'One part of this organization holds more than Qivo can load at once. Contact support so we can help reduce it.'
    await failWith(new ConvexError({ code: 'rule', message: sentence }))
    expect(shown()?.textContent).toContain(
      `You’re seeing your workspace as of 14:32. ${sentence} Editing is paused until it loads again.`,
    )
    expect(shown()?.textContent).not.toContain('keeps trying')
    await act(async () => button('Details')?.click())
    expect(shown()?.textContent).not.toContain('"code"')
    expect(button('Try again')).toBeDefined()
  })

  it('offers a reload, not a retry, after the sign-in ended', async () => {
    await failWith(new ConvexError({ code: 'forbidden', message: 'not signed in' }))
    expect(shown()?.textContent).toContain('You’re signed out')
    expect(shown()?.textContent).toContain(
      'Reload Qivo to sign in again. Text you haven’t saved will be lost.',
    )
    expect(button('Reload')).toBeDefined()
    expect(button('Try again')).toBeUndefined()
    expect(button('Details')).toBeUndefined()
  })

  it('says access ended and offers a reload once every seat is gone', async () => {
    await act(async () => deliverLater(null))
    expect(shown()?.dataset.snapshotNotice).toBe('no_access')
    expect(shown()?.textContent).toContain('You no longer have access to this workspace')
    expect(shown()?.textContent).toContain(
      'You’re seeing your workspace as of 14:32. Reload Qivo to continue. Text you haven’t saved will be lost.',
    )
    expect(button('Reload')).toBeDefined()
    expect(button('Try again')).toBeUndefined()
    expect(button('Details')).toBeUndefined()
  })

  it('says the organization is being deleted when its deletion took the last seats', async () => {
    await act(async () => deliverLater(SEATS_DELETING))
    expect(shown()?.dataset.snapshotNotice).toBe('no_access')
    expect(shown()?.textContent).toContain('This organization is being deleted')
    expect(shown()?.textContent).not.toContain('You no longer have access')
    expect(button('Reload')).toBeDefined()
    expect(button('Try again')).toBeUndefined()
    // once the deletion is over, there is no seat and nothing more to say
    await act(async () => deliverLater(null))
    expect(shown()?.textContent).toContain('You no longer have access to this workspace')
  })

  it('keeps a hidden trouble notice hidden while the same trouble lasts', async () => {
    await failWith(new Error('Server Error'))
    await act(async () => button('Hide notice')?.click())
    expect(shown()).toBeNull()
    expect(document.querySelector('[data-float-slot="snapshot"] [aria-live]')).not.toBeNull()
    await failWith(new Error('Server Error'))
    expect(store.P.snapshotTrouble()?.kind).toBe('failed')
    expect(shown()).toBeNull()
  })

  it('shows a hidden trouble notice again when it becomes another trouble', async () => {
    await failWith(new Error('Server Error'))
    await act(async () => button('Hide notice')?.click())
    expect(shown()).toBeNull()
    await failWith(new ConvexError({ code: 'forbidden', message: 'not signed in' }))
    expect(shown()?.dataset.snapshotNotice).toBe('signed_out')
  })

  it('tries again through the store and holds the button while it runs', async () => {
    await failWith(new Error('Server Error'))
    const retry = vi.spyOn(store.P, 'retrySnapshot')
    // pressing it leaves focus in an open dialog, whose field keeps its text
    expect(pressKeepsFocus(button('Try again'))).toBe(true)
    await act(async () => button('Try again')?.click())
    expect(retry).toHaveBeenCalledTimes(1)
    expect(subscribed).toBe(2)
    expect(button('Trying again…')?.disabled).toBe(true)
    expect(button('Try again')).toBeUndefined()
  })
})

describe('SnapshotNotice while Qivo cannot save', () => {
  async function connectedPage() {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { syncStatus, watchConnection } = await import('../lib/syncStatus')
    const visibility = vi.spyOn(document, 'visibilityState', 'get')
    const client = {
      connectionState: vi.fn().mockReturnValue({
        isWebSocketConnected: true,
        hasEverConnected: true,
      }),
      subscribeToConnectionState: vi.fn().mockReturnValue(() => {}),
      query: network.query,
    }
    const { win, doc } = createPageDouble()
    const browser = Object.assign(win, { navigator, document: doc })
    onTestFinished(watchConnection(syncStatus, client, browser as unknown as Window))
    return {
      async show(state: DocumentVisibilityState) {
        visibility.mockReturnValue(state)
        await act(async () => document.dispatchEvent(new Event('visibilitychange')))
      },
      socket: (connected: boolean) =>
        act(async () => syncStatus.setSocket({ connected, everConnected: true })),
      advance: (ms: number) => act(async () => vi.advanceTimersByTime(ms)),
      input: (type = 'click', fields?: Record<string, unknown>) =>
        act(async () => doc.fire(type, fields)),
    }
  }

  it('lets a press dismiss a previous save report while the offline warning is delayed', async () => {
    await restartWithUnconfirmedChange()
    const { show, socket, advance, input } = await connectedPage()
    await show('hidden')
    await show('visible')
    await socket(false)
    await advance(1_800)
    const dismiss = button('Dismiss')
    if (!dismiss) throw new Error('Missing Dismiss button on the save report')
    const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }
    dismiss.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
    await input('pointerdown')
    await advance(300)
    const pressed = button('Dismiss')
    const target = pressed ?? container
    target.dispatchEvent(new PointerEvent('pointerup', pointer))
    await act(async () => target.click())
    await advance(0)
    expect(pressed).toBe(dismiss)
    expect(store.P.editsPaused()).toBe(true)
    expect(shown()).toBeNull()
    await socket(true)
    expect(store.P.editsPaused()).toBe(false)
    expect(shown()).toBeNull()
    expect(window.showToast).not.toHaveBeenCalled()
  })

  it('keeps floating controls in place through a press that reveals the offline notice', async () => {
    const { socket, advance, input } = await connectedPage()
    await socket(false)
    await advance(4_000)
    const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }
    container.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
    await input('pointerdown')
    const duringPress = shown()
    container.dispatchEvent(new PointerEvent('pointerup', pointer))
    container.click()
    await advance(0)
    expect(duringPress).toBeNull()
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    await act(async () => button('Hide notice')?.click())
    expect(shown()).toBeNull()
  })

  it.each([true, false])(
    'explains a refused press once when recovery before release is %s',
    async (recovered) => {
      const { socket, advance, input } = await connectedPage()
      await socket(false)
      await advance(4_000)
      const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }
      container.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
      await input('pointerdown')
      expect(store.P.refusePausedEdit()).toBe(true)
      if (recovered) await socket(true)
      container.dispatchEvent(new PointerEvent('pointerup', pointer))
      container.click()
      await advance(0)
      if (recovered) {
        expect(shown()).toBeNull()
        expect(window.showToast).toHaveBeenCalledExactlyOnceWith(
          'That action didn’t go through. Try again in a moment.',
          'error',
        )
      } else {
        expect(shown()?.dataset.snapshotNotice).toBe('offline')
        expect(window.showToast).not.toHaveBeenCalled()
      }
    },
  )

  it('stays quiet if a connection returns before the press finishes', async () => {
    const { socket, advance, input } = await connectedPage()
    await socket(false)
    await advance(4_000)
    const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true }
    container.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
    await input('pointerdown')
    await socket(true)
    container.dispatchEvent(new PointerEvent('pointerup', pointer))
    container.click()
    await advance(0)
    expect(store.P.editsPaused()).toBe(false)
    expect(shown()).toBeNull()
    expect(window.showToast).not.toHaveBeenCalled()
  })

  it('keeps a refused change explained after a quick recovery during the return delay', async () => {
    const { show, socket, advance, input } = await connectedPage()
    let messages: Toast[] = []
    window.showToast = (text, tone, options) => {
      messages = withToast(messages, { id: 1, text, tone, ...options })
    }
    window.dismissToast = (key) => {
      messages = messages.filter((message) => message.key !== key)
    }
    onTestFinished(() => {
      window.dismissToast = null
    })
    await socket(false)
    await show('hidden')
    await advance(4_000)
    await show('visible')
    await input()
    expect(await store.P.addTeam('Surveyors')).toBe(false)
    await advance(100)
    await socket(true)
    expect(store.P.editsPaused()).toBe(false)
    expect(messages.map((message) => message.text)).toEqual([
      'That action didn’t go through. Try again in a moment.',
    ])
  })

  it('gives settings actions a refusal that stays accurate after reconnection', async () => {
    const { socket, advance, input } = await connectedPage()
    await socket(false)
    await advance(4_000)
    await input()
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    expect(store.P.cannotSaveText()).toBe('That action didn’t go through. Try again in a moment.')
    await socket(true)
    expect(store.P.cannotSaveText()).toBeNull()
  })

  it('counts dropping a file from outside the app as the first interaction', async () => {
    const { socket, advance, input } = await connectedPage()
    await socket(false)
    await advance(4_000)
    expect(shown()).toBeNull()
    await input('drop')
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
  })

  it('removes expired connection messages on return and recovery without hiding other errors', async () => {
    const { show, socket, advance, input } = await connectedPage()
    let id = 0
    let messages: Toast[] = []
    window.showToast = (text, tone, options) => {
      messages = withToast(messages, { id: ++id, text, tone, ...options })
    }
    window.dismissToast = (key) => {
      messages = messages.filter((message) => message.key !== key)
    }
    onTestFinished(() => {
      window.dismissToast = null
    })
    const texts = () => messages.map((message) => message.text)
    await socket(false)
    await input()
    await advance(2_000)
    await act(async () => button('Hide notice')?.click())
    store.P.refusePausedEdit()
    expect(texts()).toContain(store.OFFLINE_TEXT())
    window.showToast('File too large', 'error')
    await show('hidden')
    await show('visible')
    expect(texts()).toEqual(['File too large'])
    await advance(3_000)
    await input()
    expect(shown()).toBeNull()
    store.P.refusePausedEdit()
    expect(texts()).toContain(store.OFFLINE_TEXT())
    await socket(true)
    expect(texts()).toEqual(['File too large', 'Back online. Editing is on again.'])
    await show('hidden')
    await show('visible')
    expect(texts()).toEqual(['File too large'])
  })

  it('keeps an unchanged draft safe without announcing a drop or a recovery on return', async () => {
    const { show, socket, advance, input } = await connectedPage()
    const { holdUnsaved } = await import('../lib/leaveGuard')
    onTestFinished(holdUnsaved())
    await socket(false)
    await input()
    await show('hidden')
    await advance(5_000)
    await input('keydown', { key: 'Enter' })
    await show('visible')
    await advance(30_000)
    expect(store.P.hasUnsavedWork()).toBe(true)
    expect(store.P.editsPaused()).toBe(true)
    expect(shown()).toBeNull()
    await socket(true)
    expect(store.P.editsPaused()).toBe(false)
    expect(store.P.hasUnsavedWork()).toBe(true)
    expect(window.showToast).not.toHaveBeenCalled()
  })

  it('does not announce recovery when a workspace error covered the entire outage', async () => {
    const { socket, advance, input } = await connectedPage()
    await failWith(new Error('Server Error'))
    await socket(false)
    await input()
    await advance(5_000)
    expect(shown()?.dataset.snapshotNotice).toBe('failed')
    await socket(true)
    expect(store.P.savePause()).toBeNull()
    expect(store.P.editsPaused()).toBe(true)
    expect(vi.mocked(window.showToast)?.mock.calls.map(([text]) => text)).not.toContainEqual(
      expect.stringContaining('Back online'),
    )
  })

  it('waits for deliberate input during each outage, however long the page stays open', async () => {
    const { socket, advance, input } = await connectedPage()
    await input()
    await socket(false)
    await advance(5_000)
    await input('focus')
    await input('pointermove', { movementX: 20 })
    await input('scroll')
    await input('keydown', { key: 'Control' })
    await input('keydown', { key: 'Tab', ctrlKey: true })
    await input('click', { isTrusted: false })
    expect(store.P.editsPaused()).toBe(true)
    expect(shown()).toBeNull()
    await input('wheel', { deltaY: 10 })
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    await advance(60_000)
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    await socket(true)
    expect(window.showToast).toHaveBeenCalledWith('Back online. Editing is on again.', 'success', {
      key: 'connection',
    })
    await socket(false)
    await advance(5_000)
    expect(shown()).toBeNull()
    await socket(true)
    expect(window.showToast).toHaveBeenCalledTimes(1)
  })

  it.each(['hiding the notice', 'waiting a second'])(
    'explains a refused edit once on the first tap and again after %s',
    async (retry) => {
      const { show, socket, advance, input } = await connectedPage()
      await show('hidden')
      await socket(false)
      await advance(5_000)
      await show('visible')
      await advance(4_000)
      expect(shown()).toBeNull()
      await input('pointerdown')
      await advance(100)
      await input('click')
      expect(store.P.refusePausedEdit()).toBe(true)
      expect(shown()?.textContent).toContain('Editing is paused until the connection is back.')
      expect(window.showToast).not.toHaveBeenCalled()

      if (retry === 'hiding the notice') {
        await act(async () => button('Hide notice')?.click())
        expect(shown()).toBeNull()
      } else {
        await advance(1_000)
        expect(shown()?.dataset.snapshotNotice).toBe('offline')
      }
      await input('click')
      expect(store.P.refusePausedEdit()).toBe(true)
      expect(window.showToast).toHaveBeenCalledExactlyOnceWith(
        'You’re offline. Editing is paused until the connection is back.',
        'error',
        { key: 'connection' },
      )
    },
  )

  it('keeps a quick reconnect quiet but still refuses edits and protects a pending save', async () => {
    const { show, socket, advance, input } = await connectedPage()
    let saved = () => {}
    network.mutation.mockReturnValueOnce(
      new Promise<null>((resolve) => (saved = () => resolve(null))),
    )
    void store.P.addTeam('Field crew')
    await show('hidden')
    await socket(false)
    await advance(5_000)
    await show('visible')
    await input('pointerdown')
    await advance(2_999)
    expect(store.P.hasUnsavedWork()).toBe(true)
    expect(store.P.editsPaused()).toBe(true)
    expect(shown()).toBeNull()
    expect(await store.P.addTeam('Surveyors')).toBe(false)
    expect(window.showToast).toHaveBeenCalledWith(
      'That action didn’t go through. Try again in a moment.',
      'error',
    )
    await socket(true)
    expect(store.P.editsPaused()).toBe(true)
    await act(async () => saved())
    await advance(3_000)
    expect(store.P.hasUnsavedWork()).toBe(false)
    expect(store.P.editsPaused()).toBe(false)
    expect(shown()).toBeNull()
    expect(window.showToast).toHaveBeenCalledTimes(1)
  })

  it.each([1_000, 5_000])('reconnects quietly after %i ms with a pending save', async (delay) => {
    const { show, socket, advance, input } = await connectedPage()
    let saved = () => {}
    network.mutation.mockReturnValueOnce(
      new Promise<null>((resolve) => (saved = () => resolve(null))),
    )
    void store.P.addTeam('Field crew')
    await show('hidden')
    await socket(false)
    await advance(5_000)
    await show('visible')
    await advance(delay)
    expect(shown()).toBeNull()
    await socket(true)
    await input()
    await advance(3_000)
    expect(store.P.hasUnsavedWork()).toBe(true)
    expect(store.P.editsPaused()).toBe(true)
    expect(shown()).toBeNull()
    expect(store.P.cannotSaveText()).toBe('That action didn’t go through. Try again in a moment.')
    await act(async () => saved())
    expect(store.P.editsPaused()).toBe(false)
    expect(store.P.hasUnsavedWork()).toBe(false)
    expect(window.showToast).not.toHaveBeenCalled()
  })

  it('waits three seconds from the latest return even for a drop detected just after return', async () => {
    const { show, socket, advance, input } = await connectedPage()
    await show('hidden')
    await show('visible')
    await advance(250)
    await socket(false)
    await input('pointerdown')
    await advance(2_000)
    expect(store.P.editsPaused()).toBe(true)
    expect(shown()).toBeNull()
    await show('hidden')
    await advance(1_000)
    await show('visible')
    await input('keydown', { key: 'Enter' })
    await advance(2_999)
    expect(shown()).toBeNull()
    await advance(1)
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    await socket(true)
    expect(shown()).toBeNull()
    expect(window.showToast).toHaveBeenCalledWith('Back online. Editing is on again.', 'success', {
      key: 'connection',
    })
  })

  it.each(['offline', 'failed'] as const)(
    'keeps a quick return quiet when the previous notice was %s',
    async (previous) => {
      const { show, socket, advance, input } = await connectedPage()
      if (previous === 'failed') await failWith(new Error('Server Error'))
      await socket(false)
      await input('pointerdown')
      await advance(2_000)
      expect(shown()?.dataset.snapshotNotice).toBe(previous)
      await show('hidden')
      await show('visible')
      if (previous === 'failed') await act(async () => deliverLater(plannerFixture()))
      await advance(1_000)
      expect(store.P.editsPaused()).toBe(true)
      expect(shown()).toBeNull()
      await socket(true)
      expect(store.P.editsPaused()).toBe(false)
      expect(vi.mocked(window.showToast)?.mock.calls.map(([text]) => text)).not.toContainEqual(
        expect.stringContaining('Back online'),
      )
    },
  )

  it('keeps a dismissed warning hidden across a return until the next outage', async () => {
    const { show, socket, advance, input } = await connectedPage()
    await socket(false)
    await input('input')
    await advance(2_000)
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    await act(async () => button('Hide notice')?.click())
    await show('hidden')
    await show('visible')
    await input()
    await advance(3_000)
    expect(shown()).toBeNull()
    expect(store.P.editsPaused()).toBe(true)
    await socket(true)
    expect(window.showToast).not.toHaveBeenCalled()
    await socket(false)
    await input()
    await advance(2_000)
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
  })

  it.each(['hidden', 'visible'] as const)(
    'does not announce a background recovery after a drop while %s',
    async (whenDropped) => {
      const { show, socket, advance, input } = await connectedPage()
      await show(whenDropped)
      await socket(false)
      await input()
      await advance(2_000)
      expect(store.P.editsPaused()).toBe(true)
      if (whenDropped === 'visible') expect(shown()?.dataset.snapshotNotice).toBe('offline')
      await show('hidden')
      await socket(true)
      await show('visible')
      expect(store.P.editsPaused()).toBe(false)
      expect(shown()).toBeNull()
      expect(window.showToast).not.toHaveBeenCalled()
    },
  )

  async function offline() {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { syncStatus, OFFLINE_DELAY_MS } = await import('../lib/syncStatus')
    await act(async () => {
      syncStatus.setSocket({ connected: true, everConnected: true })
      syncStatus.setSocket({ connected: false, everConnected: true })
      syncStatus.interact()
      vi.advanceTimersByTime(OFFLINE_DELAY_MS)
    })
    return syncStatus
  }

  it('says editing is paused offline and counts the changes still waiting', async () => {
    network.mutation.mockReturnValue(new Promise(() => {}))
    void store.P.addTeam('Field crew')
    await offline()
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    expect(shown()?.textContent).toContain('You’re offline')
    expect(shown()?.textContent).toContain(
      'Editing is paused until the connection is back. 1 change made before the connection dropped will save when it is back. Keep Qivo open until then.',
    )
    expect(shown()?.closest('[aria-live="polite"]')).not.toBeNull()
    expect(
      [...document.querySelectorAll('[data-snapshot-notice] button')].map((b) => b.textContent),
    ).toEqual(['Hide notice'])
  })

  it('puts snapshot trouble before the connection, and the connection before the crash note', async () => {
    const status = await offline()
    await failWith(new Error('[CONVEX Q(workspace:tasks)] Server Error'))
    expect(shown()?.dataset.snapshotNotice).toBe('failed')
    expect(document.querySelectorAll('[data-snapshot-notice]')).toHaveLength(1)
    await act(async () => deliverLater(plannerFixture()))
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    await act(async () => {
      status.setSocket({ connected: true, everConnected: true })
    })
    expect(shown()).toBeNull()
    expect(window.showToast).toHaveBeenCalledWith('Back online. Editing is on again.', 'success', {
      key: 'connection',
    })
  })

  it('says nothing about saving without a loaded workspace, as on the demo start screen', async () => {
    await offline()
    expect(shown()?.dataset.snapshotNotice).toBe('offline')
    // the demo gate disposes the store when a start fails (DemoGate.tsx),
    // and the store then passes no change of the pause on
    store.P.loaded = false
    await renderInEnglish(
      root,
      <TooltipProvider>
        <notice.SnapshotNotice />
      </TooltipProvider>,
    )
    expect(shown()).toBeNull()
  })

  it('says how long saving takes, and nothing once it caught up', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { syncStatus, SLOW_SAVE_MS } = await import('../lib/syncStatus')
    let answer = () => {}
    network.mutation.mockReturnValue(new Promise<null>((resolve) => (answer = () => resolve(null))))
    await act(async () => {
      syncStatus.setSocket({ connected: true, everConnected: true })
      void store.P.addTeam('Field crew')
      vi.advanceTimersByTime(SLOW_SAVE_MS)
    })
    expect(shown()?.dataset.snapshotNotice).toBe('slow')
    expect(shown()?.textContent).toContain('Saving is taking longer than usual')
    expect(shown()?.textContent).toContain(
      'Editing is paused until it finishes. 1 change is still saving.',
    )
    await act(async () => answer())
    expect(shown()).toBeNull()
  })
})

async function restartWithUnconfirmedChange() {
  const { P } = store
  localStorage.setItem(
    `qivo.unconfirmed.v1:${P.org.id}:${P.CURRENT_USER}:closed-page`,
    JSON.stringify([{ task: 'QN-3', what: 'title', id: '1', at: Date.now() }]),
  )
  page.note = null
  await act(async () => {
    const booted = store.initStore()
    await vi.waitFor(() => expect(subscribed).toBe(2))
    deliverLater(structuredClone(firstSnapshot))
    await booted
  })
}

describe('SnapshotNotice after a page closed with changes unconfirmed', () => {
  it('tells which change it could not confirm until dismissed', async () => {
    await restartWithUnconfirmedChange()
    expect(shown()?.dataset.snapshotNotice).toBe('unconfirmed')
    expect(shown()?.textContent).toContain(
      'Qivo closed before it could confirm 1 change to QN-3 (title). Check the task.',
    )
    expect(Object.keys(localStorage).filter((key) => key.startsWith('qivo.unconfirmed'))).toEqual(
      [],
    )
    await act(async () => button('Dismiss')?.click())
    expect(shown()).toBeNull()
  })
})

describe('asOfText', () => {
  it('names the day when the view went stale on an earlier one', () => {
    expect(asOfText(AS_OF.toISOString(), new Date(2026, 9, 16, 18))).toBe('14:32')
    expect(asOfText(AS_OF.toISOString(), new Date(2026, 9, 17, 9))).toBe('16 Oct, 14:32')
  })
})
