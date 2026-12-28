// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { isUpdateBlocked } from '@/lib/updateSafety'
import type { OrgMember } from '../api'

/* Edit invite checks only an address that changed, so an invitation stored
   before the address rule can still have its name corrected. */

const api = vi.hoisted(() => ({
  invitePeople: vi.fn(async () => ({})),
  editInvite: vi.fn(async () => ({ sent: null })),
  invitationAccess: vi.fn(async (): Promise<string | null> => null),
  createOrganization: vi.fn(async () => ({ org_id: 'org-1', invites: [] })),
  suggestAddress: vi.fn(async () => 'northstar'),
  checkPeople: vi.fn(async () => []),
  listPlans: vi.fn(async () => ({
    plans: ['plan-a', 'plan-b'].map((id) => ({
      id,
      name: id,
      seat_price_cents: 1200,
      currency: 'USD',
      minimum_seats: 1,
      archived: false,
    })),
    default_plan_id: 'plan-a',
  })),
}))
vi.mock('../api', () => api)
const google = { domain: 'xn--bcher-kva.de', method: 'google' }
let initialDomains: (typeof google)[] | undefined
let publishDomains: (domains: unknown) => void
let failDomains: (cause: unknown) => void
vi.mock('@/lib/convex', async () => ({
  live: (await import('../../store/guard/liveDouble.setup')).liveOver({
    onUpdate: (_ref, _args, next, fail) => {
      publishDomains = next
      failDomains = (cause) => fail?.(cause)
      if (initialDomains) next(initialDomains)
      return () => {}
    },
  }),
}))
vi.mock('../convex', () => ({ beginChange: () => () => {} }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  initialDomains = [google]
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  api.editInvite.mockClear()
  api.invitationAccess.mockReset()
  api.invitePeople.mockClear()
  api.createOrganization.mockClear()
})

/** Types `value` into `input` as React sees a change. */
function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

/* Pastes `text` into `input` and answers whether the page took the paste
   over; the browser inserts it otherwise, which jsdom does not. */
function paste(input: HTMLInputElement, text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { getData: (format: string) => (format === 'text/plain' ? text : '') },
  })
  act(() => input.dispatchEvent(event))
  return event.defaultPrevented
}

const field = (label: string) => {
  const id = [...document.querySelectorAll('label')]
    .find((l) => l.textContent === label)
    ?.getAttribute('for')
  return document.getElementById(id ?? '') as HTMLInputElement
}
const save = () =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save') as
    | HTMLButtonElement
    | undefined

const methodFor = (person: number) =>
  document.querySelector<HTMLSelectElement>(`select[aria-label="Sign-in method, person ${person}"]`)

