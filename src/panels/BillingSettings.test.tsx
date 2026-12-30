// @vitest-environment jsdom
import { getFunctionName } from 'convex/server'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createAppI18n } from '@/i18n'
import { setAppI18n } from '@/i18n/active'
import { billingDate } from '@/lib/billingDisplay'
import type {
  ApiAccounts,
  BillingDetails,
  BillingUsageFigures,
  StorageProjects,
} from '../../convex/lib/billingTypes'
import {
  clearCheckoutFailure,
  endCheckoutReturn,
  noteCheckoutFailure,
  noteCheckoutReturn,
} from '../lib/checkoutLanding'
import { BillingSettings } from './BillingSettings'

/* The Billing page's reads. The details stay the one live subscription,
   while the usage figures (billing.usageFigures), API calls by account
   (billing.apiAccounts) and Storage by project (billing.storageProjects)
   are read once on opening and again on each Refresh, never subscribed
   and never through an action. Neither billing.summary nor
   billing.currentUsage, which the release after v0.1.150 removed, is
   read. The details read on the live transport, which the client double's
   onUpdate answers (store/guard/liveDouble.setup.ts), and pause while the
   page is hidden. The demo's static page reads nothing. */

const network = vi.hoisted(() => ({ query: vi.fn(), onUpdate: vi.fn(), action: vi.fn() }))
vi.mock('../lib/convex', async () => ({
  convex: network,
  live: (await import('../store/guard/liveDouble.setup')).liveOver(network),
}))
const demo = vi.hoisted(() => ({ on: false }))
vi.mock('@/lib/demoMode', () => ({
  get DEMO_MODE() {
    return demo.on
  },
  workspaceSignupUrl: () => 'https://qivo.io/signup',
}))
// the planner holds no roster here: the page must not need one
vi.mock('../store/planner', () => ({
  P: { org: { id: 'org-1', slug: 'acme' }, cannotSaveText: () => null },
}))

const DETAILS: BillingDetails = {
  enabled: true,
  configured: true,
  plan: null,
  plan_assigned: false,
  can_assign_plan: false,
  can_grant_complimentary: false,
  status: 'active',
  writable: true,
  active_users: 7,
  inactive_users: 0,
  invited_users_with_own_billing: 0,
  billable_users: 7,
  billed_seats: 7,
  next_seats: 7,
  next_seat_amount_cents: 7000,
  current_period_start: '2026-10-01T00:00:00.000Z',
  current_period_end: '2099-11-01T00:00:00.000Z',
  complimentary_until: null,
  cancel_at_period_end: false,
  checkout_available: false,
  portal_available: false,
  cancel_available: false,
  checkout_due_at: null,
  last_export_confirmed_at: null,
  deletion: null,
  sync_pending: false,
  sync_error: null,
}

const USAGE: BillingUsageFigures = {
  period_kind: 'month',
  period_key: 'month:2026-10',
  period_start: '2026-10-01T00:00:00.000Z',
  period_end: '2026-10-31T00:00:00.000Z',
  calls: 3,
  included_calls: null,
  storage_bytes: 2_500_000,
  storage_basis: null,
  sampled_storage_bytes: null,
  sampled_storage_at: null,
  storage_average: null,
  included_storage_bytes: null,
  api_overage_cents: 0,
  storage_overage_cents: 0,
  waived: true,
  delivery_unconfirmed: false,
}

const LIST: StorageProjects = {
  state: 'ready',
  rows: [
    {
      project_id: 'p1',
      num: 3,
      key: 'FW',
      name: 'Firmware',
      status: 'active',
      bytes: 2_500_000,
      files: 4,
    },
  ],
  next: null,
  stopped: false,
}

const ACCOUNTS: ApiAccounts = {
  state: 'ready',
  rows: [{ profile_id: 'nora', name: 'Nora Lind', removed: false, calls: 3 }],
  next: null,
  stopped: false,
}

