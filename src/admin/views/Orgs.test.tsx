// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createAppI18n } from '@/i18n'
import { setAppI18n } from '@/i18n/active'
import type { OrgDetail, OrgRow } from '../api'

/* An organization's page: a member's recovery refusal is announced in the
   People section, and break-glass access reports its own outcome beside its
   form, whatever recovery request is newer. Convex answers the reads at
   once and holds back the answers a test names. */

const ORG: OrgRow = {
  id: 'o-pine',
  name: 'Pine Studio',
  created_at: '2026-01-01T00:00:00.000Z',
  plan: null,
  is_free: false,
  seats: null,
  renewal_date: null,
  member_count: 3,
  guest_count: 0,
  login_count: 1,
  team_count: 0,
  project_count: 0,
  issue_count: 0,
  last_activity: null,
  approx_bytes: 0,
}

const DETAIL: OrgDetail = {
  org: { id: ORG.id, name: ORG.name, created_at: ORG.created_at },
  billing: null,
  members: [
    {
      profile_id: 'p-sam',
      name: 'Sam',
      email: 'sam@pine.test',
      org_role: 'user',
      kind: 'person',
      active: true,
      has_login: false,
      last_sign_in_at: null,
      banned_until: null,
      created_at: '2026-01-01T00:00:00.000Z',
      invite: { sent: false, at: '2026-01-02T00:00:00.000Z' },
      own_login: false,
      sign_in_method: 'google',
    },
    {
      profile_id: 'p-ada',
      name: 'Ada',
      email: 'ada@pine.test',
      org_role: 'admin',
      kind: 'person',
      active: true,
      has_login: true,
      last_sign_in_at: null,
      banned_until: null,
      created_at: '2026-01-01T00:00:00.000Z',
      invite: null,
      own_login: false,
    },
    {
      profile_id: 'p-relay',
      name: 'Relay',
      email: null,
      org_role: 'user',
      kind: 'agent',
      active: false,
      has_login: false,
      last_sign_in_at: null,
      banned_until: null,
      created_at: '2026-01-01T00:00:00.000Z',
      invite: null,
      own_login: false,
    },
  ],
  teams: [],
}

type Answer = { resolve: (value: unknown) => void; reject: (error: Error) => void }
const server = vi.hoisted(() => ({
  held: new Map<string, Answer | null>(),
  action: vi.fn(),
  mutate: vi.fn<(ref: Parameters<typeof getFunctionName>[0], args: unknown) => Promise<null>>(),
  query: vi.fn<(ref: Parameters<typeof getFunctionName>[0], args: unknown) => Promise<string>>(
    () => new Promise(() => {}),
  ),
}))
vi.mock('../../lib/convex', () => ({ convex: { query: server.query } }))
vi.mock('../convex', () => ({
  sendMutation: server.mutate,
  beginChange: vi.fn(),
  runAction: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref)
    server.action(name, args)
    if (name === 'adminStats:listOrgs')
      return [
        ORG,
        { ...ORG, id: 'o-oak', name: 'Oak', plan: 'Free', is_free: true },
        { ...ORG, id: 'o-elm', name: 'Elm', plan: 'Kostenlos' },
        { ...ORG, id: 'o-ash', name: 'Ash', plan: 'Kostenlos (kostenpflichtiger Tarif)' },
      ]
    if (server.held.has(name))
      return new Promise((resolve, reject) => server.held.set(name, { resolve, reject }))
    if (name === 'adminPeople:orgDetail') return DETAIL
    throw new Error(`unexpected action ${name}`)
  },
}))

