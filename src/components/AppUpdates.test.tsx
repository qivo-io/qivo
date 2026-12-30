// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderInEnglish } from '../i18n/english.setup'
import { UPDATE_RELOAD_KEY } from '../lib/appUpdates'
import { beginUpdateBlock } from '../lib/updateSafety'
import { TooltipProvider } from './ui/tooltip'

/* The update notice of a production build whose version check answers with
   a newer build. With the tab's reload marker for that build, the tab has
   reloaded for it once already, so the update waits for Update now. */

vi.mock('../lib/pageHistory', () => ({ reloadPage: vi.fn() }))

let container: HTMLDivElement
let root: Root
// holds of the update that a failed test may leave, released after each
const holds: (() => void)[] = []
const holdUpdate = () => {
  const release = beginUpdateBlock()
  holds.push(release)
  return release
}
let online = true
let answers = true
const fetchVersion = vi.fn(async () => {
  if (!answers) throw new Error('offline')
  return {
    ok: true,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => ({ buildId: 'newer-build' }),
  }
})

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubEnv('PROD', true)
  vi.stubGlobal('__QIVO_BUILD_ID__', 'running-build')
  vi.stubGlobal('fetch', fetchVersion)
  fetchVersion.mockClear()
  online = true
  answers = true
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  for (const release of holds.splice(0)) release()
  await act(async () => root.unmount())
  container.remove()
  document.querySelector('[data-float-stack]')?.remove()
  sessionStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const notice = () => document.querySelector<HTMLElement>('[data-app-update]')
const button = (label: string) =>
  [...(notice()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label)
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
async function show() {
  const { AppUpdates } = await import('./AppUpdates')
  await renderInEnglish(
    root,
    <TooltipProvider>
      <AppUpdates />
    </TooltipProvider>,
  )
  // the version check answers
  await settle()
  expect(notice()).not.toBeNull()
}
async function hide() {
  const hideButton = button('Hide notice')
  if (!hideButton) throw new Error('the notice offers no Hide notice')
  await act(async () => hideButton.click())
  expect(notice()).toBeNull()
}
async function event(target: EventTarget, type: string) {
  await act(async () => {
    target.dispatchEvent(new Event(type, { bubbles: true }))
  })
}
/** A version check now, as a chunk that no longer exists starts one. */
async function check() {
  await event(window, 'vite:preloadError')
  await settle()
}

describe('hiding the update notice', () => {
  it('offers no Hide notice while Qivo is about to update by itself', async () => {
    await show()
    expect(notice()?.textContent).toContain('Qivo will update automatically in a moment.')
    expect(button('Hide notice')).toBeUndefined()
  })

  it('keeps a notice hidden while it asks for Update now hidden through a press', async () => {
    sessionStorage.setItem(UPDATE_RELOAD_KEY, 'running-build:newer-build')
    await show()
    expect(notice()?.textContent).toContain('Select Update now to update Qivo.')
    await hide()
    // a press holds the update while it lasts, as an edit does
    await event(document.body, 'pointerdown')
    expect(notice()).toBeNull()
    await event(window, 'pointerup')
    expect(notice()).toBeNull()
  })

  it('keeps a notice hidden during an edit hidden while a version check fails and answers again', async () => {
    const release = holdUpdate()
    await show()
    expect(notice()?.textContent).toContain('Finish or discard your edits.')
    await hide()
    answers = false
    await check()
    expect(notice()).toBeNull()
    answers = true
    await check()
    expect(fetchVersion).toHaveBeenCalledTimes(3)
    expect(notice()).toBeNull()
    await act(async () => release())
    expect(notice()?.textContent).toContain('Qivo will update automatically in a moment.')
  })

  it('shows a notice hidden during an edit again when the edit ends while Update now is required', async () => {
    sessionStorage.setItem(UPDATE_RELOAD_KEY, 'running-build:newer-build')
    const release = holdUpdate()
    await show()
    await hide()
    await act(async () => release())
    expect(notice()?.textContent).toContain('Select Update now to update Qivo.')
    expect(button('Update now')?.disabled).toBe(false)
  })

  it('keeps a hidden offline notice hidden through presses, until the connection is back', async () => {
    online = false
    await show()
    expect(notice()?.textContent).toContain('The update waits until the connection is back.')
    await hide()
    await event(document.body, 'pointerdown')
    await event(window, 'pointerup')
    expect(notice()).toBeNull()
    online = true
    await event(window, 'online')
    expect(notice()?.textContent).toContain('Qivo will update automatically in a moment.')
  })

  it('keeps a notice hidden while a field is focused hidden when Tab moves to the next field', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const name = document.createElement('input')
    const email = document.createElement('input')
    // beside the root's container, which the first render empties
    document.body.append(name, email)
    // a browser's focus: during focusout the page body is focused
    let active: Element = name
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => active })
    const move = async (from: Element, to: Element | null) => {
      await act(async () => {
        active = document.body
        from.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: to }))
      })
      if (!to) return
      await act(async () => {
        active = to
        to.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: from }))
      })
    }
    try {
      await show()
      expect(notice()?.textContent).toContain('Finish or discard your edits.')
      await hide()
      await move(name, email)
      expect(notice()).toBeNull()
      await move(email, null)
      expect(notice()?.textContent).toContain('Qivo will update automatically in a moment.')
    } finally {
      Reflect.deleteProperty(document, 'activeElement')
      name.remove()
      email.remove()
    }
  })
})
