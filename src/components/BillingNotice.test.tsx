// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { endCheckoutReturn, noteCheckoutReturn } from '@/lib/checkoutLanding'
import { BillingNotice } from './BillingNotice'

/* The workspace's banner follows the organization's billing status live
   (billing.status). After a finished checkout it waits for the payment's
   confirmation, and it says when the subscription turns active. */

const network = vi.hoisted(() => ({
  // the open status subscription's way to answer
  answer: null as ((status: object) => void) | null,
}))
vi.mock('@/lib/convex', () => ({
  convex: {
    onUpdate: (_ref: unknown, _args: unknown, onResult: (status: object) => void) => {
      network.answer = onResult
      return () => {
        network.answer = null
      }
    },
  },
}))
vi.mock('@/lib/demoMode', () => ({ DEMO_MODE: false }))

const PENDING = {
  enabled: true,
  writable: false,
  status: 'pending',
  complimentary_until: null,
  current_period_end: null,
  checkout_due_at: '2026-12-23T10:00:00.000Z',
  deletion: null,
}
const ACTIVE = {
  ...PENDING,
  writable: true,
  status: 'active',
  current_period_end: '2027-01-09T10:00:00.000Z',
  checkout_due_at: null,
}

let container: HTMLDivElement
let root: Root
const toast = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.showToast = toast
  toast.mockReset()
  endCheckoutReturn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  window.showToast = null
  vi.unstubAllGlobals()
})

const mount = () =>
  act(async () =>
    root.render(
      <TooltipProvider>
        <BillingNotice
          orgId="org-1"
          orgSlug="acme"
          orgName="Acme"
          admin
          onBilling={vi.fn()}
          onExport={vi.fn()}
        />
      </TooltipProvider>,
    ),
  )
const hear = (status: object) => act(async () => network.answer?.(status))
const banner = () => container.querySelector('[data-billing-notice]')?.textContent

describe('the billing banner', () => {
  it('waits for the payment confirmation after a finished checkout, instead of saying editing is paused', async () => {
    noteCheckoutReturn('acme')
    await mount()
    await hear(PENDING)
    expect(banner()).toBe(
      'Waiting for payment confirmation. Your subscription will activate automatically.Open billing',
    )
  })

  it('says editing is paused without a finished checkout of this organization', async () => {
    noteCheckoutReturn('other')
    await mount()
    await hear(PENDING)
    expect(banner()).toContain('Editing in Acme is paused until a subscription is active.')
  })

  it('says once that the subscription is active when it turns active while shown', async () => {
    await mount()
    await hear(PENDING)
    expect(toast).not.toHaveBeenCalled()
    await hear(ACTIVE)
    expect(toast.mock.calls).toEqual([['Your subscription is active.']])
    expect(banner()).toBeUndefined()
    await hear({ ...ACTIVE })
    expect(toast).toHaveBeenCalledOnce()
  })

  it('says once that the subscription is active after a checkout that finished with it active already', async () => {
    noteCheckoutReturn('acme')
    await mount()
    await hear(ACTIVE)
    expect(toast.mock.calls).toEqual([['Your subscription is active.']])
    // the workspace opened again, as on another page of the same load
    await act(async () => root.unmount())
    root = createRoot(container)
    await mount()
    await hear(ACTIVE)
    expect(toast).toHaveBeenCalledOnce()
  })

  it('says nothing of a subscription that was active already when shown', async () => {
    await mount()
    await hear(ACTIVE)
    expect(toast).not.toHaveBeenCalled()
  })
})
