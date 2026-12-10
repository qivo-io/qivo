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
// where the request returns, a web address unless a test says otherwise
const request = vi.hoisted(() => ({
  returnsTo: { kind: 'web', origin: 'https://app.example.com' } as
    | { kind: 'web'; origin: string }
    | { kind: 'app'; linkType: string },
}))
// a request for both scopes, so the page shows the Allow changes checkbox
vi.mock('../store/planner', () => ({
  P: {
    getOAuthConnectionContext: async () => ({
      oauthQuery: 'sig=s',
      clientName: 'Example App',
      returnsTo: request.returnsTo,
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
  request.returnsTo = { kind: 'web', origin: 'https://app.example.com' }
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
  it.each([
    [
      'a web address by its origin',
      { kind: 'web', origin: 'https://app.example.com' },
      'Returns to https://app.example.com',
    ],
    [
      'an app link by its link type',
      { kind: 'app', linkType: 'claude://' },
      'Returns to an app on this device (claude://)',
    ],
  ] as const)('names %s', async (_, returnsTo, line) => {
    request.returnsTo = returnsTo
    await render(vi.fn())
    const shown = [...container.querySelectorAll('p')].map((p) => p.textContent)
    expect(shown.filter((text) => text?.startsWith('Returns to'))).toEqual([line])
  })
})

/* What the server answers a decision: Better Auth's callback, which its
   client then opens. */
const decided = (callback: string, accept: boolean) => ({
  data: {
    redirect: true,
    url: `${callback}?${accept ? 'code=c' : 'error=access_denied'}&state=s`,
  },
  error: null,
})

describe('the connect page after a decision that opens an app on this device', () => {
  it.each([
    [
      'Connect',
      true,
      'Approved. Go back to Example App to finish connecting.',
      'You can close this tab. If Example App did not open, start the connection again from it.',
    ],
    ['Cancel', false, 'Not connected.', 'You can close this tab.'],
  ])(
    'after %s says the connection is finished here and leaves no control',
    async (label, accept, lead, rest) => {
      request.returnsTo = { kind: 'app', linkType: 'claude://' }
      consent.mockResolvedValueOnce(decided(APP_CALLBACK, accept))
      await render(vi.fn())
      await act(async () => button(label).click())
      expect(consent).toHaveBeenCalledWith(expect.objectContaining({ accept }))
      const finished = await vi.waitFor(() => {
        const found = container.querySelector<HTMLElement>('[data-oauth-finished]')
        if (!found) throw new Error('no finished state')
        return found
      })
      expect([...finished.querySelectorAll('p')].map((p) => p.textContent)).toEqual([lead, rest])
      expect(document.activeElement).toBe(finished)
      expect(container.querySelectorAll('button, input')).toHaveLength(0)
      expect(container.textContent).not.toContain('Connecting…')
      // an approval keeps what it approved, a refusal approved nothing
      const organization = container.querySelector('[data-oauth-organization]')
      expect(organization?.textContent ?? null).toBe(accept ? 'Acme' : null)
      expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual(
        accept
          ? [
              'Read tasks, projects and planning you can access.',
              'Make changes allowed by your Qivo permissions.',
            ]
          : [],
      )
    },
  )

  it('keeps a web address on its way back, held, until the browser leaves', async () => {
    consent.mockResolvedValueOnce(decided(WEB_CALLBACK, true))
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
