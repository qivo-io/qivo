/* What the app knows about a checkout beyond the screen that learned it,
   which is that this tab came back from a finished one, or why one that the
   organization form asked for did not open. The return outlasts a reload
   and a Google or Microsoft sign-in in this tab, for CHECKOUT_RETURN_MS.
   The reason lasts until the page reloads. */

import { useEffect, useState } from 'react'

/** How long a finished checkout's return counts after the tab came back,
    so a payment that never confirms does not keep saying it waits. */
export const CHECKOUT_RETURN_MS = 30 * 60_000

const KEY = 'qivo:checkout-return'

// the address segment, after /app/, of the organization whose checkout
// finished, and when the tab came back
type Return = { segment: string; at: number }

let returned: Return | null = null
let failure: { orgId: string; message: string } | null = null

/* The return this tab's storage holds, or null. Storage can be missing or
   refuse, and the app works without it. */
function stored(): Return | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    if (
      value &&
      typeof value === 'object' &&
      'segment' in value &&
      typeof value.segment === 'string' &&
      'at' in value &&
      typeof value.at === 'number'
    )
      return { segment: value.segment, at: value.at }
  } catch {}
  return null
}

/* The return that still counts, or null once it ran out. */
function current(): Return | null {
  const found = returned ?? stored()
  if (found && Date.now() - found.at < CHECKOUT_RETURN_MS) return found
  if (found) endCheckoutReturn()
  return null
}

/** Notes that this tab came back from a finished checkout of the
    organization whose address segment, after /app/, is `segment`. Polar's
    success address carries `?checkout=complete` (convex/billingActions.ts
    checkout), which the sign-in gate takes off the address before the
    workspace rewrites it. */
export function noteCheckoutReturn(segment: string) {
  returned = { segment, at: Date.now() }
  try {
    sessionStorage.setItem(KEY, JSON.stringify(returned))
  } catch {}
}

/** Whether this tab came back from a finished checkout of the organization
    with address `slug`, within CHECKOUT_RETURN_MS. */
export const returnedFromCheckout = (slug: string) =>
  current()?.segment === encodeURIComponent(slug)

/* When the return of the organization with address `slug` stops counting,
   in ms, or null when there is none. */
function returnEnds(slug: string): number | null {
  const found = current()
  return found?.segment === encodeURIComponent(slug) ? found.at + CHECKOUT_RETURN_MS : null
}

/** Whether the organization with address `slug`, whose subscription status
    is `status`, waits for Polar to confirm a checkout this tab came back
    from, while still in a status a checkout starts from, without a
    subscription (`pending`) or after one ended (`canceled`). Renders the
    calling component again when the return stops counting, so what it says
    ends with it also in a tab left alone. */
export function useWaitingForPayment(slug: string, status: string | undefined): boolean {
  const [, setLapsed] = useState(0)
  const ends = returnEnds(slug)
  useEffect(() => {
    if (ends === null) return
    const timer = window.setTimeout(
      () => setLapsed((value) => value + 1),
      Math.min(Math.max(ends - Date.now(), 0) + 1000, 2_147_483_647),
    )
    return () => window.clearTimeout(timer)
  }, [ends])
  return (status === 'pending' || status === 'canceled') && returnedFromCheckout(slug)
}

/** Forgets the return, once its confirmation has shown or it ran out. */
export function endCheckoutReturn() {
  returned = null
  try {
    sessionStorage.removeItem(KEY)
  } catch {}
}

/** Keeps why the checkout of a new organization `orgId` did not open, for
    Billing to say. */
export function noteCheckoutFailure(orgId: string, message: string) {
  failure = { orgId, message }
}

/** Why the checkout of organization `orgId` did not open, or ''. */
export const checkoutFailure = (orgId: string) => (failure?.orgId === orgId ? failure.message : '')

export function clearCheckoutFailure() {
  failure = null
}
