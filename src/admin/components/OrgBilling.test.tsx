// @vitest-environment jsdom
import { type FunctionReturnType, getFunctionName } from 'convex/server'
import { ConvexError } from 'convex/values'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createAppI18n } from '@/i18n'
import { setAppI18n } from '@/i18n/active'
import { billingDate } from '@/lib/billingDisplay'
import type { api } from '../../../convex/_generated/api'
import type { BillingPlan } from '../../../convex/lib/billingTypes'
import { endClosing, playClosingAnimations } from '../../lib/closingAnimation.setup'
import { OrgBilling } from './OrgBilling'

/* Admin › Organization › Billing's Assign plan and grant of complimentary access
   questions. Each closes as its write starts, and the write disables its
   button. The writes are answered by hand. */

type Summary = FunctionReturnType<typeof api.adminBilling.orgBilling>
const server = vi.hoisted(() => ({
  assigned: null as string | null,
  assign: vi.fn(),
  recover: vi.fn(),
  until: null as string | null,
  overrides: {} as Partial<Summary>,
  writes: [] as ((error?: Error) => void)[],
}))
const plan = (id: string, name: string): BillingPlan => ({
  id,
  name,
  currency: 'usd',
  seat_price_cents: 1000,
  minimum_seats: 5,
  storage_gb_per_seat: 1,
  minimum_storage_gb: 5,
  api_calls_per_seat: 25000,
  storage_block_price_cents: 100,
  api_block_price_cents: 100,
  api_block_size: 25000,
  created_at: '2026-01-01T00:00:00.000Z',
  archived: false,
})
const PLANS = [
  { ...plan('team-2025', 'Team 2025'), polar_product_id: 'team-product' },
  { ...plan('team-2024', 'Team 2024'), polar_product_id: 'previous-team-product' },
  plan('team-2026', 'Team 2026'),
  { ...plan('special', 'Kostenlos'), polar_product_id: 'special-product' },
  { ...plan('other', 'Kostenlos (kostenpflichtiger Tarif)'), polar_product_id: 'other-product' },
]
/** The organization's billing as the server reads it now, on the default
    plan until one is assigned. */
