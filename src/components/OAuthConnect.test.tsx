// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { OAuthConnect } from './OAuthConnect'

/* The connect page. AuthGate passes a sign-out that reloads the page when
   it ends (AuthGate.test.tsx drives it through the gate). */

// what the server answers Connect and Cancel
const consent = vi.hoisted(() => vi.fn())
vi.mock('../lib/auth', () => ({ authClient: { oauth2: { consent } } }))
// what the server names after "Returns to", a web address unless a test says otherwise
const request = vi.hoisted(() => ({
  redirectOrigin: 'https://app.example.com',
  // the redirect URI the app registered, as the signed request holds it
  redirectUri: 'https://app.example.com/callback',
}))
// a request for both scopes, so the page shows the Allow changes checkbox
vi.mock('../store/planner', () => ({
  P: {
    getOAuthConnectionContext: async () => ({
      oauthQuery: `redirect_uri=${encodeURIComponent(request.redirectUri)}&sig=s`,
      clientName: 'Example App',
      redirectOrigin: request.redirectOrigin,
      profileName: 'Ada',
      orgName: 'Acme',
      scopes: ['qivo:read', 'qivo:write'],
    }),
  },
}))

const WEB_CALLBACK = 'https://app.example.com/callback'
const APP_CALLBACK = 'claude://claude.ai/mcp-auth-callback/sdk'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  consent.mockReset()
  request.redirectOrigin = 'https://app.example.com'
  request.redirectUri = WEB_CALLBACK
})

/* The button that reads `label`. */
function button(label: string) {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent === label)
  if (!found) throw new Error(`no button reads ${label}`)
  return found
}

/* Opens the page with the sign-out `onUseAnotherAccount` and returns its
   switch button and every control the sign-out holds. */
async function render(onUseAnotherAccount: () => void) {
  await act(async () =>
    root.render(
      <TooltipProvider>
        <OAuthConnect oauthQuery="sig=s" onUseAnotherAccount={onUseAnotherAccount} />
      </TooltipProvider>,
    ),
  )
  const pressed = await vi.waitFor(() => button('Use another account'))
  const checkbox = container.querySelector<HTMLButtonElement>('#oauth-allow-changes')
  if (!checkbox) throw new Error('no Allow changes checkbox')
  return { pressed, controls: [pressed, button('Cancel'), button('Connect'), checkbox] }
}

describe('the connect page when the person uses another account', () => {
  it('holds every control from the press until the sign-out reloads the page', async () => {
    const signOut = vi.fn()
    const { pressed, controls } = await render(signOut)
    await act(async () => pressed.click())
    expect(signOut).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(pressed.textContent).toBe('Signing out…')
    for (const c of controls) expect(c.disabled, c.id || c.textContent || '').toBe(true)
  })
})

describe('the connect page when its request ran out while it was open', () => {
  it('says that the request is invalid or expired when the person presses Connect', async () => {
    const sentence = 'This connection request is invalid or expired. Reconnect from your app.'
    consent.mockResolvedValueOnce({
      data: null,
      error: {
        status: 400,
        statusText: 'Bad Request',
        error: 'invalid_request',
        error_description: sentence,
      },
    })
    await render(vi.fn())
    await act(async () => button('Connect').click())
    expect(consent).toHaveBeenCalledOnce()
    await vi.waitFor(() =>
      expect(container.querySelector('[role="alert"]')?.textContent).toBe(sentence),
    )
  })
})

describe('the line that says where the connection returns', () => {
  it('shows what the server names, an app link by its link type', async () => {
    request.redirectOrigin = 'an app on this device (claude://)'
    await render(vi.fn())
    const shown = [...container.querySelectorAll('p')].map((p) => p.textContent)
    expect(shown.filter((text) => text?.startsWith('Returns to'))).toEqual([
      'Returns to an app on this device (claude://)',
    ])
  })
})

/* What the server answers a decision, built as Better Auth's provider builds
   the callback from the registered redirect URI, which its client then
   opens: an approval sets `code`, replacing one the app registered, and a
   refusal or failure appends `error` after the app's own query. */
function decided(registered: string, result: string) {
  const callback = new URL(registered)
  if (result === 'code') {
    callback.searchParams.set('code', 'c')
    callback.searchParams.set('state', 's')
  } else {
    const added = `${result}&error_description=d&state=s`
    callback.search = callback.search ? `${callback.search}&${added}` : added
  }
  return { data: { redirect: true, url: callback.href }, error: null }
}

const APPROVED = [
  'Approved. Go back to Example App to finish connecting.',
  'You can close this tab. If Example App did not open, start the connection again from it.',
]
const DECLINED = ['Connection request declined.', 'You can close this tab.']
const FAILED = [
  'Could not complete this connection. Return to your app and try again.',
  'You can close this tab.',
]

describe('the connect page after a decision that opens an app on this device', () => {
  it.each([
    ['Connect', APP_CALLBACK, 'code', APPROVED],
    ['Cancel', APP_CALLBACK, 'error=access_denied', DECLINED],
    // an approval the server turned into an error, which the app receives
    ['Connect', APP_CALLBACK, 'error=invalid_target', FAILED],
    // an app whose registered callback holds a code or an error of its own
    ['Cancel', `${APP_CALLBACK}?code=own`, 'error=access_denied', DECLINED],
    ['Connect', `${APP_CALLBACK}?code=own`, 'error=invalid_target', FAILED],
    ['Connect', `${APP_CALLBACK}?code=own`, 'code', APPROVED],
    ['Connect', `${APP_CALLBACK}?error=`, 'code', APPROVED],
    ['Connect', `${APP_CALLBACK}?error=`, 'error=invalid_target', FAILED],
  ])(
    'after %s for %s answered %s says how the request ended and leaves no control',
    async (label, registered, result, texts) => {
      const approved = texts === APPROVED
      request.redirectUri = registered
      consent.mockResolvedValueOnce(decided(registered, result))
      await render(vi.fn())
      await act(async () => button(label).click())
      expect(consent).toHaveBeenCalledWith(expect.objectContaining({ accept: label === 'Connect' }))
      const finished = await vi.waitFor(() => {
        const found = container.querySelector<HTMLElement>('[data-oauth-finished]')
        if (!found) throw new Error('no finished state')
        return found
      })
      expect([...finished.querySelectorAll('p')].map((p) => p.textContent)).toEqual(texts)
      expect(document.activeElement).toBe(finished)
      expect(container.querySelectorAll('button, input')).toHaveLength(0)
      expect(container.textContent).not.toContain('Connecting…')
      // an approval keeps what it approved, any other end approved nothing
      const organization = container.querySelector('[data-oauth-organization]')
      expect(organization?.textContent ?? null).toBe(approved ? 'Acme' : null)
      expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual(
        approved
          ? [
              'Read tasks, projects and planning you can access.',
              'Make changes allowed by your Qivo permissions.',
            ]
          : [],
      )
    },
  )

  it('keeps a web address on its way back, held, until the browser leaves', async () => {
    consent.mockResolvedValueOnce(decided(WEB_CALLBACK, 'code'))
    await render(vi.fn())
    await act(async () => button('Connect').click())
    await vi.waitFor(() =>
      expect(container.querySelector('[role="status"]')?.textContent).toBe(
        'Returning to Example App…',
      ),
    )
    expect(container.querySelector('[data-oauth-finished]')).toBeNull()
    expect(button('Connecting…').disabled).toBe(true)
    expect(button('Cancel').disabled).toBe(true)
  })
})
