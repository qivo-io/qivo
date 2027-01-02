// @vitest-environment jsdom
import { ConvexError } from 'convex/values'
import { createInstance } from 'i18next'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import german from '../i18n/locales/de/billing.json'
import english from '../i18n/locales/en/billing.json'
import { endClosing, playClosingAnimations } from '../lib/closingAnimation.setup'
import { isUpdateBlocked } from '../lib/updateSafety'
import { OrganizationDeletion } from './OrganizationDeletion'

/* Settings › General's Delete organization question as it closes. Cancel
   clears the typed confirmation and a finished request clears busy, so the
   closing dialog keeps what it showed open, and an opening starts empty.
   The scheduled deletion can arrive before the request's answer. The
   request is answered by hand. */

const server = vi.hoisted(() => ({
  requests: [] as {
    resolve: (value: null) => void
    reject: (cause: Error) => void
    args: unknown
  }[],
  // the organization's removal state, as its subscription delivers it
  state: {
    slug: 'northstar-labs',
    last_export_confirmed_at: null as string | null,
    deletion: null as null | {
      reason: 'requested'
      delete_after: string
      keep_available: boolean
    },
  },
  listeners: new Set<() => void>(),
}))
vi.mock('../lib/convex', () => ({
  convex: {
    action: (_ref: unknown, args: unknown) =>
      new Promise((resolve, reject) => server.requests.push({ resolve, reject, args })),
    mutation: (_ref: unknown, args: unknown) =>
      new Promise((resolve, reject) => server.requests.push({ resolve, reject, args })),
  },
}))
vi.mock('../lib/orgRemovalState', () => ({
  useOrgRemovalState: () => ({
    state: useSyncExternalStore(
      (listener) => {
        server.listeners.add(listener)
        return () => server.listeners.delete(listener)
      },
      () => server.state,
    ),
    refreshing: false,
  }),
}))
/** Delivers the scheduled deletion, or with `false` its stop, as the
    state's subscription does. */
const scheduleDeletion = (scheduled = true) =>
  act(async () => {
    server.state = {
      ...server.state,
      deletion: scheduled
        ? {
            reason: 'requested',
            delete_after: new Date(2026, 10, 25, 16, 20, 5).toISOString(),
            keep_available: true,
          }
        : null,
    }
    for (const listener of server.listeners) listener()
  })