type Read = { name: string; args: Record<string, unknown> }
let reads: Read[]
/* The details' open subscriptions, each with the way to answer it. */
let details: Set<(value: BillingDetails) => void>
/* What the details' subscriptions answer. */
let shown: BillingDetails
/* What the next usage read does: answer the figures, or fail. */
let usageAnswer: () => Promise<BillingUsageFigures>
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  demo.on = false
  reads = []
  details = new Set()
  shown = DETAILS
  endCheckoutReturn()
  clearCheckoutFailure()
  usageAnswer = async () => USAGE
  for (const fn of Object.values(network)) fn.mockReset()
  network.onUpdate.mockImplementation(
    (ref: unknown, _args: unknown, onResult: (value: BillingDetails) => void) => {
      expect(getFunctionName(ref as never)).toBe('billing:details')
      details.add(onResult)
      queueMicrotask(() => onResult(shown))
      return () => details.delete(onResult)
    },
  )
  network.query.mockImplementation(async (ref: unknown, args: Record<string, unknown>) => {
    const name = getFunctionName(ref as never)
    reads.push({ name, args })
    if (name === 'billing:usageFigures') return await usageAnswer()
    if (name === 'billing:storageProjects') return LIST
    if (name === 'billing:apiAccounts') return ACCOUNTS
    throw new Error(`unexpected read ${name}`)
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(document, 'visibilityState')
})

/** Sets the page's visibility, as the browser does when a tab hides. */
async function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
}

const open = () =>
  act(async () =>
    root.render(
      <TooltipProvider>
        <BillingSettings setPage={vi.fn()} onViewCredentials={vi.fn()} />
      </TooltipProvider>,
    ),
  )
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))
const refresh = async () => {
  const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Refresh')
  await act(async () => button?.click())
  await settle()
}
const named = (name: string) => reads.filter((r) => r.name === name)
const type = async (css: string, value: string) => {
  const box = container.querySelector<HTMLInputElement>(css)
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(box, value)
    box?.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
}

describe('Billing reads its usage once', () => {
  it('reads the figures and both usage lists once on opening and again on each Refresh, never subscribed', async () => {
    await open()
    await settle()
    expect(named('billing:usageFigures')).toEqual([
      { name: 'billing:usageFigures', args: { org_id: 'org-1' } },
    ])
    // API calls by account asks for the bucket the figures answered
    expect(named('billing:apiAccounts')).toEqual([
      { name: 'billing:apiAccounts', args: { org_id: 'org-1', period: 'month:2026-10' } },
    ])
    expect(named('billing:storageProjects')).toEqual([
      { name: 'billing:storageProjects', args: { org_id: 'org-1' } },
    ])
    expect(container.querySelector('[data-billing-storage-bytes]')?.textContent).toBe(
      '2.5 MB stored',
    )
    expect(container.querySelector('[data-billing-account="nora"]')).not.toBeNull()
    expect(container.querySelector('[data-billing-storage-row="p1:3"]')).not.toBeNull()
    // the details are the one subscription, and no action reads usage
    expect(network.onUpdate.mock.calls.map(([ref]) => getFunctionName(ref))).toEqual([
      'billing:details',
    ])
    expect(network.action).not.toHaveBeenCalled()
    // the closed name lists read nothing
    expect(named('billing:accountList')).toEqual([])

    await refresh()
    expect(named('billing:usageFigures')).toHaveLength(2)
    expect(named('billing:apiAccounts')).toHaveLength(2)
    expect(named('billing:storageProjects')).toHaveLength(2)
    expect(network.action).not.toHaveBeenCalled()
    expect(
      network.onUpdate.mock.calls.every(([ref]) => getFunctionName(ref) === 'billing:details'),
    ).toBe(true)
    // nor the reads the release after v0.1.150 removed
    expect(reads.map((r) => r.name)).not.toContain('billing:summary')
    expect(reads.map((r) => r.name)).not.toContain('billing:currentUsage')
  })

  it('keeps the last figures when a Refresh fails, and each search reads only its own list', async () => {
    await open()
    await settle()
    await type('[data-billing-storage-search]', 'firm')
    expect(named('billing:storageProjects').at(-1)?.args).toEqual({
      org_id: 'org-1',
      search: 'firm',
    })
    await type('[data-billing-accounts-search]', 'nora')
    expect(named('billing:apiAccounts').at(-1)?.args).toEqual({
      org_id: 'org-1',
      period: 'month:2026-10',
      search: 'nora',
    })
    // each search started only its own list over, never the figures
    expect(named('billing:usageFigures')).toHaveLength(1)
    expect(named('billing:storageProjects')).toHaveLength(2)
    expect(named('billing:apiAccounts')).toHaveLength(2)

    usageAnswer = async () => {
      throw new Error('Network down')
    }
    await refresh()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Usage could not be refreshed: Network down',
    )
    expect(container.querySelector('[data-billing-storage-bytes]')?.textContent).toBe(
      '2.5 MB stored',
    )
    // Refresh read both lists once more, each with its search kept
    expect(named('billing:storageProjects').at(-1)?.args).toEqual({
      org_id: 'org-1',
      search: 'firm',
    })
    expect(named('billing:apiAccounts').at(-1)?.args).toEqual({
      org_id: 'org-1',
      period: 'month:2026-10',
      search: 'nora',
    })
  })

  it('lists Storage by project while the first usage read fails, without a figure', async () => {
    usageAnswer = async () => {
      throw new Error('Network down')
    }
    await open()
    await settle()
    expect(container.querySelector('[data-billing-usage-error]')?.textContent).toBe(
      'Usage could not be refreshed: Network down',
    )
    expect(container.querySelector('[data-billing-storage-bytes]')).toBeNull()
    expect(named('billing:storageProjects')).toHaveLength(1)
    expect(container.querySelector('[data-billing-storage-row="p1:3"]')).not.toBeNull()
    // API calls by account waits for the bucket the figures name
    expect(named('billing:apiAccounts')).toEqual([])
  })
})

