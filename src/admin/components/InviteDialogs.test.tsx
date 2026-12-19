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
  editInvite: vi.fn(async () => ({ sent: null })),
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
vi.mock('../convex', () => ({ beginChange: () => () => {} }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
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

async function open(email: string) {
  const { EditInviteDialog } = await import('./InviteDialogs')
  const member = { profile_id: 'seat-1', name: 'Jørn Lie', email } as OrgMember
  await act(async () =>
    root.render(
      <TooltipProvider>
        <EditInviteDialog
          orgId="org-1"
          member={member}
          onClose={() => {}}
          onSaved={async () => {}}
        />
      </TooltipProvider>,
    ),
  )
}

describe('Edit invite', () => {
  it('saves a new name for an invitation whose stored address the rule now refuses', async () => {
    await open('jørn@example.no')
    await act(async () => type(field('Name'), 'Jørn Lie Berg'))
    expect(save()?.disabled).toBe(false)
    await act(async () => save()?.click())
    expect(api.editInvite).toHaveBeenCalledWith('seat-1', 'Jørn Lie Berg', 'jørn@example.no')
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
  it("splits a pasted name and address across a row's fields, filling the other one only when empty", async () => {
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
    const input = (label: string) =>
      document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) as HTMLInputElement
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