vi.mock('../store/planner', () => ({ P: { cannotSaveText: () => null } }))

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  playClosingAnimations()
  server.requests.length = 0
  server.state = { ...server.state, deletion: null }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      <TooltipProvider>
        <OrganizationDeletion orgId="org-northstar" orgName="Northstar Labs" />
      </TooltipProvider>,
    ),
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const dialog = () => document.querySelector('[role="alertdialog"]')
const field = () => document.querySelector<HTMLInputElement>('[data-org-delete-confirm-input]')
const confirm = () => document.querySelector<HTMLButtonElement>('[data-org-delete-confirm]')
function button(name: string) {
  const found = [...document.querySelectorAll('button')].find((b) => b.textContent === name)
  if (!found) throw new Error(`missing ${name}`)
  return found
}
/** Puts `value` in the confirmation field, as typing or a paste does. */
async function fill(value: string) {
  const input = field()
  if (!input) throw new Error('missing the confirmation field')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
/** Opens the question and types the organization's address. */
async function askAndConfirm() {
  await act(async () => document.querySelector<HTMLElement>('[data-org-delete]')?.click())
  await fill('northstar-labs')
}

describe('the Delete organization question', () => {
  it('updates the deletion warning and retry message without losing the typed address on a language switch', async () => {
    const language = createInstance()
    await language.init({
      lng: 'en',
      resources: { en: { billing: english, common: {} }, de: { billing: german, common: {} } },
    })
    await act(async () =>
      root.render(
        <I18nextProvider i18n={language}>
          <TooltipProvider>
            <OrganizationDeletion orgId="org-northstar" orgName="Northstar Labs" />
          </TooltipProvider>
        </I18nextProvider>,
      ),
    )
    await askAndConfirm()
    await act(async () => confirm()?.click())
    await act(async () => server.requests[0].reject(new Error('Network unavailable')))
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(english.deleteFailed)
    await act(async () => {
      await language.changeLanguage('de')
    })
    expect(dialog()?.textContent).toContain('Northstar Labs löschen?')
    expect(dialog()?.textContent).toContain(german.deletionTerms)
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(german.deleteFailed)
    expect(field()?.value).toBe('northstar-labs')
    expect(confirm()?.disabled).toBe(false)
    expect(server.requests).toHaveLength(1)
  })

  it('says whether a saved export was confirmed, never that an export was made', async () => {
    const before = server.state
    await act(async () => document.querySelector<HTMLElement>('[data-org-delete]')?.click())
    expect(dialog()?.textContent).toContain('No saved export has been confirmed yet.')
    await act(async () => button('Cancel').click())
    await endClosing()
    await act(async () => {
      server.state = { ...before, last_export_confirmed_at: '2026-11-05T10:00:00.000Z' }
      for (const listener of server.listeners) listener()
    })
    await act(async () => document.querySelector<HTMLElement>('[data-org-delete]')?.click())
    expect(dialog()?.textContent).toMatch(/The last saved export was confirmed on .*2026\./)
    server.state = { ...server.state, last_export_confirmed_at: null }
  })

  it('keeps the typed address while it closes after Cancel, and a press then does nothing', async () => {
    await askAndConfirm()
    expect(confirm()?.disabled).toBe(false)
    await act(async () => button('Cancel').click())
    expect(dialog()?.getAttribute('data-state')).toBe('closed')
    expect(field()?.value).toBe('northstar-labs')
    expect(confirm()?.disabled).toBe(false)
    await act(async () => confirm()?.click())
    expect(server.requests).toHaveLength(0)
    await endClosing()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(document.querySelector('[data-org-delete]'))
    // the next question starts empty
    await act(async () => document.querySelector<HTMLElement>('[data-org-delete]')?.click())
    expect(field()?.value).toBe('')
  })

  it('holds back an app update while it is open, which would lose the typed address', async () => {
    expect(isUpdateBlocked()).toBe(false)
    await askAndConfirm()
    expect(isUpdateBlocked()).toBe(true)
    await act(async () => button('Cancel').click())
    expect(isUpdateBlocked()).toBe(false)
  })

  it('starts empty after a close even when the fading field took input', async () => {
    await act(async () => document.querySelector<HTMLElement>('[data-org-delete]')?.click())
    await fill('northstar-lab')
    await act(async () => button('Cancel').click())
    // a paste from the browser's Edit menu still reaches the focused field
    await fill('northstar-labs')
    await endClosing()
    await act(async () => document.querySelector<HTMLElement>('[data-org-delete]')?.click())
    expect(field()?.value).toBe('')
    expect(confirm()?.disabled).toBe(true)
  })

  it('keeps its busy button while it closes after the deletion is scheduled', async () => {
    await askAndConfirm()
    await act(async () => confirm()?.click())
    expect(server.requests).toEqual([
      {
        resolve: expect.any(Function),
        reject: expect.any(Function),
        args: { org_id: 'org-northstar', confirm: 'northstar-labs' },
      },
    ])
    expect(confirm()?.textContent).toBe('Deleting…')
    await act(async () => server.requests[0].resolve(null))
    expect(dialog()?.getAttribute('data-state')).toBe('closed')
    expect(field()?.value).toBe('northstar-labs')
    expect(confirm()?.textContent).toBe('Deleting…')
    expect(confirm()?.disabled).toBe(true)
    await endClosing()
    expect(dialog()).toBeNull()
  })

  it('stays while it deletes when the deletion arrives first, then fades and gives focus to its date', async () => {
    await askAndConfirm()
    await act(async () => confirm()?.click())
    await scheduleDeletion()
    expect(document.querySelector('[data-org-delete]')).toBeNull()
    expect(dialog()?.getAttribute('data-state')).toBe('open')
    expect(confirm()?.textContent).toBe('Deleting…')
    await act(async () => server.requests[0].resolve(null))
    expect(dialog()?.getAttribute('data-state')).toBe('closed')
    expect(confirm()?.textContent).toBe('Deleting…')
    await endClosing()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(document.querySelector('[data-org-deletion-date]'))
  })

  it("closes a question that waits for nothing when another admin's deletion arrives", async () => {
    await askAndConfirm()
    await scheduleDeletion()
    expect(dialog()?.getAttribute('data-state')).toBe('closed')
    expect(field()?.value).toBe('northstar-labs')
    await act(async () => confirm()?.click())
    expect(server.requests).toHaveLength(0)
    await endClosing()
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(document.querySelector('[data-org-deletion-date]'))
  })

  it('gives focus to its date when the deletion arrives after the answer and the close', async () => {
    await askAndConfirm()
    await act(async () => confirm()?.click())
    await act(async () => server.requests[0].resolve(null))
    await endClosing()
    expect(document.activeElement).toBe(document.querySelector('[data-org-delete]'))
    await scheduleDeletion()
    expect(document.activeElement).toBe(document.querySelector('[data-org-deletion-date]'))
    expect(document.activeElement?.textContent).toContain(' at 16:20:05 GMT')
  })

  it('drops a refusal that a lost answer left when the deletion arrives after all', async () => {
    await askAndConfirm()
    await act(async () => confirm()?.click())
    await act(async () =>
      server.requests[0].reject(new Error('Connection lost while action was in flight')),
    )
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      'The organization could not be deleted. Try again.',
    )
    await scheduleDeletion()
    expect(dialog()?.getAttribute('data-state')).toBe('closed')
    // the closing question still shows it
    expect(dialog()?.querySelector('[role="alert"]')).not.toBeNull()
    await endClosing()
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })
})