let root: Root
let host: HTMLDivElement
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const { Orgs } = await import('./Orgs')
  await act(async () =>
    root.render(
      <TooltipProvider>
        <Orgs />
      </TooltipProvider>,
    ),
  )
  const row = [...host.querySelectorAll('tbody tr')].find((r) => r.textContent?.includes(ORG.name))
  await act(async () => (row as HTMLElement | undefined)?.click())
})
afterEach(() => {
  server.action.mockClear()
  server.mutate.mockReset()
  server.query.mockReset()
  server.held.clear()
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

/** Holds back the answer to the next call of action `name`. */
const hold = (name: string) => server.held.set(name, null)
/** Gives the answer held back for action `name`. */
const answer = (name: string, give: (answer: Answer) => void) =>
  act(async () => {
    const held = server.held.get(name)
    if (!held) throw new Error(`no call held for ${name}`)
    server.held.delete(name)
    give(held)
  })
const button = (within: Element, label: string) => {
  const found = [...within.querySelectorAll('button')].find((b) => b.textContent?.startsWith(label))
  if (found === undefined) throw new Error(`no ${label} button`)
  return found
}
const people = () => host.querySelector('[data-org-people]') as Element
const breakGlass = () =>
  [...host.querySelectorAll('form')].find((f) =>
    f.querySelector('[aria-label="Break-glass account email"]'),
  )?.parentElement as Element

/** Types `email` into the break-glass form and submits it. */
async function submitBreakGlass(email: string) {
  const input = breakGlass().querySelector('input') as HTMLInputElement
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    set?.call(input, email)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button(breakGlass(), 'Create').click())
}

it('finds the Turkish plan label and still ignores ASCII case in organization names', async () => {
  const url = location.href
  try {
    history.replaceState(null, '', '/admin')
    setAppI18n(await createAppI18n(['tr']))
    await act(async () => button(host, '← All organizations').click())
    const input = host.querySelector('input')!
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    const namesFor = async (query: string) => {
      await act(async () => {
        set?.call(input, query)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      return [...host.querySelectorAll('tbody tr')].map((row) => row.children[0].textContent)
    }
    expect(await namesFor('PINE')).toEqual(['Pine Studio'])
    expect(await namesFor('ÜCRETSİZ')).toEqual(['Oak'])
  } finally {
    setAppI18n(undefined)
    history.replaceState(null, '', url)
  }
})

it('keeps Free selected and distinguishes a paid plan with its translated name', async () => {
  const url = location.href
  try {
    history.replaceState(null, '', '/admin')
    const i18n = await createAppI18n(['es'])
    setAppI18n(i18n)
    await act(async () => button(host, '← All organizations').click())
    const select = host.querySelector<HTMLSelectElement>(
      '[aria-label="Filtrar organizaciones por plan"]',
    )!
    const labels = () =>
      [...host.querySelectorAll('tbody tr')].map((row) => row.children[1].textContent)
    expect(labels()).toEqual([
      'Kostenlos (kostenpflichtiger Tarif)',
      'Kostenlos',
      'Gratis',
      'Sin plan',
    ])
    await act(async () => {
      select.value = [...select.options].find((option) => option.text === 'Gratis')!.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(labels()).toEqual(['Gratis'])
    await act(async () => {
      await i18n.changeLanguage('de')
    })
    expect(labels()).toEqual(['Kostenlos'])
    expect(host.querySelector('tbody')?.textContent).toContain('Oak')
    const paid = [...select.options].find(
      (option) => option.text === 'Kostenlos (kostenpflichtiger Tarif)',
    )
    if (!paid) throw new Error('missing paid plan option')
    expect(new Set([...select.options].map((option) => option.text)).size).toBe(select.length)
    expect(select.selectedOptions[0].text).toBe('Kostenlos')
    await act(async () => {
      select.value = paid.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(labels()).toEqual(['Kostenlos (kostenpflichtiger Tarif)'])
    expect(host.querySelector('tbody')?.textContent).toContain('Elm')
  } finally {
    setAppI18n(undefined)
    history.replaceState(null, '', url)
  }
})

describe("an organization's page", () => {
  it('updates a refused break-glass request in place without losing the email', async () => {
    const url = location.href
    try {
      history.replaceState(null, '', '/admin')
      const i18n = await createAppI18n(['en'])
      setAppI18n(i18n)
      const form = breakGlass()
      hold('adminAuth:createBreakGlass')
      await submitBreakGlass('ada@pine.test')
      await answer('adminAuth:createBreakGlass', (held) =>
        held.reject(
          new ConvexError({ code: 'conflict', reason: 'member_exists', message: 'duplicate' }),
        ),
      )
      const refusal = () => form.querySelector('[role="alert"]')?.textContent
      expect(refusal()).toBe('a member with that email already exists')
      await act(async () => {
        await i18n.changeLanguage('de')
      })
      expect(refusal()).toBe('Es gibt bereits ein Mitglied mit dieser E-Mail-Adresse.')
      expect(form.querySelector('input')?.value).toBe('ada@pine.test')
    } finally {
      setAppI18n(undefined)
      history.replaceState(null, '', url)
    }
  })

  it('sends the displayed invitation when cancelling and shows a refusal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      server.mutate.mockRejectedValueOnce(new Error('Recipient changed.'))
      await act(async () => button(people(), 'Cancel invite').click())
      vi.advanceTimersByTime(1000)
      await act(async () => button(people(), 'Click again to cancel').click())
      const [ref, args] = server.mutate.mock.calls[0]
      expect(getFunctionName(ref)).toBe('adminOrgs:cancelInvite')
      expect(args).toEqual({
        profile_id: 'p-sam',
        expected: {
          name: 'Sam',
          email: 'sam@pine.test',
          org_role: 'user',
          active: true,
          sign_in_method: 'google',
        },
      })
      expect(people().querySelector('[role="alert"]')?.textContent).toBe('Recipient changed.')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([{ email: 'alex@pine.test' }, { sign_in_method: 'any' }])(
    'requires a fresh confirmation when another row refreshes the invitation with %o',
    async (change) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      try {
        const role = people().querySelector<HTMLSelectElement>('[aria-label="Role for Relay"]')!
        server.mutate.mockResolvedValue(null)
        hold('adminPeople:orgDetail')
        await act(async () => {
          role.value = 'viewer'
          role.dispatchEvent(new Event('change', { bubbles: true }))
        })
        const cancel = button(people(), 'Cancel invite')
        cancel.focus()
        await act(async () => cancel.click())
        expect(cancel.textContent).toBe('Click again to cancel')
        vi.advanceTimersByTime(1000)
        await answer('adminPeople:orgDetail', (held) =>
          held.resolve({
            ...DETAIL,
            members: [
              { ...DETAIL.members[0], ...change },
              DETAIL.members[1],
              { ...DETAIL.members[2], org_role: 'viewer' },
            ],
          }),
        )
        expect(document.activeElement).toBe(cancel)
        expect(cancel.textContent).toBe('Cancel invite')
        await act(async () => cancel.click())
        expect(server.mutate).toHaveBeenCalledTimes(1)
        expect(cancel.textContent).toBe('Click again to cancel')
        vi.advanceTimersByTime(1000)
        await act(async () => cancel.click())
        const [ref, args] = server.mutate.mock.calls[1]
        expect(getFunctionName(ref)).toBe('adminOrgs:cancelInvite')
        expect(args).toMatchObject({ profile_id: 'p-sam', expected: change })
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('discards an open role choice when another row reloads a replacement invitee', async () => {
    const roleFor = (name: string) =>
      people().querySelector<HTMLSelectElement>(`[aria-label="Role for ${name}"]`)!
    const choose = (select: HTMLSelectElement, value: string) =>
      act(async () => {
        select.value = value
        select.dispatchEvent(new Event('change', { bubbles: true }))
      })
    server.mutate.mockResolvedValue(null)
    hold('adminPeople:orgDetail')
    await choose(roleFor('Relay'), 'viewer')
    const original = roleFor('Sam')
    original.focus()
    await answer('adminPeople:orgDetail', (held) =>
      held.resolve({
        ...DETAIL,
        members: [
          { ...DETAIL.members[0], email: 'alex@pine.test' },
          DETAIL.members[1],
          { ...DETAIL.members[2], org_role: 'viewer' },
        ],
      }),
    )
    await choose(original, 'admin')
    expect(server.mutate).toHaveBeenCalledTimes(1)
    const current = roleFor('Sam')
    expect(current.closest('tr')?.textContent).toContain('alex@pine.test')
    expect(current.value).toBe('user')
    expect(document.activeElement).toBe(current)
    await choose(current, 'admin')
    const [ref, args] = server.mutate.mock.calls[1]
    expect(getFunctionName(ref)).toBe('adminOrgs:setMemberRole')
    expect(args).toMatchObject({
      profile_id: 'p-sam',
      role: 'admin',
      expected: { email: 'alex@pine.test' },
    })
  })

  it('sends the displayed invitation with a role change and rolls back a refusal', async () => {
    const role = people().querySelector<HTMLSelectElement>('[aria-label="Role for Sam"]')
    if (!role) throw new Error('Missing role control')
    server.mutate.mockRejectedValueOnce(new Error('Recipient changed.'))
    await act(async () => {
      role.value = 'admin'
      role.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const [ref, args] = server.mutate.mock.calls[0]
    expect(getFunctionName(ref)).toBe('adminOrgs:setMemberRole')
    expect(args).toEqual({
      profile_id: 'p-sam',
      role: 'admin',
      expected: {
        name: 'Sam',
        email: 'sam@pine.test',
        org_role: 'user',
        active: true,
        sign_in_method: 'google',
      },
    })
    expect(role.value).toBe('user')
    expect(people().querySelector('[role="alert"]')?.textContent).toBe('Recipient changed.')
  })

  it('resends only to the displayed address and returns focus after a refusal', async () => {
    const resend = button(people(), 'Resend invite')
    hold('adminOrgs:resendInvite')
    resend.focus()
    await act(async () => resend.click())
    expect(resend.disabled).toBe(true)
    await act(async () => resend.click())
    expect(server.action.mock.calls.filter(([name]) => name === 'adminOrgs:resendInvite')).toEqual([
      ['adminOrgs:resendInvite', { profile_id: 'p-sam', expected_email: 'sam@pine.test' }],
    ])
    await answer('adminOrgs:resendInvite', (held) => held.reject(new Error('Recipient changed.')))
    expect(people().querySelector('[role="alert"]')?.textContent).toBe('Recipient changed.')
    expect(resend.disabled).toBe(false)
    expect(document.activeElement).toBe(resend)
  })

  it('offers no resend for a pending invitation without a displayed address', async () => {
    await act(async () => button(host, '← All organizations').click())
    hold('adminPeople:orgDetail')
    await act(async () => button(host, ORG.name).click())
    await answer('adminPeople:orgDetail', (held) =>
      held.resolve({
        ...DETAIL,
        members: [{ ...DETAIL.members[0], email: null, invite: null }],
      }),
    )
    expect(button(people(), 'Edit').disabled).toBe(false)
    expect(people().textContent).not.toContain('Resend invite')
  })

  it('focuses the locked role after promoting the only active admin', async () => {
    const role = people().querySelector<HTMLSelectElement>('[aria-label="Role for Sam"]')!
    server.mutate.mockResolvedValueOnce(null)
    hold('adminPeople:orgDetail')
    await act(async () => {
      role.focus()
      role.value = 'admin'
      role.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await answer('adminPeople:orgDetail', (held) =>
      held.resolve({
        ...DETAIL,
        members: DETAIL.members.map((member) => {
          if (member.name === 'Sam') return { ...member, org_role: 'admin' }
          if (member.name === 'Ada') return { ...member, active: false }
          return member
        }),
      }),
    )
    const locked = people().querySelector('[data-locked-role]')
    expect(locked?.closest('tr')?.textContent).toContain('Sam')
    expect(document.activeElement).toBe(locked)
  })

  it('copies the failed invitation for the displayed recipient and never shows the link on failure', async () => {
    const link = 'https://app.example.test/app#signin?invite=abc123'
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    server.query.mockResolvedValue(link)
    const copy = button(people(), 'Copy sign-up link')
    await act(async () => copy.click())
    expect(writeText).toHaveBeenCalledWith(link)
    const [ref, args] = server.query.mock.calls[server.query.mock.calls.length - 1]
    expect(getFunctionName(ref)).toBe('adminOrgs:inviteLink')
    expect(args).toEqual({
      profile_id: 'p-sam',
      email: 'sam@pine.test',
      at: '2026-01-02T00:00:00.000Z',
    })
    expect(copy.textContent).toBe('Copied')
    await act(async () => copy.click())
    expect(people().querySelector('[role="alert"]')?.textContent).toContain('Could not copy')
    expect(host.innerHTML).not.toContain(link)
    expect(copy.textContent).toBe('Copy sign-up link')
  })

  it('leaves the clipboard untouched when the invitation is no longer available', async () => {
    const writeText = vi.fn()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    server.query.mockRejectedValueOnce(new Error('invitation not found'))
    await act(async () => button(people(), 'Copy sign-up link').click())
    expect(writeText).not.toHaveBeenCalled()
    expect(people().querySelector('[role="alert"]')?.textContent).toContain('invitation not found')
  })

  it('starts the clipboard write on click but discards a late link after leaving People', async () => {
    class Item {
      data: Record<string, Promise<Blob>>
      constructor(data: Record<string, Promise<Blob>>) {
        this.data = data
      }
    }
    const write = vi.fn(async ([item]: Item[]) => {
      await item.data['text/plain']
    })
    vi.stubGlobal('ClipboardItem', Item)
    vi.stubGlobal('navigator', { clipboard: { write } })
    let deliver = (_link: string) => {}
    server.query.mockReturnValueOnce(new Promise((resolve) => (deliver = resolve)))
    await act(async () => button(people(), 'Copy sign-up link').click())
    expect(write).toHaveBeenCalledOnce()
    await act(async () => button(host, '← All organizations').click())
    await act(async () => deliver('https://app.example.test/app#signin?invite=abc123'))
    await expect(write.mock.results[0].value).rejects.toThrow()
  })

  it('identifies an inactive agent and its status in People', () => {
    const agent = people().querySelector('[data-person="p-relay"]')
    expect(agent?.textContent).toContain('Agent')
    expect(agent?.textContent).toContain('Inactive')
  })

  it('returns focus to the organization button so the operator can reopen its details', async () => {
    const back = button(host, '← All organizations')
    back.focus()
    await act(async () => back.click())
    const reopen = button(host, ORG.name)
    expect(document.activeElement).toBe(reopen)
    await act(async () => reopen.click())
    expect(host.querySelector('h1')?.textContent).toBe(ORG.name)
  })

  it("announces a member's refused recovery request in the People section", async () => {
    hold('adminAuth:recoveryLink')
    await act(async () => button(people(), 'Recovery link').click())
    await answer('adminAuth:recoveryLink', (held) => held.reject(new Error('no link for Ada')))
    expect(people().querySelector('[role="alert"]')?.textContent).toBe('no link for Ada')
  })

  it("clears a member's refused recovery request when break-glass access starts", async () => {
    hold('adminAuth:recoveryLink')
    hold('adminAuth:createBreakGlass')
    await act(async () => button(people(), 'Recovery link').click())
    await answer('adminAuth:recoveryLink', (held) => held.reject(new Error('no link for Ada')))
    expect(people().querySelector('[role="alert"]')?.textContent).toBe('no link for Ada')
    await submitBreakGlass('rescue@pine.test')
    expect(people().querySelector('[role="alert"]')).toBeNull()
  })

  it('reports the outcome of break-glass access beside its form, whatever recovery request is newer', async () => {
    const lost =
      'The connection dropped before Qivo heard back, so this may or may not have happened.'
    hold('adminAuth:createBreakGlass')
    hold('adminAuth:recoveryLink')
    await submitBreakGlass('rescue@pine.test')
    await act(async () => button(people(), 'Recovery link').click())
    await answer('adminAuth:createBreakGlass', (held) => held.reject(new Error(lost)))
    await answer('adminAuth:recoveryLink', (held) =>
      held.resolve({ link: 'https://reset.example.test/ada', name: 'Ada', email: 'ada@pine.test' }),
    )
    expect(breakGlass().querySelector('[role="alert"]')?.textContent).toBe(lost)
    expect(host.querySelector('[data-link-reveal]')?.textContent).toContain(
      'One-time recovery link for Ada (ada@pine.test)',
    )
  })

  it('says beside its form that break-glass access made an account whose link a newer request displaced', async () => {
    hold('adminAuth:createBreakGlass')
    hold('adminAuth:recoveryLink')
    await submitBreakGlass('rescue@pine.test')
    await act(async () => button(people(), 'Recovery link').click())
    await answer('adminAuth:createBreakGlass', (held) =>
      held.resolve({
        link: 'https://reset.example.test/rescue',
        name: 'Recovery Admin',
        email: 'rescue@pine.test',
      }),
    )
    expect(breakGlass().querySelector('[role="status"]')?.textContent).toBe(
      'Created rescue@pine.test. Get its link with Recovery link on its row.',
    )
    expect(host.querySelector('[data-link-reveal]')).toBeNull()
  })
})