async function choose(select: HTMLSelectElement | HTMLInputElement | null, value: string) {
  if (!select) throw new Error('Missing sign-in method')
  await act(async () => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function open(email: string, memberFields: Partial<OrgMember> = {}) {
  const { EditInviteDialog } = await import('./InviteDialogs')
  const member = {
    profile_id: 'seat-1',
    name: 'Jørn Lie',
    org_role: 'admin',
    active: true,
    email,
    sign_in_method: 'any',
    ...memberFields,
  } as OrgMember
  await act(async () =>
    root.render(
      <TooltipProvider>
        <EditInviteDialog
          orgId="org-1"
          orgName="Northstar"
          member={member}
          onClose={() => {}}
          onSaved={async () => {}}
        />
      </TooltipProvider>,
    ),
  )
}

describe('Edit invite', () => {
  const transfer = () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Transfer access')

  const expected = {
    name: 'Jørn Lie',
    email: 'jorn@xn--bcher-kva.de',
    org_role: 'admin',
    active: true,
    can_create_projects: false,
    sign_in_method: 'any',
    original_domain_method: 'google',
  }

  it('stops if the original lock has already gone when sign-in settings first arrive', async () => {
    initialDomains = undefined
    await open(expected.email, { sign_in_method: 'google', sign_in_locked: true })
    await act(async () => type(field('Email address'), 'jorn@example.no'))
    expect(save()?.disabled).toBe(true)
    await act(async () => publishDomains([]))
    await act(async () => field('Email address').form?.requestSubmit())
    expect(api.editInvite).not.toHaveBeenCalled()
    expect(document.querySelector('[role=alert]')?.textContent).toMatch(/settings changed.*Reload/)
  })

  it('keeps the original rule across a retry and allows unrelated domain changes', async () => {
    await open(expected.email)
    const email = field('Email address')
    await act(async () => type(email, 'jorn@example.no'))
    await act(async () => publishDomains([google, { domain: 'pine.test', method: 'microsoft' }]))
    expect(save()?.disabled).toBe(false)
    field('Sign-in method').focus()
    await act(async () => failDomains(new Error('Offline')))
    expect(save()?.disabled).toBe(true)
    expect(document.activeElement).toBe(email)
    initialDomains = []
    await act(async () => document.querySelector<HTMLButtonElement>('[role=alert] button')?.click())
    await act(async () => email.form?.requestSubmit())
    expect(api.editInvite).not.toHaveBeenCalled()
    expect(document.querySelector('[role=alert]')?.textContent).toMatch(/settings changed.*Reload/)
    expect(email.value).toBe('jorn@example.no')
    expect(field('Sign-in method').value).toBe('google')
  })

  it('stops if the destination rule changed even before the corrected address was typed', async () => {
    await open('jorn@example.no')
    await act(async () => publishDomains([]))
    const email = field('Email address')
    await act(async () => type(email, 'jorn@Bücher.DE'))
    await act(async () => email.form?.requestSubmit())
    expect(api.editInvite).not.toHaveBeenCalled()
    expect(document.querySelector('[role=alert]')?.textContent).toMatch(/settings changed.*Reload/)
    expect(save()?.disabled).toBe(true)
    expect(field('Sign-in method').value).toBe('google')
  })

  it('stops and returns focus if the destination rule disappears during the address check', async () => {
    await open('jorn@example.no')
    const email = field('Email address')
    await act(async () => type(email, 'jorn@Bücher.DE'))
    let finish!: () => void
    api.checkPeople.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve([])
        }),
    )
    await act(async () => email.form?.requestSubmit())
    await act(async () => publishDomains([]))
    await act(async () => finish())
    expect(api.editInvite).not.toHaveBeenCalled()
    expect(document.querySelector('[role=alert]')?.textContent).toMatch(/settings changed.*Reload/)
    expect(document.activeElement).toBe(email)
    expect(email.value).toBe('jorn@Bücher.DE')
  })

  it('requires a separate transfer after allowing any method and shows both addresses', async () => {
    api.invitationAccess.mockResolvedValueOnce('reviewed')
    await open(expected.email)
    const email = field('Email address')
    await act(async () => type(email, 'Jorn@EXAMPLE.NO'))
    await choose(field('Sign-in method'), 'any')
    const allow = email.form?.querySelector('button[type=submit]')
    expect(allow?.textContent).toBe('Allow any method')
    await act(async () => email.form?.requestSubmit())
    expect(api.editInvite).not.toHaveBeenCalled()
    expect(api.invitationAccess).toHaveBeenCalledWith({
      org_id: 'org-1',
      profile_id: 'seat-1',
      email: expected.email,
      new_email: 'jorn@example.no',
    })
    expect(email.form?.textContent).toContain(expected.email)
    expect(email.form?.textContent).toContain('jorn@example.no')
    expect(email.form?.textContent).toMatch(/project access.*team memberships/i)
    expect(document.activeElement).toBe(transfer())
    await act(async () => email.form?.requestSubmit())
    expect(api.editInvite).not.toHaveBeenCalled()
    await act(async () => transfer()?.click())
    expect(api.editInvite).toHaveBeenCalledWith({
      profile_id: 'seat-1',
      name: 'Jørn Lie',
      email: 'jorn@example.no',
      sign_in_method: 'any',
      access_confirmation: 'reviewed',
      expected,
    })
    expect(api.invitationAccess).toHaveBeenCalledTimes(1)
  })

  it('drops the transfer review when the address, name or sign-in method changes', async () => {
    api.invitationAccess.mockResolvedValue('reviewed')
    await open('jorn@example.no')
    const email = field('Email address')
    await act(async () => type(email, 'jorn@pine.test'))
    await act(async () => save()?.click())
    expect(transfer()).toBeDefined()
    await act(async () => type(email, 'jorn@Bücher.DE'))
    expect(transfer()).toBeUndefined()
    expect(field('Sign-in method').disabled).toBe(true)
    await act(async () => save()?.click())
    expect(transfer()).toBeDefined()
    await act(async () => type(field('Name'), 'Jørn Berg'))
    expect(transfer()).toBeUndefined()
    await act(async () => type(email, 'jorn@pine.test'))
    await act(async () => save()?.click())
    expect(transfer()).toBeDefined()
    await choose(field('Sign-in method'), 'microsoft')
    expect(transfer()).toBeUndefined()
    expect(save()?.disabled).toBe(false)
    expect(api.editInvite).not.toHaveBeenCalled()
  })

  it('shows a failed access check and requires fresh review after a refused transfer', async () => {
    api.invitationAccess
      .mockRejectedValueOnce(new Error('Could not check access.'))
      .mockResolvedValueOnce('first')
      .mockResolvedValueOnce('second')
    await open('jorn@example.no')
    await act(async () => type(field('Email address'), 'jorn@pine.test'))
    await act(async () => save()?.click())
    expect(document.querySelector('[role=alert]')?.textContent).toBe('Could not check access.')
    expect(api.editInvite).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(save())
    await act(async () => save()?.click())
    api.editInvite.mockRejectedValueOnce(new Error('Access changed.'))
    await act(async () => transfer()?.click())
    expect(document.querySelector('[role=alert]')?.textContent).toBe('Access changed.')
    expect(document.activeElement).toBe(save())
    await act(async () => save()?.click())
    expect(api.editInvite).toHaveBeenCalledTimes(1)
    await act(async () => transfer()?.click())
    expect(api.editInvite).toHaveBeenLastCalledWith(
      expect.objectContaining({ access_confirmation: 'second' }),
    )
  })

  it('checks the original project permission and returns focus to Save on refusal', async () => {
    await open('jorn@example.no', { org_role: 'user', can_create_projects: true })
    const email = field('Email address')
    await act(async () => type(email, 'jorn@pine.test'))
    api.editInvite.mockRejectedValueOnce(new Error('Invitation changed.'))
    await act(async () => {
      email.focus()
      email.form?.requestSubmit()
    })
    expect(api.editInvite).toHaveBeenCalledWith({
      profile_id: 'seat-1',
      name: 'Jørn Lie',
      email: 'jorn@pine.test',
      expected: {
        name: 'Jørn Lie',
        email: 'jorn@example.no',
        org_role: 'user',
        active: true,
        can_create_projects: true,
        sign_in_method: 'any',
      },
    })
    expect(document.querySelector('[role=alert]')?.textContent).toBe('Invitation changed.')
    expect(email.value).toBe('jorn@pine.test')
    expect(document.activeElement).toBe(save())
  })

  it('keeps a newly required work method when the corrected address leaves the domain', async () => {
    await open('jorn@xn--bcher-kva.de')
    const method = field('Sign-in method')
    expect(method.disabled).toBe(true)
    await act(async () => type(field('Email address'), 'jorn@example.no'))
    expect(method.disabled).toBe(false)
    expect(method.value).toBe('google')
    await act(async () => save()?.click())
    expect(api.editInvite).toHaveBeenCalledWith({
      profile_id: 'seat-1',
      name: 'Jørn Lie',
      email: 'jorn@example.no',
      sign_in_method: 'google',
      expected,
    })
  })

  it('asks before removing a live domain requirement missing from the original invitation', async () => {
    await open('jorn@xn--bcher-kva.de')
    await act(async () => type(field('Email address'), 'jorn@example.no'))
    await choose(field('Sign-in method'), 'any')
    const confirm = document.querySelector<HTMLButtonElement>(
      '[data-edit-invite-form] button[type=submit]',
    )
    expect(confirm?.textContent).toBe('Allow any method')
    expect(api.editInvite).not.toHaveBeenCalled()
    await act(async () => confirm?.click())
    expect(api.editInvite).toHaveBeenCalledWith({
      profile_id: 'seat-1',
      name: 'Jørn Lie',
      email: 'jorn@example.no',
      sign_in_method: 'any',
      expected,
    })
  })

  it('restores a previous personal choice when the corrected address leaves a managed domain', async () => {
    await open('jorn@xn--bcher-kva.de', {
      sign_in_method: 'google',
      sign_in_locked: true,
      sign_in_fallback: 'microsoft',
    })
    const method = field('Sign-in method')
    expect(method.value).toBe('google')
    expect(method.disabled).toBe(true)
    await act(async () => type(field('Email address'), 'jorn@example.no'))
    expect(method.value).toBe('microsoft')
    expect(method.disabled).toBe(false)
    await act(async () => save()?.click())
    expect(api.editInvite).toHaveBeenCalledWith({
      profile_id: 'seat-1',
      name: 'Jørn Lie',
      email: 'jorn@example.no',
      expected: { ...expected, sign_in_method: 'microsoft' },
    })
  })

  it('can correct just the pending sign-in method and locks an address covered by a domain', async () => {
    await open('jorn@example.no', { sign_in_method: 'microsoft' })
    const method = field('Sign-in method')
    expect(method?.value).toBe('microsoft')
    expect(save()?.disabled).toBe(true)
    await act(async () => type(field('Email address'), 'jorn@Bücher.DE'))
    expect(method.value).toBe('google')
    expect(method.disabled).toBe(true)
    await act(async () => type(field('Email address'), 'jorn@example.no'))
    expect(method.disabled).toBe(false)
    await choose(method, 'any')
    const confirm = document.querySelector<HTMLButtonElement>(
      '[data-edit-invite-form] button[type=submit]',
    )
    expect(confirm?.textContent).toBe('Allow any method')
    expect(api.editInvite).not.toHaveBeenCalled()
    await act(async () => confirm?.click())
    expect(api.editInvite).toHaveBeenCalledWith({
      profile_id: 'seat-1',
      name: 'Jørn Lie',
      email: 'jorn@example.no',
      sign_in_method: 'any',
      expected: {
        name: 'Jørn Lie',
        email: 'jorn@example.no',
        org_role: 'admin',
        active: true,
        can_create_projects: false,
        sign_in_method: 'microsoft',
      },
    })
  })

  it('saves a new name for an invitation whose stored address the rule now refuses', async () => {
    await open('jørn@example.no')
    await act(async () => type(field('Name'), 'Jørn Lie Berg'))
    expect(save()?.disabled).toBe(false)
    await act(async () => save()?.click())
    expect(api.invitationAccess).not.toHaveBeenCalled()
    expect(api.editInvite).toHaveBeenCalledWith({
      profile_id: 'seat-1',
      name: 'Jørn Lie Berg',
      email: 'jørn@example.no',
      expected: {
        name: 'Jørn Lie',
        email: 'jørn@example.no',
        org_role: 'admin',
        active: true,
        can_create_projects: false,
        sign_in_method: 'any',
      },
    })
  })

  it('still refuses a changed address the rule refuses', async () => {
    await open('jorn@example.no')
    await act(async () => type(field('Email address'), 'jørn@example.no'))
    expect(save()?.disabled).toBe(true)
  })
})