const summary = (): Summary => ({
  enabled: true,
  configured: true,
  plan: PLANS.find((p) => p.id === (server.assigned ?? 'team-2025')) ?? null,
  plan_assigned: !!server.assigned,
  can_assign_plan: true,
  can_grant_complimentary: true,
  status: server.until ? 'complimentary' : 'pending',
  writable: true,
  active_users: 7,
  inactive_users: 0,
  invited_users_with_own_billing: 0,
  billable_users: 7,
  billed_seats: 0,
  next_seats: 7,
  next_seat_amount_cents: 7000,
  current_period_start: null,
  current_period_end: null,
  complimentary_until: server.until,
  cancel_at_period_end: false,
  checkout_available: true,
  portal_available: false,
  cancel_available: false,
  checkout_due_at: null,
  last_export_confirmed_at: null,
  deletion: null,
  sync_pending: false,
  sync_error: null,
  ...server.overrides,
})
vi.mock('@/lib/convex', () => ({
  convex: {
    query: async (ref: Parameters<typeof getFunctionName>[0]) =>
      getFunctionName(ref) === 'adminBilling:listPlans'
        ? { plans: PLANS, default_plan_id: 'team-2025' }
        : summary(),
    connectionState: () => ({ isWebSocketConnected: true }),
    action: (ref: Parameters<typeof getFunctionName>[0], args: { plan_id: string }) =>
      new Promise((resolve, reject) => {
        server.recover(getFunctionName(ref), args)
        server.writes.push((error) => {
          if (error) return reject(error)
          server.assigned = args.plan_id
          resolve(null)
        })
      }),
    mutation: (ref: Parameters<typeof getFunctionName>[0], args: { plan_id?: string }) =>
      new Promise((resolve) =>
        server.writes.push(() => {
          if (getFunctionName(ref) === 'adminBilling:assignPlan') {
            server.assign(args)
            server.assigned = args.plan_id ?? null
          } else {
            server.assigned ??= 'team-2025'
            server.until = '2027-04-26T00:00:00.000Z'
          }
          resolve(null)
        }),
      ),
  },
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  playClosingAnimations()
  server.assigned = null
  server.assign.mockClear()
  server.recover.mockClear()
  server.until = null
  server.writes.length = 0
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

async function renderBilling(overrides: Partial<Summary> = {}, seatsVersion = 0) {
  server.overrides = overrides
  await act(async () =>
    root.render(
      <TooltipProvider>
        <OrgBilling orgId="org-1" orgName="Northstar" seatsVersion={seatsVersion} />
      </TooltipProvider>,
    ),
  )
}

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function button(name: string, scope: ParentNode = document) {
  const found = [...scope.querySelectorAll('button')].find((b) => b.textContent === name)
  if (!found) throw new Error(`missing ${name}`)
  return found
}
const dialog = () => document.querySelector('[role="alertdialog"]')
const grant = () => document.querySelector<HTMLButtonElement>('[data-grant-complimentary]')
/** Opens the question from `trigger` with the keyboard, which gives it focus
    first, and answers it with `action`. */
async function confirm(trigger: HTMLButtonElement, action: string) {
  trigger.focus()
  await act(async () => trigger.click())
  const question = dialog()
  if (!question) throw new Error('missing question')
  await act(async () => button(action, question).click())
  expect(dialog()?.getAttribute('data-state')).toBe('closed')
}
const land = (error?: Error) => act(async () => server.writes.shift()?.(error))

async function choosePlan(select: HTMLSelectElement, id: string) {
  await act(async () => {
    select.value = id
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('complimentary access', () => {
  it('shows the local checkout expiry and the need for Polar confirmation before a grant', async () => {
    const expiry = new Date(2026, 8, 20, 13, 30)
    await renderBilling({
      can_assign_plan: false,
      can_grant_complimentary: false,
      grant_block: { reason: 'checkout', expires_at: expiry.toISOString() },
    })
    expect(grant()?.disabled).toBe(true)
    const text = grant()?.closest('fieldset')?.textContent
    const date = billingDate(expiry.getTime())
    expect(text).toContain(`Checkout expiry: ${date} at 13:30 (local time)`)
    expect(text).toContain(
      'Qivo needs Polar to confirm that checkout ended without a subscription.',
    )
    expect(text).toContain('Reopen this organization to check again.')
    expect(text).toContain('review the checkout in Polar')
  })

  it('explains why a replacement checkout expiring will not enable a grant', async () => {
    await renderBilling({
      can_assign_plan: false,
      can_grant_complimentary: false,
      status: 'canceled',
      grant_block: {
        reason: 'subscription',
        expires_at: new Date(2026, 8, 21, 14, 5).toISOString(),
      },
    })
    const text = grant()?.closest('fieldset')?.textContent
    expect(text).toContain('14:05 (local time)')
    expect(text).toContain('already subscribed')
    expect(text).toContain('even after checkout expires')
    expect(grant()?.disabled).toBe(true)
  })

  it('does not use the payment deadline as a missing checkout expiry', async () => {
    await renderBilling({
      can_assign_plan: false,
      can_grant_complimentary: false,
      checkout_due_at: '2026-09-23T12:00:00.000Z',
      grant_block: { reason: 'checkout', expires_at: null },
    })
    const text = grant()?.closest('fieldset')?.textContent
    expect(text).toContain('Checkout is pending.')
    expect(text).not.toContain('Checkout expiry')
  })

  it.each([
    ['preparing', 'Checkout is being prepared.'],
    ['subscription', 'This organization has already subscribed through Polar.'],
  ] as const)('explains a %s block without a customer portal', async (reason, hint) => {
    await renderBilling({
      can_assign_plan: false,
      can_grant_complimentary: false,
      grant_block: { reason },
    })
    expect(grant()?.disabled).toBe(true)
    expect(grant()?.closest('fieldset')?.textContent).toContain(hint)
  })

  it('does not warn about a subscription when a customer portal alone is available', async () => {
    await renderBilling({ portal_available: true })
    expect(grant()?.disabled).toBe(false)
    expect(grant()?.closest('fieldset')?.textContent).not.toMatch(/subscription|already subscribed/)
  })

  it('asks for a plan when none is assigned and there is no default', async () => {
    await renderBilling({ plan: null, can_grant_complimentary: false })
    expect(grant()?.disabled).toBe(true)
    expect(grant()?.closest('fieldset')?.textContent).toContain(
      'Assign a plan before granting complimentary access.',
    )
  })
})

const free: Partial<Summary> = {
  status: 'free',
  plan: { ...plan('free', 'Free'), seat_price_cents: 0, minimum_seats: 0 },
  plan_assigned: true,
  can_grant_complimentary: false,
  configured: false,
  checkout_available: false,
  next_seats: 0,
  next_seat_amount_cents: 0,
}

describe('plans named like Free', () => {
  let url: string
  beforeEach(async () => {
    url = location.href
    history.replaceState(null, '', '/admin')
    setAppI18n(await createAppI18n(['de']))
  })

  afterEach(() => {
    setAppI18n(undefined)
    history.replaceState(null, '', url)
  })

  it('identifies the paid plan when confirming its assignment', async () => {
    await renderBilling()
    const select = container.querySelector('select')
    if (!select) throw new Error('missing plan selector')
    await choosePlan(select, 'special')
    await act(async () => button('Tarif zuweisen').click())
    expect(dialog()?.textContent).toContain('Kostenlos (kostenpflichtiger Tarif)')
  })

  it('distinguishes the paid plan when choosing, confirming and ending Free', async () => {
    await renderBilling(free)
    const select = container.querySelector('select')
    if (!select) throw new Error('missing plan selector')
    expect(select.selectedOptions[0].text).toBe('Kostenlos')
    await choosePlan(select, 'special')
    const paid = 'Kostenlos (kostenpflichtiger Tarif)'
    expect(select.selectedOptions[0].text).toBe(paid)
    expect(new Set([...select.options].map((option) => option.text)).size).toBe(select.length)
    await act(async () => button('Tarif zuweisen').click())
    const question = dialog()
    if (!question) throw new Error('missing question')
    expect(question.textContent).toContain(paid)
    await act(async () => button('„Kostenlos“ beenden', question).click())
    server.overrides = {}
    await land()
    await endClosing()
    expect(server.recover).toHaveBeenCalledExactlyOnceWith('billingActions:assignRecoveryPlan', {
      org_id: 'org-1',
      plan_id: 'special',
      confirm_end_free: true,
    })
    expect(container.querySelector('[role="status"]')?.textContent).toContain(paid)
    expect(container.querySelector('p[tabindex="-1"]')?.textContent).toBe(paid)
  })
})

describe('ending Free', () => {
  it('only ends Free after confirming a connected plan and the 30-day deletion deadline', async () => {
    await renderBilling(free)
    const select = container.querySelector('select')
    if (!select) throw new Error('missing plan selector')
    expect(select.value).toBe('free')
    expect(select.textContent).not.toContain('Team 2026')
    await choosePlan(select, 'team-2025')
    const assign = button('Assign plan')
    await confirm(assign, 'Keep Free')
    await endClosing()
    expect(server.writes).toHaveLength(0)
    await act(async () => assign.click())
    const question = dialog()
    if (!question) throw new Error('missing question')
    expect(question.textContent).toContain('Northstar')
    expect(question.textContent).toContain('Team 2025')
    expect(question.textContent).toContain('read-only for 30 days')
    expect(question.textContent).toContain(
      'Deletion is scheduled for the end of that period unless an admin subscribes',
    )
    expect(question.textContent).toContain('no automatic charge')
    await act(async () => button('End Free', question).click())
    const deadline = new Date(2027, 1, 1, 13, 30, 45)
    server.overrides = {
      writable: false,
      deletion: { reason: 'service_ended', delete_after: deadline.toISOString() },
    }
    await land()
    await endClosing()
    expect(server.recover).toHaveBeenCalledExactlyOnceWith('billingActions:assignRecoveryPlan', {
      org_id: 'org-1',
      plan_id: 'team-2025',
      confirm_end_free: true,
    })
    expect(container.textContent).toContain(
      `Deletion is scheduled for ${billingDate(deadline.getTime())} at 13:30:45 GMT`,
    )
    expect(select.textContent).not.toContain('Team 2026')
  })

  const recovery: Partial<Summary> = {
    writable: false,
    deletion: { reason: 'service_ended', delete_after: '2027-02-01T13:30:00.000Z' },
  }

  it('checks a replacement plan with Polar and lets the operator restore Free after a refusal', async () => {
    server.assigned = 'team-2024'
    await renderBilling(recovery)
    const select = container.querySelector('select')
    if (!select) throw new Error('missing plan selector')
    await choosePlan(select, 'team-2025')
    const assign = button('Assign plan')
    await confirm(assign, 'Assign plan')
    await endClosing()
    expect(assign.disabled).toBe(true)
    expect(select.disabled).toBe(true)
    const message = 'The Polar product does not match this billing plan.'
    await land(new ConvexError({ code: 'rule', message }))
    expect(server.recover).toHaveBeenCalledExactlyOnceWith('billingActions:assignRecoveryPlan', {
      org_id: 'org-1',
      plan_id: 'team-2025',
      confirm_end_free: false,
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(message)
    expect(container.querySelector('p[tabindex="-1"]')?.textContent).toBe('Team 2024')
    expect(select.value).toBe('team-2025')
    expect(document.activeElement).toBe(assign)
    await choosePlan(select, 'free')
    await confirm(assign, 'Assign plan')
    server.overrides = free
    await land()
    await endClosing()
    expect(server.assign).toHaveBeenCalledExactlyOnceWith({ org_id: 'org-1', plan_id: 'free' })
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Free assigned.')
  })

  it('requires a new plan confirmation if the organization enters recovery on refresh', async () => {
    await renderBilling()
    await act(async () => button('Assign plan').click())
    const question = dialog()
    if (!question) throw new Error('missing question')
    server.assigned = 'team-2024'
    await renderBilling(recovery, 1)
    expect(question.textContent).toContain('Billing details changed')
    expect(button('Assign plan', question).disabled).toBe(true)
  })

  it('never turns an open plan assignment into permission to end Free on refresh', async () => {
    await renderBilling()
    await act(async () => button('Assign plan').click())
    const question = dialog()
    if (!question) throw new Error('missing question')
    const assign = button('Assign plan', question)
    expect(assign.disabled).toBe(false)
    await renderBilling(free, 1)
    expect(question.textContent).toContain('Billing details changed')
    await act(async () => assign.click())
    expect(server.writes).toHaveLength(0)
  })
})

describe('the billing questions', () => {
  beforeEach(() => renderBilling())

  it('gives focus to the assigned plan line once the assignment keeps Assign plan disabled', async () => {
    const assign = button('Assign plan')
    await confirm(assign, 'Assign plan')
    await land()
    expect(server.assign).toHaveBeenCalledExactlyOnceWith({ org_id: 'org-1', plan_id: 'team-2025' })
    expect(assign.disabled).toBe(true)
    await endClosing()
    const line = document.activeElement
    expect(line?.textContent).toBe('Team 2025')
    expect(line?.getAttribute('tabindex')).toBe('-1')
  })

  it('gives focus back to the grant button once the grant that disabled it as the question closed has landed', async () => {
    await confirm(button('Grant six months of complimentary access'), 'Grant access')
    await endClosing()
    expect(grant()?.disabled).toBe(true)
    await land()
    expect(grant()?.disabled).toBe(false)
    expect(document.activeElement).toBe(grant())
  })

  it('gives focus back to Assign plan when its question is cancelled', async () => {
    const assign = button('Assign plan')
    await confirm(assign, 'Cancel')
    await endClosing()
    expect(server.writes).toHaveLength(0)
    expect(document.activeElement).toBe(assign)
  })
})