describe("Billing's live details while the page is hidden", () => {
  const subscription = () => container.querySelector('[data-billing-subscription]')
  const loading = () =>
    [...container.querySelectorAll('[role="status"]')].some((p) =>
      p.textContent?.includes('Loading billing'),
    )

  it('stops the details while hidden and shows the held ones busy on return, reading the usage figures never again', async () => {
    await open()
    await settle()
    expect(details.size).toBe(1)
    expect(subscription()?.getAttribute('aria-busy')).toBeNull()
    await setVisibility('hidden')
    expect(details.size).toBe(0)
    // the held details stay on screen while hidden
    expect(subscription()).not.toBeNull()
    // the return subscribes again with no answer yet, so the held summary
    // shows busy, with no Loading line
    network.onUpdate.mockImplementation(
      (_ref: unknown, _args: unknown, onResult: (value: BillingDetails) => void) => {
        details.add(onResult)
        return () => details.delete(onResult)
      },
    )
    await setVisibility('visible')
    await settle()
    expect(details.size).toBe(1)
    expect(subscription()?.getAttribute('aria-busy')).toBe('true')
    expect(loading()).toBe(false)
    expect(container.querySelector('[data-seat-count]')?.textContent).toBe('7 active users')
    // the buttons the server and Polar decide stay enabled
    expect(
      [...container.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent === 'Refresh',
      )?.disabled,
    ).toBe(false)
    await act(async () => {
      for (const take of details) take({ ...DETAILS, billable_users: 8 })
    })
    await settle()
    expect(subscription()?.getAttribute('aria-busy')).toBeNull()
    expect(container.querySelector('[data-seat-count]')?.textContent).toBe('8 active users')
    // the usage figures keep their once-and-on-Refresh rule
    expect(named('billing:usageFigures')).toHaveLength(1)
  })

  it('runs the details again on Refresh, with the usage figures once', async () => {
    await open()
    await settle()
    const before = network.onUpdate.mock.calls.length
    await refresh()
    expect(network.onUpdate.mock.calls.length).toBe(before + 1)
    expect(details.size).toBe(1)
    expect(named('billing:usageFigures')).toHaveLength(2)
  })
})