describe('New organization', () => {
  beforeEach(async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    const { NewOrganizationDialog } = await import('./InviteDialogs')
    await act(async () =>
      root.render(
        <TooltipProvider>
          <NewOrganizationDialog onClose={() => {}} onCreated={async () => {}} />
        </TooltipProvider>,
      ),
    )
    await act(async () => {})
  })

  it('applies the proposed method to initial admins and lets another invitee choose separately', async () => {
    await act(async () => type(field('Organization name'), 'Northstar'))
    const method = field('Sign-in method for org admins')
    expect(method?.value).toBe('any')
    await choose(method, 'microsoft')
    expect(methodFor(1)?.value).toBe('microsoft')
    expect(methodFor(1)?.disabled).toBe(true)
    const names = () =>
      document.querySelectorAll<HTMLInputElement>('input[placeholder="Full name"]')
    paste(names()[0], 'Ana Green <ana@example.net>')
    await act(async () =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add person')?.click(),
    )
    paste(names()[1], 'Bo Lind <bo@example.com>')
    expect(methodFor(2)?.value).toBe('any')
    await choose(methodFor(2), 'google')
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
    )
    expect(api.createOrganization).toHaveBeenCalledWith(
      expect.objectContaining({
        sign_in_method: 'microsoft',
        people: [
          { name: 'Ana Green', email: 'ana@example.net', role: 'admin' },
          { name: 'Bo Lind', email: 'bo@example.com', role: 'user', sign_in_method: 'google' },
        ],
      }),
    )
  })

  it('shows the default plan price and holds back an app update when another plan is chosen', async () => {
    const plan = field('Billing plan')
    expect(plan.value).toBe('plan-a')
    expect(plan.querySelector('option:checked')?.textContent).toBe(
      'plan-a, $12 per user/month, 1-user minimum',
    )
    expect(isUpdateBlocked()).toBe(false)
    await act(async () => {
      plan.value = 'plan-b'
      plan.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(isUpdateBlocked()).toBe(true)
  })

  it('creates on Free without the six-month grant selected on the default plan', async () => {
    const plan = field('Billing plan')
    const grant = field('Grant six months of complimentary access')
    await act(async () => grant.click())
    expect(grant.getAttribute('aria-checked')).toBe('true')
    expect(plan.value).toBe('plan-a')
    await act(async () => {
      plan.value = 'free'
      plan.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => type(field('Organization name'), 'Northstar'))
    const create = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Create organization',
    )
    await act(async () => create?.click())
    expect(api.createOrganization).toHaveBeenCalledExactlyOnceWith({
      name: 'Northstar',
      plan_id: 'free',
      people: [],
    })
  })
})

