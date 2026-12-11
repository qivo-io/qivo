// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UPDATE_RELOAD_KEY } from '../lib/appUpdates'
import { beginUpdateBlock } from '../lib/updateSafety'
import { TooltipProvider } from './ui/tooltip'

/* The update notice of a production build whose version check answers with
   a newer build. The tab's reload marker for that build says it reloaded
   for it once already, which makes the notice wait for Update now. */

vi.mock('../lib/pageHistory', () => ({ reloadPage: vi.fn() }))

let container: HTMLDivElement
let root: Root
let online = true

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubEnv('PROD', true)
  vi.stubGlobal('__QIVO_BUILD_ID__', 'running-build')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ buildId: 'newer-build' }),
    })),
  )
  online = true
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.querySelector('[data-float-stack]')?.remove()
  sessionStorage.clear()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const notice = () => document.querySelector<HTMLElement>('[data-app-update]')
async function show() {
  const { AppUpdates } = await import('./AppUpdates')
  await act(async () =>
    root.render(
      <TooltipProvider>
        <AppUpdates />
      </TooltipProvider>,
    ),
  )
  // the version check answers
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  expect(notice()).not.toBeNull()
}
async function hide() {
  const button = [...(notice()?.querySelectorAll('button') ?? [])].find(
    (element) => element.textContent === 'Hide notice',
  )
  if (!button) throw new Error('the notice offers no Hide notice')
  await act(async () => button.click())
}
async function event(target: EventTarget, type: string) {
  await act(async () => {
    target.dispatchEvent(new Event(type, { bubbles: true }))
  })
}

describe('hiding the update notice', () => {
  it('keeps the notice that waits for Update now hidden through presses on the page', async () => {
    sessionStorage.setItem(UPDATE_RELOAD_KEY, 'running-build:newer-build')
    await show()
    expect(notice()?.textContent).toContain('Select Update now to update Qivo.')
    // a press holds the update while it lasts, as an edit does
    await event(document.body, 'pointerdown')
    expect(notice()?.textContent).toContain('Finish or discard your edits.')
    await event(window, 'pointerup')
    await hide()
    expect(notice()).toBeNull()
    expect(document.querySelector('[data-float-slot="update"] [aria-live]')).not.toBeNull()
    await event(document.body, 'pointerdown')
    await event(window, 'pointerup')
    expect(notice()).toBeNull()
  })

  it('shows the hidden notice again when the connection drops', async () => {
    sessionStorage.setItem(UPDATE_RELOAD_KEY, 'running-build:newer-build')
    await show()
    await hide()
    online = false
    await event(window, 'offline')
    expect(notice()?.textContent).toContain('The update waits until the connection is back.')
  })

  it('shows a notice hidden during an edit again once Qivo can update by itself', async () => {
    const release = beginUpdateBlock()
    await show()
    expect(notice()?.textContent).toContain('Finish or discard your edits.')
    await hide()
    expect(notice()).toBeNull()
    await act(async () => release())
    expect(notice()?.textContent).toContain('Qivo will update automatically in a moment.')
  })
})