it.each([
  ['ru', /5 окт\. 2026\sг\. Чтобы/],
  ['uk', /5 жовт\. 2026\sр\. Щоб/],
] as const)('uses one period after the cancellation date in %s', async (locale, sentence) => {
  setAppI18n(await createAppI18n([locale]))
  try {
    shown = {
      ...DETAILS,
      cancel_at_period_end: true,
      current_period_end: new Date(2026, 9, 5).toISOString(),
    }
    await open()
    expect(container.textContent).toMatch(sentence)
  } finally {
    setAppI18n(undefined)
  }
})

it('shows the local deadline to subscribe after Free ends, even when UTC is a day behind', async () => {
  vi.stubEnv('TZ', 'Europe/Oslo')
  shown = {
    ...DETAILS,
    status: 'pending',
    writable: false,
    billed_seats: 0,
    current_period_start: null,
    current_period_end: null,
    checkout_available: true,
    deletion: { reason: 'service_ended', delete_after: '2026-12-31T23:59:59.999Z' },
  }
  await open()
  const day = billingDate(new Date(2027, 0, 1).getTime())
  expect(container.textContent).toContain(
    `Deletion is scheduled for ${day} at 00:59:59 GMT+1. Subscribe before then to keep it.`,
  )
})

describe("the demo's Billing page", () => {
  it('shows its sentences without a count and reads nothing', async () => {
    demo.on = true
    await open()
    await settle()
    expect(container.textContent).toContain(
      'Admins can add users as needed. Monthly subscriptions bill the current active user count at renewal.',
    )
    expect(container.textContent).toContain('Billing is not enabled in this demo.')
    // the case that must fail: no count from the roster, which the store
    // mock does not hold
    expect(container.querySelector('[data-seat-count]')).toBeNull()
    expect(container.textContent).not.toMatch(/\d+ active users?/)
    expect(network.query).not.toHaveBeenCalled()
    expect(network.onUpdate).not.toHaveBeenCalled()
  })
})

/* Billing says why the checkout the organization form asked for did not
   open, and waits for the payment's confirmation after a checkout whose
   success address was Billing. */
describe('Billing after a checkout', () => {
  it('says once why the checkout of the new organization did not open', async () => {
    noteCheckoutFailure('org-1', 'This plan is not connected to checkout yet.')
    await open()
    await settle()
    const failure = () => container.querySelector('[data-billing-open-failure]')?.textContent
    expect(failure()).toBe(
      'Payment could not be opened. This plan is not connected to checkout yet.',
    )
    await act(async () => root.unmount())
    root = createRoot(container)
    await open()
    await settle()
    expect(failure()).toBeUndefined()
  })

  // a first subscription, and one after an earlier one ended, as the
  // workspace's banner says
  it.each(['pending', 'canceled'] as const)(
    'waits for the payment confirmation after a finished checkout of this organization, while %s',
    async (status) => {
      shown = { ...DETAILS, status, writable: false }
      noteCheckoutReturn('acme')
      await open()
      await settle()
      expect(container.textContent).toContain(
        'Waiting for payment confirmation. Your subscription will activate automatically.',
      )
    },
  )

  it('stops waiting for the payment confirmation 30 minutes after the tab came back, also left alone', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    shown = { ...DETAILS, status: 'pending', writable: false }
    noteCheckoutReturn('acme')
    await open()
    await act(async () => vi.advanceTimersByTimeAsync(0))
    const waiting = () => container.textContent?.includes('Waiting for payment confirmation.')
    expect(waiting()).toBe(true)
    await act(async () => vi.advanceTimersByTimeAsync(30 * 60_000 - 1_000))
    expect(waiting()).toBe(true)
    await act(async () => vi.advanceTimersByTimeAsync(2_000))
    expect(waiting()).toBe(false)
    expect(container.querySelector('[data-billing-status]')?.textContent).toBe(
      'Subscription required',
    )
  })
})