describe('Keep organization', () => {
  it('blocks a second stop, keeps focus and reports a refusal only in a toast', async () => {
    window.showToast = vi.fn()
    await scheduleDeletion()
    const keep = button('Keep organization')
    keep.focus()
    await act(async () => keep.click())
    expect(keep.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(keep)
    await act(async () => keep.click())
    expect(server.requests).toHaveLength(1)
    await act(async () =>
      server.requests[0].reject(new ConvexError({ code: 'rule', message: 'Subscribe first.' })),
    )
    expect(window.showToast).toHaveBeenCalledWith('Subscribe first.', 'error')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(document.querySelector('[data-org-keep]')?.textContent).toBe('Keep organization')
    expect(document.activeElement).toBe(keep)
    expect(keep.matches(':disabled, [aria-disabled="true"]')).toBe(false)
  })

  it('gives focus to Delete organization once the stopped deletion takes its button away', async () => {
    await scheduleDeletion()
    const keep = document.querySelector<HTMLButtonElement>('[data-org-keep]')
    keep?.focus()
    await act(async () => keep?.click())
    await act(async () => server.requests[0].resolve(null))
    expect(document.activeElement).toBe(keep)
    await scheduleDeletion(false)
    expect(document.activeElement).toBe(document.querySelector('[data-org-delete]'))
  })

  it('gives focus to Delete organization once its own write ends when the stop arrives first', async () => {
    await scheduleDeletion()
    const keep = document.querySelector<HTMLButtonElement>('[data-org-keep]')
    keep?.focus()
    await act(async () => keep?.click())
    await scheduleDeletion(false)
    // the write still runs, so the button that came back waits disabled
    const opener = document.querySelector<HTMLButtonElement>('[data-org-delete]')
    expect(opener?.disabled).toBe(true)
    expect(document.activeElement).toBe(document.body)
    await act(async () => server.requests[0].resolve(null))
    expect(document.activeElement).toBe(opener)
  })
})
