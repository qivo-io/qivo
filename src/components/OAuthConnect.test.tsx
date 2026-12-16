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
  personalAgents: undefined as { id: string; name: string }[] | undefined,
  canCreatePersonalAgent: false,
  organizationReadOnly: false,
}))
vi.mock('../store/planner', () => ({
  P: {
    getOAuthConnectionContext: async () => ({
      oauthQuery: `redirect_uri=${encodeURIComponent(request.redirectUri)}&sig=s`,
      clientName: 'Example App',
      redirectOrigin: request.redirectOrigin,
      profileId: 'ada',
      profileName: 'Ada',
      orgId: 'acme',
      orgName: 'Acme',
      personalAgents: request.personalAgents,
      canCreatePersonalAgent: request.canCreatePersonalAgent,
      organizationReadOnly: request.organizationReadOnly,
      scopes: ['qivo:read', 'qivo:write', 'offline_access'],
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
  request.personalAgents = undefined
  request.canCreatePersonalAgent = false
  request.organizationReadOnly = false
})

/* The button that reads `label`. */
function button(label: string) {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent === label)
  if (!found) throw new Error(`no button reads ${label}`)
  return found
}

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
  return { pressed, checkbox }
}

describe('the connect page when the person uses another account', () => {
  it('holds every control from the press until the sign-out reloads the page', async () => {
    request.personalAgents = [{ id: 'planner', name: 'Planner' }]
    request.canCreatePersonalAgent = true
    const signOut = vi.fn()
    const { pressed, checkbox } = await render(signOut)
    await act(async () => input('Create personal agent').click())
    await nameAgent('Review assistant')
    const controls = [
      pressed,
      button('Cancel'),
      button('Create and connect'),
      checkbox,
      input('Me (Ada)'),
      input('Planner (personal agent)'),
      input('Create personal agent'),
      input('Agent name'),
    ]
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

function input(label: string) {
  const control = [...container.querySelectorAll('label')].find(
    (element) => element.textContent?.trim() === label,
  )?.control
  if (!(control instanceof HTMLInputElement)) throw new Error(`Missing ${label}`)
  return control
}

async function nameAgent(name: string) {
  const field = input('Agent name')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, name)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function description(control: HTMLElement) {
  return document.getElementById(control.getAttribute('aria-describedby') ?? '')?.textContent
}

function approval() {
  const submission = consent.mock.lastCall?.[0]
  expect(submission.accept).toBe(true)
  const header = submission.fetchOptions.headers['X-Qivo-Connection']
  return JSON.parse(decodeURIComponent(header))
}

describe('choosing who the app connects as', () => {
  it('updates the name and Inbox as you type and switch to an existing agent', async () => {
    request.personalAgents = [{ id: 'planner', name: 'Planner' }]
    request.canCreatePersonalAgent = true
    consent.mockResolvedValueOnce(decided(WEB_CALLBACK, 'code'))
    await render(vi.fn())
    expect(description(input('Me (Ada)'))).toBe(
      'Your name will appear in task history. Messages go to your Inbox.',
    )
    await act(async () => input('Create personal agent').click())
    expect(description(input('Agent name'))).toBe('Enter a name for your personal agent.')
    await nameAgent('  Release   writer  ')
    expect(description(input('Agent name'))).toBe(
      'Release writer will appear in task history and use its own Inbox.',
    )
    await act(async () => input('Planner (personal agent)').click())
    expect(description(input('Planner (personal agent)'))).toBe(
      'Planner will appear in task history and use its own Inbox.',
    )
    await act(async () => button('Connect').click())
    expect(approval()).toEqual({
      kind: 'agent',
      agentId: 'planner',
      name: 'Planner',
      profileId: 'ada',
      orgId: 'acme',
    })
  })

  it('approves as the signed-in person by default even when an agent matches the app name', async () => {
    request.personalAgents = [{ id: 'matching', name: 'Example App' }]
    request.canCreatePersonalAgent = true
    consent.mockResolvedValueOnce(decided(WEB_CALLBACK, 'code'))
    await render(vi.fn())
    expect(input('Me (Ada)').checked).toBe(true)
    expect(input('Example App (personal agent)').checked).toBe(false)
    expect(container.textContent).toContain('MCP access → Connected apps')
    await act(async () => button('Connect').click())
    expect(approval()).toEqual({ kind: 'me', profileId: 'ada', orgId: 'acme' })
  })

  it('at the limit can still approve a read-only connection as an existing agent', async () => {
    request.personalAgents = [
      { id: 'review', name: 'Reviewer' },
      { id: 'plan', name: 'Planner' },
      { id: 'reports', name: 'Reporter' },
    ]
    request.redirectUri = APP_CALLBACK
    consent.mockResolvedValueOnce(decided(APP_CALLBACK, 'code'))
    const { checkbox } = await render(vi.fn())
    expect(container.textContent).toContain('3 personal agents')
    expect(container.textContent).not.toContain('This organization is read-only')
    expect(container.textContent).not.toContain('Create personal agent')
    await act(async () => input('Planner (personal agent)').click())
    expect(description(checkbox)).toBe('Make changes allowed by your Qivo permissions.')
    expect(container.textContent).toContain('Under Personal agents, select the agent’s name')
    expect(container.textContent).not.toContain('MCP access → Connected apps')
    await act(async () => checkbox.click())
    expect(description(checkbox)).toBe('This connection will be read-only.')
    await act(async () => button('Connect').click())
    expect(approval()).toEqual({
      kind: 'agent',
      agentId: 'plan',
      name: 'Planner',
      profileId: 'ada',
      orgId: 'acme',
    })
    expect(consent.mock.lastCall?.[0].scope).toBe('qivo:read offline_access')
    expect(container.textContent).toContain('Planner (personal agent)')
    expect(container.textContent).toContain('Under Personal agents, select the agent’s name')
    expect(container.textContent).not.toContain('Reviewer')
  })

  it('distinguishes lookalike names through approval and sends the selected ID and original name', async () => {
    const scout = { id: '607dd08d-27f3-4f3d-b8e9-6d3fcf4f64ef', name: 'Scout\u2060' }
    request.personalAgents = [
      scout,
      { id: '5128ba71-32d8-427e-bb4f-925b13434bb1', name: 'Scout' },
      { id: 'another', name: 'Scout (607dd08d)' },
    ]
    request.redirectUri = APP_CALLBACK
    consent.mockResolvedValueOnce(decided(APP_CALLBACK, 'code'))
    await render(vi.fn())
    expect(input('Scout (5128ba71) (personal agent)').checked).toBe(false)
    expect(input('Scout (607dd08d) (personal agent)').checked).toBe(false)
    const choice = input('Scout\u2060 (607dd08d-27f3) (personal agent)')
    await act(async () => choice.click())
    expect(description(choice)).toBe(
      `${scout.name} will appear in task history and use its own Inbox.`,
    )
    await act(async () => button('Connect').click())
    expect(approval()).toEqual({
      kind: 'agent',
      agentId: scout.id,
      name: scout.name,
      profileId: 'ada',
      orgId: 'acme',
    })
    expect(container.textContent).toContain(
      'Approved as Scout\u2060 (607dd08d-27f3) (personal agent)',
    )
  })

  it('does not request creation when naming an agent and cancelling', async () => {
    request.personalAgents = []
    request.canCreatePersonalAgent = true
    consent.mockResolvedValueOnce(decided(APP_CALLBACK, 'error=access_denied'))
    await render(vi.fn())
    await act(async () => input('Create personal agent').click())
    expect(button('Create and connect').disabled).toBe(true)
    await nameAgent('A'.repeat(81))
    expect(button('Create and connect').disabled).toBe(true)
    await nameAgent('Review assistant')
    expect(button('Create and connect').disabled).toBe(false)
    expect(consent).not.toHaveBeenCalled()
    await act(async () => button('Cancel').click())
    expect(consent).toHaveBeenCalledOnce()
    expect(consent.mock.lastCall?.[0].accept).toBe(false)
    expect(consent.mock.lastCall?.[0].fetchOptions?.headers?.['X-Qivo-Connection']).toBeUndefined()
    expect(container.textContent).toContain('Connection request declined.')
  })

  it('shows Cancelling on Cancel while returning to the web app from agent creation', async () => {
    request.personalAgents = []
    request.canCreatePersonalAgent = true
    consent.mockResolvedValueOnce(decided(WEB_CALLBACK, 'error=access_denied'))
    await render(vi.fn())
    await act(async () => input('Create personal agent').click())
    await nameAgent('Review assistant')
    await act(async () => button('Cancel').click())
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'Returning to Example App…',
    )
    expect(button('Cancelling…').disabled).toBe(true)
    expect(button('Create and connect').disabled).toBe(true)
  })

  it('keeps a refused agent name editable and approves only the corrected name on retry', async () => {
    request.personalAgents = []
    request.canCreatePersonalAgent = true
    request.redirectUri = APP_CALLBACK
    const message = 'You already have an agent with this name. Choose another name.'
    consent
      .mockResolvedValueOnce({ error: { error: 'access_denied', error_description: message } })
      .mockResolvedValueOnce(decided(APP_CALLBACK, 'code'))
    await render(vi.fn())
    await act(async () => input('Create personal agent').click())
    await nameAgent('Atlas')
    await act(async () => button('Create and connect').click())
    expect(approval()).toEqual({ kind: 'create', name: 'Atlas', profileId: 'ada', orgId: 'acme' })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(message)
    expect(document.activeElement).toBe(container.querySelector('[role="alert"]'))
    expect(input('Agent name').value).toBe('Atlas')
    await nameAgent('  Atlas   Writer  ')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await act(async () => button('Create and connect').click())
    expect(approval()).toEqual({
      kind: 'create',
      name: 'Atlas Writer',
      profileId: 'ada',
      orgId: 'acme',
    })
    expect(container.textContent).toContain('Created and approved as Atlas Writer (personal agent)')
    expect(container.textContent).toContain('Under Personal agents, select the agent’s name')
    expect(container.textContent).toContain('Go back to Example App to finish connecting.')
  })

  it('keeps an unavailable choice until the person picks a different identity', async () => {
    request.personalAgents = [{ id: 'review', name: 'Reviewer' }]
    const message = 'This personal agent is no longer available. Choose another identity.'
    consent
      .mockResolvedValueOnce({ error: { error: 'access_denied', error_description: message } })
      .mockResolvedValueOnce(decided(WEB_CALLBACK, 'code'))
    await render(vi.fn())
    await act(async () => input('Reviewer (personal agent)').click())
    await act(async () => button('Connect').click())
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(message)
    expect(input('Reviewer (personal agent)').checked).toBe(true)
    expect(consent).toHaveBeenCalledOnce()
    await act(async () => input('Me (Ada)').click())
    expect(container.querySelector('[role="alert"]')).toBeNull()
    await act(async () => button('Connect').click())
    expect(approval()).toEqual({ kind: 'me', profileId: 'ada', orgId: 'acme' })
  })
})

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
              'Renew access automatically.',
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

it.each([0, 1, 3])(
  'explains the read-only restriction with %i personal agents and keeps the available choices',
  async (count) => {
    request.personalAgents = ['Planner', 'Writer', 'Editor']
      .slice(0, count)
      .map((name) => ({ id: name.toLowerCase(), name }))
    request.canCreatePersonalAgent = false
    request.organizationReadOnly = true
    await render(vi.fn())
    expect(container.textContent).toContain('This organization is read-only')
    expect(container.textContent).not.toContain('Create personal agent')
    expect(input('Me (Ada)').checked).toBe(true)
    if (count) expect(input('Planner (personal agent)').disabled).toBe(false)
    if (count === 3) expect(container.textContent).toContain('3 personal agents')
  },
)