describe('Invite people', () => {
  beforeEach(async () => {
    const { InvitePeopleDialog } = await import('./InviteDialogs')
    await act(async () =>
      root.render(
        <TooltipProvider>
          <InvitePeopleDialog
            orgId="org-1"
            orgName="Northstar"
            adminFirst={false}
            onClose={() => {}}
            onInvited={async () => {}}
          />
        </TooltipProvider>,
      ),
    )
  })

  const input = (label: string) =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) as HTMLInputElement

  it('locks only exact normalized domains and submits only the other person’s explicit choice', async () => {
    paste(input('Name, person 1'), 'Ana Green <ana@Bücher.DE>')
    expect(methodFor(1)?.value).toBe('google')
    expect(methodFor(1)?.disabled).toBe(true)
    await act(async () =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add person')?.click(),
    )
    paste(input('Name, person 2'), 'Bo Lind <bo@sub.bücher.de>')
    expect(methodFor(2)?.value).toBe('any')
    expect(methodFor(2)?.disabled).toBe(false)
    await choose(methodFor(2), 'microsoft')
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[type="submit"]')?.click(),
    )
    expect(api.invitePeople).toHaveBeenCalledWith('org-1', [
      { name: 'Ana Green', email: 'ana@xn--bcher-kva.de', role: 'user' },
      {
        name: 'Bo Lind',
        email: 'bo@sub.xn--bcher-kva.de',
        role: 'user',
        sign_in_method: 'microsoft',
      },
    ])
  })

  it("splits a pasted name and address across a row's fields, filling the other one only when empty", async () => {
    const row = (n: number) => [
      input(`Name, person ${n}`).value,
      input(`Email address, person ${n}`).value,
    ]
    expect(
      paste(
        input('Email address, person 1'),
        'Mattias Lindén Müller <mattias.linden.muller@example.com>',
      ),
    ).toBe(true)
    expect(row(1)).toEqual(['Mattias Lindén Müller', 'mattias.linden.muller@example.com'])
    await act(async () =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add person')?.click(),
    )
    await act(async () => type(input('Name, person 2'), 'Bo Lind'))
    expect(paste(input('Email address, person 2'), '"Lind, Bo" <bo@example.com>')).toBe(true)
    expect(row(2)).toEqual(['Bo Lind', 'bo@example.com'])
    await act(async () => type(input('Name, person 2'), ''))
    expect(paste(input('Name, person 2'), 'Bo Lind <other@example.com>')).toBe(true)
    expect(row(2)).toEqual(['Bo Lind', 'bo@example.com'])
    expect(paste(input('Email address, person 2'), 'bo@example.com')).toBe(false)
    expect(row(1)).toEqual(['Mattias Lindén Müller', 'mattias.linden.muller@example.com'])
  })
})
